import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Music2 } from 'lucide-react';
import { getCachedBase64Image, toBase64Image } from '../utils/imageBase64';
import { getThumbnailCandidates, isYouTubeMaxresUrl } from '../utils/thumbnailUrl';
import { isGasEnvironment } from '../utils/ytStreamBridge';

interface SafeImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  src?: string;
  alt?: string;
  fallbackText?: string;
  useBase64?: boolean;
}

export const SafeImage: React.FC<SafeImageProps> = ({
  src,
  alt = '',
  className = '',
  fallbackText,
  useBase64 = true,
  onLoad,
  onError,
  ...props
}) => {
  const isImmediateSrc = (s?: string) =>
    Boolean(s && (s.startsWith('data:') || s.startsWith('blob:') || s.startsWith('/pwa-') || s === '/icon.svg'));

  const candidates = useMemo(() => {
    if (!src) return [];
    const list = getThumbnailCandidates(src);
    return list.length > 0 ? list : [src];
  }, [src]);

  const candidateIdxRef = useRef(0);
  const triedProxyRef = useRef(false);

  const [currentSrc, setCurrentSrc] = useState<string | undefined>(() => {
    if (!src) return undefined;
    if (isImmediateSrc(src)) return src;
    const cached = useBase64 ? getCachedBase64Image(src) : undefined;
    if (cached) return cached;
    if (!useBase64 || (isGasEnvironment() && /^https?:\/\//i.test(src))) {
      return candidates[0] || src;
    }
    return undefined;
  });

  const [isLoading, setIsLoading] = useState<boolean>(() => {
    if (!src || !useBase64) return false;
    if (isImmediateSrc(src)) return false;
    if (isGasEnvironment() && /^https?:\/\//i.test(src)) return false;
    return !getCachedBase64Image(src);
  });
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    candidateIdxRef.current = 0;
    triedProxyRef.current = false;
    setHasError(false);

    if (!src) {
      setCurrentSrc(undefined);
      setIsLoading(false);
      return;
    }

    if (isImmediateSrc(src)) {
      setCurrentSrc(src);
      setIsLoading(false);
      return;
    }

    const firstCandidate = candidates[0] || src;

    if (!useBase64) {
      setCurrentSrc(firstCandidate);
      setIsLoading(false);
      return;
    }

    const cached = getCachedBase64Image(src);
    if (cached) {
      setCurrentSrc(cached);
      setIsLoading(false);
      return;
    }

    // In GAS environment, load external CDN images directly via upgraded high-res URL
    // rather than routing every artwork card through google.script.run.
    if (isGasEnvironment() && /^https?:\/\//i.test(firstCandidate)) {
      setCurrentSrc(firstCandidate);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setCurrentSrc(undefined);

    toBase64Image(src).then((dataUrl) => {
      if (cancelled) return;
      if (dataUrl) {
        setCurrentSrc(dataUrl);
        setIsLoading(false);
      } else {
        if (src.startsWith('/api/shared-offline/cover/') && typeof navigator !== 'undefined' && !navigator.onLine) {
          setCurrentSrc('/pwa-512x512.png');
        } else {
          setCurrentSrc(firstCandidate);
        }
        setIsLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [src, useBase64, candidates]);

  const advanceCandidateOrFallback = (): boolean => {
    const nextIdx = candidateIdxRef.current + 1;
    if (nextIdx < candidates.length) {
      candidateIdxRef.current = nextIdx;
      setCurrentSrc(candidates[nextIdx]);
      return true;
    }
    return false;
  };

  const handleLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    // YouTube serves a tiny 120x90 gray placeholder with HTTP 200 on some maxresdefault URLs
    if (
      isYouTubeMaxresUrl(currentSrc) &&
      img.naturalWidth > 0 &&
      img.naturalWidth <= 120 &&
      img.naturalHeight <= 90
    ) {
      if (advanceCandidateOrFallback()) {
        return;
      }
    }
    onLoad?.(e);
  };

  const handleError = (e: React.SyntheticEvent<HTMLImageElement>) => {
    if (advanceCandidateOrFallback()) {
      return;
    }
    if (src && !triedProxyRef.current) {
      triedProxyRef.current = true;
      if (src.startsWith('/api/shared-offline/cover/')) {
        setCurrentSrc('/pwa-512x512.png');
        return;
      }
      if (!isGasEnvironment() && src.startsWith('http')) {
        const proxyTarget = candidates[candidates.length - 1] || src;
        setCurrentSrc(`/api/proxy/image?url=${encodeURIComponent(proxyTarget)}`);
        return;
      }
    }
    if (src?.startsWith('/api/shared-offline/cover/') && currentSrc !== '/pwa-512x512.png') {
      setCurrentSrc('/pwa-512x512.png');
      return;
    }
    setHasError(true);
    onError?.(e);
  };

  if (isLoading) {
    return (
      <div
        className={`bg-neutral-900/90 animate-pulse flex items-center justify-center overflow-hidden select-none ${className}`}
        aria-label={alt || fallbackText}
      >
        <Music2 className="w-1/3 h-1/3 opacity-20 text-neutral-500 shrink-0" />
      </div>
    );
  }

  if (!currentSrc || hasError) {
    return (
      <div
        className={`bg-neutral-900 border border-neutral-800 flex flex-col items-center justify-center text-neutral-600 overflow-hidden select-none ${className}`}
        title={alt || fallbackText}
      >
        <Music2 className="w-1/2 h-1/2 opacity-30 text-red-500/50 shrink-0" />
        {fallbackText && (
          <span className="text-[10px] mt-1 text-center font-medium text-neutral-400 line-clamp-1 px-1">
            {fallbackText}
          </span>
        )}
      </div>
    );
  }

  return (
    <img
      src={currentSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      onLoad={handleLoad}
      onError={handleError}
      className={className}
      loading="lazy"
      {...props}
    />
  );
};
