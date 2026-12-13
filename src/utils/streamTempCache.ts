/**
 * Temporary Stream Cache (RAM LRU + IndexedDB TTL cache)
 * Caches HLS media segments, short-lived HLS playlists, and direct byte-range
 * stream chunks so replay, seeking, Audio/MV switching, and offline conversion
 * respond instantaneously without re-downloading over the bridge.
 */

const STREAM_CACHE_DB = 'kaito_temp_stream_cache_v1';
const STREAM_CACHE_STORE = 'chunks';
const STREAM_CACHE_VERSION = 1;

const MAX_RAM_BYTES = 32 * 1024 * 1024; // 32 MB RAM LRU
const MAX_RAM_ENTRIES = 80;
const MAX_IDB_BYTES = 110 * 1024 * 1024; // 110 MB persistent temp cache
const MAX_IDB_ENTRIES = 160;

export const STREAM_TTL_SEGMENT_MS = 25 * 60 * 1000; // 25 min for audio/video chunks
export const STREAM_TTL_MANIFEST_MS = 5 * 60 * 1000; // 5 min for HLS m3u8 playlists

export interface CachedStreamEntry {
  key: string;
  kind: 'binary' | 'text';
  buffer?: ArrayBuffer;
  text?: string;
  contentType: string;
  contentLength: number;
  byteSize: number;
  expiresAt: number;
  touchedAt: number;
}

const ramCache = new Map<string, CachedStreamEntry>();
let ramTotalBytes = 0;
let idbPromise: Promise<IDBDatabase | null> | null = null;
let lastSweepAt = 0;

function extractYtPathParam(pathname: string, name: string): string {
  const regex = new RegExp(`/${name}/([^/?#]+)`, 'i');
  const m = pathname.match(regex);
  return m?.[1] ? decodeURIComponent(m[1]) : '';
}

export function buildStreamCacheKey(rawUrl: string, kind: 'binary' | 'text'): string {
  const s = String(rawUrl || '').trim();
  if (!s) return `${kind}:empty`;

  try {
    const u = new URL(s);
    const host = u.hostname.toLowerCase();
    const isGoogleVideo =
      host.includes('googlevideo.com') ||
      u.pathname.includes('/videoplayback') ||
      u.pathname.includes('/api/manifest/');

    if (isGoogleVideo) {
      const id = u.searchParams.get('id') || extractYtPathParam(u.pathname, 'id');
      const itag = u.searchParams.get('itag') || extractYtPathParam(u.pathname, 'itag');
      const lmt = u.searchParams.get('lmt') || extractYtPathParam(u.pathname, 'lmt');
      const sq = u.searchParams.get('sq') || extractYtPathParam(u.pathname, 'sq');
      const range = u.searchParams.get('range') || extractYtPathParam(u.pathname, 'range');
      const dur = u.searchParams.get('dur') || extractYtPathParam(u.pathname, 'dur');
      const fileTail = u.pathname.split('/').slice(-2).join('/');

      if (id && (itag || sq || range || u.pathname.includes('manifest'))) {
        return `gv:${kind}:id=${id}:itag=${itag}:lmt=${lmt}:sq=${sq}:range=${range}:dur=${dur}:${fileTail}`;
      }
    }
    return `url:${kind}:${u.origin}${u.pathname}${u.search}`;
  } catch {
    return `raw:${kind}:${s}`;
  }
}

function evictRamIfNeeded(): void {
  while (
    (ramCache.size > MAX_RAM_ENTRIES || ramTotalBytes > MAX_RAM_BYTES) &&
    ramCache.size > 0
  ) {
    const oldestKey = ramCache.keys().next().value;
    if (!oldestKey) break;
    const removed = ramCache.get(oldestKey);
    ramCache.delete(oldestKey);
    if (removed) {
      ramTotalBytes = Math.max(0, ramTotalBytes - removed.byteSize);
    }
  }
}

function setRamEntry(entry: CachedStreamEntry): void {
  const existing = ramCache.get(entry.key);
  if (existing) {
    ramTotalBytes = Math.max(0, ramTotalBytes - existing.byteSize);
    ramCache.delete(entry.key);
  }
  ramCache.set(entry.key, entry);
  ramTotalBytes += entry.byteSize;
  evictRamIfNeeded();
}

function openStreamCacheDb(): Promise<IDBDatabase | null> {
  if (idbPromise) return idbPromise;

  idbPromise = new Promise((resolve) => {
    try {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(null);
        return;
      }
      const req = window.indexedDB.open(STREAM_CACHE_DB, STREAM_CACHE_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STREAM_CACHE_STORE)) {
          const store = db.createObjectStore(STREAM_CACHE_STORE, { keyPath: 'key' });
          store.createIndex('expiresAt', 'expiresAt', { unique: false });
          store.createIndex('touchedAt', 'touchedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return idbPromise;
}

async function sweepIdbOverflow(db: IDBDatabase): Promise<void> {
  const now = Date.now();
  if (now - lastSweepAt < 30_000) return;
  lastSweepAt = now;

  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STREAM_CACHE_STORE, 'readwrite');
      const store = tx.objectStore(STREAM_CACHE_STORE);
      const allReq = store.getAll();
      allReq.onsuccess = () => {
        const items = (allReq.result || []) as CachedStreamEntry[];
        let total = 0;
        const valid: CachedStreamEntry[] = [];
        for (const item of items) {
          if (!item || item.expiresAt <= now) {
            store.delete(item.key);
          } else {
            total += item.byteSize || 0;
            valid.push(item);
          }
        }
        if (valid.length > MAX_IDB_ENTRIES || total > MAX_IDB_BYTES) {
          valid.sort((a, b) => (a.touchedAt || 0) - (b.touchedAt || 0));
          while (
            valid.length > 0 &&
            (valid.length > MAX_IDB_ENTRIES || total > MAX_IDB_BYTES)
          ) {
            const victim = valid.shift();
            if (!victim) break;
            total -= victim.byteSize || 0;
            store.delete(victim.key);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {}
}

export async function getTempCachedStream(
  rawUrl: string,
  kind: 'binary' | 'text'
): Promise<CachedStreamEntry | null> {
  const key = buildStreamCacheKey(rawUrl, kind);
  const now = Date.now();

  // 1. Check fast RAM LRU
  const ramHit = ramCache.get(key);
  if (ramHit) {
    if (ramHit.expiresAt > now) {
      ramHit.touchedAt = now;
      ramCache.delete(key);
      ramCache.set(key, ramHit);
      return ramHit;
    }
    ramTotalBytes = Math.max(0, ramTotalBytes - ramHit.byteSize);
    ramCache.delete(key);
  }

  // 2. Check persistent temp IndexedDB cache
  try {
    const db = await openStreamCacheDb();
    if (!db) return null;

    const record = await new Promise<CachedStreamEntry | null>((resolve) => {
      try {
        const tx = db.transaction(STREAM_CACHE_STORE, 'readonly');
        const req = tx.objectStore(STREAM_CACHE_STORE).get(key);
        req.onsuccess = () => resolve((req.result as CachedStreamEntry) || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });

    if (!record) return null;
    if (record.expiresAt <= now) {
      try {
        const tx = db.transaction(STREAM_CACHE_STORE, 'readwrite');
        tx.objectStore(STREAM_CACHE_STORE).delete(key);
      } catch {}
      return null;
    }

    record.touchedAt = now;
    setRamEntry(record);
    return record;
  } catch {
    return null;
  }
}

export async function putTempCachedStream(
  rawUrl: string,
  kind: 'binary' | 'text',
  payload: {
    buffer?: ArrayBuffer;
    text?: string;
    contentType?: string;
    contentLength?: number;
    ttlMs?: number;
  }
): Promise<void> {
  const key = buildStreamCacheKey(rawUrl, kind);
  const now = Date.now();

  let byteSize = 0;
  let storedBuffer: ArrayBuffer | undefined;
  let storedText: string | undefined;

  if (kind === 'binary') {
    if (!payload.buffer || payload.buffer.byteLength === 0) return;
    // Clone so consumer transfers or detaches don't corrupt cache
    storedBuffer = payload.buffer.slice(0);
    byteSize = storedBuffer.byteLength;
    // Skip caching single oversized files (> 12 MB) into temp chunk cache
    if (byteSize > 12 * 1024 * 1024) return;
  } else {
    if (!payload.text) return;
    storedText = payload.text;
    byteSize = storedText.length * 2;
    if (byteSize > 2 * 1024 * 1024) return;
  }

  const defaultTtl =
    kind === 'text' ? STREAM_TTL_MANIFEST_MS : STREAM_TTL_SEGMENT_MS;
  const entry: CachedStreamEntry = {
    key,
    kind,
    buffer: storedBuffer,
    text: storedText,
    contentType: payload.contentType || (kind === 'binary' ? 'application/octet-stream' : 'text/plain'),
    contentLength: payload.contentLength || byteSize,
    byteSize,
    expiresAt: now + (payload.ttlMs || defaultTtl),
    touchedAt: now,
  };

  setRamEntry(entry);

  try {
    const db = await openStreamCacheDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STREAM_CACHE_STORE, 'readwrite');
        tx.objectStore(STREAM_CACHE_STORE).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    void sweepIdbOverflow(db);
  } catch {}
}

export async function clearTempStreamCache(): Promise<void> {
  ramCache.clear();
  ramTotalBytes = 0;
  try {
    const db = await openStreamCacheDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STREAM_CACHE_STORE, 'readwrite');
        tx.objectStore(STREAM_CACHE_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {}
}
