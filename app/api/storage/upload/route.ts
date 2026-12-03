import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import crypto from 'crypto';
import {
  executeWithLockRetry,
  RETRYABLE_PG_LOCK_CODES,
  sanitizeEvidenceDisplayName,
} from '@/lib/kanitAdlandirma';
import {
  extractEvidenceIdentities,
  isCoordinatorForCriterion,
  PUKO_CANONICAL_STAGE_ORDER,
} from '@/lib/odrKanitSync';
import { extractValidStorageTarget } from '@/lib/utils';

// İzin verilen uzantılar ve MIME tipleri
const ALLOWED_EXTENSIONS = new Set([
  'pdf', 'png', 'jpg', 'jpeg', 'webp',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'odt', 'ods', 'odp', 'txt', 'csv',
]);

// ZIP başlığı (DOCX, XLSX, ODT vb.)
const ZIP_HEADER = [0x50, 0x4b, 0x03, 0x04];
const STAGED_PUKO_SET = new Set<string>(PUKO_CANONICAL_STAGE_ORDER);
const RPC_ABORT_TIMEOUT_MS = 8500;

const PENDING_UPLOAD_RETRY_TTL_MS = 24 * 60 * 60 * 1000;
const PENDING_UPLOAD_RETRY_PURPOSE = 'odr-puko-attach-retry:v1';

type PendingUploadRetryPayload = {
  purpose: string;
  userId: string;
  evidenceId: string;
  bucket: string;
  storagePath: string;
  altOlcutId: number;
  donemId: string;
  pukoAsamasi: string;
  displayName: string;
  originalName: string;
  sizeKb: number;
  sizeBytes: number;
  mimeType: string;
  expiresAt: number;
};

function getPendingUploadRetrySecret(): string {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error('Pending upload retry signing secret is unavailable.');
  return secret;
}

function createPendingUploadRetryContext(payload: Omit<PendingUploadRetryPayload, 'purpose' | 'expiresAt'>) {
  const signedPayload: PendingUploadRetryPayload = {
    ...payload,
    purpose: PENDING_UPLOAD_RETRY_PURPOSE,
    expiresAt: Date.now() + PENDING_UPLOAD_RETRY_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(signedPayload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', getPendingUploadRetrySecret())
    .update(PENDING_UPLOAD_RETRY_PURPOSE + '.' + encodedPayload)
    .digest('base64url');

  return {
    retry_attach: true,
    retry_token: encodedPayload + '.' + signature,
  };
}

function verifyPendingUploadRetryToken(token: unknown): PendingUploadRetryPayload | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;

  let expectedSignature: Buffer;
  let suppliedSignature: Buffer;
  try {
    expectedSignature = crypto
      .createHmac('sha256', getPendingUploadRetrySecret())
      .update(PENDING_UPLOAD_RETRY_PURPOSE + '.' + parts[0])
      .digest();
    suppliedSignature = Buffer.from(parts[1], 'base64url');
  } catch {
    return null;
  }

  if (
    suppliedSignature.length !== expectedSignature.length ||
    !crypto.timingSafeEqual(suppliedSignature, expectedSignature)
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as PendingUploadRetryPayload;
    if (
      !payload ||
      payload.purpose !== PENDING_UPLOAD_RETRY_PURPOSE ||
      typeof payload.userId !== 'string' ||
      typeof payload.evidenceId !== 'string' ||
      typeof payload.bucket !== 'string' ||
      typeof payload.storagePath !== 'string' ||
      !Number.isInteger(payload.altOlcutId) ||
      typeof payload.donemId !== 'string' ||
      typeof payload.pukoAsamasi !== 'string' ||
      typeof payload.displayName !== 'string' ||
      typeof payload.originalName !== 'string' ||
      !Number.isFinite(payload.sizeKb) ||
      !Number.isFinite(payload.sizeBytes) ||
      typeof payload.mimeType !== 'string' ||
      !Number.isFinite(payload.expiresAt) ||
      payload.expiresAt <= Date.now()
    ) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function validateMagicBytes(buffer: Buffer, ext: string): { valid: boolean; error?: string } {
  if (buffer.length < 8) {
    return { valid: false, error: 'Dosya içeriği çok küçük veya bozuk.' };
  }

  const headerText = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('latin1').toLowerCase();
  if (
    headerText.includes('<?php') ||
    headerText.includes('<script') ||
    headerText.includes('eval(') ||
    headerText.includes('base64_decode') ||
    headerText.includes('cmd.exe') ||
    headerText.includes('/bin/sh')
  ) {
    return { valid: false, error: 'Dosya zararlı betik veya kod deseni içeriyor.' };
  }

  if (ext === 'pdf') {
    const isPdf = buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46;
    if (!isPdf) return { valid: false, error: 'Geçersiz PDF dosya yapısı.' };
    return { valid: true };
  }

  if (ext === 'png') {
    const isPng = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    if (!isPng) return { valid: false, error: 'Geçersiz PNG görsel yapısı.' };
    return { valid: true };
  }

  if (ext === 'jpg' || ext === 'jpeg') {
    const isJpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    if (!isJpg) return { valid: false, error: 'Geçersiz JPEG görsel yapısı.' };
    return { valid: true };
  }

  if (ext === 'webp') {
    const isRiff = buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46;
    const isWebp = buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50;
    if (!isRiff || !isWebp) return { valid: false, error: 'Geçersiz WEBP görsel yapısı.' };
    return { valid: true };
  }

  if (['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'].includes(ext)) {
    const isZip =
      buffer[0] === ZIP_HEADER[0] &&
      buffer[1] === ZIP_HEADER[1] &&
      buffer[2] === ZIP_HEADER[2] &&
      buffer[3] === ZIP_HEADER[3];
    if (!isZip) return { valid: false, error: 'Geçersiz Office/Belge arşivi (ZIP yapısı eksik).' };

    const rawZipStr = buffer.toString('latin1');
    if (rawZipStr.includes('vbaProject.bin')) {
      return { valid: false, error: 'Makro içeren belgelerin yüklenmesine izin verilmez.' };
    }
    return { valid: true };
  }

  if (ext === 'txt' || ext === 'csv') {
    for (let i = 0; i < Math.min(buffer.length, 512); i++) {
      if (buffer[i] === 0x00) {
        return { valid: false, error: 'Metin dosyası ikili (binary) içerik barındıramaz.' };
      }
    }
    return { valid: true };
  }

  return { valid: true };
}

async function authorizeUploadCaller(params: {
  supabaseAdmin: SupabaseClient;
  userId: string;
  isAdmin: boolean;
  parsedAltOlcutId: number | null;
  safeDonemId: string | null;
  requireTargetIds: boolean;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { supabaseAdmin, userId, isAdmin, parsedAltOlcutId, safeDonemId, requireTargetIds } = params;

  if (requireTargetIds && (!parsedAltOlcutId || !safeDonemId)) {
    return {
      ok: false,
      status: 400,
      error: 'ÖDR kanıt yüklemesinde alt_olcut_id ve donem_id zorunludur.',
    };
  }

  if (!isAdmin) {
    if (!parsedAltOlcutId || !safeDonemId) {
      return {
        ok: false,
        status: 403,
        error: 'Yetkilendirme parametreleri (alt_olcut_id ve donem_id) eksik. Yükleme izni reddedildi.',
      };
    }

    let isAuthorized = false;
    const { data: atamaRows } = await supabaseAdmin
      .from('kullanici_olcut_atamalari')
      .select('id')
      .eq('user_id', userId)
      .eq('alt_olcut_id', parsedAltOlcutId)
      .eq('donem_id', safeDonemId);

    if (atamaRows && atamaRows.length > 0) {
      isAuthorized = true;
    } else {
      const { data: currentOlcut } = await supabaseAdmin
        .from('alt_olcutler')
        .select('kod')
        .eq('id', parsedAltOlcutId)
        .maybeSingle();

      if (currentOlcut?.kod) {
        const { data: coordData } = await supabaseAdmin
          .from('baslik_koordinatorleri')
          .select('baslik')
          .eq('kullanici_id', userId);

        isAuthorized = isCoordinatorForCriterion(coordData, currentOlcut.kod);
      }
    }

    if (!isAuthorized) {
      return {
        ok: false,
        status: 403,
        error: 'Bu ölçüt ve dönem için kanıt belgesi yükleme yetkiniz bulunmamaktadır.',
      };
    }
  }

  return { ok: true };
}

async function verifyStagedPeriodAndLockBeforeStorage(params: {
  supabaseAdmin: SupabaseClient;
  donemId: string;
  altOlcutId: number;
  pukoAsamasi: string;
  isAdmin: boolean;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { supabaseAdmin, donemId, altOlcutId, pukoAsamasi, isAdmin } = params;

  const { data: period, error: periodErr } = await supabaseAdmin
    .from('donemler')
    .select('id, is_active, is_sealed')
    .eq('id', donemId)
    .maybeSingle();

  if (periodErr || !period) {
    return { ok: false, status: 400, error: 'Geçerli bir dönem bulunamadı.' };
  }
  if (period.is_sealed) {
    return { ok: false, status: 403, error: 'Mühürlenmiş dönemde kanıt yüklenemez.' };
  }
  if (!period.is_active && !isAdmin) {
    return { ok: false, status: 403, error: 'Pasif dönemde kanıt yükleme yetkiniz bulunmamaktadır.' };
  }

  if (!isAdmin) {
    const { data: pukoRow } = await supabaseAdmin
      .from('puko_degerlendirmeleri')
      .select('id, is_locked')
      .eq('alt_olcut_id', altOlcutId)
      .eq('donem_id', donemId)
      .eq('puko_asamasi', pukoAsamasi)
      .maybeSingle();

    if (pukoRow?.is_locked) {
      return {
        ok: false,
        status: 403,
        error: 'Seçilen PUKÖ aşaması kilitlidir; kanıt yalnızca yönetici tarafından eklenebilir.',
      };
    }
  }

  return { ok: true };
}

async function verifyCommittedEvidenceInDb(params: {
  supabaseAdmin: SupabaseClient;
  bucket: string;
  storagePath: string;
  evidenceId: string;
  altOlcutId: number;
  donemId: string;
  pukoAsamasi: string;
}): Promise<{
  checkSucceeded: boolean;
  found: boolean;
  pukoKanitlar?: any[];
  odrKanitlar?: any[];
  odrPersisted?: boolean;
  pukoEvidenceNo?: number | null;
  odrEvidenceNo?: number | null;
  matchedItem?: any;
}> {
  const { supabaseAdmin, bucket, storagePath, evidenceId, altOlcutId, donemId, pukoAsamasi } = params;

  const [mappingRes, pukoRes, odrRes] = await Promise.all([
    supabaseAdmin
      .from('dosya_yetkilendirmeleri')
      .select('id, metadata')
      .eq('bucket', bucket)
      .eq('storage_path', storagePath)
      .maybeSingle(),
    supabaseAdmin
      .from('puko_degerlendirmeleri')
      .select('id, kanit_dosyalari')
      .eq('alt_olcut_id', altOlcutId)
      .eq('donem_id', donemId)
      .eq('puko_asamasi', pukoAsamasi)
      .maybeSingle(),
    supabaseAdmin
      .from('ozdegerlendirme_raporlari')
      .select('id, kanitlar, olusturulma_tarihi')
      .eq('alt_olcut_id', String(altOlcutId))
      .eq('donem_id', String(donemId))
      .order('olusturulma_tarihi', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (mappingRes.error || pukoRes.error || odrRes.error) {
    return { checkSucceeded: false, found: false };
  }

  const pukoKanitlar = Array.isArray(pukoRes.data?.kanit_dosyalari) ? pukoRes.data.kanit_dosyalari : [];
  const odrKanitlar = Array.isArray(odrRes.data?.kanitlar) ? odrRes.data.kanitlar : [];
  const expectedKey = `${bucket}/${storagePath}`;

  const matchedPukoItem = pukoKanitlar.find((k: any) => {
    if (!k || typeof k !== 'object') return false;
    if (k.evidence_id && String(k.evidence_id) === evidenceId) return true;
    const t = extractValidStorageTarget(k.url || k.dosya_url || '');
    return Boolean(t && `${t.bucket}/${t.decodedFilePath}` === expectedKey);
  });

  const matchedOdrItem = odrKanitlar.find((k: any) => {
    if (!k || typeof k !== 'object') return false;
    if (k.evidence_id && String(k.evidence_id) === evidenceId) return true;
    const t = extractValidStorageTarget(k.url || k.dosya_url || '');
    return Boolean(t && `${t.bucket}/${t.decodedFilePath}` === expectedKey);
  });

  const mappingMatches =
    Boolean(mappingRes.data?.id) &&
    (!mappingRes.data?.metadata?.evidence_id ||
      String(mappingRes.data.metadata.evidence_id) === evidenceId);

  if (matchedPukoItem || (mappingMatches && Boolean(pukoRes.data?.id))) {
    return {
      checkSucceeded: true,
      found: true,
      pukoKanitlar,
      odrKanitlar,
      odrPersisted: Boolean(odrRes.data?.id),
      pukoEvidenceNo: matchedPukoItem?.evidence_no ?? matchedPukoItem?.no ?? null,
      odrEvidenceNo: matchedOdrItem?.no ?? matchedOdrItem?.evidence_no ?? null,
      matchedItem: matchedOdrItem || matchedPukoItem,
    };
  }

  return { checkSucceeded: true, found: false };
}

function mapRpcErrorResponse(code: string | undefined, message: string): { status: number; error: string } {
  if (code && RETRYABLE_PG_LOCK_CODES.has(code)) {
    return {
      status: 409,
      error: 'Eşzamanlı bir kayıt kilidi nedeniyle kanıt eklenemedi. Lütfen tekrar deneyiniz.',
    };
  }
  if (message.includes('E_PERIOD_SEALED')) {
    return { status: 403, error: 'Mühürlenmiş dönemde kanıt eklenemez.' };
  }
  if (message.includes('E_PERIOD_INACTIVE')) {
    return { status: 403, error: 'Pasif dönemde kanıt ekleme yetkiniz bulunmamaktadır.' };
  }
  if (message.includes('E_PUKO_LOCKED')) {
    return { status: 403, error: 'Seçilen PUKÖ aşaması kilitlidir; kanıt yalnızca yönetici tarafından eklenebilir.' };
  }
  if (message.includes('E_MAPPING_MISMATCH')) {
    return { status: 403, error: 'Dosya yetkilendirme kaydı belirtilen ölçüt veya dönemle eşleşmiyor.' };
  }
  if (message.includes('E_INVALID_INPUT') || message.includes('E_PERIOD_NOT_FOUND')) {
    return { status: 400, error: 'Geçersiz yükleme veya dönem parametresi.' };
  }
  return { status: 500, error: message || 'Kanıt aşamaya bağlanırken veritabanı hatası oluştu.' };
}

async function runStagedAttachRpcAndHandleResult(params: {
  supabaseAdmin: SupabaseClient;
  userId: string;
  isAdmin: boolean;
  altOlcutId: number;
  donemId: string;
  pukoAsamasi: string;
  bucket: string;
  storagePath: string;
  proxyUrl: string;
  displayName: string;
  originalName: string;
  sizeKb: number;
  sizeBytes: number;
  mimeType: string;
  evidenceId: string;
  allowCompensatingDelete: boolean;
}) {
  const {
    supabaseAdmin,
    userId,
    isAdmin,
    altOlcutId,
    donemId,
    pukoAsamasi,
    bucket,
    storagePath,
    proxyUrl,
    displayName,
    originalName,
    sizeKb,
    sizeBytes,
    mimeType,
    evidenceId,
    allowCompensatingDelete,
  } = params;

  let rpcResult: { data: any; error: any } | null = null;
  let thrownError: any = null;
  let timedOutOrAborted = false;

  try {
    rpcResult = await executeWithLockRetry(async () => {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => {
        timedOutOrAborted = true;
        controller.abort();
      }, RPC_ABORT_TIMEOUT_MS);

      try {
        const res = await supabaseAdmin
          .rpc('attach_odr_evidence_to_puko', {
            p_donem_id: donemId,
            p_alt_olcut_id: altOlcutId,
            p_puko_asamasi: pukoAsamasi,
            p_bucket: bucket,
            p_storage_path: storagePath,
            p_proxy_url: proxyUrl,
            p_display_name: displayName,
            p_original_name: originalName,
            p_size_kb: sizeKb,
            p_size_bytes: sizeBytes,
            p_mime_type: mimeType,
            p_evidence_id: evidenceId,
            p_user_id: userId,
            p_is_admin: isAdmin,
          })
          .abortSignal(controller.signal);
        return res;
      } finally {
        clearTimeout(timeoutHandle);
      }
    });
  } catch (err: any) {
    thrownError = err;
  }

  const rpcErr = rpcResult?.error || thrownError;
  if (!rpcErr && rpcResult?.data) {
    const data = rpcResult.data;
    return NextResponse.json({
      success: true,
      url: proxyUrl,
      storagePath,
      bucket,
      name: displayName,
      size: sizeKb,
      evidence_id: data.evidence_id || evidenceId,
      evidence_no: data.odr_evidence_no ?? data.puko_evidence_no ?? null,
      puko_evidence_no: data.puko_evidence_no ?? null,
      odr_evidence_no: data.odr_evidence_no ?? null,
      odr_persisted: Boolean(data.odr_persisted),
      puko_asamasi: pukoAsamasi,
      puko_kanitlar: Array.isArray(data.puko_kanitlar) ? data.puko_kanitlar : [],
      odr_kanitlar: Array.isArray(data.odr_kanitlar) ? data.odr_kanitlar : [],
      base_evidence_identities: extractEvidenceIdentities(
        Array.isArray(data.odr_kanitlar) ? data.odr_kanitlar : []
      ),
    });
  }

  // Belirsiz veya başarısız RPC sonrasında Storage nesnesini hemen silme: önce DB'de varlığını doğrula
  const dbCheck = await verifyCommittedEvidenceInDb({
    supabaseAdmin,
    bucket,
    storagePath,
    evidenceId,
    altOlcutId,
    donemId,
    pukoAsamasi,
  });

  if (dbCheck.checkSucceeded && dbCheck.found) {
    return NextResponse.json({
      success: true,
      recovered: true,
      url: proxyUrl,
      storagePath,
      bucket,
      name: dbCheck.matchedItem?.name || displayName,
      size: sizeKb,
      evidence_id: dbCheck.matchedItem?.evidence_id || evidenceId,
      evidence_no: dbCheck.odrEvidenceNo ?? dbCheck.pukoEvidenceNo ?? null,
      puko_evidence_no: dbCheck.pukoEvidenceNo ?? null,
      odr_evidence_no: dbCheck.odrEvidenceNo ?? null,
      odr_persisted: Boolean(dbCheck.odrPersisted),
      puko_asamasi: pukoAsamasi,
      puko_kanitlar: dbCheck.pukoKanitlar || [],
      odr_kanitlar: dbCheck.odrKanitlar || [],
      base_evidence_identities: extractEvidenceIdentities(dbCheck.odrKanitlar || []),
    });
  }

  const errCode = typeof rpcErr?.code === 'string' && rpcErr.code.trim() ? rpcErr.code.trim() : undefined;
  const errMsg = typeof rpcErr?.message === 'string' ? rpcErr.message : '';
  const hasDefinitiveSqlRollback = Boolean(errCode) && !timedOutOrAborted && !thrownError;

  if (hasDefinitiveSqlRollback && dbCheck.checkSucceeded && !dbCheck.found) {
    if (allowCompensatingDelete) {
      await supabaseAdmin.storage.from(bucket).remove([storagePath]).catch(() => {});
    }
    const mapped = mapRpcErrorResponse(errCode, errMsg);
    return NextResponse.json({ success: false, error: mapped.error }, { status: mapped.status });
  }

  // Sonuç doğrulanamadı (zaman aşımı / ağ kesintisi / belirsiz yanıt): dosyayı silme, yeniden yüklemeyi engelle!
  return NextResponse.json(
    {
      success: false,
      status: 'unverified',
      error: 'Durum doğrulanamadı, yeniden yüklemeyin. Aynı dosya için işlemi tekrar kontrol edebilirsiniz.',
      retryContext: createPendingUploadRetryContext({
        userId,
        evidenceId,
        bucket,
        storagePath,
        altOlcutId,
        donemId,
        pukoAsamasi,
        displayName,
        originalName,
        sizeKb,
        sizeBytes,
        mimeType,
      }),
    },
    { status: 202 }
  );
}

export async function POST(request: NextRequest) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const cookieStore = await cookies();

    // 1. Kullanıcı oturumunu doğrula
    const supabaseAuth = createServerClient(
      supabaseUrl,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll();
          },
          setAll() {},
        },
      }
    );

    const {
      data: { user },
    } = await supabaseAuth.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Yetkisiz erişim. Lütfen önce giriş yapınız.' }, { status: 401 });
    }

    const supabaseAdmin = createClient(supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY!);

    // 2. Kullanıcı rolünü doğrula
    const { data: profil } = await supabaseAdmin
      .from('profiller')
      .select('rol')
      .eq('id', user.id)
      .single();

    const userRole = (profil?.rol || '').toLowerCase();
    const isAdmin = userRole.includes('admin') || userRole.includes('yonetici') || userRole.includes('yönetici');
    const isObserver = userRole.includes('gozlemci') || userRole.includes('gözlemci');

    if (isObserver) {
      return NextResponse.json(
        { error: 'Gözlemci rolü yalnızca belgeleri inceleyebilir; yükleme yetkisi yoktur.' },
        { status: 403 }
      );
    }

    const contentType = (request.headers.get('content-type') || '').toLowerCase();

    // 2B. Belirsiz RPC sonrası aynı yükleme nesnesi için Storage'a tekrar yüklemeden RPC tekrarı
    if (contentType.includes('application/json')) {
      const body = await request.json().catch(() => ({}));
      if (!body?.retry_attach || typeof body?.retry_token !== 'string') {
        return NextResponse.json({ error: 'Geçersiz veya imzasız yeniden deneme isteği.' }, { status: 403 });
      }

      const retryPayload = verifyPendingUploadRetryToken(body.retry_token);
      if (!retryPayload || retryPayload.userId !== user.id) {
        return NextResponse.json({ error: 'Yeniden deneme isteği bu kullanıcıya ait değil veya süresi dolmuş.' }, { status: 403 });
      }

      const bucket = retryPayload.bucket;
      const storagePath = retryPayload.storagePath;
      const evidenceId = retryPayload.evidenceId;
      const pukoAsamasi = retryPayload.pukoAsamasi;
      const parsedAltOlcutId = retryPayload.altOlcutId;
      const safeDonemId = retryPayload.donemId;
      const displayName = retryPayload.displayName;
      const originalName = retryPayload.originalName;
      const sizeKb = retryPayload.sizeKb;
      const sizeBytes = retryPayload.sizeBytes;
      const mimeType = retryPayload.mimeType;

      if (
        (bucket !== 'dokumanlar' && bucket !== 'kanit_dosyalari') ||
        !STAGED_PUKO_SET.has(pukoAsamasi) ||
        !evidenceId ||
        !/^[a-zA-Z0-9._-]+$/.test(evidenceId)
      ) {
        return NextResponse.json({ error: 'İmzalı yeniden deneme bilgisi geçersiz.' }, { status: 400 });
      }

      const expectedPathRegex = new RegExp('^' + parsedAltOlcutId + '_' + pukoAsamasi + '_\\d+_[0-9a-f]{12}\\.[a-z0-9]+$');
      if (!expectedPathRegex.test(storagePath)) {
        return NextResponse.json({ error: 'İmzalı dosya yolu geçersiz.' }, { status: 400 });
      }
      const authCheck = await authorizeUploadCaller({
        supabaseAdmin,
        userId: user.id,
        isAdmin,
        parsedAltOlcutId,
        safeDonemId,
        requireTargetIds: true,
      });
      if (!authCheck.ok) {
        return NextResponse.json({ error: authCheck.error }, { status: authCheck.status });
      }

      const ext = storagePath.split('.').pop()?.toLowerCase() || '';
      const sanitized = sanitizeEvidenceDisplayName(displayName, ext ? '.' + ext : '');
      if (!sanitized.valid) {
        return NextResponse.json({ error: sanitized.error }, { status: 400 });
      }
      if (sanitized.finalName !== displayName) {
        return NextResponse.json({ error: 'İmzalı kanıt adı geçersiz.' }, { status: 400 });
      }

      const { data: fileInfo, error: infoErr } = await supabaseAdmin.storage.from(bucket).info(storagePath);
      if (infoErr || !fileInfo) {
        return NextResponse.json({ error: 'Depolama dosyası bulunamadı.' }, { status: 404 });
      }
      const preCheck = await verifyStagedPeriodAndLockBeforeStorage({
        supabaseAdmin,
        donemId: safeDonemId,
        altOlcutId: parsedAltOlcutId,
        pukoAsamasi,
        isAdmin,
      });
      if (!preCheck.ok) {
        return NextResponse.json({ error: preCheck.error }, { status: preCheck.status });
      }

      return await runStagedAttachRpcAndHandleResult({
        supabaseAdmin,
        userId: user.id,
        isAdmin,
        altOlcutId: parsedAltOlcutId,
        donemId: safeDonemId,
        pukoAsamasi,
        bucket,
        storagePath,
        proxyUrl: `/api/storage/${bucket}/${storagePath}`,
        displayName: sanitized.finalName,
        originalName,
        sizeKb,
        sizeBytes,
        mimeType,
        evidenceId,
        allowCompensatingDelete: false,
      });
    }

    // 3. FormData Ayrıştır
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const bucket = (formData.get('bucket') as string) || 'dokumanlar';
    const resourceType = ((formData.get('resource_type') as string) || 'puko').trim();
    const rawAltOlcutId = formData.get('alt_olcut_id') as string | null;
    const rawResourceId = formData.get('resource_id') as string | null;
    const rawDonemId = formData.get('donem_id') as string | null;
    const rawPukoAsamasi = formData.get('puko_asamasi') as string | null;
    const rawDisplayName = formData.get('display_name') as string | null;

    const pukoAsamasi = rawPukoAsamasi ? rawPukoAsamasi.trim().toLowerCase() : '';
    const isStagedOdrAttach = resourceType === 'ozdegerlendirme_raporu';

    // ÖDR yüklemelerinde puko_asamasi zorunludur; boş/geçersizse Storage'a yüklemeden 400 döner.
    if (isStagedOdrAttach && !STAGED_PUKO_SET.has(pukoAsamasi)) {
      return NextResponse.json(
        { error: 'ÖDR kanıt yüklemesinde geçerli bir PUKÖ aşaması (planlama, uygulama, kontrol, onlem) seçilmelidir.' },
        { status: 400 }
      );
    }

    if (!file) {
      return NextResponse.json({ error: 'Yüklenecek dosya bulunamadı.' }, { status: 400 });
    }

    if (bucket !== 'dokumanlar' && bucket !== 'kanit_dosyalari') {
      return NextResponse.json({ error: 'Geçersiz depolama alanı.' }, { status: 400 });
    }

    const MAX_SIZE = 25 * 1024 * 1024;
    if (file.size > MAX_SIZE) {
      return NextResponse.json({ error: 'Dosya boyutu 25 MB sınırını aşıyor.' }, { status: 413 });
    }

    const originalName = file.name || 'document';
    const ext = originalName.split('.').pop()?.toLowerCase() || '';
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return NextResponse.json({ error: `.${ext} uzantılı dosya yüklenmesine izin verilmez.` }, { status: 400 });
    }

    const parsedAltOlcutId =
      rawAltOlcutId && /^\d+$/.test(rawAltOlcutId.trim()) ? parseInt(rawAltOlcutId.trim(), 10) : null;
    const safeDonemId = rawDonemId && rawDonemId.trim() !== '' ? rawDonemId.trim() : null;

    // 4. Yetki Denetimi
    const authCheck = await authorizeUploadCaller({
      supabaseAdmin,
      userId: user.id,
      isAdmin,
      parsedAltOlcutId,
      safeDonemId,
      requireTargetIds: isStagedOdrAttach,
    });
    if (!authCheck.ok) {
      return NextResponse.json({ error: authCheck.error }, { status: authCheck.status });
    }

    // Aşamalı ÖDR yüklemesi için Storage'a yazmadan önce ad sanitizasyonu ve dönem/kilit kontrolü
    let finalDisplayName = originalName;
    if (isStagedOdrAttach) {
      const candidateName = rawDisplayName && rawDisplayName.trim() ? rawDisplayName.trim() : originalName;
      const sanitized = sanitizeEvidenceDisplayName(candidateName, `.${ext}`);
      if (!sanitized.valid) {
        return NextResponse.json({ error: sanitized.error }, { status: 400 });
      }
      finalDisplayName = sanitized.finalName;

      const preCheck = await verifyStagedPeriodAndLockBeforeStorage({
        supabaseAdmin,
        donemId: safeDonemId!,
        altOlcutId: parsedAltOlcutId!,
        pukoAsamasi,
        isAdmin,
      });
      if (!preCheck.ok) {
        return NextResponse.json({ error: preCheck.error }, { status: preCheck.status });
      }
    }

    // 5. Sunucu Tarafı Derin İçerik ve Magic-Byte Doğrulaması
    const fileBuffer = Buffer.from(await file.arrayBuffer());
    const validation = validateMagicBytes(fileBuffer, ext);
    if (!validation.valid) {
      return NextResponse.json({ error: validation.error || 'Dosya içerik doğrulaması başarısız.' }, { status: 400 });
    }

    // 6. Güvenli Dosya Yolu Üretimi
    const prefix = parsedAltOlcutId ? `${parsedAltOlcutId}` : 'doc';
    const randomSuffix = crypto.randomBytes(6).toString('hex');
    const safeStoragePath = isStagedOdrAttach
      ? `${prefix}_${pukoAsamasi}_${Date.now()}_${randomSuffix}.${ext}`
      : `${prefix}_${Date.now()}_${randomSuffix}.${ext}`;

    // 7. Supabase Storage'a Yükleme (upsert: false, tek kez)
    const { error: uploadError } = await supabaseAdmin.storage
      .from(bucket)
      .upload(safeStoragePath, fileBuffer, {
        contentType: file.type || 'application/octet-stream',
        upsert: false,
      });

    if (uploadError) {
      console.error('Storage upload error:', uploadError);
      return NextResponse.json({ error: `Depolama yükleme hatası: ${uploadError.message}` }, { status: 502 });
    }

    const proxyUrl = `/api/storage/${bucket}/${safeStoragePath}`;
    const sizeKb = Math.round(file.size / 1024);

    // 8A. Aşamalı ÖDR yüklemesi: yetki kaydı + PUKÖ + mevcut ÖDR yalnızca atomik RPC içinde yazılır
    if (isStagedOdrAttach) {
      const evidenceId = crypto.randomUUID();
      return await runStagedAttachRpcAndHandleResult({
        supabaseAdmin,
        userId: user.id,
        isAdmin,
        altOlcutId: parsedAltOlcutId!,
        donemId: safeDonemId!,
        pukoAsamasi,
        bucket,
        storagePath: safeStoragePath,
        proxyUrl,
        displayName: finalDisplayName,
        originalName,
        sizeKb,
        sizeBytes: file.size,
        mimeType: file.type || 'application/octet-stream',
        evidenceId,
        allowCompensatingDelete: true,
      });
    }

    // 8B. Eski aşamasız PUKÖ çağrıları (PhaseClient / EvidenceAnnotatorModal): mevcut davranış korunur
    const pukoId =
      resourceType === 'puko' && rawResourceId && /^\d+$/.test(rawResourceId.trim())
        ? parseInt(rawResourceId.trim(), 10)
        : null;

    const { error: mappingError } = await supabaseAdmin
      .from('dosya_yetkilendirmeleri')
      .insert({
        bucket,
        storage_path: safeStoragePath,
        resource_type: resourceType,
        resource_id: rawResourceId || null,
        alt_olcut_id: parsedAltOlcutId,
        puko_degerlendirme_id: pukoId,
        ozdegerlendirme_raporu_id: null,
        donem_id: safeDonemId,
        owner_id: user.id,
        original_url: proxyUrl,
        metadata: {
          original_name: originalName,
          size_bytes: file.size,
          mime_type: file.type,
        },
      });

    if (mappingError) {
      console.error('Mapping insert error (dosya_yetkilendirmeleri):', mappingError);
      return NextResponse.json({ error: 'Yetkilendirme kaydı oluşturulamadı.' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      url: proxyUrl,
      storagePath: safeStoragePath,
      bucket,
      name: originalName,
      size: sizeKb,
    });
  } catch (error: any) {
    console.error('Server upload route exception:', error);
    return NextResponse.json({ error: 'Sunucu yükleme işleminde beklenmeyen hata.' }, { status: 500 });
  }
}
