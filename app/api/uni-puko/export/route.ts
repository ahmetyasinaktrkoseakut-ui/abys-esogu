import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import {
  generateCriterionDocxBuffer,
  generateMergedAllCriteriaDocxBuffer,
  CriterionFormInput,
  ResolvedEvidenceItem,
} from '@/lib/uni-puko/docx-generator';
import {
  UniPukoDriveManager,
  PukoStageKey,
  detectStageFromUrl,
  DriveAmbiguousMatchError,
} from '@/lib/uni-puko/drive-service';
import { resolveItemStorageTarget } from '@/lib/kanitAdlandirma';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function formatTrDate(isoOrDate?: string | null): string {
  if (!isoOrDate) {
    return new Date().toLocaleDateString('tr-TR');
  }
  const d = new Date(isoOrDate);
  if (isNaN(d.getTime())) {
    return new Date().toLocaleDateString('tr-TR');
  }
  return d.toLocaleDateString('tr-TR');
}

export async function GET(request: NextRequest) {
  return handleExport(request);
}

export async function POST(request: NextRequest) {
  return handleExport(request);
}

async function handleExport(request: NextRequest) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

    const cookieStore = await cookies();
    const supabaseAuth = createServerClient(supabaseUrl, supabaseAnonKey, {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll() {},
      },
    });

    // 1. Sunucu Tarafı Oturum ve Yönetici Rol Kontrolü
    const {
      data: { user },
      error: authErr,
    } = await supabaseAuth.auth.getUser();

    if (authErr || !user) {
      return NextResponse.json({ error: 'Oturum açmanız gerekmektedir.' }, { status: 401 });
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: profile, error: profileErr } = await supabaseAdmin
      .from('profiller')
      .select('rol')
      .eq('id', user.id)
      .maybeSingle();

    if (profileErr) {
      throw new Error(`Kullanıcı rolü doğrulanamadı: ${profileErr.message}`);
    }

    const role = profile?.rol?.toLowerCase() || '';
    const isAdmin = role.includes('yonetici') || role.includes('yönetici') || role.includes('admin');

    if (!isAdmin) {
      return NextResponse.json({ error: 'Bu işlem yalnızca sistem yöneticileri tarafından yapılabilir.' }, { status: 403 });
    }

    // 2. Aktif Dönemi Bul
    const { data: activePeriod, error: periodErr } = await supabaseAdmin
      .from('donemler')
      .select('id, donem_adi, is_active')
      .eq('is_active', true)
      .maybeSingle();

    if (periodErr) {
      throw new Error(`Aktif dönem sorgulanamadı: ${periodErr.message}`);
    }

    if (!activePeriod) {
      return NextResponse.json({ error: 'Sistemde aktif dönem bulunamadı.' }, { status: 400 });
    }

    const searchParams = request.nextUrl.searchParams;
    const altOlcutIdParam = searchParams.get('alt_olcut_id');
    const isAll = searchParams.get('all') === 'true';

    if (!altOlcutIdParam && !isAll) {
      return NextResponse.json({ error: 'alt_olcut_id veya all=true parametresi gereklidir.' }, { status: 400 });
    }

    // 3. Onaylanmış ÖDR Kayıtlarını Çek (onay_durumu = 'onaylandi')
    let odrQuery = supabaseAdmin
      .from('ozdegerlendirme_raporlari')
      .select('id, alt_olcut_id, donem_id, icerik, kanitlar, olusturulma_tarihi, onay_durumu, birim_anket_degerlendirmesi')
      .eq('donem_id', activePeriod.id)
      .eq('onay_durumu', 'onaylandi');

    if (altOlcutIdParam && !isAll) {
      odrQuery = odrQuery.eq('alt_olcut_id', String(altOlcutIdParam));
    }

    const { data: approvedOdrs, error: odrErr } = await odrQuery;
    if (odrErr) {
      throw new Error(`Özdeğerlendirme raporları çekilemedi: ${odrErr.message}`);
    }

    if (!approvedOdrs || approvedOdrs.length === 0) {
      return NextResponse.json(
        { error: 'Seçilen kriter(ler) için aktif dönemde onaylanmış Özdeğerlendirme Raporu bulunamadı.' },
        { status: 404 }
      );
    }

    const targetAltOlcutIds = approvedOdrs.map(o => Number(o.alt_olcut_id));

    // 4. İlgili Alt Ölçüt, PUKÖ (durum = 'Onaylandı'), Eylem Planı ve Atama Verilerini Çek
    const [
      { data: altOlcutler, error: altOlcutErr },
      { data: pukoRecords, error: pukoErr },
      { data: eylemPlanlari, error: eylemErr },
      { data: atamalar, error: atamaErr },
      { data: profiller, error: profillerErr },
      { data: dosyaYetkileri, error: dosyaYetkiErr },
    ] = await Promise.all([
      supabaseAdmin
        .from('alt_olcutler')
        .select('id, kod, olcut_adi, kalite_el_kitabi')
        .in('id', targetAltOlcutIds),
      supabaseAdmin
        .from('puko_degerlendirmeleri')
        .select('id, alt_olcut_id, puko_asamasi, durum, olgunluk_puani, aciklama, kanit_dosyalari, olusturulma_tarihi, user_id')
        .eq('donem_id', activePeriod.id)
        .eq('durum', 'Onaylandı')
        .in('alt_olcut_id', targetAltOlcutIds)
        .in('puko_asamasi', [
          'planlama',
          'uygulama',
          'kontrol',
          'onlem',
          'olgunluk',
          'Planlama',
          'Uygulama',
          'Kontrol',
          'Onlem',
          'Olgunluk',
        ]),
      supabaseAdmin
        .from('eylem_planlari')
        .select('alt_olcut_id, iyilestirme_alani, eylem_faaliyet')
        .eq('donem_id', activePeriod.id)
        .in('alt_olcut_id', targetAltOlcutIds),
      supabaseAdmin
        .from('kullanici_olcut_atamalari')
        .select('alt_olcut_id, user_id')
        .eq('donem_id', activePeriod.id)
        .in('alt_olcut_id', targetAltOlcutIds),
      supabaseAdmin.from('profiller').select('id, ad_soyad'),
      supabaseAdmin
        .from('dosya_yetkilendirmeleri')
        .select('bucket, storage_path, alt_olcut_id, metadata')
        .eq('donem_id', activePeriod.id)
        .in('alt_olcut_id', targetAltOlcutIds),
    ]);

    if (altOlcutErr) {
      throw new Error(`Alt ölçüt bilgileri çekilemedi: ${altOlcutErr.message}`);
    }
    if (pukoErr) {
      throw new Error(`PUKÖ aşama değerlendirmeleri çekilemedi: ${pukoErr.message}`);
    }
    if (eylemErr) {
      throw new Error(`Eylem planı bilgileri çekilemedi: ${eylemErr.message}`);
    }
    if (atamaErr) {
      throw new Error(`Ölçüt sorumlu atamaları çekilemedi: ${atamaErr.message}`);
    }
    if (profillerErr) {
      throw new Error(`Sorumlu profil bilgileri çekilemedi: ${profillerErr.message}`);
    }
    if (dosyaYetkiErr) {
      throw new Error(`Dosya yetkilendirme metadata bilgileri çekilemedi: ${dosyaYetkiErr.message}`);
    }

    const authMetaByStorageKey = new Map<string, { displayName?: string; version?: number }>();
    (dosyaYetkileri || []).forEach((dy: any) => {
      if (!dy?.bucket || !dy?.storage_path) return;
      const meta = dy.metadata && typeof dy.metadata === 'object' ? dy.metadata : {};
      const disp = typeof meta.display_name === 'string' && meta.display_name.trim() ? meta.display_name.trim() : undefined;
      const rawVer = meta.display_name_version;
      const ver = typeof rawVer === 'number' ? rawVer : rawVer && /^\d+$/.test(String(rawVer)) ? Number(rawVer) : undefined;
      if (disp || ver) {
        authMetaByStorageKey.set(`${dy.bucket}/${dy.storage_path}`, { displayName: disp, version: ver });
      }
    });

    const profilMap = new Map<string, string>();
    (profiller || []).forEach(p => {
      if (p.id && p.ad_soyad) profilMap.set(p.id, p.ad_soyad.trim());
    });

    const altOlcutMap = new Map<number, any>();
    (altOlcutler || []).forEach(a => altOlcutMap.set(Number(a.id), a));

    const driveManager = new UniPukoDriveManager(supabaseAdmin);

    const buildFormInputForOdr = async (odr: any): Promise<CriterionFormInput> => {
      const altId = Number(odr.alt_olcut_id);
      const altOlcut = altOlcutMap.get(altId);
      if (!altOlcut) {
        throw new Error(`Alt ölçüt kaydı bulunamadı (alt_olcut_id: ${altId}).`);
      }
      const iaaKodu = (altOlcut.kod || `OLCUT_${altId}`).trim();
      const iaaAdi = (altOlcut.olcut_adi || '').trim();
      const kek = altOlcut.kalite_el_kitabi || {};

      // Eylem planı iyileştirme alanı
      const eylemRows = (eylemPlanlari || []).filter(e => Number(e.alt_olcut_id) === altId);
      const iyilestirmeAlanlari = Array.from(
        new Set(
          eylemRows
            .map(e => (e.iyilestirme_alani || '').trim())
            .filter(Boolean)
        )
      );
      const faaliyetAdi =
        iyilestirmeAlanlari.length > 0 ? iyilestirmeAlanlari.join(' / ') : `${iaaKodu} - ${iaaAdi}`;

      // Sorumlu hoca
      const atamaRow = (atamalar || []).find(a => Number(a.alt_olcut_id) === altId);
      const sorumluAdSoyad =
        (atamaRow?.user_id && profilMap.get(atamaRow.user_id)) || 'Birim Kalite ve Akreditasyon Komisyonu';

      // PUKÖ kayıtlarını aşamalara ayır
      const pukosForCriterion = (pukoRecords || []).filter(p => Number(p.alt_olcut_id) === altId);
      const findPuko = (stageName: string) =>
        pukosForCriterion.find(p => (p.puko_asamasi || '').toLowerCase() === stageName.toLowerCase());

      const pPlanlama = findPuko('planlama');
      const pUygulama = findPuko('uygulama');
      const pKontrol = findPuko('kontrol');
      const pOnlem = findPuko('onlem');
      const pOlgunluk = findPuko('olgunluk');

      let stageEvidenceCounter = 1;

      const resolveStageKanitlar = async (
        rawList: any[],
        stage: PukoStageKey
      ): Promise<ResolvedEvidenceItem[]> => {
        if (!Array.isArray(rawList) || rawList.length === 0) return [];
        const items: ResolvedEvidenceItem[] = [];
        for (let i = 0; i < rawList.length; i++) {
          const item = rawList[i];
          const target = resolveItemStorageTarget(item);
          const rawUrl =
            item?.url ||
            item?.dosya_url ||
            (target ? `/api/storage/${target.bucket}/${target.encodedFilePath}` : '');
          const assignedNo = stageEvidenceCounter++;
          const authMeta = target ? authMetaByStorageKey.get(target.storageKey) : undefined;
          const name = authMeta?.displayName || item?.name || `Kanıt ${assignedNo}`;
          const driveUrl = await driveManager.resolveEvidenceDriveUrl({
            rawUrl,
            displayName: name,
            iaaKodu,
            stage,
            expectedVersion: authMeta?.version,
          });
          items.push({
            no: assignedNo,
            name,
            originalUrl: rawUrl,
            driveUrl,
          });
        }
        return items;
      };

      const planlamaKanitlar = await resolveStageKanitlar(pPlanlama?.kanit_dosyalari || [], 'planlama');
      const uygulamaKanitlar = await resolveStageKanitlar(pUygulama?.kanit_dosyalari || [], 'uygulama');
      const kontrolKanitlar = await resolveStageKanitlar(pKontrol?.kanit_dosyalari || [], 'kontrol');
      const onlemKanitlar = await resolveStageKanitlar(pOnlem?.kanit_dosyalari || [], 'onlem');

      // ÖDR içindeki resmi kanıt listesini (odr.kanitlar) çöz
      const odrKanitlarRaw = Array.isArray(odr.kanitlar) ? [...odr.kanitlar] : [];

      const odrKanitlar: ResolvedEvidenceItem[] = [];
      for (let i = 0; i < odrKanitlarRaw.length; i++) {
        const k = odrKanitlarRaw[i];
        const target = resolveItemStorageTarget(k);
        const rawUrl =
          k?.url ||
          k?.dosya_url ||
          (target ? `/api/storage/${target.bucket}/${target.encodedFilePath}` : '');
        const assignedNo = i + 1;
        const authMeta = target ? authMetaByStorageKey.get(target.storageKey) : undefined;
        const name = authMeta?.displayName || k?.name || `Kanıt ${assignedNo}`;
        const detectedStage = detectStageFromUrl(rawUrl, 'odr');
        const driveUrl = await driveManager.resolveEvidenceDriveUrl({
          rawUrl,
          displayName: name,
          iaaKodu,
          stage: detectedStage,
          expectedVersion: authMeta?.version,
        });
        odrKanitlar.push({
          no: assignedNo,
          name,
          originalUrl: rawUrl,
          driveUrl,
        });
      }

      const odrDate = formatTrDate(odr.olusturulma_tarihi);

      return {
        iaaKodu,
        iaaAdi,
        hazirlamaTarihi: odrDate,
        faaliyetAdi,
        icPaydaslar: kek.ic_paydaslar || '',
        disPaydaslar: kek.dis_paydaslar || '',
        uluslararasiPaydaslar: kek.uluslararasi_paydaslar || '',
        planlama: {
          aciklamaHtml: pPlanlama?.aciklama || '',
          tarih: formatTrDate(pPlanlama?.olusturulma_tarihi || odr.olusturulma_tarihi),
          kanitlar: planlamaKanitlar,
        },
        uygulama: {
          aciklamaHtml: pUygulama?.aciklama || '',
          tarih: formatTrDate(pUygulama?.olusturulma_tarihi || odr.olusturulma_tarihi),
          kanitlar: uygulamaKanitlar,
        },
        kontrol: {
          aciklamaHtml: pKontrol?.aciklama || odr.birim_anket_degerlendirmesi || '',
          tarih: formatTrDate(pKontrol?.olusturulma_tarihi || odr.olusturulma_tarihi),
          kanitlar: kontrolKanitlar,
        },
        onlem: {
          aciklamaHtml: pOnlem?.aciklama || '',
          tarih: formatTrDate(pOnlem?.olusturulma_tarihi || odr.olusturulma_tarihi),
          kanitlar: onlemKanitlar,
        },
        olgunlukPuani: Number(pOlgunluk?.olgunluk_puani || 0),
        odrRaporHtml: odr.icerik || '',
        odrKanitlar,
        sorumluAdSoyad,
        sorumluTarih: odrDate,
        degerlendirmeTarihi: odrDate,
      };
    };

    const buildWarningHeaders = (): Record<string, string> => {
      if (driveManager.warnings.length === 0) return {};
      const payload = encodeURIComponent(
        JSON.stringify({
          count: driveManager.warnings.length,
          items: driveManager.warnings.slice(0, 5),
        })
      );
      return {
        'X-UniPuko-Drive-Warnings': payload,
        'Access-Control-Expose-Headers': 'X-UniPuko-Drive-Warnings',
      };
    };

    // Tekil İndirme Modu
    if (altOlcutIdParam && !isAll) {
      const singleInput = await buildFormInputForOdr(approvedOdrs[0]);
      const buffer = generateCriterionDocxBuffer(singleInput);
      const safeKod = singleInput.iaaKodu.replace(/[^A-Za-z0-9._-]/g, '_');
      const fileName = `${safeKod}_PUKO_Kontrol_Formu.docx`;
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Disposition': `attachment; filename="${fileName}"`,
          'Cache-Control': 'no-store',
          ...buildWarningHeaders(),
        },
      });
    }

    // Toplu İndirme Modu: 29 Form Tek Bir Word Belgesinde (.docx)
    const sortedOdrs = [...approvedOdrs].sort((a, b) => {
      const kodA = altOlcutMap.get(Number(a.alt_olcut_id))?.kod || '';
      const kodB = altOlcutMap.get(Number(b.alt_olcut_id))?.kod || '';
      return kodA.localeCompare(kodB, 'tr', { numeric: true });
    });

    const formInputs: CriterionFormInput[] = [];
    for (const odr of sortedOdrs) {
      const input = await buildFormInputForOdr(odr);
      formInputs.push(input);
    }

    const mergedBuffer = generateMergedAllCriteriaDocxBuffer(formInputs);
    const mergedFileName = `ESOGU_Ilahiyat_PUKO_Kontrol_Formlari_Tum_Olcutler.docx`;

    return new NextResponse(new Uint8Array(mergedBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': `attachment; filename="${mergedFileName}"`,
        'Cache-Control': 'no-store',
        ...buildWarningHeaders(),
      },
    });
  } catch (err: any) {
    console.error('Uni PUKO export error:', err);
    if (err instanceof DriveAmbiguousMatchError) {
      return NextResponse.json(
        {
          error: err.message,
          code: 'DRIVE_AMBIGUOUS_MATCH',
          iaaKodu: err.iaaKodu,
          stage: err.stage,
          candidates: err.candidates,
        },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: err?.message || 'PUKÖ Kontrol Formu oluşturulurken bir hata meydana geldi.' },
      { status: 500 }
    );
  }
}
