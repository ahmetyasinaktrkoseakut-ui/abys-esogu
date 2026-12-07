import { NextResponse } from 'next/server';
import { logAction } from '@/lib/logger';
import { executeWithLockRetry, RETRYABLE_PG_LOCK_CODES } from '@/lib/kanitAdlandirma';
import {
  mapApprovalRpcErrorToHttp,
  shouldRunApprovalSideEffects,
  validateApprovalScopeConsistency,
} from '@/lib/odrKanitSync';
import {
  authorizeCriterionApproval,
  getAuthenticatedAdminContext,
} from '@/lib/server/criterionAuth';

const RPC_ABORT_TIMEOUT_MS = 8500;

export async function POST(request: Request) {
  try {
    // 1. Herhangi bir veritabanı sorgusundan önce oturumu doğrula
    const authContext = await getAuthenticatedAdminContext();
    if (!authContext.ok) {
      return NextResponse.json({ error: authContext.error }, { status: authContext.status });
    }
    const { userId: sessionUserId, supabaseAdmin } = authContext;

    const body = await request.json().catch(() => ({}));
    const { raporId, altOlcutId, donemId, bildirimMesaj } = body;

    const hasRaporId = typeof raporId === 'string' && raporId.trim().length > 0;
    const trimmedRaporId = hasRaporId ? raporId.trim() : null;

    let resolvedAltOlcutId: number | null = null;
    let resolvedDonemId = '';

    if (trimmedRaporId) {
      const { data: report, error: reportFetchError } = await supabaseAdmin
        .from('ozdegerlendirme_raporlari')
        .select('id, alt_olcut_id, donem_id')
        .eq('id', trimmedRaporId)
        .maybeSingle();

      if (reportFetchError || !report) {
        return NextResponse.json({ error: 'Belirtilen rapor bulunamadı.' }, { status: 404 });
      }

      const scopeCheck = validateApprovalScopeConsistency({
        report,
        altOlcutId,
        donemId,
      });
      if (!scopeCheck.valid) {
        return NextResponse.json({ error: scopeCheck.error }, { status: 400 });
      }

      const parsed = Number(report.alt_olcut_id);
      if (!Number.isInteger(parsed) || parsed <= 0 || !report.donem_id) {
        return NextResponse.json({ error: 'Raporun ölçüt/dönem kapsamı geçersiz.' }, { status: 400 });
      }
      resolvedAltOlcutId = parsed;
      resolvedDonemId = String(report.donem_id);
    } else {
      const parsedAlt =
        altOlcutId !== undefined && /^\d+$/.test(String(altOlcutId).trim())
          ? parseInt(String(altOlcutId).trim(), 10)
          : null;
      const safeDonemId = typeof donemId === 'string' && donemId.trim() ? donemId.trim() : '';

      if (!parsedAlt || !safeDonemId) {
        return NextResponse.json(
          { error: 'Onay işlemi için raporId veya (altOlcutId ve donemId) zorunludur.' },
          { status: 400 }
        );
      }
      resolvedAltOlcutId = parsedAlt;
      resolvedDonemId = safeDonemId;
    }

    // 2. Aktif/mühürsüz dönem ve Admin / Başlık Koordinatörü yetki kontrolü
    const auth = await authorizeCriterionApproval({
      donemId: resolvedDonemId,
      altOlcutId: resolvedAltOlcutId,
      authContext: { userId: sessionUserId, supabaseAdmin },
    });
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { userId, altOlcut } = auth;

    // 3. Tek atomik RPC ile dönem kilidi altında ÖDR + tüm kapsam PUKÖ satırlarını onayla
    const rpcResult = await executeWithLockRetry(async () => {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), RPC_ABORT_TIMEOUT_MS);
      try {
        return await supabaseAdmin
          .rpc('set_odr_and_puko_approval_status', {
            p_donem_id: resolvedDonemId,
            p_alt_olcut_id: resolvedAltOlcutId,
            p_decision: 'approve',
            p_rapor_id: trimmedRaporId,
            p_red_nedeni: null,
          })
          .abortSignal(controller.signal);
      } finally {
        clearTimeout(timeoutHandle);
      }
    });

    if (rpcResult.error) {
      const mapped = mapApprovalRpcErrorToHttp(rpcResult.error);
      if (mapped) {
        return NextResponse.json({ error: mapped.error }, { status: mapped.status });
      }
      throw rpcResult.error;
    }

    const rpcPayload = (rpcResult.data || {}) as {
      id?: string | null;
      duplicate?: boolean;
      odr?: Record<string, any> | null;
      updated_puko_count?: number;
    };

    // 4. Yinelenen çağrıysa log ve bildirim yan etkilerini tekrar üretme
    if (!shouldRunApprovalSideEffects(rpcPayload)) {
      return NextResponse.json({
        success: true,
        duplicate: true,
        odr: rpcPayload.odr ?? null,
        updated_puko_count: 0,
        message: 'Rapor zaten onaylı durumda.',
      });
    }

    await logAction({
      supabase: supabaseAdmin,
      userId,
      islemTipi: 'UPDATE',
      tabloAdi: 'ozdegerlendirme_raporlari (onay)',
      kayitId: String(rpcPayload.id || trimmedRaporId || resolvedAltOlcutId),
      yeniVeri: {
        durum: 'Onaylandı',
        alt_olcut_id: String(resolvedAltOlcutId),
      },
    });

    // 5. Dahili bildirim alıcılarını yalnızca sunucu tarafından çöz
    const finalMessage =
      typeof bildirimMesaj === 'string' && bildirimMesaj.trim().length > 0
        ? bildirimMesaj.trim()
        : `${altOlcut?.kod || 'Alt Ölçüt'} Değerlendirmesi ONAYLANDI.`;

    const { data: atamalar } = await supabaseAdmin
      .from('kullanici_olcut_atamalari')
      .select('user_id')
      .eq('alt_olcut_id', resolvedAltOlcutId)
      .eq('donem_id', resolvedDonemId);

    let recipientIds: (string | null)[] = Array.from(
      new Set((atamalar || []).map((a: any) => a.user_id).filter(Boolean))
    );
    if (recipientIds.length === 0) {
      recipientIds = [null];
    }

    try {
      await supabaseAdmin.from('bildirimler').insert(
        recipientIds.map((aliciId) => ({
          gonderen_id: userId,
          alici_id: aliciId,
          mesaj: finalMessage,
          tip: 'onay',
          ilgili_kayit_id: String(resolvedAltOlcutId),
        }))
      );
    } catch (notifErr) {
      console.warn('[APPROVE] Dahili bildirim kaydı uyarısı:', notifErr);
    }

    return NextResponse.json({
      success: true,
      duplicate: false,
      odr: rpcPayload.odr ?? null,
      updated_puko_count: rpcPayload.updated_puko_count ?? 0,
    });
  } catch (error: any) {
    console.error('[APPROVE ROUTE] Beklenmeyen hata:', error);
    if (error?.code && RETRYABLE_PG_LOCK_CODES.has(error.code)) {
      return NextResponse.json(
        { error: 'Eşzamanlı kayıt kilidi nedeniyle işlem tamamlanamadı. Lütfen tekrar deneyiniz.' },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: error?.message || 'Onay işlemi sırasında beklenmeyen bir hata oluştu.' },
      { status: 500 }
    );
  }
}
