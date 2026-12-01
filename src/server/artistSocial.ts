import { kvCache } from './kvCache.js';

export interface ArtistSocialLinks {
  xHandle?: string;
  xUrl?: string;
  instagramHandle?: string;
  instagramUrl?: string;
  officialUrl?: string;
}

const RESERVED_X_HANDLES = new Set([
  'search',
  'explore',
  'home',
  'intent',
  'share',
  'hashtag',
  'i',
  'settings',
  'privacy',
  'tos',
  'login',
  'signup',
  'compose',
  'notifications',
  'messages',
  'about',
  'help',
]);

const RESERVED_IG_HANDLES = new Set([
  'explore',
  'p',
  'reel',
  'reels',
  'stories',
  'accounts',
  'about',
  'tv',
  'direct',
  'developer',
  'legal',
]);

const USER_AGENT = 'KotoPlayer/1.0 (artist-social-lookup)';

function sanitizeXHandle(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  let value = raw.trim();
  const urlMatch = value.match(/(?:x\.com|twitter\.com)\/(@?[A-Za-z0-9_]{1,30})(?:[/?#]|$)/i);
  if (urlMatch) {
    value = urlMatch[1];
  }
  value = value.replace(/^@+/, '').trim();
  if (!/^[A-Za-z0-9_]{1,30}$/.test(value)) return undefined;
  if (RESERVED_X_HANDLES.has(value.toLowerCase())) return undefined;
  return value;
}

function sanitizeIgHandle(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  let value = raw.trim();
  const urlMatch = value.match(/instagram\.com\/(@?[A-Za-z0-9._]{1,40})(?:[/?#]|$)/i);
  if (urlMatch) {
    value = urlMatch[1];
  }
  value = value.replace(/^@+/, '').trim();
  if (!/^[A-Za-z0-9._]{1,40}$/.test(value)) return undefined;
  if (RESERVED_IG_HANDLES.has(value.toLowerCase())) return undefined;
  return value;
}

function sanitizeHttpUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

function formatSocialLinks(input: {
  xHandle?: string;
  instagramHandle?: string;
  officialUrl?: string;
}): ArtistSocialLinks {
  const xHandle = sanitizeXHandle(input.xHandle);
  const instagramHandle = sanitizeIgHandle(input.instagramHandle);
  const officialUrl = sanitizeHttpUrl(input.officialUrl);
  return {
    ...(xHandle ? { xHandle, xUrl: `https://x.com/${xHandle}` } : {}),
    ...(instagramHandle
      ? {
          instagramHandle,
          instagramUrl: `https://www.instagram.com/${instagramHandle}/`,
        }
      : {}),
    ...(officialUrl ? { officialUrl } : {}),
  };
}

// Instant lookup for verified artists (avoids external requests on most-visited artist pages)
const VERIFIED_ARTIST_SOCIAL: Record<
  string,
  { xHandle?: string; instagramHandle?: string; officialUrl?: string }
> = {
  uc84rm0a3gimyxptqp5o_jrw: {
    xHandle: 'officialhige',
    instagramHandle: 'officialhigedandism',
    officialUrl: 'https://higedan.com/',
  },
  'official髭男dism': {
    xHandle: 'officialhige',
    instagramHandle: 'officialhigedandism',
    officialUrl: 'https://higedan.com/',
  },
  'official hige dandism': {
    xHandle: 'officialhige',
    instagramHandle: 'officialhigedandism',
    officialUrl: 'https://higedan.com/',
  },
  vaundy: {
    xHandle: 'vaundy_engawa',
    instagramHandle: 'vaundy_engawa',
    officialUrl: 'https://vaundy.jp/',
  },
  'mrs. green apple': {
    xHandle: 'AORINGOHUZIN',
    instagramHandle: 'mgaband',
    officialUrl: 'https://mrsgreenapple.com/',
  },
  'mrs green apple': {
    xHandle: 'AORINGOHUZIN',
    instagramHandle: 'mgaband',
    officialUrl: 'https://mrsgreenapple.com/',
  },
  yoasobi: {
    xHandle: 'YOASOBI_staff',
    instagramHandle: 'yoasobi_staff_',
    officialUrl: 'https://www.yoasobi-music.jp/',
  },
  'king gnu': {
    xHandle: 'kinggnu_jp',
    instagramHandle: 'kinggnu.jp',
    officialUrl: 'https://kinggnu.jp/',
  },
  米津玄師: {
    xHandle: 'hachi_08',
    instagramHandle: 'hachi_08',
    officialUrl: 'https://reissuerecords.net/',
  },
  'kenshi yonezu': {
    xHandle: 'hachi_08',
    instagramHandle: 'hachi_08',
    officialUrl: 'https://reissuerecords.net/',
  },
  ado: {
    xHandle: 'ado1024imokenp',
    instagramHandle: 'ado1024sweetpotet',
    officialUrl: 'https://www.universal-music.co.jp/ado',
  },
};

function extractSocialFromText(text?: string): ArtistSocialLinks {
  if (!text) return {};
  const xMatch = text.match(/https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/(@?[A-Za-z0-9_]{1,30})/i);
  const igMatch = text.match(/https?:\/\/(?:www\.)?instagram\.com\/(@?[A-Za-z0-9._]{1,40})/i);
  return formatSocialLinks({
    xHandle: xMatch?.[1],
    instagramHandle: igMatch?.[1],
  });
}

function readWikidataSocialFromClaims(claims: Record<string, any>): ArtistSocialLinks {
  const xRaw = claims?.P2002?.[0]?.mainsnak?.datavalue?.value;
  const igRaw = claims?.P2003?.[0]?.mainsnak?.datavalue?.value;
  const siteRaw = claims?.P856?.[0]?.mainsnak?.datavalue?.value;
  return formatSocialLinks({
    xHandle: typeof xRaw === 'string' ? xRaw : undefined,
    instagramHandle: typeof igRaw === 'string' ? igRaw : undefined,
    officialUrl: typeof siteRaw === 'string' ? siteRaw : undefined,
  });
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 4500): Promise<any | null> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trim().startsWith('{')) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function fetchWikidataByEntityId(qid: string): Promise<ArtistSocialLinks> {
  if (!/^Q\d+$/.test(qid)) return {};
  const ent = await fetchJsonWithTimeout(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${encodeURIComponent(
      qid
    )}`
  );
  const claims = ent?.entities?.[qid]?.claims;
  if (!claims) return {};
  return readWikidataSocialFromClaims(claims);
}

async function searchWikidataCandidates(
  artistName: string,
  lang: 'ja' | 'en',
  artistId?: string
): Promise<ArtistSocialLinks> {
  const searchUrl =
    `https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json` +
    `&language=${lang}&uselang=${lang}&type=item&limit=5&search=${encodeURIComponent(artistName)}`;
  const searchRes = await fetchJsonWithTimeout(searchUrl);
  const ids: string[] = (searchRes?.search || [])
    .map((x: any) => String(x.id || ''))
    .filter((id: string) => /^Q\d+$/.test(id));

  if (ids.length === 0) return {};

  const entRes = await fetchJsonWithTimeout(
    `https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims|descriptions|labels&languages=ja|en&ids=${encodeURIComponent(
      ids.join('|')
    )}`
  );
  if (!entRes?.entities) return {};

  const normTarget = artistName.trim().toLowerCase();
  let bestScore = -Infinity;
  let bestLinks: ArtistSocialLinks = {};

  for (const id of ids) {
    const entity = entRes.entities[id];
    const claims = entity?.claims || {};
    const social = readWikidataSocialFromClaims(claims);
    if (!social.xHandle && !social.instagramHandle && !social.officialUrl) continue;

    let score = 0;
    const ytIds: string[] = (claims.P2397 || [])
      .map((c: any) => c?.mainsnak?.datavalue?.value)
      .filter((v: any) => typeof v === 'string');
    if (artistId && ytIds.includes(artistId)) {
      score += 100;
    }

    if (claims.P434?.length) score += 20; // MusicBrainz artist ID
    if (claims.P1902?.length || claims.P2850?.length) score += 15; // Spotify / Apple Music artist ID

    const desc = `${entity?.descriptions?.ja?.value || ''} ${entity?.descriptions?.en?.value || ''}`;
    if (
      /歌手|バンド|ミュージシャン|ユニット|グループ|シンガー|ラッパー|アイドル|作曲家|音楽|singer|band|musician|group|duo|rapper|songwriter|composer|producer|dj|vocalist|idol/i.test(
        desc
      )
    ) {
      score += 12;
    }
    if (
      /アルバム|楽曲|曲|シングル|ツアー|映画|テレビ|漫画|アニメ|album|song|single|tour|film|episode|manga|novel/i.test(
        desc
      )
    ) {
      score -= 50;
    }

    const labelJa = String(entity?.labels?.ja?.value || '').trim().toLowerCase();
    const labelEn = String(entity?.labels?.en?.value || '').trim().toLowerCase();
    if (labelJa === normTarget || labelEn === normTarget) {
      score += 6;
    }

    if (social.xHandle) score += 4;

    if (score >= 12 && score > bestScore) {
      bestScore = score;
      bestLinks = social;
    }
  }

  return bestLinks;
}

async function lookupMusicBrainzSocial(artistName: string): Promise<ArtistSocialLinks> {
  const searchUrl = `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(
    artistName
  )}&limit=3&fmt=json`;
  const searchRes = await fetchJsonWithTimeout(searchUrl, 2500);
  const topArtist = searchRes?.artists?.[0];
  if (!topArtist?.id || Number(topArtist.score || 0) < 85) return {};

  const detailUrl = `https://musicbrainz.org/ws/2/artist/${encodeURIComponent(
    topArtist.id
  )}?inc=url-rels&fmt=json`;
  const detail = await fetchJsonWithTimeout(detailUrl, 2500);
  const relations: any[] = detail?.relations || [];

  let xHandle: string | undefined;
  let instagramHandle: string | undefined;
  let officialUrl: string | undefined;
  let wikidataQid: string | undefined;

  for (const rel of relations) {
    const resource = String(rel?.url?.resource || '');
    const relType = String(rel?.type || '').toLowerCase();
    if (!resource) continue;

    if (!xHandle && /(?:x\.com|twitter\.com)\//i.test(resource)) {
      xHandle = sanitizeXHandle(resource);
    } else if (!instagramHandle && /instagram\.com\//i.test(resource)) {
      instagramHandle = sanitizeIgHandle(resource);
    } else if (!officialUrl && relType === 'official homepage') {
      officialUrl = sanitizeHttpUrl(resource);
    } else if (!wikidataQid && relType === 'wikidata') {
      const m = resource.match(/\/(Q\d+)$/);
      if (m) wikidataQid = m[1];
    }
  }

  let merged = formatSocialLinks({ xHandle, instagramHandle, officialUrl });
  if (!merged.xHandle && wikidataQid) {
    const wdLinks = await fetchWikidataByEntityId(wikidataQid);
    merged = {
      ...wdLinks,
      ...merged,
      xHandle: merged.xHandle || wdLinks.xHandle,
      xUrl: merged.xUrl || wdLinks.xUrl,
      instagramHandle: merged.instagramHandle || wdLinks.instagramHandle,
      instagramUrl: merged.instagramUrl || wdLinks.instagramUrl,
      officialUrl: merged.officialUrl || wdLinks.officialUrl,
    };
  }

  return merged;
}

export async function resolveArtistSocialLinks(
  artistName: string,
  artistId?: string,
  description?: string
): Promise<ArtistSocialLinks> {
  const cleanName = artistName.trim();
  const normId = (artistId || '').trim().toLowerCase();
  const normName = cleanName.toLowerCase();

  const known =
    (normId && VERIFIED_ARTIST_SOCIAL[normId]) ||
    (normName && VERIFIED_ARTIST_SOCIAL[normName]);
  if (known) {
    return formatSocialLinks(known);
  }

  const fromDescription = extractSocialFromText(description);
  if (!cleanName || normName === 'artist') {
    return fromDescription;
  }

  const cacheKey = `artist_social_v3_${normId}_${normName}`;
  const cached = kvCache.get<ArtistSocialLinks>(cacheKey);
  if (cached) {
    return {
      ...fromDescription,
      ...cached,
    };
  }

  let resolved: ArtistSocialLinks = await searchWikidataCandidates(cleanName, 'ja', artistId);

  const compactCjkName =
    /\s/.test(cleanName) && /[\u3040-\u30ff\u4e00-\u9faf]/.test(cleanName)
      ? cleanName.replace(/\s+/g, '')
      : '';
  if (!resolved.xHandle && compactCjkName) {
    const compactResolved = await searchWikidataCandidates(compactCjkName, 'ja', artistId);
    resolved = {
      ...compactResolved,
      ...resolved,
      xHandle: resolved.xHandle || compactResolved.xHandle,
      xUrl: resolved.xUrl || compactResolved.xUrl,
      instagramHandle: resolved.instagramHandle || compactResolved.instagramHandle,
      instagramUrl: resolved.instagramUrl || compactResolved.instagramUrl,
      officialUrl: resolved.officialUrl || compactResolved.officialUrl,
    };
  }

  if (!resolved.xHandle && /[A-Za-z]/.test(cleanName)) {
    const enResolved = await searchWikidataCandidates(cleanName, 'en', artistId);
    resolved = {
      ...enResolved,
      ...resolved,
      xHandle: resolved.xHandle || enResolved.xHandle,
      xUrl: resolved.xUrl || enResolved.xUrl,
      instagramHandle: resolved.instagramHandle || enResolved.instagramHandle,
      instagramUrl: resolved.instagramUrl || enResolved.instagramUrl,
      officialUrl: resolved.officialUrl || enResolved.officialUrl,
    };
  }

  if (!resolved.xHandle && !fromDescription.xHandle) {
    const mbResolved = await lookupMusicBrainzSocial(compactCjkName || cleanName);
    resolved = {
      ...mbResolved,
      ...resolved,
      xHandle: resolved.xHandle || mbResolved.xHandle,
      xUrl: resolved.xUrl || mbResolved.xUrl,
      instagramHandle: resolved.instagramHandle || mbResolved.instagramHandle,
      instagramUrl: resolved.instagramUrl || mbResolved.instagramUrl,
      officialUrl: resolved.officialUrl || mbResolved.officialUrl,
    };
  }

  const combined: ArtistSocialLinks = {
    ...fromDescription,
    ...resolved,
    xHandle: resolved.xHandle || fromDescription.xHandle,
    xUrl: resolved.xUrl || fromDescription.xUrl,
    instagramHandle: resolved.instagramHandle || fromDescription.instagramHandle,
    instagramUrl: resolved.instagramUrl || fromDescription.instagramUrl,
    officialUrl: resolved.officialUrl || fromDescription.officialUrl,
  };

  const hasAny = Boolean(combined.xUrl || combined.instagramUrl || combined.officialUrl);
  if (hasAny) {
    kvCache.set(cacheKey, combined, 7 * 24 * 3600);
  }

  return combined;
}
