import { resolveItemStorageTarget } from '@/lib/kanitAdlandirma';
import type { PukoStageKey } from '@/lib/uni-puko/drive-service';
import { toProxyStorageUrl } from '@/lib/utils';

export const PUKO_CANONICAL_STAGE_ORDER = ['planlama', 'uygulama', 'kontrol', 'onlem'] as const;
export type PukoEditableStage = (typeof PUKO_CANONICAL_STAGE_ORDER)[number];

const TOPIC_LETTER_MAP: Record<string, string> = {
  'kalite güvencesi': 'A',
  'kalite guvencesi': 'A',
  'eğitim-öğretim': 'B',
  'egitim-ogretim': 'B',
  'araştırma ve geliştirme': 'C',
  'arastirma ve gelistirme': 'C',
  'toplumsal katkı': 'D',
  'toplumsal katki': 'D',
  'yönetim sistemi': 'E',
  'yonetim sistemi': 'E',
};

export function isCoordinatorForCriterion(
  coordRows: Array<{ baslik?: string | null }> | null | undefined,
  olcutKod: string | null | undefined
): boolean {
  if (!Array.isArray(coordRows) || coordRows.length === 0 || !olcutKod) return false;
  const targetCode = olcutKod.trim().toUpperCase();
  return coordRows.some(ca => {
    const raw = (ca?.baslik || '').trim().toLowerCase();
    if (!raw) return false;
    const mapped =
      TOPIC_LETTER_MAP[raw] ||
      (raw.includes('kalite')
        ? 'A'
        : raw.includes('eğitim') || raw.includes('öğretim') || raw.includes('egitim') || raw.includes('ogretim')
        ? 'B'
        : raw.includes('araştırma') || raw.includes('arastirma')
        ? 'C'
        : raw.includes('toplumsal')
        ? 'D'
        : raw.includes('yönetim') || raw.includes('yonetim')
        ? 'E'
        : raw.charAt(0).toUpperCase());
    return Boolean(mapped) && targetCode.startsWith(mapped);
  });
}

const EXCLUDED_EXTERNAL_HOSTS = new Set([
  'abys.ilahiyat.ogu.edu.tr',
  'abys-ivory.vercel.app',
  'wnuczjopfotkwgaqkdio.supabase.co',
]);

const DEFAULT_PROD_APP_ORIGIN = 'https://abys.ilahiyat.ogu.edu.tr';

function resolveStorageTarget(item: any, appOrigin?: string) {
  return (
    resolveItemStorageTarget(item, appOrigin) ||
    resolveItemStorageTarget(item, DEFAULT_PROD_APP_ORIGIN)
  );
}

function normalizeExternalUrlIdentity(rawUrl: string): string | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) {
    return null;
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  const withoutHash = trimmed.split('#')[0];
  try {
    const parsed = new URL(withoutHash);
    const scheme = parsed.protocol.replace(':', '').toLowerCase();
    const host = parsed.host.toLowerCase();
    const rawRest = withoutHash.replace(/^https?:\/\/[^/]+/i, '');
    if (
      !host ||
      rawRest.startsWith('/api/storage/') ||
      rawRest.startsWith('/storage/v1/object/') ||
      EXCLUDED_EXTERNAL_HOSTS.has(host)
    ) {
      return null;
    }
    return `url:${scheme}://${host}${rawRest}`;
  } catch {
    return null;
  }
}

/**
 * Computes a deterministic 3-tier identity token matching PostgreSQL's `compute_evidence_identity`:
 * (1) `evidence_id` -> (2) canonical `storageKey` -> (3) normalized external URL.
 */
export function computeEvidenceIdentity(item: any, appOrigin?: string): string | null {
  if (!item || typeof item !== 'object') return null;

  if (typeof item.evidence_id === 'string') {
    const trimmedId = item.evidence_id.trim();
    if (trimmedId && !/[\u0000-\u001f\u007f]/.test(trimmedId)) {
      return `id:${trimmedId}`;
    }
  }

  const target = resolveStorageTarget(item, appOrigin);
  if (target) {
    return `key:${target.storageKey}`;
  }

  const rawUrl =
    typeof item.url === 'string' && item.url.trim()
      ? item.url.trim()
      : typeof item.dosya_url === 'string' && item.dosya_url.trim()
      ? item.dosya_url.trim()
      : '';
  if (rawUrl) {
    return normalizeExternalUrlIdentity(rawUrl);
  }

  return null;
}

/**
 * Extracts `base_evidence_identities` string array from a list of evidence objects.
 */
export function extractEvidenceIdentities(items: any[], appOrigin?: string): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const id = computeEvidenceIdentity(item, appOrigin);
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function isLegacyManualOrExternalEvidence(item: any, appOrigin?: string): boolean {
  if (!item || typeof item !== 'object') return false;
  if (item.manual === true) return true;

  const target = resolveStorageTarget(item, appOrigin);
  if (target) {
    return target.decodedFilePath.startsWith('ozdegerlendirme/');
  }

  const rawUrl =
    typeof item.url === 'string' && item.url.trim()
      ? item.url.trim()
      : typeof item.dosya_url === 'string' && item.dosya_url.trim()
      ? item.dosya_url.trim()
      : '';
  return Boolean(normalizeExternalUrlIdentity(rawUrl));
}

export interface PukoStageEvidenceSource {
  puko_asamasi: string;
  kanit_dosyalari?: any[] | null;
}

export interface RemovedOdrEvidenceInfo {
  item: any;
  storageKey: string | null;
  evidenceId: string | null;
  name: string;
  rawUrl: string;
}

export interface SyncOdrWithPukoResult {
  syncedKanitlar: any[];
  addedItems: any[];
  removedItems: RemovedOdrEvidenceInfo[];
  retainedCount: number;
  hasChanges: boolean;
}

/**
 * Non-destructively reconciles an ÖDR evidence table (`kanitlar`) against the 4 PUKÖ stage lists:
 * - Deduplicates across stages by canonical `storageKey` (`planlama` -> `uygulama` -> `kontrol` -> `onlem`).
 * - Removes PUKÖ-sourced items deleted from all PUKÖ stages.
 * - Preserves legacy manual / `ozdegerlendirme/` items and external links.
 * - Appends new PUKÖ items and renumbers `no` and `evidence_no` to `1..N`.
 */
export function syncOdrEvidenceListWithPuko(params: {
  currentOdrEvidences: any[];
  pukoStages: PukoStageEvidenceSource[];
  appOrigin?: string;
}): SyncOdrWithPukoResult {
  const { currentOdrEvidences, pukoStages, appOrigin } = params;
  const stageRank = new Map<string, number>(
    PUKO_CANONICAL_STAGE_ORDER.map((s, idx) => [s, idx])
  );

  const sortedStages = [...(Array.isArray(pukoStages) ? pukoStages : [])]
    .filter(s => stageRank.has(String(s?.puko_asamasi || '').toLowerCase()))
    .sort(
      (a, b) =>
        (stageRank.get(String(a.puko_asamasi).toLowerCase()) ?? 99) -
        (stageRank.get(String(b.puko_asamasi).toLowerCase()) ?? 99)
    );

  // Build deduplicated map of canonical storageKey -> { stage, item }
  const pukoByStorageKey = new Map<
    string,
    { stage: PukoEditableStage; item: any; target: NonNullable<ReturnType<typeof resolveItemStorageTarget>> }
  >();
  const externalPukoItems: Array<{ stage: PukoEditableStage; item: any; identity: string }> = [];
  const seenExternalPuko = new Set<string>();

  for (const row of sortedStages) {
    const stage = String(row.puko_asamasi).toLowerCase() as PukoEditableStage;
    const docs = Array.isArray(row.kanit_dosyalari) ? row.kanit_dosyalari : [];
    for (const doc of docs) {
      if (!doc || typeof doc !== 'object') continue;
      const target = resolveStorageTarget(doc, appOrigin);
      if (target) {
        if (!pukoByStorageKey.has(target.storageKey)) {
          pukoByStorageKey.set(target.storageKey, { stage, item: doc, target });
        }
      } else {
        const extId = computeEvidenceIdentity(doc, appOrigin);
        if (extId && !seenExternalPuko.has(extId)) {
          seenExternalPuko.add(extId);
          externalPukoItems.push({ stage, item: doc, identity: extId });
        }
      }
    }
  }

  const retained: any[] = [];
  const removedItems: RemovedOdrEvidenceInfo[] = [];
  const seenRetainedKeys = new Set<string>();
  const seenRetainedIdentities = new Set<string>();

  const existingList = Array.isArray(currentOdrEvidences) ? currentOdrEvidences : [];
  for (const item of existingList) {
    if (!item || typeof item !== 'object') continue;
    const target = resolveStorageTarget(item, appOrigin);
    const evId =
      typeof item.evidence_id === 'string' && item.evidence_id.trim() ? item.evidence_id.trim() : null;

    if (target) {
      const matchedPuko = pukoByStorageKey.get(target.storageKey);
      if (matchedPuko) {
        if (seenRetainedKeys.has(target.storageKey)) {
          continue; // Collapse duplicate storageKey inside ÖDR list
        }
        seenRetainedKeys.add(target.storageKey);
        if (evId) seenRetainedIdentities.add(`id:${evId}`);

        const latestName =
          (typeof matchedPuko.item.name === 'string' && matchedPuko.item.name.trim()) ||
          (typeof item.name === 'string' && item.name.trim()) ||
          target.storageFileName;
        const proxyUrl = `/api/storage/${target.bucket}/${target.encodedFilePath}`;
        const resolvedEvId =
          evId ||
          (typeof matchedPuko.item.evidence_id === 'string' && matchedPuko.item.evidence_id.trim()
            ? matchedPuko.item.evidence_id.trim()
            : undefined);

        retained.push({
          ...item,
          name: latestName,
          url: proxyUrl,
          bucket: target.bucket,
          storagePath: target.decodedFilePath,
          puko_asamasi: matchedPuko.stage,
          ...(resolvedEvId ? { evidence_id: resolvedEvId } : {}),
          ...(item.annotated_url ? { annotated_url: toProxyStorageUrl(item.annotated_url, '') } : {}),
        });
        continue;
      }

      if (isLegacyManualOrExternalEvidence(item, appOrigin)) {
        if (!seenRetainedKeys.has(target.storageKey)) {
          seenRetainedKeys.add(target.storageKey);
          if (evId) seenRetainedIdentities.add(`id:${evId}`);
          retained.push({
            ...item,
            url: `/api/storage/${target.bucket}/${target.encodedFilePath}`,
            bucket: target.bucket,
            storagePath: target.decodedFilePath,
          });
        }
        continue;
      }

      // PUKÖ-sourced evidence removed from all PUKÖ stages
      removedItems.push({
        item,
        storageKey: target.storageKey,
        evidenceId: evId,
        name: (typeof item.name === 'string' && item.name.trim()) || target.storageFileName,
        rawUrl: typeof item.url === 'string' ? item.url : '',
      });
      continue;
    }

    // Non-storage entry (external URL or legacy metadata)
    const extIdentity = computeEvidenceIdentity(item, appOrigin);
    if (extIdentity && seenExternalPuko.has(extIdentity)) {
      if (!seenRetainedIdentities.has(extIdentity)) {
        seenRetainedIdentities.add(extIdentity);
        retained.push(item);
      }
      continue;
    }

    if (isLegacyManualOrExternalEvidence(item, appOrigin) || extIdentity) {
      if (!extIdentity || !seenRetainedIdentities.has(extIdentity)) {
        if (extIdentity) seenRetainedIdentities.add(extIdentity);
        retained.push(item);
      }
    } else {
      removedItems.push({
        item,
        storageKey: null,
        evidenceId: evId,
        name: (typeof item.name === 'string' && item.name.trim()) || 'Kanıt',
        rawUrl: typeof item.url === 'string' ? item.url : '',
      });
    }
  }

  // Append PUKÖ items not yet in ÖDR list
  const addedItems: any[] = [];
  for (const [storageKey, entry] of pukoByStorageKey.entries()) {
    if (seenRetainedKeys.has(storageKey)) continue;
    const pukoEvId =
      typeof entry.item.evidence_id === 'string' && entry.item.evidence_id.trim()
        ? entry.item.evidence_id.trim()
        : undefined;
    if (pukoEvId && seenRetainedIdentities.has(`id:${pukoEvId}`)) continue;

    seenRetainedKeys.add(storageKey);
    const proxyUrl = `/api/storage/${entry.target.bucket}/${entry.target.encodedFilePath}`;
    const appended = {
      ...entry.item,
      name:
        (typeof entry.item.name === 'string' && entry.item.name.trim()) ||
        entry.target.storageFileName,
      url: proxyUrl,
      bucket: entry.target.bucket,
      storagePath: entry.target.decodedFilePath,
      puko_asamasi: entry.stage,
      ...(pukoEvId ? { evidence_id: pukoEvId } : {}),
      ...(entry.item.annotated_url
        ? { annotated_url: toProxyStorageUrl(entry.item.annotated_url, '') }
        : {}),
    };
    addedItems.push(appended);
  }

  for (const extEntry of externalPukoItems) {
    if (seenRetainedIdentities.has(extEntry.identity)) continue;
    seenRetainedIdentities.add(extEntry.identity);
    addedItems.push({
      ...extEntry.item,
      puko_asamasi: extEntry.stage,
    });
  }

  const combined = [...retained, ...addedItems].map((doc, idx) => ({
    ...doc,
    no: idx + 1,
    evidence_no: idx + 1,
  }));

  const existingOrderChanged =
    existingList.length !== combined.length ||
    existingList.some((oldDoc, idx) => {
      const nextDoc = combined[idx];
      if (!oldDoc || !nextDoc) return true;
      const oldNo = Number(oldDoc.no ?? oldDoc.evidence_no ?? idx + 1);
      const oldId = computeEvidenceIdentity(oldDoc, appOrigin);
      const nextId = computeEvidenceIdentity(nextDoc, appOrigin);
      return oldNo !== nextDoc.no || oldId !== nextId || (oldDoc.name || '') !== (nextDoc.name || '');
    });

  return {
    syncedKanitlar: combined,
    addedItems,
    removedItems,
    retainedCount: retained.length,
    hasChanges: addedItems.length > 0 || removedItems.length > 0 || existingOrderChanged,
  };
}

export interface StaleHtmlLinkWarning {
  href: string;
  label: string;
  evidenceName: string;
}

export interface ReconcileOdrHtmlResult {
  html: string;
  updatedCitationCount: number;
  staleLinksInHtml: StaleHtmlLinkWarning[];
}

function getAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = attrs.match(re);
  if (!m) return null;
  return m[1] ?? m[2] ?? null;
}

function stripTags(rawHtml: string): string {
  return (rawHtml || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Updates inline `[Kanıt N]` / `[Evidence N]` citation numbers ONLY for reliably matched retained evidences
 * (`data-evidence-id` first, then unique canonical `storageKey`). Never deletes user prose or `<a>` tags,
 * and reports any links still pointing to removed/deleted files as `staleLinksInHtml`.
 */
export function reconcileOdrHtmlAfterEvidenceSync(params: {
  html: string;
  lang: 'tr' | 'en';
  syncedKanitlar: any[];
  removedItems: RemovedOdrEvidenceInfo[];
  appOrigin?: string;
}): ReconcileOdrHtmlResult {
  const { html, lang, syncedKanitlar, removedItems, appOrigin } = params;
  if (!html || typeof html !== 'string') {
    return { html: html || '', updatedCitationCount: 0, staleLinksInHtml: [] };
  }

  const byEvId = new Map<string, { item: any; no: number }>();
  const byStorageKey = new Map<string, Array<{ item: any; no: number }>>();

  (syncedKanitlar || []).forEach((item, idx) => {
    const no = Number(item?.no || item?.evidence_no || idx + 1);
    if (typeof item?.evidence_id === 'string' && item.evidence_id.trim()) {
      byEvId.set(item.evidence_id.trim(), { item, no });
    }
    const target = resolveStorageTarget(item, appOrigin);
    if (target) {
      const list = byStorageKey.get(target.storageKey) || [];
      list.push({ item, no });
      byStorageKey.set(target.storageKey, list);
    }
  });

  const removedByEvId = new Map<string, RemovedOdrEvidenceInfo>();
  const removedByStorageKey = new Map<string, RemovedOdrEvidenceInfo>();
  for (const rem of removedItems || []) {
    if (rem.evidenceId) removedByEvId.set(rem.evidenceId, rem);
    if (rem.storageKey) removedByStorageKey.set(rem.storageKey, rem);
  }

  let updatedCitationCount = 0;
  const staleLinksInHtml: StaleHtmlLinkWarning[] = [];
  const seenStaleKeys = new Set<string>();

  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const nextHtml = html.replace(anchorRegex, (fullMatch, attrs: string, innerHtml: string) => {
    const attrEvId = getAttr(attrs, 'data-evidence-id')?.trim() || '';
    const href = getAttr(attrs, 'href')?.trim() || '';
    const hrefTarget = href ? resolveStorageTarget({ url: href }, appOrigin) : null;

    let matched: { item: any; no: number } | undefined;
    if (attrEvId && byEvId.has(attrEvId)) {
      matched = byEvId.get(attrEvId);
    } else if (hrefTarget) {
      const candidates = byStorageKey.get(hrefTarget.storageKey) || [];
      if (candidates.length === 1) {
        matched = candidates[0];
      }
    }

    if (matched) {
      const targetCitation = lang === 'en' ? `[Evidence ${matched.no}]` : `[Kanıt ${matched.no}]`;
      const pattern = lang === 'en' ? /\[\s*Evidence\s+\d+\s*\]/gi : /\[\s*Kanıt\s+\d+\s*\]/gi;
      const nextInner = innerHtml.replace(pattern, targetCitation);
      if (nextInner !== innerHtml) {
        updatedCitationCount++;
      }

      let nextAttrs = attrs;
      if (
        !attrEvId &&
        typeof matched.item?.evidence_id === 'string' &&
        matched.item.evidence_id.trim()
      ) {
        nextAttrs = ` data-evidence-id="${matched.item.evidence_id.trim()}"${attrs}`;
      }

      if (nextInner !== innerHtml || nextAttrs !== attrs) {
        return `<a${nextAttrs}>${nextInner}</a>`;
      }
      return fullMatch;
    }

    // Not in synced list -> check whether this link points to a removed file (keep link intact, warn user)
    const removedMatch =
      (attrEvId ? removedByEvId.get(attrEvId) : undefined) ||
      (hrefTarget ? removedByStorageKey.get(hrefTarget.storageKey) : undefined);

    if (removedMatch) {
      const dedupeKey = `${href}::${stripTags(innerHtml)}`;
      if (!seenStaleKeys.has(dedupeKey)) {
        seenStaleKeys.add(dedupeKey);
        staleLinksInHtml.push({
          href,
          label: stripTags(innerHtml) || '[Kanıt]',
          evidenceName: removedMatch.name,
        });
      }
    }

    return fullMatch;
  });

  return {
    html: nextHtml,
    updatedCitationCount,
    staleLinksInHtml,
  };
}

export interface ExportDeduplicatedEvidenceItem {
  no: number;
  name: string;
  rawUrl: string;
  canonicalStage: PukoStageKey;
  storageKey: string | null;
  cacheKey: string;
  expectedVersion?: number;
}

export interface DeduplicatedCriterionExportPlan {
  stageItems: Record<PukoEditableStage, ExportDeduplicatedEvidenceItem[]>;
  odrItems: ExportDeduplicatedEvidenceItem[];
  canonicalStageByStorageKey: Map<string, PukoEditableStage>;
}

/**
 * Pre-merges PUKÖ stage evidences and ÖDR `kanitlar` for export:
 * - Maps every canonical `storageKey` deterministically to its FIRST PUKÖ stage (`planlama -> uygulama -> kontrol -> onlem`).
 * - Leaves `odr`-only items without any PUKÖ counterpart on stage `'odr'` (`5_ODR_Kanitlari`).
 * - Provides stable `cacheKey` so Google Drive resolution runs ONCE per unique `storageKey`.
 */
export function buildDeduplicatedExportEvidencePlan(params: {
  pukoByStage: Partial<Record<PukoEditableStage, any[]>>;
  odrKanitlar: any[];
  authMetaByStorageKey: Map<string, { displayName?: string; version?: number }>;
  appOrigin?: string;
}): DeduplicatedCriterionExportPlan {
  const { pukoByStage, odrKanitlar, authMetaByStorageKey, appOrigin } = params;

  const canonicalStageByStorageKey = new Map<string, PukoEditableStage>();
  for (const stage of PUKO_CANONICAL_STAGE_ORDER) {
    const list = Array.isArray(pukoByStage[stage]) ? pukoByStage[stage]! : [];
    for (const item of list) {
      const target = resolveStorageTarget(item, appOrigin);
      const sKey = target?.storageKey || '';
      if (sKey && !canonicalStageByStorageKey.has(sKey)) {
        canonicalStageByStorageKey.set(sKey, stage);
      }
    }
  }

  let stageCounter = 1;
  const stageItems: Record<PukoEditableStage, ExportDeduplicatedEvidenceItem[]> = {
    planlama: [],
    uygulama: [],
    kontrol: [],
    onlem: [],
  };

  for (const stage of PUKO_CANONICAL_STAGE_ORDER) {
    const rawList = Array.isArray(pukoByStage[stage]) ? pukoByStage[stage]! : [];
    for (const item of rawList) {
      const target = resolveStorageTarget(item, appOrigin);
      const storageKey = target?.storageKey || '';
      const rawUrl =
        item?.url ||
        item?.dosya_url ||
        (target ? `/api/storage/${target.bucket}/${target.encodedFilePath}` : '');
      const assignedNo = stageCounter++;
      const authMeta = storageKey ? authMetaByStorageKey.get(storageKey) : undefined;
      const name = authMeta?.displayName || item?.name || `Kanıt ${assignedNo}`;
      const canonicalStage = (storageKey && canonicalStageByStorageKey.get(storageKey)) || stage;
      const cacheKey = storageKey || `raw:${rawUrl}`;

      stageItems[stage].push({
        no: assignedNo,
        name,
        rawUrl,
        canonicalStage,
        storageKey: storageKey || null,
        cacheKey,
        expectedVersion: authMeta?.version,
      });
    }
  }

  const odrItems: ExportDeduplicatedEvidenceItem[] = [];
  const rawOdrList = Array.isArray(odrKanitlar) ? odrKanitlar : [];
  for (let i = 0; i < rawOdrList.length; i++) {
    const item = rawOdrList[i];
    const target = resolveStorageTarget(item, appOrigin);
    const storageKey = target?.storageKey || '';
    const rawUrl =
      item?.url ||
      item?.dosya_url ||
      (target ? `/api/storage/${target.bucket}/${target.encodedFilePath}` : '');
    const assignedNo = i + 1;
    const authMeta = storageKey ? authMetaByStorageKey.get(storageKey) : undefined;
    const name = authMeta?.displayName || item?.name || `Kanıt ${assignedNo}`;
    const pukoCanonical = storageKey ? canonicalStageByStorageKey.get(storageKey) : undefined;
    const canonicalStage: PukoStageKey = pukoCanonical || 'odr';
    const cacheKey = storageKey || `raw:${rawUrl}`;

    odrItems.push({
      no: assignedNo,
      name,
      rawUrl,
      canonicalStage,
      storageKey: storageKey || null,
      cacheKey,
      expectedVersion: authMeta?.version,
    });
  }

  return {
    stageItems,
    odrItems,
    canonicalStageByStorageKey,
  };
}

/**
 * Validates that `base_evidence_identities` is an array of valid typed identity tokens (`id:`, `key:`, `url:`),
 * and normalizes evidence items for server RPC consumption.
 */
export function validateBaseEvidenceIdentitiesPayload(
  baseIdentities: unknown
): { valid: true; identities: string[] } | { valid: false; error: string } {
  if (!Array.isArray(baseIdentities)) {
    return {
      valid: false,
      error: 'Kayıt temel kanıt listesi (base_evidence_identities) eksik veya geçersiz. Sayfayı yenileyip tekrar deneyin.',
    };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of baseIdentities) {
    if (typeof entry !== 'string') {
      return { valid: false, error: 'Geçersiz temel kanıt kimliği biçimi.' };
    }
    const trimmed = entry.trim();
    if (!trimmed || !/^(id|key|url):/.test(trimmed)) {
      return { valid: false, error: 'Geçersiz temel kanıt kimliği ön eki.' };
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return { valid: true, identities: out };
}

/**
 * Server-side authoritative decision between `'full'` and `'evidence_only'` for ÖDR saves.
 * Never trusts client-supplied mode flags.
 */
export function determineOdrSaveMode(params: {
  existingRecord: {
    icerik?: string | null;
    icerik_en?: string | null;
    birim_anket_degerlendirmesi?: string | null;
    yonetici_anket_analizi?: string | null;
  } | null;
  incoming: {
    icerik?: string;
    icerik_en?: string;
    birim_anket_degerlendirmesi?: string | null;
    yonetici_anket_analizi?: string | null;
  };
}): 'full' | 'evidence_only' {
  const { existingRecord, incoming } = params;
  if (!existingRecord) return 'full';

  const icerikChanged =
    incoming.icerik !== undefined &&
    String(incoming.icerik ?? '') !== String(existingRecord.icerik ?? '');
  const icerikEnChanged =
    incoming.icerik_en !== undefined &&
    String(incoming.icerik_en ?? '') !== String(existingRecord.icerik_en ?? '');
  const birimChanged =
    incoming.birim_anket_degerlendirmesi !== undefined &&
    (incoming.birim_anket_degerlendirmesi ?? null) !== (existingRecord.birim_anket_degerlendirmesi ?? null);
  const yoneticiChanged =
    incoming.yonetici_anket_analizi !== undefined &&
    (incoming.yonetici_anket_analizi ?? null) !== (existingRecord.yonetici_anket_analizi ?? null);

  return icerikChanged || icerikEnChanged || birimChanged || yoneticiChanged ? 'full' : 'evidence_only';
}

/**
 * Server-side authoritative decision between `'full'` and `'evidence_only'` for PUKÖ saves.
 * Never trusts client-supplied mode flags.
 */
export function determinePukoSaveMode(params: {
  existingRecord: {
    aciklama?: string | null;
    risk_analizi?: string | null;
    ust_birim_onerileri?: unknown;
  } | null;
  incoming: {
    aciklama?: string;
    risk_analizi?: string | null;
    ust_birim_onerileri?: unknown;
  };
}): 'full' | 'evidence_only' {
  const { existingRecord, incoming } = params;
  if (!existingRecord) return 'full';

  const aciklamaChanged =
    incoming.aciklama !== undefined &&
    String(incoming.aciklama ?? '') !== String(existingRecord.aciklama ?? '');
  const riskChanged =
    incoming.risk_analizi !== undefined &&
    (incoming.risk_analizi ?? null) !== (existingRecord.risk_analizi ?? null);
  const ustBirimChanged =
    incoming.ust_birim_onerileri !== undefined &&
    JSON.stringify(incoming.ust_birim_onerileri ?? null) !==
      JSON.stringify(existingRecord.ust_birim_onerileri ?? null);

  return aciklamaChanged || riskChanged || ustBirimChanged ? 'full' : 'evidence_only';
}

/**
 * Builds `save_odr_with_evidence_merge` RPC arguments without forwarding
 * pre-lock stale text fields when omitted by partial callers.
 */
export function buildOdrSaveRpcPayload(params: {
  donemId: string;
  altOlcutId: number;
  clientKanitlar: unknown[];
  baseIdentities: string[];
  saveMode: 'full' | 'evidence_only';
  incoming: {
    icerik?: string | null;
    icerik_en?: string | null;
    birim_anket_degerlendirmesi?: string | null;
    yonetici_anket_analizi?: string | null;
  };
  isAdmin: boolean;
}) {
  const { donemId, altOlcutId, clientKanitlar, baseIdentities, saveMode, incoming, isAdmin } = params;
  const isFull = saveMode === 'full';
  return {
    p_donem_id: donemId,
    p_alt_olcut_id: altOlcutId,
    p_client_kanitlar: clientKanitlar,
    p_base_identities: baseIdentities,
    p_save_mode: saveMode,
    p_icerik: isFull && incoming.icerik !== undefined ? (incoming.icerik ?? '') : null,
    p_icerik_en: isFull && incoming.icerik_en !== undefined ? (incoming.icerik_en ?? '') : null,
    p_birim_anket:
      isFull && incoming.birim_anket_degerlendirmesi !== undefined
        ? incoming.birim_anket_degerlendirmesi
        : null,
    p_yonetici_anket:
      isFull && incoming.yonetici_anket_analizi !== undefined
        ? incoming.yonetici_anket_analizi
        : null,
    p_update_birim_anket: isFull && incoming.birim_anket_degerlendirmesi !== undefined,
    p_update_yonetici_anket: isFull && incoming.yonetici_anket_analizi !== undefined,
    p_is_admin: isAdmin,
  };
}

/**
 * Builds `save_puko_with_evidence_merge` RPC arguments without forwarding
 * pre-lock stale `aciklama` when omitted by partial risk/recommendation updates.
 */
export function buildPukoSaveRpcPayload(params: {
  donemId: string;
  altOlcutId: number;
  stage: string;
  clientKanitlar: unknown[];
  baseIdentities: string[];
  saveMode: 'full' | 'evidence_only';
  incoming: {
    aciklama?: string | null;
    risk_analizi?: string | null;
    ust_birim_onerileri?: unknown;
  };
  userId: string;
  isAdmin: boolean;
}) {
  const { donemId, altOlcutId, stage, clientKanitlar, baseIdentities, saveMode, incoming, userId, isAdmin } =
    params;
  const isFull = saveMode === 'full';
  return {
    p_donem_id: donemId,
    p_alt_olcut_id: altOlcutId,
    p_puko_asamasi: stage,
    p_client_kanitlar: clientKanitlar,
    p_base_identities: baseIdentities,
    p_save_mode: saveMode,
    p_aciklama: isFull && incoming.aciklama !== undefined ? (incoming.aciklama ?? '') : null,
    p_risk_analizi:
      isFull && incoming.risk_analizi !== undefined ? incoming.risk_analizi : null,
    p_update_risk_analizi: isFull && incoming.risk_analizi !== undefined,
    p_ust_birim_onerileri:
      isFull && incoming.ust_birim_onerileri !== undefined
        ? incoming.ust_birim_onerileri
        : null,
    p_update_ust_birim: isFull && incoming.ust_birim_onerileri !== undefined,
    p_user_id: userId,
    p_is_admin: isAdmin,
  };
}

/**
 * Ensures optional caller-supplied `altOlcutId`/`donemId` do not conflict with the resolved report row.
 */
export function validateApprovalScopeConsistency(params: {
  report: { alt_olcut_id: string | number; donem_id: string };
  altOlcutId?: unknown;
  donemId?: unknown;
}): { valid: true } | { valid: false; error: string } {
  const { report, altOlcutId, donemId } = params;
  if (altOlcutId !== undefined && altOlcutId !== null && String(altOlcutId).trim() !== '') {
    if (String(altOlcutId).trim() !== String(report.alt_olcut_id).trim()) {
      return { valid: false, error: 'Gönderilen alt ölçüt kimliği rapor kaydıyla uyuşmuyor.' };
    }
  }
  if (donemId !== undefined && donemId !== null && String(donemId).trim() !== '') {
    if (String(donemId).trim() !== String(report.donem_id).trim()) {
      return { valid: false, error: 'Gönderilen dönem kimliği rapor kaydıyla uyuşmuyor.' };
    }
  }
  return { valid: true };
}

/**
 * Maps `set_odr_and_puko_approval_status` RPC errors to explicit HTTP status & message.
 */
export function mapApprovalRpcErrorToHttp(error: { code?: string; message?: string } | null | undefined): {
  status: number;
  error: string;
} | null {
  if (!error) return null;
  const code = error.code || '';
  const message = error.message || '';
  if (message.includes('E_PERIOD_NOT_FOUND')) {
    return { status: 404, error: 'Belirtilen dönem bulunamadı.' };
  }
  if (message.includes('E_ODR_NOT_FOUND')) {
    return { status: 404, error: 'Belirtilen rapor bulunamadı.' };
  }
  if (message.includes('E_PERIOD_SEALED')) {
    return { status: 400, error: 'Mühürlenmiş dönemlerde onay/ret işlemi yapılamaz.' };
  }
  if (message.includes('E_PERIOD_INACTIVE')) {
    return { status: 400, error: 'Yalnızca aktif döneme ait raporlar üzerinde işlem yapılabilir.' };
  }
  if (message.includes('E_ODR_SCOPE_MISMATCH')) {
    return { status: 400, error: 'Rapor kimliği ile ölçüt/dönem kapsamı eşleşmiyor.' };
  }
  if (message.includes('E_INVALID_INPUT')) {
    return { status: 400, error: 'Geçersiz onay/ret işlem parametreleri.' };
  }
  if (code === '55P03' || code === '40P01') {
    return {
      status: 409,
      error: 'Eşzamanlı kayıt kilidi nedeniyle işlem tamamlanamadı. Lütfen tekrar deneyiniz.',
    };
  }
  return null;
}

/**
 * Side effects (activity log, notifications, email) run only when the atomic approval RPC
 * applied an actual state change (`duplicate !== true`).
 */
export function shouldRunApprovalSideEffects(
  rpcPayload: { duplicate?: boolean } | null | undefined
): boolean {
  return Boolean(rpcPayload && rpcPayload.duplicate !== true);
}

