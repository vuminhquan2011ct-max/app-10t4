/**
 * Shared Google Drive (`K8T4_app`) Class Gallery & File Repository service.
 *
 * - Heavy binaries live in Google Drive folder `K8T4_app`.
 * - Lightweight metadata syncs via Supabase `public.class_photos` in 1 single RTT
 *   (with cached schema capability detection so legacy 10-column tables never waste
 *   a failing `PGRST204` POST) and propagates across devices in <300ms via
 *   Supabase Realtime Broadcast + `postgres_changes` + foreground polling.
 * - Instant stale-while-revalidate memory + AsyncStorage cache eliminates mount spinners.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';

import {
  DRIVE_CONFIG,
  buildDriveDownloadUrl,
  buildDriveFallbackThumbnailUrl,
  buildDriveThumbnailUrl,
  buildDriveViewUrl,
  deleteFileFromDrive,
  detectDriveMediaKind,
  evictLocalPreviewUri,
  extractDriveFileId,
  extractDriveFileIdFromUrl,
  formatFallbackUploaderName,
  getLocalPreviewUri,
  parseUploaderMetadata,
  revokeAllLocalPreviewUris,
  revokeLocalPreviewUri,
  type DeleteDriveFileParams,
  type DeleteDriveFileResult,
  type DriveMediaKind,
  type DriveUploaderRole,
  type UploadedDriveFile,
} from '@/lib/drive';
import { reportNonFatal } from '@/lib/logger';
import {
  broadcastLocalTabMessage,
  emitLiveBroadcast,
  getRealtimeClientId,
  isRealtimeTabLeader,
  subscribeLiveBroadcast,
  subscribeLocalTabMessage,
  subscribeTabLeadership,
  type LiveBroadcastEvent,
} from '@/lib/realtime-bus';
import {
  computeJitteredBackoffMs,
  isSupabaseConfigured,
  supabase,
  supabaseCircuitBreaker,
} from '@/lib/supabase';
import { createDebouncedStorageWriter } from '@/store/persist';

const CACHE_KEY = 'class10t4:drive-gallery:v2';
const META_MAP_KEY = 'class10t4:drive-file-meta:v1';
const SCHEMA_MODE_KEY = 'class10t4:drive-gallery-schema:v2';

/** Exact 10 columns of the legacy `public.class_photos` table (no wildcard `select('*')`). */
const LEGACY10_SELECT_COLUMNS =
  'id, uploader_name, caption, drive_file_id, image_url, file_name, mime_type, item_type, drive_url, created_at';
/** 11-column projection preserving `uploader_uid` on `20261127` DBs without extended metadata columns. */
const LEGACY11_SELECT_COLUMNS = `${LEGACY10_SELECT_COLUMNS}, uploader_uid`;
/** Extended 16-column projection when optional metadata columns exist in `public.class_photos`. */
const EXTENDED_SELECT_COLUMNS =
  `${LEGACY11_SELECT_COLUMNS}, uploader_role, uploader_subject, file_size, category, drive_folder_name`;

type ClassPhotosSchemaMode = 'extended' | 'legacy11' | 'legacy10';

export type DriveMediaCategory = 'class_photo' | 'lecture' | 'homework' | 'media' | 'other';

/** Canonical caption tag marking the class's single official Timetable photo. */
export const TIMETABLE_PHOTO_TAG = '[TKB]';

/** Returns `true` when a Drive gallery item represents the class Timetable image. */
export function isTimetablePhotoItem(
  item: Pick<DriveMediaItem, 'itemType' | 'caption' | 'category'>,
): boolean {
  if (item.itemType !== 'photo') return false;
  const caption = item.caption?.trim() ?? '';
  return /\[tkb\]/i.test(caption) || String(item.category).trim().toLowerCase() === 'timetable';
}

/** Strips reserved `[TKB]` timetable tags from non-officer gallery captions. */
export function stripTimetableTag(caption: string): string {
  return caption.replace(/\[tkb\]/gi, '').replace(/\s{2,}/g, ' ').trim();
}

export const DRIVE_MEDIA_CATEGORY_LIST: DriveMediaCategory[] = [
  'class_photo',
  'lecture',
  'homework',
  'media',
  'other',
];

export const DRIVE_MEDIA_CATEGORIES: Record<
  DriveMediaCategory,
  {
    label: string;
    icon:
      | 'images-outline'
      | 'book-outline'
      | 'document-attach-outline'
      | 'videocam-outline'
      | 'folder-outline';
    color: 'accent' | 'success' | 'warning' | 'purple' | 'danger';
    soft: 'accentSoft' | 'successSoft' | 'warningSoft' | 'purpleSoft' | 'dangerSoft';
  }
> = {
  class_photo: {
    label: 'Ảnh lớp',
    icon: 'images-outline',
    color: 'accent',
    soft: 'accentSoft',
  },
  lecture: {
    label: 'Bài giảng / Đề cương',
    icon: 'book-outline',
    color: 'success',
    soft: 'successSoft',
  },
  homework: {
    label: 'Bài tập / Bài nộp',
    icon: 'document-attach-outline',
    color: 'warning',
    soft: 'warningSoft',
  },
  media: {
    label: 'Video / Kỷ yếu',
    icon: 'videocam-outline',
    color: 'purple',
    soft: 'purpleSoft',
  },
  other: {
    label: 'Tài liệu khác',
    icon: 'folder-outline',
    color: 'danger',
    soft: 'dangerSoft',
  },
};

export interface DriveMediaItem {
  id: string;
  uploaderUid?: string | null;
  uploaderName: string;
  uploaderRole: DriveUploaderRole;
  uploaderSubject: string | null;
  caption: string;
  driveFileId: string;
  imageUrl: string;
  fallbackImageUrl?: string | null;
  localPreviewUri?: string | null;
  driveUrl: string;
  downloadUrl: string;
  fileName: string;
  itemType: DriveMediaKind;
  mimeType: string;
  sizeBytes: number;
  category: DriveMediaCategory;
  folderName: string;
  createdAt: string;
  localOnly?: boolean;
  /** True while the file is still uploading to Drive / Supabase (optimistic UI). */
  pending?: boolean;
  /** Temporary client ID matching `PendingUploadPreview.tempId`. */
  tempId?: string;
}

type RawSupabaseRow = {
  id?: string | number;
  uploader_uid?: string | null;
  uploader_name?: string | null;
  uploader_role?: string | null;
  uploader_subject?: string | null;
  caption?: string | null;
  drive_file_id?: string | null;
  image_url?: string | null;
  file_name?: string | null;
  item_type?: string | null;
  drive_url?: string | null;
  file_size?: number | null;
  mime_type?: string | null;
  category?: string | null;
  drive_folder_name?: string | null;
  created_at?: string | null;
};

type LocalFileMeta = {
  sizeBytes?: number;
  mimeType?: string;
  category?: DriveMediaCategory;
  uploaderRole?: DriveUploaderRole;
  uploaderSubject?: string | null;
};

/* ---------- In-memory Stale-While-Revalidate Cache & Pub/Sub Bus ---------- */

let memoryItemsCache: DriveMediaItem[] | null = null;
let memoryMetaMap: Record<string, LocalFileMeta> | null = null;
let cachedSchemaMode: ClassPhotosSchemaMode | null = null;

/** Tracks Drive file IDs uploaded during this session so the uploader can always delete them immediately. */
const sessionUploadedDriveIds = new Set<string>();
/** Tracks in-flight/recent deletions (15s) so concurrent polls cannot resurrect a just-deleted item. */
const recentlyDeletedDriveIds = new Map<string, number>();
const recentlyDeletedRowIds = new Map<string, number>();
const RECENT_DELETE_TTL_MS = 15_000;

function pruneRecentDeletes(): void {
  const now = Date.now();
  for (const [k, ts] of recentlyDeletedDriveIds.entries()) {
    if (now - ts > RECENT_DELETE_TTL_MS) recentlyDeletedDriveIds.delete(k);
  }
  for (const [k, ts] of recentlyDeletedRowIds.entries()) {
    if (now - ts > RECENT_DELETE_TTL_MS) recentlyDeletedRowIds.delete(k);
  }
}

function isRecentlyDeletedItem(item: { id?: string | null; driveFileId?: string | null }): boolean {
  pruneRecentDeletes();
  const rowId = item.id?.trim();
  const drvId = item.driveFileId?.trim();
  if (rowId && recentlyDeletedRowIds.has(rowId)) return true;
  if (drvId && recentlyDeletedDriveIds.has(drvId)) return true;
  return false;
}

function recordDeletedTargets(rowId?: string | null, driveFileId?: string | null): void {
  const now = Date.now();
  const cleanRow = rowId?.trim();
  const cleanDrive = driveFileId?.trim();
  if (cleanRow) recentlyDeletedRowIds.set(cleanRow, now);
  if (cleanDrive) {
    recentlyDeletedDriveIds.set(cleanDrive, now);
    sessionUploadedDriveIds.delete(cleanDrive);
    evictLocalPreviewUri(cleanDrive);
    void removeLocalMetaEntry(cleanDrive);
  }
}

export function isSessionUploadedDriveFile(driveFileId?: string | null): boolean {
  const clean = driveFileId?.trim();
  if (!clean) return false;
  return sessionUploadedDriveIds.has(clean);
}

/**
 * Single source of truth for UI Delete visibility aligned strictly with `drive-proxy`
 * and `public.class_photos` RLS (`teacher`, explicit `editor` role, verified `uploaderUid`
 * owner, current-session uploader, or unsynced local-only item without Drive ID).
 *
 * Regular student officers (tổ trưởng, cờ đỏ, ...) CANNOT delete classmates' or legacy
 * unowned photos — only GVCN (`teacher`), explicit `editor`, or the original uploader can.
 * NEVER falls back to matching `uploaderName` display text for non-moderators.
 */
export function canDeleteDriveMediaItem(
  item: Pick<DriveMediaItem, 'pending' | 'uploaderUid' | 'driveFileId' | 'localOnly'>,
  actor: {
    isTeacher?: boolean;
    isOfficer?: boolean;
    memberRole?: string | null;
    authUserId?: string | null;
  },
): boolean {
  if (item.pending) return false;
  const canModeratePhotos = Boolean(actor.isTeacher || actor.memberRole === 'editor');
  if (canModeratePhotos) return true;
  const itemUid = item.uploaderUid?.trim();
  const actorUid = actor.authUserId?.trim();
  if (itemUid && actorUid && itemUid === actorUid) return true;
  if (isSessionUploadedDriveFile(item.driveFileId)) return true;
  return Boolean(item.localOnly) && !item.driveFileId?.trim();
}

type GalleryListener = (items: DriveMediaItem[]) => void;
const galleryListeners = new Set<GalleryListener>();

function emitGalleryUpdate(items: DriveMediaItem[]): void {
  memoryItemsCache = items;
  for (const listener of galleryListeners) {
    try {
      listener(items);
    } catch {
      // Never let one subscriber break others
    }
  }
}

/** Subscribe to instant in-app gallery updates across all mounted screens & Home strip. */
export function subscribeDriveGallery(listener: GalleryListener): () => void {
  galleryListeners.add(listener);
  return () => {
    galleryListeners.delete(listener);
  };
}

/** Synchronous accessor for instant zero-spinner initial renders. */
export function getMemoryDriveMediaItems(): DriveMediaItem[] {
  return memoryItemsCache ?? [];
}

async function loadSchemaMode(): Promise<ClassPhotosSchemaMode | null> {
  if (cachedSchemaMode) return cachedSchemaMode;
  try {
    const raw = await AsyncStorage.getItem(SCHEMA_MODE_KEY);
    if (raw === 'extended' || raw === 'legacy11' || raw === 'legacy10') {
      cachedSchemaMode = raw;
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

async function persistSchemaMode(mode: ClassPhotosSchemaMode): Promise<void> {
  if (cachedSchemaMode === mode) return;
  cachedSchemaMode = mode;
  try {
    await AsyncStorage.setItem(SCHEMA_MODE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

async function loadLocalMetaMap(): Promise<Record<string, LocalFileMeta>> {
  if (memoryMetaMap) return memoryMetaMap;
  try {
    const raw = await AsyncStorage.getItem(META_MAP_KEY);
    if (!raw) {
      memoryMetaMap = {};
      return memoryMetaMap;
    }
    const parsed = JSON.parse(raw) as Record<string, LocalFileMeta> | null;
    memoryMetaMap = parsed && typeof parsed === 'object' ? parsed : {};
    return memoryMetaMap;
  } catch {
    return {};
  }
}

async function saveLocalMetaEntries(entries: Record<string, LocalFileMeta>): Promise<void> {
  try {
    const existing = await loadLocalMetaMap();
    const merged = { ...existing, ...entries };
    memoryMetaMap = merged;
    await AsyncStorage.setItem(META_MAP_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage quota errors
  }
}

async function removeLocalMetaEntry(driveFileId: string): Promise<void> {
  const clean = driveFileId.trim();
  if (!clean) return;
  try {
    const existing = await loadLocalMetaMap();
    if (!(clean in existing)) return;
    const next = { ...existing };
    delete next[clean];
    memoryMetaMap = next;
    await AsyncStorage.setItem(META_MAP_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

function hydrateItemUrls(item: DriveMediaItem): DriveMediaItem {
  const driveFileId =
    item.driveFileId?.trim() ||
    extractDriveFileId(item.driveUrl ?? '') ||
    extractDriveFileId(item.imageUrl ?? '') ||
    '';
  const localPreview = driveFileId ? getLocalPreviewUri(driveFileId) : item.localPreviewUri ?? null;
  if (item.itemType === 'photo' && driveFileId) {
    return {
      ...item,
      driveFileId,
      imageUrl: buildDriveThumbnailUrl(driveFileId, 800),
      fallbackImageUrl: buildDriveFallbackThumbnailUrl(driveFileId, 800),
      localPreviewUri: localPreview || item.localPreviewUri || null,
    };
  }
  return {
    ...item,
    driveFileId,
    localPreviewUri: localPreview || item.localPreviewUri || null,
  };
}

/** Stale-while-revalidate instant cache loader (memory first, then AsyncStorage). */
export async function getCachedDriveMediaItems(): Promise<DriveMediaItem[]> {
  if (memoryItemsCache !== null) return memoryItemsCache;
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (!raw) {
      memoryItemsCache = [];
      return [];
    }
    const parsed = JSON.parse(raw) as DriveMediaItem[] | null;
    const list = Array.isArray(parsed) ? parsed.map(hydrateItemUrls) : [];
    memoryItemsCache = list;
    return list;
  } catch {
    return [];
  }
}

const galleryCacheWriter = createDebouncedStorageWriter<DriveMediaItem[]>({
  key: CACHE_KEY,
  delayMs: 350,
  maxWaitMs: 1_500,
  serialize: (items) => {
    const serializable = items.map(
      ({ localPreviewUri: _lp, pending: _p, tempId: _t, ...rest }) => rest,
    );
    return JSON.stringify(serializable);
  },
  onQuotaExceeded: (items) => items.slice(0, 100),
});

async function saveCachedItems(items: DriveMediaItem[], immediate = false): Promise<void> {
  const clean = items.filter((item) => !item.pending).slice(0, 300);
  emitGalleryUpdate(clean);
  if (immediate) {
    await galleryCacheWriter.writeNow(clean);
  } else {
    galleryCacheWriter.schedule(clean);
  }
}

function isValidCategory(val: unknown): val is DriveMediaCategory {
  return (
    val === 'class_photo' ||
    val === 'lecture' ||
    val === 'homework' ||
    val === 'media' ||
    val === 'other'
  );
}

function mergeItemLists(incoming: DriveMediaItem[], existing: DriveMediaItem[]): DriveMediaItem[] {
  const byKey = new Map<string, DriveMediaItem>();

  const put = (item: DriveMediaItem, preferOverwrite: boolean) => {
    const key = item.driveFileId ? `drv:${item.driveFileId}` : `id:${item.id}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, item);
      return;
    }
    if (preferOverwrite) {
      byKey.set(key, {
        ...prev,
        ...item,
        uploaderUid: item.uploaderUid || prev.uploaderUid || null,
        localPreviewUri: item.localPreviewUri || prev.localPreviewUri || null,
        sizeBytes: item.sizeBytes > 0 ? item.sizeBytes : prev.sizeBytes,
        localOnly: Boolean(item.localOnly && prev.localOnly),
      });
    }
  };

  for (const item of existing) put(item, false);
  for (const item of incoming) put(item, true);

  return Array.from(byKey.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function normalizeRow(
  row: RawSupabaseRow,
  metaMap: Record<string, LocalFileMeta>,
): DriveMediaItem {
  const driveFileId =
    row.drive_file_id?.trim() ||
    extractDriveFileId(row.drive_url ?? '') ||
    extractDriveFileId(row.image_url ?? '') ||
    '';
  const localMeta = driveFileId ? metaMap[driveFileId] : undefined;
  const fileName =
    row.file_name?.trim() || (row.item_type === 'document' ? 'Tài liệu lớp' : 'Ảnh lớp 10T4');
  const mimeType = row.mime_type?.trim() || localMeta?.mimeType || '';

  let itemType: DriveMediaKind;
  if (row.item_type === 'photo' || row.item_type === 'video' || row.item_type === 'document') {
    itemType = row.item_type;
  } else {
    itemType = detectDriveMediaKind(fileName, mimeType);
  }

  const parsedUploader = parseUploaderMetadata(
    row.uploader_name ?? 'Thành viên 10T4',
    row.uploader_role ?? localMeta?.uploaderRole,
    row.uploader_subject ?? localMeta?.uploaderSubject,
  );

  const driveUrl =
    row.drive_url?.trim() || (driveFileId ? buildDriveViewUrl(driveFileId) : row.image_url ?? '');
  const imageUrl =
    itemType === 'photo'
      ? driveFileId
        ? buildDriveThumbnailUrl(driveFileId, 800)
        : row.image_url?.trim() || driveUrl
      : row.image_url?.trim() || driveUrl;
  const fallbackImageUrl =
    itemType === 'photo' && driveFileId ? buildDriveFallbackThumbnailUrl(driveFileId, 800) : null;
  const localPreviewUri = driveFileId ? getLocalPreviewUri(driveFileId) : null;

  const rawCategory = row.category ?? localMeta?.category;
  const category: DriveMediaCategory = isValidCategory(rawCategory)
    ? rawCategory
    : itemType === 'photo'
      ? 'class_photo'
      : itemType === 'video'
        ? 'media'
        : 'lecture';

  const sizeBytes =
    typeof row.file_size === 'number' && Number.isFinite(row.file_size) && row.file_size > 0
      ? row.file_size
      : localMeta?.sizeBytes ?? 0;

  return {
    id: String(row.id ?? `drv_${driveFileId || Date.now()}`),
    uploaderUid: row.uploader_uid?.trim() || null,
    uploaderName: parsedUploader.displayName,
    uploaderRole: parsedUploader.role,
    uploaderSubject: parsedUploader.subject,
    caption: row.caption?.trim() || '',
    driveFileId,
    imageUrl,
    fallbackImageUrl,
    localPreviewUri,
    driveUrl,
    downloadUrl: driveFileId ? buildDriveDownloadUrl(driveFileId) : driveUrl,
    fileName,
    itemType,
    mimeType,
    sizeBytes,
    category,
    folderName: row.drive_folder_name?.trim() || DRIVE_CONFIG.folderName,
    createdAt: row.created_at || new Date().toISOString(),
  };
}

function normalizeBroadcastItem(
  raw: Record<string, unknown>,
  metaMap: Record<string, LocalFileMeta>,
): DriveMediaItem | null {
  if (!raw || typeof raw !== 'object') return null;

  // Already a camelCase DriveMediaItem from broadcast
  if (typeof raw.driveFileId === 'string' || typeof raw.imageUrl === 'string') {
    const driveFileId =
      (typeof raw.driveFileId === 'string' ? raw.driveFileId.trim() : '') ||
      extractDriveFileId(typeof raw.driveUrl === 'string' ? raw.driveUrl : '') ||
      extractDriveFileId(typeof raw.imageUrl === 'string' ? raw.imageUrl : '') ||
      '';
    const fileName =
      typeof raw.fileName === 'string' && raw.fileName.trim() ? raw.fileName.trim() : 'Ảnh lớp 10T4';
    const mimeType = typeof raw.mimeType === 'string' ? raw.mimeType : '';
    const itemType: DriveMediaKind =
      raw.itemType === 'photo' || raw.itemType === 'video' || raw.itemType === 'document'
        ? raw.itemType
        : detectDriveMediaKind(fileName, mimeType);
    const parsedUploader = parseUploaderMetadata(
      typeof raw.uploaderName === 'string' ? raw.uploaderName : 'Thành viên 10T4',
      typeof raw.uploaderRole === 'string' ? raw.uploaderRole : undefined,
      typeof raw.uploaderSubject === 'string' ? raw.uploaderSubject : undefined,
    );
    const driveUrl =
      (typeof raw.driveUrl === 'string' && raw.driveUrl.trim()) ||
      (driveFileId ? buildDriveViewUrl(driveFileId) : '');
    const imageUrl =
      itemType === 'photo' && driveFileId
        ? buildDriveThumbnailUrl(driveFileId, 800)
        : (typeof raw.imageUrl === 'string' && raw.imageUrl.trim()) || driveUrl;
    const category: DriveMediaCategory = isValidCategory(raw.category)
      ? raw.category
      : itemType === 'photo'
        ? 'class_photo'
        : itemType === 'video'
          ? 'media'
          : 'lecture';

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : `bcast_${driveFileId || Date.now()}`,
      uploaderUid:
        typeof raw.uploaderUid === 'string' && raw.uploaderUid.trim()
          ? raw.uploaderUid.trim()
          : null,
      uploaderName: parsedUploader.displayName,
      uploaderRole: parsedUploader.role,
      uploaderSubject: parsedUploader.subject,
      caption: typeof raw.caption === 'string' ? raw.caption : '',
      driveFileId,
      imageUrl,
      fallbackImageUrl:
        itemType === 'photo' && driveFileId ? buildDriveFallbackThumbnailUrl(driveFileId, 800) : null,
      localPreviewUri: driveFileId ? getLocalPreviewUri(driveFileId) : null,
      driveUrl,
      downloadUrl:
        (typeof raw.downloadUrl === 'string' && raw.downloadUrl.trim()) ||
        (driveFileId ? buildDriveDownloadUrl(driveFileId) : driveUrl),
      fileName,
      itemType,
      mimeType,
      sizeBytes: typeof raw.sizeBytes === 'number' && Number.isFinite(raw.sizeBytes) ? raw.sizeBytes : 0,
      category,
      folderName:
        typeof raw.folderName === 'string' && raw.folderName.trim()
          ? raw.folderName.trim()
          : DRIVE_CONFIG.folderName,
      createdAt:
        typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date().toISOString(),
    };
  }

  // Raw snake_case row fallback
  return normalizeRow(raw as RawSupabaseRow, metaMap);
}

function toBroadcastPayload(item: DriveMediaItem): Record<string, unknown> {
  return {
    id: item.id,
    uploaderUid: item.uploaderUid ?? null,
    uploaderName: item.uploaderName,
    uploaderRole: item.uploaderRole,
    uploaderSubject: item.uploaderSubject,
    caption: item.caption,
    driveFileId: item.driveFileId,
    imageUrl: item.imageUrl,
    driveUrl: item.driveUrl,
    downloadUrl: item.downloadUrl,
    fileName: item.fileName,
    itemType: item.itemType,
    mimeType: item.mimeType,
    sizeBytes: item.sizeBytes,
    category: item.category,
    folderName: item.folderName,
    createdAt: item.createdAt,
  };
}

/** Build an instant (<50ms) optimistic card item while the file is uploading to Drive. */
export function buildOptimisticDriveMediaItem(params: {
  tempId: string;
  fileName: string;
  mimeType: string;
  sizeBytes?: number;
  localUri?: string;
  kind: 'image' | 'video' | 'document';
  uploaderName: string;
  uploaderRole: DriveUploaderRole;
  uploaderSubject?: string | null;
  caption?: string;
  category?: DriveMediaCategory;
}): DriveMediaItem {
  const itemType: DriveMediaKind = params.kind === 'image' ? 'photo' : params.kind;
  const category: DriveMediaCategory =
    params.category ??
    (itemType === 'photo' ? 'class_photo' : itemType === 'video' ? 'media' : 'lecture');
  return {
    id: params.tempId,
    tempId: params.tempId,
    pending: true,
    uploaderName: params.uploaderName.trim() || 'Thành viên 10T4',
    uploaderRole: params.uploaderRole,
    uploaderSubject: params.uploaderSubject ?? null,
    caption: params.caption?.trim() || '',
    driveFileId: '',
    imageUrl: params.localUri || '',
    fallbackImageUrl: null,
    localPreviewUri: params.localUri || null,
    driveUrl: '',
    downloadUrl: '',
    fileName: params.fileName,
    itemType,
    mimeType: params.mimeType,
    sizeBytes: params.sizeBytes ?? 0,
    category,
    folderName: DRIVE_CONFIG.folderName,
    createdAt: new Date().toISOString(),
  };
}

type FetchDriveMediaResult = {
  items: DriveMediaItem[];
  source: 'cloud' | 'cache';
  error?: string;
};

let inFlightGalleryFetch: Promise<FetchDriveMediaResult> | null = null;
let lastCloudGalleryMarker: string | null = null;

function computeCloudItemsMarker(items: DriveMediaItem[]): string {
  const cloudOnly = items.filter((i) => !i.localOnly && !i.pending);
  const newest = cloudOnly[0];
  return `${cloudOnly.length}:${newest?.id ?? ''}:${newest?.createdAt ?? ''}`;
}

/** Lightweight 1-row + exact count check (~80 bytes) to skip downloading 200 rows when unchanged. */
async function fetchClassPhotosMarker(options?: { probeAcquired?: boolean }): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  if (!options?.probeAcquired && !supabaseCircuitBreaker.canRequest()) return null;
  try {
    const { data, count, error } = await supabase
      .from('class_photos')
      .select('id, created_at', { count: 'exact' })
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) return null;
    const first = (data as { id?: string | number; created_at?: string | null }[] | null)?.[0];
    const total = typeof count === 'number' ? count : 0;
    return `${total}:${first?.id !== undefined ? String(first.id) : ''}:${first?.created_at ?? ''}`;
  } catch {
    return null;
  }
}

export async function fetchDriveMediaItems(options?: {
  conditional?: boolean;
}): Promise<FetchDriveMediaResult> {
  const conditional = Boolean(options?.conditional);

  if (inFlightGalleryFetch) {
    return inFlightGalleryFetch;
  }

  const task = (async (): Promise<FetchDriveMediaResult> => {
    const [cached, metaMap, schemaMode] = await Promise.all([
      getCachedDriveMediaItems(),
      loadLocalMetaMap(),
      loadSchemaMode(),
    ]);

    if (!isSupabaseConfigured) {
      return { items: cached, source: 'cache' };
    }

    if (!supabaseCircuitBreaker.beginAttempt()) {
      return { items: cached, source: 'cache' };
    }

    // Fast 1-row + count check on background polls / focus wakes to skip 200-row download when unchanged
    // (works even when the gallery is empty, e.g. `0::`).
    if (conditional && lastCloudGalleryMarker !== null) {
      const remoteMarker = await fetchClassPhotosMarker({ probeAcquired: true });
      if (remoteMarker !== null && remoteMarker === lastCloudGalleryMarker) {
        return { items: cached, source: 'cloud' };
      }
    }

    try {
      let data: unknown = null;
      let error: { message: string; code?: string } | null = null;

      if (schemaMode === 'legacy10') {
        const res = await supabase
          .from('class_photos')
          .select(LEGACY10_SELECT_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(200);
        data = res.data;
        error = res.error;
      } else if (schemaMode === 'legacy11') {
        const res = await supabase
          .from('class_photos')
          .select(LEGACY11_SELECT_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(200);
        data = res.data;
        error = res.error;

        if (error && isSchemaColumnMismatch(error.message, error.code)) {
          void persistSchemaMode('legacy10');
          const fallbackRes = await supabase
            .from('class_photos')
            .select(LEGACY10_SELECT_COLUMNS)
            .order('created_at', { ascending: false })
            .limit(200);
          data = fallbackRes.data;
          error = fallbackRes.error;
        }
      } else {
        const res = await supabase
          .from('class_photos')
          .select(EXTENDED_SELECT_COLUMNS)
          .order('created_at', { ascending: false })
          .limit(200);
        data = res.data;
        error = res.error;

        if (!error) {
          void persistSchemaMode('extended');
        } else if (isSchemaColumnMismatch(error.message, error.code)) {
          const legacy11Res = await supabase
            .from('class_photos')
            .select(LEGACY11_SELECT_COLUMNS)
            .order('created_at', { ascending: false })
            .limit(200);
          data = legacy11Res.data;
          error = legacy11Res.error;

          if (!error) {
            void persistSchemaMode('legacy11');
          } else if (isSchemaColumnMismatch(error.message, error.code)) {
            void persistSchemaMode('legacy10');
            const fallbackRes = await supabase
              .from('class_photos')
              .select(LEGACY10_SELECT_COLUMNS)
              .order('created_at', { ascending: false })
              .limit(200);
            data = fallbackRes.data;
            error = fallbackRes.error;
          }
        }
      }

      if (error) {
        reportNonFatal('drive-gallery', error, 'fetchDriveMediaItems');
        return {
          items: cached,
          source: 'cache',
          error: `Không đồng bộ được danh sách từ Supabase (${error.message}). Đang hiển thị bản lưu cục bộ.`,
        };
      }

      const rows = (data as RawSupabaseRow[] | null) ?? [];

      const remoteItems = rows
        .map((r) => normalizeRow(r, metaMap))
        .filter((item) => !isRecentlyDeletedItem(item));
      const remoteFileIds = new Set(remoteItems.map((i) => i.driveFileId).filter(Boolean));
      const localOnlyExtras = cached.filter(
        (item) =>
          !isRecentlyDeletedItem(item) &&
          item.localOnly &&
          (!item.driveFileId || !remoteFileIds.has(item.driveFileId)),
      );
      const merged = [...localOnlyExtras, ...remoteItems].sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      );
      lastCloudGalleryMarker = computeCloudItemsMarker(merged);
      await saveCachedItems(merged);
      return { items: merged, source: 'cloud' };
    } catch (err) {
      reportNonFatal('drive-gallery', err, 'fetchDriveMediaItems');
      return {
        items: cached,
        source: 'cache',
        error: err instanceof Error ? err.message : 'Lỗi kết nối danh sách Drive',
      };
    }
  })();

  inFlightGalleryFetch = task;
  try {
    return await task;
  } finally {
    if (inFlightGalleryFetch === task) {
      inFlightGalleryFetch = null;
    }
  }
}

export interface SaveDriveMediaMeta {
  uploaderUid?: string | null;
  uploaderName: string;
  uploaderRole: DriveUploaderRole;
  uploaderSubject?: string | null;
  caption?: string;
  category?: DriveMediaCategory;
}

function isSchemaColumnMismatch(message: string, code?: string): boolean {
  if (code === 'PGRST204' || code === '42703') return true;
  return /column|schema cache|does not exist/i.test(message);
}

function isCheckConstraintError(message: string, code?: string): boolean {
  if (code === '23514') return true;
  return /check constraint/i.test(message);
}

/**
 * Save uploaded Google Drive file metadata to Supabase `class_photos` in 1 single RTT
 * (using cached schema detection + explicit column projection), update local cache immediately,
 * notify all mounted screens, and emit Realtime Broadcast so other devices update in <300ms.
 */
export async function saveUploadedFilesToGallery(
  files: UploadedDriveFile[],
  meta: SaveDriveMediaMeta,
): Promise<{
  items: DriveMediaItem[];
  savedToCloud: boolean;
  warning?: string;
}> {
  if (files.length === 0) {
    return { items: [], savedToCloud: true };
  }

  for (const f of files) {
    const cleanId = f.id?.trim();
    if (cleanId) {
      sessionUploadedDriveIds.add(cleanId);
      recentlyDeletedDriveIds.delete(cleanId);
    }
  }

  const cleanName = meta.uploaderName.trim() || 'Thành viên 10T4';
  const cleanCaption = meta.caption?.trim() || '';

  const localMetaPatch: Record<string, LocalFileMeta> = {};
  const localItems: DriveMediaItem[] = files.map((file, idx) => {
    const category: DriveMediaCategory =
      meta.category ??
      (file.kind === 'photo' ? 'class_photo' : file.kind === 'video' ? 'media' : 'lecture');
    localMetaPatch[file.id] = {
      sizeBytes: file.sizeBytes,
      mimeType: file.mimeType,
      category,
      uploaderRole: meta.uploaderRole,
      uploaderSubject: meta.uploaderSubject ?? null,
    };
    const fastThumb =
      file.kind === 'photo' ? buildDriveThumbnailUrl(file.id, 800) : file.thumbnailUrl || file.url;
    return {
      id: `local_${Date.now()}_${idx}_${file.id.slice(0, 8)}`,
      uploaderUid: meta.uploaderUid?.trim() || null,
      uploaderName: cleanName,
      uploaderRole: meta.uploaderRole,
      uploaderSubject: meta.uploaderSubject ?? null,
      caption: cleanCaption,
      driveFileId: file.id,
      imageUrl: fastThumb,
      fallbackImageUrl: file.kind === 'photo' ? buildDriveFallbackThumbnailUrl(file.id, 800) : null,
      localPreviewUri: getLocalPreviewUri(file.id),
      driveUrl: file.url,
      downloadUrl: file.downloadUrl,
      fileName: file.name,
      itemType: file.kind,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      category,
      folderName: file.folderName || DRIVE_CONFIG.folderName,
      createdAt: file.createdAt || new Date().toISOString(),
      localOnly: !isSupabaseConfigured,
    };
  });

  const [schemaMode] = await Promise.all([
    loadSchemaMode(),
    saveLocalMetaEntries(localMetaPatch),
  ]);

  if (!isSupabaseConfigured) {
    const latestExisting = await getCachedDriveMediaItems();
    const merged = mergeItemLists(localItems, latestExisting);
    await saveCachedItems(merged);
    return { items: localItems, savedToCloud: false };
  }

  const buildExtendedRows = (clampVideoToDocument = false) =>
    files.map((file) => {
      const category: DriveMediaCategory =
        meta.category ??
        (file.kind === 'photo' ? 'class_photo' : file.kind === 'video' ? 'media' : 'lecture');
      const thumb =
        file.kind === 'photo' ? buildDriveThumbnailUrl(file.id, 800) : file.thumbnailUrl || file.url;
      return {
        uploader_name: cleanName,
        uploader_role: meta.uploaderRole,
        uploader_subject: meta.uploaderSubject ?? null,
        caption: cleanCaption,
        drive_file_id: file.id,
        image_url: thumb,
        file_name: file.name,
        item_type: clampVideoToDocument && file.kind === 'video' ? 'document' : file.kind,
        drive_url: file.url,
        file_size: file.sizeBytes,
        mime_type: file.mimeType || '',
        category,
        drive_folder_id: file.folderId,
        drive_folder_name: file.folderName,
      };
    });

  const buildLegacy10Rows = (clampVideoToDocument = false) => {
    const fallbackUploader = formatFallbackUploaderName(
      cleanName,
      meta.uploaderRole,
      meta.uploaderSubject,
    );
    return files.map((file) => {
      const thumb =
        file.kind === 'photo' ? buildDriveThumbnailUrl(file.id, 800) : file.thumbnailUrl || file.url;
      return {
        uploader_name: fallbackUploader,
        caption: cleanCaption,
        drive_file_id: file.id,
        image_url: thumb,
        file_name: file.name,
        mime_type: file.mimeType || '',
        item_type: clampVideoToDocument && file.kind === 'video' ? 'document' : file.kind,
        drive_url: file.url,
      };
    });
  };

  const insertLegacyWithSelect = async (selectColumns: string) => {
    const res = await supabase
      .from('class_photos')
      .insert(buildLegacy10Rows(false))
      .select(selectColumns);
    let rows = (res.data as RawSupabaseRow[] | null) ?? null;
    let err = res.error;
    if (err && isCheckConstraintError(err.message, err.code)) {
      const retry = await supabase
        .from('class_photos')
        .insert(buildLegacy10Rows(true))
        .select(selectColumns);
      rows = (retry.data as RawSupabaseRow[] | null) ?? null;
      err = retry.error;
    }
    return { rows, err };
  };

  let insertedRows: RawSupabaseRow[] | null = null;
  let insertError: { message: string; code?: string } | null = null;

  if (schemaMode === 'legacy10') {
    const res = await insertLegacyWithSelect(LEGACY10_SELECT_COLUMNS);
    insertedRows = res.rows;
    insertError = res.err;
  } else if (schemaMode === 'legacy11') {
    const res = await insertLegacyWithSelect(LEGACY11_SELECT_COLUMNS);
    insertedRows = res.rows;
    insertError = res.err;
    if (insertError && isSchemaColumnMismatch(insertError.message, insertError.code)) {
      void persistSchemaMode('legacy10');
      const fallback = await insertLegacyWithSelect(LEGACY10_SELECT_COLUMNS);
      insertedRows = fallback.rows;
      insertError = fallback.err;
    }
  } else {
    const res = await supabase
      .from('class_photos')
      .insert(buildExtendedRows(false))
      .select(EXTENDED_SELECT_COLUMNS);
    insertedRows = (res.data as RawSupabaseRow[] | null) ?? null;
    insertError = res.error;

    if (insertError && isCheckConstraintError(insertError.message, insertError.code)) {
      const retry = await supabase
        .from('class_photos')
        .insert(buildExtendedRows(true))
        .select(EXTENDED_SELECT_COLUMNS);
      insertedRows = (retry.data as RawSupabaseRow[] | null) ?? null;
      insertError = retry.error;
    }

    if (!insertError) {
      void persistSchemaMode('extended');
    } else if (isSchemaColumnMismatch(insertError.message, insertError.code)) {
      const legacy11 = await insertLegacyWithSelect(LEGACY11_SELECT_COLUMNS);
      insertedRows = legacy11.rows;
      insertError = legacy11.err;
      if (!insertError) {
        void persistSchemaMode('legacy11');
      } else if (isSchemaColumnMismatch(insertError.message, insertError.code)) {
        void persistSchemaMode('legacy10');
        const fallback = await insertLegacyWithSelect(LEGACY10_SELECT_COLUMNS);
        insertedRows = fallback.rows;
        insertError = fallback.err;
      }
    }
  }

  if (insertError) {
    const fallbackLocal = localItems.map((i) => ({ ...i, localOnly: true }));
    const latestExisting = await getCachedDriveMediaItems();
    const merged = mergeItemLists(fallbackLocal, latestExisting);
    await saveCachedItems(merged);
    return {
      items: fallbackLocal,
      savedToCloud: false,
      warning: `File đã lưu thành công trên Google Drive ${DRIVE_CONFIG.folderName}, nhưng chưa ghi được vào bảng Supabase (${insertError.message}). Đã lưu tạm trên máy.`,
    };
  }

  const metaMap = await loadLocalMetaMap();
  const canonicalItems =
    insertedRows && insertedRows.length > 0
      ? insertedRows.map((row) => normalizeRow(row, metaMap))
      : localItems;

  // Re-read the latest cache right after insert so parallel uploads never overwrite siblings.
  const latestExisting = await getCachedDriveMediaItems();
  const merged = mergeItemLists(canonicalItems, latestExisting);
  lastCloudGalleryMarker = computeCloudItemsMarker(merged);
  await saveCachedItems(merged, true);

  // Instantly push every new item to all other devices & browser tabs (<300ms)!
  for (const item of canonicalItems) {
    emitLiveBroadcast({
      type: 'photo-added',
      item: toBroadcastPayload(item),
    });
  }

  return { items: canonicalItems, savedToCloud: true };
}

/**
 * Register a large file (MB / GB) that was uploaded directly into the Google Drive
 * `K8T4_app` folder by pasting its Google Drive sharing URL.
 */
export async function saveExternalDriveLinkToGallery(params: {
  driveUrl: string;
  fileName: string;
  sizeMb?: number;
  mediaKind?: DriveMediaKind;
  meta: SaveDriveMediaMeta;
}): Promise<{
  items: DriveMediaItem[];
  savedToCloud: boolean;
  warning?: string;
}> {
  const fileId = extractDriveFileId(params.driveUrl);
  if (!fileId) {
    throw new Error(
      'Link Google Drive chưa hợp lệ. Hãy sao chép link chia sẻ dạng https://drive.google.com/file/d/.../view',
    );
  }

  const finalName = params.fileName.trim() || `File_Drive_${fileId.slice(0, 6)}`;
  const kind = params.mediaKind ?? detectDriveMediaKind(finalName);
  const sizeBytes =
    params.sizeMb && Number.isFinite(params.sizeMb) && params.sizeMb > 0
      ? Math.round(params.sizeMb * 1024 * 1024)
      : 0;

  const synthetic: UploadedDriveFile = {
    id: fileId,
    name: finalName,
    url: buildDriveViewUrl(fileId),
    thumbnailUrl: kind === 'photo' ? buildDriveThumbnailUrl(fileId, 800) : null,
    downloadUrl: buildDriveDownloadUrl(fileId),
    mimeType:
      kind === 'photo'
        ? 'image/jpeg'
        : kind === 'video'
          ? 'video/mp4'
          : 'application/octet-stream',
    sizeBytes,
    kind,
    folderId: DRIVE_CONFIG.folderId,
    folderName: DRIVE_CONFIG.folderName,
    createdAt: new Date().toISOString(),
  };

  return saveUploadedFilesToGallery([synthetic], params.meta);
}

export type DeleteDriveMediaTarget = {
  id?: string;
  driveFileId?: string | null;
  fileUrl?: string | null;
  fileName?: string | null;
  category?: string | null;
  caption?: string | null;
  isTimetable?: boolean;
  localOnly?: boolean;
  actorRole?: DriveUploaderRole | null;
};

export type DeleteDriveMediaResult = {
  ok: boolean;
  trashedDrive: boolean;
  driveDeleted?: boolean;
  permanentlyDeleted?: boolean;
  alreadyGone?: boolean;
  dbDeleted?: boolean;
  removedSheetRows: number;
  error?: string;
};

export type DeleteDriveEverywhereDeps = {
  isSupabaseConfigured?: boolean;
  deleteFileFromDrive?: (params: DeleteDriveFileParams) => Promise<DeleteDriveFileResult>;
  deleteSupabaseRows?: (args: {
    driveFileId: string | null;
    rowId: string;
  }) => Promise<{ ok: boolean; error?: string }>;
};

function isPersistableDbRowId(id: string): boolean {
  if (!id) return false;
  if (/^(local_|tmp_|opt_|drv_|bcast_)/i.test(id)) return false;
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
    /^\d+$/.test(id)
  );
}

/**
 * Remove stale older `[TKB]` timetable entries from local cache & tabs right after
 * a new Timetable photo upload succeeds (server-side `drive-proxy` + Apps Script already
 * purged the replaced files in `ThoiKhoaBieu_Lop` and older `[TKB]` rows atomically).
 */
export async function pruneOlderTimetableItemsLocally(
  keepDriveFileId: string,
  keepRowId?: string,
): Promise<void> {
  const cleanKeepDrive = keepDriveFileId.trim();
  const cleanKeepRow = keepRowId?.trim() || '';
  const existing = await getCachedDriveMediaItems();
  const removed: DriveMediaItem[] = [];
  const next = existing.filter((item) => {
    if (item.pending || !isTimetablePhotoItem(item)) return true;
    if (cleanKeepDrive && item.driveFileId === cleanKeepDrive) return true;
    if (cleanKeepRow && item.id === cleanKeepRow) return true;
    removed.push(item);
    return false;
  });

  if (removed.length === 0) return;

  for (const old of removed) {
    recordDeletedTargets(old.id, old.driveFileId);
    if (old.localPreviewUri) {
      revokeLocalPreviewUri(old.localPreviewUri);
    }
    emitLiveBroadcast({
      type: 'photo-deleted',
      id: old.id,
      driveFileId: old.driveFileId || undefined,
    });
  }

  lastCloudGalleryMarker = computeCloudItemsMarker(next);
  await saveCachedItems(next, true);
}

/**
 * Universal Drive-first deletion pipeline:
 * 1. Calls `deleteFileFromDrive` (Supabase Edge Function `drive-proxy` -> Google Apps Script
 *    -> Google Drive permanent wipe/trash + Sheets cleanup + atomic `class_photos` delete)
 *    **BEFORE** touching `public.class_photos` or local state — preventing the race where
 *    deleting `class_photos` first erased `uploader_uid` and caused `drive-proxy` 403 errors!
 * 2. If Drive deletion fails (and file is not `alreadyGone`), aborts cleanly and returns the
 *    exact Vietnamese error without hiding the photo from UI/DB.
 * 3. Runs idempotent client-side Supabase `class_photos` cleanup if `drive-proxy` did not
 *    already report `dbDeleted: true`.
 * 4. Removes from memory cache, AsyncStorage, revokes cached `blob:` preview URLs, and
 *    broadcasts `photo-deleted` across tabs & devices.
 */
export async function deleteDriveFileEverywhere(
  target: DeleteDriveMediaTarget,
  deps?: DeleteDriveEverywhereDeps,
): Promise<DeleteDriveMediaResult> {
  const cleanId = target.id?.trim() || '';
  const existing = await getCachedDriveMediaItems();
  const targetDriveTrimmed = target.driveFileId?.trim() || '';
  const matchedCached = existing.find(
    (x) =>
      (cleanId && (x.id === cleanId || x.driveFileId === cleanId)) ||
      (targetDriveTrimmed && x.driveFileId === targetDriveTrimmed),
  );

  const resolvedFileUrl =
    target.fileUrl?.trim() || matchedCached?.driveUrl || matchedCached?.imageUrl || '';
  const driveFileId =
    targetDriveTrimmed ||
    matchedCached?.driveFileId?.trim() ||
    extractDriveFileIdFromUrl(resolvedFileUrl) ||
    (cleanId && !isPersistableDbRowId(cleanId) && extractDriveFileId(cleanId)) ||
    null;
  const resolvedFileName = target.fileName?.trim() || matchedCached?.fileName || '';
  const resolvedRowId =
    (cleanId && isPersistableDbRowId(cleanId) ? cleanId : '') ||
    (matchedCached?.id && isPersistableDbRowId(matchedCached.id) ? matchedCached.id : '');

  const isTimetable =
    Boolean(target.isTimetable) ||
    target.category?.trim().toLowerCase() === 'timetable' ||
    (target.caption ? /\[tkb\]/i.test(target.caption) : false) ||
    (matchedCached ? isTimetablePhotoItem(matchedCached) : false);
  const resolvedCategory = isTimetable ? 'timetable' : (target.category?.trim() ?? '');

  if (!cleanId && !driveFileId) {
    return {
      ok: false,
      trashedDrive: false,
      driveDeleted: false,
      removedSheetRows: 0,
      error: 'Không xác định được ảnh cần xoá.',
    };
  }

  // Always purge Google Drive whenever a real `driveFileId` exists — even if `localOnly` is true
  // (which only means `class_photos` metadata insert failed; the binary IS already in Google Drive
  // and tracked in `private.drive_file_owners`).
  const mustPurgeDrive = Boolean(driveFileId);
  const deleteDriveFn = deps?.deleteFileFromDrive ?? deleteFileFromDrive;
  const supaReady = deps?.isSupabaseConfigured ?? isSupabaseConfigured;

  // 1. DRIVE-FIRST: Purge from Google Drive via `drive-proxy` BEFORE touching Supabase or UI cache!
  let driveRes: DeleteDriveFileResult | null = null;
  if (mustPurgeDrive && driveFileId) {
    try {
      driveRes = await deleteDriveFn({
        photoId: resolvedRowId || cleanId || undefined,
        fileId: driveFileId,
        fileUrl: resolvedFileUrl,
        fileName: resolvedFileName,
        category: resolvedCategory || undefined,
        actorRole: target.actorRole,
      });
    } catch (err) {
      return {
        ok: false,
        trashedDrive: false,
        driveDeleted: false,
        alreadyGone: false,
        dbDeleted: false,
        removedSheetRows: 0,
        error:
          err instanceof Error
            ? err.message
            : 'Không thể kết nối tới Google Drive để xoá ảnh. Vui lòng thử lại.',
      };
    }

    if (!driveRes.ok && !driveRes.alreadyGone) {
      return {
        ok: false,
        trashedDrive: false,
        driveDeleted: false,
        alreadyGone: false,
        dbDeleted: false,
        removedSheetRows:
          typeof driveRes.removedSheetRows === 'number' ? driveRes.removedSheetRows : 0,
        error:
          driveRes.error ||
          'Không thể xoá sạch ảnh trên Google Drive. Vui lòng thử lại sau.',
      };
    }
  }

  // 2. Idempotent Supabase `class_photos` cleanup if `drive-proxy` didn't already delete the DB row
  let dbDeleted = Boolean(driveRes?.dbDeleted);
  if (supaReady && !dbDeleted) {
    const deleteDbFn =
      deps?.deleteSupabaseRows ??
      (async ({ driveFileId: dId, rowId }: { driveFileId: string | null; rowId: string }) => {
        let dbError: string | undefined;
        try {
          if (dId) {
            const { error } = await supabase
              .from('class_photos')
              .delete()
              .eq('drive_file_id', dId);
            if (error) dbError = error.message;
          }
          if (rowId) {
            const { error } = await supabase.from('class_photos').delete().eq('id', rowId);
            if (error && !dbError) dbError = error.message;
          }
        } catch (err) {
          dbError = err instanceof Error ? err.message : 'Lỗi xoá bản ghi trên Supabase';
        }
        return dbError ? { ok: false, error: dbError } : { ok: true };
      });

    const dbRes = await deleteDbFn({ driveFileId, rowId: resolvedRowId });
    if (dbRes.ok) {
      dbDeleted = true;
    } else if (!mustPurgeDrive) {
      return {
        ok: false,
        trashedDrive: false,
        driveDeleted: false,
        dbDeleted: false,
        removedSheetRows: 0,
        error: `Không thể xoá bản ghi ảnh trên Supabase (${dbRes.error || 'lỗi không xác định'}).`,
      };
    }
  }

  // 3. Local cache removal, blob preview URL revocation, and cross-device broadcast
  recordDeletedTargets(cleanId || resolvedRowId, driveFileId);
  if (matchedCached?.localPreviewUri) {
    revokeLocalPreviewUri(matchedCached.localPreviewUri);
  }

  const latestExisting = await getCachedDriveMediaItems();
  const next = latestExisting.filter((x) => {
    if (cleanId && (x.id === cleanId || x.driveFileId === cleanId)) return false;
    if (resolvedRowId && x.id === resolvedRowId) return false;
    if (driveFileId && (x.driveFileId === driveFileId || x.id === driveFileId)) return false;
    return true;
  });
  lastCloudGalleryMarker = computeCloudItemsMarker(next);
  await saveCachedItems(next, true);

  emitLiveBroadcast({
    type: 'photo-deleted',
    id: cleanId || resolvedRowId || driveFileId || '',
    driveFileId: driveFileId || undefined,
  });

  return {
    ok: true,
    trashedDrive: Boolean(driveRes?.trashedDrive),
    driveDeleted: Boolean(driveRes?.driveDeleted ?? driveRes?.trashedDrive),
    permanentlyDeleted: Boolean(driveRes?.permanentlyDeleted),
    alreadyGone: Boolean(driveRes?.alreadyGone),
    dbDeleted,
    removedSheetRows:
      typeof driveRes?.removedSheetRows === 'number' ? driveRes.removedSheetRows : 0,
  };
}

export async function deleteDriveMediaItem(item: DriveMediaItem): Promise<DeleteDriveMediaResult> {
  const isTkb = isTimetablePhotoItem(item);
  return deleteDriveFileEverywhere({
    id: item.id,
    driveFileId: item.driveFileId,
    fileUrl: item.driveUrl || item.imageUrl,
    fileName: item.fileName,
    category: isTkb ? 'timetable' : item.category,
    caption: item.caption,
    isTimetable: isTkb,
    localOnly: item.localOnly,
  });
}

export function computeDriveStorageStats(items: DriveMediaItem[]): {
  totalCount: number;
  photoCount: number;
  videoCount: number;
  documentCount: number;
  teacherCount: number;
  studentCount: number;
  totalBytes: number;
} {
  let photoCount = 0;
  let videoCount = 0;
  let documentCount = 0;
  let teacherCount = 0;
  let studentCount = 0;
  let totalBytes = 0;

  for (const item of items) {
    if (item.itemType === 'photo') photoCount += 1;
    else if (item.itemType === 'video') videoCount += 1;
    else documentCount += 1;

    if (item.uploaderRole === 'teacher' || item.uploaderRole === 'subject_teacher') {
      teacherCount += 1;
    } else {
      studentCount += 1;
    }

    if (item.sizeBytes > 0) totalBytes += item.sizeBytes;
  }

  return {
    totalCount: items.length,
    photoCount,
    videoCount,
    documentCount,
    teacherCount,
    studentCount,
    totalBytes,
  };
}

/* ---------- Singleton Ref-Counted Gallery Store & React Hook (`useDriveGallery`) ---------- */

export interface UseDriveGalleryOptions {
  limit?: number;
  pollMs?: number;
}

export interface UseDriveGalleryResult {
  items: DriveMediaItem[];
  loading: boolean;
  refreshing: boolean;
  error: string;
  refresh: (opts?: { silent?: boolean; conditional?: boolean }) => Promise<void>;
  prependOptimistic: (pendingItems: DriveMediaItem[]) => void;
  linkOptimisticDriveId: (tempId: string, driveFileId: string) => void;
  resolveOptimistic: (tempId: string, savedItem: DriveMediaItem) => void;
  failOptimistic: (tempId: string) => void;
  removeItem: (item: DriveMediaItem) => Promise<DeleteDriveMediaResult>;
}

type GalleryStoreSnapshot = {
  baseItems: DriveMediaItem[];
  optimisticItems: DriveMediaItem[];
  loading: boolean;
  refreshing: boolean;
  error: string;
};

let gallerySnapshot: GalleryStoreSnapshot = {
  baseItems: getMemoryDriveMediaItems(),
  optimisticItems: [],
  loading: memoryItemsCache === null,
  refreshing: false,
  error: '',
};

const storeListeners = new Set<() => void>();
const consumerPollRequests = new Map<symbol, number>();

const GALLERY_POLL_HEALTHY_MIN_MS = 60_000;
const GALLERY_POLL_HEALTHY_JITTER_MS = 15_000;
const GALLERY_POLL_DEGRADED_MIN_MS = 20_000;
const GALLERY_POLL_DEGRADED_JITTER_MS = 6_000;
const GALLERY_FOREGROUND_COOLDOWN_MS = 5_000;
const GALLERY_HIDDEN_DORMANCY_MS = 30_000;
const GALLERY_TAB_SYNC_TOPIC = 'drive-gallery-sync';

let sharedInFlightRefresh = false;
let sharedLastFetchAt = 0;
let sharedRealtimeSubscribed = false;
let sharedIsLeader = isRealtimeTabLeader();
let sharedErrorAttempt = 0;
let sharedUnsubLocal: (() => void) | null = null;
let sharedUnsubBroadcast: (() => void) | null = null;
let sharedUnsubLeader: (() => void) | null = null;
let sharedUnsubTabSync: (() => void) | null = null;
let sharedRealtimeChannel: ReturnType<typeof supabase.channel> | null = null;
let sharedRealtimeReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let sharedRealtimeReconnectAttempt = 0;
let sharedPollTimer: ReturnType<typeof setTimeout> | null = null;
let sharedHiddenDormancyTimer: ReturnType<typeof setTimeout> | null = null;
let sharedCleanupForeground: (() => void) | null = null;
let sharedBootGeneration = 0;

function setGallerySnapshot(
  updater: (prev: GalleryStoreSnapshot) => GalleryStoreSnapshot,
): void {
  const next = updater(gallerySnapshot);
  if (next === gallerySnapshot) return;
  gallerySnapshot = next;
  for (const listener of Array.from(storeListeners)) {
    try {
      listener();
    } catch {
      // Never let one failing listener break other subscribers.
    }
  }
}

function getGallerySnapshot(): GalleryStoreSnapshot {
  return gallerySnapshot;
}

function subscribeGalleryStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function isGalleryForeground(): boolean {
  if (Platform.OS === 'web') {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return false;
    }
    return true;
  }
  return AppState.currentState === 'active';
}

function clearSharedPollTimer(): void {
  if (sharedPollTimer) {
    clearTimeout(sharedPollTimer);
    sharedPollTimer = null;
  }
}

function clearSharedHiddenDormancy(): void {
  if (sharedHiddenDormancyTimer) {
    clearTimeout(sharedHiddenDormancyTimer);
    sharedHiddenDormancyTimer = null;
  }
}

function clearSharedRealtimeReconnect(): void {
  if (sharedRealtimeReconnectTimer) {
    clearTimeout(sharedRealtimeReconnectTimer);
    sharedRealtimeReconnectTimer = null;
  }
}

function scheduleSharedRealtimeReconnect(): void {
  if (
    sharedRealtimeReconnectTimer ||
    !isSupabaseConfigured ||
    consumerPollRequests.size === 0 ||
    !sharedIsLeader ||
    !isGalleryForeground()
  ) {
    return;
  }
  const delayMs = computeJitteredBackoffMs(sharedRealtimeReconnectAttempt, {
    baseMs: 2_000,
    maxMs: 60_000,
  });
  sharedRealtimeReconnectAttempt = Math.min(sharedRealtimeReconnectAttempt + 1, 8);
  sharedRealtimeReconnectTimer = setTimeout(() => {
    sharedRealtimeReconnectTimer = null;
    if (consumerPollRequests.size === 0 || !sharedIsLeader || !isGalleryForeground()) return;
    attachSharedGalleryRealtimeIfLeader();
  }, delayMs);
}

function detachSharedGalleryRealtime(): void {
  clearSharedRealtimeReconnect();
  const ch = sharedRealtimeChannel;
  sharedRealtimeChannel = null;
  sharedRealtimeSubscribed = false;
  if (ch) {
    supabase.removeChannel(ch).catch((err) => {
      reportNonFatal('drive-gallery', err, 'removeChannel');
    });
  }
}

/**
 * Reset all session-scoped Drive gallery caches, uploaded-ID ownership flags,
 * persisted AsyncStorage caches, and Web `blob:` preview URLs on logout or
 * account reset (prevents shared-device next-user IDOR self-bans & blob leaks).
 */
export async function resetDriveGallerySessionState(): Promise<void> {
  galleryCacheWriter.cancel();
  sessionUploadedDriveIds.clear();
  recentlyDeletedDriveIds.clear();
  recentlyDeletedRowIds.clear();
  memoryItemsCache = null;
  memoryMetaMap = null;
  cachedSchemaMode = null;
  lastCloudGalleryMarker = null;
  inFlightGalleryFetch = null;
  sharedErrorAttempt = 0;
  sharedLastFetchAt = 0;
  revokeAllLocalPreviewUris();

  for (const listener of galleryListeners) {
    try {
      listener([]);
    } catch {
      // Never let one subscriber break others
    }
  }

  setGallerySnapshot(() => ({
    baseItems: [],
    optimisticItems: [],
    loading: false,
    refreshing: false,
    error: '',
  }));

  try {
    await Promise.all([
      AsyncStorage.removeItem(CACHE_KEY).catch(() => {}),
      AsyncStorage.removeItem(META_MAP_KEY).catch(() => {}),
      AsyncStorage.removeItem(SCHEMA_MODE_KEY).catch(() => {}),
    ]);
  } catch {
    // Ignore storage cleanup errors
  }
}

async function refreshSharedGallery(opts?: {
  silent?: boolean;
  conditional?: boolean;
}): Promise<void> {
  if (sharedInFlightRefresh) return;
  sharedInFlightRefresh = true;
  const silent = Boolean(opts?.silent);
  if (!silent) {
    setGallerySnapshot((prev) => (prev.refreshing ? prev : { ...prev, refreshing: true }));
  }
  try {
    const result = await fetchDriveMediaItems({ conditional: Boolean(opts?.conditional) });
    sharedLastFetchAt = Date.now();
    if (result.error) {
      sharedErrorAttempt = Math.min(sharedErrorAttempt + 1, 8);
    } else {
      sharedErrorAttempt = 0;
      if (sharedIsLeader) {
        broadcastLocalTabMessage(GALLERY_TAB_SYNC_TOPIC, { items: result.items });
      }
    }
    setGallerySnapshot((prev) => ({
      ...prev,
      baseItems: result.items,
      error: result.error ?? '',
      loading: false,
      refreshing: silent ? prev.refreshing : false,
    }));
  } finally {
    sharedInFlightRefresh = false;
    if (!silent) {
      setGallerySnapshot((prev) => (prev.refreshing ? { ...prev, refreshing: false } : prev));
    }
  }
}

function syncSharedPollTimer(): void {
  clearSharedPollTimer();
  if (consumerPollRequests.size === 0 || !sharedIsLeader || !isGalleryForeground()) {
    return;
  }

  let requestedMs = 0;
  for (const ms of consumerPollRequests.values()) {
    if (ms > 0 && (requestedMs === 0 || ms < requestedMs)) {
      requestedMs = ms;
    }
  }
  if (requestedMs <= 0) return;

  const baseDelay = sharedRealtimeSubscribed
    ? Math.max(requestedMs, GALLERY_POLL_HEALTHY_MIN_MS) +
      Math.floor(Math.random() * GALLERY_POLL_HEALTHY_JITTER_MS)
    : Math.max(requestedMs, GALLERY_POLL_DEGRADED_MIN_MS) +
      Math.floor(Math.random() * GALLERY_POLL_DEGRADED_JITTER_MS);

  const errBackoff =
    sharedErrorAttempt > 0
      ? computeJitteredBackoffMs(sharedErrorAttempt - 1, { baseMs: 5_000, maxMs: 60_000 })
      : 0;
  const circuitRemaining = supabaseCircuitBreaker.getSnapshot().remainingMs;
  const delayMs = Math.max(baseDelay, errBackoff, circuitRemaining);

  sharedPollTimer = setTimeout(() => {
    sharedPollTimer = null;
    if (consumerPollRequests.size === 0 || !sharedIsLeader || !isGalleryForeground()) return;
    void refreshSharedGallery({ silent: true, conditional: true }).finally(() => {
      syncSharedPollTimer();
    });
  }, delayMs);
}

function attachSharedGalleryRealtimeIfLeader(): void {
  if (!isSupabaseConfigured || !sharedIsLeader || !isGalleryForeground() || sharedRealtimeChannel) {
    return;
  }

  const ch = supabase
    .channel('class-photos-live-shared')
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'class_photos' },
      (payload) => {
        void (async () => {
          const row = payload.new as RawSupabaseRow | null;
          if (!row) return;
          const metaMap = await loadLocalMetaMap();
          const item = normalizeRow(row, metaMap);
          if (isRecentlyDeletedItem(item)) return;
          const existing = await getCachedDriveMediaItems();
          const merged = mergeItemLists([item], existing);
          lastCloudGalleryMarker = computeCloudItemsMarker(merged);
          await saveCachedItems(merged);
          broadcastLocalTabMessage(GALLERY_TAB_SYNC_TOPIC, { items: merged });
        })();
      },
    )
    .on(
      'postgres_changes',
      { event: 'DELETE', schema: 'public', table: 'class_photos' },
      (payload) => {
        void (async () => {
          const oldRow = payload.old as RawSupabaseRow | null;
          const deletedId = oldRow?.id ? String(oldRow.id) : '';
          const deletedDriveId = oldRow?.drive_file_id?.trim() || '';
          if (!deletedId && !deletedDriveId) return;
          recordDeletedTargets(deletedId, deletedDriveId);
          const existing = await getCachedDriveMediaItems();
          const next = existing.filter((x) => {
            if (deletedId && x.id === deletedId) return false;
            if (deletedDriveId && x.driveFileId === deletedDriveId) return false;
            return true;
          });
          if (next.length !== existing.length) {
            lastCloudGalleryMarker = computeCloudItemsMarker(next);
            await saveCachedItems(next);
            broadcastLocalTabMessage(GALLERY_TAB_SYNC_TOPIC, { items: next });
          }
        })();
      },
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'class_photos' },
      (payload) => {
        // Apply incremental row update directly instead of refetching all 200 rows!
        const row = payload.new as RawSupabaseRow | null;
        if (row && (row.id !== undefined || row.drive_file_id)) {
          void (async () => {
            const metaMap = await loadLocalMetaMap();
            const updatedItem = normalizeRow(row, metaMap);
            if (isRecentlyDeletedItem(updatedItem)) return;
            const existing = await getCachedDriveMediaItems();
            const merged = mergeItemLists([updatedItem], existing);
            lastCloudGalleryMarker = computeCloudItemsMarker(merged);
            await saveCachedItems(merged);
            broadcastLocalTabMessage(GALLERY_TAB_SYNC_TOPIC, { items: merged });
          })();
          return;
        }
        void refreshSharedGallery({ silent: true, conditional: true });
      },
    )
    .subscribe((status) => {
      if (sharedRealtimeChannel !== ch) return;
      if (status === 'SUBSCRIBED') {
        sharedRealtimeSubscribed = true;
        sharedRealtimeReconnectAttempt = 0;
        clearSharedRealtimeReconnect();
        syncSharedPollTimer();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        sharedRealtimeSubscribed = false;
        sharedRealtimeChannel = null;
        supabase.removeChannel(ch).catch((err) => {
          reportNonFatal('drive-gallery', err, 'removeChannel-reconnect');
        });
        syncSharedPollTimer();
        scheduleSharedRealtimeReconnect();
      }
    });

  sharedRealtimeChannel = ch;
}

function startSharedGalleryRuntime(): void {
  const generation = ++sharedBootGeneration;

  // Subscribe to tab leadership FIRST so leader election settles synchronously before checking `sharedIsLeader`.
  sharedUnsubLeader = subscribeTabLeadership((nextLeader) => {
    sharedIsLeader = nextLeader;
    if (nextLeader) {
      if (isGalleryForeground()) {
        attachSharedGalleryRealtimeIfLeader();
        syncSharedPollTimer();
      }
    } else {
      clearSharedPollTimer();
      detachSharedGalleryRealtime();
    }
  });
  sharedIsLeader = isRealtimeTabLeader();

  // Hydrate AsyncStorage cache immediately, then silently fetch latest from cloud (leader-first).
  void (async () => {
    if (memoryItemsCache === null) {
      const cached = await getCachedDriveMediaItems();
      if (sharedBootGeneration !== generation) return;
      setGallerySnapshot((prev) => ({
        ...prev,
        baseItems: cached,
        loading: cached.length > 0 ? false : prev.loading,
      }));
    }
    if (sharedBootGeneration !== generation) return;
    if (sharedIsLeader || (memoryItemsCache?.length ?? 0) === 0) {
      await refreshSharedGallery({ silent: true, conditional: lastCloudGalleryMarker !== null });
    }
  })();

  sharedUnsubLocal = subscribeDriveGallery((nextItems) => {
    setGallerySnapshot((prev) => ({
      ...prev,
      baseItems: nextItems,
      loading: false,
    }));
  });

  // Cross-tab snapshot sharing so follower tabs stay fresh with 0 extra DB queries.
  sharedUnsubTabSync = subscribeLocalTabMessage(GALLERY_TAB_SYNC_TOPIC, (raw) => {
    if (!raw || typeof raw !== 'object') return;
    const incoming = (raw as { items?: unknown }).items;
    if (!Array.isArray(incoming)) return;
    const hydrated = (incoming as DriveMediaItem[])
      .map(hydrateItemUrls)
      .filter((item) => !isRecentlyDeletedItem(item));
    lastCloudGalleryMarker = computeCloudItemsMarker(hydrated);
    emitGalleryUpdate(hydrated);
  });

  sharedUnsubBroadcast = subscribeLiveBroadcast(
    (event: LiveBroadcastEvent) => {
      // Ignore self-emitted broadcasts: saveCachedItems already notified all in-process subscribers.
      if (event.senderId === getRealtimeClientId()) return;
      if (event.type === 'photo-added') {
        void (async () => {
          const metaMap = await loadLocalMetaMap();
          const normalized = normalizeBroadcastItem(event.item, metaMap);
          if (!normalized || isRecentlyDeletedItem(normalized)) return;
          const existing = await getCachedDriveMediaItems();
          const merged = mergeItemLists([normalized], existing);
          lastCloudGalleryMarker = computeCloudItemsMarker(merged);
          await saveCachedItems(merged);
        })();
      } else if (event.type === 'photo-deleted') {
        void (async () => {
          const eventId = event.id?.trim() || '';
          const eventDriveId = event.driveFileId?.trim() || '';
          if (!eventId && !eventDriveId) return;
          recordDeletedTargets(eventId, eventDriveId);
          const existing = await getCachedDriveMediaItems();
          const next = existing.filter((x) => {
            if (eventId && (x.id === eventId || x.driveFileId === eventId)) return false;
            if (eventDriveId && (x.driveFileId === eventDriveId || x.id === eventDriveId)) {
              return false;
            }
            return true;
          });
          if (next.length !== existing.length) {
            lastCloudGalleryMarker = computeCloudItemsMarker(next);
            await saveCachedItems(next);
          }
        })();
      }
    },
    { requireCloud: true },
  );

  attachSharedGalleryRealtimeIfLeader();

  const handleVisible = () => {
    clearSharedHiddenDormancy();
    if (sharedIsLeader) {
      attachSharedGalleryRealtimeIfLeader();
      syncSharedPollTimer();
    }
    if (Date.now() - sharedLastFetchAt < GALLERY_FOREGROUND_COOLDOWN_MS) return;
    if (sharedIsLeader) {
      void refreshSharedGallery({ silent: true, conditional: true });
    }
  };

  const handleHidden = () => {
    clearSharedPollTimer();
    clearSharedRealtimeReconnect();
    clearSharedHiddenDormancy();
    if (sharedRealtimeChannel) {
      sharedHiddenDormancyTimer = setTimeout(() => {
        sharedHiddenDormancyTimer = null;
        if (!isGalleryForeground()) {
          detachSharedGalleryRealtime();
        }
      }, GALLERY_HIDDEN_DORMANCY_MS);
    }
  };

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const onWebVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        handleVisible();
      } else {
        handleHidden();
      }
    };
    const onWebFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      handleVisible();
    };
    const onPageHide = () => {
      void galleryCacheWriter.flush();
    };
    window.addEventListener('focus', onWebFocus);
    window.addEventListener('pagehide', onPageHide);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onWebVisible);
    }
    sharedCleanupForeground = () => {
      window.removeEventListener('focus', onWebFocus);
      window.removeEventListener('pagehide', onPageHide);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onWebVisible);
      }
    };
  } else {
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        handleVisible();
      } else {
        void galleryCacheWriter.flush();
        handleHidden();
      }
    });
    sharedCleanupForeground = () => appStateSub.remove();
  }
}

function stopSharedGalleryRuntime(): void {
  sharedBootGeneration += 1;

  clearSharedPollTimer();
  clearSharedHiddenDormancy();
  void galleryCacheWriter.flush();

  if (sharedUnsubLocal) {
    sharedUnsubLocal();
    sharedUnsubLocal = null;
  }
  if (sharedUnsubBroadcast) {
    sharedUnsubBroadcast();
    sharedUnsubBroadcast = null;
  }
  if (sharedUnsubLeader) {
    sharedUnsubLeader();
    sharedUnsubLeader = null;
  }
  if (sharedUnsubTabSync) {
    sharedUnsubTabSync();
    sharedUnsubTabSync = null;
  }
  if (sharedCleanupForeground) {
    sharedCleanupForeground();
    sharedCleanupForeground = null;
  }
  detachSharedGalleryRealtime();
}

function acquireGalleryConsumer(pollMs: number): () => void {
  const token = Symbol('drive-gallery-consumer');
  const wasEmpty = consumerPollRequests.size === 0;
  consumerPollRequests.set(token, pollMs);

  if (wasEmpty) {
    startSharedGalleryRuntime();
  }
  syncSharedPollTimer();

  return () => {
    consumerPollRequests.delete(token);
    if (consumerPollRequests.size === 0) {
      stopSharedGalleryRuntime();
    } else {
      syncSharedPollTimer();
    }
  };
}

function prependOptimisticShared(pendingItems: DriveMediaItem[]): void {
  if (pendingItems.length === 0) return;
  setGallerySnapshot((prev) => {
    const incomingIds = new Set(pendingItems.map((i) => i.tempId || i.id));
    const kept = prev.optimisticItems.filter((p) => !incomingIds.has(p.tempId || p.id));
    return {
      ...prev,
      optimisticItems: [...pendingItems, ...kept],
      loading: false,
    };
  });
}

function linkOptimisticDriveIdShared(tempId: string, driveFileId: string): void {
  const cleanId = driveFileId.trim();
  if (!cleanId) return;
  setGallerySnapshot((prev) => ({
    ...prev,
    optimisticItems: prev.optimisticItems.map((item) =>
      item.tempId === tempId || item.id === tempId ? { ...item, driveFileId: cleanId } : item,
    ),
  }));
}

function resolveOptimisticShared(tempId: string, savedItem: DriveMediaItem): void {
  setGallerySnapshot((prev) => ({
    ...prev,
    optimisticItems: prev.optimisticItems.filter((p) => p.tempId !== tempId && p.id !== tempId),
    baseItems: mergeItemLists([savedItem], prev.baseItems),
  }));
}

function failOptimisticShared(tempId: string): void {
  const failed = gallerySnapshot.optimisticItems.find(
    (p) => p.tempId === tempId || p.id === tempId,
  );
  if (failed?.localPreviewUri) {
    revokeLocalPreviewUri(failed.localPreviewUri);
  }
  setGallerySnapshot((prev) => ({
    ...prev,
    optimisticItems: prev.optimisticItems.filter((p) => p.tempId !== tempId && p.id !== tempId),
  }));
}

async function removeItemShared(item: DriveMediaItem): Promise<DeleteDriveMediaResult> {
  const res = await deleteDriveMediaItem(item);
  if (!res.ok) return res;
  if (item.localPreviewUri) {
    revokeLocalPreviewUri(item.localPreviewUri);
  }
  setGallerySnapshot((prev) => ({
    ...prev,
    optimisticItems: prev.optimisticItems.filter(
      (x) =>
        x.id !== item.id &&
        x.tempId !== item.tempId &&
        (!item.driveFileId || x.driveFileId !== item.driveFileId),
    ),
    baseItems: prev.baseItems.filter(
      (x) => x.id !== item.id && (!item.driveFileId || x.driveFileId !== item.driveFileId),
    ),
  }));
  return res;
}

/**
 * Live gallery state hook backed by ONE ref-counted module singleton store
 * (`useSyncExternalStore`): mounting across Home, Pro, and Gallery shares a
 * single Supabase Realtime channel, single Broadcast listener, and single
 * foreground poll timer that tears down cleanly when ref-count reaches 0.
 */
export function useDriveGallery(options: UseDriveGalleryOptions = {}): UseDriveGalleryResult {
  const { limit, pollMs = 5000 } = options;

  const snapshot = useSyncExternalStore(
    subscribeGalleryStore,
    getGallerySnapshot,
    getGallerySnapshot,
  );

  useEffect(() => acquireGalleryConsumer(pollMs), [pollMs]);

  const items = useMemo(() => {
    const confirmedDriveIds = new Set(snapshot.baseItems.map((b) => b.driveFileId).filter(Boolean));
    const activeOptimistic = snapshot.optimisticItems.filter(
      (opt) => !opt.driveFileId || !confirmedDriveIds.has(opt.driveFileId),
    );
    const combined = [...activeOptimistic, ...snapshot.baseItems];
    return typeof limit === 'number' && limit > 0 ? combined.slice(0, limit) : combined;
  }, [snapshot.optimisticItems, snapshot.baseItems, limit]);

  return useMemo(
    () => ({
      items,
      loading: snapshot.loading,
      refreshing: snapshot.refreshing,
      error: snapshot.error,
      refresh: refreshSharedGallery,
      prependOptimistic: prependOptimisticShared,
      linkOptimisticDriveId: linkOptimisticDriveIdShared,
      resolveOptimistic: resolveOptimisticShared,
      failOptimistic: failOptimisticShared,
      removeItem: removeItemShared,
    }),
    [items, snapshot.loading, snapshot.refreshing, snapshot.error],
  );
}
