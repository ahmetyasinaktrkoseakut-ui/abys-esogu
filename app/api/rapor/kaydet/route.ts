import { NextResponse } from 'next/server';
import { logAction } from '@/lib/logger';
import { executeWithLockRetry, RETRYABLE_PG_LOCK_CODES } from '@/lib/kanitAdlandirma';
import {
  determineOdrSaveMode,
  extractEvidenceIdentities,
  validateBaseEvidenceIdentitiesPayload,
} from '@/lib/odrKanitSync';
import { authorizeCriterionWrite } from '@/lib/server/criterionAuth';

const RPC_ABORT_TIMEOUT_MS = 8500;

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const {
      alt_olcut_id,
      donem_id,
      icerik,
      icerik_en,
      kanitlar,
      base_evidence_identities,
      birim_anket_degerlendirmesi,
      yonetici_anket_analizi,
    } = body;

    const parsedAltOlcutId =
      alt_olcut_id !== undefined && /^\d+$/.test(String(alt_olcut_id).trim())
        ? parseInt(String(alt_olcut_id).trim(), 10)
        : null;
    const safeDonemId = typeof donem_id === 'string' && donem_id.trim() ? donem_id.trim() : '';

    if (!parsedAltOlcutId || !safeDonemId) {
      return NextResponse.json({ error: 'alt_olcut_id ve donem_id zorunludur.' }, { status: 400 });
    }

    const auth = await authorizeCriterionWrite({
      donemId: safeDonemId,
      altOlcutId: parsedAltOlcutId,
    });
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { supabaseAdmin, userId, isAdmin } = auth;

    // 1. ÖDR mevcut kaydını oku (full vs evidence_only kararını SUNUCU verir)
    const { data: existingRecord, error: existingErr } = await supabaseAdmin
      .from('ozdegerlendirme_raporlari')
      .select('*')
      .eq('alt_olcut_id', String(parsedAltOlcutId))
      .eq('donem_id', safeDonemId)
      .order('olusturulma_tarihi', { ascending: false })
      .limit(1)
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

    const clientKanitlar = Array.isArray(kanitlar) ? kanitlar : existingRecord?.kanitlar ?? [];
    const saveMode = determineOdrSaveMode({
      existingRecord: existingRecord || null,
      incoming: {
        icerik,
        icerik_en,
        birim_anket_degerlendirmesi,
        yonetici_anket_analizi,
      },
    });

    if (saveMode === 'evidence_only' && !existingRecord?.id) {
      return NextResponse.json(
        { error: 'Henüz oluşturulmuş bir ÖDR kaydı bulunamadı. Önce raporu oluşturup kaydediniz.' },
        { status: 404 }
      );
    }

    // 3. Atomik 3 yollu kanıt birleştirme + onay_durumu/red_nedeni korumalı kayıt RPC'si
    const rpcResult = await executeWithLockRetry(async () => {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), RPC_ABORT_TIMEOUT_MS);
      try {
        return await supabaseAdmin
          .rpc('save_odr_with_evidence_merge', {
            p_donem_id: safeDonemId,
            p_alt_olcut_id: parsedAltOlcutId,
            p_client_kanitlar: clientKanitlar,
            p_base_identities: baseCheck.identities,
            p_save_mode: saveMode,
            p_icerik: saveMode === 'full' ? icerik ?? existingRecord?.icerik ?? '' : null,
            p_icerik_en: saveMode === 'full' ? icerik_en ?? existingRecord?.icerik_en ?? '' : null,
            p_birim_anket:
              saveMode === 'full' && birim_anket_degerlendirmesi !== undefined
                ? birim_anket_degerlendirmesi
                : null,
            p_yonetici_anket:
              saveMode === 'full' && yonetici_anket_analizi !== undefined
                ? yonetici_anket_analizi
                : null,
            p_update_birim_anket: saveMode === 'full' && birim_anket_degerlendirmesi !== undefined,
            p_update_yonetici_anket: saveMode === 'full' && yonetici_anket_analizi !== undefined,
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
              'Kanıt listesinde eşzamanlı değişiklik veya belirsiz kimlik tespit edildi. Form metinleriniz korunmuştur; lütfen sayfayı yenileyip güncel kanıtları alarak tekrar kaydediniz.',
            code: 'E_EVIDENCE_CONFLICT',
          },
          { status: 409 }
        );
      }
      if (RETRYABLE_PG_LOCK_CODES.has(code)) {
        return NextResponse.json(
          { error: 'Eşzamanlı bir kanıt veya rapor kilidi nedeniyle kayıt tamamlanamadı. Lütfen tekrar deneyiniz.' },
          { status: 409 }
        );
      }
      if (message.includes('E_PERIOD_SEALED') || message.includes('E_PERIOD_INACTIVE')) {
        return NextResponse.json({ error: 'Bu dönemde rapor güncelleme yetkiniz bulunmamaktadır.' }, { status: 403 });
      }
      if (message.includes('E_ODR_NOT_FOUND')) {
        return NextResponse.json({ error: 'ÖDR kaydı bulunamadı.' }, { status: 404 });
      }
      throw rpcResult.error;
    }

    const payload = (rpcResult.data || {}) as {
      id?: string;
      created?: boolean;
      save_mode?: string;
      data?: Record<string, any>;
    };
    const savedRecord = payload.data || {};
    const mergedKanitlar = Array.isArray(savedRecord.kanitlar) ? savedRecord.kanitlar : [];

    // YALNIZCA RPC BAŞARILI OLDUKTAN SONRA LOGACTION ÇALIŞIR
    await logAction({
      supabase: supabaseAdmin,
      userId,
      islemTipi: payload.created ? 'INSERT' : 'UPDATE',
      tabloAdi: 'ozdegerlendirme_raporlari',
      kayitId: savedRecord.id || payload.id,
      eskiVeri: existingRecord || null,
      yeniVeri: savedRecord,
      detay:
        saveMode === 'evidence_only'
          ? 'ÖDR kanıt listesi güvenli birleştirme ile güncellendi'
          : 'ÖDR raporu güvenli birleştirme ile kaydedildi',
    });

    return NextResponse.json({
      success: true,
      save_mode: saveMode,
      data: savedRecord,
      base_evidence_identities: extractEvidenceIdentities(mergedKanitlar),
    });
  } catch (error: any) {
    console.error('Save report API error:', error);
    if (error?.code && RETRYABLE_PG_LOCK_CODES.has(error.code)) {
      return NextResponse.json(
        { error: 'Eşzamanlı bir kanıt veya rapor kilidi nedeniyle kayıt tamamlanamadı. Lütfen tekrar deneyin.' },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: error.message || 'Rapor kaydedilirken bir hata oluştu.' }, { status: 500 });
  }
}
