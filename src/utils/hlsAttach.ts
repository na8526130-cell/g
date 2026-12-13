import Hls, {
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
} from 'hls.js';
import { bridgeFetch } from './ytStreamBridge';
import {
  getTempCachedStream,
  putTempCachedStream,
  STREAM_TTL_MANIFEST_MS,
  STREAM_TTL_SEGMENT_MS,
} from './streamTempCache';

const activeHlsMap = new WeakMap<HTMLMediaElement, Hls>();
const attachedUrlMap = new WeakMap<HTMLMediaElement, string>();
let probeVideoEl: HTMLVideoElement | null = null;
let probeAudioEl: HTMLAudioElement | null = null;

export function isHlsStreamUrl(url: string, mimeType?: string): boolean {
  const m = String(mimeType || '').toLowerCase();
  if (m.includes('mpegurl')) return true;
  const u = String(url || '');
  if (!u || u.startsWith('blob:') || u.startsWith('data:')) return false;
  return (
    /\.m3u8(\?|$)/i.test(u) ||
    u.includes('/hls_variant/') ||
    u.includes('/hls_playlist/')
  );
}

export function supportsNativeHlsMedia(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    if (!probeVideoEl) probeVideoEl = document.createElement('video');
    if (!probeAudioEl) probeAudioEl = document.createElement('audio');
    return (
      probeVideoEl.canPlayType('application/vnd.apple.mpegurl') !== '' ||
      probeAudioEl.canPlayType('application/vnd.apple.mpegurl') !== ''
    );
  } catch {
    return false;
  }
}

export function canPlayHlsStream(): boolean {
  return supportsNativeHlsMedia() || Hls.isSupported();
}

export function getAttachedMediaUrl(el: HTMLMediaElement | null | undefined): string {
  if (!el) return '';
  return attachedUrlMap.get(el) || el.getAttribute('src') || el.src || '';
}

export function detachHlsFromElement(el: HTMLMediaElement | null | undefined): void {
  if (!el) return;
  const existing = activeHlsMap.get(el);
  if (existing) {
    try {
      existing.destroy();
    } catch {}
    activeHlsMap.delete(el);
  }
  attachedUrlMap.delete(el);
}

function appendRangeParam(rawUrl: string, start: number, end: number): string {
  try {
    const u = new URL(rawUrl);
    u.searchParams.set('range', `${start}-${end}`);
    return u.toString();
  } catch {
    const cleaned = rawUrl.replace(/([?&])range=[^&]*&?/i, '$1').replace(/[?&]$/, '');
    return cleaned + (cleaned.includes('?') ? '&' : '?') + `range=${start}-${end}`;
  }
}

function createEmptyStats(): LoaderStats {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: now, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
  };
}

class BridgeHlsLoader implements Loader<LoaderContext> {
  public context: LoaderContext | null = null;
  public stats: LoaderStats = createEmptyStats();
  private abortCtrl: AbortController | null = null;

  constructor(_config: any) {}

  public destroy(): void {
    this.abort();
    this.context = null;
  }

  public abort(): void {
    this.stats.aborted = true;
    if (this.abortCtrl) {
      try {
        this.abortCtrl.abort();
      } catch {}
      this.abortCtrl = null;
    }
  }

  public load(
    context: LoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<LoaderContext>
  ): void {
    this.context = context;
    this.stats = createEmptyStats();
    const startTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.stats.loading.start = startTs;

    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    let targetUrl = context.url;
    if (
      typeof context.rangeStart === 'number' &&
      typeof context.rangeEnd === 'number' &&
      context.rangeEnd >= context.rangeStart
    ) {
      targetUrl = appendRangeParam(targetUrl, context.rangeStart, context.rangeEnd);
    }

    const isArrayBuf = context.responseType === 'arraybuffer';
    const cacheKind: 'binary' | 'text' = isArrayBuf ? 'binary' : 'text';
    const timeoutMs =
      config?.loadPolicy?.maxLoadTimeMs ||
      config?.timeout ||
      20000;

    (async () => {
      const cached = await getTempCachedStream(targetUrl, cacheKind);
      if (this.stats.aborted) return;

      if (cached) {
        const cachedData = isArrayBuf
          ? (cached.buffer ? cached.buffer.slice(0) : new ArrayBuffer(0))
          : (cached.text || '');
        const byteLen = isArrayBuf
          ? (cachedData as ArrayBuffer).byteLength
          : String(cachedData).length;
        if (byteLen > 0) {
          const endTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
          this.stats.loading.first = endTs;
          this.stats.loading.end = endTs;
          this.stats.loaded = byteLen;
          this.stats.total = cached.contentLength || byteLen;
          this.stats.chunkCount = 1;
          this.stats.bwEstimate = 50_000_000;
          callbacks.onSuccess(
            {
              url: context.url,
              data: cachedData,
              code: 200,
            },
            this.stats,
            context,
            null
          );
          return;
        }
      }

      const res = await bridgeFetch(targetUrl, {
        method: 'GET',
        asArrayBuffer: isArrayBuf,
        timeoutMs: Math.max(8000, Math.min(30000, timeoutMs)),
        signal: ctrl.signal,
      });

      if (this.stats.aborted) return;
      const endTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this.stats.loading.first = endTs;
      this.stats.loading.end = endTs;

      const data = isArrayBuf ? res.buffer || new ArrayBuffer(0) : res.text || '';
      const byteLen = isArrayBuf
        ? (data as ArrayBuffer).byteLength
        : String(data).length;
      this.stats.loaded = byteLen;
      this.stats.total = res.contentLength || byteLen;
      this.stats.chunkCount = 1;

      if (byteLen > 0 && (res.status || 200) < 400) {
        void putTempCachedStream(targetUrl, cacheKind, {
          buffer: isArrayBuf ? (data as ArrayBuffer) : undefined,
          text: isArrayBuf ? undefined : String(data),
          contentType: res.contentType,
          contentLength: res.contentLength || byteLen,
          ttlMs: isArrayBuf ? STREAM_TTL_SEGMENT_MS : STREAM_TTL_MANIFEST_MS,
        });
      }

      callbacks.onSuccess(
        {
          url: context.url,
          data,
          code: res.status || 200,
        },
        this.stats,
        context,
        null
      );
    })().catch((err: any) => {
      if (this.stats.aborted || err?.name === 'AbortError') {
        callbacks.onAbort?.(this.stats, context, null);
        return;
      }
      const msg = String(err?.message || err || 'Network error');
      if (msg.includes('タイムアウト')) {
        callbacks.onTimeout(this.stats, context, null);
        return;
      }
      const codeMatch = msg.match(/HTTP\s+(\d+)/i);
      const code = codeMatch ? Number(codeMatch[1]) : 0;
      callbacks.onError({ code, text: msg }, context, null, this.stats);
    });
  }
}

export function attachMediaSourceUrl(
  el: HTMLMediaElement,
  url: string,
  opts: {
    mimeType?: string;
    requireCors?: boolean;
    onHlsFatalError?: (message: string) => void;
    onHlsManifestParsed?: () => void;
  } = {}
): void {
  detachHlsFromElement(el);
  attachedUrlMap.set(el, url);

  const isLocalLike =
    !url ||
    url.startsWith('blob:') ||
    url.startsWith('data:') ||
    url.startsWith('/') ||
    (typeof window !== 'undefined' && url.startsWith(window.location.origin));

  if (isHlsStreamUrl(url, opts.mimeType)) {
    if (supportsNativeHlsMedia()) {
      el.setAttribute('referrerpolicy', 'no-referrer');
      if (!opts.requireCors || isLocalLike) {
        el.removeAttribute('crossorigin');
      } else {
        el.crossOrigin = 'anonymous';
      }
      el.src = url;
      el.load();
      return;
    }

    if (Hls.isSupported()) {
      // hls.js attaches a same-origin MediaSource blob: URL so CORS attribute must not block it
      el.removeAttribute('crossorigin');
      const useBridge = /^https?:\/\//i.test(url) && !isLocalLike;
      const hls = new Hls({
        ...(useBridge ? { loader: BridgeHlsLoader as any } : {}),
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 30,
        maxBufferLength: 30,
      });
      activeHlsMap.set(el, hls);

      let recoveredMediaOnce = false;
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        opts.onHlsManifestParsed?.();
      });
      hls.on(Hls.Events.ERROR, (_ev, data) => {
        if (!data?.fatal) return;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredMediaOnce) {
          recoveredMediaOnce = true;
          try {
            hls.recoverMediaError();
            return;
          } catch {}
        }
        if (activeHlsMap.get(el) === hls) {
          detachHlsFromElement(el);
          opts.onHlsFatalError?.(data.details || 'HLS stream fatal error');
        }
      });

      hls.loadSource(url);
      hls.attachMedia(el);
      return;
    }
  }

  el.setAttribute('referrerpolicy', 'no-referrer');
  if (!opts.requireCors || isLocalLike) {
    el.removeAttribute('crossorigin');
  } else {
    el.crossOrigin = 'anonymous';
  }
  el.src = url;
  el.load();
}
