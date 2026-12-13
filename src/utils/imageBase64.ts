import {
  getThumbnailCandidates,
  isYouTubeMaxresUrl,
} from './thumbnailUrl';

const MAX_CLIENT_CACHE = 400;
const base64Cache = new Map<string, string>();
const inFlightRequests = new Map<string, Promise<string | undefined>>();

function setCache(key: string, value: string) {
  if (base64Cache.size >= MAX_CLIENT_CACHE) {
    const oldestKey = base64Cache.keys().next().value;
    if (oldestKey) {
      base64Cache.delete(oldestKey);
    }
  }
  base64Cache.set(key, value);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to convert blob to base64 data URL'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

function estimateBase64Bytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return dataUrl.length;
  return Math.floor(((dataUrl.length - commaIdx - 1) * 3) / 4);
}

function isLikelyYouTubePlaceholder(url: string, dataUrl: string): boolean {
  // YouTube returns a 120x90 ~1.1KB gray placeholder for missing maxresdefault
  if (isYouTubeMaxresUrl(url) && estimateBase64Bytes(dataUrl) < 2200) {
    return true;
  }
  return false;
}

export function getCachedBase64Image(rawSrc?: string): string | undefined {
  if (!rawSrc) return undefined;
  if (rawSrc.startsWith('data:') || rawSrc.startsWith('blob:')) {
    return rawSrc;
  }
  const candidates = getThumbnailCandidates(rawSrc);
  const keysToCheck = [rawSrc, ...candidates];
  if (typeof window !== 'undefined') {
    const gasAssets = (window as any).__GAS_LOCAL_ASSETS__;
    if (gasAssets) {
      for (const k of keysToCheck) {
        if (gasAssets[k]) return gasAssets[k];
      }
    }
  }
  for (const k of keysToCheck) {
    const hit = base64Cache.get(k);
    if (hit) return hit;
  }
  return undefined;
}

async function fetchSingleCandidateBase64(targetCandidate: string): Promise<string | undefined> {
  const isLocal =
    targetCandidate.startsWith('/') ||
    targetCandidate.startsWith('./') ||
    (typeof window !== 'undefined' && targetCandidate.startsWith(window.location.origin));

  if (isLocal && !targetCandidate.startsWith('/api/proxy/image')) {
    const res = await fetch(targetCandidate, { signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      const blob = await res.blob();
      return await blobToDataUrl(blob);
    }
  }

  const targetUrl = targetCandidate.startsWith('/api/proxy/image')
    ? targetCandidate.includes('format=base64')
      ? targetCandidate
      : `${targetCandidate}${targetCandidate.includes('?') ? '&' : '?'}format=base64`
    : `/api/proxy/image?url=${encodeURIComponent(targetCandidate)}&format=base64`;

  const proxyRes = await fetch(targetUrl, { signal: AbortSignal.timeout(6000) });
  if (!proxyRes.ok) return undefined;

  const contentType = proxyRes.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await proxyRes.json();
    if (typeof data?.base64 === 'string' && data.base64.startsWith('data:')) {
      return data.base64;
    }
    return undefined;
  }

  const blob = await proxyRes.blob();
  return await blobToDataUrl(blob);
}

export async function toBase64Image(rawSrc?: string): Promise<string | undefined> {
  if (!rawSrc) return undefined;
  const trimmed = rawSrc.trim();
  if (!trimmed) return undefined;

  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed;
  }

  const cachedHit = getCachedBase64Image(trimmed);
  if (cachedHit) {
    setCache(trimmed, cachedHit);
    return cachedHit;
  }

  const existingPromise = inFlightRequests.get(trimmed);
  if (existingPromise) {
    return existingPromise;
  }

  const promise = (async (): Promise<string | undefined> => {
    try {
      const candidates = getThumbnailCandidates(trimmed);
      const list = candidates.length > 0 ? candidates : [trimmed];

      for (const cand of list) {
        try {
          const dataUrl = await fetchSingleCandidateBase64(cand);
          if (!dataUrl) continue;
          if (isLikelyYouTubePlaceholder(cand, dataUrl) && list.length > 1) {
            continue;
          }
          setCache(trimmed, dataUrl);
          if (cand !== trimmed) setCache(cand, dataUrl);
          return dataUrl;
        } catch {
          // try next high-res -> fallback candidate
        }
      }

      return undefined;
    } catch {
      return undefined;
    } finally {
      inFlightRequests.delete(trimmed);
    }
  })();

  inFlightRequests.set(trimmed, promise);
  return promise;
}
