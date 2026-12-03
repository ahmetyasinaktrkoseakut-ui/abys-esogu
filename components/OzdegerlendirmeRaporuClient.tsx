'use client';

import { useState, useEffect, use, useRef, useCallback } from 'react';
import { supabase } from '@/lib/supabase/client';
import { Loader2, Info, FileSignature, FileText, CheckCircle2, CheckCircle, FileSearch, Download, Save, Plus, Link as LinkIcon , AlertTriangle, X, ShieldAlert, FilePenLine, RefreshCw } from 'lucide-react';
import { degerlendirTekOdr, isHtmlContentEmpty, TekOdrDegerlendirmeSonucu } from '@/lib/pukoStresTesti';
import {
  getirStresIstisnalari,
  kaydetStresIstisna,
  buildIstisnaAnahtari,
  StresIstisnaKaydi,
} from '@/lib/stresIstisnaService';
import StepPanel from '@/components/StepPanel';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from '@/i18n/routing';
import { getLocalizedField } from '@/lib/i18n-utils';
import { usePeriod } from '@/contexts/PeriodContext';
import { logAction } from '@/lib/logger';
import RichTextEditor, { RichTextEditorRef } from '@/components/RichTextEditor';
import { validateFileSize, getAssignedLetter, toProxyStorageUrl, sanitizeReportHtmlLinks } from '@/lib/utils';
import { validateUploadedFile } from '@/lib/fileValidation';
import { applyRenameToEvidenceArray, resolveItemStorageTarget, sanitizeEvidenceDisplayName } from '@/lib/kanitAdlandirma';
import {
  extractEvidenceIdentities,
  PukoEditableStage,
  reconcileOdrHtmlAfterEvidenceSync,
  StaleHtmlLinkWarning,
  syncOdrEvidenceListWithPuko,
} from '@/lib/odrKanitSync';
import KanitAdlandirModal from '@/components/KanitAdlandirModal';

interface OzdegerlendirmeRaporuClientProps {
  params: Promise<{ id: string }>;
}

export default function OzdegerlendirmeRaporuClient({ params }: OzdegerlendirmeRaporuClientProps) {
  const resolvedParams = use(params);
  const [olcutDetay, setOlcutDetay] = useState<any>(null);
  const [raporOlusturuldu, setRaporOlusturuldu] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [raporMetni, setRaporMetni] = useState('');
  const [raporMetniEn, setRaporMetniEn] = useState('');
  const [kanitlar, setKanitlar] = useState<any[]>([]);
  const [baseEvidenceIdentities, setBaseEvidenceIdentities] = useState<string[]>([]);
  const [olgunlukPuani, setOlgunlukPuani] = useState<number | null>(null);
  
  const [isLoading, setIsLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isCoordinator, setIsCoordinator] = useState(false);
  const [isObserver, setIsObserver] = useState(false);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Onay / Ret Sistematiği
  const [onayDurumu, setOnayDurumu] = useState<string>('');
  const [redNedeni, setRedNedeni] = useState<string | null>(null);
  const [isRejectModalOpen, setIsRejectModalOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [isActionSubmitting, setIsActionSubmitting] = useState(false);

  // İnsan İnisiyatifi Modalları (Kayıt ve Onay)
  const [isSaveConfirmModalOpen, setIsSaveConfirmModalOpen] = useState(false);
  const [saveWarningDetails, setSaveWarningDetails] = useState<string[]>([]);
  const [isApproveConfirmModalOpen, setIsApproveConfirmModalOpen] = useState(false);
  const [approveWarningDetails, setApproveWarningDetails] = useState<string[]>([]);
  const [pendingApproveRecord, setPendingApproveRecord] = useState<any>(null);

  // Atıf (Kanıt) Yükleme Modalı
  const [isEvidenceModalOpen, setIsEvidenceModalOpen] = useState(false);
  const [odrStressWarning, setOdrStressWarning] = useState<string | null>(null);
  const [istisnaMap, setIstisnaMap] = useState<Map<string, StresIstisnaKaydi>>(new Map());
  const [rawStressCheck, setRawStressCheck] = useState<TekOdrDegerlendirmeSonucu | null>(null);
  const [newEvidenceName, setNewEvidenceName] = useState('');
  const [selectedAttachStage, setSelectedAttachStage] = useState<PukoEditableStage | ''>('');
  const [evidenceUploadError, setEvidenceUploadError] = useState<string | null>(null);
  const [pendingUploadRetryContext, setPendingUploadRetryContext] = useState<Record<string, any> | null>(null);
  const [isUploadingInText, setIsUploadingInText] = useState(false);
  const [isSyncingFromPuko, setIsSyncingFromPuko] = useState(false);
  const [pukoSyncDiffBanner, setPukoSyncDiffBanner] = useState<{ added: number; removed: number } | null>(null);
  const [staleHtmlLinkWarnings, setStaleHtmlLinkWarnings] = useState<StaleHtmlLinkWarning[]>([]);
  const [hasUnsavedOdrEvidenceNotice, setHasUnsavedOdrEvidenceNotice] = useState(false);
  const [renameTargetDoc, setRenameTargetDoc] = useState<any>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const t = useTranslations('SelfEvaluation');
  const tPhase = useTranslations('Phase');
  const tRename = useTranslations('EvidenceRename');
  const locale = useLocale();
  const router = useRouter();
  const { selectedPeriod } = usePeriod();
  const editorRef = useRef<RichTextEditorRef>(null);
  const editorEnRef = useRef<RichTextEditorRef>(null);

  const fetchData = useCallback(async () => {
    if (!selectedPeriod) return;
    try {
      setIsLoading(true);

      if (selectedPeriod?.id) {
        getirStresIstisnalari(supabase, selectedPeriod.id)
          .then(map => setIstisnaMap(map))
          .catch(err => console.warn('İstisnalar yüklenemedi:', err));
      }

      const { data: { user } } = await supabase.auth.getUser();
      let localUserIsAdmin = false;
      if (user) {
        const { data: profile } = await supabase.from('profiller').select('rol').eq('id', user.id).maybeSingle();
        const role = profile?.rol?.toLowerCase() || '';
        localUserIsAdmin = role.includes('yonetici') || role.includes('yönetici') || role.includes('admin');
        const localUserIsObserver = role.includes('gözlemci') || role.includes('gozlemci');
        setIsAdmin(localUserIsAdmin);
        setIsObserver(localUserIsObserver);
        
        // Adminlerin de düzenleme yapabilmesi için ReadOnly kısıtlamasını esnetiyoruz, gözlemci ise kilitle
        if (selectedPeriod?.is_active === false || localUserIsObserver) {
          setIsReadOnly(true);
        }

        let localUserIsCoordinator = false;
        const { data: currentOlcut } = await supabase.from('alt_olcutler').select('kod').eq('id', resolvedParams.id).maybeSingle();
        if (currentOlcut?.kod) {
          const { data: coordData } = await supabase.from('baslik_koordinatorleri').select('baslik').eq('kullanici_id', user.id);
          const assignedLetter = getAssignedLetter(coordData?.[0]?.baslik);
          if (assignedLetter && currentOlcut.kod.startsWith(assignedLetter)) {
            localUserIsCoordinator = true;
          }
        }
        setIsCoordinator(localUserIsCoordinator);

        if (!localUserIsAdmin && !localUserIsObserver) {
          const { count: assignmentCount } = await supabase
            .from('kullanici_olcut_atamalari')
            .select('*', { count: 'exact', head: true })
            .eq('user_id', user.id)
            .eq('alt_olcut_id', resolvedParams.id);

          const isAuthorized = (assignmentCount || 0) > 0 || localUserIsCoordinator;

          if (!isAuthorized) {
            router.replace('/olcutler');
            return;
          }
        }
      }

      const { data: olcut } = await supabase.from('alt_olcutler').select('*').eq('id', resolvedParams.id).maybeSingle();
      if (olcut) setOlcutDetay(olcut);
      
      const { data: raporData } = await supabase
        .from('ozdegerlendirme_raporlari')
        .select('*')
        .eq('alt_olcut_id', String(resolvedParams.id))
        .eq('donem_id', String(selectedPeriod?.id))
        .order('olusturulma_tarihi', { ascending: false })
        .limit(1)
        .maybeSingle();
        
      let loadedKanitlar: any[] = [];
      if (raporData) {
        let cleanIcerik = raporData?.icerik ?? '';
        // Agresif temizlik
        cleanIcerik = cleanIcerik.replace(/<(h3|p|strong|b)[^>]*>\s*(PLANLAMA|UYGULAMA|KONTROL|ÖNLEM|ONLEM|OLGUNLUK)\s+AŞAMASI\s*<\/(h3|p|strong|b)>/gi, '');
        cleanIcerik = cleanIcerik.replace(/(PLANLAMA|UYGULAMA|KONTROL|ÖNLEM|ONLEM|OLGUNLUK)\s+AŞAMASI/gi, '');
        cleanIcerik = cleanIcerik.replace(/<hr\s*\/?>/gi, '');
        cleanIcerik = cleanIcerik.replace(/Olgunluk Düzeyi Puanı.*?\d\s*\/\s*\d/gi, '');

        let cleanIcerikEn = raporData?.icerik_en ?? '';
        cleanIcerikEn = cleanIcerikEn.replace(/<(h3|p|strong|b)[^>]*>\s*(PLANLAMA|UYGULAMA|KONTROL|ÖNLEM|ONLEM|OLGUNLUK)\s+AŞAMASI\s*<\/(h3|p|strong|b)>/gi, '');
        cleanIcerikEn = cleanIcerikEn.replace(/(PLANLAMA|UYGULAMA|KONTROL|ÖNLEM|ONLEM|OLGUNLUK)\s+AŞAMASI/gi, '');
        cleanIcerikEn = cleanIcerikEn.replace(/<hr\s*\/?>/gi, '');
        cleanIcerikEn = cleanIcerikEn.replace(/Olgunluk Düzeyi Puanı.*?\d\s*\/\s*\d/gi, '');

        loadedKanitlar = Array.isArray(raporData?.kanitlar) ? raporData.kanitlar : [];
        setRaporMetni(sanitizeReportHtmlLinks(cleanIcerik, ''));
        setRaporMetniEn(sanitizeReportHtmlLinks(cleanIcerikEn, ''));
        setKanitlar(loadedKanitlar);
        setBaseEvidenceIdentities(extractEvidenceIdentities(loadedKanitlar));
        const hasReportContent =
          !isHtmlContentEmpty(cleanIcerik) ||
          !isHtmlContentEmpty(cleanIcerikEn) ||
          loadedKanitlar.length > 0;
        setRaporOlusturuldu(hasReportContent);
        setOnayDurumu(raporData?.onay_durumu || 'bekliyor');
        setRedNedeni(raporData?.red_nedeni);
      } else {
        setRaporMetni('');
        setRaporMetniEn('');
        setKanitlar([]);
        setBaseEvidenceIdentities([]);
        setRaporOlusturuldu(false);
        setOnayDurumu('bekliyor');
        setRedNedeni(null);
      }

      // --- ACL & AUTHORITY LOGIC ---
      const now = new Date();
      const { data: pukoData } = await supabase
        .from('puko_degerlendirmeleri')
        .select('puko_asamasi, olgunluk_puani, kanit_dosyalari')
        .eq('alt_olcut_id', resolvedParams.id)
        .eq('donem_id', selectedPeriod.id);
      if (pukoData && pukoData.length > 0) {
        const olgunlukRow = pukoData.find((r: any) => r.puko_asamasi === 'olgunluk') || pukoData[0];
        if (olgunlukRow?.olgunluk_puani !== undefined) {
          setOlgunlukPuani(olgunlukRow.olgunluk_puani);
        }
        const diff = syncOdrEvidenceListWithPuko({
          currentOdrEvidences: loadedKanitlar,
          pukoStages: pukoData,
        });
        if ((raporData || loadedKanitlar.length > 0) && (diff.addedItems.length > 0 || diff.removedItems.length > 0)) {
          setPukoSyncDiffBanner({ added: diff.addedItems.length, removed: diff.removedItems.length });
        } else {
          setPukoSyncDiffBanner(null);
        }
      } else {
        setPukoSyncDiffBanner(null);
      }
      setHasUnsavedOdrEvidenceNotice(false);

      let accessLocked = false;
      
      // Eğer tarih kısıtı varsa ve kullanıcı admin/koordinatör değilse kontrol et
      if (olcut && !localUserIsAdmin) {
        if (olcut.erisim_baslangic && now < new Date(olcut.erisim_baslangic)) accessLocked = true;
        if (olcut.erisim_bitis && now > new Date(olcut.erisim_bitis)) accessLocked = true;
      }

      // Salt okunur olma durumlarını belirle
      let finalReadOnly = false;

      if (!localUserIsAdmin) {
        if (selectedPeriod?.is_active === false) finalReadOnly = true;
        if (accessLocked) finalReadOnly = true;
      } else {
        finalReadOnly = false;
      }

      setIsReadOnly(finalReadOnly);
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  }, [resolvedParams.id, selectedPeriod]);

  useEffect(() => {
    const syncInit = async () => {
      await fetchData();
    };
    syncInit();
  }, [fetchData]);

  const exportToWord = () => {
    if (isObserver) return;
    if (!raporMetni) return;

    let htmlContent = `
      <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
      <head><meta charset='utf-8'><title>${t('title')}</title>
      <style>
        body { font-family: 'Calibri', 'Arial', sans-serif; line-height: 1.5; padding: 20px; }
        h1 { text-align: center; text-transform: uppercase; border-bottom: 2px solid black; padding-bottom: 10px; color: #1a202c; }
        h2 { color: #2d3748; margin-top: 20px; }
        h3 { background-color: #edf2f7; padding: 8px; border: 1px solid #cbd5e0; margin-top: 25px; color: #2b6cb0; text-transform: uppercase; font-size: 14px; }
        .kanit-section { margin-top: 40px; border-top: 2px solid #2b6cb0; padding-top: 10px; }
        .kanit-link { color: #3182ce; text-decoration: underline; font-weight: bold; }
        .footer { text-align: center; font-size: 11px; color: #718096; margin-top: 50px; border-top: 1px solid #e2e8f0; padding-top: 10px; }
      </style>
      </head>
      <body>
        <h1>${t('title')}</h1>
        <p style='text-align:center; font-weight: bold;'>${olcutDetay?.kod || ''} - ${getLocalizedField(olcutDetay, 'olcut_adi', locale) || ''}</p>
        <p style='text-align:center; color: #718096; font-size: 12px;'>Oluşturulma Tarihi: ${new Date().toLocaleDateString(locale === 'tr' ? 'tr-TR' : 'en-US')} ${new Date().toLocaleTimeString(locale === 'tr' ? 'tr-TR' : 'en-US')}</p>
        
        <div class='content'>
          ${(() => {
            const origin = typeof window !== 'undefined' ? window.location.origin : '';
            let text = raporMetni || '';
            if (locale === 'en') {
              text = text.replace(/\[\s*Kan[ıi]t\s*(\d+)\s*\]/gi, '[Evidence $1]');
              text = text.replace(/>\s*Kan[ıi]t\s*(\d+)\s*</gi, '>Evidence $1<');
            }
            return sanitizeReportHtmlLinks(text, origin);
          })()}
        </div>

        <div class='kanit-section'>
          <h2>${t('evidences')}</h2>
          ${kanitlar.length === 0 ? `<p><i>${t('no_evidence')}</i></p>` : '<ul>'}
          ${kanitlar.map((doc, idx) => {
            const origin = typeof window !== 'undefined' ? window.location.origin : '';
            const safeUrl = toProxyStorageUrl(doc.url, origin);
            const label = locale === 'en' ? `[Evidence ${idx + 1}]` : `[Kanıt ${idx + 1}]`;
            return `<li><strong id="kanit-${idx}">${label}</strong> <a class='kanit-link' href='${safeUrl}'>${doc.name}</a></li>`;
          }).join('')}
          ${kanitlar.length === 0 ? '' : '</ul>'}
        </div>

        <div class='footer'>${t('title')} - Quality Management System</div>
      </body>
      </html>
    `;

    const blob = new Blob(['\ufeff', htmlContent], { type: 'application/msword' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${t('title').replace(/ /g, '_')}_${olcutDetay?.kod || 'Rapor'}.doc`;
    link.click();
    URL.revokeObjectURL(url);
  };


  const handleRaporOlustur = async () => {
    // GÜVENLİK KİLİDİ: Kullanıcı onayı olmadan mevcut veriyi ezme
    if ((raporMetni && raporMetni.trim() !== '' && raporMetni !== '<p></p>') || (raporMetniEn && raporMetniEn.trim() !== '' && raporMetniEn !== '<p></p>')) {
      const confirmReset = window.confirm(t('repull_confirm_overwrite'));
      if (!confirmReset) return;
    }

    setIsGenerating(true);
    try {
      const adimlar = ['planlama', 'uygulama', 'kontrol', 'onlem', 'olgunluk'];
      const { data } = await supabase
        .from('puko_degerlendirmeleri')
        .select('*')
        .eq('alt_olcut_id', resolvedParams.id)
        .eq('donem_id', selectedPeriod?.id)
        .in('puko_asamasi', adimlar);

      if (!data || data.length === 0) {
        alert(t('no_data_alert'));
        setIsGenerating(false);
        return;
      }

      let birlesikMetin = '';
      let birlesikKanitlar: any[] = [];
      let puan = null;
      let localEvidenceCounter = 1;

      const orderMap: Record<string, number> = { planlama: 1, uygulama: 2, kontrol: 3, onlem: 4, olgunluk: 5 };
      const siraliData = [...data].sort((a, b) => (orderMap[a.puko_asamasi] || 99) - (orderMap[b.puko_asamasi] || 99));

      for (const row of siraliData) {
        let phaseText = row.aciklama;
        if (phaseText && phaseText.trim() !== '' && phaseText !== '<p></p>') {
          if (row.kanit_dosyalari && Array.isArray(row.kanit_dosyalari) && row.kanit_dosyalari.length > 0) {
            const unplacedEvidenceStrings: string[] = [];
            row.kanit_dosyalari.forEach((k: any) => {
              let ev = k.url ? birlesikKanitlar.find(e => Boolean(e.url) && e.url === k.url) : null;
              if (!ev) {
                ev = { ...k, no: localEvidenceCounter++ };
                birlesikKanitlar.push(ev);
              }
              // Re-number inline evidence link text to match report-wide global ev.no using DOMParser
              if (typeof window !== 'undefined' && window.DOMParser) {
                try {
                  const parser = new DOMParser();
                  const docParsed = parser.parseFromString(phaseText, 'text/html');

                  let anchor: HTMLAnchorElement | null = null;

                  // 1. Primary: Find anchor by data-evidence-id
                  if (k.evidence_id) {
                    anchor = docParsed.querySelector(`a[data-evidence-id="${k.evidence_id}"]`);
                  }

                  // 2. Secondary: Match by normalized href
                  if (!anchor && k.url) {
                    const normalizeUrl = (u: string) => toProxyStorageUrl(u.split('#')[0].split('?')[0], '');
                    const targetBaseUrl = normalizeUrl(k.url);
                    const targetAnnoBaseUrl = k.annotated_url ? normalizeUrl(k.annotated_url) : null;

                    const allAnchors = Array.from(docParsed.querySelectorAll('a'));
                    anchor = allAnchors.find(a => {
                      const href = a.getAttribute('href');
                      if (!href) return false;
                      const normHref = normalizeUrl(href);
                      return normHref === targetBaseUrl || (targetAnnoBaseUrl && normHref === targetAnnoBaseUrl);
                    }) || null;
                  }

                  if (anchor) {
                    if (k.evidence_id && !anchor.getAttribute('data-evidence-id')) {
                      anchor.setAttribute('data-evidence-id', k.evidence_id);
                    }
                    anchor.textContent = `[Kanıt ${ev.no}]`;
                  }

                  phaseText = docParsed.body.innerHTML;
                } catch (e) {
                  console.error('DOMParser ÖDR error:', e);
                }
              }

              const isAlreadyInline = (k.url && phaseText.includes(k.url)) || 
                                      (k.annotated_url && phaseText.includes(k.annotated_url)) ||
                                      (k.evidence_id && phaseText.includes(k.evidence_id));
              if (!isAlreadyInline) {
                const safeUrl = toProxyStorageUrl(ev.url, '');
                unplacedEvidenceStrings.push(`<a href="${safeUrl}" rel="noopener noreferrer" style="color: #ea580c; text-decoration: underline;">[Kanıt ${ev.no}]</a>`);
              }
            });
            
            if (unplacedEvidenceStrings.length > 0) {
              const evidenceHtml = ` <span style="font-weight: bold; font-size: 0.9em; margin-left: 6px;">${unplacedEvidenceStrings.join(' ')}</span>`;
              if (phaseText.trim().endsWith('</p>')) {
                phaseText = phaseText.trim().replace(/<\/p>$/, `${evidenceHtml}</p>`);
              } else {
                phaseText += evidenceHtml;
              }
            }
          }
          birlesikMetin += (birlesikMetin ? '<br/><br/>' : '') + phaseText;
        } else {
          if (row.kanit_dosyalari && Array.isArray(row.kanit_dosyalari)) {
             row.kanit_dosyalari.forEach((k: any) => {
               const exists = k.url ? birlesikKanitlar.some(e => Boolean(e.url) && e.url === k.url) : false;
               if (!exists) {
                 birlesikKanitlar.push({ ...k, no: localEvidenceCounter++ });
               }
             });
          }
        }
        
        if (row.puko_asamasi === 'olgunluk' && row.olgunluk_puani) {
          puan = row.olgunluk_puani;
        }
      }

      if (puan) {
        setOlgunlukPuani(puan);
      }

      const uniqueKanitlar = birlesikKanitlar;

      const safeBirlesik = sanitizeReportHtmlLinks(birlesikMetin ?? '', '');

      setRaporMetni(safeBirlesik);
      setRaporMetniEn(safeBirlesik);
      setKanitlar(uniqueKanitlar ?? []);
      setPukoSyncDiffBanner(null);
      setStaleHtmlLinkWarnings([]);
      setRaporOlusturuldu(true);
      
    } catch (err: any) {
      console.error(err);
      alert(`Error: ${err.message}`);
    } finally {
      setIsGenerating(false);
    }
  };

  const executeSave = async () => {
    setIsSaving(true);
    try {
      if (!selectedPeriod) throw new Error("Aktif dönem seçili değil.");
      
      const normalizedKanitlar = (kanitlar ?? []).map((k: any, idx: number) => ({
        ...k,
        no: Number(k?.no ?? k?.evidence_no ?? idx + 1),
        evidence_no: Number(k?.evidence_no ?? k?.no ?? idx + 1),
        ...(k?.url ? { url: toProxyStorageUrl(k.url, '') } : {}),
        ...(k?.annotated_url ? { annotated_url: toProxyStorageUrl(k.annotated_url, '') } : {}),
      }));

      const upsertData = {
        alt_olcut_id: String(resolvedParams.id),
        donem_id: String(selectedPeriod.id),
        icerik: sanitizeReportHtmlLinks(raporMetni ?? '', ''),
        icerik_en: sanitizeReportHtmlLinks(raporMetniEn ?? '', ''),
        kanitlar: normalizedKanitlar,
        base_evidence_identities: baseEvidenceIdentities,
      };

      // Sunucu taraflı güvenli 3 yollu birleştirme ve full/evidence_only ayrımı yapan API
      const saveRes = await fetch('/api/rapor/kaydet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(upsertData),
      });

      const saveJson = await saveRes.json().catch(() => ({}));
      if (!saveRes.ok) {
        if (saveRes.status === 409) {
          setIsSaveConfirmModalOpen(false);
        }
        throw new Error(saveJson.error || 'Rapor kaydedilemedi.');
      }

      const persistedKanitlar = Array.isArray(saveJson?.data?.kanitlar)
        ? saveJson.data.kanitlar
        : normalizedKanitlar;
      setKanitlar(persistedKanitlar);
      setBaseEvidenceIdentities(
        Array.isArray(saveJson?.base_evidence_identities)
          ? saveJson.base_evidence_identities
          : extractEvidenceIdentities(persistedKanitlar)
      );
      if (saveJson?.data?.onay_durumu !== undefined) {
        setOnayDurumu(saveJson.data.onay_durumu || 'bekliyor');
        setRedNedeni(saveJson.data.red_nedeni ?? null);
      }
      setHasUnsavedOdrEvidenceNotice(false);
      setPukoSyncDiffBanner(null);
      setIsSaveConfirmModalOpen(false);

      alert(t('save_success'));
    } catch (err: any) {
      console.error(err);
      alert(`${t('error_prefix')}${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSyncFromPuko = async () => {
    if (isReadOnly || !selectedPeriod?.id) return;
    setIsSyncingFromPuko(true);
    try {
      const { data: stageRows, error: stageErr } = await supabase
        .from('puko_degerlendirmeleri')
        .select('puko_asamasi, kanit_dosyalari')
        .eq('alt_olcut_id', resolvedParams.id)
        .eq('donem_id', selectedPeriod.id);

      if (stageErr) throw stageErr;

      const syncResult = syncOdrEvidenceListWithPuko({
        currentOdrEvidences: kanitlar,
        pukoStages: stageRows || [],
      });

      const trRec = reconcileOdrHtmlAfterEvidenceSync({
        html: raporMetni,
        lang: 'tr',
        syncedKanitlar: syncResult.syncedKanitlar,
        removedItems: syncResult.removedItems,
      });
      const enRec = reconcileOdrHtmlAfterEvidenceSync({
        html: raporMetniEn,
        lang: 'en',
        syncedKanitlar: syncResult.syncedKanitlar,
        removedItems: syncResult.removedItems,
      });

      if (trRec.updatedCitationCount > 0 || trRec.html !== raporMetni) {
        setRaporMetni(trRec.html);
        editorRef.current?.setHTML(trRec.html);
      }
      if (enRec.updatedCitationCount > 0 || enRec.html !== raporMetniEn) {
        setRaporMetniEn(enRec.html);
        editorEnRef.current?.setHTML(enRec.html);
      }

      setKanitlar(syncResult.syncedKanitlar);
      setPukoSyncDiffBanner(null);

      const combinedStale = [...trRec.staleLinksInHtml, ...enRec.staleLinksInHtml];
      setStaleHtmlLinkWarnings(combinedStale);

      const totalUpdatedCitations = trRec.updatedCitationCount + enRec.updatedCitationCount;
      if (!syncResult.hasChanges && totalUpdatedCitations === 0 && combinedStale.length === 0) {
        alert(t('sync_already_up_to_date'));
      } else {
        alert(
          t('sync_success_summary', {
            added: syncResult.addedItems.length,
            removed: syncResult.removedItems.length,
            updated: totalUpdatedCitations,
          })
        );
      }
    } catch (err: any) {
      console.error('PUKÖ sync error:', err);
      alert(`${t('error_prefix')}${err?.message || 'Kanıt eşitlemesi sırasında hata oluştu.'}`);
    } finally {
      setIsSyncingFromPuko(false);
    }
  };

  const filterActiveStressIssues = (
    check: TekOdrDegerlendirmeSonucu,
    istisnalar: Map<string, StresIstisnaKaydi>
  ): TekOdrDegerlendirmeSonucu => {
    if (!selectedPeriod) return check;

    const temizUncited = (check.uncitedTrEvidences || []).filter(u => {
      const key = buildIstisnaAnahtari({
        donemId: selectedPeriod.id,
        altOlcutId: resolvedParams.id,
        sorunTipi: 'kanit_fark',
        kanitKimligi: u.url || u.dosya_adi || u.asama,
      });
      return !istisnalar.get(key)?.aktif;
    });

    const temizIssues = (check.issues || []).filter(issue => {
      const key = buildIstisnaAnahtari({
        donemId: selectedPeriod.id,
        altOlcutId: resolvedParams.id,
        sorunTipi: issue.sorun_tipi,
        kanitKimligi: issue.eksik_kanitlar?.[0] || 'genel',
      });
      return !istisnalar.get(key)?.aktif;
    });

    const warningDetails: string[] = [];
    temizUncited.forEach(u => {
      const label = u.kanit_no ? `[Kanıt ${u.kanit_no}]` : '[Kanıt]';
      warningDetails.push(`${label} ${u.dosya_adi} (${u.asama} aşaması) - Türkçe ÖDR metninde henüz atıf almamıştır.`);
    });
    temizIssues.forEach(issue => {
      warningDetails.push(issue.aciklama);
    });

    const hasIssue = warningDetails.length > 0;
    return {
      hasIssue,
      warningMessage: hasIssue ? warningDetails.join(' | ') : null,
      warningDetails,
      issues: temizIssues,
      uncitedTrEvidences: temizUncited,
    };
  };

  const handleBannerAcceptExceptions = async () => {
    if (!selectedPeriod || !rawStressCheck) return;
    try {
      setIsActionSubmitting(true);
      const nextMap = new Map(istisnaMap);

      for (const u of rawStressCheck.uncitedTrEvidences || []) {
        const saved = await kaydetStresIstisna({
          supabase,
          donemId: selectedPeriod.id,
          altOlcutId: resolvedParams.id,
          sorunTipi: 'kanit_fark',
          kanitKimligi: u.url || u.dosya_adi || u.asama,
          aktif: true,
          gerekce: 'ÖDR ekranından istisna olarak onaylandı',
        });
        nextMap.set(saved.istisna_anahtari, saved);
      }

      for (const issue of rawStressCheck.issues || []) {
        const saved = await kaydetStresIstisna({
          supabase,
          donemId: selectedPeriod.id,
          altOlcutId: resolvedParams.id,
          sorunTipi: issue.sorun_tipi,
          kanitKimligi: issue.eksik_kanitlar?.[0] || 'genel',
          aktif: true,
          gerekce: 'ÖDR ekranından istisna olarak onaylandı',
        });
        nextMap.set(saved.istisna_anahtari, saved);
      }

      setIstisnaMap(nextMap);
      setOdrStressWarning(null);
      alert('Tüm uyarılar istisna olarak kabul edildi ve kaydedildi.');
    } catch (err: any) {
      alert(`İstisna kaydedilemedi: ${err.message}`);
    } finally {
      setIsActionSubmitting(false);
    }
  };

  const handleSave = async () => {
    try {
      if (!selectedPeriod) throw new Error("Aktif dönem seçili değil.");

      // Kayıt öncesi stres testi değerlendirmesi yap
      const { data: stageRows, error: stageRowsError } = await supabase
        .from('puko_degerlendirmeleri')
        .select('id, alt_olcut_id, puko_asamasi, aciklama, kanit_dosyalari, durum, red_nedeni, donem_id')
        .eq('alt_olcut_id', String(resolvedParams.id))
        .eq('donem_id', String(selectedPeriod.id));

      if (stageRowsError) throw stageRowsError;

      const rawCheck = degerlendirTekOdr({
        altOlcutId: resolvedParams.id,
        kod: olcutDetay?.kod || '',
        olcutAdi: olcutDetay?.olcut_adi || '',
        icerikTr: raporMetni,
        icerikEn: raporMetniEn,
        kanitlar: kanitlar,
        pukoStages: stageRows || [],
      });
      setRawStressCheck(rawCheck);

      const stressCheck = filterActiveStressIssues(rawCheck, istisnaMap);

      // Eğer herhangi bir uyarı varsa inisiyatif modalını aç
      if (stressCheck.hasIssue && stressCheck.warningDetails && stressCheck.warningDetails.length > 0) {
        setSaveWarningDetails(stressCheck.warningDetails);
        setOdrStressWarning(stressCheck.warningMessage);
        setIsSaveConfirmModalOpen(true);
        return;
      }

      setOdrStressWarning(null);
      await executeSave();
    } catch (err: any) {
      console.error(err);
      alert(`${t('error_prefix')}${err.message}`);
    }
  };

  const executeApprove = async (recordToApprove: any) => {
    setIsActionSubmitting(true);
    try {
      // 1. Önce anlık snapshot al
      const [
        { data: currentOdr, error: odrFetchErr },
        { data: currentStages, error: stagesFetchErr }
      ] = await Promise.all([
        supabase
          .from('ozdegerlendirme_raporlari')
          .select('id, onay_durumu, red_nedeni')
          .eq('id', recordToApprove.id)
          .single(),
        supabase
          .from('puko_degerlendirmeleri')
          .select('id, durum, red_nedeni')
          .eq('alt_olcut_id', resolvedParams.id)
          .eq('donem_id', selectedPeriod?.id)
      ]);

      if (odrFetchErr) throw odrFetchErr;
      if (stagesFetchErr) throw stagesFetchErr;

      // 2. ÖDR tablosunu güncelle ve gerçekten 1 satır güncellendiğini doğrula
      const { data: updatedOdr, error: odrError } = await supabase
        .from('ozdegerlendirme_raporlari')
        .update({ onay_durumu: 'onaylandi', red_nedeni: null })
        .eq('id', recordToApprove.id)
        .select('id')
        .maybeSingle();
      if (odrError) throw odrError;
      if (!updatedOdr?.id) {
        throw new Error('Özdeğerlendirme raporu güncellenemedi (yetki veya kayıt bulunamadı).');
      }

      // 3. PUKÖ tablosundaki o alt ölçüte ait tüm beklenen kayıtları 'Onaylandı' yap ve sayıyı doğrula
      const expectedStageIds = new Set((currentStages || []).map((s: any) => String(s.id)));
      const { data: updatedPukoRows, error: pukoError } = await supabase
        .from('puko_degerlendirmeleri')
        .update({ durum: 'Onaylandı', red_nedeni: null })
        .eq('alt_olcut_id', resolvedParams.id)
        .eq('donem_id', selectedPeriod?.id)
        .select('id');

      const updatedStageIds = new Set((updatedPukoRows || []).map((r: any) => String(r.id)));
      const pukoRowsMissing = Array.from(expectedStageIds).some(id => !updatedStageIds.has(id));

      if (pukoError || pukoRowsMissing) {
        // Telafi: ÖDR'yi ve kısmen güncellenmiş PUKÖ satırlarını eski haline geri döndür
        const rollbackErrors: string[] = [];
        try {
          const { data: rbOdr, error: rbOdrErr } = await supabase
            .from('ozdegerlendirme_raporlari')
            .update({
              onay_durumu: currentOdr?.onay_durumu || 'bekliyor',
              red_nedeni: currentOdr?.red_nedeni || null,
            })
            .eq('id', recordToApprove.id)
            .select('id')
            .maybeSingle();
          if (rbOdrErr) {
            rollbackErrors.push(`ÖDR geri alınamadı: ${rbOdrErr.message}`);
          } else if (!rbOdr?.id) {
            rollbackErrors.push('ÖDR geri alma işlemi hiçbir satırı güncellemedi.');
          }

          if (currentStages && currentStages.length > 0 && updatedStageIds.size > 0) {
            const pukoRollbackResults = await Promise.all(
              currentStages
                .filter((stage: any) => updatedStageIds.has(String(stage.id)))
                .map(async (stage: any) => {
                  const { data: rbPuko, error: rbPukoErr } = await supabase
                    .from('puko_degerlendirmeleri')
                    .update({ durum: stage.durum, red_nedeni: stage.red_nedeni })
                    .eq('id', stage.id)
                    .select('id')
                    .maybeSingle();
                  if (rbPukoErr) return `PUKÖ #${stage.id}: ${rbPukoErr.message}`;
                  if (!rbPuko?.id) return `PUKÖ #${stage.id} güncellenemedi`;
                  return null;
                })
            );
            for (const errMsg of pukoRollbackResults) {
              if (errMsg) rollbackErrors.push(errMsg);
            }
          }
        } catch (rollbackErr: any) {
          console.error('ÖDR/PUKÖ telafi geri alma hatası:', rollbackErr);
          rollbackErrors.push(rollbackErr?.message || 'Beklenmeyen geri alma hatası');
        }

        const reason = pukoError
          ? pukoError.message
          : `Beklenen ${expectedStageIds.size} PUKÖ kaydından ${updatedStageIds.size} tanesi güncellenebildi.`;
        if (rollbackErrors.length > 0) {
          console.error('ÖDR/PUKÖ telafi geri alma hataları:', rollbackErrors);
          throw new Error(
            `PUKÖ tablosu güncellenemedi (${reason}). UYARI: Telafi geri alması başarısız oldu (${rollbackErrors.join('; ')}); kısmi güncelleme kalmış olabilir, lütfen kontrol ediniz.`
          );
        }
        throw new Error(`PUKÖ tablosu güncellenemedi (${reason}). ÖDR durumu geri alındı.`);
      }

      try {
        await logAction({
          supabase,
          islemTipi: 'UPDATE',
          tabloAdi: 'ozdegerlendirme_raporlari (onay)',
          kayitId: recordToApprove.id,
          yeniVeri: { durum: 'Onaylandı', alt_olcut_id: resolvedParams.id },
        });
      } catch (logErr) {
        console.warn('Onay log kaydı oluşturulamadı:', logErr);
      }

      // Bildirim Ekleme İşlemi
      const { data: { user: currentUser } } = await supabase.auth.getUser();
      const targetUserId = recordToApprove.olusturan_id || recordToApprove.kullanici_id || recordToApprove.user_id || null;
      
      if (currentUser) {
        try {
          await supabase.from('bildirimler').insert({
            gonderen_id: currentUser.id,
            alici_id: targetUserId,
            mesaj: `Özdeğerlendirme Raporunuz ONAYLANDI.`,
            tip: 'onay',
            ilgili_kayit_id: resolvedParams.id
          });
        } catch (e) {
          console.warn("Bildirim tablosu henüz oluşturulmamış olabilir.", e);
        }
      }

      setOnayDurumu('onaylandi');
      setIsApproveConfirmModalOpen(false);
      alert(t('approve_success'));
    } catch (err: any) {
      alert(`${t('error_approve')}${err.message}`);
    } finally {
      setIsActionSubmitting(false);
    }
  };

  const handleApprove = async () => {
    setIsActionSubmitting(true);
    try {
      const [
        { data: currentRecord, error: recordError },
        { data: stageRows, error: stageError },
      ] = await Promise.all([
        supabase
          .from('ozdegerlendirme_raporlari')
          .select('*')
          .eq('alt_olcut_id', String(resolvedParams.id))
          .eq('donem_id', selectedPeriod?.id)
          .maybeSingle(),
        supabase
          .from('puko_degerlendirmeleri')
          .select('alt_olcut_id, puko_asamasi, aciklama, kanit_dosyalari, durum, donem_id')
          .eq('alt_olcut_id', String(resolvedParams.id))
          .eq('donem_id', selectedPeriod?.id),
      ]);

      if (recordError) throw recordError;
      if (stageError) throw stageError;
      if (!currentRecord) {
        throw new Error('Onaylanacak rapor kaydı bulunamadı. Lütfen önce raporu kaydediniz.');
      }

      setPendingApproveRecord(currentRecord);

      const rawCheck = degerlendirTekOdr({
        altOlcutId: resolvedParams.id,
        kod: olcutDetay?.kod || '',
        olcutAdi: olcutDetay?.olcut_adi || '',
        icerikTr: currentRecord?.icerik ?? raporMetni,
        icerikEn: currentRecord?.icerik_en ?? raporMetniEn,
        kanitlar: currentRecord?.kanitlar ?? kanitlar,
        pukoStages: stageRows || [],
      });
      setRawStressCheck(rawCheck);

      const stressCheck = filterActiveStressIssues(rawCheck, istisnaMap);

      // Eğer uyarı varsa yönetici inisiyatifi modalını aç
      if (stressCheck.hasIssue && stressCheck.warningDetails && stressCheck.warningDetails.length > 0) {
        setApproveWarningDetails(stressCheck.warningDetails);
        setOdrStressWarning(stressCheck.warningMessage);
        setIsApproveConfirmModalOpen(true);
        return;
      }

      setOdrStressWarning(null);
      await executeApprove(currentRecord);
    } catch (err: any) {
      alert(`${t('error_approve')}${err.message}`);
    } finally {
      setIsActionSubmitting(false);
    }
  };

  const handleRejectSubmit = async () => {
    if (!rejectReason.trim()) {
      alert(t('enter_reject_reason'));
      return;
    }
    setIsActionSubmitting(true);
    try {
      const { data: currentRecord } = await supabase
        .from('ozdegerlendirme_raporlari')
        .select('id')
        .eq('alt_olcut_id', String(resolvedParams.id))
        .eq('donem_id', selectedPeriod?.id)
        .maybeSingle();

      if (!currentRecord?.id) {
        throw new Error('Rapor kaydı bulunamadı.');
      }

      const res = await fetch('/api/rapor/reddet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raporId: currentRecord.id,
          redNedeni: rejectReason.trim(),
        }),
      });

      const resData = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(resData?.error || 'Rapor reddedilirken bir hata oluştu.');
      }

      setOnayDurumu('reddedildi');
      setRedNedeni(rejectReason.trim());
      setIsRejectModalOpen(false);
      setRejectReason('');
      alert(t('reject_success'));
    } catch (err: any) {
      alert(`${t('error_reject')}${err.message}`);
    } finally {
      setIsActionSubmitting(false);
    }
  };

  const handleKanitEkle = (index: number, target: 'tr' | 'en' = 'tr') => {
    if (isReadOnly) return;
    const doc = kanitlar[index];
    if (!doc) return;

    // Hedef 'en' ise [Evidence X], 'tr' ise [Kanıt X]
    const label = target === 'en' ? `[Evidence ${index + 1}]` : `[Kanıt ${index + 1}]`;
    const safeUrl = toProxyStorageUrl(doc.url, '');
    const evIdAttr = doc.evidence_id ? ` data-evidence-id="${doc.evidence_id}"` : '';
    const anchorHTML = `&nbsp;<a${evIdAttr} href="${safeUrl}" rel="noopener noreferrer" style="color: #2563eb; font-weight: bold; text-decoration: underline; cursor: pointer;">${label}</a>&nbsp;`;
    
    if (target === 'tr') {
      if (editorRef.current) {
        editorRef.current.insertContent(anchorHTML);
      } else {
        setRaporMetni(prev => (prev || '') + anchorHTML);
      }
    } else {
      if (editorEnRef.current) {
        editorEnRef.current.insertContent(anchorHTML);
      } else {
        setRaporMetniEn(prev => (prev || '') + anchorHTML);
      }
    }
  };

  const applySuccessfulAttachResult = (uploadData: any) => {
    const publicUrl = uploadData.url;
    const attachedName = uploadData.name || newEvidenceName.trim();
    const attachedEvidenceId = uploadData.evidence_id;

    let nextList: any[];
    let insertedIndex: number;

    if (uploadData.odr_persisted && Array.isArray(uploadData.odr_kanitlar) && uploadData.odr_kanitlar.length > 0) {
      nextList = uploadData.odr_kanitlar;
      const matchIdx = nextList.findIndex(
        (k: any) => k?.evidence_id === attachedEvidenceId || k?.url === publicUrl
      );
      insertedIndex = matchIdx >= 0 ? matchIdx + 1 : nextList.length;
      setKanitlar(nextList);
      setBaseEvidenceIdentities(
        Array.isArray(uploadData.base_evidence_identities)
          ? uploadData.base_evidence_identities
          : extractEvidenceIdentities(nextList)
      );
      setHasUnsavedOdrEvidenceNotice(false);
    } else {
      const yeniKanit = {
        evidence_id: attachedEvidenceId,
        evidence_no: uploadData.odr_evidence_no ?? uploadData.puko_evidence_no ?? kanitlar.length + 1,
        no: uploadData.odr_evidence_no ?? uploadData.puko_evidence_no ?? kanitlar.length + 1,
        name: attachedName,
        url: publicUrl,
        storagePath: uploadData.storagePath,
        bucket: uploadData.bucket,
        puko_asamasi: uploadData.puko_asamasi || selectedAttachStage,
        size: uploadData.size,
      };
      nextList = [...kanitlar, yeniKanit];
      insertedIndex = nextList.length;
      setKanitlar(nextList);
      setHasUnsavedOdrEvidenceNotice(true);
    }

    // Yalnızca TR metnine [Kanıt N] atfı ekle; EN atfı kullanıcının + EN işlemi ve rapor kaydıyla sınırlıdır
    const safeUrl = toProxyStorageUrl(publicUrl, '');
    const evAttr = attachedEvidenceId ? ` data-evidence-id="${attachedEvidenceId}"` : '';
    const anchorHTML = `&nbsp;<a${evAttr} href="${safeUrl}" rel="noopener noreferrer" style="color: #2563eb; font-weight: bold; text-decoration: underline; cursor: pointer;">[Kanıt ${insertedIndex}]</a>&nbsp;`;

    if (editorRef.current) {
      editorRef.current.insertContent(anchorHTML);
    } else {
      setRaporMetni(prev => (prev || '') + anchorHTML);
    }

    setPendingUploadRetryContext(null);
    setEvidenceUploadError(null);
    setIsEvidenceModalOpen(false);
    setNewEvidenceName('');
    setSelectedAttachStage('');
    setPukoSyncDiffBanner(null);

    if (uploadData.odr_persisted === false) {
      alert(t('modal_unsaved_odr_notice'));
    } else {
      alert('Kanıt hem seçilen PUKÖ aşamasına hem ÖDR listesine eklendi ve Türkçe metne atıf yerleştirildi.');
    }
  };

  const handleFileUploadForInText = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (pendingUploadRetryContext) {
      event.target.value = '';
      setEvidenceUploadError(t('modal_unverified_notice'));
      return;
    }

    if (!newEvidenceName.trim() || !selectedAttachStage) {
      event.target.value = '';
      setEvidenceUploadError(t('modal_missing_fields'));
      return;
    }

    if (!event.target.files || event.target.files.length === 0) return;

    const file = event.target.files[0];

    const validation = await validateUploadedFile(file);
    if (!validation.valid) {
      setEvidenceUploadError(validation.error || t('upload_error'));
      event.target.value = '';
      return;
    }

    const fileExt = file.name.split('.').pop()?.toLowerCase() || '';
    const nameCheck = sanitizeEvidenceDisplayName(newEvidenceName.trim(), fileExt ? `.${fileExt}` : '');
    if (!nameCheck.valid) {
      setEvidenceUploadError(nameCheck.error);
      event.target.value = '';
      return;
    }

    setIsUploadingInText(true);
    setEvidenceUploadError(null);
    try {
      const uploadFormData = new FormData();
      uploadFormData.append('file', file);
      uploadFormData.append('bucket', 'dokumanlar');
      uploadFormData.append('resource_type', 'ozdegerlendirme_raporu');
      uploadFormData.append('puko_asamasi', selectedAttachStage);
      uploadFormData.append('display_name', nameCheck.finalName);
      uploadFormData.append('alt_olcut_id', String(resolvedParams.id));
      if (selectedPeriod?.id) {
        uploadFormData.append('donem_id', String(selectedPeriod.id));
      }

      const uploadRes = await fetch('/api/storage/upload', {
        method: 'POST',
        body: uploadFormData,
      });

      const uploadData = await uploadRes.json().catch(() => ({}));
      if (uploadRes.status === 202 && uploadData?.status === 'unverified' && uploadData?.retryContext) {
        setPendingUploadRetryContext(uploadData.retryContext);
        setEvidenceUploadError(uploadData.error || t('modal_unverified_notice'));
        return;
      }

      if (!uploadRes.ok || !uploadData.success) {
        throw new Error(uploadData.error || t('upload_error'));
      }

      applySuccessfulAttachResult(uploadData);
    } catch (error: any) {
      console.error('Upload error:', error);
      setEvidenceUploadError(error?.message || t('upload_error'));
    } finally {
      setIsUploadingInText(false);
      if (event.target) event.target.value = '';
    }
  };

  const handleRetryPendingAttach = async () => {
    if (!pendingUploadRetryContext) return;
    setIsUploadingInText(true);
    setEvidenceUploadError(null);
    try {
      const res = await fetch('/api/storage/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pendingUploadRetryContext),
      });
      const json = await res.json().catch(() => ({}));

      if (res.status === 202 && json?.status === 'unverified') {
        if (json.retryContext) {
          setPendingUploadRetryContext(json.retryContext);
        }
        setEvidenceUploadError(json.error || t('modal_unverified_notice'));
        return;
      }

      if (!res.ok || !json?.success) {
        throw new Error(json?.error || t('upload_error'));
      }

      applySuccessfulAttachResult(json);
    } catch (error: any) {
      setEvidenceUploadError(error?.message || t('modal_unverified_notice'));
    } finally {
      setIsUploadingInText(false);
    }
  };

  const handleYeniKanitTanımla = () => {
    if (isReadOnly) return;
    if (!pendingUploadRetryContext) {
      setEvidenceUploadError(null);
    }
    setIsEvidenceModalOpen(true);
  };

  if (isLoading) {
    return <div className="h-full flex items-center justify-center p-20"><Loader2 className="w-10 h-10 animate-spin text-blue-600" /></div>;
  }

  return (
    <div className="p-8 max-w-[1400px] mx-auto animate-in fade-in duration-500">
      <div className="mb-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-col gap-2">
          <div className="text-sm text-slate-700 flex items-center gap-2 font-medium">
            <span className="cursor-pointer hover:text-blue-600">{t('home')}</span> &gt; 
            <span className="cursor-pointer hover:text-blue-600">{t('criteria')}</span> &gt;
            <span className="text-slate-800">{[olcutDetay?.kod, getLocalizedField(olcutDetay, 'olcut_adi', locale)].filter(Boolean).join(' ') || `Ölçüt #${resolvedParams.id}`}</span>
          </div>
          <div className="flex items-center gap-2">
            <h2 className="text-2xl font-bold text-slate-800">
              {[olcutDetay?.kod, getLocalizedField(olcutDetay, 'olcut_adi', locale)].filter(Boolean).join(' ') || `Ölçüt #${resolvedParams.id}`}
            </h2>
            <Info className="w-4 h-4 text-slate-400 cursor-pointer" />
          </div>
          <p className="text-sm text-slate-800">{t('synthesis_desc')}</p>
        </div>

        {/* ACL Uyarı Bannerı */}
        {isReadOnly && !isAdmin && olcutDetay && (olcutDetay.erisim_baslangic || olcutDetay.erisim_bitis) && (
          <div className="flex-1 max-w-2xl mx-4 p-4 bg-amber-50 border border-amber-200 rounded-xl flex items-center gap-3 text-amber-800 animate-pulse">
            <Info className="w-5 h-5 text-amber-600 flex-shrink-0" />
            <p className="text-xs font-bold leading-relaxed">
              DİKKAT: Bu ölçüt için veri giriş süresi kısıtlanmıştır. 
              {olcutDetay.erisim_baslangic && ` Başlangıç: ${new Date(olcutDetay.erisim_baslangic).toLocaleString()}`}
              {olcutDetay.erisim_bitis && ` Bitiş: ${new Date(olcutDetay.erisim_bitis).toLocaleString()}`}
            </p>
          </div>
        )}

        {/* Onay/Red Durumu Göstergesi */}
        <div className="flex items-center gap-3 mt-4 md:mt-0">
          {onayDurumu && (
            <div className={`flex flex-col items-end gap-1`}>
              <div className={`px-4 py-1.5 rounded-lg text-sm font-bold border uppercase tracking-wider ${
                onayDurumu === 'onaylandi' ? 'bg-green-50 text-green-700 border-green-200' : 
                onayDurumu === 'reddedildi' ? 'bg-red-50 text-red-700 border-red-200' :
                'bg-amber-50 text-amber-700 border-amber-200'
              }`}>
                {
                  onayDurumu === 'onaylandi' ? tPhase('status_approved') : 
                  onayDurumu === 'reddedildi' ? tPhase('status_rejected') : 
                  tPhase('status_pending')
                }
              </div>
              {onayDurumu === 'reddedildi' && redNedeni && (
                <div className="text-[11px] text-red-600 font-medium max-w-xs text-right">
                  Neden: {redNedeni}
                </div>
              )}
            </div>
          )}
          
          {(isAdmin || isCoordinator) && (
            <>
              <button 
                onClick={handleApprove}
                disabled={isActionSubmitting || onayDurumu === 'onaylandi'}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold transition-colors shadow-sm"
              >
                {t('approve_criterion')}
              </button>
              <button 
                onClick={() => setIsRejectModalOpen(true)}
                disabled={isActionSubmitting || onayDurumu === 'reddedildi'}
                className="bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-semibold transition-colors shadow-sm"
              >
                {t('reject_criterion')}
              </button>
            </>
          )}
        </div>
      </div>

      <StepPanel activeStepId="rapor" altOlcutId={resolvedParams.id} />

      {/* Stres Testi Bilgilendirici Uyarı Bannerı */}
      {odrStressWarning && (
        <div className="mb-6 p-4 rounded-xl border border-amber-200 bg-amber-50/90 text-amber-900 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-sm animate-in fade-in duration-300">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs font-bold text-amber-900">{odrStressWarning}</p>
              <p className="text-[11px] text-amber-700 mt-0.5">
                Akreditasyon stres testini kusursuz geçmek için ÖDR metnindeki tüm [Kanıt N] ve İngilizce [Evidence N] bağlantılarını kontrol ediniz.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
            {rawStressCheck && (
              <button
                onClick={handleBannerAcceptExceptions}
                disabled={isActionSubmitting}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-bold shadow-sm transition-all flex items-center gap-1.5 disabled:opacity-50"
                title="Bu uyarıları inceledim, sorun yok / istisna olarak kabul et"
              >
                <CheckCircle className="w-3.5 h-3.5" />
                Sorun Yok (İstisna Kabul Et)
              </button>
            )}
            <button
              onClick={() => setOdrStressWarning(null)}
              className="text-amber-500 hover:text-amber-800 p-1 rounded-lg hover:bg-amber-100/60 transition-colors shrink-0"
              title="Kapat"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}


      <div className="bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden mb-6 relative min-h-[400px]">
        {!raporOlusturuldu && !isGenerating ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-12 text-center bg-gradient-to-br from-blue-50/50 to-white">
            <div className="w-24 h-24 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center mb-6 shadow-inner">
              <FileSignature className="w-12 h-12" />
            </div>
            <h3 className="text-2xl font-black text-slate-800 mb-3">{t('title')}</h3>
            <p className="text-slate-500 max-w-lg mb-8 leading-relaxed">
              {t('merge_data_description') || 'Özdeğerlendirme Raporunuzu oluşturmak için verileri birleştirin.'}
            </p>
            <button 
              onClick={handleRaporOlustur}
              className="group relative inline-flex items-center justify-center gap-3 px-10 py-5 font-bold text-white transition-all duration-300 bg-blue-600 rounded-full hover:bg-blue-700 hover:scale-105 hover:shadow-[0_0_40px_rgba(37,99,235,0.4)] focus:outline-none overflow-hidden"
            >
              <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/20 to-transparent -translate-x-full group-hover:animate-[shimmer_1.5s_infinite]" />
              <FileSearch className="w-6 h-6 relative z-10" />
              <span className="text-lg relative z-10">{t('pull_and_edit')}</span>
            </button>
          </div>
        ) : isGenerating ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-12 text-center bg-white">
             <Loader2 className="w-16 h-16 animate-spin text-blue-600 mb-6" />
             <h3 className="text-xl font-bold text-slate-700 mb-2">Veriler Birleştiriliyor...</h3>
             <p className="text-slate-500">Önceki aşamalardaki bilgiler toparlanıyor.</p>
          </div>
        ) : (
          <div className="flex flex-col h-full">
            <div className="bg-blue-600 p-6 flex items-center justify-between text-white flex-wrap gap-4">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="w-8 h-8 text-blue-200" />
                <div>
                  <h3 className="text-xl font-bold">{t('editor_title')}</h3>
                  <p className="text-blue-100 text-sm">{t('editor_desc')}</p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                {!isObserver && (
                  <button 
                    onClick={exportToWord}
                    className="bg-white/20 hover:bg-white/30 px-4 py-2 rounded-xl text-sm font-semibold transition-colors flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" /> {t('download_word')}
                  </button>
                )}
                <button 
                  onClick={handleRaporOlustur}
                  className="bg-white/20 hover:bg-white/30 px-4 py-2 rounded-xl text-sm font-semibold transition-colors flex items-center gap-2"
                >
                  <FileSearch className="w-4 h-4" /> {t('re_pull')}
                </button>
                {!isReadOnly && (
                  <button 
                    onClick={handleSave}
                    disabled={isSaving}
                    className="bg-emerald-500 hover:bg-emerald-600 px-5 py-2 rounded-xl text-sm font-bold transition-all flex items-center gap-2 shadow-lg disabled:opacity-70"
                  >
                    {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {isSaving ? t('saving_report') : t('save_report')}
                  </button>
                )}
              </div>
            </div>

            <div className="p-8 lg:p-12 bg-[#FAFAFA] border-b border-slate-200 space-y-8">
              <div>
                <h4 className="text-base font-bold text-slate-800 mb-2">Türkçe Rapor Metni</h4>
                <RichTextEditor ref={editorRef} content={raporMetni} onChange={setRaporMetni} readOnly={isReadOnly} minHeight="400px" />
              </div>
              
              <div className="border-t border-slate-200 pt-6">
                <h4 className="text-base font-bold text-slate-800 mb-2 flex items-center gap-2">
                  {t('english_report_title')}
                  <span className="text-xs font-normal text-slate-500">({t('english_report_desc')})</span>
                </h4>
                <RichTextEditor ref={editorEnRef} content={raporMetniEn} onChange={setRaporMetniEn} readOnly={isReadOnly} minHeight="400px" />
              </div>
            </div>

            <div className="p-8 lg:p-12 bg-white">
              {hasUnsavedOdrEvidenceNotice && (
                <div className="mb-4 p-4 rounded-xl border border-amber-200 bg-amber-50 text-amber-900 text-xs font-semibold flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>{t('modal_unsaved_odr_notice')}</span>
                </div>
              )}

              {pukoSyncDiffBanner && !isReadOnly && (
                <div className="mb-4 p-4 rounded-xl border border-blue-200 bg-blue-50/90 text-blue-900 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                    <span className="font-semibold">
                      {t('sync_diff_banner', {
                        added: pukoSyncDiffBanner.added,
                        removed: pukoSyncDiffBanner.removed,
                      })}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleSyncFromPuko}
                    disabled={isSyncingFromPuko}
                    className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-sm transition-colors disabled:opacity-60"
                  >
                    {isSyncingFromPuko ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    {isSyncingFromPuko ? t('sync_from_puko_running') : t('sync_from_puko_button')}
                  </button>
                </div>
              )}

              {staleHtmlLinkWarnings.length > 0 && (
                <div className="mb-4 p-4 rounded-xl border border-red-200 bg-red-50 text-red-900 text-xs space-y-1.5">
                  <div className="font-bold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                    <span>{t('sync_stale_links_warning')}</span>
                  </div>
                  <ul className="list-disc list-inside pl-1 space-y-1">
                    {staleHtmlLinkWarnings.map((w, idx) => (
                      <li key={idx}>
                        <span className="font-semibold">{w.label}</span> — {w.evidenceName}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <h3 className="text-xl font-bold text-slate-800 mb-6 flex flex-wrap items-center justify-between gap-3 border-b pb-4">
                <div className="flex items-center gap-2">
                  <FileText className="w-6 h-6 text-blue-600" />
                  {t('evidence_list_title')}
                </div>
                {!isReadOnly && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={handleSyncFromPuko}
                      disabled={isSyncingFromPuko}
                      className="flex items-center gap-2 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 px-4 py-2 rounded-xl text-sm font-bold transition-all disabled:opacity-60"
                    >
                      {isSyncingFromPuko ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                      {isSyncingFromPuko ? t('sync_from_puko_running') : t('sync_from_puko_button')}
                    </button>
                    <button
                      onClick={handleYeniKanitTanımla}
                      className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-xl text-sm font-bold transition-all shadow-lg active:scale-95"
                    >
                      <Plus className="w-4 h-4" /> {t('add_new_evidence')}
                    </button>
                  </div>
                )}
              </h3>
              
              {kanitlar.length === 0 ? (
                <div className="text-slate-500 italic p-6 bg-slate-50 rounded-xl border border-slate-200 border-dashed text-center">
                  {t('no_evidence_uploaded')}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                        <th className="py-3 px-4 w-24">{t('evidence_no')}</th>
                        <th className="py-3 px-4">{t('evidence_name')}</th>
                        <th className="py-3 px-4 w-32 text-center">{t('actions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {kanitlar.map((doc, idx) => (
                        <tr key={idx} id={`kanit-${idx}`} className="hover:bg-slate-50 transition-colors group">
                          <td className="py-3 px-4 font-bold text-blue-600">
                            Kanıt {idx + 1}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2 flex-wrap">
                              <a 
                                href={toProxyStorageUrl(doc.url, '') || doc.url} 
                                target="_blank" 
                                rel="noopener noreferrer" 
                                className="text-slate-700 hover:text-blue-600 font-medium flex items-center gap-2"
                              >
                                <LinkIcon className="w-4 h-4 text-slate-400" />
                                : ({doc.name})
                              </a>
                              {(!isReadOnly &&
                                !isObserver &&
                                selectedPeriod?.is_active !== false &&
                                selectedPeriod?.is_sealed !== true &&
                                Boolean(resolveItemStorageTarget(doc))) && (
                                <button
                                  type="button"
                                  onClick={() => setRenameTargetDoc(doc)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors"
                                  title={tRename('button_label')}
                                >
                                  <FilePenLine className="w-3 h-3" />
                                  {tRename('button_label')}
                                </button>
                              )}
                            </div>
                            {doc.size && <span className="text-xs text-slate-400 block mt-1">{doc.size} KB</span>}
                          </td>
                          <td className="py-3 px-4 text-center">
                            {!isReadOnly && (
                              <div className="flex gap-2 justify-center">
                                <button 
                                  onClick={() => handleKanitEkle(idx, 'tr')}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-blue-600 hover:bg-blue-600 hover:text-white rounded-lg text-xs font-semibold transition-colors"
                                >
                                  <Plus className="w-3.5 h-3.5" /> TR
                                </button>
                                <button 
                                  onClick={() => handleKanitEkle(idx, 'en')}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-orange-50 text-orange-600 hover:bg-orange-600 hover:text-white rounded-lg text-xs font-semibold transition-colors"
                                >
                                  <Plus className="w-3.5 h-3.5" /> EN
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Reject Modal */}
      {isRejectModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between">
              <h3 className="font-bold text-slate-800 flex items-center gap-2">
                {t('reject_modal_title')}
              </h3>
              <button 
                onClick={() => setIsRejectModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 transition-colors"
                disabled={isActionSubmitting}
              >
                {t('close')}
              </button>
            </div>
            
            <div className="p-6 space-y-4">
              <p className="text-sm text-slate-500 leading-relaxed">
                {t('reject_desc')}
              </p>
              
              <div className="space-y-1.5">
                <label className="text-sm font-semibold text-slate-700">{t('reject_reason')} (<span className="text-red-500">*</span>)</label>
                <textarea 
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder={t('reject_placeholder')}
                  rows={4}
                  className="w-full bg-slate-50 border border-slate-200 text-slate-700 rounded-xl px-4 py-3 focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-500 transition-all text-sm resize-none"
                />
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-100 bg-slate-50 flex justify-end gap-3">
              <button 
                onClick={() => setIsRejectModalOpen(false)}
                disabled={isActionSubmitting}
                className="px-5 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-200 rounded-xl hover:bg-slate-100 transition-colors"
              >
                {t('cancel')}
              </button>
              <button 
                onClick={handleRejectSubmit}
                disabled={isActionSubmitting || !rejectReason.trim()}
                className="flex items-center gap-2 px-5 py-2 text-sm font-medium text-white bg-red-600 border border-red-600 rounded-xl hover:bg-red-700 transition-colors shadow-sm disabled:opacity-50"
              >
                {isActionSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                {t('confirm_reject')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Atıf (Kanıt) Yükleme Modalı */}
      {isEvidenceModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl border border-slate-100 w-full max-w-lg overflow-hidden animate-in zoom-in-95 duration-200 flex flex-col">
            <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-blue-50/50">
              <h3 className="text-xl font-bold text-slate-800 flex items-center gap-2">
                <Plus className="w-6 h-6 text-blue-600" />
                Metin İçi Atıf / Kanıt Ekle
              </h3>
              <button
                type="button"
                disabled={isUploadingInText}
                onClick={() => setIsEvidenceModalOpen(false)}
                className="p-2 hover:bg-white rounded-full transition-colors disabled:opacity-40"
              >
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            
            <div className="p-8 space-y-5">
              <div className="space-y-2">
                <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">
                  {t('modal_stage_label')} <span className="text-red-500">*</span>
                </label>
                <select
                  value={selectedAttachStage}
                  disabled={isUploadingInText || Boolean(pendingUploadRetryContext)}
                  onChange={e => {
                    setSelectedAttachStage(e.target.value as PukoEditableStage | '');
                    if (evidenceUploadError) setEvidenceUploadError(null);
                  }}
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3.5 text-sm font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all disabled:opacity-60"
                >
                  <option value="">{t('modal_stage_placeholder')}</option>
                  <option value="planlama">{t('modal_stage_planlama')}</option>
                  <option value="uygulama">{t('modal_stage_uygulama')}</option>
                  <option value="kontrol">{t('modal_stage_kontrol')}</option>
                  <option value="onlem">{t('modal_stage_onlem')}</option>
                </select>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">
                  Kanıt Adı <span className="text-red-500">*</span>
                </label>
                <input 
                  type="text"
                  value={newEvidenceName}
                  disabled={isUploadingInText || Boolean(pendingUploadRetryContext)}
                  onChange={e => {
                    setNewEvidenceName(e.target.value);
                    if (evidenceUploadError) setEvidenceUploadError(null);
                  }}
                  placeholder="Örn: 2026 Yılı Memnuniyet Anketi"
                  className="w-full bg-slate-50 border border-slate-200 rounded-2xl px-5 py-3.5 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all disabled:opacity-60"
                />
              </div>

              {!pendingUploadRetryContext ? (
                <div className="space-y-2">
                  <label className="text-sm font-bold text-slate-700 uppercase tracking-wider">Dosya Yükle</label>
                  <div
                    onClick={() => {
                      if (isUploadingInText) return;
                      if (!newEvidenceName.trim() || !selectedAttachStage) {
                        setEvidenceUploadError(t('modal_missing_fields'));
                        return;
                      }
                      fileInputRef.current?.click();
                    }}
                    className={`w-full border-2 border-dashed border-slate-200 rounded-3xl p-7 flex flex-col items-center justify-center gap-3 transition-all group ${
                      isUploadingInText
                        ? 'opacity-60 cursor-not-allowed'
                        : 'cursor-pointer hover:border-blue-400 hover:bg-blue-50/50'
                    }`}
                  >
                    <div className="p-3.5 bg-slate-100 rounded-2xl group-hover:bg-blue-100 transition-colors">
                      <Plus className="w-7 h-7 text-slate-400 group-hover:text-blue-600" />
                    </div>
                    <span className="text-sm font-medium text-slate-500 group-hover:text-blue-700">
                      Dosya seçmek için tıklayın
                    </span>
                    <input
                      type="file"
                      ref={fileInputRef}
                      disabled={isUploadingInText}
                      onChange={handleFileUploadForInText}
                      className="hidden"
                      accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.txt,.csv,.png,.jpg,.jpeg,.webp"
                    />
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 space-y-3">
                  <p className="text-xs font-bold text-amber-900">{t('modal_unverified_notice')}</p>
                  <button
                    type="button"
                    disabled={isUploadingInText}
                    onClick={handleRetryPendingAttach}
                    className="w-full py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-colors disabled:opacity-60"
                  >
                    {t('modal_retry_verify_button')}
                  </button>
                </div>
              )}

              {evidenceUploadError && (
                <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-700">
                  {evidenceUploadError}
                </div>
              )}

              {isUploadingInText && (
                <div className="flex items-center justify-center gap-3 text-blue-600 font-bold py-4 bg-blue-50 rounded-2xl border border-blue-100">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  Dosya İşleniyor...
                </div>
              )}
            </div>

            <div className="p-6 bg-slate-50 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                disabled={isUploadingInText}
                onClick={() => setIsEvidenceModalOpen(false)}
                className="px-6 py-3 text-slate-600 font-bold hover:text-slate-800 transition-colors disabled:opacity-40"
              >
                Vazgeç
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hoca Stres Testi Uyarıları & Bilinçli Tercih Modalı */}
      {isSaveConfirmModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl border border-amber-200/80 w-full max-w-lg overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="px-6 py-5 border-b border-amber-100 flex items-center justify-between bg-amber-50/50">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-amber-100 text-amber-700 rounded-xl flex items-center justify-center font-bold">
                  <AlertTriangle className="w-5 h-5 text-amber-600" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">Stres Testi Uyarıları & Tercih Onayı</h3>
                  <p className="text-xs text-amber-700 font-medium">Lütfen aşağıdaki tespitleri inceleyiniz</p>
                </div>
              </div>
              <button 
                onClick={() => setIsSaveConfirmModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-full hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Sistem raporda aşağıdaki durumları tespit etti. Eğer bu düzenlemeyi akademik gerekçelerle (örneğin aynı kanıtın iki farklı gerekçede bilerek kullanılması) yaptıysanız, onaylayarak işleme devam edebilirsiniz:
              </p>

              <div className="bg-amber-50/60 border border-amber-200 rounded-2xl p-4 max-h-60 overflow-y-auto">
                <ul className="space-y-2 text-xs text-amber-900 list-disc list-inside">
                  {saveWarningDetails.map((detail, idx) => (
                    <li key={idx} className="font-semibold leading-relaxed">{detail}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="p-5 bg-slate-50 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-end gap-2.5">
              <button 
                onClick={() => setIsSaveConfirmModalOpen(false)}
                disabled={isSaving}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs hover:bg-slate-100 transition-colors"
              >
                Vazgeç ve Düzenle
              </button>
              <button 
                onClick={executeSave}
                disabled={isSaving}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-colors shadow-sm flex items-center justify-center gap-2"
              >
                {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Bilinçli Olarak Böyle Ekledim, Onaya Gönder
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Yönetici İnisiyatifi / İstisna Onayı Modalı */}
      {isApproveConfirmModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl border border-emerald-200/80 w-full max-w-lg overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="px-6 py-5 border-b border-emerald-100 flex items-center justify-between bg-emerald-50/40">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-emerald-100 text-emerald-700 rounded-xl flex items-center justify-center font-bold">
                  <ShieldAlert className="w-5 h-5 text-emerald-700" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900">Yönetici / Koordinatör İstisna Onayı</h3>
                  <p className="text-xs text-emerald-700 font-medium">Stres Testi Uyarı İncelemesi</p>
                </div>
              </div>
              <button 
                onClick={() => setIsApproveConfirmModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-full hover:bg-slate-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Bu raporda aşağıdaki stres testi uyarıları tespit edilmiştir. İncelediyseniz ve akademik/içerik gerekçeleriyle uygun görüyorsanız inisiyatifinizle onaylayabilirsiniz:
              </p>

              <div className="bg-emerald-50/50 border border-emerald-200 rounded-2xl p-4 max-h-60 overflow-y-auto">
                <ul className="space-y-2 text-xs text-emerald-900 list-disc list-inside">
                  {approveWarningDetails.map((detail, idx) => (
                    <li key={idx} className="font-semibold leading-relaxed">{detail}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="p-5 bg-slate-50 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-end gap-2.5">
              <button 
                onClick={() => setIsApproveConfirmModalOpen(false)}
                disabled={isActionSubmitting}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl border border-slate-200 text-slate-700 font-bold text-xs hover:bg-slate-100 transition-colors"
              >
                Vazgeç
              </button>
              <button 
                onClick={() => executeApprove(pendingApproveRecord)}
                disabled={isActionSubmitting}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-colors shadow-sm flex items-center justify-center gap-2"
              >
                {isActionSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Uyarıları İnceledim, İstisna Olarak Onayla
              </button>
            </div>
          </div>
        </div>
      )}

      {selectedPeriod?.id && (
        <KanitAdlandirModal
          isOpen={Boolean(renameTargetDoc)}
          onClose={() => setRenameTargetDoc(null)}
          donemId={String(selectedPeriod.id)}
          altOlcutId={resolvedParams.id}
          evidenceItem={renameTargetDoc}
          onRenamed={({ storageKey, newName }) => {
            setKanitlar(prev => {
              const next = applyRenameToEvidenceArray(prev, storageKey, newName).updatedItems;
              setBaseEvidenceIdentities(extractEvidenceIdentities(next));
              return next;
            });
          }}
        />
      )}

    </div>
  );
}
