/**
 * Akreditasyon ve ÖDR Stres Testi Doğrulama Modülü
 *
 * Kullanıcı Talebine Uygun Ölçüt Bazlı Tespit Kriterleri:
 * 1. ÖDR'ye Alınmamış Ölçüt: Seçili dönemde henüz Özdeğerlendirme Raporu (ÖDR) oluşturulmamış / ÖDR'si boş olan alt ölçütler.
 * 2. Aşamalarda Kanıt Var, ÖDR'de Yok: PUKÖ aşamalarında kanıt yüklenmiş ancak bu kanıt ölçütün ÖDR raporuna aktarılmamış / atıf verilmemiş.
 * 3. Boş Aşamalar: Seçili dönemde ölçütün PUKÖ aşamasında kayıt bulunmayan veya açıklaması boş ve kanıtı olmayan aşamalar.
 */

import { healSplitEvidenceTags, extractConflictingSplitEvidenceTags } from './utils';

export const PUKO_ASAMALARI = ['planlama', 'uygulama', 'kontrol', 'onlem', 'olgunluk'] as const;
export type PukoAsamasi = typeof PUKO_ASAMALARI[number];

export const PUKO_KONTROL_ASAMALARI = ['planlama', 'uygulama', 'kontrol', 'onlem'] as const;

export const ASAMA_ISIMLERI: Record<string, string> = {
  planlama: 'Planlama',
  uygulama: 'Uygulama',
  kontrol: 'Kontrol Etme',
  onlem: 'Önlem Alma',
  odr_tablosu: 'ÖDR Kanıt Tablosu',
};

// Kalite El Kitabı zorunlu şablon alanları (uluslararasi_paydaslar isteğe bağlı olduğu için hariçtir)
export const KALITE_EL_KITABI_ZORUNLU_ALANLAR = [
  'aciklama_metni',
  'sorumlu_birim',
  'ilk_planlama_tarihi',
  'ic_paydaslar',
  'dis_paydaslar',
  'uygulama_alanlari',
  'izleme_mekanizmalari',
  'performans_gostergeleri',
  'degerlendirme_iyilestirme_tarihi',
  'bgs_yeri',
] as const;
export type KaliteElKitabiZorunluAlan = typeof KALITE_EL_KITABI_ZORUNLU_ALANLAR[number];

export const KALITE_EL_KITABI_ALAN_ETIKETLERI: Record<KaliteElKitabiZorunluAlan, string> = {
  aciklama_metni: 'Açıklama Metni (TR)',
  sorumlu_birim: 'Sorumlu Birim',
  ilk_planlama_tarihi: 'İlk Planlama Tarihi',
  ic_paydaslar: 'İç Paydaşlar',
  dis_paydaslar: 'Dış Paydaşlar',
  uygulama_alanlari: 'Uygulama Alanları',
  izleme_mekanizmalari: 'İzleme Mekanizmaları',
  performans_gostergeleri: 'Performans Göstergeleri',
  degerlendirme_iyilestirme_tarihi: 'Değerlendirme ve İyileştirme Tarihi',
  bgs_yeri: 'BGS Yeri',
};

// Takvimli Eylem Planı zorunlu 8 arayüz sütunu
export const EYLEM_PLANI_SUTUNLARI = [
  'iyilestirme_alani',
  'bulgular',
  'eylem_faaliyet',
  'sorumlu',
  'takvim',
  'basari_gostergesi',
  'riskler',
  'izleme_durumu',
] as const;
export type EylemPlaniSutun = typeof EYLEM_PLANI_SUTUNLARI[number];

export const EYLEM_PLANI_SUTUN_ETIKETLERI: Record<EylemPlaniSutun, string> = {
  iyilestirme_alani: 'İyileştirme Alanı',
  bulgular: 'Bulgular',
  eylem_faaliyet: 'Eylem / Faaliyet',
  sorumlu: 'Sorumlu',
  takvim: 'Takvim',
  basari_gostergesi: 'Başarı Göstergesi',
  riskler: 'Riskler',
  izleme_durumu: 'İzleme Durumu',
};

export interface KanitDosyasi {
  name?: string;
  url?: string;
  annotated_url?: string;
  size?: number;
  evidence_no?: number | string;
  evidence_id?: string;
  id?: string;
  storagePath?: string;
  bucket?: string;
  [key: string]: any;
}

export interface PukoKayit {
  id?: string;
  alt_olcut_id: number | string;
  puko_asamasi: string;
  aciklama?: string | null;
  kanit_dosyalari?: KanitDosyasi[] | null;
  durum?: string | null;
  donem_id?: string | null;
}

export interface OdrKayit {
  id?: string;
  alt_olcut_id: number | string;
  icerik?: string | null;
  icerik_en?: string | null;
  kanitlar?: any[] | null;
  onay_durumu?: string | null;
  donem_id?: string | null;
}

export interface AltOlcut {
  id: number | string;
  kod: string;
  olcut_adi: string;
  kalite_el_kitabi?: Record<string, any> | null;
}

export interface EylemPlaniKayit {
  id?: number | string;
  alt_olcut_id: number | string;
  donem_id?: string | null;
  iyilestirme_alani?: string | null;
  bulgular?: string | null;
  eylem_faaliyet?: string | null;
  sorumlu?: string | null;
  takvim?: string | null;
  basari_gostergesi?: string | null;
  riskler?: string | null;
  izleme_durumu?: string | null;
}

export interface KaliteElKitabiSorunu {
  alt_olcut_id: number | string;
  kod: string;
  olcut_adi: string;
  sorun_tipi: 'kek_en_eksik' | 'kek_sablon_eksik';
  kanit_kimligi: string;
  aciklama: string;
  eksik_alanlar?: string[];
  eksik_alan_anahtarlari?: KaliteElKitabiZorunluAlan[];
}

export interface EylemPlaniSorunu {
  alt_olcut_id: number | string;
  kod: string;
  olcut_adi: string;
  sorun_tipi: 'eylem_plani_bos' | 'eylem_plani_eksik_sutun' | 'eylem_plani_bos_satir';
  kanit_kimligi: string;
  aciklama: string;
  eksik_sutunlar?: string[];
  eksik_sutun_anahtarlari?: EylemPlaniSutun[];
  eksik_satir_sayisi?: number;
  bos_satir_sayisi?: number;
}

export interface OdrAlinmamisOlcut {
  alt_olcut_id: number | string;
  kod: string;
  olcut_adi: string;
  puko_asama_sayisi: number;
  puko_kanit_sayisi: number;
}

export interface AsamadaVarOdrdeYokKanit {
  alt_olcut_id: number | string;
  kod: string;
  olcut_adi: string;
  puko_asamasi: string;
  kanit_adi: string;
  kanit_url: string;
  durum_aciklamasi?: string;
}

export interface BosAsama {
  alt_olcut_id: number | string;
  kod: string;
  olcut_adi: string;
  puko_asamasi: string;
  asama_adi: string;
  durum_aciklamasi: string;
}

export interface IngilizceOdrSorunu {
  alt_olcut_id: number | string;
  kod: string;
  olcut_adi: string;
  sorun_tipi: 'bos_veya_kopyalanmis' | 'kanit_baglantisi_eksik' | 'mukerrer_kanit' | 'parite_eksik_kanit' | 'sira_kopuklugu';
  aciklama: string;
  eksik_kanitlar?: string[];
}

export interface StresTestiSonucu {
  odrAlinmamisOlcutler: OdrAlinmamisOlcut[];
  asamadaVarOdrdeYok: AsamadaVarOdrdeYokKanit[];
  bosAsamalar: BosAsama[];
  ingilizceOdrSorunlari: IngilizceOdrSorunu[];
  kaliteElKitabiSorunlari: KaliteElKitabiSorunu[];
  eylemPlaniSorunlari: EylemPlaniSorunu[];
  toplamSorun: number;
}

/**
 * Düz metin / textarea alanlarının boş, yalnızca boş HTML etiketinden veya yalnızca tire/noktalamadan
 * oluşup oluşmadığını belirler. Medya etiketlerine istisna tanımaz.
 */
export function isTextMissingOrDash(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  const raw = typeof val === 'string' ? val : String(val);
  const cleaned = raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&ndash;|&#8211;|&mdash;|&#8212;/gi, '-')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length === 0) return true;
  if (/^[-._—–\u2010-\u2015\u2212]+$/.test(cleaned)) return true;
  return false;
}

/**
 * HTML etiketlerini ve özel boşluk karakterlerini ayıklayarak metnin anlamsız boş olup olmadığını belirler.
 */
export function isHtmlContentEmpty(html: string | null | undefined): boolean {
  if (!html) return true;
  if (/<(img|iframe|table|svg)\b/i.test(html)) return false;
  const stripped = html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length === 0;
}

/**
 * Türkçe ve İngilizce metinleri karşılaştırmak için HTML etiketlerini, özel karakterleri
 * ve çoklu boşlukları temizleyerek yalın metin haline getirir.
 */
export function normalizeHtmlForComparison(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * [Kanıt N] ve [Evidence N] atıflarını zengin metin düzenleyicilerin (TipTap vb.)
 * böldüğü etiketlerden (örn. [Evidence <strong>4</strong>] veya <a...>[</a>Evidence 4])
 * arındırıp doğru okumak için HTML etiketlerini ve özel boşlukları temizler.
 */
export function normalizeHtmlForCitation(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Dosya adındaki işaretleme eki (_isaretli, _annotated), zaman damgası ve uzantıyı temizleyerek temel doküman kimliğini çıkarır.
 */
export function normalizeDocKey(str: string | null | undefined): string {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/_isaretli|_annotated/g, '')
    .replace(/[0-9]{10,}_/g, '')
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-z0-9ğüşıöç]/g, '')
    .trim();
}

export interface HtmlEvidenceLink {
  href?: string;
  evidenceId?: string;
  text?: string;
}

/**
 * HTML içeriğindeki tüm anchor (<a>) etiketlerini ayıklar ve href ile data-evidence-id niteliklerini çıkarır.
 * Çok satırlı bağlantıları ve zengin metin düzenleyici etiketlerini desteklemek için /gis bayrağı kullanır.
 */
export function extractEvidenceLinks(html: string | null | undefined): HtmlEvidenceLink[] {
  if (!html) return [];
  const links: HtmlEvidenceLink[] = [];
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    const attrs = match[1];
    const rawText = match[2];

    const hrefMatch = attrs.match(/\bhref=["']([^"']*)["']/i);
    const idMatch = attrs.match(/\bdata-evidence-id=["']([^"']*)["']/i);

    const cleanText = rawText
      ? rawText
          .replace(/<[^>]*>/g, '')
          .replace(/&nbsp;/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      : undefined;

    links.push({
      href: hrefMatch ? hrefMatch[1].trim() : undefined,
      evidenceId: idMatch ? idMatch[1].trim() : undefined,
      text: cleanText,
    });
  }
  return links;
}

const KNOWN_STORAGE_BUCKETS = ['dokumanlar', 'kanitlar', 'kanit_dosyalari', 'arsiv', 'sinav_arsivleri'];

export interface ParsedStorageReference {
  bucket: string | null;
  path: string;
}

/**
 * Verilen URL veya dosya yolunu ayrıştırarak { bucket, path } nesnesine dönüştürür.
 * Supabase storage (.../storage/v1/object/public/{bucket}/{path}),
 * Proxy storage (.../api/storage/{bucket}/{path}) ve doğrudan klasör yollarını destekler.
 */
export function parseStorageReference(input?: string | null, fallbackBucket?: string | null): ParsedStorageReference | null {
  if (!input) return null;
  let str = input.trim();
  if (!str) return null;

  // Hash ve query string temizle
  str = str.split('#')[0].split('?')[0].trim();
  try {
    str = decodeURIComponent(str);
  } catch {}

  // 1. Supabase Storage formatı (.../storage/v1/object/public/{bucket}/{path})
  const supabaseStorageIndex = str.indexOf('/storage/v1/object/');
  if (supabaseStorageIndex !== -1) {
    const after = str.substring(supabaseStorageIndex + '/storage/v1/object/'.length);
    const cleaned = after.replace(/^(public|authenticated|sign)\//i, '').replace(/^\/+/, '');
    const slashIdx = cleaned.indexOf('/');
    if (slashIdx !== -1) {
      return {
        bucket: cleaned.substring(0, slashIdx).trim(),
        path: cleaned.substring(slashIdx + 1).replace(/^\/+/, '').trim(),
      };
    }
    return { bucket: cleaned.trim(), path: '' };
  }

  // 2. Proxy Storage formatı (.../api/storage/{bucket}/{path})
  const proxyStorageIndex = str.indexOf('/api/storage/');
  if (proxyStorageIndex !== -1) {
    const after = str.substring(proxyStorageIndex + '/api/storage/'.length).replace(/^\/+/, '');
    const slashIdx = after.indexOf('/');
    if (slashIdx !== -1) {
      return {
        bucket: after.substring(0, slashIdx).trim(),
        path: after.substring(slashIdx + 1).replace(/^\/+/, '').trim(),
      };
    }
    return { bucket: after.trim(), path: '' };
  }

  // 3. HTTP URL ise (farklı endpoint)
  if (str.startsWith('http://') || str.startsWith('https://')) {
    try {
      const u = new URL(str);
      const p = u.pathname.replace(/^\/+/, '');
      for (const b of KNOWN_STORAGE_BUCKETS) {
        if (p === b) return { bucket: b, path: '' };
        if (p.startsWith(`${b}/`)) {
          return { bucket: b, path: p.substring(b.length + 1) };
        }
      }
      return { bucket: fallbackBucket || null, path: p };
    } catch {}
  }

  // 4. Doğrudan dosya yolu veya bucket/yol (örn: dokumanlar/A/rapor.pdf veya A/rapor.pdf)
  const cleanPath = str.replace(/^\/+/, '').trim();
  for (const b of KNOWN_STORAGE_BUCKETS) {
    if (cleanPath === b) return { bucket: b, path: '' };
    if (cleanPath.startsWith(`${b}/`)) {
      return { bucket: b, path: cleanPath.substring(b.length + 1) };
    }
  }

  return { bucket: fallbackBucket || null, path: cleanPath };
}

/**
 * Bilinen depolama URL biçimlerini (Supabase storage URL'leri, proxy URL'leri ve doğrudan dosya yolları)
 * standart "bucket/yol" biçimine dönüştürür.
 */
export function toCanonicalStoragePath(input?: string | null): string {
  const ref = parseStorageReference(input);
  if (!ref) return '';
  if (ref.bucket) {
    return ref.path ? `${ref.bucket}/${ref.path}` : ref.bucket;
  }
  return ref.path;
}

/**
 * İki URL'nin veya depolama yolunun aynı dosyaya işaret edip etmediğini kontrol eder.
 * Kesinlikle parça/alt-dize (includes/endsWith) eşleşmesi yapmaz.
 * Bucket bilgisi iki tarafta da mevcut olmalı veya kanıt kaydı bağlamından (defaultBucket) doğrulanmalıdır.
 * Bucket'lar uyuşmadığı anda eşleşme KESİNLİKLE reddedilir.
 */
export function urlsMatch(href1?: string, href2?: string, defaultBucket?: string): boolean {
  if (!href1 || !href2) return false;
  const h1 = href1.trim();
  const h2 = href2.trim();
  if (!h1 || !h2) return false;

  // 1. Birebir eşitlik kontrolü (ham ve decode edilmiş)
  if (h1 === h2) return true;
  try {
    if (decodeURIComponent(h1) === decodeURIComponent(h2)) return true;
  } catch {}

  // 2. Depolama referanslarını bucket ve dosya yolu bazında tam karşılaştırma
  const r1 = parseStorageReference(h1, defaultBucket);
  const r2 = parseStorageReference(h2, defaultBucket);

  if (r1 && r2 && r1.path && r2.path) {
    // İKİ TARAFTA DA BUCKET BELLİYSE VE BUCKET'LAR FARKLIYSA KESİNLİKLE EŞLEŞMEZ!
    if (r1.bucket && r2.bucket && r1.bucket !== r2.bucket) {
      return false;
    }

    // Dosya yolları birebir aynı olmalı
    if (r1.path === r2.path) {
      // Bucket güvencesi: Eğer bir taraf hala bucketsız ise rastgele eşleşme kabul edilmez
      if (!r1.bucket || !r2.bucket) {
        return false;
      }
      return true;
    }

    return false;
  }

  // 3. Standart pathname tam eşitliği
  try {
    const p1 = (h1.startsWith('http') ? new URL(h1).pathname : h1.split('#')[0].split('?')[0]).replace(/^\/+/, '/');
    const p2 = (h2.startsWith('http') ? new URL(h2).pathname : h2.split('#')[0].split('?')[0]).replace(/^\/+/, '/');
    if (p1 === p2 || decodeURIComponent(p1) === decodeURIComponent(p2)) return true;
  } catch {}

  return false;
}

/**
 * HTML içeriğinde ilgili kanıt nesnesine işaret eden gerçek bir bağlantı olup olmadığını denetler.
 * Yalnızca metinde geçen [Kanıt N] gibi düz metinler gerçek atıf sayılmaz;
 * <a> etiketinde data-evidence-id veya href doğrulaması zorunludur.
 */
/**
 * Bir <a> bağlantısının verilen kanıt nesnesine işaret edip etmediğini kesin kurallarla doğrular.
 * - Kanıt kaydında beklenen URL biliniyorsa, anchor'ın href'i bu URL ile eşleşmeli.
 *   data-evidence-id eşleşmesi, bilinen ama farklı bir href'i geçerli kılmaz.
 * - Kanıt kaydında URL yoksa, rastgele dolu bir href geçerli sayılmaz; yalnızca beklenen kanıtın kararlı ID'siyle doğrulanırsa kabul edilir.
 * - ID ve URL birlikte mevcutsa çelişen ID veya href reddedilir.
 */
export function doesAnchorMatchEvidence(
  link: HtmlEvidenceLink,
  evidence: KanitDosyasi
): { matches: boolean; hasConflict: boolean } {
  const linkHref = link.href?.trim();
  const linkHasHref = Boolean(linkHref && linkHref !== '#');
  const linkEvId = link.evidenceId?.trim();

  // Tıklanabilir bağlantı olması için <a> etiketinde MUTLAKA geçerli bir href bulunmalıdır (# veya boş olamaz).
  // href yoksa bağlantı sayılmaz ve hedef uyuşmazlığı hatası üretilmez.
  if (!linkHasHref) {
    return { matches: false, hasConflict: false };
  }

  const evUrl = (evidence.url || evidence.dosya_url || '').trim();
  const evAnnotatedUrl = (evidence.annotated_url || '').trim();
  const evStoragePath = (evidence.storagePath || '').trim();
  const evId = (evidence.evidence_id || evidence.id || '').trim();

  // 1. Kararlı ID kontrolü: İki tarafta da ID varsa ve uyuşmuyorsa doğrudan çelişkidir, REDDET!
  if (linkEvId && evId && linkEvId !== evId) {
    return { matches: false, hasConflict: true };
  }

  // Kanıt nesnesinin ait olduğu kesin bucket'ı belirle
  const urlRef = parseStorageReference(evUrl) || parseStorageReference(evAnnotatedUrl);
  const evBucket = (evidence.bucket || urlRef?.bucket || 'dokumanlar').trim();
  const evHasUrl = Boolean(evUrl || evAnnotatedUrl || evStoragePath);

  // 2. Kanıt kaydında beklenen URL biliniyorsa:
  if (evHasUrl) {
    const matchesHref = Boolean(
      (evUrl && urlsMatch(linkHref, evUrl, evBucket)) ||
      (evAnnotatedUrl && urlsMatch(linkHref, evAnnotatedUrl, evBucket)) ||
      (evStoragePath && urlsMatch(linkHref, evStoragePath, evBucket))
    );
    if (!matchesHref) {
      // Beklenen URL var ama linkteki href farklı -> data-evidence-id eşleşse dahi REDDET!
      return { matches: false, hasConflict: true };
    }
    // URL eşleşti ve ID çelişkisi yok
    return { matches: true, hasConflict: false };
  }

  // 3. Kanıt kaydında URL yoksa:
  // Tıklanabilir olması için geçerli bir href şartı en başta doğrulandı.
  // Yalnızca beklenen kanıtın kararlı ID'siyle doğrulanabiliyorsa kabul et.
  if (evId && linkEvId && linkEvId === evId) {
    return { matches: true, hasConflict: false };
  }

  return { matches: false, hasConflict: false };
}

/**
 * HTML içeriğinde ilgili kanıt nesnesine işaret eden gerçek bir bağlantı olup olmadığını denetler.
 * Yalnızca metinde geçen [Kanıt N] gibi düz metinler gerçek atıf sayılmaz;
 * <a> etiketinde data-evidence-id veya href doğrulaması zorunludur.
 */
export function isEvidenceLinkedInHtml(html: string | null | undefined, evidence: KanitDosyasi): boolean {
  if (!html || !evidence) return false;
  const links = extractEvidenceLinks(html);
  if (links.length === 0) return false;

  return links.some(link => doesAnchorMatchEvidence(link, evidence).matches);
}

/**
 * Bölünmüş bağlantıdaki hedef href adresinin, ilgili kanıt numarasının (num)
 * beklenen kanıt dosyası URL'siyle eşleşip eşleşmediğini doğrular.
 */
export function matchesExpectedEvidenceUrl(
  num: number,
  targetHref: string,
  canonicalList: any[],
  rawOdrKanitlar: any[]
): boolean {
  if (!targetHref || !num || isNaN(num)) return false;
  const idx = num - 1;
  const canonEv =
    canonicalList.find(e => Number(e?.no) === num) ||
    (idx >= 0 && idx < canonicalList.length ? canonicalList[idx] : null);
  const odrTableEv =
    rawOdrKanitlar.find((e: any) => Number(e?.no) === num) ||
    (idx >= 0 && idx < rawOdrKanitlar.length ? rawOdrKanitlar[idx] : null);

  if (!canonEv && !odrTableEv) return false;
  const linkObj: HtmlEvidenceLink = { href: targetHref.trim() };
  const canonMatch = canonEv ? doesAnchorMatchEvidence(linkObj, canonEv).matches : false;
  const odrMatch = odrTableEv ? doesAnchorMatchEvidence(linkObj, odrTableEv).matches : false;
  return canonMatch || odrMatch;
}

/**
 * Ölçüt bazlı PUKÖ - ÖDR Stres Testini çalıştırır.
 */
export function calistirPukoStresTesti(params: {
  altOlcutler: AltOlcut[];
  pukoListesi: PukoKayit[];
  odrListesi: OdrKayit[];
  eylemListesi?: EylemPlaniKayit[];
}): StresTestiSonucu {
  const { altOlcutler, pukoListesi, odrListesi, eylemListesi } = params;

  const odrMap = new Map<string, OdrKayit>();
  odrListesi.forEach(odr => {
    odrMap.set(String(odr.alt_olcut_id), odr);
  });

  const pukoByOlcut = new Map<string, PukoKayit[]>();
  pukoListesi.forEach(p => {
    const key = String(p.alt_olcut_id);
    if (!pukoByOlcut.has(key)) {
      pukoByOlcut.set(key, []);
    }
    pukoByOlcut.get(key)!.push(p);
  });

  const hasEylemListesi = Array.isArray(eylemListesi);
  const eylemByOlcut = new Map<string, EylemPlaniKayit[]>();
  if (hasEylemListesi) {
    eylemListesi.forEach(e => {
      const key = String(e.alt_olcut_id);
      if (!eylemByOlcut.has(key)) {
        eylemByOlcut.set(key, []);
      }
      eylemByOlcut.get(key)!.push(e);
    });
  }

  const odrAlinmamisOlcutler: OdrAlinmamisOlcut[] = [];
  const asamadaVarOdrdeYok: AsamadaVarOdrdeYokKanit[] = [];
  const bosAsamalar: BosAsama[] = [];
  const ingilizceOdrSorunlari: IngilizceOdrSorunu[] = [];
  const kaliteElKitabiSorunlari: KaliteElKitabiSorunu[] = [];
  const eylemPlaniSorunlari: EylemPlaniSorunu[] = [];

  altOlcutler.forEach(olcut => {
    const key = String(olcut.id);
    const odr = odrMap.get(key);
    const pukoStages = pukoByOlcut.get(key) || [];

    // 1. ÖDR'ye Alınmamış Ölçüt Kontrolü
    const hasValidOdr = odr && !isHtmlContentEmpty(odr.icerik);
    if (!hasValidOdr) {
      let kanitSayisi = 0;
      let asamaSayisi = 0;
      pukoStages.forEach(p => {
        if (!isHtmlContentEmpty(p.aciklama) || (p.kanit_dosyalari && p.kanit_dosyalari.length > 0)) {
          asamaSayisi++;
        }
        if (p.kanit_dosyalari && Array.isArray(p.kanit_dosyalari)) {
          kanitSayisi += p.kanit_dosyalari.length;
        }
      });

      odrAlinmamisOlcutler.push({
        alt_olcut_id: olcut.id,
        kod: olcut.kod,
        olcut_adi: olcut.olcut_adi,
        puko_asama_sayisi: asamaSayisi,
        puko_kanit_sayisi: kanitSayisi,
      });
    }

    // 2. Aşamalarda Kanıt Var, ÖDR'de Yok Kontrolü (PUKÖ aşamaları + odr.kanitlar)
    // PUKÖ aşamalarını OzdegerlendirmeRaporuClient.tsx içindeki sırayla sırala:
    // Sıralama kuralı: planlama, uygulama, kontrol, onlem, olgunluk
    const orderMap: Record<string, number> = { planlama: 1, uygulama: 2, kontrol: 3, onlem: 4, olgunluk: 5 };
    const siraliPukoStages = [...pukoStages].sort(
      (a, b) => (orderMap[a.puko_asamasi?.toLowerCase()] || 99) - (orderMap[b.puko_asamasi?.toLowerCase()] || 99)
    );

    // Tek bir global sayaç ve ÖDR ekranıyla birebir aynı tekilleştirme kuralı:
    // URL mevcutsa urlsMatch ile eşleştir, URL'siz nesneleri tekilleştirme (dosya adı benzerliğiyle tekilleştirme YAPILMAZ)
    let localEvidenceCounter = 1;
    const birlesikKanitlar: any[] = [];
    const pukoKanitKanonikMap = new Map<KanitDosyasi, number>();

    siraliPukoStages.forEach(p => {
      if (p.kanit_dosyalari && Array.isArray(p.kanit_dosyalari)) {
        p.kanit_dosyalari.forEach((k: any) => {
          if (!k) return;
          const kUrl = (k.url || k.dosya_url || k.storagePath || '').trim();
          const kRef = parseStorageReference(kUrl);
          const kBucket = (k.bucket || kRef?.bucket || 'dokumanlar').trim();
          let ev = kUrl
            ? birlesikKanitlar.find(e => {
                const eUrl = (e.url || e.dosya_url || e.storagePath || '').trim();
                return Boolean(eUrl && urlsMatch(eUrl, kUrl, kBucket));
              })
            : null;
          if (!ev) {
            ev = { ...k, no: localEvidenceCounter++ };
            birlesikKanitlar.push(ev);
          }
          pukoKanitKanonikMap.set(k, ev.no);
        });
      }
    });

    const rawOdrKanitlar = Array.isArray(odr?.kanitlar) ? odr!.kanitlar : [];
    const trUrlValidator = (num: number, targetHref: string) =>
      matchesExpectedEvidenceUrl(num, targetHref, birlesikKanitlar, rawOdrKanitlar);

    const rawOdrIcerik = odr?.icerik || '';
    const conflictingSplitsTr = extractConflictingSplitEvidenceTags(rawOdrIcerik, trUrlValidator);
    const odrIcerik = healSplitEvidenceTags(rawOdrIcerik, trUrlValidator);
    const odrIcerikWithoutLinks = normalizeHtmlForCitation(
      odrIcerik.replace(/<a\b[^>]*href=["'][^"']+["'][^>]*>[\s\S]*?<\/a>/gi, ' ')
    );

    const allPukoEvidences: KanitDosyasi[] = [];

    siraliPukoStages.forEach(p => {
      if (p.kanit_dosyalari && Array.isArray(p.kanit_dosyalari)) {
        p.kanit_dosyalari.forEach(k => {
          if (!k) return;
          allPukoEvidences.push(k);
          const rawUrl = (k.url || k.dosya_url || k.storagePath || '').trim();
          const cleanName = (k.name || k.dosya_adi || '').trim();
          if (!rawUrl && !cleanName) return;

          // Kanonik global kanıt numarası:
          const evNum = pukoKanitKanonikMap.get(k) ?? k.no ?? k.evidence_no;

          // Yalnızca geçerli tıklanabilir <a> bağlantısı ve doğru dosya URL'si/ID'si şarttır.
          // Dosya adı benzerliği veya düz metin atfı geçerli bağlantı sayılmaz.
          const hasAnchorLink = isEvidenceLinkedInHtml(odrIcerik, k);

          if (!hasAnchorLink) {
            const hasPlainTextOnly = Boolean(
              evNum && new RegExp(`\\b(?:Kan[ıi]t|Evidence)\\s*${evNum}\\b`, 'i').test(odrIcerikWithoutLinks)
            );
            const stageDescEmpty = isHtmlContentEmpty(p.aciklama);
            const asamaAdi = ASAMA_ISIMLERI[p.puko_asamasi] || p.puko_asamasi;
            const durumAciklamasi = hasPlainTextOnly
              ? `Metinde [Kanıt ${evNum}] düz yazı olarak geçmektedir ancak geçerli ve tıklanabilir dosya bağlantısı bulunmamaktadır.`
              : stageDescEmpty
              ? `${asamaAdi} aşamasında açıklama girilmediği için kanıt ÖDR metnine otomatik aktarılamamıştır. Tablodaki '+ TR' / '+ EN' butonunu kullanarak kanıtı metne ekleyin.`
              : `PUKÖ aşamasında yüklenen bu kanıt ÖDR metninde geçerli bir bağlantıyla yer almamaktadır. Tablodaki '+ TR' butonuna basarak metne ekleyin veya yukarıdaki 'Verileri Yeniden Çek' butonunu kullanın.`;

            asamadaVarOdrdeYok.push({
              alt_olcut_id: olcut.id,
              kod: olcut.kod,
              olcut_adi: olcut.olcut_adi,
              puko_asamasi: p.puko_asamasi,
              kanit_adi: cleanName || rawUrl.split('/').pop() || 'Kanıt Dosyası',
              kanit_url: rawUrl,
              durum_aciklamasi: durumAciklamasi,
            });
          }
        });
      }
    });

    // ÖDR'nin kendi kanıt tablosundaki (odr.kanitlar) kanıtları Türkçe ÖDR metninde ayrı denetle
    rawOdrKanitlar.forEach((ok: any, idx: number) => {
      if (!ok) return;
      const rawUrl = (ok.url || ok.dosya_url || ok.storagePath || '').trim();
      const cleanName = (ok.name || ok.dosya_adi || '').trim();
      if (!rawUrl && !cleanName) return;

      const okRef = parseStorageReference(rawUrl);
      const okBucket = (ok.bucket || okRef?.bucket || 'dokumanlar').trim();
      const evNum = typeof ok.no === 'number' ? ok.no : idx + 1;

      // Eğer aynı URL'ye sahip kanıt zaten PUKÖ aşamalarında mevcutsa yukarıda denetlenmiştir; mükerrer ekleme yapma
      const alreadyCheckedInPuko = Boolean(
        rawUrl &&
          allPukoEvidences.some(pk => {
            const pkUrl = (pk.url || pk.dosya_url || pk.storagePath || '').trim();
            return Boolean(pkUrl && urlsMatch(rawUrl, pkUrl, okBucket));
          })
      );
      if (alreadyCheckedInPuko) return;

      const hasAnchorLink = isEvidenceLinkedInHtml(odrIcerik, ok);
      if (!hasAnchorLink) {
        const hasPlainTextOnly = Boolean(
          evNum && new RegExp(`\\b(?:Kan[ıi]t|Evidence)\\s*${evNum}\\b`, 'i').test(odrIcerikWithoutLinks)
        );
        const durumAciklamasi = hasPlainTextOnly
          ? `ÖDR kanıt tablosundaki [Kanıt ${evNum}] Türkçe ÖDR metninde yalnızca düz yazı olarak geçmektedir; tıklanabilir bağlantısı yoktur.`
          : `ÖDR kanıt tablosunda yer alan [Kanıt ${evNum}] (${cleanName || 'Kanıt Dosyası'}) Türkçe ÖDR metninde yer almamaktadır. Tablodaki '+ TR' butonunu kullanarak metne ekleyin.`;

        asamadaVarOdrdeYok.push({
          alt_olcut_id: olcut.id,
          kod: olcut.kod,
          olcut_adi: olcut.olcut_adi,
          puko_asamasi: ok.puko_asamasi || 'odr_tablosu',
          kanit_adi: cleanName || rawUrl.split('/').pop() || `Kanıt ${evNum}`,
          kanit_url: rawUrl,
          durum_aciklamasi: durumAciklamasi,
        });
      }
    });

    // Türkçe ÖDR'de bölünmüş 3 parçalı bağlantının dış parçaları eşleşmiyorsa veya beklenen URL'yle uyuşmuyorsa raporla
    conflictingSplitsTr.forEach(conflict => {
      asamadaVarOdrdeYok.push({
        alt_olcut_id: olcut.id,
        kod: olcut.kod,
        olcut_adi: olcut.olcut_adi,
        puko_asamasi: 'odr_tablosu',
        kanit_adi: `${conflict.label} (Çakışan Bölünmüş Bağlantı)`,
        kanit_url: conflict.hrefs[0] || conflict.label,
        durum_aciklamasi:
          conflict.reason === 'expected_url_mismatch'
            ? `Türkçe ÖDR metninde bölünmüş ${conflict.label} bağlantısının adresi hedef kanıtın beklenen URL'siyle eşleşmemektedir.`
            : `Türkçe ÖDR metninde bölünmüş ${conflict.label} bağlantısının dış parçaları farklı dosya adreslerine gitmektedir.`,
      });
    });

    // 3. İngilizce ÖDR Kontrolleri (Ölçütün ÖDR kaydı mevcutsa)
    if (odr) {
      const enIssues = denetleIngilizceOdr({
        altOlcutId: olcut.id,
        kod: olcut.kod,
        olcutAdi: olcut.olcut_adi,
        icerikTr: odr.icerik,
        icerikEn: odr.icerik_en,
        kanitlar: odr.kanitlar,
        pukoStages: pukoStages,
      });
      ingilizceOdrSorunlari.push(...enIssues);
    }

    // 4. Kalite El Kitabı Kontrolleri (yalnızca kalite_el_kitabi alanı sorgulanıp gönderildiyse çalışır;
    //    uluslararasi_paydaslar isteğe bağlı olduğundan kesinlikle hariç tutulur)
    if (olcut.kalite_el_kitabi !== undefined) {
      const kekObj: Record<string, any> =
        olcut.kalite_el_kitabi &&
        typeof olcut.kalite_el_kitabi === 'object' &&
        !Array.isArray(olcut.kalite_el_kitabi)
          ? olcut.kalite_el_kitabi
          : {};

      // 4a. İngilizce Açıklama (aciklama_metni_en)
      if (isTextMissingOrDash(kekObj.aciklama_metni_en)) {
        kaliteElKitabiSorunlari.push({
          alt_olcut_id: olcut.id,
          kod: olcut.kod,
          olcut_adi: olcut.olcut_adi,
          sorun_tipi: 'kek_en_eksik',
          kanit_kimligi: 'aciklama_metni_en',
          aciklama: 'Kalite El Kitabı İngilizce açıklama metni (aciklama_metni_en) girilmemiş veya boş bırakılmıştır.',
        });
      }

      // 4b. 10 Zorunlu Şablon Alanı (uluslararasi_paydaslar hariç)
      const eksikAlanAnahtarlari = KALITE_EL_KITABI_ZORUNLU_ALANLAR.filter(alan =>
        isTextMissingOrDash(kekObj[alan])
      );
      if (eksikAlanAnahtarlari.length > 0) {
        const eksikAlanlar = eksikAlanAnahtarlari.map(alan => KALITE_EL_KITABI_ALAN_ETIKETLERI[alan]);
        const kanitKimligi = [...eksikAlanAnahtarlari].sort().join('__');
        kaliteElKitabiSorunlari.push({
          alt_olcut_id: olcut.id,
          kod: olcut.kod,
          olcut_adi: olcut.olcut_adi,
          sorun_tipi: 'kek_sablon_eksik',
          kanit_kimligi: kanitKimligi,
          aciklama: `Kalite El Kitabı şablonunda ${eksikAlanlar.length} zorunlu alan eksik: ${eksikAlanlar.join(', ')}.`,
          eksik_alanlar: eksikAlanlar,
          eksik_alan_anahtarlari: eksikAlanAnahtarlari,
        });
      }
    }

    // 5. Takvimli Eylem Planı Kontrolleri (yalnızca eylemListesi dizi olarak gönderildiyse çalışır;
    //    risk_analizi isteğe bağlı olduğundan kesinlikle hariç tutulur)
    if (hasEylemListesi) {
      const eylemSatirlari = eylemByOlcut.get(key) || [];
      const isTamamenBosSatir = (row: EylemPlaniKayit) =>
        EYLEM_PLANI_SUTUNLARI.every(col => isTextMissingOrDash(row[col]));
      const isCekirdekBosSatir = (row: EylemPlaniKayit) =>
        isTextMissingOrDash(row.iyilestirme_alani) && isTextMissingOrDash(row.eylem_faaliyet);

      if (eylemSatirlari.length === 0 || eylemSatirlari.every(isCekirdekBosSatir)) {
        eylemPlaniSorunlari.push({
          alt_olcut_id: olcut.id,
          kod: olcut.kod,
          olcut_adi: olcut.olcut_adi,
          sorun_tipi: 'eylem_plani_bos',
          kanit_kimligi: 'genel',
          aciklama:
            eylemSatirlari.length === 0
              ? 'Takvimli Eylem Planı tablosunda seçili dönem için hiç kayıt bulunmamaktadır.'
              : 'Takvimli Eylem Planı tablosunda İyileştirme Alanı ve Eylem/Faaliyet bilgisi dolu geçerli bir satır bulunmamaktadır.',
        });
      } else {
        const tamamenBosSatirlar = eylemSatirlari.filter(isTamamenBosSatir);
        const aktifSatirlar = eylemSatirlari.filter(row => !isTamamenBosSatir(row));

        const eksikSutunSet = new Set<EylemPlaniSutun>();
        let eksikSatirSayisi = 0;

        aktifSatirlar.forEach(row => {
          let rowHasMissing = false;
          EYLEM_PLANI_SUTUNLARI.forEach(col => {
            if (isTextMissingOrDash(row[col])) {
              eksikSutunSet.add(col);
              rowHasMissing = true;
            }
          });
          if (rowHasMissing) {
            eksikSatirSayisi++;
          }
        });

        if (eksikSutunSet.size > 0) {
          const eksikSutunAnahtarlari = EYLEM_PLANI_SUTUNLARI.filter(col => eksikSutunSet.has(col));
          const eksikSutunlar = eksikSutunAnahtarlari.map(col => EYLEM_PLANI_SUTUN_ETIKETLERI[col]);
          const kanitKimligi = [...eksikSutunAnahtarlari].sort().join('__');
          eylemPlaniSorunlari.push({
            alt_olcut_id: olcut.id,
            kod: olcut.kod,
            olcut_adi: olcut.olcut_adi,
            sorun_tipi: 'eylem_plani_eksik_sutun',
            kanit_kimligi: kanitKimligi,
            aciklama: `Takvimli Eylem Planında ${eksikSatirSayisi} satırda eksik sütun var: ${eksikSutunlar.join(', ')}.`,
            eksik_sutunlar: eksikSutunlar,
            eksik_sutun_anahtarlari: eksikSutunAnahtarlari,
            eksik_satir_sayisi: eksikSatirSayisi,
          });
        }

        if (tamamenBosSatirlar.length > 0) {
          eylemPlaniSorunlari.push({
            alt_olcut_id: olcut.id,
            kod: olcut.kod,
            olcut_adi: olcut.olcut_adi,
            sorun_tipi: 'eylem_plani_bos_satir',
            kanit_kimligi: `bos_satir_${tamamenBosSatirlar.length}`,
            aciklama: `Takvimli Eylem Planında dolu kayıtların yanında fazladan bırakılmış ${tamamenBosSatirlar.length} tamamen boş satır bulunmaktadır.`,
            bos_satir_sayisi: tamamenBosSatirlar.length,
          });
        }
      }
    }
  });

  return {
    odrAlinmamisOlcutler,
    asamadaVarOdrdeYok,
    bosAsamalar,
    ingilizceOdrSorunlari,
    kaliteElKitabiSorunlari,
    eylemPlaniSorunlari,
    toplamSorun:
      odrAlinmamisOlcutler.length +
      asamadaVarOdrdeYok.length +
      ingilizceOdrSorunlari.length +
      kaliteElKitabiSorunlari.length +
      eylemPlaniSorunlari.length,
  };
}

/**
 * Tekil PUKÖ aşaması düzenlenirken geri bildirim verir (PhaseClient uyumluluğu için korunmuştur).
 */
export function degerlendirTekAsama(params: {
  altOlcutId: number | string;
  kod: string;
  olcutAdi: string;
  pukoAsamasi: string;
  aciklama: string | null | undefined;
  kanitDosyalari: KanitDosyasi[] | null | undefined;
}): {
  isEmpty: boolean;
  isTextWithoutEvidence: boolean;
  uncitedEvidences: Array<{ kanit_no: string | number; dosya_adi: string }>;
} {
  const { aciklama, kanitDosyalari } = params;
  const emptyText = isHtmlContentEmpty(aciklama);
  const evidenceList = Array.isArray(kanitDosyalari) ? kanitDosyalari : [];
  const hasEvidence = evidenceList.length > 0;

  if (emptyText && !hasEvidence) {
    return { isEmpty: true, isTextWithoutEvidence: false, uncitedEvidences: [] };
  }

  // Aşamaya kanıt belgesi yükleme zorunluluğu yoktur; açıklama metni tek başına tam geçerlidir.
  if (!emptyText && !hasEvidence) {
    return { isEmpty: false, isTextWithoutEvidence: false, uncitedEvidences: [] };
  }

  const html = aciklama || '';
  const uncited: Array<{ kanit_no: string | number; dosya_adi: string }> = [];

  evidenceList.forEach((e, idx) => {
    const n = e.evidence_no ?? (idx + 1);
    const fileName = e.name || e.dosya_adi || `Kanıt ${n}`;
    // HTML'deki bağlantıyı data-evidence-id veya tam href ile doğrula
    const hasCitation = isEvidenceLinkedInHtml(html, e);
    if (!hasCitation) {
      uncited.push({ kanit_no: n, dosya_adi: fileName });
    }
  });

  return {
    isEmpty: false,
    isTextWithoutEvidence: false,
    uncitedEvidences: uncited,
  };
}

const EN_PROPER_NOUN_PHRASES = [
  'Eskişehir Osmangazi Üniversitesi',
  'Eskişehir Osmangazi',
  'Diyanet İşleri Türk İslam Birliği',
  'Diyanet İşleri Başkanlığı',
  'İlahiyat Akreditasyon Ajansı',
  'Eskişehir İslami İlimler Vakfı',
  'Etkili Öğretim Uygulamaları ve İyi Örnekler',
  'Yükseköğretim Kalite Kurulu',
  'Yükseköğretim Kurulu',
  'Hacı Bektaş',
  'Yıldırım Beyazıt',
  'Genç TDV',
  'ÖZLÜK\\.ESOGU',
  '_DERS İZLENCE\\.pdf',
  'KANIT_İŞ YÜKÜ\\.pdf',
];

const EN_PROPER_NOUN_TOKENS = [
  'Eskişehir', 'ESKİŞEHİR', 'Osmangazi', 'OSMANGAZİ', 'ESOGÜ', 'ESOGU',
  'Türkiye', 'TÜRKIYE', 'TÜRKİYE', 'Kütahya', 'Odunpazarı',
  'TÜBİTAK', 'YÖKAK', 'YÖK', 'YÖKSİS', 'AVESİS', 'ÖSYM', 'TYYÇ', 'İAA', 'DİB', 'DİTİB',
  'DİA', 'ESİLDER', 'UİP', 'ÖABT', 'ÜNİDES', 'İHHK', 'ÖZLÜK', 'AKTS', 'KPSS', 'ALES', 'YDS', 'YÖKDİL',
  'Gül', 'Aybiçe', 'İlhan', 'Baş', 'Yıldırım', 'Beyazıt', 'Özalp', 'İsmail', 'Perktaş',
  'METİN', 'Ayşe', 'İshak', 'TEKİN', 'Yılmaz', 'Nilüfer', 'İrem', 'Yıldız', 'Kübra',
  'Sağlam', 'Keleş', 'Öztoprak', 'Arı', 'Sarıtaş', 'Bektaş', 'Öncü', 'Tanı', 'Genç',
];

const TR_DICTIONARY_WORDS = [
  've', 'veya', 'ile', 'için', 'icin', 'gibi', 'göre', 'gore', 'üzere', 'uzere',
  'ancak', 'fakat', 'çünkü', 'cunku', 'ayrıca', 'ayrica', 'olarak', 'olan',
  'tüm', 'tum', 'bütün', 'butun', 'diğer', 'diger', 'bazı', 'bazi', 'ilgili',
  'kapsamında', 'kapsaminda', 'doğrultusunda', 'dogrultusunda', 'yönelik', 'yonelik',
  'hakkında', 'hakkinda', 'ilişkin', 'iliskin', 'tarafından', 'tarafindan',
  'yapılan', 'yapilan', 'yapılmış', 'yapilmis', 'yapılmıştır', 'yapilmistir',
  'yapılmaktadır', 'yapilmaktadir', 'bulunan', 'bulunmaktadır', 'bulunmaktadir',
  'edilen', 'edilmiştir', 'edilmistir', 'edilmektedir', 'sağlanan', 'saglanan',
  'sağlanmıştır', 'saglanmistir', 'sağlanmaktadır', 'saglanmaktadir',
  'alınan', 'alinan', 'alınmıştır', 'alinmistir', 'verilen', 'verilmiştir', 'verilmistir',
  'planlama', 'uygulama', 'önlem', 'onlem', 'iyileştirme', 'iyilestirme', 'olgunluk',
  'aşama', 'asama', 'aşaması', 'asamasi', 'ölçüt', 'olcut', 'özdeğerlendirme', 'ozdegerlendirme',
  'fakülte', 'fakulte', 'fakültesi', 'fakultesi', 'bölüm', 'bolum', 'bölümü', 'bolumu',
  'öğrenci', 'ogrenci', 'öğrenciler', 'ogrenciler', 'öğretim', 'ogretim', 'eğitim', 'egitim',
  'araştırma', 'arastirma', 'geliştirme', 'gelistirme', 'toplumsal', 'katkı', 'katki',
  'yönetim', 'yonetim', 'komisyon', 'komisyonu', 'kurul', 'kurulu', 'toplantı', 'toplanti',
  'karar', 'kararı', 'karari', 'anket', 'anketi', 'sonuç', 'sonuc', 'sonuçları', 'sonuclari',
  'rapor', 'raporu', 'duyuru', 'duyurusu', 'yönerge', 'yonerge', 'yönetmelik', 'yonetmelik',
  'müfredat', 'mufredat', 'değerlendirme', 'degerlendirme', 'izleme', 'paydaş', 'paydas',
  'kanıt', 'kanit',
];

/**
 * İngilizce ÖDR metninde [Kanıt N] / [Evidence N] etiketleri ve kurumsal/özel isim whitelist'i
 * (çevre metni kapsamadan tam sözcük sınırlarıyla) ayıklandıktan sonra kalan Türkçe kelimeleri tespit eder.
 */
export function detectTurkishWordsInEnglishOdr(htmlEn: string | null | undefined): string[] {
  if (!htmlEn) return [];
  let text = healSplitEvidenceTags(htmlEn)
    .replace(/\[\s*(?:Kan[ıi]t|Evidence|edivence)\s*[t\s]*\d+\s*\]/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\/api\/storage\/\S+/gi, ' ')
    .replace(/\S+@\S+\.\S+/g, ' ');

  for (const phrase of EN_PROPER_NOUN_PHRASES) {
    const pattern = phrase.replace(/\s+/g, '\\s+');
    const rx = new RegExp(`(?<![\\p{L}\\p{N}_])${pattern}(?![\\p{L}\\p{N}_])`, 'giu');
    text = text.replace(rx, ' ');
  }

  for (const token of EN_PROPER_NOUN_TOKENS) {
    const rx = new RegExp(`(?<![\\p{L}\\p{N}_])${token}(?![\\p{L}\\p{N}_])`, 'giu');
    text = text.replace(rx, ' ');
  }

  const found = new Set<string>();

  // 1. Türkçe özel karakter içeren kelimeler
  const trCharMatches = text.match(/[\p{L}]*[çğıöşüÇĞİÖŞÜ][\p{L}]*/gu) || [];
  for (const w of trCharMatches) {
    found.add(w);
  }

  // 2. Tam sözcük sınırıyla eşleşen Türkçe sözlük kelimeleri
  const dictRx = new RegExp(`(?<![\\p{L}\\p{N}_])(${TR_DICTIONARY_WORDS.join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  let m: RegExpExecArray | null;
  while ((m = dictRx.exec(text)) !== null) {
    found.add(m[1]);
  }

  return Array.from(found);
}

/**
 * İngilizce ÖDR içeriğini denetler:
 * 1. İngilizce içerik boşsa, Türkçe metinle aynıysa veya çevrilmemiş Türkçe kelime içeriyorsa tespit eder.
 * 2. [Evidence N] / [Kanıt N] bağlantısı yalnızca herhangi bir kanıta değil, hedef kanıta bağlanmalı;
 *    düz yazı kalan, yanlış hedefe giden veya odr.kanitlar'da olup bağlantısız kalan kanıtları raporlar.
 */
export function denetleIngilizceOdr(params: {
  altOlcutId: number | string;
  kod: string;
  olcutAdi: string;
  icerikTr: string | null | undefined;
  icerikEn: string | null | undefined;
  kanitlar: any[] | null | undefined;
  pukoStages?: PukoKayit[] | null;
}): IngilizceOdrSorunu[] {
  const { altOlcutId, kod, olcutAdi, icerikTr, icerikEn, kanitlar, pukoStages } = params;

  const issues: IngilizceOdrSorunu[] = [];
  const hasTrContent = !isHtmlContentEmpty(icerikTr);
  const isEnEmpty = isHtmlContentEmpty(icerikEn);

  // 1. Kontrol: İngilizce ÖDR içeriği boşsa veya anlamlı Türkçe ÖDR metniyle boşluklar ve HTML etiketleri temizlendikten sonra aynıysa
  if (hasTrContent) {
    if (isEnEmpty) {
      issues.push({
        alt_olcut_id: altOlcutId,
        kod,
        olcut_adi: olcutAdi,
        sorun_tipi: 'bos_veya_kopyalanmis',
        aciklama: 'İngilizce ÖDR metni girilmemiş (boş bırakılmış).',
      });
      return issues;
    }

    const stripTagsAndEv = (str: string | null | undefined) =>
      normalizeHtmlForComparison(str)
        .replace(/\[\s*kan[ıi]t\s*\d+\s*\]/gi, '')
        .replace(/\[\s*evidence\s*\d+\s*\]/gi, '')
        .replace(/\s+/g, ' ')
        .trim();

    const normTr = normalizeHtmlForComparison(icerikTr);
    const normEn = normalizeHtmlForComparison(icerikEn);
    const trStripped = stripTagsAndEv(icerikTr);
    const enStripped = stripTagsAndEv(icerikEn);

    // Durum A: Düzenlenmiş Türkçe ÖDR metni ile ([Kanıt N] atıfları olsa da olmasa da) birebir aynıysa
    if ((normTr.length > 0 && normTr === normEn) || (trStripped.length > 0 && trStripped === enStripped)) {
      issues.push({
        alt_olcut_id: altOlcutId,
        kod,
        olcut_adi: olcutAdi,
        sorun_tipi: 'bos_veya_kopyalanmis',
        aciklama: 'İngilizce ÖDR eksik veya Türkçe metin kopyalanmış.',
      });
      return issues;
    }

    // Durum B: Hoca Türkçe kısmı düzenlemiş olsa bile, İngilizce kısım PUKÖ aşamalarından çekilen ham Türkçe metin olarak bırakılmışsa
    if (pukoStages && pukoStages.length > 0) {
      const orderMap: Record<string, number> = { planlama: 1, uygulama: 2, kontrol: 3, onlem: 4, olgunluk: 5 };
      const sortedStages = [...pukoStages].sort(
        (a, b) => (orderMap[a.puko_asamasi] || 99) - (orderMap[b.puko_asamasi] || 99)
      );
      let rawPukoCombined = '';
      sortedStages.forEach(p => {
        if (p.aciklama && !isHtmlContentEmpty(p.aciklama)) {
          rawPukoCombined += (rawPukoCombined ? ' ' : '') + p.aciklama;
        }
      });

      const pukoStripped = stripTagsAndEv(rawPukoCombined);

      if (pukoStripped.length > 0 && enStripped === pukoStripped) {
        issues.push({
          alt_olcut_id: altOlcutId,
          kod,
          olcut_adi: olcutAdi,
          sorun_tipi: 'bos_veya_kopyalanmis',
          aciklama: 'İngilizce ÖDR çevrilmemiş (PUKÖ aşamalarından çekilen ham Türkçe metin bırakılmış).',
        });
        return issues;
      }
    }
  }

  if (isEnEmpty) {
    return issues;
  }

  // Durum C: İngilizce ÖDR içinde tek bir Türkçe kelime dahi bırakılmışsa tespit et
  const detectedTrWords = detectTurkishWordsInEnglishOdr(icerikEn);
  if (detectedTrWords.length > 0) {
    const sampleWords = detectedTrWords.slice(0, 5).join(', ');
    issues.push({
      alt_olcut_id: altOlcutId,
      kod,
      olcut_adi: olcutAdi,
      sorun_tipi: 'bos_veya_kopyalanmis',
      aciklama: `İngilizce ÖDR metninde çevrilmemiş Türkçe ifadeler tespit edildi (${sampleWords}${detectedTrWords.length > 5 ? '...' : ''}).`,
    });
  }

  // 2. Kontrol: İngilizce metindeki kanıt atıflarını ([Evidence N] veya [Kanıt N]) ve odr.kanitlar listesini denetle
  // PUKÖ aşamalarını OzdegerlendirmeRaporuClient.tsx içindeki sırayla sırala ve kanonik kanıt listesini oluştur
  const canonicalEvidenceList: any[] = [];
  let localEvidenceCounter = 1;

  if (pukoStages && Array.isArray(pukoStages)) {
    const orderMap: Record<string, number> = { planlama: 1, uygulama: 2, kontrol: 3, onlem: 4, iyilestirme: 4, olgunluk: 5 };
    const sortedStages = [...pukoStages].sort(
      (a, b) => (orderMap[a.puko_asamasi?.toLowerCase()] || 99) - (orderMap[b.puko_asamasi?.toLowerCase()] || 99)
    );
    sortedStages.forEach(st => {
      if (Array.isArray(st.kanit_dosyalari)) {
        st.kanit_dosyalari.forEach((k: any) => {
          if (!k) return;
          const kUrl = (k.url || k.dosya_url || k.storagePath || '').trim();
          const kRef = parseStorageReference(kUrl);
          const kBucket = (k.bucket || kRef?.bucket || 'dokumanlar').trim();
          let ev = kUrl
            ? canonicalEvidenceList.find(e => {
                const eUrl = (e.url || e.dosya_url || e.storagePath || '').trim();
                return Boolean(eUrl && urlsMatch(eUrl, kUrl, kBucket));
              })
            : null;
          if (!ev) {
            ev = { ...k, no: localEvidenceCounter++ };
            canonicalEvidenceList.push(ev);
          }
        });
      }
    });
  }

  // ÖDR kaydındaki kanıtlar listesinde olup PUKÖ'de olmayan ek kanıtlar varsa ekle
  const rawOdrKanitlar = Array.isArray(kanitlar) ? kanitlar : [];
  rawOdrKanitlar.forEach((ok: any) => {
    if (!ok) return;
    const okUrl = (ok.url || ok.dosya_url || ok.storagePath || '').trim();
    const okRef = parseStorageReference(okUrl);
    const okBucket = (ok.bucket || okRef?.bucket || 'dokumanlar').trim();
    let ev = okUrl
      ? canonicalEvidenceList.find(e => {
          const eUrl = (e.url || e.dosya_url || e.storagePath || '').trim();
          return Boolean(eUrl && urlsMatch(eUrl, okUrl, okBucket));
        })
      : null;
    if (!ev) {
      const assignedNo = typeof ok.no === 'number' ? ok.no : localEvidenceCounter++;
      ev = { ...ok, no: assignedNo };
      canonicalEvidenceList.push(ev);
    }
  });

  const enUrlValidator = (num: number, targetHref: string) =>
    matchesExpectedEvidenceUrl(num, targetHref, canonicalEvidenceList, rawOdrKanitlar);

  const rawHtmlEn = icerikEn || '';
  const conflictingSplitsEn = extractConflictingSplitEvidenceTags(rawHtmlEn, enUrlValidator);
  const htmlEn = healSplitEvidenceTags(rawHtmlEn, enUrlValidator);
  const htmlTrHealed = healSplitEvidenceTags(icerikTr || '', enUrlValidator);

  // Türkçe ÖDR metninde geçen kanıt numaralarını etiketlerden arındırılmış metin üzerinden dinamik olarak tespit et
  const trNormalized = normalizeHtmlForCitation(htmlTrHealed);
  const trCitationRegex = /\bKan[ıi]t\s*(\d+)\b/gi;
  const trCitedNumbers = new Set<number>();
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trCitationRegex.exec(trNormalized)) !== null) {
    trCitedNumbers.add(parseInt(trMatch[1], 10));
  }

  const anchorLinks = extractEvidenceLinks(htmlEn);

  // Metindeki tüm [Evidence N] ve [Kanıt N] (ve düz cümle içi "Evidence N", "Kanıt N") ifadelerini tara
  const enNormalized = normalizeHtmlForCitation(htmlEn);
  const citationRegex = /\b(Evidence|Kan[ıi]t)\s*(\d+)\b/gi;
  const enFrequencies = new Map<number, number>();
  const rawCitationLabels = new Map<number, string>();
  let match: RegExpExecArray | null;
  while ((match = citationRegex.exec(enNormalized)) !== null) {
    const word = /^kan/i.test(match[1]) ? 'Kanıt' : 'Evidence';
    const num = parseInt(match[2], 10);
    enFrequencies.set(num, (enFrequencies.get(num) || 0) + 1);
    if (!rawCitationLabels.has(num) || word === 'Kanıt') {
      rawCitationLabels.set(num, `[${word} ${num}]`);
    }
  }

  // 1. Mükerrerlik Sayacı: Yalnızca kanıt numarasıyla ilişkilendirilebilen tıklanabilir <a> bağlantılarını say.
  const anchorEvidenceCounts = new Map<number, number>();
  const wrongTargetAnchorNums = new Set<number>();

  anchorLinks.forEach(link => {
    const numsInThisAnchor = new Set<number>();
    const linkText = link.text || '';
    const linkHref = link.href?.trim();
    const linkHasHref = Boolean(linkHref && linkHref !== '#');
    const labelRegex = /\b(?:Evidence|Kan[ıi]t)\s*(\d+)\b/gi;
    let labelMatch: RegExpExecArray | null;
    let foundAnyLabel = false;

    while ((labelMatch = labelRegex.exec(linkText)) !== null) {
      foundAnyLabel = true;
      const num = parseInt(labelMatch[1], 10);
      const canonEv =
        canonicalEvidenceList.find(e => Number(e.no) === num) ||
        (num > 0 && num <= canonicalEvidenceList.length ? canonicalEvidenceList[num - 1] : null);
      const odrTableEv =
        rawOdrKanitlar.find((e: any) => Number(e?.no) === num) ||
        (num > 0 && num <= rawOdrKanitlar.length ? rawOdrKanitlar[num - 1] : null);

      const canonCheck = canonEv ? doesAnchorMatchEvidence(link, canonEv) : { matches: false, hasConflict: false };
      const odrCheck = odrTableEv ? doesAnchorMatchEvidence(link, odrTableEv) : { matches: false, hasConflict: false };

      if (canonCheck.matches || odrCheck.matches) {
        numsInThisAnchor.add(num);
      } else if (canonEv || odrTableEv) {
        if ((canonCheck.hasConflict || odrCheck.hasConflict) && linkHasHref) {
          wrongTargetAnchorNums.add(num);
        }
      } else {
        if (linkHasHref) {
          wrongTargetAnchorNums.add(num);
        }
      }
    }

    if (!foundAnyLabel) {
      canonicalEvidenceList.forEach(ev => {
        const num = Number(ev.no);
        if (!num) return;
        const { matches } = doesAnchorMatchEvidence(link, ev);
        if (matches) {
          numsInThisAnchor.add(num);
        }
      });
    }

    numsInThisAnchor.forEach(num => {
      anchorEvidenceCounts.set(num, (anchorEvidenceCounts.get(num) || 0) + 1);
    });
  });

  // İki ayrı tıklanabilir bağlantı aynı kanıt numarasına gidiyorsa mükerrer uyarısı üret:
  anchorEvidenceCounts.forEach((count, num) => {
    if (count > 1) {
      issues.push({
        alt_olcut_id: altOlcutId,
        kod,
        olcut_adi: olcutAdi,
        sorun_tipi: 'mukerrer_kanit',
        aciklama: `İngilizce ÖDR metninde [Evidence ${num}] için ${count} ayrı tıklanabilir bağlantı eklenmiştir (mükerrer bağlantı).`,
        eksik_kanitlar: [`[Evidence ${num}]`],
      });
    }
  });

  // 2. Parite Denetimi: Türkçe raporda atıf alan kanıtların İngilizce metinde bulunması zorunludur
  const parityFlaggedNums = new Set<number>();
  trCitedNumbers.forEach(trNum => {
    if (!enFrequencies.has(trNum)) {
      parityFlaggedNums.add(trNum);
      issues.push({
        alt_olcut_id: altOlcutId,
        kod,
        olcut_adi: olcutAdi,
        sorun_tipi: 'parite_eksik_kanit',
        aciklama: `Türkçe raporda atıf alan [Kanıt ${trNum}] İngilizce metinde yer almamaktadır.`,
        eksik_kanitlar: [`[Evidence ${trNum}]`],
      });
    }
  });

  const missingEvidenceLabels: string[] = [];
  const missingFlaggedNums = new Set<number>();

  // Bölünmüş 3 parçalı bağlantıda dış parçalar uyuşmuyorsa veya beklenen URL ile eşleşmiyorsa raporla
  conflictingSplitsEn.forEach(conflict => {
    missingFlaggedNums.add(conflict.num);
    if (conflict.reason === 'expected_url_mismatch') {
      missingEvidenceLabels.push(`${conflict.label} (Bölünmüş bağlantı adresi hedef kanıtın beklenen URL'siyle eşleşmiyor)`);
    } else {
      missingEvidenceLabels.push(`${conflict.label} (Bölünmüş bağlantı dış parçaları farklı dosya adreslerine gidiyor)`);
    }
  });

  enFrequencies.forEach((_, evNum) => {
    if (missingFlaggedNums.has(evNum)) return;

    const targetIdx = evNum - 1;
    const targetEv = 
      canonicalEvidenceList.find(e => Number(e.no) === evNum) ||
      (targetIdx >= 0 && targetIdx < canonicalEvidenceList.length ? canonicalEvidenceList[targetIdx] : null) ||
      rawOdrKanitlar.find((e: any) => Number(e?.no) === evNum) ||
      (targetIdx >= 0 && targetIdx < rawOdrKanitlar.length ? rawOdrKanitlar[targetIdx] : null);

    const displayLabel = rawCitationLabels.get(evNum) || `[Evidence ${evNum}]`;

    if (!targetEv) {
      missingFlaggedNums.add(evNum);
      missingEvidenceLabels.push(`${displayLabel} (Havuzda ${evNum} numaralı kanıt tanımlı değil)`);
      return;
    }

    const validLinkCount = anchorEvidenceCounts.get(evNum) || 0;

    if (validLinkCount === 0) {
      missingFlaggedNums.add(evNum);
      if (wrongTargetAnchorNums.has(evNum)) {
        missingEvidenceLabels.push(`${displayLabel} (Bağlantı adresi hedef kanıt dosyasıyla eşleşmiyor)`);
      } else {
        missingEvidenceLabels.push(`${displayLabel} (Düz yazı olarak bırakılmış, tıklanabilir bağlantı yok)`);
      }
    }
  });

  // 3. ÖDR kanıt tablosundaki (odr.kanitlar) her kanıtın İngilizce ÖDR metninde geçerli <a> bağlantısıyla bulunmasını denetle
  rawOdrKanitlar.forEach((ok: any, idx: number) => {
    if (!ok) return;
    const okUrl = (ok.url || ok.dosya_url || ok.storagePath || '').trim();
    const okName = (ok.name || ok.dosya_adi || '').trim();
    if (!okUrl && !okName) return;

    const evNum = typeof ok.no === 'number' ? ok.no : idx + 1;
    const isLinkedInEn = isEvidenceLinkedInHtml(htmlEn, ok);

    if (!isLinkedInEn && !parityFlaggedNums.has(evNum) && !missingFlaggedNums.has(evNum)) {
      missingFlaggedNums.add(evNum);
      missingEvidenceLabels.push(`[Evidence ${evNum}] (ÖDR tablosundaki "${okName || `Kanıt ${evNum}`}" İngilizce metinde bağlantılı değil)`);
    }
  });

  if (missingEvidenceLabels.length > 0) {
    const uniqueLabels = Array.from(new Set(missingEvidenceLabels)).sort();
    issues.push({
      alt_olcut_id: altOlcutId,
      kod,
      olcut_adi: olcutAdi,
      sorun_tipi: 'kanit_baglantisi_eksik',
      aciklama: `İngilizce ÖDR’de kanıt bağlantısı eksik veya yanlış eşleşmiş (${uniqueLabels.join(', ')}).`,
      eksik_kanitlar: uniqueLabels,
    });
  }

  return issues;
}

export interface TekOdrDegerlendirmeSonucu {
  hasIssue: boolean;
  warningMessage: string | null;
  warningDetails: string[];
  issues: IngilizceOdrSorunu[];
  uncitedTrEvidences: Array<{ kanit_no?: number | string; dosya_adi: string; asama: string; url?: string }>;
}

/**
 * Tekil ÖDR kaydı kaydedildiğinde veya onaylanırken hem Türkçe metindeki kanıt atıflarını
 * hem de İngilizce ÖDR bütünlüğünü denetler.
 */
export function degerlendirTekOdr(params: {
  altOlcutId: number | string;
  kod: string;
  olcutAdi: string;
  icerikTr: string | null | undefined;
  icerikEn: string | null | undefined;
  kanitlar: any[] | null | undefined;
  pukoStages?: PukoKayit[] | null;
}): TekOdrDegerlendirmeSonucu {
  const pukoStages = Array.isArray(params.pukoStages) ? params.pukoStages : [];

  const orderMap: Record<string, number> = { planlama: 1, uygulama: 2, kontrol: 3, onlem: 4, iyilestirme: 4, olgunluk: 5 };
  const siraliPukoStages = [...pukoStages].sort(
    (a, b) => (orderMap[a.puko_asamasi?.toLowerCase()] || 99) - (orderMap[b.puko_asamasi?.toLowerCase()] || 99)
  );

  let localCounter = 1;
  const canonicalList: any[] = [];
  const pukoKanitKanonikMap = new Map<KanitDosyasi, number>();

  siraliPukoStages.forEach(p => {
    if (Array.isArray(p.kanit_dosyalari)) {
      p.kanit_dosyalari.forEach((k: any) => {
        if (!k) return;
        const kUrl = (k.url || k.dosya_url || k.storagePath || '').trim();
        const kRef = parseStorageReference(kUrl);
        const kBucket = (k.bucket || kRef?.bucket || 'dokumanlar').trim();
        let ev = kUrl
          ? canonicalList.find(e => {
              const eUrl = (e.url || e.dosya_url || e.storagePath || '').trim();
              return Boolean(eUrl && urlsMatch(eUrl, kUrl, kBucket));
            })
          : null;
        if (!ev) {
          ev = { ...k, no: localCounter++ };
          canonicalList.push(ev);
        }
        pukoKanitKanonikMap.set(k, ev.no);
      });
    }
  });

  const rawOdrKanitlar = Array.isArray(params.kanitlar) ? params.kanitlar : [];
  const trUrlValidator = (num: number, targetHref: string) =>
    matchesExpectedEvidenceUrl(num, targetHref, canonicalList, rawOdrKanitlar);

  const rawHtmlTr = params.icerikTr || '';
  const conflictingSplitsTr = extractConflictingSplitEvidenceTags(rawHtmlTr, trUrlValidator);
  const htmlTr = healSplitEvidenceTags(rawHtmlTr, trUrlValidator);

  const uncitedTrEvidences: Array<{ kanit_no?: number | string; dosya_adi: string; asama: string; url?: string }> = [];

  // 1. PUKÖ aşamalarındaki kanıtların Türkçe ÖDR metninde geçerli <a> bağlantısıyla atıf alıp almadığını kontrol et
  siraliPukoStages.forEach(p => {
    if (Array.isArray(p.kanit_dosyalari)) {
      p.kanit_dosyalari.forEach((k) => {
        if (!k) return;
        const kUrl = (k.url || k.dosya_url || k.storagePath || '').trim();
        const kName = (k.name || k.dosya_adi || '').trim();
        if (!kUrl && !kName) return;

        const evNum = pukoKanitKanonikMap.get(k) ?? k.no ?? k.evidence_no;
        const hasAnchorLink = isEvidenceLinkedInHtml(htmlTr, k);

        if (!hasAnchorLink) {
          const kRef = parseStorageReference(kUrl);
          const kBucket = (k.bucket || kRef?.bucket || 'dokumanlar').trim();
          const alreadyListed = uncitedTrEvidences.some(u =>
            Boolean(kUrl && u.url && urlsMatch(kUrl, u.url, kBucket))
          );
          if (!alreadyListed) {
            uncitedTrEvidences.push({
              kanit_no: evNum,
              dosya_adi: kName || kUrl.split('/').pop() || 'Kanıt Dosyası',
              asama: p.puko_asamasi || 'PUKÖ',
              url: kUrl,
            });
          }
        }
      });
    }
  });

  // 2. ÖDR kanıt tablosundaki (odr.kanitlar) kanıtları Türkçe ÖDR metninde ayrı kontrol et
  rawOdrKanitlar.forEach((ok: any, idx: number) => {
    if (!ok) return;
    const okUrl = (ok.url || ok.dosya_url || ok.storagePath || '').trim();
    const okName = (ok.name || ok.dosya_adi || '').trim();
    if (!okUrl && !okName) return;

    const evNum = typeof ok.no === 'number' ? ok.no : idx + 1;
    const okRef = parseStorageReference(okUrl);
    const okBucket = (ok.bucket || okRef?.bucket || 'dokumanlar').trim();

    const hasAnchorLink = isEvidenceLinkedInHtml(htmlTr, ok);
    if (!hasAnchorLink) {
      const alreadyListed = uncitedTrEvidences.some(u =>
        Boolean(okUrl && u.url && urlsMatch(okUrl, u.url, okBucket))
      );
      if (!alreadyListed) {
        uncitedTrEvidences.push({
          kanit_no: evNum,
          dosya_adi: okName || okUrl.split('/').pop() || `Kanıt ${evNum}`,
          asama: ok.puko_asamasi || 'odr_tablosu',
          url: okUrl,
        });
      }
    }
  });

  // 3. Türkçe ÖDR'de bölünmüş bağlantı çakışmalarını ekle
  conflictingSplitsTr.forEach(conflict => {
    uncitedTrEvidences.push({
      kanit_no: conflict.num,
      dosya_adi: `${conflict.label} (Çakışan Bölünmüş Bağlantı)`,
      asama: 'odr_tablosu',
      url: conflict.hrefs[0] || conflict.label,
    });
  });

  const issues = denetleIngilizceOdr(params);

  const warningDetails: string[] = [];

  // 1. Türkçe ÖDR'de atıf almamış kanıtların tamamı:
  if (uncitedTrEvidences.length > 0) {
    uncitedTrEvidences.forEach(u => {
      const label = u.kanit_no ? `[Kanıt ${u.kanit_no}]` : '[Kanıt]';
      const asamaLabel = ASAMA_ISIMLERI[u.asama] || u.asama;
      warningDetails.push(`${label} ${u.dosya_adi} (${asamaLabel}) - Türkçe ÖDR metninde geçerli ve tıklanabilir bağlantıyla atıf almamıştır.`);
    });
  }

  // 2. İngilizce ÖDR'deki tüm sorunların (issues) tamamı:
  if (issues.length > 0) {
    issues.forEach(issue => {
      warningDetails.push(issue.aciklama);
    });
  }

  const hasIssue = uncitedTrEvidences.length > 0 || issues.length > 0;

  if (!hasIssue) {
    return {
      hasIssue: false,
      warningMessage: null,
      warningDetails: [],
      issues: [],
      uncitedTrEvidences: [],
    };
  }

  return {
    hasIssue: true,
    warningMessage: warningDetails.join(' | '),
    warningDetails,
    issues,
    uncitedTrEvidences,
  };
}
