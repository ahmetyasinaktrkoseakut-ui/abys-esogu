import { google, drive_v3 } from 'googleapis';
import { Readable } from 'stream';
import { SupabaseClient } from '@supabase/supabase-js';
import { buildDriveFileName } from '@/lib/kanitAdlandirma';

export type PukoStageKey = 'planlama' | 'uygulama' | 'kontrol' | 'onlem' | 'odr';

export interface DriveSelfHealWarning {
  iaaKodu: string;
  stage: PukoStageKey;
  fileId: string;
  currentDriveName: string;
  expectedName: string;
  error: string;
}

export class DriveAmbiguousMatchError extends Error {
  public readonly iaaKodu: string;
  public readonly stage: PukoStageKey;
  public readonly reason: 'multiple_storage_key_matches' | 'multiple_legacy_name_matches';
  public readonly candidates: Array<{ id: string; name: string }>;

  constructor(params: {
    iaaKodu: string;
    stage: PukoStageKey;
    reason: 'multiple_storage_key_matches' | 'multiple_legacy_name_matches';
    candidates: Array<{ id: string; name: string }>;
  }) {
    const names = params.candidates.map(c => `${c.name} (${c.id})`).join(', ');
    super(
      `Google Drive klasöründe belirsiz eşleşme tespit edildi (${params.iaaKodu} / ${params.stage} — ${params.reason}): ${names}`
    );
    this.name = 'DriveAmbiguousMatchError';
    this.iaaKodu = params.iaaKodu;
    this.stage = params.stage;
    this.reason = params.reason;
    this.candidates = params.candidates;
  }
}

const STAGE_FOLDER_NAMES: Record<PukoStageKey, string> = {
  planlama: '1_Planlama',
  uygulama: '2_Uygulama',
  kontrol: '3_Kontrol',
  onlem: '4_Onlem_Alma',
  odr: '5_ODR_Kanitlari',
};

export function parseStorageUrl(rawUrl: string): { bucket: string; filePath: string } | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const clean = rawUrl.split('#')[0].split('?')[0].trim();
  const m1 = clean.match(/\/storage\/v1\/object\/(?:public|authenticated|sign)\/([^/]+)\/(.+)$/);
  if (m1) {
    return { bucket: m1[1], filePath: decodeURIComponent(m1[2]) };
  }
  const m2 = clean.match(/\/api\/storage\/([^/]+)\/(.+)$/);
  if (m2) {
    return { bucket: m2[1], filePath: decodeURIComponent(m2[2]) };
  }
  return null;
}

export function normalizeStorageKey(rawUrl: string): string | null {
  const parsed = parseStorageUrl(rawUrl);
  if (!parsed) return null;
  return `${parsed.bucket}/${parsed.filePath}`;
}

export function detectStageFromUrl(rawUrl: string, fallback: PukoStageKey = 'odr'): PukoStageKey {
  if (!rawUrl) return fallback;
  const lower = rawUrl.toLowerCase();
  if (lower.includes('_planlama_')) return 'planlama';
  if (lower.includes('_uygulama_')) return 'uygulama';
  if (lower.includes('_kontrol_')) return 'kontrol';
  if (lower.includes('_onlem_')) return 'onlem';
  return fallback;
}

function getDriveClient(): { drive: drive_v3.Drive; rootFolderId: string } {
  const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  const rootFolderId = process.env.GOOGLE_DRIVE_FOLDER_ID || '1UTm_ONdVoityeQ20pKM4-s7I1OrCZVro';

  if (!rawKey) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY sunucu ortam değişkeni tanımlı değil.');
  }

  let credentials: { client_email: string; private_key: string };
  try {
    const trimmed = rawKey.trim().replace(/^['"]|['"]$/g, '');
    if (trimmed.startsWith('{')) {
      credentials = JSON.parse(trimmed);
    } else {
      credentials = JSON.parse(Buffer.from(trimmed, 'base64').toString('utf8'));
    }
  } catch (err: any) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_KEY JSON ayrıştırma hatası: ' + err.message);
  }

  const auth = new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key.replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/drive'],
  });

  const drive = google.drive({ version: 'v3', auth });
  return { drive, rootFolderId };
}

interface DriveFolderFileEntry {
  id: string;
  name: string;
  size: number;
  storageKey?: string;
  displayNameVersion?: number;
}

export type DriveMatchResult =
  | { status: 'matched'; file: DriveFolderFileEntry; matchType: 'storage_key' | 'legacy_unique_name' }
  | { status: 'not_found' }
  | {
      status: 'ambiguous';
      reason: 'multiple_storage_key_matches' | 'multiple_legacy_name_matches';
      candidates: Array<{ id: string; name: string }>;
    };

export function findDriveEvidenceMatch(
  existingFiles: DriveFolderFileEntry[],
  storageKey: string,
  storageFileName: string
): DriveMatchResult {
  const nonEmpty = (existingFiles || []).filter(f => f.size > 0);

  const storageKeyMatches = nonEmpty.filter(f => f.storageKey === storageKey);
  if (storageKeyMatches.length === 1) {
    return { status: 'matched', file: storageKeyMatches[0], matchType: 'storage_key' };
  }
  if (storageKeyMatches.length > 1) {
    return {
      status: 'ambiguous',
      reason: 'multiple_storage_key_matches',
      candidates: storageKeyMatches.map(f => ({ id: f.id, name: f.name })),
    };
  }

  const normalizedBasename = (storageFileName || '').trim().toLowerCase();
  if (normalizedBasename) {
    const legacyMatches = nonEmpty.filter(
      f => !f.storageKey && f.name.trim().toLowerCase() === normalizedBasename
    );
    if (legacyMatches.length === 1) {
      return { status: 'matched', file: legacyMatches[0], matchType: 'legacy_unique_name' };
    }
    if (legacyMatches.length > 1) {
      return {
        status: 'ambiguous',
        reason: 'multiple_legacy_name_matches',
        candidates: legacyMatches.map(f => ({ id: f.id, name: f.name })),
      };
    }
  }

  return { status: 'not_found' };
}

export class UniPukoDriveManager {
  private drive: drive_v3.Drive;
  private rootFolderId: string;
  private supabaseAdmin: SupabaseClient;
  private folderCache = new Map<string, string>(); // parentId::folderName -> folderId
  private fileInFolderCache = new Map<string, DriveFolderFileEntry[]>(); // folderId -> files
  private resolvedUrlCache = new Map<string, string>(); // stage::storageKey -> driveFileUrl
  private rootOwnerEmail: string | null = null;
  private rootOwnerPermissionId: string | null = null;
  public warnings: DriveSelfHealWarning[] = [];

  constructor(supabaseAdmin: SupabaseClient, injectedDrive?: drive_v3.Drive, injectedRootFolderId?: string) {
    if (injectedDrive) {
      this.drive = injectedDrive;
      this.rootFolderId = injectedRootFolderId || process.env.GOOGLE_DRIVE_FOLDER_ID || '1UTm_ONdVoityeQ20pKM4-s7I1OrCZVro';
    } else {
      const { drive, rootFolderId } = getDriveClient();
      this.drive = drive;
      this.rootFolderId = injectedRootFolderId || rootFolderId;
    }
    this.supabaseAdmin = supabaseAdmin;
  }

  private async ensureRootOwnerInfo(): Promise<{ email: string | null; permissionId: string | null }> {
    if (this.rootOwnerPermissionId || this.rootOwnerEmail) {
      return { email: this.rootOwnerEmail, permissionId: this.rootOwnerPermissionId };
    }
    const rootMeta = await this.drive.files.get({
      fileId: this.rootFolderId,
      fields: 'owners(emailAddress, permissionId)',
      supportsAllDrives: true,
    });
    const owner = rootMeta.data.owners?.[0];
    this.rootOwnerEmail = owner?.emailAddress || null;
    this.rootOwnerPermissionId = owner?.permissionId || null;
    return { email: this.rootOwnerEmail, permissionId: this.rootOwnerPermissionId };
  }

  private async findFolder(
    parentId: string,
    folderName: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    const cacheKey = `${parentId}::${folderName}`;
    const cached = this.folderCache.get(cacheKey);
    if (cached) return cached;

    const escapedName = folderName.replace(/'/g, "\\'");
    const listRes = await this.drive.files.list(
      {
        q: `'${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and name = '${escapedName}' and trashed = false`,
        fields: 'files(id, name)',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      },
      signal ? { signal } : undefined
    );

    if (listRes.data.files && listRes.data.files.length > 0 && listRes.data.files[0].id) {
      const existingId = listRes.data.files[0].id;
      this.folderCache.set(cacheKey, existingId);
      return existingId;
    }

    return null;
  }

  private async ensureFolder(parentId: string, folderName: string): Promise<string> {
    const existingId = await this.findFolder(parentId, folderName);
    if (existingId) return existingId;

    const cacheKey = `${parentId}::${folderName}`;
    const createRes = await this.drive.files.create({
      requestBody: {
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      },
      fields: 'id',
      supportsAllDrives: true,
    });

    if (!createRes.data.id) {
      throw new Error(`Google Drive üzerinde klasör oluşturulamadı: ${folderName}`);
    }

    const newId = createRes.data.id;
    this.folderCache.set(cacheKey, newId);
    return newId;
  }

  private async getFilesInFolder(folderId: string, signal?: AbortSignal): Promise<DriveFolderFileEntry[]> {
    if (this.fileInFolderCache.has(folderId)) {
      return this.fileInFolderCache.get(folderId)!;
    }

    const entries: DriveFolderFileEntry[] = [];
    let pageToken: string | undefined = undefined;

    do {
      const listRes: { data: drive_v3.Schema$FileList } = await this.drive.files.list(
        {
          q: `'${folderId}' in parents and mimeType != 'application/vnd.google-apps.folder' and trashed = false`,
          fields: 'nextPageToken, files(id, name, size, appProperties)',
          pageSize: 500,
          pageToken,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        },
        signal ? { signal } : undefined
      );

      for (const f of listRes.data.files || []) {
        if (f.id && f.name) {
          const rawVer = f.appProperties?.displayNameVersion;
          const parsedVer = rawVer && /^\d+$/.test(String(rawVer)) ? Number(rawVer) : undefined;
          entries.push({
            id: f.id,
            name: f.name.trim(),
            size: Number(f.size || 0),
            storageKey: f.appProperties?.storageKey,
            displayNameVersion: parsedVer,
          });
        }
      }

      pageToken = listRes.data.nextPageToken || undefined;
    } while (pageToken);

    this.fileInFolderCache.set(folderId, entries);
    return entries;
  }

  public async resolveEvidenceDriveUrl(params: {
    rawUrl: string;
    displayName: string;
    iaaKodu: string;
    stage: PukoStageKey;
    expectedVersion?: number;
  }): Promise<string> {
    const { rawUrl, displayName, iaaKodu, stage, expectedVersion } = params;
    if (!rawUrl || !rawUrl.trim()) {
      throw new Error(`Kanıt URL adresi boş (${iaaKodu} - ${displayName || 'İsimsiz Kanıt'}).`);
    }

    const normalizedUrl = rawUrl.split('#')[0].split('?')[0].trim();
    const parsed = parseStorageUrl(normalizedUrl);
    if (!parsed) {
      throw new Error(`Geçersiz depolama kanıt adresi (${iaaKodu} - ${displayName}): ${rawUrl}`);
    }

    const storageKey = `${parsed.bucket}/${parsed.filePath}`;
    const cacheKey = `${iaaKodu.trim()}::${stage}::${storageKey}`;
    if (this.resolvedUrlCache.has(cacheKey)) {
      return this.resolvedUrlCache.get(cacheKey)!;
    }

    const criterionFolderId = await this.ensureFolder(this.rootFolderId, iaaKodu.trim());
    const stageFolderName = STAGE_FOLDER_NAMES[stage] || STAGE_FOLDER_NAMES.odr;
    const stageFolderId = await this.ensureFolder(criterionFolderId, stageFolderName);

    const storageFileName = parsed.filePath.split('/').pop() || '';
    const cleanFileName = buildDriveFileName(displayName, parsed.filePath);

    // 1. Check if this exact file already exists (with non-zero size) in the stage folder on Google Drive
    const existingFiles = await this.getFilesInFolder(stageFolderId);
    const matchResult = findDriveEvidenceMatch(existingFiles, storageKey, storageFileName);

    if (matchResult.status === 'ambiguous') {
      throw new DriveAmbiguousMatchError({
        iaaKodu: iaaKodu.trim(),
        stage,
        reason: matchResult.reason,
        candidates: matchResult.candidates,
      });
    }

    if (matchResult.status === 'matched') {
      const matchedExisting = matchResult.file;
      const needsNameHeal = matchedExisting.name !== cleanFileName;
      const needsKeyHeal = matchedExisting.storageKey !== storageKey;
      const needsVerHeal = Boolean(
        expectedVersion && (matchedExisting.displayNameVersion || 0) < expectedVersion
      );

      if (needsNameHeal || needsKeyHeal || needsVerHeal) {
        try {
          const nextAppProps: Record<string, string> = {
            storageKey,
            ...(expectedVersion
              ? { displayNameVersion: String(expectedVersion) }
              : matchedExisting.displayNameVersion
              ? { displayNameVersion: String(matchedExisting.displayNameVersion) }
              : {}),
          };
          await this.drive.files.update({
            fileId: matchedExisting.id,
            requestBody: {
              name: cleanFileName,
              appProperties: nextAppProps,
            },
            fields: 'id, name, appProperties',
            supportsAllDrives: true,
          });
          matchedExisting.name = cleanFileName;
          matchedExisting.storageKey = storageKey;
          if (expectedVersion) {
            matchedExisting.displayNameVersion = expectedVersion;
          }
        } catch (healErr: any) {
          console.warn('Drive export self-healing warning:', {
            iaaKodu,
            stage,
            fileId: matchedExisting.id,
            error: healErr?.message,
          });
          this.warnings.push({
            iaaKodu: iaaKodu.trim(),
            stage,
            fileId: matchedExisting.id,
            currentDriveName: matchedExisting.name,
            expectedName: cleanFileName,
            error: healErr?.message || 'Drive dosya adı senkronize edilemedi.',
          });
        }
      }

      const fileLink = `https://drive.google.com/file/d/${matchedExisting.id}/view?usp=sharing`;
      this.resolvedUrlCache.set(cacheKey, fileLink);
      return fileLink;
    }

    // 2. Download binary file from Supabase Storage (read-only)
    const { data: blob, error: dlErr } = await this.supabaseAdmin.storage
      .from(parsed.bucket)
      .download(parsed.filePath);

    if (dlErr || !blob) {
      throw new Error(
        `Supabase depolama alanından kanıt dosyası indirilemedi (${storageKey}): ${dlErr?.message || 'Dosya bulunamadı'}`
      );
    }

    const arrayBuffer = await blob.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (buffer.length === 0) {
      throw new Error(`Supabase depolama alanından indirilen kanıt dosyası boş (${storageKey}).`);
    }

    const mimeType = blob.type || 'application/pdf';

    // 3. Upload file to Google Drive:
    // Step 3a: Create 0-byte metadata entry in the target stage folder with appProperties.storageKey
    const createRes = await this.drive.files.create({
      requestBody: {
        name: cleanFileName,
        mimeType,
        parents: [stageFolderId],
        appProperties: {
          storageKey,
          ...(expectedVersion ? { displayNameVersion: String(expectedVersion) } : {}),
        },
      },
      fields: 'id, permissions(id, emailAddress, role)',
      supportsAllDrives: true,
    });

    const createdFileId = createRes.data.id;
    if (!createdFileId) {
      throw new Error(`Google Drive üzerinde kanıt dosyası kaydı oluşturulamadı (${cleanFileName}).`);
    }

    // Step 3b: Transfer ownership of the entry to the Drive folder owner so binary content uses owner's Drive quota
    const { email: ownerEmail, permissionId: ownerPermId } = await this.ensureRootOwnerInfo();
    const filePerms = createRes.data.permissions || [];
    const targetOwnerPerm = filePerms.find(
      p =>
        (ownerPermId && p.id === ownerPermId) ||
        (ownerEmail && p.emailAddress?.toLowerCase() === ownerEmail.toLowerCase()) ||
        (p.role === 'writer' && p.id !== 'anyoneWithLink')
    );

    if (!targetOwnerPerm?.id) {
      throw new Error(`Google Drive klasör sahibi yetkisi bulunamadı (${cleanFileName}).`);
    }

    await this.drive.permissions.update({
      fileId: createdFileId,
      permissionId: targetOwnerPerm.id,
      transferOwnership: true,
      requestBody: {
        role: 'owner',
      },
      supportsAllDrives: true,
    });

    // Step 3c: Upload binary content into the Drive file
    const updateRes = await this.drive.files.update({
      fileId: createdFileId,
      media: {
        mimeType,
        body: Readable.from([buffer]),
      },
      fields: 'id, size',
      supportsAllDrives: true,
    });

    const finalId = updateRes.data.id;
    const finalSize = Number(updateRes.data.size || 0);
    if (!finalId || finalSize === 0) {
      throw new Error(`Google Drive kanıt dosyası içeriği yüklenemedi (${cleanFileName}).`);
    }

    existingFiles.push({
      id: finalId,
      name: cleanFileName,
      size: finalSize,
      storageKey,
      displayNameVersion: expectedVersion,
    });

    const fileLink = `https://drive.google.com/file/d/${finalId}/view?usp=sharing`;
    this.resolvedUrlCache.set(cacheKey, fileLink);
    return fileLink;
  }

  /**
   * Renames an already-uploaded Drive file within `<rootFolderId>/<iaaKodu>/<stageFolder>`
   * without altering fileId, binary content, parents, or permissions.
   * Never creates empty folders when the criterion/stage has not been exported yet.
   */
  public async renameEvidenceInDrive(params: {
    iaaKodu: string;
    storageKey: string;
    decodedFilePath: string;
    newDisplayName: string;
    expectedVersion?: number;
    signal?: AbortSignal;
  }): Promise<{
    status: 'updated' | 'not_in_drive' | 'ambiguous' | 'skipped_stale';
    updatedCount: number;
    candidates?: Array<{ id: string; name: string }>;
  }> {
    const { iaaKodu, storageKey, decodedFilePath, newDisplayName, expectedVersion, signal } = params;
    const criterionFolderId = await this.findFolder(this.rootFolderId, iaaKodu.trim(), signal);
    if (!criterionFolderId) {
      return { status: 'not_in_drive', updatedCount: 0 };
    }

    const storageFileName = (decodedFilePath || '').split('/').pop() || '';
    const cleanFileName = buildDriveFileName(newDisplayName, decodedFilePath);

    const matchedEntries: DriveFolderFileEntry[] = [];
    for (const stageFolderName of Object.values(STAGE_FOLDER_NAMES)) {
      const stageFolderId = await this.findFolder(criterionFolderId, stageFolderName, signal);
      if (!stageFolderId) continue;

      const files = await this.getFilesInFolder(stageFolderId, signal);
      const match = findDriveEvidenceMatch(files, storageKey, storageFileName);
      if (match.status === 'ambiguous') {
        return { status: 'ambiguous', updatedCount: 0, candidates: match.candidates };
      }
      if (match.status === 'matched') {
        matchedEntries.push(match.file);
      }
    }

    if (matchedEntries.length === 0) {
      return { status: 'not_in_drive', updatedCount: 0 };
    }

    let updatedCount = 0;
    let skippedStale = false;

    for (const file of matchedEntries) {
      const curVer = file.displayNameVersion || 0;
      if (expectedVersion && curVer > expectedVersion) {
        skippedStale = true;
        continue;
      }
      if (
        file.name === cleanFileName &&
        file.storageKey === storageKey &&
        (!expectedVersion || curVer >= expectedVersion)
      ) {
        continue;
      }

      await this.drive.files.update(
        {
          fileId: file.id,
          requestBody: {
            name: cleanFileName,
            appProperties: {
              storageKey,
              ...(expectedVersion
                ? { displayNameVersion: String(expectedVersion) }
                : file.displayNameVersion
                ? { displayNameVersion: String(file.displayNameVersion) }
                : {}),
            },
          },
          fields: 'id, name, appProperties',
          supportsAllDrives: true,
        },
        signal ? { signal } : undefined
      );

      file.name = cleanFileName;
      file.storageKey = storageKey;
      if (expectedVersion) {
        file.displayNameVersion = expectedVersion;
      }
      updatedCount++;
    }

    if (updatedCount === 0 && skippedStale) {
      return { status: 'skipped_stale', updatedCount: 0 };
    }

    return { status: 'updated', updatedCount };
  }
}
