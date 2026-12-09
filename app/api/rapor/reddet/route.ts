import { NextResponse } from 'next/server';
import { sendSingleEmail, createRejectionEmailHtml } from '@/lib/email';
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
    const { raporId, redNedeni, altOlcutId, donemId } = body;

    if (!raporId || typeof raporId !== 'string') {
      return NextResponse.json({ error: 'Geçerli bir raporId zorunludur.' }, { status: 400 });
    }

    const trimmedReason = (typeof redNedeni === 'string' ? redNedeni : '').trim();
    if (trimmedReason.length < 5 || trimmedReason.length > 1000) {
      return NextResponse.json(
        { error: 'Ret gerekçesi en az 5, en fazla 1000 karakter olmalıdır.' },
        { status: 400 }
      );
    }

    // 2. Raporun varlığını çek ve opsiyonel kapsam argümanlarıyla tutarlılığını doğrula
    const { data: report, error: reportFetchError } = await supabaseAdmin
      .from('ozdegerlendirme_raporlari')
      .select('id, alt_olcut_id, donem_id, onay_durumu, red_nedeni')
      .eq('id', raporId)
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

    const parsedAltOlcutId = Number(report.alt_olcut_id);
    if (!Number.isInteger(parsedAltOlcutId) || parsedAltOlcutId <= 0) {
      return NextResponse.json({ error: 'Raporun alt ölçüt kimliği geçersiz.' }, { status: 400 });
    }

    // 3. Aktif/mühürsüz dönem ve Admin / Başlık Koordinatörü yetki kontrolü
    const auth = await authorizeCriterionApproval({
      donemId: String(report.donem_id),
      altOlcutId: parsedAltOlcutId,
      authContext: { userId: sessionUserId, supabaseAdmin },
    });
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { userId, altOlcut } = auth;

    // 3. Tek atomik RPC ile dönem kilidi altında ÖDR + tüm kapsam PUKÖ satırlarını reddet
    const rpcResult = await executeWithLockRetry(async () => {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), RPC_ABORT_TIMEOUT_MS);
      try {
        return await supabaseAdmin
          .rpc('set_odr_and_puko_approval_status', {
            p_donem_id: String(report.donem_id),
            p_alt_olcut_id: parsedAltOlcutId,
            p_decision: 'reject',
            p_rapor_id: raporId,
            p_red_nedeni: trimmedReason,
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
      id?: string;
      duplicate?: boolean;
      odr?: Record<string, any> | null;
      updated_puko_count?: number;
    };

    // 4. Yinelenen çağrıysa log, bildirim ve e-posta yan etkilerini tekrar üretme
    if (!shouldRunApprovalSideEffects(rpcPayload)) {
      return NextResponse.json({
        success: true,
        duplicate: true,
        message: 'Rapor zaten bu gerekçeyle reddedilmiş durumda.',
      });
    }

    await logAction({
      supabase: supabaseAdmin,
      userId,
      islemTipi: 'UPDATE',
      tabloAdi: 'ozdegerlendirme_raporlari (red)',
      kayitId: report.id,
      yeniVeri: {
        durum: 'Reddedildi',
        alt_olcut_id: report.alt_olcut_id,
        red_nedeni: trimmedReason,
      },
    });

    // 5. Dahili bildirimler tablosuna kayıt
    const { data: atamalar } = await supabaseAdmin
      .from('kullanici_olcut_atamalari')
      .select('user_id')
      .eq('alt_olcut_id', parsedAltOlcutId)
      .eq('donem_id', String(report.donem_id));

    const targetUserIds = Array.from(
      new Set((atamalar || []).map((a: any) => a.user_id).filter(Boolean))
    );

    try {
      if (targetUserIds.length > 0) {
        await supabaseAdmin.from('bildirimler').insert(
          targetUserIds.map((targetUserId) => ({
            gonderen_id: userId,
            alici_id: targetUserId,
            mesaj: `${altOlcut?.kod || 'Alt Ölçüt'} Değerlendirmesi REDDEDİLDİ. Neden: ${trimmedReason}`,
            tip: 'red',
            ilgili_kayit_id: String(report.alt_olcut_id),
          }))
        );
      } else {
        await supabaseAdmin.from('bildirimler').insert({
          gonderen_id: userId,
          alici_id: null,
          mesaj: `${altOlcut?.kod || 'Alt Ölçüt'} Değerlendirmesi REDDEDİLDİ. Neden: ${trimmedReason}`,
          tip: 'red',
          ilgili_kayit_id: String(report.alt_olcut_id),
        });
      }
    } catch (notifErr) {
      console.warn('[REJECT] Dahili bildirim kaydı uyarısı:', notifErr);
    }

    // 6. E-posta gönderimi (yalnızca tüm veritabanı işlemleri bittikten sonra)
    if (targetUserIds.length > 0) {
      const { data: targetProfiles } = await supabaseAdmin
        .from('profiller')
        .select('email, ad_soyad')
        .in('id', targetUserIds);

      for (const targetProfile of targetProfiles || []) {
        if (targetProfile?.email && targetProfile.email.includes('@')) {
          const appUrl = (
            process.env.APP_URL ||
            process.env.NEXT_PUBLIC_APP_URL ||
            'https://abys.ilahiyat.ogu.edu.tr'
          ).replace(/\/+$/, '');
          const emailHtml = createRejectionEmailHtml({
            hocaAdi: targetProfile.ad_soyad || 'Öğretim Elemanımız',
            olcutKodu: altOlcut?.kod || 'Alt Ölçüt',
            olcutAdi: altOlcut?.olcut_adi || '',
            redNedeni: trimmedReason,
            appUrl,
          });

          await sendSingleEmail({
            to: targetProfile.email,
            subject: `[ESOGÜ ABYS] ${altOlcut?.kod || 'Ölçüt'} Özdeğerlendirme Raporu Revizyon Talebi`,
            html: emailHtml,
          }).catch((err) => {
            console.warn('[REJECT EMAIL] E-posta gönderiminde hata (DB işlemi korundu):', err);
          });
        }
      }
    }

    return NextResponse.json({
      success: true,
      duplicate: false,
      updated_puko_count: rpcPayload.updated_puko_count ?? 0,
    });
  } catch (error: any) {
    console.error('[REJECT ROUTE] Beklenmeyen hata:', error);
    if (error?.code && RETRYABLE_PG_LOCK_CODES.has(error.code)) {
      return NextResponse.json(
        { error: 'Eşzamanlı kayıt kilidi nedeniyle işlem tamamlanamadı. Lütfen tekrar deneyiniz.' },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: error?.message || 'İşlem sırasında beklenmeyen bir hata oluştu.' },
      { status: 500 }
    );
  }
}
