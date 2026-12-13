/**
 * High-resolution thumbnail candidate resolver & placeholder guard.
 * Mirrors backend coverEmbed logic on the client so every artwork/thumbnail
 * renders in crisp HD (`maxresdefault` / `=w1200` / `1400x1400`) with seamless
 * fallback when a video lacks maxresdefault (404 or 120x90 gray placeholder).
 */

export function isYouTubeThumbnailUrl(url?: string | null): boolean {
  if (!url) return false;
  return /https?:\/\/(?:i\d*|img)\.ytimg\.com\/vi(?:_webp)?\/[A-Za-z0-9_-]{11}\//i.test(url);
}

export function isYouTubeMaxresUrl(url?: string | null): boolean {
  if (!url) return false;
  return /https?:\/\/(?:i\d*|img)\.ytimg\.com\/vi(?:_webp)?\/[A-Za-z0-9_-]{11}\/maxresdefault\./i.test(
    url
  );
}

export function getThumbnailCandidates(rawUrl?: string | null): string[] {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return [];
  if (
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('/assets/') ||
    trimmed.startsWith('/pwa-') ||
    trimmed === '/icon.svg'
  ) {
    return [trimmed];
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return [trimmed];
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return [trimmed];
  }

  const host = parsed.hostname.toLowerCase();
  const candidates: string[] = [];

  // 1. YouTube thumbnails: maxresdefault (1280x720) -> sddefault (640x480) -> hqdefault (480x360)
  if (/(?:^|\.)ytimg\.com$/i.test(host)) {
    const ytMatch = parsed.pathname.match(
      /\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\/([a-z0-9_]+)\.(?:jpg|jpeg|webp)/i
    );
    if (ytMatch?.[1]) {
      const vid = ytMatch[1];
      const variant = ytMatch[2].toLowerCase();
      candidates.push(`https://i.ytimg.com/vi/${vid}/maxresdefault.jpg`);
      if (
        variant !== 'maxresdefault' &&
        variant !== 'sddefault' &&
        variant !== 'hqdefault' &&
        variant !== 'mqdefault' &&
        variant !== 'default'
      ) {
        candidates.push(trimmed);
      }
      candidates.push(`https://i.ytimg.com/vi/${vid}/sddefault.jpg`);
      candidates.push(`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`);
      return [...new Set(candidates)];
    }
  }

  // 2. Google / YouTube Music artwork: upgrade =w60/120/226/544 or =s176 up to 1200px
  if (/(?:^|\.)(?:googleusercontent\.com|ggpht\.com)$/i.test(host)) {
    if (/=w\d+-h\d+[^/?&]*/i.test(trimmed)) {
      candidates.push(
        trimmed.replace(/=w\d+-h\d+[^/?&]*/i, '=w1200-h1200-l90-rj'),
        trimmed.replace(/=w\d+-h\d+[^/?&]*/i, '=w720-h720-l90-rj')
      );
    }
    if (/=s\d+[^/?&]*/i.test(trimmed)) {
      candidates.push(
        trimmed.replace(/=s\d+([^/?&]*)/i, '=s1200$1'),
        trimmed.replace(/=s\d+[^/?&]*/i, '=s720')
      );
    }
    candidates.push(trimmed);
    return [...new Set(candidates)];
  }

  // 3. Apple / iTunes artwork: upgrade 60/100px URLs up to 1400x1400 / 600x600
  if (/mzstatic\.com$/i.test(host)) {
    const itunesPattern = /\/\d+x\d+bb(?:-\d+)?\.(?:jpg|jpeg|png|webp)(\?.*)?$/i;
    if (itunesPattern.test(trimmed)) {
      candidates.push(
        trimmed.replace(itunesPattern, '/1400x1400bb.jpg'),
        trimmed.replace(itunesPattern, '/600x600bb.jpg'),
        trimmed
      );
      return [...new Set(candidates)];
    }
  }

  // 4. SoundCloud artwork: upgrade small/large thumbnails to -original / -t500x500
  if (/sndcdn\.com$/i.test(host)) {
    const scPattern =
      /-(?:tiny|small|badge|t67x67|large|t300x300|crop|t500x500)\.(?:jpg|jpeg|png|webp)(\?.*)?$/i;
    if (scPattern.test(trimmed)) {
      candidates.push(
        trimmed.replace(scPattern, '-original.jpg'),
        trimmed.replace(scPattern, '-t500x500.jpg'),
        trimmed
      );
      return [...new Set(candidates)];
    }
  }

  // 5. Bilibili artwork: strip resize suffix (@...w_...h)
  if (/hdslb\.com$/i.test(host)) {
    const biliPattern = /\.(jpg|jpeg|png|webp)@\d+w.*$/i;
    if (biliPattern.test(trimmed)) {
      candidates.push(trimmed.replace(biliPattern, '.$1'), trimmed);
      return [...new Set(candidates)];
    }
  }

  return [trimmed];
}

export function upgradeThumbnailUrl(rawUrl?: string | null): string {
  const candidates = getThumbnailCandidates(rawUrl);
  return candidates[0] || String(rawUrl || '');
}
