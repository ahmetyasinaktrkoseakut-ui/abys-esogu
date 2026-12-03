import { NextResponse } from 'next/server';
import { logAction } from '@/lib/logger';
import { executeWithLockRetry, RETRYABLE_PG_LOCK_CODES } from '@/lib/kanitAdlandirma';
import {
  determinePukoSaveMode,
  extractEvidenceIdentities,
  validateBaseEvidenceIdentitiesPayload,
} from '@/lib/odrKanitSync';
import { authorizeCriterionWrite } from '@/lib/server/criterionAuth';

const ALLOWED_PUKO_STAGES = new Set(['planlama', 'uygulama', 'kontrol', 'onlem', 'olgunluk']);
const RPC_ABORT_TIMEOUT_MS = 8500;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const {
      alt_olcut_id,
      donem_id,
      puko_asamasi,
      aciklama,
      risk_analizi,
      ust_birim_onerileri,
      kanit_dosyalari,
      base_evidence_identities,
    } = body;

    const parsedAltOlcutId =
      alt_olcut_id !== undefined && /^\d+$/.test(String(alt_olcut_id).trim())
        ? parseInt(String(alt_olcut_id).trim(), 10)
        : null;
    const safeDonemId = typeof donem_id === 'string' && donem_id.trim() ? donem_id.trim() : '';
    const stage = typeof puko_asamasi === 'string' ? puko_asamasi.trim().toLowerCase() : '';

    if (!parsedAltOlcutId || !safeDonemId || !ALLOWED_PUKO_STAGES.has(stage)) {
      return NextResponse.json(
        { error: 'alt_olcut_id, donem_id ve geçerli bir puko_asamasi zorunludur.' },
        { status: 400 }
      );
    }

    const auth = await authorizeCriterionWrite({
      donemId: safeDonemId,
      altOlcutId: parsedAltOlcutId,
    });
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { supabaseAdmin, userId, isAdmin } = auth;

    // 1. Mevcut PUKÖ kaydını oku (full vs evidence_only kararını SUNUCU verir)
    const { data: existingRecord, error: existingErr } = await supabaseAdmin
      .from('puko_degerlendirmeleri')
      .select('*')
      .eq('alt_olcut_id', parsedAltOlcutId)
      .eq('donem_id', safeDonemId)
      .eq('puko_asamasi', stage)
      .maybeSingle();

    if (existingErr) {
      throw existingErr;
    }

    // 2. Temel kanıt kimlik listesi (base_evidence_identities) ZORUNLUDUR
    const baseCheck = validateBaseEvidenceIdentitiesPayload(base_evidence_identities);
    if (!baseCheck.valid) {
      return NextResponse.json(
        {
          error:
            'Kanıt temel listesi eksik veya güncel değil; verilerinizin üzerine yazılmaması için işlem durduruldu. Sayfayı yenileyip tekrar deneyiniz.',
          code: 'E_EVIDENCE_CONFLICT',
        },
        { status: 409 }
      );
    }

    const clientKanitlar = Array.isArray(kanit_dosyalari)
      ? kanit_dosyalari
      : existingRecord?.kanit_dosyalari ?? [];

    const saveMode = determinePukoSaveMode({
      existingRecord: existingRecord || null,
      incoming: {
        aciklama,
        risk_analizi,
        ust_birim_onerileri,
      },
    });

    if (saveMode === 'evidence_only' && !existingRecord?.id) {
      return NextResponse.json(
        { error: 'Güncellenecek PUKÖ aşama kaydı bulunamadı.' },
        { status: 404 }
      );
    }

    // 3. Atomik 3 yollu PUKÖ kanıt birleştirme RPC'si
    const rpcResult = await executeWithLockRetry(async () => {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), RPC_ABORT_TIMEOUT_MS);
      try {
        return await supabaseAdmin
          .rpc('save_puko_with_evidence_merge', {
            p_donem_id: safeDonemId,
            p_alt_olcut_id: parsedAltOlcutId,
            p_puko_asamasi: stage,
            p_client_kanitlar: clientKanitlar,
            p_base_identities: baseCheck.identities,
            p_save_mode: saveMode,
            p_aciklama: saveMode === 'full' ? aciklama ?? existingRecord?.aciklama ?? '' : null,
            p_risk_analizi:
              saveMode === 'full' && risk_analizi !== undefined ? risk_analizi : null,
            p_update_risk_analizi: saveMode === 'full' && risk_analizi !== undefined,
            p_ust_birim_onerileri:
              saveMode === 'full' && ust_birim_onerileri !== undefined
                ? ust_birim_onerileri
                : null,
            p_update_ust_birim: saveMode === 'full' && ust_birim_onerileri !== undefined,
            p_user_id: userId,
            p_is_admin: isAdmin,
          })
          .abortSignal(controller.signal);
      } finally {
        clearTimeout(timeoutHandle);
      }
    });

    if (rpcResult.error) {
      const code = rpcResult.error.code || '';
      const message = rpcResult.error.message || '';

      if (message.includes('E_EVIDENCE_CONFLICT')) {
        return NextResponse.json(
          {
            error:
              'Kanıt listesinde eşzamanlı değişiklik veya belirsiz kimlik tespit edildi. Girdiğiniz metinler korunmuştur; lütfen sayfayı yenileyip güncel veriyi alarak tekrar kaydediniz.',
            code: 'E_EVIDENCE_CONFLICT',
          },
          { status: 409 }
        );
      }
      if (RETRYABLE_PG_LOCK_CODES.has(code)) {
        return NextResponse.json(
          { error: 'Eşzamanlı kayıt kilidi nedeniyle işlem tamamlanamadı. Lütfen tekrar deneyiniz.' },
          { status: 409 }
        );
      }
      if (message.includes('E_PUKO_LOCKED')) {
        return NextResponse.json(
          { error: 'Bu PUKÖ aşaması kilitlidir; değişiklik yalnızca yönetici tarafından yapılabilir.' },
          { status: 403 }
        );
      }
      if (message.includes('E_PERIOD_SEALED') || message.includes('E_PERIOD_INACTIVE')) {
        return NextResponse.json({ error: 'Bu dönemde değişiklik yetkiniz bulunmamaktadır.' }, { status: 403 });
      }
      if (message.includes('E_PUKO_NOT_FOUND')) {
        return NextResponse.json({ error: 'PUKÖ aşama kaydı bulunamadı.' }, { status: 404 });
      }
      throw rpcResult.error;
    }

    const payload = (rpcResult.data || {}) as {
      id?: number;
      created?: boolean;
      save_mode?: string;
      data?: Record<string, any>;
    };
    const savedRecord = payload.data || {};
    const mergedKanitlar = Array.isArray(savedRecord.kanit_dosyalari)
      ? savedRecord.kanit_dosyalari
      : [];

    // YALNIZCA KAYIT BAŞARILI OLDUKTAN SONRA LOGACTION ÇALIŞIR
    await logAction({
      supabase: supabaseAdmin,
      userId,
      islemTipi: payload.created ? 'INSERT' : 'UPDATE',
      tabloAdi: 'puko_degerlendirmeleri',
      kayitId: savedRecord.id ? String(savedRecord.id) : payload.id ? String(payload.id) : undefined,
      eskiVeri: existingRecord || null,
      yeniVeri: savedRecord,
      detay:
        saveMode === 'evidence_only'
          ? `PUKÖ (${stage}) kanıt listesi güvenli birleştirme ile güncellendi`
          : `PUKÖ Değerlendirmesi Güncellendi (${stage})`,
    });

    return NextResponse.json({
      success: true,
      save_mode: saveMode,
      data: savedRecord,
      base_evidence_identities: extractEvidenceIdentities(mergedKanitlar),
    });
  } catch (error: any) {
    console.error('Save PUKO API error:', error);
    if (error?.code && RETRYABLE_PG_LOCK_CODES.has(error.code)) {
      return NextResponse.json(
        { error: 'Eşzamanlı kayıt kilidi nedeniyle işlem tamamlanamadı. Lütfen tekrar deneyin.' },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: error.message || 'PUKÖ aşaması kaydedilirken bir hata oluştu.' },
      { status: 500 }
    );
  }
}
