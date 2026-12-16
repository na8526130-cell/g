import { kvCache } from './kvCache.js';
import { normalizeArtistName } from '../utils/artistNames.js';
import type { SupportedRegionCode } from './discoveryPro.js';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const YT_SEARCH_PARAMS: Record<string, string> = {
  song: 'EgWKAQIIAWoKEAMQBBAJEAoQBQ==',
  video: 'EgWKAQIQAWoKEAMQBBAJEAoQBQ==',
  album: 'EgWKAQIYAWoKEAMQBBAJEAoQBQ==',
  artist: 'EgWKAQIgAWoKEAMQBBAJEAoQBQ==',
  playlist: 'EgWKAQIoAWoKEAMQBBAJEAoQBQ==',
};

interface YtClientConfig {
  clientVersion: string;
  visitorData: string;
}

export function getRegionLocale(gl: SupportedRegionCode | string): { hl: string; gl: string } {
  const r = String(gl || 'JP').trim().toUpperCase();
  if (r === 'US' || r === 'GLOBAL') return { hl: 'en', gl: 'US' };
  if (r === 'KR') return { hl: 'ko', gl: 'KR' };
  if (r === 'GB') return { hl: 'en', gl: 'GB' };
  return { hl: 'ja', gl: 'JP' };
}

function upgradeThumbUrl(rawUrl: string): string {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  if (
    /https?:\/\/(?:i\d*|img)\.ytimg\.com\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\/(?:hqdefault|mqdefault|default|sddefault)\.(?:jpg|jpeg|webp)/i.test(
      url
    )
  ) {
    return url.replace(/\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\/[^/?#]+/i, '/vi/$1/maxresdefault.jpg');
  }
  if (/(?:googleusercontent\.com|ggpht\.com)\//i.test(url)) {
    if (/=w\d+-h\d+[^/?&]*/i.test(url)) {
      return url.replace(/=w\d+-h\d+[^/?&]*/i, '=w1200-h1200-l90-rj');
    }
    if (/=s\d+[^/?&]*/i.test(url)) {
      return url.replace(/=s\d+([^/?&]*)/i, '=s1200$1');
    }
  }
  return url;
}

function pickBestThumb(thumbObj: any): string {
  const list =
    thumbObj?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    thumbObj?.thumbnails ||
    (Array.isArray(thumbObj) ? thumbObj : []);
  if (!Array.isArray(list) || !list.length) return '';
  let best = list[list.length - 1];
  let maxW = Number(best?.width || 0);
  for (const t of list) {
    const w = Number(t?.width || 0);
    if (w > maxW) {
      maxW = w;
      best = t;
    }
  }
  return upgradeThumbUrl(best?.url || list[0]?.url || '');
}

function extractRunsText(node: any): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node.simpleText === 'string') return node.simpleText;
  if (Array.isArray(node.runs)) {
    return node.runs.map((r: any) => r?.text || '').join('');
  }
  return '';
}

function parseDurationToSeconds(durationText: string): number {
  if (!durationText) return 0;
  const parts = durationText.split(':').map((p) => parseInt(p, 10));
  if (parts.length === 2) return (parts[0] || 0) * 60 + (parts[1] || 0);
  if (parts.length === 3) return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
  return 0;
}

function isMusicMetaBadge(txt: string): boolean {
  return /^(曲|ビデオ|動画|アルバム|シングル|ep|アーティスト|プレイリスト|ライブ|ポッドキャスト|エピソード|ラジオ|song|songs|video|videos|album|albums|single|singles|artist|artists|playlist|playlists|podcast|episode|mix)$/i.test(
    String(txt || '').trim()
  );
}

function findRenderers(node: any, targetKey: string, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) findRenderers(node[i], targetKey, out);
    return out;
  }
  if (node[targetKey]) out.push(node[targetKey]);
  for (const k of Object.keys(node)) {
    if (k !== targetKey && typeof node[k] === 'object') {
      findRenderers(node[k], targetKey, out);
    }
  }
  return out;
}

async function getYtMusicClientConfig(forceRefresh = false): Promise<YtClientConfig> {
  const cacheKey = 'ytm_client_cfg_server_v1';
  if (!forceRefresh) {
    const cached = kvCache.get<YtClientConfig>(cacheKey);
    if (cached && cached.clientVersion) return cached;
  }

  const cfg: YtClientConfig = {
    clientVersion: '1.20261208.11.00',
    visitorData: '',
  };

  try {
    const htmlRes = await fetch('https://music.youtube.com/', {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
        Cookie: 'SOCS=CAI',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const cvMatch = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/);
      if (cvMatch?.[1]) cfg.clientVersion = cvMatch[1];
      const vdMatch = html.match(/"VISITOR_DATA"\s*:\s*"([^"]+)"/);
      if (vdMatch?.[1]) cfg.visitorData = vdMatch[1];
    }
  } catch {}

  if (!cfg.visitorData) {
    try {
      const vRes = await fetch('https://youtubei.googleapis.com/youtubei/v1/visitor_id?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: cfg.clientVersion,
              hl: 'ja',
              gl: 'JP',
            },
          },
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (vRes.ok) {
        const vJson: any = await vRes.json().catch(() => null);
        const vid = vJson?.visitorData || vJson?.responseContext?.visitorData || '';
        if (vid) cfg.visitorData = String(vid);
      }
    } catch {}
  }

  if (cfg.visitorData) {
    kvCache.set(cacheKey, cfg, 1800);
  }
  return cfg;
}

export async function serverYtMusicPostWithRegion(
  endpoint: string,
  payload: Record<string, any>,
  gl: SupportedRegionCode | string = 'JP',
  throwOnError = false
): Promise<any> {
  const locale = getRegionLocale(gl);
  let cfg = await getYtMusicClientConfig(false);
  const hosts = ['youtubei.googleapis.com', 'www.googleapis.com', 'music.youtube.com'];
  let lastErr: Error | null = null;

  const strategies = [
    { refreshCfg: false, useVisitor: true },
    { refreshCfg: false, useVisitor: false },
    { refreshCfg: true, useVisitor: true },
  ];

  for (const st of strategies) {
    if (st.refreshCfg) {
      cfg = await getYtMusicClientConfig(true);
    }
    const visitorId = st.useVisitor ? cfg.visitorData || '' : '';

    for (const host of hosts) {
      const isGoogleApis = host.includes('googleapis.com');
      const clientObj: Record<string, any> = {
        clientName: 'WEB_REMIX',
        clientVersion: cfg.clientVersion || '1.20261208.11.00',
        hl: locale.hl,
        gl: locale.gl,
      };
      if (visitorId) clientObj.visitorData = visitorId;
      const body = {
        context: { client: clientObj },
        ...(payload || {}),
      };

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'Accept-Language': `${locale.hl},en-US;q=0.9,en;q=0.8`,
      };
      if (visitorId) headers['X-Goog-Visitor-Id'] = visitorId;
      if (!isGoogleApis) {
        headers['User-Agent'] = BROWSER_UA;
        headers.Origin = 'https://music.youtube.com';
        headers.Referer = 'https://music.youtube.com/';
        headers['X-Origin'] = 'https://music.youtube.com';
        headers['X-Goog-Api-Format-Version'] = '2';
        headers.Cookie = 'SOCS=CAI';
      }

      const url = `https://${host}/youtubei/v1/${endpoint}?prettyPrint=false`;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(7500),
        });
        const rawText = (await res.text()).trim();
        if (res.ok && rawText.startsWith('{')) {
          const parsed = JSON.parse(rawText);
          if (parsed && !parsed.error) return parsed;
          lastErr = new Error(parsed?.error?.message || 'InnerTube API error');
        } else {
          lastErr = new Error(`InnerTube HTTP ${res.status}`);
        }
      } catch (err: any) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }
  }

  if (throwOnError && lastErr) throw lastErr;
  return {};
}

async function serverYtWebPostWithRegion(
  endpoint: string,
  payload: Record<string, any>,
  gl: SupportedRegionCode | string = 'JP'
): Promise<any> {
  const locale = getRegionLocale(gl);
  const hosts = ['youtubei.googleapis.com', 'www.googleapis.com', 'www.youtube.com'];

  for (const host of hosts) {
    const isGoogleApis = host.includes('googleapis.com');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept-Language': `${locale.hl},en-US;q=0.9,en;q=0.8`,
    };
    if (!isGoogleApis) {
      headers['User-Agent'] = BROWSER_UA;
      headers.Origin = 'https://www.youtube.com';
      headers.Referer = 'https://www.youtube.com/';
      headers.Cookie = 'SOCS=CAI';
    }
    try {
      const res = await fetch(`https://${host}/youtubei/v1/${endpoint}?prettyPrint=false`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: '2.20260623.01.00',
              hl: locale.hl,
              gl: locale.gl,
            },
          },
          ...(payload || {}),
        }),
        signal: AbortSignal.timeout(7000),
      });
      const text = (await res.text()).trim();
      if (res.ok && text.startsWith('{')) {
        const json = JSON.parse(text);
        if (json && !json.error) return json;
      }
    } catch {}
  }
  return {};
}

export interface RestParsedItem {
  id: string;
  videoId: string;
  browseId: string;
  title: string;
  artist: string;
  artistId?: string;
  album: string;
  albumId?: string;
  year: string;
  subscribers: string;
  views: string;
  itemCount: string;
  duration: string;
  durationSeconds: number;
  thumbnail: string;
}

function parseMusicListItem(item: any, defaultArtist = ''): RestParsedItem | null {
  if (!item) return null;
  const flex = item.flexColumns || [];
  const col0Runs: any[] = flex[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const col1Runs: any[] = flex[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const col2Runs: any[] = flex[2]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs || [];
  const title = col0Runs.map((r) => r?.text || '').join('').trim();

  const videoId: string =
    item.playlistItemData?.videoId ||
    col0Runs[0]?.navigationEndpoint?.watchEndpoint?.videoId ||
    item.navigationEndpoint?.watchEndpoint?.videoId ||
    item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.videoId ||
    '';

  const browseId: string =
    item.navigationEndpoint?.browseEndpoint?.browseId ||
    col0Runs[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
    item.navigationEndpoint?.watchPlaylistEndpoint?.playlistId ||
    '';

  const id = videoId || browseId;
  if (!id || !title) return null;

  let artist = '';
  let artistId = '';
  let album = '';
  let albumId = '';
  let duration = '';
  let year = '';
  let subscribers = '';
  let views = '';
  let itemCount = '';

  for (const r of [...col1Runs, ...col2Runs]) {
    const txt = String(r?.text || '').trim();
    if (!txt || txt === '•' || txt === '・') continue;
    const navBrowse = r?.navigationEndpoint?.browseEndpoint;
    if (navBrowse?.browseId) {
      if (navBrowse.browseId.startsWith('UC')) {
        if (!artistId) {
          artist = txt;
          artistId = navBrowse.browseId;
        }
        continue;
      }
      if ((navBrowse.browseId.startsWith('MPREb_') || navBrowse.browseId.startsWith('OLAK5uy_')) && !album) {
        album = txt;
        albumId = navBrowse.browseId;
        continue;
      }
    }
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(txt)) {
      duration = txt;
      continue;
    }
    const ym = txt.match(/^(\d{4})年?$/);
    if (ym) {
      year = ym[1];
      continue;
    }
    if (/月間視聴者|チャンネル登録|subscribers|listeners/i.test(txt)) {
      subscribers = txt;
      continue;
    }
    if (/回視聴|再生|views|plays|人が視聴中/i.test(txt)) {
      views = txt;
      continue;
    }
    if (/\d+\s*(?:曲|tracks|songs|videos|本の動画)/i.test(txt)) {
      itemCount = txt;
      continue;
    }
    if (isMusicMetaBadge(txt) || /^\d+$/.test(txt)) {
      continue;
    }
    if (!artist) {
      artist = txt;
    }
  }

  if (!duration && item.fixedColumns?.[0]) {
    const fx = item.fixedColumns[0].musicResponsiveListItemFixedColumnRenderer;
    duration = extractRunsText(fx?.text);
  }

  return {
    id,
    videoId,
    browseId,
    title,
    artist: normalizeArtistName(artist || defaultArtist || (browseId.startsWith('UC') ? title : '')),
    artistId: artistId || (browseId.startsWith('UC') ? browseId : undefined),
    album,
    albumId: albumId || undefined,
    year,
    subscribers,
    views,
    itemCount,
    duration,
    durationSeconds: parseDurationToSeconds(duration),
    thumbnail:
      pickBestThumb(item.thumbnail) ||
      (videoId ? `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg` : ''),
  };
}

function parseMusicCardItem(card: any, defaultArtist = ''): RestParsedItem | null {
  if (!card) return null;
  const title = extractRunsText(card.title).trim();
  const onTap = card.onTap || card.title?.runs?.[0]?.navigationEndpoint || {};
  const videoId: string = onTap.watchEndpoint?.videoId || '';
  const browseId: string =
    onTap.browseEndpoint?.browseId || onTap.watchPlaylistEndpoint?.playlistId || '';
  const id = videoId || browseId;
  if (!id || !title) return null;

  const subRuns: any[] = card.subtitle?.runs || [];
  let artist = '';
  let artistId = '';
  let subscribers = '';
  let year = '';
  let views = '';
  let duration = '';

  for (const r of subRuns) {
    const txt = String(r?.text || '').trim();
    if (!txt || txt === '•' || txt === '・') continue;
    const nb = r?.navigationEndpoint?.browseEndpoint;
    if (nb?.browseId?.startsWith('UC')) {
      artist = txt;
      artistId = nb.browseId;
      continue;
    }
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(txt)) {
      duration = txt;
      continue;
    }
    const ym = txt.match(/^(\d{4})年?$/);
    if (ym) {
      year = ym[1];
      continue;
    }
    if (/月間視聴者|チャンネル登録|subscribers|listeners/i.test(txt)) {
      subscribers = txt;
      continue;
    }
    if (/回視聴|再生|views|plays/i.test(txt)) {
      views = txt;
      continue;
    }
    if (!isMusicMetaBadge(txt) && !artist && !/^\d+$/.test(txt)) {
      artist = txt;
    }
  }

  return {
    id,
    videoId,
    browseId,
    title,
    artist: normalizeArtistName(artist || defaultArtist || (browseId.startsWith('UC') ? title : '')),
    artistId: artistId || (browseId.startsWith('UC') ? browseId : undefined),
    album: '',
    year,
    subscribers,
    views,
    itemCount: '',
    duration,
    durationSeconds: parseDurationToSeconds(duration),
    thumbnail:
      pickBestThumb(card.thumbnail) ||
      (videoId ? `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg` : ''),
  };
}

function parseWebVideoRenderer(v: any): RestParsedItem | null {
  if (!v?.videoId) return null;
  const title = extractRunsText(v.title).trim();
  if (!title) return null;
  const ownerRuns = v.ownerText?.runs || v.longBylineText?.runs || [];
  const artist = normalizeArtistName(
    extractRunsText(v.ownerText) || extractRunsText(v.longBylineText) || 'Artist'
  );
  const artistId = ownerRuns[0]?.navigationEndpoint?.browseEndpoint?.browseId || undefined;
  const duration = extractRunsText(v.lengthText);
  return {
    id: v.videoId,
    videoId: v.videoId,
    browseId: '',
    title,
    artist,
    artistId,
    album: '',
    year: '',
    subscribers: '',
    views: extractRunsText(v.shortViewCountText) || extractRunsText(v.viewCountText),
    itemCount: '',
    duration,
    durationSeconds: parseDurationToSeconds(duration),
    thumbnail:
      pickBestThumb(v.thumbnail) || `https://i.ytimg.com/vi/${v.videoId}/maxresdefault.jpg`,
  };
}

function matchesSearchType(item: RestParsedItem, filterType: string): boolean {
  if (!item?.id) return false;
  const bId = String(item.browseId || '');
  if (filterType === 'artist') return bId.startsWith('UC');
  if (filterType === 'album') return bId.startsWith('MPREb_') || bId.startsWith('OLAK5uy_');
  if (filterType === 'playlist') {
    return bId.startsWith('VL') || bId.startsWith('PL') || bId.startsWith('RD');
  }
  if (filterType === 'song' || filterType === 'video') return Boolean(item.videoId);
  return true;
}

export async function serverSearchYtMusicRest(
  query: string,
  type: 'song' | 'video' | 'album' | 'artist' | 'playlist',
  gl: SupportedRegionCode | string = 'JP'
): Promise<RestParsedItem[]> {
  const q = String(query || '').trim();
  if (!q) return [];
  const normType = YT_SEARCH_PARAMS[type] ? type : 'song';
  const out: RestParsedItem[] = [];
  const seen = new Set<string>();

  const collect = (respData: any) => {
    if (!respData || typeof respData !== 'object') return;
    for (const card of findRenderers(respData, 'musicCardShelfRenderer')) {
      const cp = parseMusicCardItem(card);
      if (!cp || !cp.id || seen.has(cp.id) || !matchesSearchType(cp, normType)) continue;
      seen.add(cp.id);
      out.push(cp);
    }
    for (const it of findRenderers(respData, 'musicResponsiveListItemRenderer')) {
      const p = parseMusicListItem(it);
      if (!p || !p.id || seen.has(p.id) || !matchesSearchType(p, normType)) continue;
      seen.add(p.id);
      out.push(p);
    }
  };

  const data = await serverYtMusicPostWithRegion(
    'search',
    { query: q, params: YT_SEARCH_PARAMS[normType] },
    gl,
    false
  );
  collect(data);

  if (out.length === 0) {
    const unfiltered = await serverYtMusicPostWithRegion('search', { query: q }, gl, false);
    collect(unfiltered);
  }

  if (out.length === 0 && (normType === 'song' || normType === 'video')) {
    const webQ = normType === 'song' ? `${q} official audio` : q;
    const webData = await serverYtWebPostWithRegion('search', { query: webQ }, gl);
    for (const v of findRenderers(webData, 'videoRenderer')) {
      const pv = parseWebVideoRenderer(v);
      if (pv && pv.id && !seen.has(pv.id)) {
        seen.add(pv.id);
        out.push(pv);
      }
    }
  }

  if (out.length === 0 && (normType === 'album' || normType === 'artist')) {
    const songFallback = await serverYtMusicPostWithRegion(
      'search',
      { query: q, params: YT_SEARCH_PARAMS.song },
      gl,
      false
    );
    for (const it of findRenderers(songFallback, 'musicResponsiveListItemRenderer')) {
      const p = parseMusicListItem(it);
      if (!p) continue;
      if (normType === 'album' && p.albumId && p.album && !seen.has(p.albumId)) {
        seen.add(p.albumId);
        out.push({
          id: p.albumId,
          browseId: p.albumId,
          videoId: '',
          title: p.album,
          artist: p.artist,
          artistId: p.artistId,
          album: p.album,
          albumId: p.albumId,
          year: p.year || '',
          subscribers: '',
          views: '',
          itemCount: '',
          duration: '',
          durationSeconds: 0,
          thumbnail: p.thumbnail,
        });
      } else if (normType === 'artist' && p.artistId && p.artist && !seen.has(p.artistId)) {
        seen.add(p.artistId);
        out.push({
          id: p.artistId,
          browseId: p.artistId,
          videoId: '',
          title: p.artist,
          artist: p.artist,
          artistId: p.artistId,
          album: '',
          year: '',
          subscribers: '',
          views: '',
          itemCount: '',
          duration: '',
          durationSeconds: 0,
          thumbnail: p.thumbnail,
        });
      }
    }
  }

  return out;
}

export function formatRestSearchItem(
  item: RestParsedItem,
  type: 'song' | 'video' | 'album' | 'artist' | 'playlist'
): any {
  if (type === 'song') {
    return {
      type: 'song',
      id: item.id,
      title: item.title,
      artist: item.artist,
      artistId: item.artistId,
      album: item.album,
      albumId: item.albumId,
      duration: item.duration,
      durationSeconds: item.durationSeconds,
      thumbnail: item.thumbnail,
    };
  }
  if (type === 'artist') {
    return {
      type: 'artist',
      id: item.id,
      name: normalizeArtistName(item.title || item.artist),
      subscribers: item.subscribers || '',
      thumbnail: item.thumbnail,
    };
  }
  if (type === 'album') {
    return {
      type: 'album',
      id: item.id,
      title: item.title,
      artist: item.artist,
      year: item.year || '',
      thumbnail: item.thumbnail,
    };
  }
  if (type === 'playlist') {
    return {
      type: 'playlist',
      id: item.id,
      title: item.title,
      author: normalizeArtistName(item.artist || ''),
      itemCount: item.itemCount || '',
      thumbnail: item.thumbnail,
    };
  }
  return {
    type: 'video',
    id: item.id,
    title: item.title,
    artist: item.artist,
    views: item.views || '',
    duration: item.duration || '',
    thumbnail: item.thumbnail,
  };
}

export async function serverGetSearchSuggestionsRest(
  query: string,
  gl: SupportedRegionCode | string = 'JP'
): Promise<string[]> {
  const data = await serverYtMusicPostWithRegion(
    'music/get_search_suggestions',
    { input: query },
    gl,
    false
  );
  const flat: string[] = [];
  const seen = new Set<string>();
  for (const r of findRenderers(data, 'searchSuggestionRenderer')) {
    const text = extractRunsText(r?.suggestion).trim();
    if (!text || text.includes('\uFFFD')) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    flat.push(text);
    if (flat.length >= 10) break;
  }
  return flat;
}
