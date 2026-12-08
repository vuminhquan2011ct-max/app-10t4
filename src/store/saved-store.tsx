/**
 * Personal Archive / Bookmarks Vault store (`Kho Lưu Trữ`) for Class 10T4.
 *
 * Lets every student and teacher bookmark announcements, Drive photos/files,
 * study resources, kudos, entries, and polls into a fast, searchable,
 * per-account local vault persisted in `AsyncStorage`.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { reportNonFatal } from '@/lib/logger';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { useAuth } from '@/store/auth-store';
import { isStorageQuotaError } from '@/store/persist';

export type SavedItemKind =
  | 'announcement'
  | 'photo'
  | 'resource'
  | 'kudos'
  | 'entry'
  | 'poll';

export type SavedCollectionTag = 'important' | 'exam' | 'media' | 'study';

export type SavedItem = {
  id: string;
  kind: SavedItemKind;
  refId: string;
  title: string;
  subtitle?: string;
  preview?: string;
  imageUrl?: string;
  url?: string;
  author?: string;
  route: string;
  routeParams?: Record<string, string>;
  tag: SavedCollectionTag;
  savedAt: string;
};

export type SaveItemInput = Omit<SavedItem, 'id' | 'savedAt' | 'tag'> & {
  tag?: SavedCollectionTag;
};

export type SavedItemsFilter = {
  query?: string;
  kind?: SavedItemKind | 'all';
  tag?: SavedCollectionTag | 'all';
};

export type SavedStoreValue = {
  ready: boolean;
  items: SavedItem[];
  count: number;
  isSaved: (kind: SavedItemKind, refId: string) => boolean;
  toggleSaved: (input: SaveItemInput) => boolean;
  removeSaved: (kind: SavedItemKind, refId: string) => void;
  setItemTag: (kind: SavedItemKind, refId: string, tag: SavedCollectionTag) => void;
  clearSaved: () => void;
};

export const SAVED_ITEM_KINDS: readonly SavedItemKind[] = [
  'announcement',
  'photo',
  'resource',
  'kudos',
  'entry',
  'poll',
] as const;

export const SAVED_COLLECTION_TAGS: readonly SavedCollectionTag[] = [
  'important',
  'exam',
  'media',
  'study',
] as const;

export const SAVED_STORAGE_PREFIX = 'class10t4:saved:v1:';

const MAX_SAVED_ITEMS = 300;
const VALID_KINDS = new Set<string>(SAVED_ITEM_KINDS);
const VALID_TAGS = new Set<string>(SAVED_COLLECTION_TAGS);

/** Self-contained Vietnamese diacritic stripper so pure helpers stay dependency-free. */
function stripVi(input: string): string {
  if (!input) return '';
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function isSavedItemKind(value: unknown): value is SavedItemKind {
  return typeof value === 'string' && VALID_KINDS.has(value);
}

function isSavedCollectionTag(value: unknown): value is SavedCollectionTag {
  return typeof value === 'string' && VALID_TAGS.has(value);
}

/** Smart default collection tag based on content kind. */
export function defaultTagForKind(kind: SavedItemKind): SavedCollectionTag {
  switch (kind) {
    case 'photo':
      return 'media';
    case 'resource':
    case 'entry':
      return 'study';
    case 'announcement':
    case 'kudos':
    case 'poll':
    default:
      return 'important';
  }
}

/** Deterministic key combining item kind and canonical reference ID. */
export function makeSavedKey(kind: SavedItemKind, refId: string): string {
  return `${kind}:${String(refId ?? '').trim()}`;
}

function sanitizeOptionalText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function sanitizeRoute(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('/') || trimmed.length > 240) return null;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  return trimmed;
}

function sanitizeRouteParams(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length === 0) return undefined;
  const clean: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of entries) {
    if (count >= 12) break;
    const key = k.trim();
    if (!key || key.length > 64 || typeof v !== 'string') continue;
    const val = v.trim();
    if (val.length > 256) continue;
    clean[key] = val;
    count += 1;
  }
  return count > 0 ? clean : undefined;
}

function sanitizeIsoTimestamp(raw: unknown, fallbackIso: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso;
}

/**
 * Normalize, validate, sanitize URLs, deduplicate by `makeSavedKey(kind, refId)`,
 * and sort newest-first from raw persisted storage data (array or JSON string).
 */
export function normalizeSavedItems(raw: unknown): SavedItem[] {
  let source: unknown = raw;
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (!trimmed) return [];
    try {
      source = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(source)) return [];

  const fallbackIso = new Date().toISOString();
  const deduped = new Map<string, SavedItem>();

  for (const candidate of source) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const rec = candidate as Record<string, unknown>;
    if (!isSavedItemKind(rec.kind)) continue;

    const refId = sanitizeOptionalText(rec.refId, 180);
    const title = sanitizeOptionalText(rec.title, 200);
    const route = sanitizeRoute(rec.route);
    if (!refId || !title || !route) continue;

    const id = makeSavedKey(rec.kind, refId);
    const tag = isSavedCollectionTag(rec.tag) ? rec.tag : defaultTagForKind(rec.kind);
    const savedAt = sanitizeIsoTimestamp(rec.savedAt, fallbackIso);

    const item: SavedItem = {
      id,
      kind: rec.kind,
      refId,
      title,
      subtitle: sanitizeOptionalText(rec.subtitle, 220),
      preview: sanitizeOptionalText(rec.preview, 400),
      imageUrl: sanitizeHttpUrl(rec.imageUrl),
      url: sanitizeHttpUrl(rec.url),
      author: sanitizeOptionalText(rec.author, 120),
      route,
      routeParams: sanitizeRouteParams(rec.routeParams),
      tag,
      savedAt,
    };

    const existing = deduped.get(id);
    if (!existing || Date.parse(item.savedAt) >= Date.parse(existing.savedAt)) {
      deduped.set(id, item);
    }
  }

  return Array.from(deduped.values())
    .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt))
    .slice(0, MAX_SAVED_ITEMS);
}

/**
 * Filter saved items by kind, collection tag, and diacritic-insensitive
 * Vietnamese search query (multi-word tolerant across title, subtitle, preview, author).
 */
export function filterSavedItems(
  items: readonly SavedItem[],
  filter: SavedItemsFilter = {},
): SavedItem[] {
  const { query = '', kind = 'all', tag = 'all' } = filter;
  const normalizedQuery = stripVi(query);
  const tokens = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];

  return items.filter((item) => {
    if (kind !== 'all' && item.kind !== kind) return false;
    if (tag !== 'all' && item.tag !== tag) return false;
    if (tokens.length === 0) return true;

    const haystack = stripVi(
      `${item.title} ${item.subtitle ?? ''} ${item.preview ?? ''} ${item.author ?? ''}`,
    );
    return tokens.every((token) => haystack.includes(token));
  });
}

function buildSavedItemFromInput(input: SaveItemInput): SavedItem | null {
  if (!isSavedItemKind(input.kind)) return null;
  const refId = sanitizeOptionalText(input.refId, 180);
  const title = sanitizeOptionalText(input.title, 200);
  const route = sanitizeRoute(input.route);
  if (!refId || !title || !route) return null;

  return {
    id: makeSavedKey(input.kind, refId),
    kind: input.kind,
    refId,
    title,
    subtitle: sanitizeOptionalText(input.subtitle, 220),
    preview: sanitizeOptionalText(input.preview, 400),
    imageUrl: sanitizeHttpUrl(input.imageUrl),
    url: sanitizeHttpUrl(input.url),
    author: sanitizeOptionalText(input.author, 120),
    route,
    routeParams: sanitizeRouteParams(input.routeParams),
    tag: isSavedCollectionTag(input.tag) ? input.tag : defaultTagForKind(input.kind),
    savedAt: new Date().toISOString(),
  };
}

const DEFAULT_SAVED_STORE: SavedStoreValue = {
  ready: false,
  items: [],
  count: 0,
  isSaved: () => false,
  toggleSaved: () => false,
  removeSaved: () => {},
  setItemTag: () => {},
  clearSaved: () => {},
};

const SavedContext = createContext<SavedStoreValue>(DEFAULT_SAVED_STORE);

export function SavedProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const storageKey = `${SAVED_STORAGE_PREFIX}${auth.userId || 'local'}`;

  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [items, setItems] = useState<SavedItem[]>([]);
  const itemsRef = useRef<SavedItem[]>([]);
  const storageKeyRef = useRef(storageKey);

  const ready = loadedKey === storageKey;

  useEffect(() => {
    storageKeyRef.current = storageKey;
    let cancelled = false;

    (async () => {
      try {
        const raw = await AsyncStorage.getItem(storageKey);
        if (cancelled) return;
        const normalized = raw ? normalizeSavedItems(raw) : [];
        itemsRef.current = normalized;
        setItems(normalized);
      } catch (err) {
        if (!cancelled) {
          itemsRef.current = [];
          setItems([]);
          reportNonFatal('saved-store', err, 'hydrate');
        }
      } finally {
        if (!cancelled) setLoadedKey(storageKey);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [storageKey]);

  const persistNext = useCallback((next: SavedItem[]) => {
    const key = storageKeyRef.current;
    itemsRef.current = next;
    setItems(next);
    void AsyncStorage.setItem(key, JSON.stringify(next)).catch((err) => {
      if (isStorageQuotaError(err) && next.length > 10) {
        const trimmed = next
          .slice(0, Math.max(10, Math.floor(next.length / 2)))
          .map((item) => ({
            ...item,
            ...(item.subtitle && item.subtitle.length > 100
              ? { subtitle: `${item.subtitle.slice(0, 97)}...` }
              : {}),
            preview: item.preview ? item.preview.slice(0, 120) : undefined,
            imageUrl: undefined,
          }));
        itemsRef.current = trimmed;
        setItems(trimmed);
        void AsyncStorage.setItem(key, JSON.stringify(trimmed)).catch((retryErr) => {
          reportNonFatal('saved-store', retryErr, 'persist-quota-trim');
        });
        return;
      }
      reportNonFatal('saved-store', err, 'persist');
    });
  }, []);

  const savedKeySet = useMemo(() => new Set(items.map((item) => item.id)), [items]);

  const isSaved = useCallback(
    (kind: SavedItemKind, refId: string) => {
      const cleanRef = String(refId ?? '').trim();
      if (!cleanRef) return false;
      return savedKeySet.has(makeSavedKey(kind, cleanRef));
    },
    [savedKeySet],
  );

  const toggleSaved = useCallback(
    (input: SaveItemInput): boolean => {
      const cleanRef = String(input.refId ?? '').trim();
      if (!cleanRef || !isSavedItemKind(input.kind)) return false;

      const key = makeSavedKey(input.kind, cleanRef);
      const current = itemsRef.current;
      const exists = current.some((item) => item.id === key);

      if (exists) {
        persistNext(current.filter((item) => item.id !== key));
        return false;
      }

      const nextItem = buildSavedItemFromInput(input);
      if (!nextItem) return false;

      const next = [nextItem, ...current.filter((item) => item.id !== key)].slice(
        0,
        MAX_SAVED_ITEMS,
      );
      persistNext(next);
      return true;
    },
    [persistNext],
  );

  const removeSaved = useCallback(
    (kind: SavedItemKind, refId: string) => {
      const cleanRef = String(refId ?? '').trim();
      if (!cleanRef) return;
      const key = makeSavedKey(kind, cleanRef);
      const current = itemsRef.current;
      if (!current.some((item) => item.id === key)) return;
      persistNext(current.filter((item) => item.id !== key));
    },
    [persistNext],
  );

  const setItemTag = useCallback(
    (kind: SavedItemKind, refId: string, tag: SavedCollectionTag) => {
      if (!isSavedCollectionTag(tag)) return;
      const cleanRef = String(refId ?? '').trim();
      if (!cleanRef) return;
      const key = makeSavedKey(kind, cleanRef);
      const current = itemsRef.current;
      let changed = false;
      const next = current.map((item) => {
        if (item.id !== key) return item;
        if (item.tag === tag) return item;
        changed = true;
        return { ...item, tag };
      });
      if (changed) persistNext(next);
    },
    [persistNext],
  );

  const clearSaved = useCallback(() => {
    if (itemsRef.current.length === 0) return;
    persistNext([]);
  }, [persistNext]);

  const value = useMemo<SavedStoreValue>(
    () => ({
      ready,
      items,
      count: items.length,
      isSaved,
      toggleSaved,
      removeSaved,
      setItemTag,
      clearSaved,
    }),
    [ready, items, isSaved, toggleSaved, removeSaved, setItemTag, clearSaved],
  );

  return <SavedContext.Provider value={value}>{children}</SavedContext.Provider>;
}

export function useSaved(): SavedStoreValue {
  return useContext(SavedContext);
}
