'use client';

import { useState, useEffect, use } from 'react';
import { supabase } from '@/lib/supabase/client';
import { Loader2, Plus, Info, Save, Link as LinkIcon, Settings, CalendarDays, ExternalLink, Trash2, Pencil, Eye, Inbox, CheckCircle2, XCircle, Clock, FileText, Download, Copy, Check, AlertTriangle, X, FilePenLine } from 'lucide-react';
import { degerlendirTekAsama } from '@/lib/pukoStresTesti';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from '@/i18n/routing';
import { logAction } from '@/lib/logger';
import StepPanel from '@/components/StepPanel';
import RichTextEditor, { RichTextEditorRef } from '@/components/RichTextEditor';
import { getLocalizedField } from '@/lib/i18n-utils';
import { validateFileSize, getAssignedLetter, toProxyStorageUrl, sanitizeReportHtmlLinks } from '@/lib/utils';
import { applyRenameToEvidenceArray, resolveItemStorageTarget } from '@/lib/kanitAdlandirma';
import { extractEvidenceIdentities } from '@/lib/odrKanitSync';
import { validateUploadedFile } from '@/lib/fileValidation';
import { usePeriod } from '@/contexts/PeriodContext';
import EvidenceAnnotatorModal from '@/components/EvidenceAnnotatorModal';
import KanitAdlandirModal from '@/components/KanitAdlandirModal';
import { useRef } from 'react';

interface Eylem {
  id?: number;
  iyilestirme_alani: string;
  bulgular: string;
  eylem_faaliyet: string;
  sorumlu: string;
  takvim: string;
  basari_gostergesi: string;
  izleme_durumu: string;
  riskler: string;
}

interface PhaseClientProps {
  params: Promise<{ id: string }>;
  phaseId: string;
  phaseTitle: string;
  showEylemPlanTablosu?: boolean;
}

export default function PhaseClient({ params, phaseId, phaseTitle, showEylemPlanTablosu = false }: PhaseClientProps) {
  const resolvedParams = use(params);
  const [olcutDetay, setOlcutDetay] = useState<any>(null);
  const [aciklama, setAciklama] = useState('');
  const [riskAnalizi, setRiskAnalizi] = useState('');
  const [eylemler, setEylemler] = useState<Eylem[]>([]);
  const [dokumanlar, setDokumanlar] = useState<any[]>([]); // Array of { name: string, url: string, size?: number }
  const [baseEvidenceIdentities, setBaseEvidenceIdentities] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isObserver, setIsObserver] = useState(false);
  const [renameTargetDoc, setRenameTargetDoc] = useState<any>(null);
  const [ustBirimOnerileri, setUstBirimOnerileri] = useState<any[]>([]);
  const [deletedDocs, setDeletedDocs] = useState<any[]>([]); // To hold docs that need physical deletion
  const t = useTranslations('Phase');
  const tStepPanel = useTranslations('StepPanel');
  const tRename = useTranslations('EvidenceRename');
  const locale = useLocale();
  const router = useRouter();
  const { selectedPeriod } = usePeriod();
  
  // Onay / Ret Sistematiği
  const [pukoId, setPukoId] = useState<string | null>(null);
  const [onayDurumu, setOnayDurumu] = useState<string>('');

  // Rich Text Editor Ref for Cursor Position Evidence Tag Insertion
  const editorRef = useRef<RichTextEditorRef>(null);

  // Global Evidence Counter offset from preceding PUKO stages
  const [previousDocsCount, setPreviousDocsCount] = useState<number>(0);

  // Evidence Annotator Modal State
  const [annotatorModalOpen, setAnnotatorModalOpen] = useState(false);
  const [annotatorReadOnly, setAnnotatorReadOnly] = useState(false);
  const [selectedDocForAnnotation, setSelectedDocForAnnotation] = useState<{ doc: any; index: number } | null>(null);

  // Dış Faaliyet Kanıtları State
  const [disFaaliyetler, setDisFaaliyetler] = useState<any[]>([]);
  const [isFaaliyetModalOpen, setIsFaaliyetModalOpen] = useState(false);
  const [processingFaaliyetId, setProcessingFaaliyetId] = useState<string | null>(null);
  const [faaliyetCitationModal, setFaaliyetCitationModal] = useState<{
    isOpen: boolean;
    citationText: string;
    kanitNo: number;
    docName: string;
  } | null>(null);

  // Stres Testi Bilgilendirici Uyarı State'i
  const [stressWarningMessage, setStressWarningMessage] = useState<string | null>(null);

  const normalizeEvidenceDoc = (d: any) => ({
    ...d,
    ...(d?.url ? { url: toProxyStorageUrl(d.url, '') } : {}),
    ...(d?.annotated_url ? { annotated_url: toProxyStorageUrl(d.annotated_url, '') } : {}),
  });

  // Server-enforced 3-way merge persistence via /api/puko/kaydet
  const persistData = async (updatedDocs: any[], updatedAciklama: string) => {
    if (!selectedPeriod) return;

    const cleanAciklama = sanitizeReportHtmlLinks(updatedAciklama || '', '');
    const normalizedDocs = (updatedDocs || []).map(normalizeEvidenceDoc);

    const saveRes = await fetch('/api/puko/kaydet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        alt_olcut_id: resolvedParams.id,
        donem_id: selectedPeriod.id,
        puko_asamasi: phaseId,
        aciklama: cleanAciklama,
        kanit_dosyalari: normalizedDocs,
        base_evidence_identities: baseEvidenceIdentities,
      }),
    });

    const saveJson = await saveRes.json().catch(() => ({}));
    if (!saveRes.ok || !saveJson?.success) {
      throw new Error(saveJson?.error || 'PUKÖ aşaması kaydedilemedi.');
    }

    const savedRow = saveJson.data || {};
    if (savedRow.id && !pukoId) {
      setPukoId(savedRow.id);
    }
    const mergedDocs = Array.isArray(savedRow.kanit_dosyalari) ? savedRow.kanit_dosyalari : normalizedDocs;
    setDokumanlar(mergedDocs);
    setBaseEvidenceIdentities(
      Array.isArray(saveJson.base_evidence_identities)
        ? saveJson.base_evidence_identities
        : extractEvidenceIdentities(mergedDocs)
    );
  };

  // DOMParser helper to cleanly update inline evidence links and data-evidence-id attributes
  const updateHtmlEvidenceLinks = (html: string, docs: any[]) => {
    if (!html || typeof window === 'undefined' || !window.DOMParser) return html;
    try {
      const parser = new DOMParser();
      const docParsed = parser.parseFromString(html, 'text/html');

      docs.forEach((d: any) => {
        if (!d.evidence_id && !d.url) return;

        const evNo = d.evidence_no;
        const targetText = `[Kanıt ${evNo}]`;

        let anchor: HTMLAnchorElement | null = null;

        // 1. Primary: Find anchor by data-evidence-id
        if (d.evidence_id) {
          anchor = docParsed.querySelector(`a[data-evidence-id="${d.evidence_id}"]`);
        }

        // 2. Secondary: Match by normalized href (stripping query & #page hash)
        if (!anchor && d.url) {
          const normalizeUrl = (u: string) => toProxyStorageUrl(u.split('#')[0].split('?')[0], '');
          const targetBaseUrl = normalizeUrl(d.url);
          const targetAnnoBaseUrl = d.annotated_url ? normalizeUrl(d.annotated_url) : null;

          const allAnchors = Array.from(docParsed.querySelectorAll('a'));
          anchor = allAnchors.find(a => {
            const href = a.getAttribute('href');
            if (!href) return false;
            const normHref = normalizeUrl(href);
            return normHref === targetBaseUrl || (targetAnnoBaseUrl && normHref === targetAnnoBaseUrl);
          }) || null;
        }

        // 3. Update textContent & attach data-evidence-id attribute if missing
        if (anchor) {
          if (d.evidence_id && !anchor.getAttribute('data-evidence-id')) {
            anchor.setAttribute('data-evidence-id', d.evidence_id);
          }
          const curHref = anchor.getAttribute('href') || d.url;
          if (curHref) {
            anchor.setAttribute('href', toProxyStorageUrl(curHref, ''));
          }
          anchor.textContent = targetText;
        }
      });

      return docParsed.body.innerHTML;
    } catch (err) {
      console.error('DOMParser HTML update error:', err);
      return html;
    }
  };

  // Re-index all PUKO stage evidences sequentially 1..N across all stages
  const reindexProjectEvidences = async () => {
    try {
      if (!selectedPeriod) return [];
      const orderMap: Record<string, number> = { planlama: 1, uygulama: 2, kontrol: 3, onlem: 4, olgunluk: 5 };

      const { data: allRows, error: fetchError } = await supabase
        .from('puko_degerlendirmeleri')
        .select('*')
        .eq('alt_olcut_id', resolvedParams.id)
        .eq('donem_id', selectedPeriod.id);

      if (fetchError) throw fetchError;
      if (!allRows || allRows.length === 0) return [];

      const sortedRows = [...allRows].sort((a, b) => (orderMap[a.puko_asamasi] || 99) - (orderMap[b.puko_asamasi] || 99));

      let globalCounter = 1;
      let currentStagePrevCount = 0;
      const currentOrder = orderMap[phaseId] || 1;

      const rowsToUpdate: any[] = [];

      for (const row of sortedRows) {
        const rowOrder = orderMap[row.puko_asamasi] || 99;
        if (rowOrder < currentOrder && Array.isArray(row.kanit_dosyalari)) {
          currentStagePrevCount += row.kanit_dosyalari.length;
        }

        if (Array.isArray(row.kanit_dosyalari) && row.kanit_dosyalari.length > 0) {
          const updatedRowDocs = row.kanit_dosyalari.map((doc: any) => {
            const evId = doc.evidence_id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `ev_${Math.random().toString(36).substring(2, 9)}`);
            const assignedNo = globalCounter++;
            return normalizeEvidenceDoc({ ...doc, evidence_id: evId, evidence_no: assignedNo });
          });

          // Use DOMParser to update HTML link texts cleanly
          const updatedHtml = sanitizeReportHtmlLinks(updateHtmlEvidenceLinks(row.aciklama || '', updatedRowDocs), '');

          rowsToUpdate.push({
            id: row.id,
            alt_olcut_id: row.alt_olcut_id,
            puko_asamasi: row.puko_asamasi,
            donem_id: row.donem_id,
            kanit_dosyalari: updatedRowDocs,
            originalDocs: row.kanit_dosyalari,
            aciklama: updatedHtml,
          });
        }
      }

      // Persist updated rows through safe /api/puko/kaydet 3-way merge endpoint
      let updatedActiveRow: any = null;
      let updatedActiveIdentities: string[] | null = null;
      for (const row of rowsToUpdate) {
        const res = await fetch('/api/puko/kaydet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            alt_olcut_id: row.alt_olcut_id,
            puko_asamasi: row.puko_asamasi,
            donem_id: row.donem_id,
            kanit_dosyalari: row.kanit_dosyalari,
            aciklama: row.aciklama,
            base_evidence_identities: extractEvidenceIdentities(row.originalDocs || []),
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json?.success) {
          throw new Error(json?.error || 'Kanıtlar yeniden numaralandırılırken hata oluştu.');
        }
        if (row.puko_asamasi === phaseId && json.data) {
          updatedActiveRow = json.data;
          updatedActiveIdentities = Array.isArray(json.base_evidence_identities)
            ? json.base_evidence_identities
            : extractEvidenceIdentities(json.data.kanit_dosyalari || []);
        }
      }

      setPreviousDocsCount(currentStagePrevCount);

      // Force update live React state and TipTap editor instance for active stage
      const currentActiveRow = updatedActiveRow || rowsToUpdate.find(r => r.puko_asamasi === phaseId);
      if (currentActiveRow) {
        const nextDocs = currentActiveRow.kanit_dosyalari || [];
        setDokumanlar(nextDocs);
        setAciklama(currentActiveRow.aciklama || '');
        editorRef.current?.setHTML(currentActiveRow.aciklama || '');
        setBaseEvidenceIdentities(
          updatedActiveIdentities || extractEvidenceIdentities(nextDocs)
        );
      }

      return rowsToUpdate;
    } catch (err) {
      console.error('Reindexing error:', err);
      throw err;
    }
  };

  const handleOpenAnnotator = (index: number, readOnly: boolean = false) => {
    setSelectedDocForAnnotation({ doc: dokumanlar[index], index });
    setAnnotatorReadOnly(readOnly);
    setAnnotatorModalOpen(true);
  };

  const handleSaveAnnotatedDoc = async (updatedDoc: any, oldUrlToDelete?: string) => {
    if (selectedDocForAnnotation !== null) {
      const normalizedDoc = normalizeEvidenceDoc(updatedDoc);
      const oldDoc = dokumanlar[selectedDocForAnnotation.index];
      const newDocs = [...dokumanlar];
      newDocs[selectedDocForAnnotation.index] = normalizedDoc;

      let freshAciklama = aciklama;
      if (oldDoc?.url && normalizedDoc?.url && typeof window !== 'undefined' && window.DOMParser) {
        try {
          const parser = new DOMParser();
          const docParsed = parser.parseFromString(freshAciklama, 'text/html');

          let anchor: HTMLAnchorElement | null = null;
          if (normalizedDoc.evidence_id) {
            anchor = docParsed.querySelector(`a[data-evidence-id="${normalizedDoc.evidence_id}"]`);
          }
          if (!anchor && oldDoc.url) {
            const normalizeUrl = (u: string) => toProxyStorageUrl(u.split('#')[0].split('?')[0], '');
            const targetBaseUrl = normalizeUrl(oldDoc.url);
            const allAnchors = Array.from(docParsed.querySelectorAll('a'));
            anchor = allAnchors.find(a => {
              const href = a.getAttribute('href');
              return href ? normalizeUrl(href) === targetBaseUrl : false;
            }) || null;
          }

          if (anchor) {
            anchor.setAttribute('href', normalizedDoc.url);
            freshAciklama = docParsed.body.innerHTML;
          }
        } catch (e) {
          console.error('DOMParser annotation URL update error:', e);
        }
      }

      freshAciklama = sanitizeReportHtmlLinks(freshAciklama, '');

      setDokumanlar(newDocs);
      setAciklama(freshAciklama);
      if (editorRef.current) {
        editorRef.current.setHTML(freshAciklama);
      }

      // 1. Save database FIRST
      try {
        await persistData(newDocs, freshAciklama);
        await reindexProjectEvidences();
      } catch (err: any) {
        console.error('DB Update Error:', err);
        alert(`Veritabanı güncellenirken hata oluştu: ${err?.message || err}. Eski dosya silinmedi.`);
        return;
      }

      // 2. Delete old storage file ONLY AFTER successful DB persist
      if (oldUrlToDelete) {
        try {
          let bucketPath = '';
          if (oldUrlToDelete.includes('/dokumanlar/')) {
            bucketPath = oldUrlToDelete.split('/dokumanlar/')[1]?.split('?')[0]?.split('#')[0];
          } else {
            const urlParts = oldUrlToDelete.split('/');
            bucketPath = urlParts[urlParts.length - 1]?.split('?')[0]?.split('#')[0];
          }
          if (bucketPath) {
            const decodedPath = decodeURIComponent(bucketPath);
            const { error: remErr } = await supabase.storage.from('dokumanlar').remove([decodedPath]);
            if (remErr) {
              alert(`Uyarı: Dosya veritabanından güncellendi ancak eski depolama dosyası silinirken uyarı alındı: ${remErr.message}`);
            }
          }
        } catch (err: any) {
          console.error('Old file deletion error:', err);
          alert(`Eski depolama dosyası silinirken hata oluştu: ${err?.message || err}`);
        }
      }
    }
  };

  const fetchData = async () => {
    if (!selectedPeriod) return;
    try {
      setIsLoading(true);
      
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data: profile } = await supabase.from('profiller').select('rol').eq('id', user.id).maybeSingle();
        const role = profile?.rol?.toLowerCase() || '';
        const localIsAdmin = role.includes('yonetici') || role.includes('yönetici') || role.includes('admin');
        const localIsObserver = role.includes('gözlemci') || role.includes('gozlemci');
        const isAdminOrObserver = localIsAdmin || localIsObserver;
        setIsAdmin(localIsAdmin);
        setIsObserver(localIsObserver);

        if (isAdminOrObserver || selectedPeriod?.is_active === false || selectedPeriod?.is_sealed === true) {
          setIsReadOnly(true);
        }

        if (!isAdminOrObserver) {
          const { count: assignmentCount } = await supabase
            .from('kullanici_olcut_atamalari')
            .select('*', { count: 'exact', head: true })
            .eq('user_id', user.id)
            .eq('alt_olcut_id', resolvedParams.id);

          let isAuthorized = (assignmentCount || 0) > 0;

          if (!isAuthorized) {
            const { data: currentOlcut } = await supabase.from('alt_olcutler').select('kod').eq('id', resolvedParams.id).maybeSingle();
            if (currentOlcut?.kod) {
              const { data: coordData } = await supabase.from('baslik_koordinatorleri').select('baslik').eq('kullanici_id', user.id);
              const assignedLetter = getAssignedLetter(coordData?.[0]?.baslik);
              if (assignedLetter && currentOlcut.kod.startsWith(assignedLetter)) {
                isAuthorized = true;
              }
            }
          }

          if (!isAuthorized) {
            router.replace('/olcutler');
            return;
          }
        }
      }
      
      const { data: olcut } = await supabase.from('alt_olcutler').select('*').eq('id', resolvedParams.id).maybeSingle();
      if (olcut) setOlcutDetay(olcut);

      const { data: pukoData } = await supabase
        .from('puko_degerlendirmeleri')
        .select('*')
        .eq('alt_olcut_id', resolvedParams.id)
        .eq('puko_asamasi', phaseId)
        .eq('donem_id', selectedPeriod?.id)
        .order('id', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (pukoData) {
        setPukoId(pukoData.id);
        setOnayDurumu(pukoData.durum || 'Taslak');
        setAciklama(sanitizeReportHtmlLinks(pukoData.aciklama || '', ''));
        setRiskAnalizi(pukoData.risk_analizi || '');
        const loadedDocs = Array.isArray(pukoData.kanit_dosyalari) ? pukoData.kanit_dosyalari : [];
        setDokumanlar(loadedDocs);
        setBaseEvidenceIdentities(extractEvidenceIdentities(loadedDocs));
        // handle string array backward compatibility
        const oneriler = Array.isArray(pukoData.ust_birim_onerileri) ? pukoData.ust_birim_onerileri : [];
        setUstBirimOnerileri(oneriler.map((o: any) => typeof o === 'string' ? { birim: '', oneri: o } : o));
      } else {
        setPukoId(null);
        setOnayDurumu('');
        setDokumanlar([]);
        setBaseEvidenceIdentities([]);
        setUstBirimOnerileri([]);
      }

      // Calculate previous documents count from preceding PUKO stages for global continuous evidence numbering
      const orderMap: Record<string, number> = { planlama: 1, uygulama: 2, kontrol: 3, onlem: 4, olgunluk: 5 };
      const currentOrder = orderMap[phaseId] || 1;

      const { data: allPukoRows } = await supabase
        .from('puko_degerlendirmeleri')
        .select('puko_asamasi, kanit_dosyalari')
        .eq('alt_olcut_id', resolvedParams.id)
        .eq('donem_id', selectedPeriod?.id);

      let prevCount = 0;
      if (allPukoRows) {
        allPukoRows.forEach((row: any) => {
          const rowOrder = orderMap[row.puko_asamasi] || 99;
          if (rowOrder < currentOrder && Array.isArray(row.kanit_dosyalari)) {
            prevCount += row.kanit_dosyalari.length;
          }
        });
      }
      setPreviousDocsCount(prevCount);

      if (showEylemPlanTablosu) {
        const { data: eylemlerData } = await supabase
          .from('eylem_planlari')
          .select('*')
          .eq('alt_olcut_id', resolvedParams.id)
          .eq('donem_id', selectedPeriod?.id)
          .order('id', { ascending: true });

        if (eylemlerData && eylemlerData.length > 0) {
          setEylemler(eylemlerData);
        } else {
          setEylemler([{ iyilestirme_alani: '', bulgular: '', eylem_faaliyet: '', sorumlu: '', takvim: '', basari_gostergesi: '', izleme_durumu: '', riskler: '' }]);
        }
      }

      // Uygulama aşamasında gelen dış faaliyet bildirimlerini çek
      if (phaseId === 'uygulama' && selectedPeriod?.id) {
        const { data: dfData } = await supabase
          .from('dis_faaliyet_kanitlari')
          .select('*')
          .eq('alt_olcut_id', resolvedParams.id)
          .eq('donem_id', selectedPeriod.id)
          .order('olusturulma_tarihi', { ascending: false });

        setDisFaaliyetler(dfData || []);
      }
      
    } catch (error) {
      console.error("Fetch Data Error:", error);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [resolvedParams.id, phaseId, selectedPeriod]);

  const handleAddEylem = () => {
    setEylemler([...eylemler, { iyilestirme_alani: '', bulgular: '', eylem_faaliyet: '', sorumlu: '', takvim: '', basari_gostergesi: '', izleme_durumu: '', riskler: '' }]);
  };

  const handleEylemChange = (index: number, field: keyof Eylem, value: string) => {
    const newEylemler = [...eylemler];
    newEylemler[index] = { ...newEylemler[index], [field]: value };
    setEylemler(newEylemler);
  };

  const handleRemoveEylem = async (index: number) => {
    if (confirm('Bu eylem planını silmek istediğinize emin misiniz?')) {
      const eylemToRemove = eylemler[index];
      
      if (eylemToRemove.id) {
        try {
          const { error } = await supabase.from('eylem_planlari').delete().eq('id', eylemToRemove.id);
          if (error) throw error;
        } catch (error: any) {
          console.error('Eylem silme hatası:', error);
          alert('Eylem silinirken hata oluştu.');
          return;
        }
      }
      
      const newEylemler = eylemler.filter((_, i) => i !== index);
      setEylemler(newEylemler.length > 0 ? newEylemler : [{ iyilestirme_alani: '', bulgular: '', eylem_faaliyet: '', sorumlu: '', takvim: '', basari_gostergesi: '', izleme_durumu: '', riskler: '' }]);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      if (!selectedPeriod) throw new Error("Aktif dönem seçili değil.");

      const normalizedDocs = (dokumanlar || []).map(normalizeEvidenceDoc);
      const requestBody: Record<string, any> = {
        alt_olcut_id: resolvedParams.id,
        donem_id: selectedPeriod.id,
        puko_asamasi: phaseId,
        aciklama: sanitizeReportHtmlLinks(aciklama || '', ''),
        risk_analizi: riskAnalizi,
        kanit_dosyalari: normalizedDocs,
        base_evidence_identities: baseEvidenceIdentities,
      };

      if (phaseId === 'onlem') {
        requestBody.ust_birim_onerileri = ustBirimOnerileri;
      }

      const saveRes = await fetch('/api/puko/kaydet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      const saveJson = await saveRes.json().catch(() => ({}));
      if (!saveRes.ok || !saveJson?.success) {
        throw new Error(saveJson?.error || 'PUKÖ aşaması kaydedilemedi.');
      }

      const savedRow = saveJson.data || {};
      const savedRecordId = savedRow.id ? String(savedRow.id) : pukoId;
      if (savedRow.id) {
        setPukoId(savedRow.id);
      }
      if (savedRow.durum !== undefined) {
        setOnayDurumu(savedRow.durum || 'Taslak');
      }
      const mergedDocs = Array.isArray(savedRow.kanit_dosyalari) ? savedRow.kanit_dosyalari : normalizedDocs;
      setDokumanlar(mergedDocs);
      setBaseEvidenceIdentities(
        Array.isArray(saveJson.base_evidence_identities)
          ? saveJson.base_evidence_identities
          : extractEvidenceIdentities(mergedDocs)
      );

      if (showEylemPlanTablosu) {
        const toInsert = eylemler
          .filter(e => !e.id)
          .map(e => {
            const { id, ...rest } = e;
            return { ...rest, alt_olcut_id: resolvedParams.id, donem_id: selectedPeriod?.id };
          });
          
        const toUpdate = eylemler.filter(e => e.id);

        if (toInsert.length > 0) {
          const { error: eInsertErr } = await supabase.from('eylem_planlari').insert(toInsert);
          if (eInsertErr) throw eInsertErr;
        }
        for (const e of toUpdate) {
          const { id, ...updatePayload } = e;
          const { error: eUpdErr } = await supabase.from('eylem_planlari').update(updatePayload).eq('id', id);
          if (eUpdErr) throw eUpdErr;
        }
      }

      // Handle physical deletion of removed docs
      if (deletedDocs.length > 0) {
        for (const doc of deletedDocs) {
          if (doc.url) {
            let bucketPath = '';
            if (doc.url.includes('/dokumanlar/')) {
              bucketPath = doc.url.split('/dokumanlar/')[1]?.split('?')[0]?.split('#')[0];
            } else {
              const urlParts = doc.url.split('/');
              bucketPath = urlParts[urlParts.length - 1]?.split('?')[0]?.split('#')[0];
            }
            if (bucketPath) {
              const decodedPath = decodeURIComponent(bucketPath);
              const { error: storageError } = await supabase.storage.from('dokumanlar').remove([decodedPath]);
              if (storageError) {
                console.error('Dosya silinirken hata oluştu:', storageError);
              }
            }
            
            await logAction({
              supabase,
              islemTipi: 'DELETE',
              tabloAdi: 'dokumanlar (puko_kanit)',
              kayitId: savedRecordId || pukoId || undefined,
              eskiVeri: doc
            });
          }
        }
        setDeletedDocs([]);
      }

      alert(t('save_success'));
      fetchData();

      // Akreditasyon Stres Testi Değerlendirmesi (Kayıt başarılı olduktan sonra bilgilendirici uyarı)
      try {
        const stressCheck = degerlendirTekAsama({
          altOlcutId: resolvedParams.id,
          kod: olcutDetay?.kod || '',
          olcutAdi: olcutDetay?.olcut_adi || '',
          pukoAsamasi: phaseId,
          aciklama: aciklama,
          kanitDosyalari: dokumanlar
        });

        if (stressCheck.uncitedEvidences.length > 0) {
          const uncitedList = stressCheck.uncitedEvidences.map(e => `[Kanıt ${e.kanit_no}]`).join(', ');
          setStressWarningMessage(`Stres Testi Uyarısı: Eklenen kanıtlardan (${uncitedList}) metin içerisinde henüz atıf almamıştır.`);
        } else {
          setStressWarningMessage(null);
        }
      } catch (stErr) {
        console.warn('Stres testi değerlendirme uyarısı üretilirken hata:', stErr);
      } 

    } catch (error: any) {
      let errMsg = 'Bilinmeyen Hata Oluştu.';
      if (error) {
        if (typeof error === 'string') errMsg = error;
        else if (error.message) errMsg = error.message;
        else if (error.details) errMsg = error.details;
        else if (error.hint) errMsg = error.hint;
        else errMsg = JSON.stringify(error, Object.getOwnPropertyNames(error));
      }
      console.error('Save Error:', error);
      alert(`${t('save_error')}: ${errMsg}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (!event.target.files || event.target.files.length === 0) return;
    const file = event.target.files[0];
    
    // Güvenlik: Magic Byte, MIME, Uzantı, Çift Uzantı ve Boyut Denetimi
    const validation = await validateUploadedFile(file);
    if (!validation.valid) {
      alert(validation.error);
      event.target.value = '';
      return;
    }

    setUploadingDoc(true);
    try {
      // Sunucu taraflı güvenli yükleme (/api/storage/upload)
      const uploadFormData = new FormData();
      uploadFormData.append('file', file);
      uploadFormData.append('bucket', 'dokumanlar');
      uploadFormData.append('resource_type', 'puko');
      uploadFormData.append('alt_olcut_id', String(resolvedParams.id));
      if (selectedPeriod?.id) {
        uploadFormData.append('donem_id', String(selectedPeriod.id));
      }

      const uploadRes = await fetch('/api/storage/upload', {
        method: 'POST',
        body: uploadFormData
      });

      const uploadData = await uploadRes.json();
      if (!uploadRes.ok || !uploadData.success) {
        throw new Error(uploadData.error || t('upload_error'));
      }

      const fileUrl = uploadData.url;

      const evId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `ev_${Math.random().toString(36).substring(2, 9)}`;
      const newDocNo = previousDocsCount + dokumanlar.length + 1;

      const newDoc = {
        evidence_id: evId,
        evidence_no: newDocNo,
        name: file.name,
        url: fileUrl,
        size: Math.round(file.size / 1024)
      };

      const updatedDocs = [...dokumanlar, newDoc];
      setDokumanlar(updatedDocs);
      
      const safeUrl = toProxyStorageUrl(newDoc.url, '');
      const tagHtml = `<a data-evidence-id="${evId}" href="${safeUrl}" rel="noopener noreferrer" style="color: #ea580c; font-weight: bold; text-decoration: underline; margin: 0 4px;">[Kanıt ${newDocNo}]</a>&nbsp;`;
      
      let freshAciklama = aciklama;
      if (editorRef.current) {
        freshAciklama = editorRef.current.insertContentAndGetHTML(tagHtml) || editorRef.current.getHTML() || (aciklama + tagHtml);
      } else {
        freshAciklama += tagHtml;
      }

      setAciklama(freshAciklama);

      // Save fresh data to DB FIRST
      await persistData(updatedDocs, freshAciklama);
      await reindexProjectEvidences();

    } catch (error: any) {
      console.error('File upload error:', error);
      alert(`${t('upload_error')}: ${error.message}`);
    } finally {
      setUploadingDoc(false);
      // Reset input
      event.target.value = '';
    }
  };

  const handleRemoveDoc = async (index: number) => {
    if (confirm(t('delete_confirm'))) {
      const docToRemove = dokumanlar[index];
      
      // 1. Remove ONLY the specific evidence link matching evidence_id or URL from aciklama
      let newAciklama = aciklama;
      if (docToRemove) {
        const escapeRegExp = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (docToRemove.evidence_id) {
          const escapedEvId = escapeRegExp(docToRemove.evidence_id);
          const idTagRegex = new RegExp(`<a\\s+[^>]*data-evidence-id=["']${escapedEvId}["'][^>]*>.*?<\\/a>`, 'gi');
          newAciklama = newAciklama.replace(idTagRegex, '');
        }
        if (docToRemove.url) {
          const urlsToStrip = Array.from(new Set([docToRemove.url, toProxyStorageUrl(docToRemove.url, '')].filter(Boolean)));
          for (const candidateUrl of urlsToStrip) {
            const escapedUrl = escapeRegExp(candidateUrl);
            const urlTagRegex = new RegExp(`<a\\s+[^>]*href=["']${escapedUrl}["'][^>]*>.*?<\\/a>`, 'gi');
            newAciklama = newAciklama.replace(urlTagRegex, '');
          }
        }
      }

      setAciklama(newAciklama);

      const newDocs = dokumanlar.filter((_, i) => i !== index);
      setDokumanlar(newDocs);

      // 2. Persist fresh DB state FIRST and trigger gapless reindexing across all stages
      try {
        await persistData(newDocs, newAciklama);
        await reindexProjectEvidences();
      } catch (err: any) {
        console.error('DB Update Error:', err);
        alert(`Veritabanı güncellenirken hata oluştu: ${err?.message || err}. Dosya silinmedi.`);
        return;
      }

      // 3. Delete physical files from Storage ONLY AFTER DB persistence and reindexing succeeds
      if (docToRemove?.url) {
        try {
          let bucketPath = '';
          if (docToRemove.url.includes('/dokumanlar/')) {
            bucketPath = docToRemove.url.split('/dokumanlar/')[1]?.split('?')[0]?.split('#')[0];
          } else {
            const urlParts = docToRemove.url.split('/');
            bucketPath = urlParts[urlParts.length - 1]?.split('?')[0]?.split('#')[0];
          }
          if (bucketPath) {
            const decodedPath = decodeURIComponent(bucketPath);
            const { error: remErr } = await supabase.storage.from('dokumanlar').remove([decodedPath]);
            if (remErr) alert(`Uyarı: Depolama dosyası silinirken uyarı alındı: ${remErr.message}`);
          }

          if (docToRemove.annotated_url && docToRemove.annotated_url !== docToRemove.url) {
            let annoPath = '';
            if (docToRemove.annotated_url.includes('/dokumanlar/')) {
              annoPath = docToRemove.annotated_url.split('/dokumanlar/')[1]?.split('?')[0]?.split('#')[0];
            } else {
              const urlParts = docToRemove.annotated_url.split('/');
              annoPath = urlParts[urlParts.length - 1]?.split('?')[0]?.split('#')[0];
            }
            if (annoPath) {
              const decodedAnnoPath = decodeURIComponent(annoPath);
              const { error: annoRemErr } = await supabase.storage.from('dokumanlar').remove([decodedAnnoPath]);
              if (annoRemErr) alert(`Uyarı: İşaretli depolama dosyası silinirken uyarı alındı: ${annoRemErr.message}`);
            }
          }
        } catch (err: any) {
          console.error('Storage deletion error:', err);
          alert(`Depolama temizleme hatası: ${err?.message || err}`);
        }
      }
    }
  };

  // Dış Faaliyet Kanıtı Aktarma İşlemi
  const handleAktarFaaliyet = async (faaliyet: any) => {
    if (!confirm(`"${faaliyet.faaliyet_adi}" başlıklı faaliyeti bu ölçütün Uygulama aşamasına kanıt olarak aktarmak istiyor musunuz?`)) {
      return;
    }

    setProcessingFaaliyetId(faaliyet.id);
    try {
      const res = await fetch('/api/faaliyet-bildirimi/aktar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ faaliyetId: faaliyet.id }),
      });

      const result = await res.json();
      if (!res.ok || !result.success) {
        throw new Error(result.error || 'Aktarma işlemi gerçekleştirilemedi.');
      }

      // 1. Yeni eklenen kanıt tag'ini editöre ekle
      const safeUrl = toProxyStorageUrl(result.dosya.url, '');
      const tagHtml = `<a data-evidence-id="${result.evidence_id}" href="${safeUrl}" rel="noopener noreferrer" style="color: #ea580c; font-weight: bold; text-decoration: underline; margin: 0 4px;">[Kanıt ${result.evidence_no}]</a>&nbsp;`;

      let freshAciklama = aciklama;
      if (editorRef.current) {
        freshAciklama = editorRef.current.insertContentAndGetHTML(tagHtml) || editorRef.current.getHTML() || (aciklama + tagHtml);
      } else {
        freshAciklama += tagHtml;
      }
      setAciklama(freshAciklama);

      // 2. Güncel verileri yeniden çek ve yeniden indeksle
      await fetchData();
      await reindexProjectEvidences();

      // 3. Atıf metni modalını aç
      if (result.atif_metni) {
        setFaaliyetCitationModal({
          isOpen: true,
          citationText: result.atif_metni,
          kanitNo: result.evidence_no,
          docName: faaliyet.faaliyet_adi,
        });
      } else {
        alert(`Faaliyet başarıyla [Kanıt ${result.evidence_no}] olarak eklendi.`);
      }
    } catch (err: any) {
      console.error('Faaliyet aktarma hatası:', err);
      alert(err.message || 'Aktarma işlemi sırasında hata oluştu.');
    } finally {
      setProcessingFaaliyetId(null);
    }
  };

  // Dış Faaliyet Bildirimi Reddetme İşlemi
  const handleReddetFaaliyet = async (faaliyet: any) => {
    if (!confirm(`"${faaliyet.faaliyet_adi}" başlıklı faaliyeti reddetmek istediğinize emin misiniz?`)) {
      return;
    }

    setProcessingFaaliyetId(faaliyet.id);
    try {
      const res = await fetch('/api/faaliyet-bildirimi/reddet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ faaliyetId: faaliyet.id }),
      });

      const result = await res.json();
      if (!res.ok || !result.success) {
        throw new Error(result.error || 'Reddetme işlemi gerçekleştirilemedi.');
      }

      await fetchData();
      alert('Faaliyet bildirimi reddedildi.');
    } catch (err: any) {
      console.error('Faaliyet reddetme hatası:', err);
      alert(err.message || 'Reddetme işlemi sırasında hata oluştu.');
    } finally {
      setProcessingFaaliyetId(null);
    }
  };

  // Onay ve Ret işlemleri Stage 7'ye (OzdegerlendirmeRaporuClient) taşındı.

  if (isLoading) {
    return <div className="h-full flex items-center justify-center p-20"><Loader2 className="w-10 h-10 animate-spin text-blue-600" /></div>;
  }

  return (
    <>
      <div className="p-8 max-w-7xl mx-auto space-y-6">
      
      {/* Dynamic Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-100">
              {olcutDetay?.kod}
            </span>
            <h1 className="text-xl font-bold text-slate-800">{getLocalizedField(olcutDetay, 'olcut_adi', locale)}</h1>
          </div>
          <p className="text-sm text-slate-500">{t('process_management_desc', { phaseTitle: tStepPanel(`${phaseId}_title`) })}</p>
        </div>

        <div className="flex items-center gap-3">
          {!isReadOnly && (
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl transition-all shadow-sm shadow-blue-200 disabled:opacity-50"
          >
            {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {isSaving ? t('saving') : t('save')}
          </button>
          )}
        </div>
      </div>

      <StepPanel activeStepId={phaseId} altOlcutId={resolvedParams.id} />

      {/* Akreditasyon Stres Testi Bütünlük Uyarısı */}
      {stressWarningMessage && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl flex items-center justify-between text-amber-900 text-xs font-bold animate-in fade-in slide-in-from-top-2 shadow-sm">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{stressWarningMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setStressWarningMessage(null)}
            className="text-amber-600 hover:text-amber-800 p-1 rounded-lg hover:bg-amber-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden mb-6">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-0 border-b border-slate-200">
          
          <div className="col-span-2 p-6 lg:border-r border-slate-200">
            <h3 className="flex items-center gap-2 font-semibold text-slate-700 mb-4 text-sm">
              <Settings className="w-4 h-4 text-blue-600" />
              {tStepPanel(`${phaseId}_title`)} {t('process_description')}
              {isReadOnly && <span className="ml-2 px-2 py-0.5 bg-amber-100 text-amber-700 text-[10px] rounded border border-amber-200">{t('readOnly')}</span>}
            </h3>
            <div className="w-full">
              <RichTextEditor ref={editorRef} content={aciklama} onChange={setAciklama} readOnly={isReadOnly} />
            </div>
            <div className="flex justify-end mt-2 text-xs text-slate-400">
              {t('word_count')} {aciklama.replace(/<[^>]*>?/gm, '').split(/\s+/).filter(w => w.length > 0).length}
            </div>

            {phaseId === 'planlama' && (
              <div className="mt-8 border-t border-slate-200 pt-6">
                <h3 className="flex items-center gap-2 font-semibold text-slate-700 mb-4 text-sm">
                  <Info className="w-4 h-4 text-amber-500" />
                  {t('headers.risk_analysis') || 'Risk Analizi'}
                </h3>
                <textarea 
                  value={riskAnalizi} 
                  onChange={(e) => setRiskAnalizi(e.target.value)} 
                  disabled={isReadOnly}
                  placeholder={t('risk_analysis_placeholder') || 'Bu planlama aşamasında öngörülen riskleri ve alınacak tedbirleri belirtiniz...'}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg p-4 text-sm text-slate-700 min-h-[120px] resize-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 outline-none disabled:opacity-80"
                />
              </div>
            )}
          </div>

          <div className="col-span-1 p-6 bg-[#F8FAFC]">
            {phaseId === 'uygulama' && (
              <div className="mb-5 p-3.5 bg-gradient-to-r from-indigo-50/90 to-blue-50/90 rounded-xl border border-indigo-200/80 shadow-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-bold shadow-xs flex-shrink-0">
                      <Inbox className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-slate-800">Dış Faaliyet Kanıtları</h4>
                      <p className="text-[11px] text-slate-500">
                        {disFaaliyetler.filter((f) => f.durum === 'beklemede').length > 0 ? (
                          <span className="text-amber-700 font-semibold">
                            {disFaaliyetler.filter((f) => f.durum === 'beklemede').length} bekleyen bildirim var
                          </span>
                        ) : (
                          'Bekleyen bildirim yok'
                        )}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsFaaliyetModalOpen(true)}
                    className="px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg transition-colors shadow-xs flex items-center gap-1.5"
                  >
                    <span>İncele</span>
                    <span className="px-1.5 py-0.2 bg-indigo-700/80 rounded-full text-[10px]">
                      {disFaaliyetler.length}
                    </span>
                  </button>
                </div>
              </div>
            )}

            <h3 className="flex items-center justify-between font-semibold text-slate-700 mb-4 text-sm">
              <span className="flex items-center gap-2">
                <LinkIcon className="w-4 h-4 text-slate-500" />
                {t('related_documents')}
              </span>
            </h3>
            
            <div className="space-y-3 mb-4">
              {dokumanlar.length === 0 ? (
                <div className="text-sm text-slate-400 italic text-center py-4 bg-white border border-slate-200 border-dashed rounded-lg">
                  {t('no_document_yet')}
                </div>
              ) : (
                dokumanlar.map((doc, idx) => (
                  <div key={idx} className="flex flex-col gap-2 p-3 bg-white border border-slate-200 rounded-lg shadow-sm group relative">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 overflow-hidden">
                        <div className="flex items-center gap-1.5 mb-1">
                          <span className="px-2 py-0.5 bg-orange-100 text-orange-700 text-xs font-bold rounded border border-orange-200">
                            {doc.evidence_no ? `[Kanıt ${doc.evidence_no}]` : 'Numaralandırılıyor...'}
                          </span>
                          {doc.is_annotated && (
                            <span className="px-1.5 py-0.5 bg-emerald-100 text-emerald-800 text-[10px] font-bold rounded">
                              ✓ İşaretli
                            </span>
                          )}
                        </div>
                        <p className="text-sm font-medium text-slate-700 truncate" title={doc.name}>{doc.name}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5">{doc.size ? `${doc.size} KB` : t('unknown_size')}</p>
                        {doc.highlight_note && (
                          <p className="text-[11px] text-amber-700 font-medium italic truncate mt-1" title={doc.highlight_note}>
                            📌 {doc.highlight_note}
                          </p>
                        )}
                      </div>
                      
                      <div className="flex items-center gap-1">
                        {((isAdmin || !isReadOnly) &&
                          !isObserver &&
                          selectedPeriod?.is_active !== false &&
                          selectedPeriod?.is_sealed !== true &&
                          Boolean(resolveItemStorageTarget(doc))) && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              setRenameTargetDoc(doc);
                            }}
                            className="p-1.5 bg-indigo-50 text-indigo-600 rounded flex-shrink-0 hover:bg-indigo-100 transition-colors"
                            title={tRename('button_label')}
                          >
                            <FilePenLine className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button 
                          onClick={(e) => { e.preventDefault(); handleOpenAnnotator(idx, false); }} 
                          className="p-1.5 bg-amber-50 text-amber-600 rounded flex-shrink-0 hover:bg-amber-100 transition-colors" 
                          title="İşaretle / Düzelt"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button 
                          onClick={(e) => { e.preventDefault(); handleOpenAnnotator(idx, true); }} 
                          className="p-1.5 bg-blue-50 text-blue-600 rounded flex-shrink-0 hover:bg-blue-100 transition-colors" 
                          title="Site İçi Görüntüle"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        {!isReadOnly && (
                          <button onClick={(e) => { e.preventDefault(); handleRemoveDoc(idx); }} className="p-1.5 bg-red-50 text-red-600 rounded flex-shrink-0 hover:bg-red-100" title="Sil">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                  </div>
                ))
              )}
            </div>

            {!isReadOnly && (
            <div className="relative">
              <input 
                type="file" 
                id={`doc-upload-${phaseId}`} 
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed" 
                onChange={handleFileUpload}
                disabled={uploadingDoc || isReadOnly}
              />
              <button disabled={uploadingDoc || isReadOnly} className="w-full py-2 border border-dashed border-blue-300 text-blue-600 text-sm font-medium rounded-lg bg-blue-50/50 hover:bg-blue-100/50 transition-colors flex items-center justify-center gap-2 disabled:opacity-50">
                {uploadingDoc ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                {uploadingDoc ? t('loading') : t('add_document')}
              </button>
            </div>
            )}
          </div>
        </div>

        {phaseId === 'onlem' && (
          <div className="p-6 border-b border-slate-200 bg-amber-50/30">
            <div className="flex items-center justify-between mb-4">
              <h3 className="flex items-center gap-2 font-semibold text-slate-800 text-sm">
                <Plus className="w-4 h-4 text-amber-600 font-normal" />
                {t('suggestions_for_upper_units')}
              </h3>
              {!isReadOnly && (
                <button 
                  onClick={() => setUstBirimOnerileri([...ustBirimOnerileri, { birim: '', oneri: '' }])}
                  className="flex items-center gap-2 bg-amber-500 hover:bg-amber-600 text-white px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t('add_new_suggestion')}
                </button>
              )}
            </div>
            
            {ustBirimOnerileri.length === 0 ? (
              <div className="text-center py-6 bg-white border border-dashed border-slate-300 rounded-lg">
                <p className="text-sm text-slate-500">{t('suggestion_empty_desc')}</p>
              </div>
            ) : (
              <div className="space-y-4">
                {ustBirimOnerileri.map((oneri, index) => (
                  <div key={index} className="flex items-start gap-3 bg-white p-4 rounded-xl border border-slate-200 shadow-sm relative group">
                    <div className="w-6 h-6 rounded-full bg-amber-100 text-amber-600 flex items-center justify-center text-xs font-bold flex-shrink-0 mt-2">
                      {index + 1}
                    </div>
                    <div className="flex-1 space-y-3">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-500">Gönderilen Birim:</span>
                        <input 
                          disabled={isReadOnly}
                          value={oneri.birim || ''}
                          onChange={(e) => {
                            const newOneriler = [...ustBirimOnerileri];
                            newOneriler[index] = { ...newOneriler[index], birim: e.target.value };
                            setUstBirimOnerileri(newOneriler);
                          }}
                          placeholder="Örn: Rektörlük, Kalite Koordinatörlüğü..."
                          className="flex-1 bg-transparent border-b border-slate-200 focus:border-amber-400 py-1 text-sm font-semibold text-slate-800 outline-none disabled:opacity-80"
                        />
                      </div>
                      <textarea
                        disabled={isReadOnly}
                        value={oneri.oneri || ''}
                        onChange={(e) => {
                          const newOneriler = [...ustBirimOnerileri];
                          newOneriler[index] = { ...newOneriler[index], oneri: e.target.value };
                          setUstBirimOnerileri(newOneriler);
                        }}
                        placeholder={t('suggestion_placeholder')}
                        className="w-full bg-slate-50 rounded-lg p-3 text-sm text-slate-700 resize-none outline-none disabled:opacity-80 border border-slate-200 focus:border-amber-400"
                        rows={3}
                      />
                    </div>
                    {!isReadOnly && (
                      <button 
                        onClick={() => {
                          const newOneriler = ustBirimOnerileri.filter((_, i) => i !== index);
                          setUstBirimOnerileri(newOneriler);
                        }}
                        className="absolute top-2 right-2 p-1.5 text-slate-300 hover:bg-red-50 hover:text-red-500 rounded transition-colors opacity-0 group-hover:opacity-100"
                        title="Öneriyi Sil"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {showEylemPlanTablosu && (
          <div className="p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="flex items-center gap-2 font-semibold text-slate-700 text-sm">
                <CalendarDays className="w-4 h-4 text-blue-600 font-normal" />
                {t('action_plan')}
              </h3>
              {!isReadOnly && (
              <button 
                onClick={handleAddEylem}
                className="flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-xs font-semibold transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                {t('add_new_action')}
              </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left border border-slate-200 rounded-lg overflow-hidden">
                <thead className="bg-[#F8FAFC] text-slate-600 text-xs font-semibold whitespace-nowrap">
                  <tr>
                    <th className="px-4 py-3 border-b border-r border-slate-200" style={{width: '13%'}}>{t('headers.iyilestirme_alani')}</th>
                    <th className="px-4 py-3 border-b border-r border-slate-200" style={{width: '15%'}}>{t('headers.bulgular')}</th>
                    <th className="px-4 py-3 border-b border-r border-slate-200" style={{width: '15%'}}>{t('headers.eylem_faaliyet')}</th>
                    <th className="px-4 py-3 border-b border-r border-slate-200" style={{width: '10%'}}>{t('headers.sorumlu')}</th>
                    <th className="px-4 py-3 border-b border-r border-slate-200" style={{width: '8%'}}>{t('headers.takvim')}</th>
                    <th className="px-4 py-3 border-b border-r border-slate-200" style={{width: '13%'}}>{t('headers.basari_gostergesi')}</th>
                    <th className="px-4 py-3 border-b border-r border-slate-200" style={{width: '13%'}}>Riskler</th>
                    <th className="px-4 py-3 border-b border-r border-slate-200" style={{width: '13%'}}>{t('headers.izleme')}</th>
                    <th className="px-4 py-3 border-b border-slate-200" style={{width: '5%'}}>İşlem</th>
                  </tr>
                </thead>
                <tbody className="bg-white">
                  {eylemler.map((eylem, index) => (
                    <tr key={index} className="border-b border-slate-100 hover:bg-slate-50 transition-colors">
                      <td className="p-2 border-r border-slate-100"><textarea disabled={isReadOnly} className="w-full h-full min-h-[60px] p-2 text-xs border-transparent rounded resize-none focus:ring-1 focus:ring-blue-500 disabled:bg-transparent disabled:opacity-80" value={eylem.iyilestirme_alani} onChange={(e) => handleEylemChange(index, 'iyilestirme_alani', e.target.value)} /></td>
                      <td className="p-2 border-r border-slate-100"><textarea disabled={isReadOnly} className="w-full h-full min-h-[60px] p-2 text-xs border-transparent rounded resize-none focus:ring-1 focus:ring-blue-500 disabled:bg-transparent disabled:opacity-80" value={eylem.bulgular} onChange={(e) => handleEylemChange(index, 'bulgular', e.target.value)} /></td>
                      <td className="p-2 border-r border-slate-100"><textarea disabled={isReadOnly} className="w-full h-full min-h-[60px] p-2 text-xs border-transparent rounded resize-none focus:ring-1 focus:ring-blue-500 disabled:bg-transparent disabled:opacity-80" value={eylem.eylem_faaliyet} onChange={(e) => handleEylemChange(index, 'eylem_faaliyet', e.target.value)} /></td>
                      <td className="p-2 border-r border-slate-100"><textarea disabled={isReadOnly} className="w-full h-full min-h-[60px] p-2 text-xs border-transparent rounded resize-none focus:ring-1 focus:ring-blue-500 disabled:bg-transparent disabled:opacity-80" value={eylem.sorumlu} onChange={(e) => handleEylemChange(index, 'sorumlu', e.target.value)} /></td>
                      <td className="p-2 border-r border-slate-100"><textarea disabled={isReadOnly} className="w-full h-full min-h-[60px] p-2 text-xs border-transparent rounded resize-none focus:ring-1 focus:ring-blue-500 disabled:bg-transparent disabled:opacity-80" value={eylem.takvim} onChange={(e) => handleEylemChange(index, 'takvim', e.target.value)} /></td>
                      <td className="p-2 border-r border-slate-100"><textarea disabled={isReadOnly} className="w-full h-full min-h-[60px] p-2 text-xs border-transparent rounded resize-none focus:ring-1 focus:ring-blue-500 disabled:bg-transparent disabled:opacity-80" value={eylem.basari_gostergesi} onChange={(e) => handleEylemChange(index, 'basari_gostergesi', e.target.value)} /></td>
                      <td className="p-2 border-r border-slate-100"><textarea disabled={isReadOnly} className="w-full h-full min-h-[60px] p-2 text-xs border-transparent rounded resize-none focus:ring-1 focus:ring-blue-500 disabled:bg-transparent disabled:opacity-80" value={eylem.riskler} onChange={(e) => handleEylemChange(index, 'riskler', e.target.value)} /></td>
                      <td className="p-2 border-r border-slate-100"><textarea disabled={isReadOnly} className="w-full h-full min-h-[60px] p-2 text-xs border-transparent rounded resize-none focus:ring-1 focus:ring-blue-500 disabled:bg-transparent disabled:opacity-80" value={eylem.izleme_durumu} onChange={(e) => handleEylemChange(index, 'izleme_durumu', e.target.value)} /></td>
                      <td className="p-2 text-center">
                        {!isReadOnly && (
                          <button onClick={() => handleRemoveEylem(index)} className="p-1.5 text-slate-300 hover:text-red-500 hover:bg-red-50 rounded transition-colors" title="Eylemi Sil">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Ortak Kaydet Butonu */}
        {!isReadOnly && (
        <div className="flex justify-end p-6 pt-0 mt-4">
          <button 
            onClick={handleSave}
            disabled={isSaving}
            className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-6 py-2.5 rounded-lg text-sm font-semibold transition-colors shadow-sm disabled:opacity-70"
          >
            {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            {isSaving ? t('saving') : t('save')}
          </button>
        </div>
        )}

      </div>
    </div>

    {/* Evidence Annotator Modal */}
    <EvidenceAnnotatorModal
      isOpen={annotatorModalOpen}
      onClose={() => {
        setAnnotatorModalOpen(false);
        setSelectedDocForAnnotation(null);
      }}
      doc={selectedDocForAnnotation?.doc || null}
      docIndex={selectedDocForAnnotation?.index ?? -1}
      onSaveAnnotatedDoc={handleSaveAnnotatedDoc}
      isReadOnly={isReadOnly || annotatorReadOnly}
      altOlcutId={resolvedParams.id}
      donemId={selectedPeriod?.id}
    />

    {/* Dış Faaliyetler Listesi Modalı */}
    {isFaaliyetModalOpen && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-3xl w-full overflow-hidden animate-in fade-in zoom-in-95 duration-150 flex flex-col max-h-[85vh]">
          {/* Modal Header */}
          <div className="p-6 bg-slate-50 border-b border-slate-200 flex items-center justify-between flex-shrink-0">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-md">
                <Inbox className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-800">
                  Gelen Dış Faaliyet Kanıtları ({olcutDetay?.kod})
                </h3>
                <p className="text-xs text-slate-500">
                  Hocaların bu ölçüt için bildirdiği faaliyet ve belgeleri inceleyip kanıtlarınıza dahil edebilirsiniz.
                </p>
              </div>
            </div>
            <button
              onClick={() => setIsFaaliyetModalOpen(false)}
              className="w-8 h-8 rounded-lg bg-white border border-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center transition-colors"
            >
              ✕
            </button>
          </div>

          {/* Modal Body */}
          <div className="p-6 overflow-y-auto space-y-4 flex-1">
            {disFaaliyetler.length === 0 ? (
              <div className="text-center py-12 text-slate-400 space-y-2">
                <Inbox className="w-10 h-10 mx-auto text-slate-300" />
                <p className="text-sm font-medium">Bu ölçüte henüz iletilmiş bir dış faaliyet kaydı bulunmuyor.</p>
              </div>
            ) : (
              disFaaliyetler.map((faaliyet) => (
                <div
                  key={faaliyet.id}
                  className="p-5 bg-white rounded-xl border border-slate-200 shadow-xs space-y-3 relative group hover:border-indigo-200 transition-all"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                          {faaliyet.faaliyet_turu}
                        </span>
                        <span className="text-xs text-slate-400">
                          {new Date(faaliyet.faaliyet_tarihi).toLocaleDateString('tr-TR')}
                        </span>
                      </div>
                      <h4 className="text-sm font-bold text-slate-800">{faaliyet.faaliyet_adi}</h4>
                    </div>

                    <div>
                      {faaliyet.durum === 'beklemede' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                          <Clock className="w-3 h-3" />
                          Beklemede
                        </span>
                      )}
                      {faaliyet.durum === 'onaylandi' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <CheckCircle2 className="w-3 h-3" />
                          [Kanıt {faaliyet.aktarilan_kanit_no}] Aktarıldı
                        </span>
                      )}
                      {faaliyet.durum === 'reddedildi' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                          <XCircle className="w-3 h-3" />
                          Reddedildi
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Detay Bilgileri */}
                  <div className="grid grid-cols-2 gap-2 text-xs text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-100">
                    <div>
                      <span className="font-semibold text-slate-700">Yapan Kişi:</span> {faaliyet.ad_soyad}
                      {faaliyet.email && <span className="text-slate-400 ml-1">({faaliyet.email})</span>}
                    </div>
                    <div>
                      <span className="font-semibold text-slate-700">Kurum / Yer:</span>{' '}
                      {faaliyet.duzenleyen_kurum || '-'}
                    </div>
                  </div>

                  {faaliyet.aciklama && (
                    <p className="text-xs text-slate-600 bg-white p-2.5 rounded border border-slate-100 italic">
                      {faaliyet.aciklama}
                    </p>
                  )}

                  {/* Belge & Aksiyon Barı */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                    <a
                      href={toProxyStorageUrl(faaliyet.dosya_url, '') || faaliyet.dosya_url}
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:text-indigo-800 hover:underline"
                    >
                      <FileText className="w-4 h-4 text-slate-400" />
                      <span>{faaliyet.dosya_adi}</span>
                      {faaliyet.dosya_boyutu && (
                        <span className="text-[10px] text-slate-400">({faaliyet.dosya_boyutu} KB)</span>
                      )}
                    </a>

                    {faaliyet.durum === 'beklemede' && !isReadOnly && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleReddetFaaliyet(faaliyet)}
                          disabled={processingFaaliyetId === faaliyet.id}
                          className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg text-xs font-semibold border border-rose-200 transition-colors disabled:opacity-50"
                        >
                          Reddet
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAktarFaaliyet(faaliyet)}
                          disabled={processingFaaliyetId === faaliyet.id}
                          className="flex items-center gap-1.5 px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold transition-colors shadow-xs disabled:opacity-50"
                        >
                          {processingFaaliyetId === faaliyet.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                          Kanıtlara Aktar
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Modal Footer */}
          <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end flex-shrink-0">
            <button
              type="button"
              onClick={() => setIsFaaliyetModalOpen(false)}
              className="px-4 py-2 bg-white border border-slate-200 text-slate-700 rounded-xl text-xs font-semibold hover:bg-slate-100 transition-colors"
            >
              Kapat
            </button>
          </div>
        </div>
      </div>
    )}

    {/* Citation Template Modal */}
    {faaliyetCitationModal?.isOpen && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-6 space-y-4 animate-in fade-in zoom-in-95">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center">
              <Check className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">Kanıt Başarıyla Eklendi!</h3>
              <p className="text-xs text-slate-500">
                Faaliyet [Kanıt {faaliyetCitationModal.kanitNo}] olarak döküman listenize ve metne dahil edildi.
              </p>
            </div>
          </div>

          <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-600">Önerilen Metin İçi Atıf Cümlesi:</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(faaliyetCitationModal.citationText);
                  alert('Atıf metni panoya kopyalandı.');
                }}
                className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
              >
                <Copy className="w-3 h-3" />
                Kopyala
              </button>
            </div>
            <p className="text-xs text-slate-700 font-mono select-all bg-white p-3 rounded-lg border border-slate-200 leading-relaxed">
              {faaliyetCitationModal.citationText}
            </p>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setFaaliyetCitationModal(null)}
              className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold"
            >
              Tamam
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
          setDokumanlar(prev => {
            const next = applyRenameToEvidenceArray(prev, storageKey, newName).updatedItems;
            setBaseEvidenceIdentities(extractEvidenceIdentities(next));
            return next;
          });
        }}
      />
    )}
  </>
);
}
