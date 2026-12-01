import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { getAssignedLetter } from '@/lib/utils';
import {
  extractLockedExtension,
  resolveItemStorageTarget,
  sanitizeEvidenceDisplayName,
  executeWithLockRetry,
  RETRYABLE_PG_LOCK_CODES,
} from '@/lib/kanitAdlandirma';
import { UniPukoDriveManager } from '@/lib/uni-puko/drive-service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DRIVE_SYNC_TIMEOUT_MS = 4000;

async function verifyCriterionAccess(params: {
  supabaseAdmin: SupabaseClient<any, any, any>;
  userId: string;
  donemId: string;
  altOlcutId: number;
  olcutKod: string;
}): Promise<{ allowed: boolean; isAdmin: boolean; errorStatus?: number; errorMessage?: string }> {
  const { supabaseAdmin, userId, donemId, altOlcutId, olcutKod } = params;

  const { data: profile, error: profErr } = await supabaseAdmin
    .from('profiller')
    .select('rol')
    .eq('id', userId)
    .maybeSingle();

  if (profErr) {
    return { allowed: false, isAdmin: false, errorStatus: 500, errorMessage: 'Kullanıcı rolü doğrulanamadı.' };
  }

  const role = (profile?.rol || '').toLowerCase();
  const isObserver = role.includes('gozlemci') || role.includes('gözlemci');
  const isAdmin = role.includes('admin') || role.includes('yonetici') || role.includes('yönetici');

  if (isObserver) {
    return { allowed: false, isAdmin: false, errorStatus: 403, errorMessage: 'Gözlemci rolü kanıt adı değiştiremez.' };
  }

  if (isAdmin) {
    return { allowed: true, isAdmin: true };
  }

  const { count: assignCount, error: assignErr } = await supabaseAdmin
    .from('kullanici_olcut_atamalari')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', userId)
    .eq('alt_olcut_id', altOlcutId)
    .eq('donem_id', donemId);

  if (assignErr) {
    return { allowed: false, isAdmin: false, errorStatus: 500, errorMessage: 'Ölçüt ataması kontrol edilemedi.' };
  }

  if ((assignCount || 0) > 0) {
    return { allowed: true, isAdmin: false };
  }

  const { data: coordRows, error: coordErr } = await supabaseAdmin
    .from('baslik_koordinatorleri')
    .select('baslik')
    .eq('kullanici_id', userId);

  if (coordErr) {
    return { allowed: false, isAdmin: false, errorStatus: 500, errorMessage: 'Koordinatör yetkisi kontrol edilemedi.' };
  }

  const targetCode = (olcutKod || '').trim().toUpperCase();
  const isCoordinator = (coordRows || []).some((row: any) => {
    const letter = getAssignedLetter(row?.baslik);
    return Boolean(letter && targetCode.startsWith(letter));
  });

  if (!isCoordinator) {
    return { allowed: false, isAdmin: false, errorStatus: 403, errorMessage: 'Bu ölçütün kanıt adını değiştirme yetkiniz bulunmamaktadır.' };
  }

  return { allowed: true, isAdmin: false };
}

export async function GET(request: Request) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseServiceKey || !supabaseAnonKey) {
      return NextResponse.json({ error: 'Sunucu Supabase yapılandırması eksik.' }, { status: 500 });
    }

    const cookieStore = await cookies();
    const supabaseAuth = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll() {},
      },
    });

    const {
      data: { user },
    } = await supabaseAuth.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Yetkisiz erişim. Lütfen giriş yapınız.' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const donemId = (searchParams.get('donem_id') || '').trim();
    const altOlcutIdRaw = (searchParams.get('alt_olcut_id') || '').trim();
    const targetUrl = (searchParams.get('target_url') || '').trim();
    const storagePath = (searchParams.get('storage_path') || '').trim();
    const bucket = (searchParams.get('bucket') || '').trim();

    if (!UUID_REGEX.test(donemId) || !/^\d+$/.test(altOlcutIdRaw)) {
      return NextResponse.json({ error: 'Geçerli donem_id ve alt_olcut_id zorunludur.' }, { status: 400 });
    }
    const altOlcutId = parseInt(altOlcutIdRaw, 10);

    const target = resolveItemStorageTarget({
      url: targetUrl || undefined,
      storagePath: storagePath || undefined,
      bucket: bucket || undefined,
    });
    if (!target) {
      return NextResponse.json({ error: 'Geçersiz kanıt dosya yolu.' }, { status: 400 });
    }

    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    const { data: altOlcut, error: olcutErr } = await supabaseAdmin
      .from('alt_olcutler')
      .select('id, kod')
      .eq('id', altOlcutId)
      .maybeSingle();

    if (olcutErr) {
      return NextResponse.json({ error: olcutErr.message }, { status: 500 });
    }
    if (!altOlcut) {
      return NextResponse.json({ error: 'Alt ölçüt bulunamadı.' }, { status: 404 });
    }

    const access = await verifyCriterionAccess({
      supabaseAdmin,
      userId: user.id,
      donemId,
      altOlcutId,
      olcutKod: altOlcut.kod,
    });
    if (!access.allowed) {
      return NextResponse.json({ error: access.errorMessage }, { status: access.errorStatus || 403 });
    }

    const { data: mapping, error: mapErr } = await supabaseAdmin
      .from('dosya_yetkilendirmeleri')
      .select('alt_olcut_id, donem_id, metadata')
      .eq('bucket', target.bucket)
      .eq('storage_path', target.decodedFilePath)
      .maybeSingle();

    if (mapErr) {
      return NextResponse.json({ error: mapErr.message }, { status: 500 });
    }
    if (
      !mapping ||
      Number(mapping.alt_olcut_id) !== altOlcutId ||
      String(mapping.donem_id) !== donemId
    ) {
      return NextResponse.json({ error: 'Bu dönem ve ölçüt için kanıt yetkilendirme kaydı bulunamadı.' }, { status: 404 });
    }

    const meta = mapping.metadata && typeof mapping.metadata === 'object' ? mapping.metadata : {};
    const displayName =
      typeof meta.display_name === 'string' && meta.display_name.trim() ? meta.display_name.trim() : null;
    const rawVer = meta.display_name_version;
    const version =
      typeof rawVer === 'number' ? rawVer : rawVer && /^\d+$/.test(String(rawVer)) ? Number(rawVer) : 0;

    return NextResponse.json({
      success: true,
      storageKey: target.storageKey,
      displayName,
      version,
    });
  } catch (err: any) {
    console.error('GET /api/kanit/yeniden-adlandir error:', err);
    return NextResponse.json({ error: err?.message || 'Sunucu hatası.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseServiceKey || !supabaseAnonKey) {
      return NextResponse.json({ error: 'Sunucu Supabase yapılandırması eksik.' }, { status: 500 });
    }

    const cookieStore = await cookies();
    const supabaseAuth = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll() {},
      },
    });

    const {
      data: { user },
    } = await supabaseAuth.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Yetkisiz erişim. Lütfen giriş yapınız.' }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const donemId = String(body?.donem_id || '').trim();
    const altOlcutIdRaw = String(body?.alt_olcut_id ?? '').trim();
    const targetUrl = typeof body?.target_url === 'string' ? body.target_url.trim() : '';
    const storagePath = typeof body?.storage_path === 'string' ? body.storage_path.trim() : '';
    const bucket = typeof body?.bucket === 'string' ? body.bucket.trim() : '';
    const newNameRaw = typeof body?.new_name === 'string' ? body.new_name : '';

    if (!UUID_REGEX.test(donemId) || !/^\d+$/.test(altOlcutIdRaw)) {
      return NextResponse.json({ error: 'Geçerli donem_id ve alt_olcut_id zorunludur.' }, { status: 400 });
    }
    const altOlcutId = parseInt(altOlcutIdRaw, 10);

    const target = resolveItemStorageTarget({
      url: targetUrl || undefined,
      storagePath: storagePath || undefined,
      bucket: bucket || undefined,
    });
    if (!target) {
      return NextResponse.json({ error: 'Geçersiz kanıt dosya yolu.' }, { status: 400 });
    }

    const lockedExt = extractLockedExtension(target.decodedFilePath);
    const sanitized = sanitizeEvidenceDisplayName(newNameRaw, lockedExt);
    if (!sanitized.valid) {
      return NextResponse.json({ error: sanitized.error }, { status: 400 });
    }

    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    const [
      { data: period, error: periodErr },
      { data: altOlcut, error: olcutErr },
    ] = await Promise.all([
      supabaseAdmin.from('donemler').select('id, is_active, is_sealed').eq('id', donemId).maybeSingle(),
      supabaseAdmin.from('alt_olcutler').select('id, kod').eq('id', altOlcutId).maybeSingle(),
    ]);

    if (periodErr) {
      return NextResponse.json({ error: periodErr.message }, { status: 500 });
    }
    if (!period) {
      return NextResponse.json({ error: 'Dönem bulunamadı.' }, { status: 404 });
    }
    if (period.is_active !== true || period.is_sealed === true) {
      return NextResponse.json({ error: 'Pasif veya mühürlenmiş dönemde kanıt adı değiştirilemez.' }, { status: 403 });
    }

    if (olcutErr) {
      return NextResponse.json({ error: olcutErr.message }, { status: 500 });
    }
    if (!altOlcut) {
      return NextResponse.json({ error: 'Alt ölçüt bulunamadı.' }, { status: 404 });
    }

    const access = await verifyCriterionAccess({
      supabaseAdmin,
      userId: user.id,
      donemId,
      altOlcutId,
      olcutKod: altOlcut.kod,
    });
    if (!access.allowed) {
      return NextResponse.json({ error: access.errorMessage }, { status: access.errorStatus || 403 });
    }

    // DB yazmadan önce fiziksel dosyanın depolamada varlığını doğrula (silinmiş hayalet kayıt engeli)
    const { data: fileInfo, error: infoErr } = await supabaseAdmin.storage
      .from(target.bucket)
      .info(target.decodedFilePath);

    if (infoErr || !fileInfo || (fileInfo.size ?? 0) <= 0) {
      return NextResponse.json(
        { error: 'Kanıt dosyası depolama alanında bulunamadığı için yeniden adlandırılamadı.' },
        { status: 404 }
      );
    }

    const rpcResult = await executeWithLockRetry(async () => {
      return await supabaseAdmin.rpc('rename_evidence_display_name', {
        p_donem_id: donemId,
        p_alt_olcut_id: altOlcutId,
        p_bucket: target.bucket,
        p_storage_path: target.decodedFilePath,
        p_new_name: sanitized.finalName,
        p_user_id: user.id,
        p_is_admin: access.isAdmin,
      });
    });

    if (rpcResult.error) {
      const msg = rpcResult.error.message || '';
      const code = rpcResult.error.code || '';
      if (RETRYABLE_PG_LOCK_CODES.has(code)) {
        return NextResponse.json(
          { error: 'Eşzamanlı bir kayıt kilidi nedeniyle işlem tamamlanamadı. Lütfen tekrar deneyiniz.' },
          { status: 409 }
        );
      }
      if (msg.includes('E_MAPPING_MISMATCH')) {
        return NextResponse.json(
          { error: 'Bu dosya belirtilen dönem ve ölçüt yetki kaydıyla eşleşmiyor.' },
          { status: 403 }
        );
      }
      if (msg.includes('E_PUKO_LOCKED')) {
        return NextResponse.json(
          { error: 'Kilitli aşamadaki kanıt adı yalnızca yönetici tarafından değiştirilebilir.' },
          { status: 403 }
        );
      }
      if (msg.includes('E_EVIDENCE_NOT_FOUND')) {
        return NextResponse.json(
          { error: 'Yeniden adlandırılacak kanıt ölçüt kayıtlarında bulunamadı.' },
          { status: 404 }
        );
      }
      return NextResponse.json({ error: msg || 'Veritabanı güncelleme hatası.' }, { status: 500 });
    }

    const rpcData = (rpcResult.data || {}) as {
      changed?: boolean;
      version?: number;
      new_name?: string;
      updated_puko_count?: number;
      updated_odr_count?: number;
    };

    const version = Number(rpcData.version || 0);
    let driveStatus: 'updated' | 'not_in_drive' | 'ambiguous' | 'deferred' | 'not_configured' | 'skipped_stale' =
      'not_configured';
    let driveUpdatedCount = 0;

    if (process.env.GOOGLE_SERVICE_ACCOUNT_KEY) {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => {
        controller.abort();
      }, DRIVE_SYNC_TIMEOUT_MS);

      try {
        const driveManager = new UniPukoDriveManager(supabaseAdmin);
        const driveRes = await driveManager.renameEvidenceInDrive({
          iaaKodu: altOlcut.kod,
          storageKey: target.storageKey,
          decodedFilePath: target.decodedFilePath,
          newDisplayName: sanitized.finalName,
          expectedVersion: version > 0 ? version : undefined,
          signal: controller.signal,
        });
        driveStatus = driveRes.status;
        driveUpdatedCount = driveRes.updatedCount;
      } catch (driveErr: any) {
        console.warn('Drive rename deferred:', {
          iaaKodu: altOlcut.kod,
          storageKey: target.storageKey,
          aborted: controller.signal.aborted,
          error: driveErr?.message,
        });
        driveStatus = 'deferred';
      } finally {
        clearTimeout(timeoutHandle);
      }
    }

    return NextResponse.json({
      success: true,
      changed: Boolean(rpcData.changed),
      newName: rpcData.new_name || sanitized.finalName,
      version,
      storageKey: target.storageKey,
      updatedPukoCount: Number(rpcData.updated_puko_count || 0),
      updatedOdrCount: Number(rpcData.updated_odr_count || 0),
      driveStatus,
      driveUpdatedCount,
    });
  } catch (err: any) {
    console.error('POST /api/kanit/yeniden-adlandir error:', err);
    return NextResponse.json({ error: err?.message || 'Sunucu hatası.' }, { status: 500 });
  }
}
