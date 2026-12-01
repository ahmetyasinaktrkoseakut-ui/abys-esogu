import { AllowedStorageBucket, extractValidStorageTarget } from './utils';

const FORBIDDEN_DISPLAY_NAME_CHARS = /[\u0000-\u001f\u007f<>:"'\\/|?*]/;

const KNOWN_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'rtf', 'odt', 'ods',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'tif', 'tiff',
  'mp4', 'webm', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'm4v',
  'mp3', 'wav', 'ogg', 'm4a',
  'zip', 'rar', '7z', 'tar', 'gz',
  'exe', 'bat', 'cmd', 'sh', 'ps1', 'vbs', 'msi', 'dll',
  'php', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'html', 'htm', 'xml', 'json', 'sql',
]);

export interface CanonicalEvidenceTarget {
  bucket: AllowedStorageBucket;
  decodedFilePath: string;
  encodedFilePath: string;
  storageKey: string;
  storageFileName: string;
  ext: string;
}

/**
 * Extracts the locked file extension directly from the storage file path.
 * Returns '' when the storage object has no extension (never falls back to '.pdf').
 */
export function extractLockedExtension(decodedFilePath: string): string {
  const fileName = (decodedFilePath || '').split('/').pop() || '';
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === fileName.length - 1) {
    return '';
  }
  const candidate = fileName.slice(dotIdx).toLowerCase();
  return /^\.[a-z0-9]{1,12}$/i.test(candidate) ? candidate : '';
}

/**
 * Resolves an evidence item's canonical (bucket, decodedFilePath, storageKey) target.
 * Reads ONLY primary `url` / `dosya_url`, or `bucket + storagePath` when primary URL is absent.
 * Never inspects `annotated_url`, keeping separate annotated targets completely isolated.
 */
export function resolveItemStorageTarget(
  item: any,
  appOrigin?: string
): CanonicalEvidenceTarget | null {
  if (!item || typeof item !== 'object') return null;

  const primaryUrl =
    typeof item.url === 'string' && item.url.trim()
      ? item.url.trim()
      : typeof item.dosya_url === 'string' && item.dosya_url.trim()
      ? item.dosya_url.trim()
      : '';

  if (primaryUrl) {
    const valid = extractValidStorageTarget(primaryUrl, appOrigin);
    if (!valid) return null;
    return {
      bucket: valid.bucket,
      decodedFilePath: valid.decodedFilePath,
      encodedFilePath: valid.encodedFilePath,
      storageKey: `${valid.bucket}/${valid.decodedFilePath}`,
      storageFileName: valid.decodedFilePath.split('/').pop() || '',
      ext: extractLockedExtension(valid.decodedFilePath),
    };
  }

  if (typeof item.storagePath === 'string' && item.storagePath.trim()) {
    const rawBucket = typeof item.bucket === 'string' ? item.bucket.trim() : '';
    if (rawBucket !== 'dokumanlar' && rawBucket !== 'kanit_dosyalari') {
      return null;
    }
    const sp = item.storagePath.trim();
    if (sp.startsWith('/') || sp.includes('\\') || /[\u0000-\u001f\u007f]/.test(sp)) {
      return null;
    }
    const encodedPath = sp
      .split('/')
      .map((seg: string) => encodeURIComponent(seg))
      .join('/');
    const syntheticUrl = `/api/storage/${rawBucket}/${encodedPath}`;
    const valid = extractValidStorageTarget(syntheticUrl, appOrigin);
    if (!valid) return null;
    return {
      bucket: valid.bucket,
      decodedFilePath: valid.decodedFilePath,
      encodedFilePath: valid.encodedFilePath,
      storageKey: `${valid.bucket}/${valid.decodedFilePath}`,
      storageFileName: valid.decodedFilePath.split('/').pop() || '',
      ext: extractLockedExtension(valid.decodedFilePath),
    };
  }

  return null;
}

/**
 * Validates and normalizes a user-entered evidence display name while strictly locking
 * the real storage extension (`lockedExt`). Prevents fake/double extensions and unsafe characters.
 */
export function sanitizeEvidenceDisplayName(
  rawInput: string,
  lockedExt: string
): { valid: true; finalName: string; stem: string } | { valid: false; error: string } {
  if (typeof rawInput !== 'string') {
    return { valid: false, error: 'Geçerli bir dosya adı giriniz.' };
  }
  if (FORBIDDEN_DISPLAY_NAME_CHARS.test(rawInput)) {
    return {
      valid: false,
      error: 'Dosya adı \\ / : * ? " < > | veya kontrol karakterleri içeremez.',
    };
  }

  let stem = rawInput.trim().replace(/\s+/g, ' ');
  const normalizedExt = lockedExt ? lockedExt.toLowerCase() : '';

  if (normalizedExt && stem.toLowerCase().endsWith(normalizedExt)) {
    stem = stem.slice(0, stem.length - normalizedExt.length).trim();
  }

  if (!stem || stem.length > 160) {
    return {
      valid: false,
      error: 'Dosya adı 1 ile 160 karakter arasında olmalıdır.',
    };
  }

  if (/^[._-]+$/.test(stem)) {
    return {
      valid: false,
      error: 'Dosya adı yalnızca nokta, alt çizgi veya tire karakterlerinden oluşamaz.',
    };
  }

  const lastDot = stem.lastIndexOf('.');
  if (lastDot > 0 && lastDot < stem.length - 1) {
    const trailingToken = stem.slice(lastDot + 1).toLowerCase();
    if (KNOWN_EXTENSIONS.has(trailingToken)) {
      return {
        valid: false,
        error: 'Dosya adına farklı bir dosya uzantısı eklenemez. Gerçek dosya uzantısı otomatik korunur.',
      };
    }
  }

  return {
    valid: true,
    stem,
    finalName: `${stem}${normalizedExt}`,
  };
}

/**
 * Single shared filename builder for Drive initial upload, rename, and export self-healing.
 * Never appends '.pdf' when the underlying storage path has no extension.
 */
export function buildDriveFileName(
  displayName: string | null | undefined,
  decodedFilePath: string
): string {
  const storageFileName = (decodedFilePath || '').split('/').pop() || '';
  const lockedExt = extractLockedExtension(decodedFilePath);

  const sanitizedRaw = typeof displayName === 'string'
    ? displayName
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    : '';

  let clean = sanitizedRaw || storageFileName || 'kanit';
  if (lockedExt && !clean.toLowerCase().endsWith(lockedExt.toLowerCase())) {
    clean += lockedExt;
  }
  return clean;
}

/**
 * Immutably updates ONLY `name` (and existing `dosya_adi`) for items matching `targetStorageKey`.
 * Preserves url, annotated_url, storagePath, bucket, evidence_no, evidence_id, size, etc.
 */
export function applyRenameToEvidenceArray(
  items: any[],
  targetStorageKey: string,
  newName: string,
  appOrigin?: string
): { updatedItems: any[]; matchedCount: number; oldNames: string[] } {
  if (!Array.isArray(items)) {
    return { updatedItems: [], matchedCount: 0, oldNames: [] };
  }

  let matchedCount = 0;
  const oldNames: string[] = [];

  const updatedItems = items.map(item => {
    const target = resolveItemStorageTarget(item, appOrigin);
    if (!target || target.storageKey !== targetStorageKey) {
      return item;
    }
    matchedCount++;
    const prevName =
      typeof item.name === 'string'
        ? item.name
        : typeof item.dosya_adi === 'string'
        ? item.dosya_adi
        : '';
    if (prevName && !oldNames.includes(prevName)) {
      oldNames.push(prevName);
    }
    return {
      ...item,
      name: newName,
      ...('dosya_adi' in item ? { dosya_adi: newName } : {}),
    };
  });

  return { updatedItems, matchedCount, oldNames };
}

export const RETRYABLE_PG_LOCK_CODES = new Set(['40P01', '55P03']);

/**
 * Retries a database write operation up to 2 times (max 3 total attempts)
 * ONLY when the returned Supabase/PostgREST error code is SQLSTATE 40P01 or 55P03.
 */
export async function executeWithLockRetry<T extends { error?: { code?: string } | null }>(
  operation: () => Promise<T>,
  delaysMs: number[] = [80, 200]
): Promise<T> {
  let attempt = 0;
  while (true) {
    const result = await operation();
    const errCode = result?.error?.code;
    if (!errCode || !RETRYABLE_PG_LOCK_CODES.has(errCode) || attempt >= delaysMs.length) {
      return result;
    }
    const baseDelay = delaysMs[attempt];
    const jitter = Math.floor(Math.random() * 25);
    attempt++;
    await new Promise(resolve => setTimeout(resolve, baseDelay + jitter));
  }
}

/**
 * Validates that a GET resync response matches the exact display name requested by the user.
 * Prevents stale DB names from being treated as a successful rename after a POST 409/500 or network drop.
 */
export function matchResyncedDisplayName(
  resyncPayload:
    | { success?: boolean; displayName?: string | null; storageKey?: string | null }
    | null
    | undefined,
  expectedFinalName: string
): { matched: true; displayName: string; storageKey: string } | { matched: false } {
  if (
    resyncPayload?.success === true &&
    typeof resyncPayload.displayName === 'string' &&
    typeof resyncPayload.storageKey === 'string' &&
    resyncPayload.storageKey.length > 0 &&
    resyncPayload.displayName === expectedFinalName
  ) {
    return {
      matched: true,
      displayName: resyncPayload.displayName,
      storageKey: resyncPayload.storageKey,
    };
  }
  return { matched: false };
}
