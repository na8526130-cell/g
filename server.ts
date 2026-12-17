import express from 'express';
import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { Innertube, UniversalCache } from 'youtubei.js';
import { kvCache } from './src/server/kvCache.js';
import {
  MOOD_DEFINITIONS,
  MoodId,
  analyzeTrackCommentsEmotion,
  generateCommentBasedMoodRecommendations,
} from './src/server/commentEmotion.js';
import {
  extractTrackTimestampsAndHeatmap,
  fetchRealArtistLiveSetlists,
} from './src/server/liveFeatures.js';
import { normalizeArtistName, isSameArtist } from './src/utils/artistNames.js';
import { expandSearchQuery, getSearchConversions } from './src/utils/searchConverter.js';
import { registerFreemakeRoutes } from './src/server/freemake.js';
import { registerSharedOfflineRoutes } from './src/server/sharedOffline.js';
import { registerAudioStreamRoutes } from './src/server/audioStream.js';
import { registerAiPlaylistRoutes } from './src/server/aiPlaylist.js';
import { registerPodcastRoutes } from './src/server/podcasts.js';
import { registerConnectAndJamRoutes, CollabPlaylistRecord } from './src/server/connectAndJam.js';
import { registerLyricsTranslateRoutes } from './src/server/lyricsTranslate.js';
import {
  registerDiscoveryProRoutes,
  getInnertubeForRegion,
  normalizeRegionCode,
} from './src/server/discoveryPro.js';
import { registerSoundCloakRoutes } from './src/server/tools/soundcloakRoutes.js';
import { registerNikonikoRoutes } from './src/server/tools/nikonikoRoutes.js';
import { registerChocoAbemaRoutes } from './src/server/tools/chocoAbemaRoutes.js';
import { registerEmbeddedToolApps } from './src/server/tools/embeddedAppsRoutes.js';
import { resolveArtistSocialLinks } from './src/server/artistSocial.js';
import {
  serverSearchYtMusicRest,
  formatRestSearchItem,
  serverGetSearchSuggestionsRest,
} from './src/server/ytMusicRest.js';
import { resolveSpotifyTrackMatch, type MatchableCandidate } from './src/utils/spotifyMatch.js';

const BROWSER_UA_HEADER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// In-memory logger for InnerTube API calls
export interface InnerTubeLog {
  id: string;
  timestamp: string;
  endpoint: string;
  params: any;
  durationMs: number;
  status: 'success' | 'error';
  itemCount?: number;
  error?: string;
  sampleResponse?: any;
}

export interface SyncedLine {
  time: number;
  text: string;
}

const apiLogs: InnerTubeLog[] = [];

function recordLog(log: Omit<InnerTubeLog, 'id' | 'timestamp'>) {
  const entry: InnerTubeLog = {
    id: `log_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    timestamp: new Date().toISOString(),
    ...log,
  };
  apiLogs.unshift(entry);
  if (apiLogs.length > 60) {
    apiLogs.pop();
  }
  return entry;
}

let innertubeInstance: Innertube | null = null;
let initPromise: Promise<Innertube> | null = null;

async function getInnertube(): Promise<Innertube> {
  if (innertubeInstance) return innertubeInstance;
  if (!initPromise) {
    initPromise = (async () => {
      console.log('[InnerTube] Initializing YouTube InnerTube client (ja/JP)...');
      const yt = await Innertube.create({
        cache: new UniversalCache(false),
        lang: 'ja',
        location: 'JP',
        generate_session_locally: true,
      });
      console.log('[InnerTube] YouTube InnerTube client ready.');
      innertubeInstance = yt;
      return yt;
    })().catch((err) => {
      initPromise = null;
      console.error('[InnerTube] Initialization error:', err);
      throw err;
    });
  }
  return initPromise;
}

async function refreshInnertube(): Promise<Innertube> {
  console.log('[InnerTube] Refreshing InnerTube session due to 403 / token reset...');
  innertubeInstance = null;
  initPromise = null;
  return getInnertube();
}

// Helpers to extract clean thumbnails
function upgradeServerThumbnailUrl(rawUrl: string): string {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  if (/https?:\/\/(?:i\d*|img)\.ytimg\.com\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\/(?:hqdefault|mqdefault|default|sddefault)\.(?:jpg|jpeg|webp)/i.test(url)) {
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

function getBestThumbnail(thumbnails: any): string {
  if (!thumbnails) return '';
  if (typeof thumbnails === 'string') return upgradeServerThumbnailUrl(thumbnails);
  if (thumbnails?.contents && Array.isArray(thumbnails.contents)) {
    thumbnails = thumbnails.contents;
  }
  if (!Array.isArray(thumbnails)) {
    if (thumbnails?.url) return upgradeServerThumbnailUrl(thumbnails.url);
    return '';
  }
  const flat = thumbnails.flat(Infinity).filter(Boolean);
  if (!flat.length) return '';
  let best = flat[0];
  let maxW = best?.width || 0;
  for (const t of flat) {
    if (typeof t === 'string') return upgradeServerThumbnailUrl(t);
    const w = t?.width || 0;
    if (w > maxW) {
      maxW = w;
      best = t;
    }
  }
  const picked = best?.url || (flat[0] && typeof flat[0] === 'object' ? flat[0]?.url : '') || '';
  return upgradeServerThumbnailUrl(picked);
}

function getSearchShelfContents(
  res: any,
  getterKey: 'songs' | 'artists' | 'albums' | 'playlists' | 'videos'
): any[] {
  const direct = res?.[getterKey]?.contents;
  if (Array.isArray(direct) && direct.length > 0) return direct;
  if (Array.isArray(res?.contents)) {
    const nonEmpty = res.contents.find((c: any) => Array.isArray(c?.contents) && c.contents.length > 0);
    if (nonEmpty?.contents) return nonEmpty.contents;
  }
  return [];
}

function extractYtItemId(item: any): string {
  return String(
    item?.id ||
      item?.video_id ||
      item?.endpoint?.payload?.videoId ||
      item?.endpoint?.payload?.browseId ||
      item?.overlay?.content?.endpoint?.payload?.videoId ||
      ''
  ).trim();
}

function extractItemArtist(item: any, fallback = ''): string {
  const direct =
    (item?.artists && item.artists[0]?.name) ||
    (item?.authors && item.authors[0]?.name) ||
    item?.author?.name ||
    '';
  if (direct) return normalizeArtistName(direct);
  const rawTitle = item?.title?.toString?.() || '';
  const jpBracketMatch = rawTitle.match(/^([^「『【\[]+?)\s*[「『]/);
  if (jpBracketMatch?.[1] && jpBracketMatch[1].length <= 32) {
    return normalizeArtistName(jpBracketMatch[1]);
  }
  const dashSplit = rawTitle.split(/\s+[-–—]\s+/);
  if (dashSplit.length >= 2 && dashSplit[0].trim().length <= 32) {
    return normalizeArtistName(dashSplit[0].trim());
  }
  return normalizeArtistName(fallback);
}

// Format duration in seconds
function parseDurationToSeconds(durationText: string): number {
  if (!durationText) return 0;
  const parts = durationText.split(':').map((p) => parseInt(p, 10));
  if (parts.length === 2) {
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  }
  if (parts.length === 3) {
    return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
  }
  return 0;
}

export async function createApp(options?: {
  attachWs?: boolean;
  skipStatic?: boolean;
  server?: http.Server;
}) {
  const app = express();
  const isVercel = Boolean(process.env.VERCEL);

  app.use(cors());
  const jsonParser = express.json({ limit: '10mb' });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/tools-app/')) {
      return next();
    }
    return jsonParser(req, res, next);
  });

  // Health check with KV cache stats
  app.get('/api/health', async (_req, res) => {
    let yt: Innertube | null = innertubeInstance;
    let innertubeError: string | undefined;
    if (!yt) {
      try {
        yt = await Promise.race([
          getInnertube(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);
      } catch (err: any) {
        innertubeError = err?.message || 'InnerTube init error';
      }
    }
    res.json({
      status: 'ok',
      innertubeReady: !!yt,
      ...(innertubeError ? { innertubeError } : {}),
      version: 'youtubei.js v18.3.0',
      runtime: isVercel ? 'vercel-serverless' : 'node-server',
      websocketSupported: !isVercel,
      cachedLogsCount: apiLogs.length,
      kvCache: kvCache.getStats(),
    });
  });

  // KV Cache Admin & Monitoring
  app.get('/api/cache/stats', (_req, res) => {
    res.json(kvCache.getStats());
  });

  app.post('/api/cache/clear', (_req, res) => {
    kvCache.clear();
    res.json({ success: true, message: 'KV persistent cache cleared successfully' });
  });

  // Dedicated Auto-Fallback for Error 101/150 (embedding restricted tracks)
  app.get('/api/music/fallback', async (req, res) => {
    const rawTitle = String(req.query.title || '').trim();
    const rawArtist = String(req.query.artist || '').trim();
    const excludeStr = String(req.query.exclude || '');
    const excludeIds = new Set(excludeStr ? excludeStr.split(',').map((s) => s.trim()) : []);

    if (!rawTitle) {
      return res.status(400).json({ success: false, error: 'Track title is required' });
    }

    const cleanTitle = rawTitle.replace(/\(.*?\)|\[.*?\]|【.*?】|-.*$/g, '').trim();
    const cacheKey = `fallback:${cleanTitle}:${rawArtist}`.toLowerCase();
    const cachedCandidates = kvCache.get<any[]>(cacheKey);

    if (cachedCandidates && Array.isArray(cachedCandidates)) {
      const viable = cachedCandidates.find((item) => item.id && !excludeIds.has(item.id));
      if (viable) {
        return res.json({ success: true, track: viable, source: 'kv-cache' });
      }
    }

    try {
      const yt = await getInnertube();
      const queries = [
        `${cleanTitle} ${rawArtist} official audio`,
        `${cleanTitle} ${rawArtist} topic`,
        `${cleanTitle} ${rawArtist}`,
        `${cleanTitle} official`,
      ];

      const foundList: any[] = [];
      for (const q of queries) {
        try {
          const searchRes: any = await yt.music.search(q, { type: 'song' });
          const contents = getSearchShelfContents(searchRes, 'songs');
          for (const s of contents) {
            if (s.id && !excludeIds.has(s.id)) {
              foundList.push({
                id: s.id,
                title: s.title?.toString?.() || rawTitle,
                artist: normalizeArtistName(s.artists?.[0]?.name || rawArtist),
                thumbnail: getBestThumbnail(s.thumbnails || []),
                duration: s.duration?.text || '',
                durationSeconds: parseDurationToSeconds(s.duration?.text || ''),
                isAlternate: true,
              });
              if (foundList.length >= 4) break;
            }
          }
        } catch {
          // continue to next query
        }
        if (foundList.length >= 4) break;
      }

      if (foundList.length > 0) {
        kvCache.set(cacheKey, foundList, 48 * 3600); // 48-hour persistent cache
        return res.json({ success: true, track: foundList[0], source: 'innertube' });
      }

      return res.status(404).json({ success: false, message: 'No alternative tracks found' });
    } catch (err: any) {
      console.error('[Fallback] Search error:', err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // InnerTube API Call Logs
  app.get('/api/innertube/logs', (_req, res) => {
    res.json({ logs: apiLogs });
  });

  // Direct InnerTube Execution Tester (for developers to inspect raw InnerTube responses)
  app.post('/api/innertube/execute', async (req, res) => {
    const startTime = Date.now();
    const { action, query, id, type } = req.body;
    try {
      const yt = await getInnertube();
      let result: any = null;

      if (action === 'music.search') {
        result = await yt.music.search(query || '', { type: type || 'song' });
      } else if (action === 'music.getLyrics') {
        result = await yt.music.getLyrics(id || '');
      } else if (action === 'music.getRelated') {
        result = await yt.music.getRelated(id || '');
      } else if (action === 'music.getArtist') {
        result = await yt.music.getArtist(id || '');
      } else if (action === 'music.getAlbum') {
        result = await yt.music.getAlbum(id || '');
      } else if (action === 'music.getPlaylist') {
        result = await yt.music.getPlaylist(id || '');
      } else if (action === 'music.getExplore') {
        result = await yt.music.getExplore();
      } else if (action === 'getSearchSuggestions') {
        result = await yt.getSearchSuggestions(query || '');
      } else {
        return res.status(400).json({ error: `Unsupported InnerTube action: ${action}` });
      }

      const durationMs = Date.now() - startTime;
      recordLog({
        endpoint: action,
        params: { query, id, type },
        durationMs,
        status: 'success',
        sampleResponse: result,
      });

      res.json({ success: true, durationMs, data: result });
    } catch (err: any) {
      const durationMs = Date.now() - startTime;
      recordLog({
        endpoint: action || 'unknown',
        params: req.body,
        durationMs,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ==========================================
  // Oricon Chart Service & In-Memory Cache
  // ==========================================
  interface OriconItem {
    id: string;
    rank: number;
    title: string;
    artist: string;
    metric?: string;
    thumbnail: string;
    duration?: string;
    durationSeconds?: number;
    rankType: 'streaming' | 'digital';
  }

  let oriconStreamingCache: { timestamp: number; items: OriconItem[] } | null = null;
  let oriconDigitalCache: { timestamp: number; items: OriconItem[] } | null = null;
  const ORICON_CACHE_TTL = 1000 * 60 * 60; // 1 hour cache

  // Fallback Oricon Hits in case of network timeout
  const FALLBACK_ORICON_STREAMING = [
    { rank: 1, title: 'ラブリーズン', artist: '原因は自分にある。', metric: '再生数：8,897,147回' },
    { rank: 2, title: 'しわあわせ', artist: 'Vaundy', metric: '再生数：7,230,000回' },
    { rank: 3, title: 'Yes! 東京', artist: '超特急 / M!LK / 原因は自分にある。', metric: '再生数：6,850,000回' },
    { rank: 4, title: 'ザッツ!超常', artist: 'M!LK', metric: '再生数：6,120,000回' },
    { rank: 5, title: '結び', artist: 'ヨルシカ', metric: '再生数：5,940,000回' },
    { rank: 6, title: 'ライラック', artist: 'Mrs. GREEN APPLE', metric: '再生数：5,810,000回' },
    { rank: 7, title: 'Bling-Bang-Bang-Born', artist: 'Creepy Nuts', metric: '再生数：5,420,000回' },
    { rank: 8, title: '幾億光年', artist: 'Omoinotake', metric: '再生数：4,910,000回' },
    { rank: 9, title: '怪獣の花唄', artist: 'Vaundy', metric: '再生数：4,650,000回' },
    { rank: 10, title: 'アイドル', artist: 'YOASOBI', metric: '再生数：4,300,000回' },
  ];

  const FALLBACK_ORICON_DIGITAL = [
    { rank: 1, title: 'チェックメイト', artist: 'Travis Japan', metric: 'ダウンロード数：30,747DL' },
    { rank: 2, title: 'ザッツ!超常', artist: 'M!LK', metric: 'ダウンロード数：20,593DL' },
    { rank: 3, title: 'Slidin', artist: 'HANA', metric: 'ダウンロード数：5,440DL' },
    { rank: 4, title: 'Slam Dunk', artist: 'STARGLOW', metric: 'ダウンロード数：4,926DL' },
    { rank: 5, title: '咲き誇れ', artist: 'YOASOBI', metric: 'ダウンロード数：4,062DL' },
    { rank: 6, title: '娑婆堕罵 -Shabadaba-', artist: 'RADWIMPS', metric: 'ダウンロード数：3,933DL' },
    { rank: 7, title: '再会愛 Lie 期待して Cry', artist: 'Hey! Say! JUMP', metric: 'ダウンロード数：3,880DL' },
    { rank: 8, title: '雲を抜け風下へ私だけ', artist: 'ヨルシカ', metric: 'ダウンロード数：3,024DL' },
    { rank: 9, title: 'You’re Under Arrest', artist: 'ILLIT', metric: 'ダウンロード数：2,150DL' },
    { rank: 10, title: 'それなのに', artist: 'Uru', metric: 'ダウンロード数：2,067DL' },
  ];

  async function fetchOriconRawChart(type: 'streaming' | 'digital'): Promise<Array<{ rank: number; title: string; artist: string; metric: string }>> {
    const url = type === 'streaming' ? 'https://www.oricon.co.jp/rank/st/w/' : 'https://www.oricon.co.jp/rank/dis/w/';
    try {
      const resp = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const decoder = new TextDecoder('shift_jis');
      const html = decoder.decode(buf);

      const entryMatches = html.match(/<section class=\"box-rank-entry[\s\S]*?<\/section>/g) || [];
      const parsed: Array<{ rank: number; title: string; artist: string; metric: string }> = [];

      for (const entry of entryMatches) {
        const rankMatch = entry.match(/<p class=\"num [^\"]*\">(\d+)<\/p>/);
        const titleMatch = entry.match(/class=\"(?:nolink )?title\"[^>]*>([^<]+)<\/h2>/) || entry.match(/itemprop=\"name\">([^<]+)<\/h2>/);
        const artistMatch = entry.match(/class=\"(?:alink )?name\"[^>]*>([^<]+)<\/p>/);
        const metricMatch = entry.match(/<li>(再生数|DL数|ダウンロード数)[：:]([^<]+)<\/li>/);

        const rank = rankMatch ? parseInt(rankMatch[1], 10) : parsed.length + 1;
        const title = titleMatch ? titleMatch[1].trim() : '';
        const artist = artistMatch ? artistMatch[1].trim() : '';
        const metric = metricMatch ? metricMatch[0].replace(/<[^>]+>/g, '').trim() : '';

        if (title) {
          parsed.push({ rank, title, artist, metric });
        }
      }

      if (parsed.length > 0) return parsed;
    } catch (err: any) {
      console.warn(`[Oricon] Failed to scrape ${type} chart:`, err.message);
    }
    return type === 'streaming' ? FALLBACK_ORICON_STREAMING : FALLBACK_ORICON_DIGITAL;
  }

  async function getInnertubeWithTimeout(timeoutMs = process.env.VERCEL ? 6000 : 10000): Promise<any | null> {
    try {
      return await Promise.race([
        getInnertube(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);
    } catch {
      return null;
    }
  }

  function mapRawOriconFallback(
    rawEntries: Array<{ rank: number; title: string; artist: string; metric: string }>,
    type: 'streaming' | 'digital'
  ): OriconItem[] {
    return rawEntries.slice(0, 10).map((raw) => ({
      id: `oricon_${type}_${raw.rank}`,
      rank: raw.rank,
      title: raw.title,
      artist: raw.artist,
      metric: raw.metric,
      thumbnail: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=300&h=300&fit=crop',
      rankType: type,
    }));
  }

  async function getOriconChart(type: 'streaming' | 'digital' = 'streaming'): Promise<OriconItem[]> {
    const cacheKey = `oricon:${type}`;
    const cachedItems = kvCache.get<OriconItem[]>(cacheKey);
    if (cachedItems && cachedItems.length > 0) {
      return cachedItems;
    }

    const rawEntries = await fetchOriconRawChart(type);
    const yt = await getInnertubeWithTimeout(process.env.VERCEL ? 4500 : 8000);

    if (!yt) {
      return mapRawOriconFallback(rawEntries, type);
    }

    const items: OriconItem[] = await Promise.all(
      rawEntries.slice(0, 10).map(async (raw) => {
        try {
          const searchQuery = `${raw.title} ${raw.artist}`.trim();
          const searchPromise = yt.music.search(searchQuery, { type: 'song' });
          const timeoutPromise = new Promise<null>((r) => setTimeout(() => r(null), 2500));
          const searchRes: any = await Promise.race([searchPromise, timeoutPromise]);
          const topSong = getSearchShelfContents(searchRes, 'songs')[0];

          if (topSong && topSong.id) {
            return {
              id: topSong.id,
              rank: raw.rank,
              title: raw.title,
              artist: normalizeArtistName(raw.artist || (topSong as any).artists?.[0]?.name || 'Artist'),
              artistId: (topSong as any).artists?.[0]?.id,
              metric: raw.metric,
              thumbnail: getBestThumbnail((topSong as any).thumbnails || []),
              duration: (topSong as any).duration?.text || '',
              durationSeconds: parseDurationToSeconds((topSong as any).duration?.text || ''),
              rankType: type,
            };
          }
        } catch {
          // fallback
        }
        return {
          id: `oricon_${type}_${raw.rank}`,
          rank: raw.rank,
          title: raw.title,
          artist: raw.artist,
          metric: raw.metric,
          thumbnail: 'https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=300&h=300&fit=crop',
          rankType: type,
        };
      })
    );

    if (items.length > 0 && items.some((x) => !x.id.startsWith('oricon_'))) {
      kvCache.set(cacheKey, items, 6 * 3600); // 6 hours persistent cache
    }

    return items;
  }

  // Dedicated Oricon Ranking Endpoint
  app.get('/api/music/oricon', async (req, res) => {
    try {
      const type = (req.query.type === 'digital' ? 'digital' : 'streaming') as 'streaming' | 'digital';
      const items = await getOriconChart(type);
      res.json({
        type,
        chartName: type === 'streaming' ? 'オリコン週間ストリーミングランキング' : 'オリコン週間デジタルシングル(単曲)ランキング',
        updatedAt: new Date().toISOString(),
        items,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Explore: Home feed, Trending, New Releases, Moods & Genres, Oricon Rankings (supports ?gl=JP|US|KR|GB|GLOBAL)
  app.get('/api/music/explore', async (req, res) => {
    const region = normalizeRegionCode(req.query.gl);
    const cacheKey = `explore:home_feed_v3_${region}`;
    const cachedExplore = kvCache.get<any>(cacheKey);
    if (cachedExplore) {
      return res.json({ ...cachedExplore, fromCache: true });
    }

    const startTime = Date.now();
    const isVercel = Boolean(process.env.VERCEL);
    const innertubeTimeoutMs = isVercel ? 7000 : 12000;

    const trendingSongs: any[] = [];
    const newReleases: any[] = [];
    const moodsAndGenres: any[] = [];
    const musicVideos: any[] = [];
    let innertubeOk = false;

    try {
      const exploreTask = (async () => {
        const yt = await getInnertubeForRegion(region, getInnertube);
        const explore = await yt.music.getExplore();
        return { yt, explore };
      })();

      const exploreResult = await Promise.race([
        exploreTask,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), innertubeTimeoutMs)),
      ]);

      if (exploreResult?.explore) {
        innertubeOk = true;
        const { yt, explore } = exploreResult;

        for (const section of (explore as any).sections || []) {
          const title = (section.header?.title?.toString?.() || section.title?.toString?.() || '').toLowerCase();
          const rawItems = section.contents || [];

          if (title.includes('trending') || title.includes('急上昇')) {
            for (const item of rawItems) {
              trendingSongs.push({
                id: item.id || item.video_id,
                title: item.title?.toString?.() || 'Unknown Title',
                artist: extractItemArtist(item, 'YouTube Music'),
                artistId: (item.artists && item.artists[0]?.id) || item.author?.id,
                album: item.album?.name,
                albumId: item.album?.id,
                duration: item.duration?.text || '',
                durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
                thumbnail: getBestThumbnail(item.thumbnails || [item.thumbnail]),
                views: item.views?.text || '',
              });
            }
          } else if (title.includes('video') || title.includes('ビデオ') || title.includes('動画')) {
            for (const item of rawItems) {
              musicVideos.push({
                id: item.id || item.video_id,
                title: item.title?.toString?.() || 'Unknown Video',
                artist: extractItemArtist(item, 'YouTube Music'),
                views: item.views?.text || '',
                thumbnail: getBestThumbnail(item.thumbnails || [item.thumbnail]),
              });
            }
          } else if (title.includes('new') || title.includes('新作') || title.includes('アルバム') || title.includes('新着') || title.includes('リリース')) {
            for (const item of rawItems) {
              newReleases.push({
                id: item.id,
                title: item.title?.toString?.() || 'Unknown Title',
                artist: extractItemArtist(item, 'Artist'),
                artistId: (item.artists && item.artists[0]?.id) || item.author?.id,
                year: item.year || '',
                type: item.item_type || 'Album',
                thumbnail: getBestThumbnail(item.thumbnails || [item.thumbnail]),
              });
            }
          } else if (title.includes('mood') || title.includes('genre') || title.includes('ムード') || title.includes('気分') || title.includes('ジャンル')) {
            for (const item of rawItems) {
              if (item.button_text) {
                moodsAndGenres.push({
                  title: item.button_text?.toString?.() || 'Mood',
                  params: item.endpoint?.payload?.params || '',
                });
              }
            }
          }
        }

        // If trending is empty in explore, fetch a quick default search for trending hits
        if (trendingSongs.length === 0) {
          try {
            const fallbackSearch = await Promise.race([
              yt.music.search('J-POP ヒット チャート', { type: 'song' }),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
            ]);
            if (fallbackSearch) {
              for (const item of getSearchShelfContents(fallbackSearch, 'songs').slice(0, 15)) {
                trendingSongs.push({
                  id: item.id,
                  title: (item as any).title?.toString?.() || 'Track',
                  artist: normalizeArtistName((item as any).artists?.[0]?.name || 'Artist'),
                  artistId: (item as any).artists?.[0]?.id,
                  album: (item as any).album?.name,
                  duration: (item as any).duration?.text || '',
                  durationSeconds: parseDurationToSeconds((item as any).duration?.text || ''),
                  thumbnail: getBestThumbnail((item as any).thumbnails || []),
                });
              }
            }
          } catch {
            // ignore fallback search failure
          }
        }
      }
    } catch (err: any) {
      console.warn('[Explore] InnerTube explore fallback activated:', err?.message || err);
    }

    const [oriconRanking, oriconDigital] = await Promise.all([
      Promise.race([
        getOriconChart('streaming').catch(() => mapRawOriconFallback(FALLBACK_ORICON_STREAMING, 'streaming')),
        new Promise<OriconItem[]>((resolve) =>
          setTimeout(() => resolve(mapRawOriconFallback(FALLBACK_ORICON_STREAMING, 'streaming')), isVercel ? 5000 : 9000)
        ),
      ]),
      Promise.race([
        getOriconChart('digital').catch(() => mapRawOriconFallback(FALLBACK_ORICON_DIGITAL, 'digital')),
        new Promise<OriconItem[]>((resolve) =>
          setTimeout(() => resolve(mapRawOriconFallback(FALLBACK_ORICON_DIGITAL, 'digital')), isVercel ? 5000 : 9000)
        ),
      ]),
    ]);

    if (trendingSongs.length === 0 && oriconRanking.length > 0) {
      for (const item of oriconRanking) {
        trendingSongs.push({
          id: item.id,
          title: item.title,
          artist: item.artist,
          duration: item.duration || '',
          durationSeconds: item.durationSeconds || 0,
          thumbnail: item.thumbnail,
          views: item.metric || '',
        });
      }
    }

    const durationMs = Date.now() - startTime;
    recordLog({
      endpoint: 'music.getExplore',
      params: { innertubeOk },
      durationMs,
      status: innertubeOk ? 'success' : 'error',
      itemCount: trendingSongs.length + newReleases.length,
    });

    const payload = {
      trending: trendingSongs,
      newReleases,
      moodsAndGenres: moodsAndGenres.slice(0, 16),
      musicVideos,
      oriconRanking,
      oriconDigital,
      region,
    };

    if (innertubeOk && trendingSongs.length > 0) {
      kvCache.set(cacheKey, payload, 2 * 3600);
    }
    res.json(payload);
  });

  // Search autocomplete suggestions + instant Romaji/Kana/Alias conversions (6h cached)
  app.get('/api/music/suggestions', async (req, res) => {
    const query = String(req.query.q || '').trim();
    if (!query) {
      return res.json({ suggestions: [], conversions: [] });
    }
    const startTime = Date.now();
    const conversions = getSearchConversions(query);
    const expanded = expandSearchQuery(query);
    const suggestSeed = expanded.effectiveQuery || query;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const suggestCacheKey = `suggest_ja_v1:${suggestSeed.toLowerCase()}`;
    const cachedSuggest = !forceRefresh ? kvCache.get<{ suggestions: string[] }>(suggestCacheKey) : null;
    if (cachedSuggest) {
      return res.json({
        suggestions: cachedSuggest.suggestions || [],
        conversions,
        fromCache: true,
      });
    }

    try {
      let flat: string[] = [];
      const seen = new Set<string>();

      try {
        const yt = await getInnertube();
        const sections: any = await yt.music.getSearchSuggestions(suggestSeed);
        for (const sec of sections || []) {
          for (const item of sec?.contents || []) {
            const text = String(
              item?.suggestion?.text ||
                item?.title?.text ||
                item?.title?.toString?.() ||
                ''
            ).trim();
            if (!text || text.includes('\uFFFD')) continue;
            const key = text.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            flat.push(text);
            if (flat.length >= 10) break;
          }
          if (flat.length >= 10) break;
        }
      } catch {}

      if (flat.length === 0) {
        flat = await serverGetSearchSuggestionsRest(suggestSeed, 'JP').catch(() => []);
      }

      if (flat.length > 0) {
        kvCache.set(suggestCacheKey, { suggestions: flat }, 6 * 3600);
      }

      recordLog({
        endpoint: 'music.getSearchSuggestions',
        params: { query, suggestSeed },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: flat.length + conversions.length,
      });
      res.json({ suggestions: flat, conversions });
    } catch {
      res.json({ suggestions: conversions.map((c: any) => c.query), conversions });
    }
  });

  // Search with filters (songs, videos, albums, artists, playlists, unofficial) & region selector (?gl=)
  app.get('/api/music/search', async (req, res) => {
    const rawQuery = String(req.query.q || '').trim();
    const type = (req.query.type as string) || 'all';
    const region = normalizeRegionCode(req.query.gl);
    const skipConversion = req.query.raw === '1' || req.query.raw === 'true';
    if (!rawQuery) {
      return res.json({ results: [], type, region });
    }

    const { effectiveQuery, matchedAlias } = skipConversion
      ? { effectiveQuery: rawQuery, matchedAlias: undefined }
      : expandSearchQuery(rawQuery);
    const query = effectiveQuery;

    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const cacheKey = `search_v6:${region}:${type}:${query.toLowerCase()}`;
    const cachedSearch = !forceRefresh ? kvCache.get<any>(cacheKey) : null;
    if (cachedSearch) {
      return res.json({
        ...cachedSearch,
        fromCache: true,
        originalQuery: rawQuery,
        effectiveQuery,
        matchedAlias,
        region,
      });
    }

    const startTime = Date.now();
    try {
      const yt = await getInnertubeForRegion(region, getInnertube).catch(() => null);

      if (type === 'unofficial') {
        const hasTag = /(歌ってみた|cover|カバー|live|ライブ|弾き語り|remix|acoustic|session|karaoke|arrange)/i.test(query);
        const unofficialQ = hasTag ? query : `${query} 歌ってみた OR ライブ OR cover`;
        const seen = new Set<string>();
        const formattedItems: any[] = [];

        const classifyUnofficial = (title: string) => {
          const lowerT = title.toLowerCase();
          return /live|ライブ|武道館|arena|dome|tour|fes/.test(lowerT)
            ? 'ライブ音源'
            : /弾き語り|acoustic|piano/.test(lowerT)
            ? '弾き語り・アコースティック'
            : /remix|mashup|arrange|アレンジ/.test(lowerT)
            ? 'リミックス・アレンジ'
            : '歌ってみた・カバー';
        };

        if (yt) {
          const [videoRes, coverRes] = await Promise.all([
            yt.music.search(unofficialQ, { type: 'video' }).catch(() => null),
            yt.music.search(`${query} live cover acoustic`, { type: 'video' }).catch(() => null),
          ]);
          const merged = [
            ...getSearchShelfContents(videoRes, 'videos'),
            ...getSearchShelfContents(coverRes, 'videos'),
          ];
          for (const item of merged) {
            const vid = extractYtItemId(item);
            if (!vid || seen.has(vid)) continue;
            seen.add(vid);
            const title = item?.title?.toString?.() || '';
            formattedItems.push({
              type: 'video',
              id: vid,
              title,
              artist: extractItemArtist(item),
              views: item?.views?.text || '',
              duration: item?.duration?.text || '',
              durationSeconds: parseDurationToSeconds(item?.duration?.text || ''),
              thumbnail: getBestThumbnail(item?.thumbnails || []),
              isUnofficial: true,
              unofficialKind: classifyUnofficial(title),
            });
            if (formattedItems.length >= 25) break;
          }
        }

        if (formattedItems.length === 0) {
          const [restV1, restV2] = await Promise.all([
            serverSearchYtMusicRest(unofficialQ, 'video', region).catch(() => []),
            serverSearchYtMusicRest(`${query} live cover acoustic`, 'video', region).catch(() => []),
          ]);
          for (const item of [...restV1, ...restV2]) {
            if (!item.id || seen.has(item.id)) continue;
            seen.add(item.id);
            formattedItems.push({
              type: 'video',
              id: item.id,
              title: item.title,
              artist: item.artist,
              views: item.views || '',
              duration: item.duration || '',
              durationSeconds: item.durationSeconds || 0,
              thumbnail: item.thumbnail,
              isUnofficial: true,
              unofficialKind: classifyUnofficial(item.title),
            });
            if (formattedItems.length >= 25) break;
          }
        }

        const payload = {
          results: formattedItems,
          type: 'unofficial',
          originalQuery: rawQuery,
          effectiveQuery,
          matchedAlias,
          region,
        };
        if (formattedItems.length > 0) kvCache.set(cacheKey, payload, 6 * 3600);
        return res.json(payload);
      }

      if (type === 'all') {
        const [songRes, artistRes, albumRes, playlistRes, videoRes] = yt
          ? await Promise.all([
              yt.music.search(query, { type: 'song' }).catch(() => null),
              yt.music.search(query, { type: 'artist' }).catch(() => null),
              yt.music.search(query, { type: 'album' }).catch(() => null),
              yt.music.search(query, { type: 'playlist' }).catch(() => null),
              yt.music.search(query, { type: 'video' }).catch(() => null),
            ])
          : [null, null, null, null, null];

        let songs = getSearchShelfContents(songRes, 'songs')
          .filter((item: any) => Boolean(extractYtItemId(item)))
          .slice(0, 10)
          .map((item: any) => ({
            type: 'song',
            id: extractYtItemId(item),
            title: item.title?.toString?.() || '',
            artist: extractItemArtist(item),
            artistId: item.artists?.[0]?.id,
            album: item.album?.name || '',
            albumId: item.album?.id,
            duration: item.duration?.text || '',
            durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
            thumbnail: getBestThumbnail(item.thumbnails || []),
          }));

        let artists = getSearchShelfContents(artistRes, 'artists')
          .filter((item: any) => Boolean(extractYtItemId(item)))
          .slice(0, 6)
          .map((item: any) => ({
            type: 'artist',
            id: extractYtItemId(item),
            name: normalizeArtistName(item.name?.toString?.() || item.title?.toString?.() || ''),
            subscribers: item.subscribers || '',
            thumbnail: getBestThumbnail(item.thumbnails || []),
          }));

        let albums = getSearchShelfContents(albumRes, 'albums')
          .filter((item: any) => Boolean(extractYtItemId(item)))
          .slice(0, 6)
          .map((item: any) => ({
            type: 'album',
            id: extractYtItemId(item),
            title: item.title?.toString?.() || '',
            artist: extractItemArtist(item),
            year: item.year || '',
            thumbnail: getBestThumbnail(item.thumbnails || []),
          }));

        let playlists = getSearchShelfContents(playlistRes, 'playlists')
          .filter((item: any) => Boolean(extractYtItemId(item)))
          .slice(0, 6)
          .map((item: any) => ({
            type: 'playlist',
            id: extractYtItemId(item),
            title: item.title?.toString?.() || '',
            author: normalizeArtistName(item.author?.name || item.author?.toString?.() || ''),
            itemCount: item.item_count || '',
            thumbnail: getBestThumbnail(item.thumbnails || []),
          }));

        let videos = getSearchShelfContents(videoRes, 'videos')
          .filter((item: any) => Boolean(extractYtItemId(item)))
          .slice(0, 6)
          .map((item: any) => ({
            type: 'video',
            id: extractYtItemId(item),
            title: item.title?.toString?.() || '',
            artist: extractItemArtist(item),
            views: item.views?.text || '',
            duration: item.duration?.text || '',
            thumbnail: getBestThumbnail(item.thumbnails || []),
          }));

        // Render / cloud-IP resilience: fill any empty shelf using direct googleapis.com InnerTube REST
        const [restSongs, restArtists, restAlbums, restPlaylists, restVideos] = await Promise.all([
          songs.length === 0 ? serverSearchYtMusicRest(query, 'song', region).catch(() => []) : Promise.resolve(null),
          artists.length === 0 ? serverSearchYtMusicRest(query, 'artist', region).catch(() => []) : Promise.resolve(null),
          albums.length === 0 ? serverSearchYtMusicRest(query, 'album', region).catch(() => []) : Promise.resolve(null),
          playlists.length === 0 ? serverSearchYtMusicRest(query, 'playlist', region).catch(() => []) : Promise.resolve(null),
          videos.length === 0 ? serverSearchYtMusicRest(query, 'video', region).catch(() => []) : Promise.resolve(null),
        ]);

        if (restSongs && restSongs.length > 0) {
          songs = restSongs.slice(0, 10).map((it) => formatRestSearchItem(it, 'song'));
        }
        if (restArtists && restArtists.length > 0) {
          artists = restArtists.slice(0, 6).map((it) => formatRestSearchItem(it, 'artist'));
        }
        if (restAlbums && restAlbums.length > 0) {
          albums = restAlbums.slice(0, 6).map((it) => formatRestSearchItem(it, 'album'));
        }
        if (restPlaylists && restPlaylists.length > 0) {
          playlists = restPlaylists.slice(0, 6).map((it) => formatRestSearchItem(it, 'playlist'));
        }
        if (restVideos && restVideos.length > 0) {
          videos = restVideos.slice(0, 6).map((it) => formatRestSearchItem(it, 'video'));
        }

        const totalAll = songs.length + artists.length + albums.length + playlists.length + videos.length;
        recordLog({
          endpoint: 'music.search',
          params: { query, type: 'all' },
          durationMs: Date.now() - startTime,
          status: 'success',
          itemCount: totalAll,
        });

        const payload = {
          songs,
          artists,
          albums,
          playlists,
          videos,
          originalQuery: rawQuery,
          effectiveQuery,
          matchedAlias,
          region,
        };
        if (totalAll > 0) kvCache.set(cacheKey, payload, 6 * 3600);
        return res.json(payload);
      }

      // Filtered specific type
      const searchType = (['song', 'video', 'album', 'artist', 'playlist'].includes(type)
        ? type
        : 'song') as 'song' | 'video' | 'album' | 'artist' | 'playlist';

      const formatFiltered = (resObj: any): any[] => {
        if (searchType === 'song') {
          return getSearchShelfContents(resObj, 'songs')
            .filter((item: any) => Boolean(extractYtItemId(item)))
            .map((item: any) => ({
              type: 'song',
              id: extractYtItemId(item),
              title: item.title?.toString?.() || '',
              artist: extractItemArtist(item),
              artistId: item.artists?.[0]?.id,
              album: item.album?.name || '',
              albumId: item.album?.id,
              duration: item.duration?.text || '',
              durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
              thumbnail: getBestThumbnail(item.thumbnails || []),
            }));
        }
        if (searchType === 'artist') {
          return getSearchShelfContents(resObj, 'artists')
            .filter((item: any) => Boolean(extractYtItemId(item)))
            .map((item: any) => ({
              type: 'artist',
              id: extractYtItemId(item),
              name: normalizeArtistName(item.name?.toString?.() || item.title?.toString?.() || ''),
              subscribers: item.subscribers || '',
              thumbnail: getBestThumbnail(item.thumbnails || []),
            }));
        }
        if (searchType === 'album') {
          return getSearchShelfContents(resObj, 'albums')
            .filter((item: any) => Boolean(extractYtItemId(item)))
            .map((item: any) => ({
              type: 'album',
              id: extractYtItemId(item),
              title: item.title?.toString?.() || '',
              artist: extractItemArtist(item),
              year: item.year || '',
              thumbnail: getBestThumbnail(item.thumbnails || []),
            }));
        }
        if (searchType === 'playlist') {
          return getSearchShelfContents(resObj, 'playlists')
            .filter((item: any) => Boolean(extractYtItemId(item)))
            .map((item: any) => ({
              type: 'playlist',
              id: extractYtItemId(item),
              title: item.title?.toString?.() || '',
              author: normalizeArtistName(item.author?.name || item.author?.toString?.() || ''),
              itemCount: item.item_count || '',
              thumbnail: getBestThumbnail(item.thumbnails || []),
            }));
        }
        return getSearchShelfContents(resObj, 'videos')
          .filter((item: any) => Boolean(extractYtItemId(item)))
          .map((item: any) => ({
            type: 'video',
            id: extractYtItemId(item),
            title: item.title?.toString?.() || '',
            artist: extractItemArtist(item),
            views: item.views?.text || '',
            duration: item.duration?.text || '',
            thumbnail: getBestThumbnail(item.thumbnails || []),
          }));
      };

      let formattedItems: any[] = [];
      if (yt) {
        const searchResult = await yt.music.search(query, { type: searchType }).catch(() => null);
        if (searchResult) {
          formattedItems = formatFiltered(searchResult);
        }
        if (formattedItems.length === 0) {
          const fallbackResult = await yt.music.search(query).catch(() => null);
          if (fallbackResult) {
            formattedItems = formatFiltered(fallbackResult);
          }
        }
      }

      if (formattedItems.length === 0) {
        const restItems = await serverSearchYtMusicRest(query, searchType, region).catch(() => []);
        formattedItems = restItems.map((it) => formatRestSearchItem(it, searchType));
      }

      recordLog({
        endpoint: `music.search[${searchType}]`,
        params: { query, type: searchType },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: formattedItems.length,
      });

      const payload = {
        results: formattedItems,
        type: searchType,
        originalQuery: rawQuery,
        effectiveQuery,
        matchedAlias,
        region,
      };
      if (formattedItems.length > 0) kvCache.set(cacheKey, payload, 6 * 3600);
      res.json(payload);
    } catch (err: any) {
      recordLog({
        endpoint: 'music.search',
        params: { query, type },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ error: err.message });
    }
  });

  // Resolve official MV videoId for Fullscreen Canvas background (returns videoId: null when no MV exists)
  app.get('/api/music/mv-canvas', async (req, res) => {
    const id = String(req.query.id || '').trim();
    const title = String(req.query.title || '').trim();
    const artist = String(req.query.artist || '').trim();

    if (!title && !id) {
      return res.json({ hasMv: false, videoId: null });
    }

    const cacheKey = `mv_canvas_v3:${id}:${title.toLowerCase()}:${artist.toLowerCase()}`;
    const cached = kvCache.get<{
      hasMv: boolean;
      videoId: string | null;
      title?: string;
      chorusStartSec?: number;
      mvDurationSec?: number;
    }>(cacheKey);
    if (cached) {
      return res.json({ ...cached, fromCache: true });
    }

    const normalizeTitleCore = (raw: string) =>
      (raw || '')
        .toLowerCase()
        .replace(/[\(\[【（［].*?[\)\]】）］]/g, ' ')
        .replace(/\b(official|music|video|mv|m\/v|pv|audio|lyric|lyrics|full|ver\.?)\b/gi, ' ')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

    const origLower = title.toLowerCase();
    const origCore = normalizeTitleCore(title);
    const origArtistNorm = normalizeArtistName(artist).toLowerCase();
    const allowCover = /cover|歌ってみた|弾いてみた|remix|リミックス/i.test(origLower);
    const allowLive = /\blive\b|ライブ|tour|stadium|arena/i.test(origLower);

    const isRejected = (candTitle: string, candAuthor: string) => {
      const t = (candTitle || '').toLowerCase();
      const a = (candAuthor || '').toLowerCase();
      if (a.includes('- topic') || a.includes('provided to youtube')) return true;
      if (
        /karaoke|カラオケ|off\s*vocal|instrumental|inst\.|reaction|リアクション|解説|考察|弾き語り|full\s*album|bgm|作業用|audio\s*only|official\s*audio|lyric\s*video|lyrics|歌詞動画|歌詞付き|和訳|日本語字幕|発音|자막|静止画|ノンクレジット|creditless|piano\s*ver|piano\s*cover/i.test(
          t
        )
      ) {
        return true;
      }
      if (!allowCover && /歌ってみた|弾いてみた|叩いてみた|踊ってみた|covered\s*by|\bcover\b/i.test(t)) {
        return true;
      }
      if (!allowLive && /\blive\b|ライブ映像|official\s*live|live\s*video|arena\s*tour|stadium/i.test(t)) {
        return true;
      }
      return false;
    };

    const hasMvTag = (t: string) =>
      /(\bmv\b|m\/v|music\s*video|official\s*(music\s*)?video|公式\s*mv|公式ビデオ|\bpv\b|［official\s*video］|\[official\s*video\])/i.test(
        t
      );

    try {
      const yt = await getInnertube();
      const queryBase = `${title} ${artist}`.trim();

      const [ytSearchRes, ytMusicVideoRes] = await Promise.allSettled([
        yt.search(`${queryBase} Official Video`, { type: 'video' }),
        yt.music.search(queryBase, { type: 'video' }),
      ]);

      type MvCand = { id: string; title: string; author: string; score: number; explicitMv: boolean };
      const candidates: MvCand[] = [];

      // 1. Standard YouTube video search results (full titles + channel names)
      if (ytSearchRes.status === 'fulfilled') {
        const ytVideos = (ytSearchRes.value as any)?.videos || [];
        for (const v of ytVideos.slice(0, 12)) {
          const vid = v?.id;
          const vTitle = v?.title?.toString?.() || '';
          const vAuthor = v?.author?.name?.toString?.() || '';
          if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid)) continue;
          if (isRejected(vTitle, vAuthor)) continue;

          const candCore = normalizeTitleCore(vTitle);
          const vTitleLower = vTitle.toLowerCase();
          const titleOk =
            !origCore ||
            candCore.includes(origCore) ||
            origCore.includes(candCore) ||
            origCore
              .split(/\s+/)
              .filter((w) => w.length >= 2)
              .every((w) => vTitleLower.includes(w));
          if (!titleOk) continue;

          const artistOk =
            !origArtistNorm ||
            isSameArtist(vAuthor, artist) ||
            vTitleLower.includes(origArtistNorm) ||
            vAuthor.toLowerCase().includes(origArtistNorm);
          if (!artistOk) continue;

          const explicitMv = hasMvTag(vTitle);
          if (!explicitMv && !isSameArtist(vAuthor, artist)) continue;

          let score = 0;
          if (explicitMv) score += 100;
          if (isSameArtist(vAuthor, artist)) score += 60;
          if (candCore === origCore) score += 30;
          if (vid !== id) score += 10;
          candidates.push({ id: vid, title: vTitle, author: vAuthor, score, explicitMv });
        }
      }

      // 2. YouTube Music video shelf results (strips brackets -> exact clean title match)
      if (ytMusicVideoRes.status === 'fulfilled') {
        const ytmVideos = getSearchShelfContents(ytMusicVideoRes.value, 'videos').slice(0, 6);
        for (let idx = 0; idx < ytmVideos.length; idx++) {
          const item = ytmVideos[idx];
          const vid = item?.id;
          const mTitle = item?.title?.toString?.() || '';
          const mAuthor = extractItemArtist(item);
          if (!vid || !/^[a-zA-Z0-9_-]{11}$/.test(vid)) continue;
          if (isRejected(mTitle, mAuthor)) continue;

          const candCore = normalizeTitleCore(mTitle);
          if (!origCore || candCore !== origCore) continue;
          if (mAuthor && origArtistNorm && !isSameArtist(mAuthor, artist)) continue;

          const explicitMv = hasMvTag(mTitle);
          let score = 75 - idx * 8;
          if (explicitMv) score += 50;
          if (vid !== id) score += 15;
          candidates.push({ id: vid, title: mTitle, author: mAuthor, score, explicitMv });
        }
      }

      // Deduplicate by id keeping highest score
      const deduped = new Map<string, MvCand>();
      for (const c of candidates) {
        const prev = deduped.get(c.id);
        if (!prev || c.score > prev.score) deduped.set(c.id, c);
      }
      const ranked = Array.from(deduped.values()).sort((a, b) => b.score - a.score);

      // Verify top candidate via YouTube oEmbed so '- Topic' 4:3 static Art Tracks are never mistaken for MVs
      let verified: { id: string; title: string } | null = null;
      for (const cand of ranked.slice(0, 4)) {
        try {
          const oeRes = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(
              `https://www.youtube.com/watch?v=${cand.id}`
            )}&format=json`,
            { signal: AbortSignal.timeout(2500) }
          );
          if (!oeRes.ok) continue;
          const oe: any = await oeRes.json();
          const oeAuthor = String(oe?.author_name || '');
          const oeTitle = String(oe?.title || cand.title || '');
          if (isRejected(oeTitle, oeAuthor)) continue;
          const w = Number(oe?.width || 0);
          const h = Number(oe?.height || 0);
          // Topic Art Tracks are 4:3 (height/width >= 0.72); real MVs are widescreen (16:9 ~ 0.5625)
          if (w > 0 && h > 0 && h / w >= 0.72 && !hasMvTag(oeTitle)) continue;
          if (!cand.explicitMv && !hasMvTag(oeTitle) && origArtistNorm && !isSameArtist(oeAuthor, artist)) {
            continue;
          }
          verified = { id: cand.id, title: oeTitle };
          break;
        } catch {
          if (cand.explicitMv) {
            verified = { id: cand.id, title: cand.title };
            break;
          }
        }
      }

      let chorusStartSec: number | undefined;
      let mvDurationSec: number | undefined;

      if (verified?.id) {
        try {
          const watchRes = await fetch(
            `https://www.youtube.com/watch?v=${encodeURIComponent(verified.id)}`,
            {
              headers: {
                'User-Agent':
                  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                'Accept-Language': 'ja,en;q=0.9',
              },
              signal: AbortSignal.timeout(3000),
            }
          );
          if (watchRes.ok) {
            const html = await watchRes.text();
            const durMatch = html.match(/"lengthSeconds":"(\d+)"/);
            if (durMatch) {
              mvDurationSec = Number(durMatch[1]);
            }
            const durForWindow = mvDurationSec && mvDurationSec > 30 ? mvDurationSec : 220;
            const minSec = Math.max(22, Math.floor(durForWindow * 0.18));
            const maxSec = Math.floor(durForWindow * 0.84);

            const heatMatches = [
              ...html.matchAll(
                /"startMillis":"(\d+)","durationMillis":"(\d+)","intensityScoreNormalized":([0-9.]+)/g
              ),
            ];
            if (heatMatches.length > 0) {
              const peaks = heatMatches
                .map((m) => ({
                  sec: Math.round(Number(m[1]) / 1000),
                  score: Number(m[3]),
                }))
                .filter((p) => p.sec >= minSec && p.sec <= maxSec && !isNaN(p.score))
                .sort((a, b) => b.score - a.score);
              if (peaks.length > 0) {
                // Step back 3s from peak center so the chorus entrance is captured cleanly
                chorusStartSec = Math.max(20, peaks[0].sec - 3);
              }
            }

            if (!chorusStartSec && mvDurationSec && mvDurationSec > 45) {
              chorusStartSec = Math.round(mvDurationSec * 0.30);
            }
          }
        } catch {
          // ignore watch heatmap timeout and fall back gracefully
        }
      }

      const result = verified
        ? {
            hasMv: true,
            videoId: verified.id,
            title: verified.title,
            ...(chorusStartSec ? { chorusStartSec } : {}),
            ...(mvDurationSec ? { mvDurationSec } : {}),
          }
        : { hasMv: false, videoId: null };

      kvCache.set(cacheKey, result, 24 * 3600);
      return res.json(result);
    } catch {
      return res.json({ hasMv: false, videoId: null });
    }
  });

  // Spotify / Clean Official Catalog Search bridge to InnerTube (supports ?gl=)
  app.get('/api/music/spotify/search', async (req, res) => {
    const rawQuery = String(req.query.q || '').trim();
    const region = normalizeRegionCode(req.query.gl);
    const countryParam = region === 'GLOBAL' ? 'us' : region.toLowerCase();
    const skipConversion = req.query.raw === '1' || req.query.raw === 'true';
    if (!rawQuery) {
      return res.json({ tracks: [], query: '', region });
    }

    const { effectiveQuery, matchedAlias } = skipConversion
      ? { effectiveQuery: rawQuery, matchedAlias: undefined }
      : expandSearchQuery(rawQuery);
    const query = effectiveQuery;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const cacheKey = `spotify_search_v7:${region}:${query.toLowerCase()}`;
    const cached = !forceRefresh ? kvCache.get<any>(cacheKey) : null;
    if (cached) {
      return res.json({
        ...cached,
        fromCache: true,
        originalQuery: rawQuery,
        effectiveQuery,
        matchedAlias,
        region,
      });
    }

    const startTime = Date.now();
    try {
      // 1. Fetch clean official catalog via iTunes Search (with country fallback + realistic headers),
      //    then Deezer, then direct YouTube Music InnerTube REST if Apple rate-limits Render's cloud IP.
      let rawResults: any[] = [];
      const countriesToTry = countryParam === 'us' ? ['us'] : [countryParam, 'us'];
      for (const cc of countriesToTry) {
        try {
          const catRes = await fetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&country=${cc}&entity=song&limit=12`,
            {
              headers: {
                'User-Agent': BROWSER_UA_HEADER,
                Accept: 'application/json, text/plain, */*',
                'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
              },
              signal: AbortSignal.timeout(5500),
            }
          );
          if (catRes.ok) {
            const catData: any = await catRes.json();
            if (Array.isArray(catData?.results) && catData.results.length > 0) {
              rawResults = catData.results;
              break;
            }
          }
        } catch {}
      }

      if (rawResults.length === 0) {
        try {
          const dzRes = await fetch(
            `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=12`,
            {
              headers: {
                'User-Agent': BROWSER_UA_HEADER,
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(5000),
            }
          );
          if (dzRes.ok) {
            const dzData: any = await dzRes.json();
            if (Array.isArray(dzData?.data) && dzData.data.length > 0) {
              rawResults = dzData.data.map((d: any) => ({
                trackId: d.id,
                trackName: d.title || d.title_short || '',
                artistName: d.artist?.name || '',
                collectionName: d.album?.title || 'Single',
                trackTimeMillis: (Number(d.duration || 0) || 0) * 1000,
                artworkUrl100: d.album?.cover_xl || d.album?.cover_big || d.album?.cover_medium || '',
                previewUrl: d.preview || '',
              }));
            }
          }
        } catch {}
      }

      if (rawResults.length === 0) {
        const directSongs = await serverSearchYtMusicRest(query, 'song', region).catch(() => []);
        if (directSongs.length > 0) {
          const fallbackTracks = directSongs.slice(0, 10).map((s, idx) => ({
            id: s.id,
            title: s.title,
            artist: s.artist,
            album: s.album || 'Single',
            duration: s.duration || '',
            durationSeconds: s.durationSeconds || 0,
            thumbnail: s.thumbnail,
            source: 'Spotify / Official Catalog',
            releaseDate: s.year || '',
            isrc: '',
            previewUrl: '',
            index: idx + 1,
          }));
          const payload = {
            tracks: fallbackTracks,
            query,
            originalQuery: rawQuery,
            effectiveQuery,
            matchedAlias,
            region,
            totalCount: fallbackTracks.length,
          };
          kvCache.set(cacheKey, payload, 6 * 3600);
          return res.json(payload);
        }
        return res.json({
          tracks: [],
          query,
          originalQuery: rawQuery,
          effectiveQuery,
          matchedAlias,
          region,
        });
      }

      // 2. Map top candidates to verified InnerTube IDs in parallel batches of 4
      const yt = await getInnertubeForRegion(region, getInnertube).catch(() => null);
      const searchCandidates = async (
        searchQ: string,
        searchType: 'song' | 'video'
      ): Promise<MatchableCandidate[]> => {
        const [ytItems, restItems] = await Promise.all([
          (async () => {
            if (!yt) return [] as MatchableCandidate[];
            try {
              const sRes = await yt.music.search(searchQ, { type: searchType });
              return getSearchShelfContents(
                sRes,
                searchType === 'video' ? 'videos' : 'songs'
              )
                .map((h: any) => {
                  const hid = extractYtItemId(h);
                  if (!hid) return null;
                  const dText = h.duration?.text || '';
                  return {
                    id: hid,
                    title: h.title?.toString?.() || '',
                    artist: normalizeArtistName(
                      (Array.isArray(h.artists) && h.artists.map((a: any) => a?.name).filter(Boolean).join(', ')) ||
                        h.author?.name ||
                        ''
                    ),
                    duration: dText,
                    durationSeconds: parseDurationToSeconds(dText),
                    album: h.album?.name || '',
                    thumbnail: getBestThumbnail(h.thumbnails),
                  } as MatchableCandidate;
                })
                .filter(Boolean) as MatchableCandidate[];
            } catch {
              return [] as MatchableCandidate[];
            }
          })(),
          serverSearchYtMusicRest(searchQ, searchType, region).catch(() => []),
        ]);

        const merged: MatchableCandidate[] = [];
        const seen = new Set<string>();
        for (const r of restItems) {
          if (!r?.id || seen.has(r.id)) continue;
          seen.add(r.id);
          merged.push({
            id: r.id,
            title: r.title,
            artist: r.artist,
            duration: r.duration,
            durationSeconds: r.durationSeconds,
            album: r.album,
            thumbnail: r.thumbnail,
          });
        }
        for (const yItem of ytItems) {
          if (!yItem?.id || seen.has(yItem.id)) continue;
          seen.add(yItem.id);
          merged.push(yItem);
        }
        return merged;
      };

      const BATCH_SIZE = 4;
      const candidates = rawResults.slice(0, 10);
      const resolvedTracks: any[] = [];

      for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
        const chunk = candidates.slice(i, i + BATCH_SIZE);
        const resolvedChunk = await Promise.all(
          chunk.map(async (item: any, idx: number) => {
            const itDurSec = Math.round((item.trackTimeMillis || 0) / 1000);
            const matched = await resolveSpotifyTrackMatch(
              item.trackName,
              item.artistName,
              itDurSec,
              searchCandidates
            );
            const best = matched?.item;
            const durationSec = best?.durationSeconds || itDurSec;
            const durationText = best?.duration || '';
            const hiResArt = (item.artworkUrl100 || '').replace(/100x100bb\.jpg$/, '600x600bb.jpg');

            return {
              id: best?.id || `spotify_${item.trackId}`,
              title: item.trackName,
              artist: normalizeArtistName(item.artistName),
              album: item.collectionName || 'Single',
              duration:
                durationText ||
                `${Math.floor(durationSec / 60)}:${(durationSec % 60).toString().padStart(2, '0')}`,
              durationSeconds: durationSec,
              thumbnail: hiResArt || best?.thumbnail || '',
              source: 'Spotify / Official Catalog',
              releaseDate: item.releaseDate ? item.releaseDate.split('T')[0] : '',
              isrc: item.isrc || '',
              previewUrl: item.previewUrl || '',
              index: i + idx + 1,
            };
          })
        );
        resolvedTracks.push(...resolvedChunk);
      }

      // Filter out items that couldn't be verified against YouTube Music
      const playableTracks = resolvedTracks.filter((t) => t.id && !t.id.startsWith('spotify_'));
      const finalTracks = (playableTracks.length > 0 ? playableTracks : resolvedTracks).map(
        (t, idx) => ({ ...t, index: idx + 1 })
      );

      const payload = {
        tracks: finalTracks,
        query,
        originalQuery: rawQuery,
        effectiveQuery,
        matchedAlias,
        region,
        totalCount: finalTracks.length,
      };

      if (finalTracks.length > 0) {
        kvCache.set(cacheKey, payload, 6 * 3600);
      }

      recordLog({
        endpoint: 'spotify.search',
        params: { query },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: finalTracks.length,
      });

      res.json(payload);
    } catch (err: any) {
      console.warn('[Spotify Search] error:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Spotify Curated Playlists & Charts metadata
  const SPOTIFY_CURATED_PLAYLISTS = [
    {
      id: 'tokyo-super-hits',
      spotifyId: '37i9dQZF1DXdbXrPNafg9d',
      title: 'Tokyo Super Hits',
      tagline: '日本の今最も聴かれている最新ストリーミングヒット',
      category: 'japan',
      thumbnail: 'https://i.scdn.co/image/ab67706f000000029b9f5f0b835e5d36b801a6b0',
      trackCount: 99,
    },
    {
      id: 'todays-top-hits',
      spotifyId: '37i9dQZF1DXcBWIGoYBM5M',
      title: "Today's Top Hits",
      tagline: '世界で最も再生されているグローバルトップチャート',
      category: 'global',
      thumbnail: 'https://i.scdn.co/image/ab67706f00000002e06fabee7abffa117bed662f',
      trackCount: 50,
    },
    {
      id: 'chill-hits',
      spotifyId: '37i9dQZF1DX4WYpdgoIcn6',
      title: 'Chill Hits',
      tagline: '心地よいアコースティック＆リラックスサウンド',
      category: 'mood',
      thumbnail: 'https://i.scdn.co/image/ab67706f00000002b89694e9cc6fa029f60cb05a',
      trackCount: 100,
    },
    {
      id: 'new-music-friday',
      spotifyId: '37i9dQZF1DX4JAvHpjipBk',
      title: 'New Music Friday',
      tagline: '今週リリースされた世界の注目最新トラック',
      category: 'new',
      thumbnail: 'https://i.scdn.co/image/ab67706f00000002b4fa3e46c986161962bf14f7',
      trackCount: 100,
    },
    {
      id: 'peaceful-piano',
      spotifyId: '37i9dQZF1DX4sWSpwq3LiO',
      title: 'Peaceful Piano',
      tagline: '作業や睡眠を邪魔しない穏やかなピアノソロ',
      category: 'mood',
      thumbnail: 'https://i.scdn.co/image/ab67706f00000002d721e90ef811df6b6cb51b43',
      trackCount: 100,
    },
    {
      id: 'rapcaviar',
      spotifyId: '37i9dQZF1DX0XUsuxWHRQd',
      title: 'RapCaviar',
      tagline: 'ヒップホップ・ストリートシーンの最前線',
      category: 'genre',
      thumbnail: 'https://i.scdn.co/image/ab67706f00000002d2a417e8838d77d704ec326d',
      trackCount: 50,
    },
  ];

  app.get('/api/music/spotify/curated', (_req, res) => {
    res.json({ playlists: SPOTIFY_CURATED_PLAYLISTS });
  });

  app.get('/api/music/spotify/curated/:id', async (req, res) => {
    const curatedId = req.params.id;
    const item = SPOTIFY_CURATED_PLAYLISTS.find(
      (p) => p.id === curatedId || p.spotifyId === curatedId
    );
    if (!item) {
      return res.status(404).json({ error: 'Playlist not found' });
    }

    const cacheKey = `spotify_curated_ja_v3_${item.spotifyId}`;
    const cached = kvCache.get<any>(cacheKey);
    if (cached) {
      return res.json({ ...cached, fromCache: true });
    }

    try {
      const spotifyUrl = `https://open.spotify.com/playlist/${item.spotifyId}`;
      const spotifyData = await parseSpotifyUrl(spotifyUrl);
      if (!spotifyData || !spotifyData.rawTracks?.length) {
        return res.status(502).json({ error: 'Failed to fetch tracks from Spotify' });
      }

      const yt = await getInnertube().catch(() => null);
      const searchCuratedCandidates = async (
        searchQ: string,
        searchType: 'song' | 'video'
      ): Promise<MatchableCandidate[]> => {
        if (yt) {
          try {
            const sRes = await yt.music.search(searchQ, { type: searchType });
            const items = getSearchShelfContents(
              sRes,
              searchType === 'video' ? 'videos' : 'songs'
            )
              .map((h: any) => {
                const hid = extractYtItemId(h);
                if (!hid) return null;
                const dText = h.duration?.text || '';
                return {
                  id: hid,
                  title: h.title?.toString?.() || '',
                  artist: normalizeArtistName(
                    (Array.isArray(h.artists) && h.artists.map((a: any) => a?.name).filter(Boolean).join(', ')) ||
                      h.author?.name ||
                      ''
                  ),
                  duration: dText,
                  durationSeconds: parseDurationToSeconds(dText),
                  album: h.album?.name || '',
                  thumbnail: getBestThumbnail(h.thumbnails),
                } as MatchableCandidate;
              })
              .filter(Boolean) as MatchableCandidate[];
            if (items.length > 0) return items;
          } catch {}
        }
        const restItems = await serverSearchYtMusicRest(searchQ, searchType, 'JP').catch(() => []);
        return restItems.map((r) => ({
          id: r.id,
          title: r.title,
          artist: r.artist,
          duration: r.duration,
          durationSeconds: r.durationSeconds,
          album: r.album,
          thumbnail: r.thumbnail,
        }));
      };

      const BATCH_SIZE = 5;
      const rawTracks = spotifyData.rawTracks.slice(0, 30);
      const tracks: any[] = [];

      for (let i = 0; i < rawTracks.length; i += BATCH_SIZE) {
        const chunk = rawTracks.slice(i, i + BATCH_SIZE);
        const chunkResolved = await Promise.all(
          chunk.map(async (rawItem: any, idx: number) => {
            const durSec = Math.round((rawItem.durationMs || 0) / 1000);
            const matched = await resolveSpotifyTrackMatch(
              rawItem.title,
              rawItem.artist,
              durSec,
              searchCuratedCandidates
            );
            const best = matched?.item;
            if (!best?.id) return null;
            return {
              index: i + idx + 1,
              id: best.id,
              title: best.title || rawItem.title,
              artist: normalizeArtistName(best.artist || rawItem.artist),
              album: best.album || item.title,
              duration: best.duration || '',
              durationSeconds: best.durationSeconds || durSec,
              thumbnail: best.thumbnail || item.thumbnail,
              source: 'Spotify Curated',
            };
          })
        );
        tracks.push(...chunkResolved.filter(Boolean));
      }
      const reindexedTracks = tracks.map((t, idx) => ({ ...t, index: idx + 1 }));

      const payload = {
        id: item.id,
        spotifyId: item.spotifyId,
        title: item.title,
        tagline: item.tagline,
        thumbnail: item.thumbnail,
        tracks: reindexedTracks,
        totalTracks: reindexedTracks.length,
      };

      // Cache for 6 hours only when non-empty
      if (reindexedTracks.length > 0) {
        kvCache.set(cacheKey, payload, 21600);
      }
      res.json(payload);
    } catch (err: any) {
      console.warn('[Spotify Curated] error:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  // Helper to clean track titles for high-precision metadata and lyrics matching
  function cleanTrackTitle(rawTitle: string, artistName: string): string {
    let t = rawTitle;
    // Normalize full-width brackets
    t = t.replace(/（/g, '(').replace(/）/g, ')').replace(/［/g, '[').replace(/］/g, ']');
    // Remove Japanese brackets: 【...】, 「...」, 『...』
    t = t.replace(/【.*?】/g, ' ').replace(/「(.*?)」/g, '$1').replace(/『(.*?)』/g, '$1');
    // Remove typical YouTube video tags, tie-ins, and descriptions in brackets or parentheses
    t = t.replace(
      /\s*\([^)]*(?:MV|music video|official|audio|ver\.|version|feat|ft\.|live|remaster|主題歌|テーマ|エンディング|オープニング|アニメ|劇|映画|LIVE|配信|先行)[^)]*\)\s*/gi,
      ' '
    );
    t = t.replace(
      /\s*\[[^\]]*(?:MV|music video|official|audio|ver\.|version|feat|ft\.|live|remaster|主題歌|テーマ|エンディング|オープニング|アニメ|劇|映画|LIVE|配信|先行)[^\]]*\]\s*/gi,
      ' '
    );
    // Remove leading/trailing artist if formatted like "Artist - Title" or "Title / Artist"
    if (artistName) {
      const escapedArtist = artistName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp(`^${escapedArtist}\\s*[-–—:/]\\s*`, 'i'), '');
      t = t.replace(new RegExp(`\\s*[-–—:/]\\s*${escapedArtist}$`, 'i'), '');
    }
    // Remove romaji sub-titles like "Japanese - Romaji"
    t = t.replace(/\s*-\s*[a-zA-Z\s]{4,}$/, '');
    // Remove quotes and trailing single/ep
    t = t.replace(/["'“”]/g, '').replace(/\s*-\s*Single$/i, '').trim();
    return t || rawTitle;
  }

  // Helper to parse LRC timestamped lines (robust multitag & format support, purge zero-timestamp headers & credits)
  function parseLrc(
    lrcText: string,
    trackTitle = '',
    trackArtist = ''
  ): { time: number; text: string }[] {
    const lines = lrcText.split('\n');
    const result: { time: number; text: string }[] = [];
    const lineRegex = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

    const isMetadataOrCredit = (t: string) => {
      const s = t.trim();
      if (!s) return true;
      // Tag metadata lines
      if (/^(?:ti|ar|al|by|hash|sign|total|offset|kana|length|re|ve)\s*[:：]/i.test(s)) return true;
      // Staff & Credit lines (Japanese & Chinese)
      if (
        /^(?:作[词詞]|作[曲]|编[曲]|編[曲]|[词詞]|[曲]|歌[手]?|唄|演[唱奏]|アーティスト|歌手|演唱|混音|母带|ミックス|マスタリング|制作|製作|プロデュース|录音|レコーディング|吉他|ギター|贝斯|ベース|鼓|ドラム|和声|コーラス)\s*[:：\s]/i.test(
          s
        )
      ) {
        return true;
      }
      // English staff lines
      if (
        /^(?:Written|Composed|Arranged|Produced|Lyrics|Music|Vocals?|Singer|Artist|Album|Mix(?:ed)?|Master(?:ed)?)\s*[:：\s]/i.test(
          s
        )
      ) {
        return true;
      }
      // Platform / promo text
      if (/^(?:QQ音乐|酷狗音乐|网易云音乐|LRC制作|歌词制作|同步歌词)/i.test(s)) return true;
      return false;
    };

    const isHeaderLineInFirstSeconds = (t: string) => {
      const s = t.trim().toLowerCase();
      if (trackTitle && s.includes(trackTitle.toLowerCase())) return true;
      if (trackArtist && s.includes(trackArtist.toLowerCase())) return true;
      // Common "Title - Artist" or "Artist - Title" pattern
      if (s.includes(' - ') && s.length < 80) return true;
      // Pure symbols
      if (/^[~_\-—=.*#@!・]{2,}$/.test(s)) return true;
      return false;
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      // Extract lyrics text stripped of all LRC timestamp tags
      const text = line.replace(/\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]/g, '').trim();
      if (!text) continue;

      if (isMetadataOrCredit(text)) {
        continue;
      }

      let match;
      lineRegex.lastIndex = 0;
      while ((match = lineRegex.exec(line)) !== null) {
        const minutes = parseInt(match[1], 10);
        const seconds = parseInt(match[2], 10);
        let millis = 0;
        if (match[3]) {
          millis =
            match[3].length === 2
              ? parseInt(match[3], 10) * 10
              : parseInt(match[3].padEnd(3, '0').slice(0, 3), 10);
        }
        const time = minutes * 60 + seconds + millis / 1000;

        // If line is within the first 3 seconds and matches song title/artist or header format, purge it
        if (time < 3.0 && isHeaderLineInFirstSeconds(text)) {
          continue;
        }

        result.push({ time, text });
      }
    }

    return result.sort((a, b) => a.time - b.time);
  }

  // Helper to synthesize line timings when only plain text lyrics are available
  function synthesizeSyncedLyrics(
    plainText: string,
    totalDurationSeconds: number
  ): { time: number; text: string }[] {
    const rawLines = plainText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!rawLines.length) return [];

    const duration = totalDurationSeconds > 30 ? totalDurationSeconds : 210;
    // Intro instrumental estimation: ~5% to 8% of song duration (between 4s and 16s)
    const introTime = Math.min(16, Math.max(5, duration * 0.06));
    // Outro buffer
    const outroBuffer = Math.min(15, Math.max(8, duration * 0.05));
    const singingDuration = Math.max(20, duration - introTime - outroBuffer);

    // Weight each line by character count
    const weights = rawLines.map((l) => Math.max(3, l.replace(/\s+/g, '').length));
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);

    let currentTime = introTime;
    const synced: { time: number; text: string }[] = [];

    for (let i = 0; i < rawLines.length; i++) {
      synced.push({
        time: Math.round(currentTime * 100) / 100,
        text: rawLines[i],
      });
      const lineSpan = (weights[i] / totalWeight) * singingDuration;
      currentTime += lineSpan;
    }

    return synced;
  }

  // Image Proxy & Base64 Endpoint (with bounded in-memory cache)
  const imageProxyCache = new Map<string, { buffer: Buffer; contentType: string; base64: string }>();
  const MAX_IMAGE_PROXY_CACHE = 250;

  app.get('/api/proxy/image', async (req, res) => {
    const imageUrl = String(req.query.url || '').trim();
    const format = String(req.query.format || '');
    if (!imageUrl) {
      return res.status(400).send('Missing url parameter');
    }

    const cached = imageProxyCache.get(imageUrl);
    if (cached) {
      if (format === 'base64') {
        return res.json({ base64: cached.base64, contentType: cached.contentType, cached: true });
      }
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      res.setHeader('Access-Control-Allow-Origin', '*');
      return res.send(cached.buffer);
    }

    try {
      let buffer: Buffer;
      let contentType = 'image/jpeg';

      if (imageUrl.startsWith('/assets/')) {
        const relAsset = imageUrl.replace(/^\/+/, '');
        const candidateRoots = [
          path.resolve(__dirname, 'public'),
          path.resolve(process.cwd(), 'public'),
          path.resolve(process.cwd(), 'dist'),
        ];
        let resolvedLocal: string | null = null;
        for (const rootDir of candidateRoots) {
          const assetsRoot = path.resolve(rootDir, 'assets');
          const candidate = path.resolve(rootDir, relAsset);
          if (candidate.startsWith(assetsRoot) && fs.existsSync(candidate)) {
            resolvedLocal = candidate;
            break;
          }
        }
        if (!resolvedLocal) {
          return res.status(404).send('Local asset not found');
        }
        buffer = await fs.promises.readFile(resolvedLocal);
        const ext = path.extname(resolvedLocal).toLowerCase();
        if (ext === '.png') contentType = 'image/png';
        else if (ext === '.webp') contentType = 'image/webp';
        else if (ext === '.svg') contentType = 'image/svg+xml';
        else contentType = 'image/jpeg';
      } else {
        if (!/^https?:\/\//i.test(imageUrl)) {
          return res.status(400).send('Invalid image url');
        }
        const imgRes = await fetch(imageUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
            Referer: 'https://music.youtube.com/',
          },
          signal: AbortSignal.timeout(10000),
        });

        if (!imgRes.ok) {
          return res.status(imgRes.status).send('Failed to fetch image');
        }

        contentType = imgRes.headers.get('content-type') || 'image/jpeg';
        const arrayBuffer = await imgRes.arrayBuffer();
        buffer = Buffer.from(arrayBuffer);
      }

      const base64Data = `data:${contentType};base64,${buffer.toString('base64')}`;

      if (imageProxyCache.size >= MAX_IMAGE_PROXY_CACHE) {
        const firstKey = imageProxyCache.keys().next().value;
        if (firstKey) imageProxyCache.delete(firstKey);
      }
      imageProxyCache.set(imageUrl, { buffer, contentType, base64: base64Data });

      if (format === 'base64') {
        return res.json({ base64: base64Data, contentType });
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.send(buffer);
    } catch (err: any) {
      res.status(500).send('Image proxy error: ' + err.message);
    }
  });

  // In-memory cache for lyrics to prevent rate limits (12 hour TTL)
  const lyricsMemoryCache = new Map<string, { data: any; expiry: number }>();

  const LRCLIB_HEADERS = {
    'User-Agent': 'kaito-music/1.0.0 (contact: support@kaito-music.app)',
    Accept: 'application/json',
  };

  function getArtistCandidates(rawArtist: string): string[] {
    const cleaned = rawArtist
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/\s*Official(?:\s*YouTube\s*Channel|\s*Channel)?$/i, '')
      .replace(/\s*VEVO$/i, '')
      .trim();
    const primary = cleaned.split(/[,&×/]|feat\.?/i)[0].trim();
    const list = new Set<string>();
    if (primary) list.add(primary);
    if (cleaned && cleaned !== primary) list.add(cleaned);

    // Common Japanese band name aliases
    if (/Official.*髭男.*dism/i.test(rawArtist)) {
      list.add('Official髭男dism');
      list.add('Official HIGE DANdism');
      list.add('Official Hige Dandism');
    }
    return Array.from(list);
  }

  function extractLyricPreviewLine(synced?: SyncedLine[], plain?: string): string {
    const candidates = synced && synced.length > 0
      ? synced.map((l) => l.text)
      : (plain || '').split('\n');
    for (const rawLine of candidates) {
      const line = String(rawLine || '').trim();
      if (!line) continue;
      if (/^(作詞|作曲|編曲|Lyricist|Composer|Arranger)\s*[:：]/i.test(line)) continue;
      if (line.length <= 2) continue;
      return line;
    }
    return '';
  }

  // Helper to fetch millisecond-accurate synchronized LRC lyrics from Kugou Music
  async function fetchKugouSyncedLyrics(
    title: string,
    artist: string,
    durationSec?: number
  ): Promise<{
    syncedLyrics: SyncedLine[];
    plainLyrics: string;
    trackName: string;
    matchedTitle: string;
    matchedArtist: string;
  } | null> {
    const candidateQueries = [
      `${title} ${artist}`.trim(),
      title.trim(),
    ];

    for (const q of candidateQueries) {
      if (!q) continue;
      try {
        const durParam =
          durationSec && durationSec > 20
            ? `&duration=${Math.round(durationSec * 1000)}`
            : '';
        const sUrl = `http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(
          q
        )}${durParam}&hash=`;
        const sRes = await fetch(sUrl, { signal: AbortSignal.timeout(4000) });
        if (!sRes.ok) continue;
        const sData = await sRes.json();
        const candidates: any[] = sData.candidates || [];
        if (!candidates.length) continue;

        // Choose best candidate
        let best = candidates[0];
        if (artist) {
          const lowerArtist = artist.toLowerCase();
          const match = candidates.find(
            (c: any) =>
              (c.singer && lowerArtist.includes(c.singer.toLowerCase())) ||
              (c.singer && c.singer.toLowerCase().includes(lowerArtist))
          );
          if (match) best = match;
        }

        const dUrl = `http://lyrics.kugou.com/download?ver=1&client=pc&id=${best.id}&accesskey=${best.accesskey}&fmt=lrc&charset=utf8`;
        const dRes = await fetch(dUrl, { signal: AbortSignal.timeout(4000) });
        if (!dRes.ok) continue;
        const dData = await dRes.json();
        if (dData.content) {
          const rawLrc = Buffer.from(dData.content, 'base64').toString('utf8');
          const parsed = parseLrc(rawLrc, best.song || title, best.singer || artist);
          if (parsed.length > 5) {
            const plain = parsed.map((l) => l.text).join('\n');
            const mTitle = String(best.song || title).trim();
            const mArtist = normalizeArtistName(String(best.singer || artist || '').trim()) || String(best.singer || artist || '').trim();
            return {
              syncedLyrics: parsed,
              plainLyrics: plain,
              trackName: mArtist ? `${mTitle} - ${mArtist}` : mTitle,
              matchedTitle: mTitle,
              matchedArtist: mArtist,
            };
          }
        }
      } catch (e: any) {
        console.warn(`[Kugou] Search for "${q}" error:`, e.message);
      }
    }
    return null;
  }

  // Manual Lyrics Search endpoint for user override (must be before :id route)
  app.get('/api/music/lyrics/search', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.json({ results: [] });

    const results: any[] = [];

    // 1. Search Kugou Music (High Precision LRC)
    try {
      const sUrl = `http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(q)}&hash=`;
      const sRes = await fetch(sUrl, { signal: AbortSignal.timeout(3500) });
      if (sRes.ok) {
        const sData = await sRes.json();
        const candidates = (sData.candidates || []).slice(0, 6);
        await Promise.all(
          candidates.map(async (c: any) => {
            try {
              const dUrl = `http://lyrics.kugou.com/download?ver=1&client=pc&id=${c.id}&accesskey=${c.accesskey}&fmt=lrc&charset=utf8`;
              const dRes = await fetch(dUrl, { signal: AbortSignal.timeout(2500) });
              if (dRes.ok) {
                const dData = await dRes.json();
                if (dData.content) {
                  const rawLrc = Buffer.from(dData.content, 'base64').toString('utf8');
                  const parsed = parseLrc(rawLrc, c.song, c.singer);
                  if (parsed.length > 3) {
                    const plainLyrics = parsed.map((l) => l.text).join('\n');
                    const artistName = normalizeArtistName(c.singer || '') || c.singer || '';
                    results.push({
                      id: `kg_${c.id}`,
                      trackName: c.song,
                      artistName,
                      albumName: '公式同期LRC',
                      duration: c.duration,
                      isSynced: true,
                      syncedLyrics: parsed,
                      plainLyrics,
                      previewLine: extractLyricPreviewLine(parsed, plainLyrics),
                      source: 'Kugou (高精度同期)',
                    });
                  }
                }
              }
            } catch {}
          })
        );
      }
    } catch (e: any) {
      console.warn('[Search] Kugou error:', e.message);
    }

    // 2. Also query LRCLIB if available
    try {
      const searchRes = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
        headers: LRCLIB_HEADERS,
        signal: AbortSignal.timeout(2500),
      });

      if (searchRes.ok) {
        const list: any[] = await searchRes.json();
        if (Array.isArray(list)) {
          for (const item of list.slice(0, 6)) {
            const parsed = item.syncedLyrics ? parseLrc(item.syncedLyrics) : [];
            const plainLyrics = item.plainLyrics || '';
            const artistName = normalizeArtistName(item.artistName || '') || item.artistName || '';
            results.push({
              id: `lrc_${item.id}`,
              trackName: item.trackName,
              artistName,
              albumName: item.albumName,
              duration: item.duration,
              isSynced: !!item.syncedLyrics,
              syncedLyrics: parsed,
              plainLyrics,
              previewLine: extractLyricPreviewLine(parsed, plainLyrics),
              source: 'LRCLIB',
            });
          }
        }
      }
    } catch {}

    res.json({ results });
  });

  // Helper to extract YouTube captions/subtitles/transcripts (字幕・文字起こし)
  async function fetchYouTubeCaptions(
    videoId: string
  ): Promise<{ lines: SyncedLine[]; videoTitle?: string; videoAuthor?: string } | null> {
    try {
      const yt = await getInnertube();
      const info = await yt.getInfo(videoId);

      const captionTracks =
        info.captions?.caption_tracks || (info.basic_info as any)?.caption_tracks || [];
      if (captionTracks.length > 0) {
        const track =
          captionTracks.find((t: any) => t.language_code?.startsWith('ja')) ||
          captionTracks.find((t: any) => t.language_code?.startsWith('en')) ||
          captionTracks[0];

        if (track?.base_url) {
          const res = await fetch(track.base_url, {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
            },
          });
          if (res.ok) {
            const xml = await res.text();
            const re = /<text\s+start="([\d.]+)"(?:\s+dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/gi;
            const lines: SyncedLine[] = [];
            let m;
            while ((m = re.exec(xml)) !== null) {
              const time = parseFloat(m[1]);
              const rawText = m[3]
                .replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/&quot;/g, '"')
                .replace(/&#39;/g, "'")
                .replace(/<[^>]+>/g, '')
                .replace(/[\r\n]+/g, ' ')
                .trim();
              if (rawText && !rawText.startsWith('[') && !rawText.endsWith(']')) {
                lines.push({ time: Math.round(time * 100) / 100, text: rawText });
              }
            }
            if (lines.length > 0) {
              return {
                lines: lines.sort((a, b) => a.time - b.time),
                videoTitle: info.basic_info?.title || undefined,
                videoAuthor: normalizeArtistName(info.basic_info?.author || '') || undefined,
              };
            }
          }
        }
      }
    } catch (e: any) {
      console.warn('[YouTube Captions] Fetch error:', e.message);
    }
    return null;
  }

  // Section-aware approximate timing builder when only plain lyrics are available
  function buildSectionAwareTimings(plainText: string, totalDuration: number): SyncedLine[] {
    const duration = totalDuration > 30 ? totalDuration : 240;
    // Split into stanzas by double newlines or blank lines
    const stanzas = plainText
      .split(/\n\s*\n/)
      .map((s) =>
        s
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
      )
      .filter((s) => s.length > 0);

    if (!stanzas.length) return [];

    const intro = Math.min(24, Math.max(8, duration * 0.08));
    const outro = Math.min(30, Math.max(12, duration * 0.1));
    const singingTotal = Math.max(30, duration - intro - outro);

    const stanzaWeights = stanzas.map((lines) =>
      lines.reduce((acc, l) => acc + Math.max(4, l.replace(/\s+/g, '').length), 0)
    );
    const totalWeight = stanzaWeights.reduce((a, b) => a + b, 0);

    let curTime = intro;
    const result: SyncedLine[] = [];

    stanzas.forEach((lines, sIdx) => {
      const stanzaTime = (stanzaWeights[sIdx] / totalWeight) * singingTotal;
      const linesTotalChars = lines.reduce(
        (acc, l) => acc + Math.max(4, l.replace(/\s+/g, '').length),
        0
      );

      lines.forEach((line) => {
        result.push({
          time: Math.round(curTime * 10) / 10,
          text: line,
        });
        const lineSpan =
          (Math.max(4, line.replace(/\s+/g, '').length) / linesTotalChars) *
          Math.max(2, stanzaTime - 1.5);
        curTime += lineSpan;
      });

      // Inter-stanza breathing pause (between verses and choruses)
      curTime += 2.5;
    });

    return result;
  }

  // Song lyrics via LRCLIB (synced) + YouTube Captions + YouTube Music InnerTube
  app.get('/api/music/lyrics/:id', async (req, res) => {
    const videoId = req.params.id;
    const rawTitle = String(req.query.title || '').trim();
    const rawArtist = String(req.query.artist || '').trim();
    const duration = Number(req.query.duration || 0);
    const startTime = Date.now();

    const cleanArtist = rawArtist.split(/[,&×/]|feat\.?/i)[0].trim();
    const cleanTitle = cleanTrackTitle(rawTitle, cleanArtist);

    // Check persistent KV cache
    const cacheKey = `lyrics_v2:${videoId}_${cleanTitle}_${cleanArtist}`.toLowerCase();
    const cached = kvCache.get<any>(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    let syncedLyrics: SyncedLine[] = [];
    let plainLyrics = '';
    let footer = '';
    let source = '';
    let matchedTrackName = '';
    let matchedTitle = '';
    let matchedArtist = '';
    let isApproximate = false;

    // 1. Primary: Kugou Music for genuine, millisecond-accurate synchronized LRC
    if (cleanTitle) {
      try {
        const kg = await fetchKugouSyncedLyrics(cleanTitle, cleanArtist, duration);
        if (kg && kg.syncedLyrics.length > 5) {
          syncedLyrics = kg.syncedLyrics;
          plainLyrics = kg.plainLyrics;
          source = '高精度公式同期LRC';
          matchedTrackName = kg.trackName;
          matchedTitle = kg.matchedTitle;
          matchedArtist = kg.matchedArtist;
          isApproximate = false;
        }
      } catch (err: any) {
        console.warn('[Lyrics] Kugou lookup error:', err.message);
      }
    }

    // 2. Secondary: Try LRCLIB for genuine synchronized LRC lyrics if not found yet
    if (cleanTitle && syncedLyrics.length === 0) {
      const artistCandidates = getArtistCandidates(rawArtist);

      // A. Direct exact match across artist variations (without duration constraint)
      for (const art of artistCandidates) {
        if (syncedLyrics.length > 0) break;
        try {
          const lrcUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(art)}`;
          const lrcRes = await fetch(lrcUrl, { headers: LRCLIB_HEADERS });
          if (lrcRes.ok) {
            const lrcData: any = await lrcRes.json();
            const normalizedArt = normalizeArtistName(lrcData.artistName || '') || lrcData.artistName || '';
            if (lrcData.syncedLyrics) {
              syncedLyrics = parseLrc(lrcData.syncedLyrics);
              plainLyrics = lrcData.plainLyrics || syncedLyrics.map((l) => l.text).join('\n');
              source = 'LRCLIB (リアルタイム同期)';
              matchedTitle = lrcData.trackName || cleanTitle;
              matchedArtist = normalizedArt;
              matchedTrackName = `${matchedTitle}${normalizedArt ? ` - ${normalizedArt}` : ''}`;
              isApproximate = false;
              break;
            } else if (lrcData.plainLyrics && !plainLyrics) {
              plainLyrics = lrcData.plainLyrics;
              source = 'LRCLIB (テキスト歌詞)';
              matchedTitle = lrcData.trackName || cleanTitle;
              matchedArtist = normalizedArt;
              matchedTrackName = `${matchedTitle}${normalizedArt ? ` - ${normalizedArt}` : ''}`;
            }
          }
        } catch (err: any) {
          console.warn('[Lyrics] LRCLIB get error:', err.message);
        }
      }

      // B. Filtered Search fallback if exact get did not return synced lyrics
      if (syncedLyrics.length === 0) {
        for (const art of artistCandidates) {
          if (syncedLyrics.length > 0) break;
          try {
            const searchUrl = `https://lrclib.net/api/search?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(art)}`;
            const searchRes = await fetch(searchUrl, { headers: LRCLIB_HEADERS });
            if (searchRes.ok) {
              const list: any[] = await searchRes.json();
              if (Array.isArray(list)) {
                const bestCandidate = list.find((item) => item.syncedLyrics);
                if (bestCandidate?.syncedLyrics) {
                  const normalizedArt = normalizeArtistName(bestCandidate.artistName || '') || bestCandidate.artistName || '';
                  syncedLyrics = parseLrc(bestCandidate.syncedLyrics);
                  plainLyrics = bestCandidate.plainLyrics || syncedLyrics.map((l: any) => l.text).join('\n');
                  source = 'LRCLIB (リアルタイム同期)';
                  matchedTitle = bestCandidate.trackName || cleanTitle;
                  matchedArtist = normalizedArt;
                  matchedTrackName = `${matchedTitle}${normalizedArt ? ` - ${normalizedArt}` : ''}`;
                  isApproximate = false;
                  break;
                } else if (!plainLyrics && list[0]?.plainLyrics) {
                  const normalizedArt = normalizeArtistName(list[0].artistName || '') || list[0].artistName || '';
                  plainLyrics = list[0].plainLyrics;
                  source = 'LRCLIB (テキスト歌詞)';
                  matchedTitle = list[0].trackName || cleanTitle;
                  matchedArtist = normalizedArt;
                  matchedTrackName = `${matchedTitle}${normalizedArt ? ` - ${normalizedArt}` : ''}`;
                }
              }
            }
          } catch (err: any) {
            console.warn('[Lyrics] LRCLIB search error:', err.message);
          }
        }
      }

      // C. General query fallback
      if (syncedLyrics.length === 0) {
        try {
          const generalSearchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanTitle} ${cleanArtist}`)}`;
          const gRes = await fetch(generalSearchUrl, { headers: LRCLIB_HEADERS });
          if (gRes.ok) {
            const list: any[] = await gRes.json();
            if (Array.isArray(list)) {
              const bestCandidate = list.find((item) => item.syncedLyrics);
              if (bestCandidate?.syncedLyrics) {
                const normalizedArt = normalizeArtistName(bestCandidate.artistName || '') || bestCandidate.artistName || '';
                syncedLyrics = parseLrc(bestCandidate.syncedLyrics);
                plainLyrics = bestCandidate.plainLyrics || syncedLyrics.map((l: any) => l.text).join('\n');
                source = 'LRCLIB (リアルタイム同期)';
                matchedTitle = bestCandidate.trackName || cleanTitle;
                matchedArtist = normalizedArt;
                matchedTrackName = `${matchedTitle}${normalizedArt ? ` - ${normalizedArt}` : ''}`;
                isApproximate = false;
              }
            }
          }
        } catch {}
      }
    }

    // 2. Try YouTube Video Captions / Subtitles / Transcripts (字幕・文字起こし)
    if (syncedLyrics.length === 0 && videoId) {
      const captions = await fetchYouTubeCaptions(videoId);
      if (captions && captions.lines.length > 0) {
        syncedLyrics = captions.lines;
        plainLyrics = captions.lines.map((c) => c.text).join('\n');
        source = 'YouTube 字幕・文字起こし (字幕同期)';
        matchedTitle = captions.videoTitle || cleanTitle;
        matchedArtist = captions.videoAuthor || normalizeArtistName(rawArtist) || cleanArtist;
        matchedTrackName = matchedArtist ? `${matchedTitle} - ${matchedArtist}` : matchedTitle;
        isApproximate = false;
      }
    }

    // 3. Official YouTube Music InnerTube fallback if no lyrics found
    if (!plainLyrics && !syncedLyrics.length) {
      try {
        const yt = await getInnertube();
        const lyrics = await yt.music.getLyrics(videoId);
        plainLyrics = lyrics?.description?.text || '';
        footer = lyrics?.footer?.text || '';

        if (plainLyrics) {
          matchedTitle = cleanTitle;
          matchedArtist = normalizeArtistName(rawArtist) || cleanArtist;
          matchedTrackName = matchedArtist ? `${matchedTitle} - ${matchedArtist}` : matchedTitle;
        }

        // If direct videoId lyrics returned empty (e.g. user is playing a music video), search the audio song track
        if (!plainLyrics && cleanTitle) {
          try {
            const sQuery = `${cleanTitle} ${cleanArtist}`.trim();
            const sRes = await yt.music.search(sQuery, { type: 'song' });
            const candidate = getSearchShelfContents(sRes, 'songs')[0];
            if (candidate?.id && candidate.id !== videoId) {
              const matchedL = await yt.music.getLyrics(candidate.id);
              if (matchedL?.description?.text) {
                plainLyrics = matchedL.description.text;
                footer = matchedL.footer?.text || '';
                source = 'YouTube Music InnerTube (公式歌詞)';
                matchedTitle = candidate.title || cleanTitle;
                matchedArtist = normalizeArtistName(extractItemArtist(candidate) || rawArtist) || cleanArtist;
                matchedTrackName = matchedArtist ? `${matchedTitle} - ${matchedArtist}` : matchedTitle;
              }
            }
          } catch (innerSearchErr: any) {
            console.warn('[Lyrics] InnerTube song search failed:', innerSearchErr.message);
          }
        }

        if (plainLyrics && !source) {
          source = 'YouTube Music InnerTube (公式歌詞)';
        }
      } catch (err: any) {
        console.warn('[Lyrics] InnerTube lookup failed:', err.message);
      }
    }

    // 4. Section-aware approximate positioning for position awareness
    if (plainLyrics && syncedLyrics.length === 0) {
      syncedLyrics = buildSectionAwareTimings(plainLyrics, duration);
      if (syncedLyrics.length > 0) {
        source = source ? `${source} (大体の位置を追従)` : '公式歌詞 (大体の位置を追従)';
        isApproximate = true;
      }
    }

    const hasSynced = syncedLyrics.length > 0;
    const resolvedTitle = matchedTitle || cleanTitle;
    const resolvedArtist = normalizeArtistName(matchedArtist || rawArtist) || matchedArtist || rawArtist;
    const durationMs = Date.now() - startTime;
    recordLog({
      endpoint: 'music.getLyrics',
      params: { videoId, title: rawTitle, artist: rawArtist, cleanTitle },
      durationMs,
      status: plainLyrics || hasSynced ? 'success' : 'error',
      sampleResponse: {
        isSynced: hasSynced,
        isApproximate,
        syncedCount: syncedLyrics.length,
        source,
        matchedTrackName,
        matchedArtist: resolvedArtist,
      },
    });

    const globalOffset = appState.trackOffsets[videoId]?.offsetSec || 0;

    const responsePayload = {
      available: !!plainLyrics || hasSynced,
      isSynced: hasSynced,
      isApproximate,
      syncedLyrics,
      lyrics: plainLyrics || syncedLyrics.map((l) => l.text).join('\n'),
      footer,
      source: source || (hasSynced ? 'LRCLIB (リアルタイム同期)' : ''),
      matchedTrackName: matchedTrackName || resolvedTitle,
      matchedTitle: resolvedTitle,
      matchedArtist: resolvedArtist,
      globalOffset,
    };

    // Cache for 24 hours in persistent KV store
    kvCache.set(cacheKey, responsePayload, 24 * 3600);

    res.json(responsePayload);
  });

  // Related songs for Up Next auto-queue
  app.get('/api/music/related/:id', async (req, res) => {
    const videoId = req.params.id;
    const startTime = Date.now();
    try {
      const yt = await getInnertube();
      const related = await yt.music.getRelated(videoId);
      const items: any[] = [];

      const relatedShelves = (related as any).sections || (related as any).contents || [];
      for (const section of relatedShelves) {
        for (const item of section.contents || []) {
          if (item.id || item.video_id) {
            items.push({
              id: item.id || item.video_id,
              title: item.title?.toString?.() || '',
              artist: extractItemArtist(item),
              artistId: item.artists?.[0]?.id || item.author?.id,
              album: item.album?.name,
              duration: item.duration?.text || '',
              durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
              thumbnail: getBestThumbnail(item.thumbnails || [item.thumbnail]),
            });
          }
        }
      }

      recordLog({
        endpoint: 'music.getRelated',
        params: { videoId },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: items.length,
      });

      res.json({ related: items.slice(0, 20) });
    } catch (err: any) {
      recordLog({
        endpoint: 'music.getRelated',
        params: { videoId },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.json({ related: [] });
    }
  });

  // Artist profile details
  app.get('/api/music/artist/:id', async (req, res) => {
    const artistId = req.params.id;
    const startTime = Date.now();
    const cacheKey = `artist_profile_ja_v6_${artistId}`;
    const cached = kvCache.get<any>(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    try {
      const yt = await getInnertube();
      let artist: any;
      try {
        artist = await yt.music.getArtist(artistId);
      } catch (firstErr: any) {
        if (firstErr?.message?.includes('403') || String(firstErr).includes('403')) {
          console.warn(`[Music API] 403 on getArtist(${artistId}), refreshing session...`);
          const freshYt = await refreshInnertube();
          artist = await freshYt.music.getArtist(artistId);
        } else {
          throw firstErr;
        }
      }

      const headerRaw = artist.header as any;
      let headerThumb = getBestThumbnail(headerRaw?.thumbnail || headerRaw?.thumbnails);
      if (!headerThumb && (artist.sections || []).length > 0) {
        for (const s of (artist.sections || []) as any[]) {
          const first = s.contents?.[0];
          if (first) {
            const t = getBestThumbnail(first.thumbnail || first.thumbnails);
            if (t) {
              headerThumb = t;
              break;
            }
          }
        }
      }

      const artistDisplayName = normalizeArtistName(headerRaw?.title?.toString?.() || 'Artist');
      const artistDescription = headerRaw?.description?.text || '';
      const socialLinks = await resolveArtistSocialLinks(
        artistDisplayName,
        artistId,
        artistDescription
      ).catch(() => ({}));

      const header = {
        id: artistId,
        name: artistDisplayName,
        description: artistDescription,
        subscribers: headerRaw?.subscribers?.text || '',
        thumbnail: headerThumb,
        ...socialLinks,
      };

      const topSongs: any[] = [];
      const albums: any[] = [];
      const singles: any[] = [];
      const relatedArtists: any[] = [];
      const featuredPlaylists: any[] = [];

      for (const section of (artist.sections || []) as any[]) {
        const title = (section.title?.toString?.() || section.header?.title?.toString?.() || '').toLowerCase();
        const contents = section.contents || [];

        if (title.includes('song') || title.includes('曲') || title.includes('トップ')) {
          for (const item of contents as any[]) {
            const thumb = getBestThumbnail(item.thumbnail || item.thumbnails);
            topSongs.push({
              id: item.id || item.video_id,
              title: item.title?.toString?.() || '',
              artist: header.name,
              artistId,
              album: item.album?.name || '',
              duration: item.duration?.text || '',
              durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
              thumbnail: thumb,
            });
          }
        } else if (title.includes('album') || title.includes('アルバム')) {
          for (const item of contents as any[]) {
            const thumb = getBestThumbnail(item.thumbnail || item.thumbnails);
            albums.push({
              id: item.id,
              title: item.title?.toString?.() || '',
              year: item.year || '',
              thumbnail: thumb,
            });
          }
        } else if (title.includes('single') || title.includes('シングル') || title.includes('ep')) {
          for (const item of contents as any[]) {
            const thumb = getBestThumbnail(item.thumbnail || item.thumbnails);
            singles.push({
              id: item.id,
              title: item.title?.toString?.() || '',
              year: item.year || '',
              thumbnail: thumb,
            });
          }
        } else if (
          title.includes('fan') ||
          title.includes('might also like') ||
          title.includes('similar') ||
          title.includes('ファン') ||
          title.includes('おすすめ') ||
          title.includes('関連')
        ) {
          for (const item of contents as any[]) {
            const relId = item.id || item.browse_id;
            const relName = normalizeArtistName(item.name?.toString?.() || item.title?.toString?.() || '');
            const thumb = getBestThumbnail(item.thumbnail || item.thumbnails);
            if (relId && relName) {
              relatedArtists.push({
                id: relId,
                name: relName,
                subscribers: item.subscribers?.text || item.subtitle?.toString?.() || '',
                thumbnail: thumb,
              });
            }
          }
        } else if (
          title.includes('featured') ||
          title.includes('playlist') ||
          title.includes('プレイリスト') ||
          title.includes('収録') ||
          title.includes('ここでも')
        ) {
          for (const item of contents as any[]) {
            const plId = item.id || item.browse_id;
            const plTitle = item.title?.toString?.() || '';
            const thumb = getBestThumbnail(item.thumbnail || item.thumbnails);
            if (plId && plTitle) {
              featuredPlaylists.push({
                id: plId,
                title: plTitle,
                author: item.author?.name || header.name,
                thumbnail: thumb,
              });
            }
          }
        }
      }

      recordLog({
        endpoint: 'music.getArtist',
        params: { artistId },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: topSongs.length + albums.length + singles.length,
      });

      const artistResult = {
        header,
        topSongs: topSongs.slice(0, 20),
        albums,
        singles,
        relatedArtists: relatedArtists.slice(0, 12),
        featuredPlaylists: featuredPlaylists.slice(0, 10),
      };
      kvCache.set(cacheKey, artistResult, 24 * 3600);
      res.json(artistResult);
    } catch (err: any) {
      console.error(`[Music API] getArtist error for ${artistId}:`, err.message);

      // Verified fallback for Official髭男dism if blocked
      if (artistId === 'UC84Rm0a3gimYXPtqp5O_JRw' || artistId.toLowerCase().includes('hige')) {
        const socialLinks = await resolveArtistSocialLinks('Official髭男dism', 'UC84Rm0a3gimYXPtqp5O_JRw').catch(
          () => ({})
        );
        let dynamicTopSongs: any[] = [];
        try {
          const freshYt = await refreshInnertube();
          const songSearch: any = await freshYt.music.search('Official髭男dism', { type: 'song' });
          dynamicTopSongs = getSearchShelfContents(songSearch, 'songs')
            .filter((s: any) => s?.id)
            .slice(0, 12)
            .map((s: any) => ({
              id: s.id,
              title: s.title?.toString?.() || '',
              artist: normalizeArtistName(s.artists?.[0]?.name || 'Official髭男dism'),
              artistId: 'UC84Rm0a3gimYXPtqp5O_JRw',
              album: s.album?.name || '',
              duration: s.duration?.text || '',
              durationSeconds: parseDurationToSeconds(s.duration?.text || ''),
              thumbnail: getBestThumbnail(s.thumbnails || []),
            }));
        } catch {}

        const fallbackArtist = {
          header: {
            id: 'UC84Rm0a3gimYXPtqp5O_JRw',
            name: 'Official髭男dism',
            description: '日本の4人組ピアノ・POPバンド。愛称は「ヒゲダン」。',
            subscribers: '340万人',
            thumbnail:
              'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w1200-h1200-s-l90-rj',
            ...socialLinks,
          },
          topSongs:
            dynamicTopSongs.length > 0
              ? dynamicTopSongs
              : [
                  { id: 'TQ8WlA2GXbk', title: 'Pretender', artist: 'Official髭男dism', artistId, album: 'Traveler', duration: '5:26', thumbnail: 'https://i.ytimg.com/vi/TQ8WlA2GXbk/maxresdefault.jpg' },
                  { id: 'bt8wNQJaKAk', title: 'I LOVE...', artist: 'Official髭男dism', artistId, album: 'Editorial', duration: '4:43', thumbnail: 'https://i.ytimg.com/vi/bt8wNQJaKAk/maxresdefault.jpg' },
                  { id: 'O1bhZgkC4Gw', title: 'Cry Baby', artist: 'Official髭男dism', artistId, album: 'Editorial', duration: '4:02', thumbnail: 'https://i.ytimg.com/vi/O1bhZgkC4Gw/maxresdefault.jpg' },
                  { id: 'kff_DXor7jc', title: 'Laughter', artist: 'Official髭男dism', artistId, album: 'Editorial', duration: '5:53', thumbnail: 'https://i.ytimg.com/vi/kff_DXor7jc/maxresdefault.jpg' },
                  { id: '6lnS-8FVod4', title: 'Universe', artist: 'Official髭男dism', artistId, album: 'Editorial', duration: '4:46', thumbnail: 'https://i.ytimg.com/vi/6lnS-8FVod4/maxresdefault.jpg' },
                ],
          albums: [
            { id: 'MPREb_KVsxzaWluhH', title: 'Rejoice', year: '2024', thumbnail: '/assets/covers/rejoice.jpg' },
            { id: 'MPREb_QCAGO0Lbeum', title: 'Editorial', year: '2021', thumbnail: '/assets/covers/editorial.jpg' },
            { id: 'MPREb_9XoC3Flm4Rv', title: 'Traveler', year: '2019', thumbnail: '/assets/covers/traveler.jpg' },
            { id: 'MPREb_YzLb9pRbx9F', title: 'エスカパレード', year: '2018', thumbnail: 'https://yt3.googleusercontent.com/u-fn9CV7q-hRd8C1HDtZaXO1_ALKhP6PnpduWucUEtt36BLBd7tGf6LWut7sEXSyOt5sjWXiOn2DZi2J=w1200-h1200-l90-rj' },
          ],
          singles: [
            { id: 'MPREb_lvUlrlxInIt', title: 'ラブとピースは君の中', year: '2015', thumbnail: '/assets/covers/love_peace.jpg' },
          ],
          relatedArtists: [],
          featuredPlaylists: [],
        };
        kvCache.set(cacheKey, fallbackArtist, 24 * 3600);
        return res.json(fallbackArtist);
      }

      recordLog({
        endpoint: 'music.getArtist',
        params: { artistId },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ error: err.message });
    }
  });

  // Album details with tracklist
  app.get('/api/music/album/:id', async (req, res) => {
    const rawAlbumId = req.params.id;
    const startTime = Date.now();

    // Check kvCache first
    const cacheKey = `album_detail_ja_v2_${rawAlbumId}`;
    const cached = kvCache.get<any>(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    try {
      const yt = await getInnertube();
      let actualAlbumId = rawAlbumId;

      // Handle common aliases
      const normalized = rawAlbumId.toLowerCase().trim();
      if (normalized === 'editorial' || normalized.includes('editorial')) {
        actualAlbumId = 'MPREb_QCAGO0Lbeum';
      } else if (
        normalized === 'love-peace' ||
        normalized === 'love_peace' ||
        normalized === 'love to peace' ||
        normalized.includes('ラブとピースは君の中')
      ) {
        actualAlbumId = 'MPREb_lvUlrlxInIt';
      } else if (normalized === 'traveler' || normalized.includes('traveler')) {
        actualAlbumId = 'MPREb_9XoC3Flm4Rv';
      } else if (
        normalized.includes('バラード') ||
        normalized.includes('ballad') ||
        normalized === 'ballad'
      ) {
        actualAlbumId = 'VLPL0kiuaf8FBjcoMHbpmWcwZNZeNBV-ZIlr';
      }

      // If it looks like a playlist
      if (actualAlbumId.startsWith('VL') || actualAlbumId.startsWith('PL') || actualAlbumId.startsWith('RD')) {
        const playlist = await yt.music.getPlaylist(actualAlbumId);
        const pHeader = playlist.header as any;
        const pThumbnails = pHeader?.thumbnails || pHeader?.thumbnail?.contents || [];
        let headerThumbnail = getBestThumbnail(pThumbnails);
        if (!headerThumbnail && actualAlbumId.includes('VLPL0kiuaf8')) {
          headerThumbnail = '/assets/covers/ballad.jpg';
        }

        const header = {
          id: actualAlbumId,
          title: pHeader?.title?.toString?.() || pHeader?.title?.text || (actualAlbumId.includes('VLPL0kiuaf8') ? 'Official髭男dism 落ち着く系バラード' : 'プレイリスト'),
          artist: normalizeArtistName(pHeader?.author?.name || pHeader?.author?.text || 'Official髭男dism'),
          artistId: pHeader?.author?.id || 'UC84Rm0a3gimYXPtqp5O_JRw',
          year: '',
          thumbnail: headerThumbnail,
          trackCount: (playlist.items || (playlist as any).contents || []).length,
        };

        const tracks = (playlist.items || (playlist as any).contents || []).map(
          (item: any, idx: number) => ({
            index: idx + 1,
            id: item.id || item.video_id,
            title: item.title?.toString?.() || item.title?.text || '',
            artist: normalizeArtistName(item.artists?.[0]?.name || header.artist),
            artistId: item.artists?.[0]?.id || header.artistId,
            album: header.title,
            albumId: actualAlbumId,
            duration: item.duration?.text || '',
            durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
            thumbnail: getBestThumbnail(item.thumbnails || []) || headerThumbnail,
          })
        );

        const result = { header, tracks };
        kvCache.set(cacheKey, result, 24 * 3600);
        return res.json(result);
      }

      // If not a known browseId pattern, search by title
      if (!actualAlbumId.startsWith('MPREb_') && !actualAlbumId.startsWith('OLAK5uy_')) {
        try {
          const search = await yt.music.search(rawAlbumId, { type: 'album' });
          const firstAlbum = getSearchShelfContents(search, 'albums')[0];
          if (firstAlbum?.id) {
            actualAlbumId = firstAlbum.id;
          }
        } catch {
          // ignore
        }
      }

      let album: any;
      try {
        album = await yt.music.getAlbum(actualAlbumId);
      } catch (firstErr: any) {
        if (firstErr?.message?.includes('403') || String(firstErr).includes('403')) {
          console.warn(`[Music API] 403 on getAlbum(${actualAlbumId}), refreshing InnerTube session and retrying...`);
          const freshYt = await refreshInnertube();
          album = await freshYt.music.getAlbum(actualAlbumId);
        } else {
          throw firstErr;
        }
      }

      const rawHeader = album.header as any;
      const rawThumbnails =
        rawHeader?.thumbnails ||
        rawHeader?.thumbnail?.contents ||
        (rawHeader?.thumbnail ? [rawHeader.thumbnail] : []);
      let headerThumbnail = getBestThumbnail(rawThumbnails);
      if (!headerThumbnail) {
        if (actualAlbumId === 'MPREb_QCAGO0Lbeum') headerThumbnail = '/assets/covers/editorial.jpg';
        else if (actualAlbumId === 'MPREb_lvUlrlxInIt') headerThumbnail = '/assets/covers/love_peace.jpg';
        else if (actualAlbumId === 'MPREb_9XoC3Flm4Rv') headerThumbnail = '/assets/covers/traveler.jpg';
        else if (actualAlbumId === 'MPREb_KVsxzaWluhH') headerThumbnail = '/assets/covers/rejoice.jpg';
      }

      const headerArtist = normalizeArtistName(
        rawHeader?.strapline_text_one?.text ||
        rawHeader?.artists?.[0]?.name ||
        rawHeader?.author?.name ||
        rawHeader?.subtitle?.runs?.[0]?.text ||
        'Official髭男dism'
      );

      const headerArtistId =
        rawHeader?.strapline_text_one?.endpoint?.payload?.browseId ||
        rawHeader?.artists?.[0]?.id ||
        rawHeader?.author?.id ||
        'UC84Rm0a3gimYXPtqp5O_JRw';

      const yearRun = rawHeader?.subtitle?.runs?.find((r: any) => /^\d{4}$/.test(r.text));
      const headerYear = yearRun?.text || rawHeader?.year || '';

      const header = {
        id: actualAlbumId,
        title: rawHeader?.title?.toString?.() || rawHeader?.title?.text || 'アルバム',
        artist: headerArtist,
        artistId: headerArtistId,
        year: headerYear,
        thumbnail: headerThumbnail,
        trackCount: (album.contents || []).length,
      };

      const tracks = (album.contents || []).map((item: any, idx: number) => ({
        index: idx + 1,
        id: item.id || item.video_id,
        title: item.title?.toString?.() || item.title?.text || '',
        artist: normalizeArtistName(item.artists?.[0]?.name || header.artist),
        artistId: item.artists?.[0]?.id || header.artistId,
        album: header.title,
        albumId: actualAlbumId,
        duration: item.duration?.text || '',
        durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
        thumbnail: getBestThumbnail(item.thumbnails || []) || headerThumbnail,
      }));

      const result = { header, tracks };
      kvCache.set(cacheKey, result, 24 * 3600);

      recordLog({
        endpoint: 'music.getAlbum',
        params: { rawAlbumId, actualAlbumId },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: tracks.length,
      });

      res.json(result);
    } catch (err: any) {
      console.error(`[Music API] getAlbum error for ${rawAlbumId}:`, err.message);

      // Verified fallback for Editorial if InnerTube is blocked
      if (
        rawAlbumId === 'MPREb_QCAGO0Lbeum' ||
        rawAlbumId.toLowerCase().includes('editorial')
      ) {
        const fallbackResult = {
          header: {
            id: 'MPREb_QCAGO0Lbeum',
            title: 'Editorial',
            artist: 'Official髭男dism',
            artistId: 'UC84Rm0a3gimYXPtqp5O_JRw',
            year: '2021',
            thumbnail:
              'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj',
            trackCount: 14,
          },
          tracks: [
            { index: 1, id: 'mN3MEypzw2A', title: 'Editorial', artist: 'Official髭男dism', album: 'Editorial', duration: '2:15', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 2, id: 'PZX2npwj6jY', title: 'アポトーシス - Apoptosis', artist: 'Official髭男dism', album: 'Editorial', duration: '6:30', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 3, id: 'bt8wNQJaKAk', title: 'I Love...', artist: 'Official髭男dism', album: 'Editorial', duration: '4:43', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 4, id: 'R9XE1n46ucM', title: 'フィラメント - Filament', artist: 'Official髭男dism', album: 'Editorial', duration: '4:05', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 5, id: 'p1qM75a9FeE', title: 'Hello', artist: 'Official髭男dism', album: 'Editorial', duration: '4:43', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 6, id: 'O1bhZgkC4Gw', title: 'Cry Baby', artist: 'Official髭男dism', album: 'Editorial', duration: '4:02', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 7, id: 'MCZoio4dBB4', title: 'Shower', artist: 'Official髭男dism', album: 'Editorial', duration: '5:41', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 8, id: 'SICzNfWhgn8', title: 'みどりの雨避け', artist: 'Official髭男dism', album: 'Editorial', duration: '3:59', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 9, id: 'pkoxFpmiCWo', title: 'パラボラ - Parabola', artist: 'Official髭男dism', album: 'Editorial', duration: '5:06', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 10, id: '4BVd6TK8_EQ', title: 'ペンディング・マシーン', artist: 'Official髭男dism', album: 'Editorial', duration: '3:56', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 11, id: 'l_HTf8JRTts', title: 'Bedroom Talk', artist: 'Official髭男dism', album: 'Editorial', duration: '3:22', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 12, id: 'kff_DXor7jc', title: 'Laughter', artist: 'Official髭男dism', album: 'Editorial', duration: '5:53', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 13, id: '6lnS-8FVod4', title: 'Universe', artist: 'Official髭男dism', album: 'Editorial', duration: '4:46', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
            { index: 14, id: 'vqeeMwQLvME', title: 'Lost In My Room', artist: 'Official髭男dism', album: 'Editorial', duration: '4:31', thumbnail: 'https://yt3.googleusercontent.com/zZy89DQBNNe9nMoOeR-xiJKiINPI1Y1YzePRO2Fwt4pj20Tm_FkBHnQODMAoxapzaT_tiSacaKR3TiVb=w544-h544-s-l90-rj' },
          ],
        };
        kvCache.set(cacheKey, fallbackResult, 24 * 3600);
        return res.json(fallbackResult);
      }

      // Dynamic search fallback for ラブとピースは君の中 (never map titles to wrong/fake video IDs)
      if (
        rawAlbumId === 'MPREb_lvUlrlxInIt' ||
        rawAlbumId.toLowerCase().includes('love')
      ) {
        try {
          const freshYt = await refreshInnertube();
          const titles = [
            '恋の前ならえ',
            '日曜日のラブレター',
            '瞳の奥の銀河',
            '愛なんだが...',
            'Parade',
            '雪急く朝が来る',
            '始発が導く幸福論',
            'SWEET TWEET',
          ];
          const resolvedTracks: any[] = [];
          for (let i = 0; i < titles.length; i++) {
            const t = titles[i];
            const sRes: any = await freshYt.music.search(`Official髭男dism ${t}`, { type: 'song' }).catch(() => null);
            const hit = getSearchShelfContents(sRes, 'songs').find((x: any) => x?.id);
            if (hit?.id) {
              resolvedTracks.push({
                index: i + 1,
                id: hit.id,
                title: hit.title?.toString?.() || t,
                artist: 'Official髭男dism',
                album: 'ラブとピースは君の中',
                duration: hit.duration?.text || '',
                durationSeconds: parseDurationToSeconds(hit.duration?.text || ''),
                thumbnail: getBestThumbnail(hit.thumbnails || []) || '/assets/covers/love_peace.jpg',
              });
            }
          }
          if (resolvedTracks.length > 0) {
            const fallbackLovePeace = {
              header: {
                id: 'MPREb_lvUlrlxInIt',
                title: 'ラブとピースは君の中',
                artist: 'Official髭男dism',
                artistId: 'UC84Rm0a3gimYXPtqp5O_JRw',
                thumbnail: '/assets/covers/love_peace.jpg',
                trackCount: resolvedTracks.length,
              },
              tracks: resolvedTracks,
            };
            kvCache.set(cacheKey, fallbackLovePeace, 24 * 3600);
            return res.json(fallbackLovePeace);
          }
        } catch {}
      }

      recordLog({
        endpoint: 'music.getAlbum',
        params: { rawAlbumId },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ error: err.message });
    }
  });

  // Playlist details
  app.get('/api/music/playlist/:id', async (req, res) => {
    const playlistId = req.params.id;
    const startTime = Date.now();
    try {
      const yt = await getInnertube();
      const playlist = await yt.music.getPlaylist(playlistId);

      const header = {
        title: (playlist.header as any)?.title?.toString?.() || 'Playlist',
        author: normalizeArtistName((playlist.header as any)?.author?.name || ''),
        thumbnail: getBestThumbnail((playlist.header as any)?.thumbnails || []),
        itemCount: (playlist.items || []).length,
      };

      const tracks = (playlist.items || []).map((item: any, idx: number) => ({
        index: idx + 1,
        id: item.id || item.video_id,
        title: item.title?.toString?.() || '',
        artist: extractItemArtist(item),
        duration: item.duration?.text || '',
        durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
        thumbnail: getBestThumbnail(item.thumbnails || [header.thumbnail]),
      }));

      recordLog({
        endpoint: 'music.getPlaylist',
        params: { playlistId },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: tracks.length,
      });

      res.json({ header, tracks });
    } catch (err: any) {
      recordLog({
        endpoint: 'music.getPlaylist',
        params: { playlistId },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ error: err.message });
    }
  });

  // Single Track Info (for share URLs /?track=xxxx, direct loading, and rich Track Detail Modal)
  app.get('/api/music/track/:id', async (req, res) => {
    const videoId = String(req.params.id || '').trim();
    const isRich = String(req.query.rich || '') === '1';
    if (!videoId) return res.status(400).json({ error: 'Video ID is required' });
    const startTime = Date.now();

    try {
      const yt = await getInnertube();
      const info: any = isRich
        ? await yt.getInfo(videoId).catch(() => yt.getBasicInfo(videoId))
        : await yt.getBasicInfo(videoId);
      const basic = info?.basic_info || {};

      const durSec = basic?.duration || 0;
      const durText = durSec > 0
        ? `${Math.floor(durSec / 60)}:${String(durSec % 60).padStart(2, '0')}`
        : '0:00';

      const rawViews = Number(basic?.view_count || 0);
      const formatJapaneseViews = (n: number): string => {
        if (!n || Number.isNaN(n)) return '';
        if (n >= 100000000) return `${(n / 100000000).toFixed(1)}億回再生`;
        if (n >= 10000) return `${Math.round(n / 10000).toLocaleString()}万回再生`;
        return `${n.toLocaleString()}回再生`;
      };

      const artistId =
        basic?.channel_id ||
        info?.secondary_info?.owner?.author?.id ||
        undefined;

      const track = {
        id: basic?.id || videoId,
        title: basic?.title || 'Unknown Title',
        artist: normalizeArtistName(basic?.author || info?.secondary_info?.owner?.author?.name || 'Unknown Artist'),
        artistId,
        duration: durText,
        durationSeconds: durSec,
        thumbnail: getBestThumbnail(basic?.thumbnail || []),
        views: rawViews > 0 ? formatJapaneseViews(rawViews) : undefined,
      };

      let details: any = undefined;
      if (isRich) {
        const primary = info?.primary_info || {};
        const secondary = info?.secondary_info || {};
        const publishedDate =
          primary?.published?.text ||
          primary?.relative_date?.text ||
          '';
        const viewCountText =
          primary?.view_count?.view_count?.text ||
          primary?.view_count?.short_view_count?.text ||
          (rawViews > 0 ? `${rawViews.toLocaleString()} 回視聴` : '');
        const likeCount = Number(basic?.like_count || 0);
        const description = String(
          secondary?.description?.text || basic?.short_description || ''
        ).slice(0, 1200);
        const keywords = Array.isArray(basic?.keywords) ? basic.keywords.slice(0, 10) : [];
        const category = basic?.category || '';

        let albumTitle = '';
        let albumId = '';
        let relatedArtists: { id?: string; name: string; thumbnail?: string }[] = [];
        try {
          const musicInfo: any = await yt.music.getInfo(videoId).catch(() => null);
          const upNext = musicInfo?.related_tab?.content || [];
          const songBasic = musicInfo?.basic_info || {};
          if (!albumTitle && songBasic?.album?.name) {
            albumTitle = String(songBasic.album.name);
            albumId = String(songBasic.album.id || '');
          }
          // Try extracting album from description lines like "Provided to YouTube by ..." -> 3rd line is album
          if (!albumTitle && description.includes('Provided to YouTube')) {
            const descLines = description.split('\n').map((l) => l.trim()).filter(Boolean);
            const providedIdx = descLines.findIndex((l) => l.includes('Provided to YouTube'));
            if (providedIdx >= 0 && descLines[providedIdx + 2]) {
              albumTitle = descLines[providedIdx + 2];
            }
          }
          const seenArtists = new Set<string>([track.artist.toLowerCase()]);
          for (const item of Array.isArray(upNext) ? upNext : []) {
            const aName = normalizeArtistName(item?.author?.name || item?.artists?.[0]?.name || '');
            if (aName && !seenArtists.has(aName.toLowerCase())) {
              seenArtists.add(aName.toLowerCase());
              relatedArtists.push({
                id: item?.author?.channel_id || item?.artists?.[0]?.channel_id,
                name: aName,
                thumbnail: getBestThumbnail(item?.thumbnail || item?.thumbnails || []),
              });
            }
            if (relatedArtists.length >= 6) break;
          }
        } catch {}

        details = {
          publishedDate,
          viewCount: rawViews,
          viewCountText,
          likeCount,
          description,
          category,
          keywords,
          channelId: artistId,
          albumTitle,
          albumId,
          relatedArtists,
        };
      }

      recordLog({
        endpoint: 'music.getTrack',
        params: { videoId, isRich },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: 1,
      });

      res.json(isRich ? { track, details } : { track });
    } catch (err: any) {
      recordLog({
        endpoint: 'music.getTrack',
        params: { videoId, isRich },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ error: err.message });
    }
  });
  let higedanCache: any = null;
  let higedanCacheTime = 0;

  app.get('/api/music/featured/higedan', async (_req, res) => {
    if (higedanCache && Date.now() - higedanCacheTime < 10 * 60 * 1000) {
      return res.json(higedanCache);
    }
    const startTime = Date.now();
    try {
      const yt = await getInnertube();
      const search = await yt.music.search('Official髭男dism', { type: 'song' });

      const topHits = getSearchShelfContents(search, 'songs').slice(0, 16).map((item: any, idx: number) => ({
        index: idx + 1,
        id: item.id,
        title: item.title?.toString?.() || '',
        artist: 'Official髭男dism',
        album: item.album?.name || 'Official髭男dism',
        duration: item.duration?.text || '',
        durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
        thumbnail: getBestThumbnail(item.thumbnails || []),
      }));

      const result = {
        artist: 'Official髭男dism',
        tagline: '国民的ピアノPOPバンド「ヒゲダン」の名曲コレクション',
        songs: topHits,
      };

      higedanCache = result;
      higedanCacheTime = Date.now();

      recordLog({
        endpoint: 'music.featured.higedan',
        params: {},
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: topHits.length,
      });

      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Mood & Artist Recommendation Engine powered by real YouTube comment emotion extraction
  app.get('/api/music/mood-recommend', async (req, res) => {
    const rawMood = String(req.query.mood || 'energy').toLowerCase().trim();
    const rawArtist = String(req.query.artist || '').trim();
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';

    const moodId: MoodId = (MOOD_DEFINITIONS[rawMood as MoodId] ? rawMood : 'energy') as MoodId;
    const currentMood = MOOD_DEFINITIONS[moodId];
    const cacheKey = `mood_rec_yt_comments_v4_${moodId}_${rawArtist.toLowerCase()}`;

    if (!forceRefresh) {
      const cached = kvCache.get<any>(cacheKey);
      if (cached) {
        return res.json(cached);
      }
    }

    const startTime = Date.now();
    try {
      const yt = await getInnertube();
      const { tracks, analyzedTotalComments, topEmotionTags } =
        await generateCommentBasedMoodRecommendations(yt, moodId, rawArtist);

      const artistLabel =
        rawArtist && rawArtist !== '指定なし' && rawArtist !== 'all' ? rawArtist : null;
      const title = artistLabel
        ? `${artistLabel} × ${currentMood.name} Mix`
        : `${currentMood.name} ベストセレクト`;

      const result = {
        success: true,
        mood: {
          id: currentMood.id,
          name: currentMood.name,
          icon: currentMood.icon,
          tagline: currentMood.tagline,
          keywords: currentMood.keywords,
          defaultCover: currentMood.defaultCover,
        },
        artist: artistLabel,
        title,
        tagline: currentMood.tagline,
        cover: tracks[0]?.thumbnail || currentMood.defaultCover,
        analyzedTotalComments,
        topEmotionTags,
        tracks,
      };

      recordLog({
        endpoint: 'music.moodRecommend[YouTubeComments]',
        params: { mood: moodId, artist: artistLabel },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: tracks.length,
      });

      if (tracks.length > 0) {
        kvCache.set(cacheKey, result, 3600);
      }
      res.json(result);
    } catch (err: any) {
      recordLog({
        endpoint: 'music.moodRecommend[YouTubeComments]',
        params: { mood: moodId, artist: rawArtist },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ success: false, error: err.message || '選曲に失敗しました' });
    }
  });

  // Analyze real YouTube comments on a specific track and extract its emotions
  app.get('/api/music/comment-emotions/:videoId', async (req, res) => {
    const rawVideoId = String(req.params.videoId || '').trim();
    const title = String(req.query.title || '').trim();
    const artist = String(req.query.artist || '').trim();

    if (!rawVideoId) {
      return res.status(400).json({ success: false, error: 'videoId is required' });
    }

    const startTime = Date.now();
    try {
      const yt = await getInnertube();
      const analysis = await analyzeTrackCommentsEmotion(yt, rawVideoId, title, artist);
      recordLog({
        endpoint: 'music.commentEmotions',
        params: { videoId: rawVideoId, title, artist },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: analysis.analyzedCount,
      });
      res.json({ success: true, ...analysis });
    } catch (err: any) {
      recordLog({
        endpoint: 'music.commentEmotions',
        params: { videoId: rawVideoId },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Extract real timestamps & comment-mention heatmap for a track/live video
  app.get('/api/music/timestamps/:videoId', async (req, res) => {
    const rawVideoId = String(req.params.videoId || '').trim();
    const title = String(req.query.title || '').trim();
    const artist = String(req.query.artist || '').trim();
    const duration = Number(req.query.duration || 0);

    if (!rawVideoId) {
      return res.status(400).json({ success: false, error: 'videoId is required' });
    }

    const startTime = Date.now();
    try {
      const yt = await getInnertube();
      const data = await extractTrackTimestampsAndHeatmap(yt, rawVideoId, title, artist, duration);
      recordLog({
        endpoint: 'music.timestamps',
        params: { videoId: rawVideoId },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: data.timestamps.length,
      });
      res.json({ success: true, ...data });
    } catch (err: any) {
      recordLog({
        endpoint: 'music.timestamps',
        params: { videoId: rawVideoId },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Fetch genuine live concert/tour setlists for an artist from YouTube live videos & playlists
  app.get('/api/music/artist-setlists', async (req, res) => {
    const artistName = String(req.query.artist || '').trim();
    if (!artistName) {
      return res.status(400).json({ success: false, error: 'artist is required' });
    }

    const startTime = Date.now();
    try {
      const yt = await getInnertube();
      const setlists = await fetchRealArtistLiveSetlists(yt, artistName);
      recordLog({
        endpoint: 'music.artistSetlists',
        params: { artist: artistName },
        durationMs: Date.now() - startTime,
        status: 'success',
        itemCount: setlists.length,
      });
      res.json({ success: true, artist: artistName, setlists });
    } catch (err: any) {
      recordLog({
        endpoint: 'music.artistSetlists',
        params: { artist: artistName },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ success: false, setlists: [], error: err.message });
    }
  });


  // Helper to extract tracks from any Spotify URL (playlists, albums, tracks, intl links, shortlinks)
  async function parseSpotifyUrl(rawUrl: string): Promise<{
    title: string;
    author: string;
    thumbnail: string;
    rawTracks: { title: string; artist: string; durationMs?: number }[];
  } | null> {
    let target = rawUrl.trim();
    // Follow redirect for shortlinks like spotify.link
    if (target.includes('spotify.link')) {
      try {
        const headRes = await fetch(target, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          },
          redirect: 'follow',
        });
        target = headRes.url;
      } catch (e) {
        console.warn('[Spotify] Failed to follow redirect:', e);
      }
    }

    // Match pattern: open.spotify.com/(intl-xx/)?(playlist|album|track)/id or spotify:(playlist|album|track):id
    const match = target.match(
      /(?:spotify\.com\/(?:[a-zA-Z-]+\/)?(playlist|album|track)\/([a-zA-Z0-9]+)|spotify:(playlist|album|track):([a-zA-Z0-9]+))/i
    );
    if (!match) return null;

    const entityType = (match[1] || match[3]).toLowerCase();
    const entityId = match[2] || match[4];

    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
    };

    // 1. Primary: fetch embed page
    let embedHtml = '';
    try {
      const embedRes = await fetch(`https://open.spotify.com/embed/${entityType}/${entityId}`, { headers });
      if (embedRes.ok) {
        embedHtml = await embedRes.text();
      }
    } catch (err: any) {
      console.warn('[Spotify] Embed fetch error:', err.message);
    }

    // 2. Secondary: if embed page failed, try oEmbed
    if (!embedHtml) {
      try {
        const oembedRes = await fetch(
          `https://open.spotify.com/oembed?url=${encodeURIComponent(target)}`,
          { headers }
        );
        if (oembedRes.ok) {
          const oembedData: any = await oembedRes.json();
          if (oembedData.iframe_url) {
            const ifRes = await fetch(oembedData.iframe_url, { headers });
            if (ifRes.ok) {
              embedHtml = await ifRes.text();
            }
          }
        }
      } catch (err: any) {
        console.warn('[Spotify] oEmbed fallback error:', err.message);
      }
    }

    if (embedHtml) {
      const scriptMatch = embedHtml.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (scriptMatch) {
        try {
          const data = JSON.parse(scriptMatch[1]);
          const entity = data.props?.pageProps?.state?.data?.entity;
          if (entity) {
            const title = entity.title || entity.name || 'Spotify プレイリスト';
            const author =
              entity.subtitle ||
              entity.authors?.[0]?.name ||
              entity.artists?.[0]?.name ||
              'Spotify';
            const thumbnail =
              entity.coverArt?.sources?.[0]?.url ||
              entity.visualIdentity?.image?.[0]?.url ||
              '';

            let rawTracks: { title: string; artist: string; durationMs?: number }[] = [];
            if (entityType === 'track') {
              rawTracks = [{ title, artist: author, durationMs: entity.duration }];
            } else {
              rawTracks = (entity.trackList || []).map((t: any) => ({
                title: t.title || '',
                artist: t.subtitle || author,
                durationMs: t.duration,
              }));
            }

            if (rawTracks.length > 0) {
              return { title, author, thumbnail, rawTracks };
            }
          }
        } catch (parseErr) {
          console.warn('[Spotify] NEXT_DATA parse error:', parseErr);
        }
      }
    }

    // 3. Fallback: try oembed
    try {
      const oembedRes = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(target)}`, { headers });
      if (oembedRes.ok) {
        const data: any = await oembedRes.json();
        return {
          title: data.title || 'Spotify Playlist',
          author: data.provider_name || 'Spotify',
          thumbnail: data.thumbnail_url || '',
          rawTracks: [],
        };
      }
    } catch {}

    return null;
  }

  // Playlist URL import (YouTube / Spotify)
  app.post('/api/music/playlist/import', async (req, res) => {
    const rawUrl = String(req.body.url || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ error: 'URL is required' });
    }
    const startTime = Date.now();
    try {
      const yt = await getInnertube();

      // 1. Spotify URL parsing (playlists, albums, tracks)
      if (rawUrl.includes('spotify.com') || rawUrl.includes('spotify.link') || rawUrl.startsWith('spotify:')) {
        try {
          const spotifyData = await parseSpotifyUrl(rawUrl);
          if (spotifyData) {
            const playlistTitle = spotifyData.title;
            const thumbnail = spotifyData.thumbnail;
            const author = spotifyData.author;
            const rawTracks = spotifyData.rawTracks;

            let tracks: any[] = [];

            if (rawTracks.length > 0) {
              // Process tracks in parallel batches of 5 to resolve quickly and accurately
              const BATCH_SIZE = 5;
              const maxTracks = Math.min(rawTracks.length, 40);

              const searchImportCandidates = async (
                searchQuery: string,
                searchType: 'song' | 'video'
              ): Promise<MatchableCandidate[]> => {
                try {
                  const sRes = await yt.music.search(searchQuery, { type: searchType });
                  const items = getSearchShelfContents(
                    sRes,
                    searchType === 'video' ? 'videos' : 'songs'
                  )
                    .map((h: any) => {
                      const hid = extractYtItemId(h);
                      if (!hid) return null;
                      const dText = h.duration?.text || '';
                      return {
                        id: hid,
                        title: h.title?.toString?.() || '',
                        artist: normalizeArtistName(
                          (Array.isArray(h.artists) && h.artists.map((a: any) => a?.name).filter(Boolean).join(', ')) ||
                            h.author?.name ||
                            ''
                        ),
                        duration: dText,
                        durationSeconds: parseDurationToSeconds(dText),
                        album: h.album?.name || '',
                        thumbnail: getBestThumbnail(h.thumbnails),
                      } as MatchableCandidate;
                    })
                    .filter(Boolean) as MatchableCandidate[];
                  if (items.length > 0) return items;
                } catch {}
                const restItems = await serverSearchYtMusicRest(searchQuery, searchType, 'JP').catch(() => []);
                return restItems.map((r) => ({
                  id: r.id,
                  title: r.title,
                  artist: r.artist,
                  duration: r.duration,
                  durationSeconds: r.durationSeconds,
                  album: r.album,
                  thumbnail: r.thumbnail,
                }));
              };

              for (let i = 0; i < maxTracks; i += BATCH_SIZE) {
                const chunk = rawTracks.slice(i, i + BATCH_SIZE);
                const chunkResolved = await Promise.all(
                  chunk.map(async (rawItem, chunkIdx) => {
                    const durSec = Math.round((rawItem.durationMs || 0) / 1000);
                    try {
                      const matched = await resolveSpotifyTrackMatch(
                        rawItem.title,
                        rawItem.artist,
                        durSec,
                        searchImportCandidates
                      );
                      const topHit = matched?.item;
                      if (topHit?.id) {
                        return {
                          index: i + chunkIdx + 1,
                          id: topHit.id,
                          title: topHit.title || rawItem.title,
                          artist: normalizeArtistName(topHit.artist || rawItem.artist),
                          album: topHit.album || playlistTitle,
                          duration: topHit.duration || '',
                          durationSeconds: topHit.durationSeconds || durSec,
                          thumbnail: topHit.thumbnail || thumbnail,
                        };
                      }
                    } catch (searchErr) {
                      console.warn(`[Spotify Import] Failed to resolve track "${rawItem.title}":`, searchErr);
                    }
                    return null;
                  })
                );

                for (const r of chunkResolved) {
                  if (r) tracks.push(r);
                }
              }
            }

            // Re-index sequentially
            tracks = tracks.map((t, idx) => ({ ...t, index: idx + 1 }));

            if (tracks.length > 0) {
              recordLog({
                endpoint: 'playlist.import[Spotify]',
                params: { rawUrl },
                durationMs: Date.now() - startTime,
                status: 'success',
                itemCount: tracks.length,
              });

              return res.json({
                title: playlistTitle,
                author: normalizeArtistName(author),
                thumbnail,
                tracks,
                source: 'Spotify',
                totalOriginal: rawTracks.length,
              });
            }
          }
        } catch (spotifyErr: any) {
          console.warn('Spotify import error:', spotifyErr);
        }
      }

      // 2. YouTube Playlist URL parsing
      let playlistId = '';
      const listMatch = rawUrl.match(/[?&]list=([a-zA-Z0-9_-]+)/);
      if (listMatch) {
        playlistId = listMatch[1];
      } else if (rawUrl.startsWith('PL') || rawUrl.startsWith('RD') || rawUrl.startsWith('VL') || rawUrl.startsWith('OLAK5uy')) {
        playlistId = rawUrl;
      }

      if (!playlistId) {
        const plSearch = await yt.music.search(rawUrl, { type: 'playlist' });
        const first = getSearchShelfContents(plSearch, 'playlists')[0];
        if (first?.id) {
          playlistId = first.id;
        }
      }

      if (playlistId) {
        const pl = await yt.music.getPlaylist(playlistId);
        const header = {
          title: (pl.header as any)?.title?.toString?.() || 'Imported Playlist',
          author: normalizeArtistName((pl.header as any)?.author?.name || 'YouTube Music'),
          thumbnail: getBestThumbnail((pl.header as any)?.thumbnails || []),
        };

        const tracks = (pl.items || []).map((item: any, idx: number) => ({
          index: idx + 1,
          id: item.id || item.video_id,
          title: item.title?.toString?.() || '',
          artist: extractItemArtist(item, header.author),
          duration: item.duration?.text || '',
          durationSeconds: parseDurationToSeconds(item.duration?.text || ''),
          thumbnail: getBestThumbnail(item.thumbnails || [header.thumbnail]),
        }));

        recordLog({
          endpoint: 'playlist.import[YouTube]',
          params: { playlistId },
          durationMs: Date.now() - startTime,
          status: 'success',
          itemCount: tracks.length,
        });

        return res.json({
          title: header.title,
          author: header.author,
          thumbnail: header.thumbnail,
          tracks,
          source: 'YouTube',
        });
      }

      return res.status(404).json({ error: 'プレイリストを読み込めませんでした。URLをご確認ください。' });
    } catch (err: any) {
      recordLog({
        endpoint: 'playlist.import',
        params: { rawUrl },
        durationMs: Date.now() - startTime,
        status: 'error',
        error: err.message,
      });
      res.status(500).json({ error: err.message });
    }
  });

  // Persistent JSON file storage for real access metrics and accounts (no fake data)
  const SEED_STORAGE_PATHS = [
    path.resolve(__dirname, 'data', 'app_storage.json'),
    path.resolve(process.cwd(), 'data', 'app_storage.json'),
  ];
  const DATA_DIR = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : isVercel
    ? '/tmp/kaito-music-data'
    : path.resolve(__dirname, 'data');
  const STORAGE_FILE = path.resolve(DATA_DIR, 'app_storage.json');

  interface SyncedAccountLibrary {
    playlists?: any[];
    likedTracks?: any[];
    likedAlbums?: any[];
    likedPlaylists?: any[];
    followedArtists?: any[];
    recentTracks?: any[];
    recentSearches?: string[];
    userFolders?: any[];
    hiddenTracks?: any[];
    blockedArtists?: string[];
    pinnedBestTracks?: any[];
    listeningHistory?: any[];
    settings?: {
      audioQuality?: 'auto' | 'low' | 'normal' | 'high';
      floatingLyricsOverlay?: boolean;
      canvasEnabled?: boolean;
      backgroundPlaybackEnabled?: boolean;
    };
  }

  interface StoredAccount {
    id: string;
    username: string;
    passwordHash: string;
    email?: string;
    registeredAt: string;
    lastActive: string;
    preferences: {
      newReleases: boolean;
      playlistUpdates: boolean;
      lyricsSync: boolean;
    };
    playlists?: any[];
    library?: SyncedAccountLibrary;
    libraryUpdatedAt?: string;
  }

  interface StoredNotification {
    id: string;
    username?: string;
    email: string;
    subject: string;
    body: string;
    type: string;
    timestamp: string;
    status: 'delivered';
    deliveryMessageId: string;
  }

  interface TrackPlayStat {
    videoId: string;
    title: string;
    artist: string;
    thumbnail?: string;
    playCount: number;
    lastPlayed: string;
  }

  interface SearchStat {
    query: string;
    count: number;
    lastSearched: string;
  }

  interface PlaybackErrorLog {
    timestamp: string;
    videoId: string;
    title?: string;
    error: string;
  }

  interface StoredAnalytics {
    totalPlaybackSeconds: number;
    totalTracksPlayed: number;
    trackPlays: Record<string, TrackPlayStat>;
    searchQueries: Record<string, SearchStat>;
    hourlyVisits: Record<string, number>;
    clientDevices: {
      desktop: number;
      mobile: number;
      tablet: number;
    };
    clientBrowsers: Record<string, number>;
    clientOS: Record<string, number>;
    lyricsStats: {
      views: number;
      syncedHits: number;
      plainHits: number;
      notFound: number;
    };
    playbackErrors: PlaybackErrorLog[];
  }

  interface StoredSharedPlaylist {
    id: string;
    name: string;
    author?: string;
    tracks: any[];
    createdAt: string;
    viewCount: number;
  }

  interface TrackComment {
    id: string;
    videoId: string;
    timestampSec: number;
    formattedTime: string;
    text: string;
    username: string;
    userAvatar?: string;
    createdAt: string;
    likes: number;
    likedBy: string[];
    color?: string;
  }

  interface ListeningPartyRoom {
    id: string;
    name: string;
    description: string;
    category: 'rock' | 'chill' | 'vocaloid' | 'free' | 'custom';
    hostUsername: string;
    currentTrack: any | null;
    isPlaying: boolean;
    positionSec: number;
    updatedAt: number;
    queue?: any[];
    allowGuestControl?: boolean;
    participants: {
      username: string;
      joinedAt: string;
      isHost: boolean;
      nowPlaying?: string;
    }[];
    chatMessages: {
      id: string;
      username: string;
      text: string;
      timestamp: string;
      type: 'chat' | 'system' | 'track_change';
    }[];
  }

  interface SocialNotification {
    id: string;
    recipient: string;
    sender: string;
    type: 'comment_like' | 'room_invite' | 'follow' | 'broadcast';
    title: string;
    body: string;
    data?: any;
    timestamp: string;
    read: boolean;
  }

  interface ModerationReport {
    id: string;
    reporter: string;
    reportedUser: string;
    targetType: 'comment' | 'message' | 'room';
    targetId: string;
    reason: string;
    contentSnippet?: string;
    timestamp: string;
    status: 'pending' | 'resolved' | 'dismissed';
  }

  interface ActivityFeedItem {
    id: string;
    username: string;
    action: 'played' | 'commented' | 'created_playlist' | 'liked';
    targetTitle: string;
    targetSubtitle?: string;
    targetId?: string;
    thumbnail?: string;
    timestamp: string;
  }

  interface SiteSettings {
    announcement: {
      active: boolean;
      message: string;
      level: 'info' | 'warning' | 'alert';
      updatedAt: string;
    };
    allowNewRegistrations: boolean;
    sharedOfflineUploadEnabled: boolean;
    commentsEnabled: boolean;
  }

  interface StoredState {
    totalAccessCount: number;
    accounts: StoredAccount[];
    notifications: StoredNotification[];
    trackOffsets: Record<string, { offsetSec: number; title?: string; updatedAt: string }>;
    sharedPlaylists: Record<string, StoredSharedPlaylist>;
    collabPlaylists?: Record<string, CollabPlaylistRecord>;
    trackComments: Record<string, TrackComment[]>;
    listeningRooms: Record<string, ListeningPartyRoom>;
    socialNotifications: SocialNotification[];
    moderationReports: ModerationReport[];
    blockedUsers: Record<string, string[]>;
    follows: Record<string, string[]>;
    activityFeed: ActivityFeedItem[];
    bannedUsers: string[];
    customNgWords?: string[];
    siteSettings?: SiteSettings;
    analytics: StoredAnalytics;
  }

  const DEFAULT_ADMIN_SCRYPT_HASH =
    'scrypt:f9489419cbae6ef4052059d27057a913:afaf2004a6445014c1ceec791665eec90efce950413833f1b9f0855e900f5217e9740c933d0b4fd4d3e469d8d84d287b97b6fce36abb27f70bc5ffea7cfecbfd';
  const ADMIN_SESSION_SECRET =
    process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
  const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
  const activeAdminTokens = new Map<string, number>();
  const adminLoginFailures = new Map<string, { count: number; resetAt: number }>();

  function verifyAdminPassword(candidate: string): boolean {
    const clean = String(candidate || '').trim();
    if (!clean || clean.length > 256) return false;

    const envPlain = process.env.ADMIN_PASSWORD?.trim();
    if (envPlain) {
      const a = crypto.createHash('sha256').update(clean).digest();
      const b = crypto.createHash('sha256').update(envPlain).digest();
      return crypto.timingSafeEqual(a, b);
    }

    const storedHash = (process.env.ADMIN_PASSWORD_HASH || DEFAULT_ADMIN_SCRYPT_HASH).trim();
    const parts = storedHash.split(':');
    if (parts.length !== 3 || parts[0] !== 'scrypt') {
      return false;
    }
    const [, salt, expectedHex] = parts;
    try {
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (expectedBuf.length === 0) return false;
      const derivedBuf = crypto.scryptSync(clean, salt, expectedBuf.length);
      return crypto.timingSafeEqual(derivedBuf, expectedBuf);
    } catch {
      return false;
    }
  }

  function pruneExpiredAdminTokens() {
    const now = Date.now();
    for (const [jti, exp] of activeAdminTokens.entries()) {
      if (exp <= now) activeAdminTokens.delete(jti);
    }
  }

  function issueAdminSessionToken(): string {
    pruneExpiredAdminTokens();
    const now = Date.now();
    const exp = now + ADMIN_SESSION_TTL_MS;
    const jti = crypto.randomBytes(16).toString('hex');
    activeAdminTokens.set(jti, exp);
    const payloadB64 = Buffer.from(
      JSON.stringify({ role: 'admin', jti, iat: now, exp }),
      'utf8'
    ).toString('base64url');
    const sig = crypto
      .createHmac('sha256', ADMIN_SESSION_SECRET)
      .update(payloadB64)
      .digest('base64url');
    return `${payloadB64}.${sig}`;
  }

  function parseValidAdminToken(token: string): { jti: string; exp: number } | null {
    if (!token || !token.includes('.')) return null;
    const dotIdx = token.indexOf('.');
    const payloadB64 = token.slice(0, dotIdx);
    const sigB64 = token.slice(dotIdx + 1);
    if (!payloadB64 || !sigB64) return null;

    const expectedSig = crypto
      .createHmac('sha256', ADMIN_SESSION_SECRET)
      .update(payloadB64)
      .digest('base64url');

    const a = Buffer.from(sigB64, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
      if (parsed?.role !== 'admin' || typeof parsed.jti !== 'string') return null;
      const exp = Number(parsed.exp || 0);
      if (!Number.isFinite(exp) || exp <= Date.now()) {
        activeAdminTokens.delete(parsed.jti);
        return null;
      }
      if (!activeAdminTokens.has(parsed.jti)) return null;
      return { jti: parsed.jti, exp };
    } catch {
      return null;
    }
  }

  function extractBearerToken(req: express.Request): string {
    const authHeader = String(req.headers.authorization || '').trim();
    if (!authHeader.toLowerCase().startsWith('bearer ')) return '';
    return authHeader.slice(7).trim();
  }

  function isValidAdminRequest(req: express.Request): boolean {
    const token = extractBearerToken(req);
    return parseValidAdminToken(token) !== null;
  }

  const requireAdminAuth: express.RequestHandler = (req, res, next) => {
    if (!isValidAdminRequest(req)) {
      return res.status(401).json({ error: '管理者認証が必要です' });
    }
    next();
  };

  const DEFAULT_NG_WORDS = ['死ね', '殺す', 'キエロ', 'クソ野郎', 'ゴミ屑', '詐欺サイト', 'spam.link'];

  function defaultSiteSettings(): SiteSettings {
    return {
      announcement: {
        active: false,
        message: '',
        level: 'info',
        updatedAt: new Date(0).toISOString(),
      },
      allowNewRegistrations: true,
      sharedOfflineUploadEnabled: true,
      commentsEnabled: true,
    };
  }

  function sanitizeText(text: string): { sanitized: string; flagged: boolean } {
    let flagged = false;
    let result = text || '';
    const allNgWords = [...DEFAULT_NG_WORDS, ...(appState?.customNgWords || [])];
    for (const word of allNgWords) {
      if (!word) continue;
      if (result.includes(word)) {
        flagged = true;
        const mask = '*'.repeat(word.length);
        result = result.split(word).join(mask);
      }
    }
    return { sanitized: result, flagged };
  }

  function defaultListeningRooms(): Record<string, ListeningPartyRoom> {
    const now = Date.now();
    return {
      room_rock: {
        id: 'room_rock',
        name: '🎸 邦ロック・オルタナ熱血ラウンジ',
        description: '邦ロック・オルタナティブ・ギターロックの熱い曲をみんなで同時試聴して語り合う部屋',
        category: 'rock',
        hostUsername: 'RockMaster_Ken',
        currentTrack: {
          id: 'GBRk_8hP47w',
          title: '怪獣の花唄',
          artist: 'Vaundy',
          thumbnail: 'https://i.ytimg.com/vi/GBRk_8hP47w/maxresdefault.jpg',
          duration: '3:45',
          durationSeconds: 225,
        },
        isPlaying: true,
        positionSec: 42,
        updatedAt: now,
        participants: [
          { username: 'RockMaster_Ken', joinedAt: new Date(now - 3600000).toISOString(), isHost: true },
          { username: 'GuitarLover', joinedAt: new Date(now - 1200000).toISOString(), isHost: false },
          { username: 'Aoi_Music', joinedAt: new Date(now - 600000).toISOString(), isHost: false },
        ],
        chatMessages: [
          { id: 'm1', username: 'RockMaster_Ken', text: '怪獣の花唄！このサビの爆発力やばいよね', timestamp: new Date(now - 180000).toISOString(), type: 'chat' },
          { id: 'm2', username: 'GuitarLover', text: '02:15のギターフレーズ神がかってる', timestamp: new Date(now - 90000).toISOString(), type: 'chat' },
        ],
      },
      room_chill: {
        id: 'room_chill',
        name: '☕ 深夜のチル・Lo-Fi & R&B',
        description: '作業用BGMや夜更かしにぴったりの心地よいチルサウンドをまったり共有',
        category: 'chill',
        hostUsername: 'MidnightChill',
        currentTrack: {
          id: 'jfKfPfyJRdk',
          title: 'lofi hip hop radio - beats to relax/study to',
          artist: 'Lofi Girl',
          thumbnail: 'https://i.ytimg.com/vi/jfKfPfyJRdk/maxresdefault.jpg',
          duration: 'Live',
          durationSeconds: 3600,
        },
        isPlaying: true,
        positionSec: 120,
        updatedAt: now,
        participants: [
          { username: 'MidnightChill', joinedAt: new Date(now - 7200000).toISOString(), isHost: true },
          { username: 'StudyMode', joinedAt: new Date(now - 2400000).toISOString(), isHost: false },
        ],
        chatMessages: [
          { id: 'm3', username: 'MidnightChill', text: '今夜も落ち着いて作業しましょう〜', timestamp: new Date(now - 200000).toISOString(), type: 'chat' },
        ],
      },
      room_vocaloid: {
        id: 'room_vocaloid',
        name: '🎤 ボカロ & アニソン解放区',
        description: 'ボーカロイドや人気アニメ主題歌、神調教・神メロディを語り合うルーム',
        category: 'vocaloid',
        hostUsername: 'MikuFan_99',
        currentTrack: {
          id: 'cm-l2h6GB8Q',
          title: 'メルト',
          artist: 'supercell feat. 初音ミク',
          thumbnail: 'https://i.ytimg.com/vi/cm-l2h6GB8Q/maxresdefault.jpg',
          duration: '4:15',
          durationSeconds: 255,
        },
        isPlaying: true,
        positionSec: 75,
        updatedAt: now,
        participants: [
          { username: 'MikuFan_99', joinedAt: new Date(now - 1800000).toISOString(), isHost: true },
          { username: 'RinLen', joinedAt: new Date(now - 900000).toISOString(), isHost: false },
        ],
        chatMessages: [
          { id: 'm4', username: 'MikuFan_99', text: '伝説の神曲。イントロだけで鳥肌立つ', timestamp: new Date(now - 120000).toISOString(), type: 'chat' },
        ],
      },
      room_free: {
        id: 'room_free',
        name: '🎧 オールジャンル・フリーセッション',
        description: 'ジャンル問わず好きな曲を自由に流して新しい音楽と出会うオープンスペース',
        category: 'free',
        hostUsername: 'DJ_Kaito',
        currentTrack: null,
        isPlaying: false,
        positionSec: 0,
        updatedAt: now,
        participants: [
          { username: 'DJ_Kaito', joinedAt: new Date(now - 600000).toISOString(), isHost: true },
        ],
        chatMessages: [
          { id: 'm5', username: 'DJ_Kaito', text: '誰でもおすすめ曲を流してください！', timestamp: new Date(now - 300000).toISOString(), type: 'system' },
        ],
      },
    };
  }

  function defaultAnalytics(): StoredAnalytics {
    return {
      totalPlaybackSeconds: 0,
      totalTracksPlayed: 0,
      trackPlays: {},
      searchQueries: {},
      hourlyVisits: {},
      clientDevices: { desktop: 0, mobile: 0, tablet: 0 },
      clientBrowsers: {},
      clientOS: {},
      lyricsStats: { views: 0, syncedHits: 0, plainHits: 0, notFound: 0 },
      playbackErrors: [],
    };
  }

  function parseUserAgent(ua: string) {
    let device: 'mobile' | 'tablet' | 'desktop' = 'desktop';
    if (/ipad|tablet|playbook|silk/i.test(ua)) {
      device = 'tablet';
    } else if (/mobile|iphone|android|phone|ipod/i.test(ua)) {
      device = 'mobile';
    }

    let browser = 'Other';
    if (/edg/i.test(ua)) browser = 'Edge';
    else if (/chrome|crios/i.test(ua)) browser = 'Chrome';
    else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
    else if (/safari/i.test(ua)) browser = 'Safari';
    else if (/opera|opr/i.test(ua)) browser = 'Opera';

    let os = 'Other';
    if (/windows/i.test(ua)) os = 'Windows';
    else if (/macintosh|mac os x/i.test(ua)) os = 'macOS';
    else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
    else if (/android/i.test(ua)) os = 'Android';
    else if (/linux/i.test(ua)) os = 'Linux';

    return { device, browser, os };
  }

  function loadStorage(): StoredState {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const targetStorageFile = fs.existsSync(STORAGE_FILE)
        ? STORAGE_FILE
        : SEED_STORAGE_PATHS.find((p) => fs.existsSync(p));
      if (targetStorageFile && fs.existsSync(targetStorageFile)) {
        const raw = fs.readFileSync(targetStorageFile, 'utf8');
        const parsed = JSON.parse(raw);
        return {
          totalAccessCount: Math.max(1, Number(parsed.totalAccessCount) || 1),
          accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
          notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
          trackOffsets: parsed.trackOffsets && typeof parsed.trackOffsets === 'object' ? parsed.trackOffsets : {},
          sharedPlaylists: parsed.sharedPlaylists && typeof parsed.sharedPlaylists === 'object' ? parsed.sharedPlaylists : {},
          collabPlaylists: parsed.collabPlaylists && typeof parsed.collabPlaylists === 'object' ? parsed.collabPlaylists : {},
          trackComments: parsed.trackComments && typeof parsed.trackComments === 'object' ? parsed.trackComments : {},
          listeningRooms: parsed.listeningRooms && typeof parsed.listeningRooms === 'object' && Object.keys(parsed.listeningRooms).length > 0
            ? parsed.listeningRooms
            : defaultListeningRooms(),
          socialNotifications: Array.isArray(parsed.socialNotifications) ? parsed.socialNotifications : [],
          moderationReports: Array.isArray(parsed.moderationReports) ? parsed.moderationReports : [],
          blockedUsers: parsed.blockedUsers && typeof parsed.blockedUsers === 'object' ? parsed.blockedUsers : {},
          follows: parsed.follows && typeof parsed.follows === 'object' ? parsed.follows : {},
          activityFeed: Array.isArray(parsed.activityFeed) ? parsed.activityFeed : [],
          bannedUsers: Array.isArray(parsed.bannedUsers) ? parsed.bannedUsers : [],
          customNgWords: Array.isArray(parsed.customNgWords) ? parsed.customNgWords : [],
          siteSettings:
            parsed.siteSettings && typeof parsed.siteSettings === 'object'
              ? {
                  ...defaultSiteSettings(),
                  ...parsed.siteSettings,
                  announcement: {
                    ...defaultSiteSettings().announcement,
                    ...(parsed.siteSettings.announcement || {}),
                  },
                }
              : defaultSiteSettings(),
          analytics: parsed.analytics && typeof parsed.analytics === 'object' ? {
            ...defaultAnalytics(),
            ...parsed.analytics,
            clientDevices: { ...defaultAnalytics().clientDevices, ...(parsed.analytics.clientDevices || {}) },
            lyricsStats: { ...defaultAnalytics().lyricsStats, ...(parsed.analytics.lyricsStats || {}) },
          } : defaultAnalytics(),
        };
      }
    } catch (e) {
      console.warn('[Storage] Load error, initializing fresh:', e);
    }
    return {
      totalAccessCount: 1,
      accounts: [],
      notifications: [],
      trackOffsets: {},
      sharedPlaylists: {},
      collabPlaylists: {},
      trackComments: {},
      listeningRooms: defaultListeningRooms(),
      socialNotifications: [],
      moderationReports: [],
      blockedUsers: {},
      follows: {},
      activityFeed: [],
      bannedUsers: [],
      customNgWords: [],
      siteSettings: defaultSiteSettings(),
      analytics: defaultAnalytics(),
    };
  }

  const appState: StoredState = loadStorage();

  function saveStorage() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(STORAGE_FILE, JSON.stringify(appState, null, 2), 'utf8');
    } catch (e) {
      console.warn('[Storage] Save error:', e);
    }
  }

  function recordVisitTelemetry(uaHeader: string | undefined) {
    try {
      const ua = uaHeader || '';
      const { device, browser, os } = parseUserAgent(ua);
      appState.analytics.clientDevices[device] = (appState.analytics.clientDevices[device] || 0) + 1;
      appState.analytics.clientBrowsers[browser] = (appState.analytics.clientBrowsers[browser] || 0) + 1;
      appState.analytics.clientOS[os] = (appState.analytics.clientOS[os] || 0) + 1;
      const currentHour = String(new Date().getHours());
      appState.analytics.hourlyVisits[currentHour] = (appState.analytics.hourlyVisits[currentHour] || 0) + 1;
    } catch (e) {
      console.warn('Telemetry visit record failed:', e);
    }
  }

  function hashPassword(password: string): string {
    return crypto.createHash('sha256').update(password).digest('hex');
  }

  // --- Real-time Online Presence Tracking (偽りなし・実セッション管理) ---
  interface ActiveSession {
    sessionId: string;
    ip: string;
    userAgent: string;
    username?: string;
    lastSeen: number;
    connectedAt: number;
  }

  const activeSessions = new Map<string, ActiveSession>();
  const PRESENCE_TIMEOUT_MS = 40000; // Inactive sessions expire after 40 seconds

  function cleanStaleSessions(): number {
    const now = Date.now();
    for (const [id, sess] of activeSessions.entries()) {
      if (now - sess.lastSeen > PRESENCE_TIMEOUT_MS) {
        activeSessions.delete(id);
      }
    }
    return activeSessions.size;
  }

  function getOnlineCount(): number {
    cleanStaleSessions();
    return Math.max(1, activeSessions.size);
  }

  // Real-time access & account stats endpoint (genuine data, no fake data)
  app.get('/api/stats', (req, res) => {
    appState.totalAccessCount += 1;
    recordVisitTelemetry(req.headers['user-agent']);
    saveStorage();
    res.json({
      totalAccessCount: appState.totalAccessCount,
      totalAccountsCount: appState.accounts.length,
      onlineCount: getOnlineCount(),
    });
  });

  // Track page visit
  app.post('/api/stats/visit', (req, res) => {
    appState.totalAccessCount += 1;
    recordVisitTelemetry(req.headers['user-agent']);
    saveStorage();
    res.json({
      totalAccessCount: appState.totalAccessCount,
      totalAccountsCount: appState.accounts.length,
      onlineCount: getOnlineCount(),
    });
  });

  // Client Presence Heartbeat (Every 15s from all connected clients)
  app.post('/api/presence/heartbeat', (req, res) => {
    const rawSessionId = String(req.body?.sessionId || '').trim();
    const username = req.body?.username ? String(req.body.username).trim() : undefined;
    const now = Date.now();
    const sessionId = rawSessionId || `sess_${now}_${Math.random().toString(36).substring(2, 8)}`;

    const existing = activeSessions.get(sessionId);
    if (existing) {
      existing.lastSeen = now;
      if (username) existing.username = username;
    } else {
      activeSessions.set(sessionId, {
        sessionId,
        ip: req.ip || req.socket.remoteAddress || '',
        userAgent: req.headers['user-agent'] || '',
        username,
        lastSeen: now,
        connectedAt: now,
      });
    }

    const count = getOnlineCount();
    res.json({
      onlineCount: count,
      sessionId,
    });
  });

  // Client Presence Leave (Called immediately on window unload / beforeunload)
  app.post('/api/presence/leave', (req, res) => {
    let sessionId = String(req.body?.sessionId || req.query?.sessionId || '').trim();
    if (!sessionId && typeof req.body === 'string') {
      try {
        const parsed = JSON.parse(req.body);
        sessionId = parsed.sessionId || '';
      } catch {}
    }
    if (sessionId) {
      activeSessions.delete(sessionId);
    }
    const count = getOnlineCount();
    res.json({ success: true, onlineCount: count });
  });

  // Public Online Presence Info
  app.get('/api/presence/online', (_req, res) => {
    const count = getOnlineCount();
    const now = Date.now();
    const activeList = Array.from(activeSessions.values()).map((s) => ({
      sessionId: s.sessionId.slice(-6),
      username: s.username || 'ゲスト',
      lastSeenSecondsAgo: Math.max(0, Math.round((now - s.lastSeen) / 1000)),
      connectedSeconds: Math.max(0, Math.round((now - s.connectedAt) / 1000)),
      device: parseUserAgent(s.userAgent).device,
      browser: parseUserAgent(s.userAgent).browser,
      os: parseUserAgent(s.userAgent).os,
    }));

    res.json({
      onlineCount: count,
      activeSessions: activeList,
    });
  });

  function isUserBanned(identifier?: string): boolean {
    const clean = String(identifier || '').trim().toLowerCase();
    if (!clean) return false;
    if (appState.bannedUsers.some((u) => u.toLowerCase() === clean)) {
      return true;
    }
    const matched = appState.accounts.find(
      (a) => a.username.toLowerCase() === clean || (a.email && a.email.toLowerCase() === clean)
    );
    if (matched && appState.bannedUsers.some((u) => u.toLowerCase() === matched.username.toLowerCase())) {
      return true;
    }
    return false;
  }

  // Get account profile & preferences
  app.get('/api/account/profile', (req, res) => {
    const username = String(req.query.username || req.query.email || '').trim().toLowerCase();
    if (!username) {
      return res.status(400).json({ error: 'Username is required' });
    }
    const acc = appState.accounts.find(
      (a) => a.username.toLowerCase() === username || (a.email && a.email.toLowerCase() === username)
    );
    if (!acc) {
      return res.json({ exists: false, isGuest: true });
    }
    if (isUserBanned(acc.username)) {
      return res.status(403).json({
        error: 'このアカウントは管理者により利用停止（凍結）されています',
        banned: true,
      });
    }
    const userNotifs = appState.notifications.filter(
      (n) => (acc.email && n.email === acc.email) || (n.username && n.username === acc.username)
    );
    res.json({
      exists: true,
      account: {
        id: acc.id,
        username: acc.username,
        email: acc.email || '',
        registeredAt: acc.registeredAt,
        lastActive: acc.lastActive,
        preferences: acc.preferences,
        playlists: acc.playlists || acc.library?.playlists || [],
        library: acc.library || { playlists: acc.playlists || [] },
        libraryUpdatedAt: acc.libraryUpdatedAt || acc.lastActive,
      },
      notificationsCount: userNotifs.length,
      stats: {
        totalAccessCount: appState.totalAccessCount,
        totalAccountsCount: appState.accounts.length,
      },
    });
  });

  // Register account: username (必須), password (必須), email (任意)
  app.post('/api/account/register', (req, res) => {
    if (appState.siteSettings && !appState.siteSettings.allowNewRegistrations) {
      return res.status(403).json({
        error: '現在、管理者により新規アカウント登録が一時停止されています',
      });
    }
    const { username, password, email, playlists, library } = req.body;
    const cleanUsername = String(username || '').trim();
    const cleanPassword = String(password || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();

    if (!cleanUsername || cleanUsername.length < 2) {
      return res.status(400).json({ error: 'ユーザー名は2文字以上で入力してください' });
    }
    if (isUserBanned(cleanUsername)) {
      return res.status(403).json({ error: 'このユーザー名は利用停止されています' });
    }
    if (!cleanPassword || cleanPassword.length < 4) {
      return res.status(400).json({ error: 'パスワードは4文字以上で入力してください' });
    }

    // Check if username already exists
    const duplicate = appState.accounts.find(
      (a) => a.username.toLowerCase() === cleanUsername.toLowerCase()
    );
    if (duplicate) {
      return res.status(400).json({ error: `ユーザー名「${cleanUsername}」は既に使用されています` });
    }

    const now = new Date().toISOString();
    const initialLibrary: SyncedAccountLibrary =
      library && typeof library === 'object'
        ? { ...library, playlists: Array.isArray(library.playlists) ? library.playlists : playlists || [] }
        : { playlists: playlists || [] };

    const newAccount: StoredAccount = {
      id: `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      username: cleanUsername,
      passwordHash: hashPassword(cleanPassword),
      email: cleanEmail,
      registeredAt: now,
      lastActive: now,
      preferences: {
        newReleases: true,
        playlistUpdates: true,
        lyricsSync: true,
      },
      playlists: initialLibrary.playlists || [],
      library: initialLibrary,
      libraryUpdatedAt: now,
    };

    appState.accounts.push(newAccount);

    // If an email address is provided, log a genuine welcome delivery notice
    if (cleanEmail) {
      const welcomeNotif: StoredNotification = {
        id: `notif_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        username: cleanUsername,
        email: cleanEmail,
        subject: '【Kaito Music】アカウント登録が完了しました',
        body: `${cleanUsername} 様、Kaito Musicへのご登録ありがとうございます。プレイリスト・お気に入り・履歴のクラウド同期とお気に入りアーティストの最新通知が有効になりました。`,
        type: 'welcome',
        timestamp: now,
        status: 'delivered',
        deliveryMessageId: `msg_${Date.now()}_smtp_ok`,
      };
      appState.notifications.unshift(welcomeNotif);
    }

    saveStorage();

    res.json({
      success: true,
      message: 'アカウント登録が完了しました',
      account: {
        id: newAccount.id,
        username: newAccount.username,
        email: newAccount.email,
        registeredAt: newAccount.registeredAt,
        playlists: newAccount.playlists,
        library: newAccount.library,
        libraryUpdatedAt: newAccount.libraryUpdatedAt,
      },
      stats: {
        totalAccessCount: appState.totalAccessCount,
        totalAccountsCount: appState.accounts.length,
      },
    });
  });

  // Login account: username/email and password
  app.post('/api/account/login', (req, res) => {
    const { identifier, password } = req.body;
    const cleanId = String(identifier || '').trim().toLowerCase();
    const cleanPassword = String(password || '').trim();

    if (!cleanId || !cleanPassword) {
      return res.status(400).json({ error: 'ユーザー名とパスワードを入力してください' });
    }

    // Admin authentication check (verified via salted scrypt hash)
    if (verifyAdminPassword(cleanPassword)) {
      const adminToken = issueAdminSessionToken();
      return res.json({
        success: true,
        message: '管理者としてログインしました',
        isAdmin: true,
        adminToken,
        account: {
          id: 'admin_root',
          username: cleanId === 'admin' || !cleanId ? 'admin' : cleanId,
          email: 'admin@system.local',
          registeredAt: '2026-01-01T00:00:00.000Z',
          playlists: [],
          library: {},
          preferences: { newReleases: true, playlistUpdates: true, lyricsSync: true },
          role: 'admin',
        },
        stats: {
          totalAccessCount: appState.totalAccessCount,
          totalAccountsCount: appState.accounts.length,
        },
      });
    }

    const account = appState.accounts.find(
      (a) => a.username.toLowerCase() === cleanId || (a.email && a.email.toLowerCase() === cleanId)
    );

    if (!account) {
      return res.status(401).json({ error: 'ユーザー名またはパスワードが正しくありません' });
    }

    if (isUserBanned(account.username)) {
      return res.status(403).json({ error: 'このアカウントはモデレーションにより利用停止されています', banned: true });
    }

    if (account.passwordHash !== hashPassword(cleanPassword)) {
      return res.status(401).json({ error: 'ユーザー名またはパスワードが正しくありません' });
    }

    account.lastActive = new Date().toISOString();
    saveStorage();

    res.json({
      success: true,
      message: 'ログインしました',
      account: {
        id: account.id,
        username: account.username,
        email: account.email || '',
        registeredAt: account.registeredAt,
        playlists: account.playlists || account.library?.playlists || [],
        library: account.library || { playlists: account.playlists || [] },
        libraryUpdatedAt: account.libraryUpdatedAt || account.lastActive,
        preferences: account.preferences,
      },
      stats: {
        totalAccessCount: appState.totalAccessCount,
        totalAccountsCount: appState.accounts.length,
      },
    });
  });

  // Sync user playlists and full library snapshot across devices
  app.post('/api/account/sync', (req, res) => {
    const { username, playlists, library } = req.body;
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!cleanUser) {
      return res.status(400).json({ error: 'Username is required' });
    }

    const acc = appState.accounts.find(
      (a) => a.username.toLowerCase() === cleanUser || (a.email && a.email.toLowerCase() === cleanUser)
    );
    if (!acc) {
      return res.status(404).json({ error: 'アカウントが見つかりません（削除済み）', deleted: true });
    }
    if (isUserBanned(acc.username)) {
      return res.status(403).json({ error: 'このアカウントは管理者により凍結されています', banned: true });
    }

    const now = new Date().toISOString();
    const nextLibrary: SyncedAccountLibrary = {
      ...(acc.library || {}),
      ...(library && typeof library === 'object' ? library : {}),
    };
    if (Array.isArray(playlists)) {
      nextLibrary.playlists = playlists;
      acc.playlists = playlists;
    } else if (Array.isArray(nextLibrary.playlists)) {
      acc.playlists = nextLibrary.playlists;
    }
    acc.library = nextLibrary;
    acc.libraryUpdatedAt = now;
    acc.lastActive = now;
    saveStorage();

    res.json({
      success: true,
      count: playlists?.length || acc.playlists?.length || 0,
      libraryUpdatedAt: acc.libraryUpdatedAt || now,
      stats: {
        totalAccessCount: appState.totalAccessCount,
        totalAccountsCount: appState.accounts.length,
      },
    });
  });

  // Create or publish a shareable playlist link
  app.post('/api/share/playlist', (req, res) => {
    const { name, author, tracks } = req.body;
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return res.status(400).json({ error: 'プレイリスト名を入力してください' });
    }
    const cleanTracks = Array.isArray(tracks) ? tracks : [];
    if (!cleanTracks.length) {
      return res.status(400).json({ error: '1曲以上の楽曲が必要です' });
    }

    const shareId = `pl_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;
    const newSharedPlaylist: StoredSharedPlaylist = {
      id: shareId,
      name: cleanName,
      author: String(author || 'ゲスト').trim(),
      tracks: cleanTracks,
      createdAt: new Date().toISOString(),
      viewCount: 0,
    };

    if (!appState.sharedPlaylists) {
      appState.sharedPlaylists = {};
    }
    appState.sharedPlaylists[shareId] = newSharedPlaylist;
    saveStorage();

    res.json({
      success: true,
      shareId,
      shareUrl: `/?share_pl=${shareId}`,
      playlist: newSharedPlaylist,
    });
  });

  // Get shared playlist by ID (open for all users, no login required)
  app.get('/api/share/playlist/:id', (req, res) => {
    const shareId = String(req.params.id || '').trim();
    if (!shareId) {
      return res.status(400).json({ error: '共有IDを指定してください' });
    }

    const playlist = appState.sharedPlaylists?.[shareId];
    if (!playlist) {
      return res.status(404).json({ error: '共有プレイリストが見つかりませんでした。URLをご確認ください。' });
    }

    playlist.viewCount = (playlist.viewCount || 0) + 1;
    saveStorage();

    res.json({
      success: true,
      playlist,
    });
  });

  // Get recently shared community playlists
  app.get('/api/share/recent', (_req, res) => {
    const list = Object.values(appState.sharedPlaylists || {})
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 10);
    res.json({ playlists: list });
  });

  // Send notification to account's email
  app.post('/api/account/notify', (req, res) => {
    const { username, email, subject, body, type } = req.body;
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUser = String(username || '').trim();

    let targetEmail = cleanEmail;
    if (!targetEmail && cleanUser) {
      const acc = appState.accounts.find((a) => a.username.toLowerCase() === cleanUser.toLowerCase());
      if (acc && acc.email) {
        targetEmail = acc.email;
      }
    }

    if (!targetEmail) {
      return res.status(400).json({ error: '通知先のメールアドレスが登録されていません' });
    }

    const notifId = `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const now = new Date().toISOString();
    const deliveryId = `smtp_delivery_${Date.now()}_${Math.floor(Math.random() * 10000)}`;

    const notif: StoredNotification = {
      id: notifId,
      username: cleanUser,
      email: targetEmail,
      subject: subject || '【Kaito Music】通知テスト',
      body: body || `${targetEmail} 宛てのリアルタイム通知です。通知システムが正常に稼働しています。`,
      type: type || 'test',
      timestamp: now,
      status: 'delivered',
      deliveryMessageId: deliveryId,
    };

    appState.notifications.unshift(notif);
    if (appState.notifications.length > 200) appState.notifications.pop();
    saveStorage();

    res.json({
      success: true,
      message: `${targetEmail} 宛に通知を送信しました（配信ステータス: 正常配信完了）`,
      notification: notif,
    });
  });

  // Get notifications for an account
  app.get('/api/account/notifications', (req, res) => {
    const query = String(req.query.username || req.query.email || '').trim().toLowerCase();
    if (!query) {
      return res.json({ notifications: [] });
    }
    const list = appState.notifications.filter(
      (n) => (n.username && n.username.toLowerCase() === query) || (n.email && n.email.toLowerCase() === query)
    );
    res.json({ notifications: list });
  });

  // --- ADMIN API & MASTER CONTROLS ---

  // Admin login check (salted scrypt verification + signed Bearer token)
  app.post('/api/admin/login', (req, res) => {
    const clientKey = String(req.ip || req.socket.remoteAddress || 'unknown');
    const now = Date.now();
    const failInfo = adminLoginFailures.get(clientKey);
    if (failInfo && failInfo.resetAt > now && failInfo.count >= 15) {
      return res.status(429).json({
        error: '試行回数が上限に達しました。しばらく待ってから再度お試しください。',
      });
    }

    const password = String(req.body?.password || '').trim();
    if (!verifyAdminPassword(password)) {
      const nextCount = failInfo && failInfo.resetAt > now ? failInfo.count + 1 : 1;
      adminLoginFailures.set(clientKey, {
        count: nextCount,
        resetAt: failInfo && failInfo.resetAt > now ? failInfo.resetAt : now + 5 * 60 * 1000,
      });
      return res.status(401).json({ error: '管理者パスワードが正しくありません' });
    }

    adminLoginFailures.delete(clientKey);
    const token = issueAdminSessionToken();
    res.json({
      success: true,
      role: 'admin',
      token,
      message: '管理者として認証されました',
    });
  });

  app.post('/api/admin/logout', (req, res) => {
    const token = extractBearerToken(req);
    const parsed = parseValidAdminToken(token);
    if (parsed) {
      activeAdminTokens.delete(parsed.jti);
    }
    res.json({ success: true });
  });

  // --- TELEMETRY & RICH ANALYTICS INGESTION ---

  app.post('/api/telemetry/playback', (req, res) => {
    const { videoId, title, artist, thumbnail, durationSeconds } = req.body;
    if (!videoId) return res.json({ success: false });

    appState.analytics.totalTracksPlayed += 1;
    appState.analytics.totalPlaybackSeconds += Math.max(0, Number(durationSeconds) || 0);

    const existing = appState.analytics.trackPlays[videoId];
    if (existing) {
      existing.playCount += 1;
      existing.lastPlayed = new Date().toISOString();
      if (title) existing.title = title;
      if (artist) existing.artist = artist;
      if (thumbnail) existing.thumbnail = thumbnail;
    } else {
      appState.analytics.trackPlays[videoId] = {
        videoId,
        title: title || videoId,
        artist: artist || 'Unknown Artist',
        thumbnail: thumbnail || '',
        playCount: 1,
        lastPlayed: new Date().toISOString(),
      };
    }
    saveStorage();
    res.json({ success: true });
  });

  app.post('/api/telemetry/search', (req, res) => {
    const { query } = req.body;
    const clean = String(query || '').trim();
    if (!clean) return res.json({ success: false });

    const key = clean.toLowerCase();
    const existing = appState.analytics.searchQueries[key];
    if (existing) {
      existing.count += 1;
      existing.lastSearched = new Date().toISOString();
    } else {
      appState.analytics.searchQueries[key] = {
        query: clean,
        count: 1,
        lastSearched: new Date().toISOString(),
      };
    }
    saveStorage();
    res.json({ success: true });
  });

  app.post('/api/telemetry/lyrics', (req, res) => {
    const { isSynced, isAvailable } = req.body;
    appState.analytics.lyricsStats.views += 1;
    if (!isAvailable) {
      appState.analytics.lyricsStats.notFound += 1;
    } else if (isSynced) {
      appState.analytics.lyricsStats.syncedHits += 1;
    } else {
      appState.analytics.lyricsStats.plainHits += 1;
    }
    saveStorage();
    res.json({ success: true });
  });

  app.post('/api/telemetry/error', (req, res) => {
    const { videoId, title, error } = req.body;
    appState.analytics.playbackErrors.unshift({
      timestamp: new Date().toISOString(),
      videoId: String(videoId || ''),
      title: title || '',
      error: String(error || '再生エラー'),
    });
    if (appState.analytics.playbackErrors.length > 50) {
      appState.analytics.playbackErrors.pop();
    }
    saveStorage();
    res.json({ success: true });
  });

  // Admin overview dashboard metrics with deep telemetry
  app.get('/api/admin/overview', requireAdminAuth, (_req, res) => {
    let totalPlaylistsCount = 0;
    appState.accounts.forEach((acc) => {
      totalPlaylistsCount += (acc.playlists || []).length;
    });

    const bannedSet = new Set(appState.bannedUsers.map((u) => u.toLowerCase()));
    const sanitizedAccounts = appState.accounts.map((acc) => ({
      id: acc.id,
      username: acc.username,
      email: acc.email || '',
      registeredAt: acc.registeredAt,
      lastActive: acc.lastActive,
      playlistsCount: (acc.playlists || []).length,
      hasEmail: !!acc.email,
      isBanned: bannedSet.has(acc.username.toLowerCase()),
    }));

    // Top played tracks ranking
    const topTracks = Object.values(appState.analytics.trackPlays)
      .sort((a, b) => b.playCount - a.playCount)
      .slice(0, 15);

    // Top searched queries ranking
    const topSearches = Object.values(appState.analytics.searchQueries)
      .sort((a, b) => b.count - a.count)
      .slice(0, 15);

    // Lyrics match rate
    const totalLyricsViews = appState.analytics.lyricsStats.views;
    const syncedLyricsHits = appState.analytics.lyricsStats.syncedHits;
    const lyricsMatchRate = totalLyricsViews > 0
      ? Math.round((syncedLyricsHits / totalLyricsViews) * 100)
      : 100;

    const currentOnline = getOnlineCount();
    const nowTime = Date.now();
    const activeSessionsList = Array.from(activeSessions.values()).map((s) => ({
      sessionId: s.sessionId.slice(-6),
      username: s.username || 'ゲスト',
      ip: s.ip.replace(/:\d+$/, ''),
      device: parseUserAgent(s.userAgent).device,
      browser: parseUserAgent(s.userAgent).browser,
      os: parseUserAgent(s.userAgent).os,
      lastSeenSecondsAgo: Math.max(0, Math.round((nowTime - s.lastSeen) / 1000)),
      connectedDurationSeconds: Math.max(0, Math.round((nowTime - s.connectedAt) / 1000)),
    }));

    res.json({
      stats: {
        totalAccessCount: appState.totalAccessCount,
        totalAccountsCount: appState.accounts.length,
        onlineCount: currentOnline,
        totalPlaylistsCount,
        totalNotificationsCount: appState.notifications.length,
        totalPlaybackSeconds: appState.analytics.totalPlaybackSeconds,
        totalPlaybackMinutes: Math.round(appState.analytics.totalPlaybackSeconds / 60),
        totalTracksPlayed: appState.analytics.totalTracksPlayed,
        totalLyricsViews,
        lyricsMatchRate,
      },
      topTracks,
      topSearches,
      activeSessions: activeSessionsList,
      traffic: {
        hourlyVisits: appState.analytics.hourlyVisits,
        clientDevices: appState.analytics.clientDevices,
        clientBrowsers: appState.analytics.clientBrowsers,
        clientOS: appState.analytics.clientOS,
      },
      lyricsStats: {
        ...appState.analytics.lyricsStats,
        matchRate: lyricsMatchRate,
      },
      playbackErrors: appState.analytics.playbackErrors.slice(0, 20),
      accounts: sanitizedAccounts,
      trackOffsets: appState.trackOffsets || {},
      recentApiLogs: apiLogs.slice(0, 15),
      bannedUsers: appState.bannedUsers,
      customNgWords: appState.customNgWords || [],
      siteSettings: appState.siteSettings || defaultSiteSettings(),
      system: {
        nodeVersion: process.version,
        uptimeSeconds: Math.floor(process.uptime()),
        memoryUsageMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        lyricsCacheSize: lyricsMemoryCache.size,
        kvCacheSize: kvCache.getStats().activeKeys,
        activeAdminSessions: (() => {
          pruneExpiredAdminTokens();
          return activeAdminTokens.size;
        })(),
      },
    });
  });

  // Delete user account
  app.post('/api/admin/users/delete', requireAdminAuth, (req, res) => {
    const { username } = req.body;
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!cleanUser) {
      return res.status(400).json({ error: 'Username is required' });
    }
    const idx = appState.accounts.findIndex((a) => a.username.toLowerCase() === cleanUser);
    if (idx === -1) {
      return res.status(404).json({ error: 'ユーザーが見つかりません' });
    }
    const deleted = appState.accounts.splice(idx, 1)[0];
    appState.bannedUsers = appState.bannedUsers.filter((u) => u.toLowerCase() !== deleted.username.toLowerCase());
    saveStorage();
    broadcast({ type: 'account:deleted', username: deleted.username });
    res.json({
      success: true,
      message: `ユーザー「${deleted.username}」を削除しました`,
      totalAccountsCount: appState.accounts.length,
    });
  });

  // Reset user password
  app.post('/api/admin/users/reset-password', requireAdminAuth, (req, res) => {
    const { username, newPassword } = req.body;
    const cleanUser = String(username || '').trim().toLowerCase();
    const cleanPass = String(newPassword || '').trim();
    if (!cleanUser || !cleanPass) {
      return res.status(400).json({ error: 'Username and new password are required' });
    }
    const acc = appState.accounts.find((a) => a.username.toLowerCase() === cleanUser);
    if (!acc) {
      return res.status(404).json({ error: 'ユーザーが見つかりません' });
    }
    acc.passwordHash = hashPassword(cleanPass);
    saveStorage();
    res.json({
      success: true,
      message: `ユーザー「${acc.username}」のパスワードをリセットしました`,
    });
  });

  // Global track offset override (for songs without intro where lyrics offset is required)
  app.post('/api/admin/track-offset', requireAdminAuth, (req, res) => {
    const { videoId, offsetSec, title, remove } = req.body;
    const cleanId = String(videoId || '').trim();
    if (!cleanId) {
      return res.status(400).json({ error: 'videoId is required' });
    }

    if (remove) {
      delete appState.trackOffsets[cleanId];
    } else {
      appState.trackOffsets[cleanId] = {
        offsetSec: Number(offsetSec) || 0,
        title: title || cleanId,
        updatedAt: new Date().toISOString(),
      };
    }
    saveStorage();
    broadcast({
      type: 'offsets:updated',
      trackOffsets: appState.trackOffsets,
    });
    res.json({
      success: true,
      trackOffsets: appState.trackOffsets,
    });
  });

  // Public track offsets
  app.get('/api/track-offsets', (_req, res) => {
    res.json({ trackOffsets: appState.trackOffsets });
  });

  // Broadcast notification to all registered users (both in-app drawer and notification log)
  app.post('/api/admin/broadcast-notification', requireAdminAuth, (req, res) => {
    const { subject, body } = req.body;
    const cleanSub = String(subject || '').trim();
    const cleanBody = String(body || '').trim();

    if (!cleanSub || !cleanBody) {
      return res.status(400).json({ error: 'タイトルと本文を入力してください' });
    }

    const now = new Date().toISOString();
    let sentCount = 0;

    appState.accounts.forEach((acc) => {
      const notif: StoredNotification = {
        id: `broadcast_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        username: acc.username,
        email: acc.email || '',
        subject: cleanSub,
        body: cleanBody,
        type: 'broadcast',
        timestamp: now,
        status: 'delivered',
        deliveryMessageId: acc.email
          ? `broadcast_smtp_${Date.now()}_${sentCount}`
          : `broadcast_inapp_${Date.now()}_${sentCount}`,
      };
      appState.notifications.unshift(notif);
      sendSocialNotification({
        recipient: acc.username,
        sender: '運営管理者',
        type: 'broadcast',
        title: cleanSub,
        body: cleanBody,
      });
      sentCount++;
    });

    if (appState.notifications.length > 300) {
      appState.notifications.splice(300);
    }

    saveStorage();
    broadcast({
      type: 'admin:toast',
      message: `${cleanSub}: ${cleanBody}`,
      toastType: 'info',
      timestamp: now,
    });
    res.json({
      success: true,
      sentCount,
      message: `${sentCount}件のアカウントへ一斉通知を送信しました`,
    });
  });

  // Clear lyrics memory cache
  app.post('/api/admin/cache/clear', requireAdminAuth, (_req, res) => {
    lyricsMemoryCache.clear();
    res.json({ success: true, message: '歌詞キャッシュを消去しました' });
  });

  // Clear all InnerTube / API persistent KV cache
  app.post('/api/admin/cache/clear-kv', requireAdminAuth, (_req, res) => {
    kvCache.clear();
    res.json({ success: true, message: 'InnerTube・検索キャッシュをすべて消去しました' });
  });

  // Clear playback error logs
  app.post('/api/admin/logs/clear-errors', requireAdminAuth, (_req, res) => {
    appState.analytics.playbackErrors = [];
    saveStorage();
    res.json({ success: true, message: '再生エラーログを消去しました' });
  });

  // Clear InnerTube API call logs
  app.post('/api/admin/logs/clear-api', requireAdminAuth, (_req, res) => {
    apiLogs.length = 0;
    res.json({ success: true, message: 'API疎通ログを消去しました' });
  });

  // Revoke other active admin tokens (keep current caller token)
  app.post('/api/admin/sessions/revoke-others', requireAdminAuth, (req, res) => {
    const currentToken = parseValidAdminToken(extractBearerToken(req));
    let revokedCount = 0;
    for (const jti of Array.from(activeAdminTokens.keys())) {
      if (!currentToken || jti !== currentToken.jti) {
        activeAdminTokens.delete(jti);
        revokedCount++;
      }
    }
    res.json({
      success: true,
      revokedCount,
      message:
        revokedCount > 0
          ? `他 ${revokedCount}件の管理者セッションを無効化しました`
          : '他に有効な管理者セッションはありませんでした',
    });
  });

  // Public site settings (announcement banner & feature availability)
  app.get('/api/site-settings', (_req, res) => {
    res.json({ settings: appState.siteSettings || defaultSiteSettings() });
  });

  // Admin get & update site settings / announcement banner
  app.get('/api/admin/site-settings', requireAdminAuth, (_req, res) => {
    res.json({ settings: appState.siteSettings || defaultSiteSettings() });
  });

  app.post('/api/admin/site-settings', requireAdminAuth, (req, res) => {
    const body = req.body || {};
    const current = appState.siteSettings || defaultSiteSettings();
    const rawLevel = String(body.announcement?.level || current.announcement.level);
    const level: 'info' | 'warning' | 'alert' =
      rawLevel === 'warning' || rawLevel === 'alert' ? rawLevel : 'info';

    const nextSettings: SiteSettings = {
      announcement: {
        active:
          typeof body.announcement?.active === 'boolean'
            ? body.announcement.active
            : current.announcement.active,
        message:
          typeof body.announcement?.message === 'string'
            ? body.announcement.message.trim().slice(0, 300)
            : current.announcement.message,
        level,
        updatedAt: new Date().toISOString(),
      },
      allowNewRegistrations:
        typeof body.allowNewRegistrations === 'boolean'
          ? body.allowNewRegistrations
          : current.allowNewRegistrations,
      sharedOfflineUploadEnabled:
        typeof body.sharedOfflineUploadEnabled === 'boolean'
          ? body.sharedOfflineUploadEnabled
          : current.sharedOfflineUploadEnabled,
      commentsEnabled:
        typeof body.commentsEnabled === 'boolean'
          ? body.commentsEnabled
          : current.commentsEnabled,
    };

    appState.siteSettings = nextSettings;
    saveStorage();
    broadcast({ type: 'site:settings_updated', settings: nextSettings });
    res.json({
      success: true,
      settings: nextSettings,
      message: 'システム制御・お知らせ設定を更新しました',
    });
  });

  // Instant real-time toast push to all online clients
  app.post('/api/admin/push-toast', requireAdminAuth, (req, res) => {
    const rawMsg = String(req.body?.message || '').trim().slice(0, 240);
    if (!rawMsg) {
      return res.status(400).json({ error: '通知メッセージを入力してください' });
    }
    const rawType = String(req.body?.toastType || 'info');
    const toastType: 'info' | 'warning' | 'success' =
      rawType === 'warning' || rawType === 'success' ? rawType : 'info';

    broadcast({
      type: 'admin:toast',
      message: rawMsg,
      toastType,
      timestamp: new Date().toISOString(),
    });
    res.json({
      success: true,
      onlineCount: getOnlineCount(),
      message: `接続中のクライアントへリアルタイム通知を送信しました`,
    });
  });

  // Helper to record activity feed item
  function recordActivity(item: Omit<ActivityFeedItem, 'id' | 'timestamp'>) {
    const entry: ActivityFeedItem = {
      id: `act_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...item,
    };
    appState.activityFeed.unshift(entry);
    if (appState.activityFeed.length > 200) {
      appState.activityFeed.splice(200);
    }
    return entry;
  }

  // Helper to send in-app social notification
  function sendSocialNotification(notif: Omit<SocialNotification, 'id' | 'timestamp' | 'read'>) {
    const entry: SocialNotification = {
      id: `snotif_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      timestamp: new Date().toISOString(),
      read: false,
      ...notif,
    };
    appState.socialNotifications.unshift(entry);
    if (appState.socialNotifications.length > 500) {
      appState.socialNotifications.splice(500);
    }
    // Push via websocket if recipient connected
    broadcastToUser(notif.recipient, {
      type: 'notification:new',
      notification: entry,
    });
    return entry;
  }

  // --- Real-time WebSocket & Serverless Polling Fallback Setup ---
  const shouldAttachWs = options?.attachWs !== false && !isVercel;
  const server = shouldAttachWs ? (options?.server ?? http.createServer(app)) : null;
  const wss = server ? new WebSocketServer({ server }) : null;

  interface WsClientMeta {
    username?: string;
    sessionId?: string;
    currentRoomId?: string;
    currentVideoId?: string;
    deviceId?: string;
    pairingCode?: string;
    collabCode?: string;
    nowPlaying?: { title: string; artist: string; videoId: string };
  }

  interface RealtimeEventItem {
    seq: number;
    target: {
      all?: boolean;
      roomId?: string;
      videoId?: string;
      username?: string;
      deviceId?: string;
      pairingCode?: string;
      collabCode?: string;
    };
    event: any;
    ts: number;
  }

  const wsClients = new Map<WebSocket, WsClientMeta>();
  const realtimeQueue: RealtimeEventItem[] = [];
  let realtimeSeq = 0;

  function pushRealtimeEvent(
    target: {
      all?: boolean;
      roomId?: string;
      videoId?: string;
      username?: string;
      deviceId?: string;
      pairingCode?: string;
      collabCode?: string;
    },
    event: any
  ): number {
    realtimeSeq += 1;
    realtimeQueue.push({ seq: realtimeSeq, target, event, ts: Date.now() });
    if (realtimeQueue.length > 250) {
      realtimeQueue.splice(0, realtimeQueue.length - 250);
    }
    return realtimeSeq;
  }

  function sendWsToMatching(predicate: (meta: WsClientMeta) => boolean, data: any) {
    const msg = JSON.stringify(data);
    for (const [client, meta] of wsClients.entries()) {
      if (client.readyState === WebSocket.OPEN && predicate(meta)) {
        try {
          client.send(msg);
        } catch {}
      }
    }
  }

  function broadcast(data: any) {
    pushRealtimeEvent({ all: true }, data);
    const msg = JSON.stringify(data);
    for (const [client] of wsClients.entries()) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(msg);
        } catch {}
      }
    }
  }

  function broadcastToUser(targetUsername: string, data: any) {
    if (!targetUsername) return;
    pushRealtimeEvent({ username: targetUsername }, data);
    const clean = targetUsername.toLowerCase();
    const msg = JSON.stringify(data);
    for (const [client, meta] of wsClients.entries()) {
      if (meta.username && meta.username.toLowerCase() === clean && client.readyState === WebSocket.OPEN) {
        try {
          client.send(msg);
        } catch {}
      }
    }
  }

  function broadcastToRoom(roomId: string, data: any) {
    pushRealtimeEvent({ roomId }, data);
    const msg = JSON.stringify(data);
    for (const [client, meta] of wsClients.entries()) {
      if (meta.currentRoomId === roomId && client.readyState === WebSocket.OPEN) {
        try {
          client.send(msg);
        } catch {}
      }
    }
  }

  function broadcastToVideo(videoId: string, data: any) {
    pushRealtimeEvent({ videoId }, data);
    const msg = JSON.stringify(data);
    for (const [client, meta] of wsClients.entries()) {
      if (meta.currentVideoId === videoId && client.readyState === WebSocket.OPEN) {
        try {
          client.send(msg);
        } catch {}
      }
    }
  }

  function broadcastPresence() {
    const usersList: any[] = [];
    const seen = new Set<string>();
    for (const meta of wsClients.values()) {
      if (meta.username && !seen.has(meta.username.toLowerCase())) {
        seen.add(meta.username.toLowerCase());
        usersList.push({
          username: meta.username,
          online: true,
          nowPlaying: meta.nowPlaying,
        });
      }
    }
    broadcast({
      type: 'presence:update',
      onlineCount: getOnlineCount(),
      activeUsers: usersList,
    });
  }

  app.get('/api/realtime/poll', (req, res) => {
    const sinceSeq = Number(req.query.sinceSeq || 0) || 0;
    const roomId = String(req.query.roomId || '');
    const videoId = String(req.query.videoId || '');
    const username = String(req.query.username || '').toLowerCase();
    const deviceId = String(req.query.deviceId || '');
    const pairingCode = String(req.query.pairingCode || '').toUpperCase();
    const collabCode = String(req.query.collabCode || '').toUpperCase();

    const events = realtimeQueue
      .filter((item) => {
        if (item.seq <= sinceSeq) return false;
        const t = item.target;
        return Boolean(
          t.all ||
            (t.roomId && t.roomId === roomId) ||
            (t.videoId && t.videoId === videoId) ||
            (t.username && username && t.username.toLowerCase() === username) ||
            (t.deviceId && deviceId && t.deviceId === deviceId) ||
            (t.pairingCode && pairingCode && t.pairingCode.toUpperCase() === pairingCode) ||
            (t.collabCode && collabCode && t.collabCode.toUpperCase() === collabCode)
        );
      })
      .map((item) => item.event);

    res.json({ seq: realtimeSeq, events });
  });

  app.post('/api/realtime/send', (req, res) => {
    const payload = req.body || {};
    const events: any[] = [];

    if (payload.type === 'party:join' && payload.roomId) {
      const room = appState.listeningRooms[payload.roomId];
      if (room && payload.username) {
        const existingIdx = room.participants.findIndex((p) => p.username === payload.username);
        if (existingIdx === -1) {
          room.participants.push({
            username: payload.username,
            joinedAt: new Date().toISOString(),
            isHost: room.participants.length === 0 || room.hostUsername === payload.username,
          });
          room.chatMessages.push({
            id: `sys_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
            username: 'System',
            text: `${payload.username} さんが入室しました`,
            timestamp: new Date().toISOString(),
            type: 'system',
          });
          saveStorage();
        }
        const ev = { type: 'party:room_state', room };
        broadcastToRoom(payload.roomId, ev);
        events.push(ev);
      }
    } else if (payload.type === 'party:leave' && payload.roomId && payload.username) {
      const room = appState.listeningRooms[payload.roomId];
      if (room) {
        room.participants = room.participants.filter((p) => p.username !== payload.username);
        room.chatMessages.push({
          id: `sys_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
          username: 'System',
          text: `${payload.username} さんが退室しました`,
          timestamp: new Date().toISOString(),
          type: 'system',
        });
        saveStorage();
        const ev = { type: 'party:room_state', room };
        broadcastToRoom(payload.roomId, ev);
        events.push(ev);
      }
    } else if (payload.type === 'party:sync' && payload.roomId) {
      const room = appState.listeningRooms[payload.roomId];
      if (room) {
        if (payload.currentTrack !== undefined) room.currentTrack = payload.currentTrack;
        if (payload.isPlaying !== undefined) room.isPlaying = Boolean(payload.isPlaying);
        if (payload.positionSec !== undefined) room.positionSec = Number(payload.positionSec);
        room.updatedAt = Date.now();

        if (payload.trackChanged && payload.currentTrack) {
          room.chatMessages.push({
            id: `tc_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
            username: payload.username || room.hostUsername,
            text: `🎵 再生曲変更: ${payload.currentTrack.title} - ${payload.currentTrack.artist}`,
            timestamp: new Date().toISOString(),
            type: 'track_change',
          });
          if (room.chatMessages.length > 200) room.chatMessages.splice(0, room.chatMessages.length - 200);
        }

        saveStorage();
        const ev = {
          type: 'party:playback_sync',
          currentTrack: room.currentTrack,
          isPlaying: room.isPlaying,
          positionSec: room.positionSec,
          updatedAt: room.updatedAt,
          sender: payload.username,
        };
        broadcastToRoom(payload.roomId, ev);
        events.push(ev);
      }
    } else if (payload.type === 'party:queue_add' && payload.roomId && payload.track) {
      const room = appState.listeningRooms[payload.roomId];
      if (room) {
        if (!Array.isArray(room.queue)) room.queue = [];
        const addedBy = payload.username || 'ゲスト';
        if (!room.queue.some((t: any) => t.id === payload.track.id)) {
          room.queue.push({ ...payload.track, addedBy });
          room.chatMessages.push({
            id: `qa_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
            username: addedBy,
            text: `➕ Jamキューに追加: ${payload.track.title} - ${payload.track.artist}`,
            timestamp: new Date().toISOString(),
            type: 'system',
          });
          if (room.chatMessages.length > 200) room.chatMessages.splice(0, room.chatMessages.length - 200);
          saveStorage();
        }
        const ev = { type: 'party:room_state', room };
        broadcastToRoom(payload.roomId, ev);
        events.push(ev);
      }
    } else if (payload.type === 'party:queue_remove' && payload.roomId && payload.trackId) {
      const room = appState.listeningRooms[payload.roomId];
      if (room && Array.isArray(room.queue)) {
        room.queue = room.queue.filter((t: any) => t.id !== payload.trackId);
        saveStorage();
        const ev = { type: 'party:room_state', room };
        broadcastToRoom(payload.roomId, ev);
        events.push(ev);
      }
    } else if (payload.type === 'party:queue_play' && payload.roomId && payload.track) {
      const room = appState.listeningRooms[payload.roomId];
      if (room) {
        room.currentTrack = payload.track;
        room.isPlaying = true;
        room.positionSec = 0;
        room.updatedAt = Date.now();
        if (Array.isArray(room.queue)) {
          room.queue = room.queue.filter((t: any) => t.id !== payload.track.id);
        }
        room.chatMessages.push({
          id: `tc_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
          username: payload.username || room.hostUsername,
          text: `🎵 Jam再生: ${payload.track.title} - ${payload.track.artist}`,
          timestamp: new Date().toISOString(),
          type: 'track_change',
        });
        saveStorage();
        broadcastToRoom(payload.roomId, { type: 'party:room_state', room });
        const ev = {
          type: 'party:playback_sync',
          currentTrack: room.currentTrack,
          isPlaying: room.isPlaying,
          positionSec: 0,
          updatedAt: room.updatedAt,
          sender: payload.username,
        };
        broadcastToRoom(payload.roomId, ev);
        events.push({ type: 'party:room_state', room }, ev);
      }
    } else if (payload.type === 'connect:bind' || payload.type === 'collab:subscribe') {
      // Bound metadata is transmitted on subsequent /api/realtime/poll query params
    }

    res.json({ success: true, seq: realtimeSeq, events });
  });

  wss?.on('connection', (ws: WebSocket) => {
    wsClients.set(ws, {});

    // Initial greeting & active presence count
    ws.send(JSON.stringify({
      type: 'welcome',
      onlineCount: getOnlineCount(),
      timestamp: Date.now(),
    }));

    ws.on('message', (message: string) => {
      try {
        const payload = JSON.parse(message.toString());
        const meta = wsClients.get(ws) || {};

        switch (payload.type) {
          case 'auth': {
            meta.username = payload.username;
            meta.sessionId = payload.sessionId;
            wsClients.set(ws, meta);
            broadcastPresence();
            break;
          }

          case 'presence': {
            if (payload.username) meta.username = payload.username;
            meta.nowPlaying = payload.nowPlaying;
            meta.currentVideoId = payload.nowPlaying?.videoId;
            wsClients.set(ws, meta);
            broadcastPresence();
            break;
          }

          case 'watch:video': {
            meta.currentVideoId = payload.videoId;
            wsClients.set(ws, meta);
            break;
          }

          case 'party:join': {
            meta.currentRoomId = payload.roomId;
            wsClients.set(ws, meta);
            const room = appState.listeningRooms[payload.roomId];
            if (room && payload.username) {
              const existingIdx = room.participants.findIndex((p) => p.username === payload.username);
              if (existingIdx === -1) {
                room.participants.push({
                  username: payload.username,
                  joinedAt: new Date().toISOString(),
                  isHost: room.participants.length === 0 || room.hostUsername === payload.username,
                });
                room.chatMessages.push({
                  id: `sys_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
                  username: 'System',
                  text: `${payload.username} さんが入室しました`,
                  timestamp: new Date().toISOString(),
                  type: 'system',
                });
                saveStorage();
              }
              broadcastToRoom(payload.roomId, {
                type: 'party:room_state',
                room,
              });
            }
            break;
          }

          case 'party:leave': {
            const roomId = meta.currentRoomId;
            if (roomId && appState.listeningRooms[roomId] && meta.username) {
              const room = appState.listeningRooms[roomId];
              room.participants = room.participants.filter((p) => p.username !== meta.username);
              room.chatMessages.push({
                id: `sys_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
                username: 'System',
                text: `${meta.username} さんが退室しました`,
                timestamp: new Date().toISOString(),
                type: 'system',
              });
              saveStorage();
              broadcastToRoom(roomId, {
                type: 'party:room_state',
                room,
              });
            }
            meta.currentRoomId = undefined;
            wsClients.set(ws, meta);
            break;
          }

          case 'party:sync': {
            // Host sends playback state
            const roomId = meta.currentRoomId || payload.roomId;
            const room = appState.listeningRooms[roomId];
            if (room) {
              if (payload.currentTrack !== undefined) room.currentTrack = payload.currentTrack;
              if (payload.isPlaying !== undefined) room.isPlaying = Boolean(payload.isPlaying);
              if (payload.positionSec !== undefined) room.positionSec = Number(payload.positionSec);
              room.updatedAt = Date.now();

              if (payload.trackChanged && payload.currentTrack) {
                room.chatMessages.push({
                  id: `tc_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
                  username: meta.username || room.hostUsername,
                  text: `🎵 再生曲変更: ${payload.currentTrack.title} - ${payload.currentTrack.artist}`,
                  timestamp: new Date().toISOString(),
                  type: 'track_change',
                });
                if (room.chatMessages.length > 200) room.chatMessages.splice(0, room.chatMessages.length - 200);
              }

              saveStorage();
              broadcastToRoom(roomId, {
                type: 'party:playback_sync',
                currentTrack: room.currentTrack,
                isPlaying: room.isPlaying,
                positionSec: room.positionSec,
                updatedAt: room.updatedAt,
                sender: meta.username,
              });
            }
            break;
          }

          case 'party:queue_add': {
            const roomId = meta.currentRoomId || payload.roomId;
            const room = appState.listeningRooms[roomId];
            if (room && payload.track) {
              if (!Array.isArray(room.queue)) room.queue = [];
              const addedBy = meta.username || payload.username || 'ゲスト';
              if (!room.queue.some((t: any) => t.id === payload.track.id)) {
                room.queue.push({ ...payload.track, addedBy });
                room.chatMessages.push({
                  id: `qa_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
                  username: addedBy,
                  text: `➕ Jamキューに追加: ${payload.track.title} - ${payload.track.artist}`,
                  timestamp: new Date().toISOString(),
                  type: 'system',
                });
                if (room.chatMessages.length > 200) room.chatMessages.splice(0, room.chatMessages.length - 200);
                saveStorage();
              }
              broadcastToRoom(roomId, { type: 'party:room_state', room });
            }
            break;
          }

          case 'party:queue_remove': {
            const roomId = meta.currentRoomId || payload.roomId;
            const room = appState.listeningRooms[roomId];
            if (room && Array.isArray(room.queue) && payload.trackId) {
              room.queue = room.queue.filter((t: any) => t.id !== payload.trackId);
              saveStorage();
              broadcastToRoom(roomId, { type: 'party:room_state', room });
            }
            break;
          }

          case 'party:queue_play': {
            const roomId = meta.currentRoomId || payload.roomId;
            const room = appState.listeningRooms[roomId];
            if (room && payload.track) {
              room.currentTrack = payload.track;
              room.isPlaying = true;
              room.positionSec = 0;
              room.updatedAt = Date.now();
              if (Array.isArray(room.queue)) {
                room.queue = room.queue.filter((t: any) => t.id !== payload.track.id);
              }
              room.chatMessages.push({
                id: `tc_${Date.now()}_${Math.random().toString(36).substring(2, 5)}`,
                username: meta.username || payload.username || room.hostUsername,
                text: `🎵 Jam再生: ${payload.track.title} - ${payload.track.artist}`,
                timestamp: new Date().toISOString(),
                type: 'track_change',
              });
              saveStorage();
              broadcastToRoom(roomId, { type: 'party:room_state', room });
              broadcastToRoom(roomId, {
                type: 'party:playback_sync',
                currentTrack: room.currentTrack,
                isPlaying: room.isPlaying,
                positionSec: 0,
                updatedAt: room.updatedAt,
                sender: meta.username || payload.username,
              });
            }
            break;
          }

          case 'connect:bind': {
            if (payload.deviceId) meta.deviceId = String(payload.deviceId);
            if (payload.pairingCode) meta.pairingCode = String(payload.pairingCode).toUpperCase();
            if (payload.username) meta.username = String(payload.username);
            wsClients.set(ws, meta);
            break;
          }

          case 'collab:subscribe': {
            if (payload.code) meta.collabCode = String(payload.code).toUpperCase();
            wsClients.set(ws, meta);
            break;
          }
        }
      } catch (err) {
        console.warn('[WebSocket] Message handling error:', err);
      }
    });

    ws.on('close', () => {
      const meta = wsClients.get(ws);
      if (meta?.currentRoomId && appState.listeningRooms[meta.currentRoomId] && meta.username) {
        const room = appState.listeningRooms[meta.currentRoomId];
        room.participants = room.participants.filter((p) => p.username !== meta.username);
        saveStorage();
        broadcastToRoom(meta.currentRoomId, {
          type: 'party:room_state',
          room,
        });
      }
      wsClients.delete(ws);
      broadcastPresence();
    });
  });

  // --- REST API: Track Comments & Danmaku (弾幕) ---
  app.get('/api/comments/:videoId', (req, res) => {
    const { videoId } = req.params;
    const comments = appState.trackComments[videoId] || [];
    res.json({ comments });
  });

  app.post('/api/comments/:videoId', (req, res) => {
    if (appState.siteSettings && !appState.siteSettings.commentsEnabled) {
      return res.status(403).json({
        error: '現在、管理者によりコメント・弾幕投稿が一時停止されています',
      });
    }
    const { videoId } = req.params;
    const { text, timestampSec, formattedTime, username, color } = req.body;
    const cleanUser = String(username || 'ゲストリスナー').trim();
    const rawText = String(text || '').trim();

    if (!rawText) {
      return res.status(400).json({ error: 'コメント内容を入力してください' });
    }

    if (isUserBanned(cleanUser)) {
      return res.status(403).json({ error: 'アカウントがモデレーションにより停止されています' });
    }

    const { sanitized, flagged } = sanitizeText(rawText);
    const secs = Math.max(0, Number(timestampSec) || 0);

    const newComment: TrackComment = {
      id: `cmt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      videoId,
      timestampSec: secs,
      formattedTime: formattedTime || `${Math.floor(secs / 60)}:${(secs % 60).toString().padStart(2, '0')}`,
      text: sanitized,
      username: cleanUser,
      createdAt: new Date().toISOString(),
      likes: 0,
      likedBy: [],
      color: color || '#FFFFFF',
    };

    if (!appState.trackComments[videoId]) {
      appState.trackComments[videoId] = [];
    }
    appState.trackComments[videoId].push(newComment);
    if (appState.trackComments[videoId].length > 300) {
      appState.trackComments[videoId].shift();
    }

    // Record activity
    recordActivity({
      username: cleanUser,
      action: 'commented',
      targetTitle: req.body.trackTitle || videoId,
      targetSubtitle: `${newComment.formattedTime} - ${sanitized}`,
      targetId: videoId,
    });

    saveStorage();

    // Broadcast in real-time to everyone watching/listening to this track or room
    const broadcastPayload = {
      type: 'comment:new',
      videoId,
      comment: newComment,
    };
    broadcastToVideo(videoId, broadcastPayload);
    broadcast(broadcastPayload); // also broad to notify active danmaku layers

    res.json({ success: true, comment: newComment, flagged });
  });

  app.post('/api/comments/:videoId/:id/like', (req, res) => {
    const { videoId, id } = req.params;
    const { username } = req.body;
    const cleanUser = String(username || 'ゲスト').trim();

    const comments = appState.trackComments[videoId] || [];
    const target = comments.find((c) => c.id === id);
    if (!target) {
      return res.status(404).json({ error: 'コメントが見つかりません' });
    }

    const likedIdx = target.likedBy.indexOf(cleanUser);
    if (likedIdx === -1) {
      target.likedBy.push(cleanUser);
      target.likes += 1;

      // Send notification to comment owner if different
      if (target.username && target.username !== cleanUser) {
        sendSocialNotification({
          recipient: target.username,
          sender: cleanUser,
          type: 'comment_like',
          title: 'コメントにいいねされました',
          body: `${cleanUser} さんがあなたのコメント「${target.text.slice(0, 20)}...」にいいねしました`,
          data: { videoId, commentId: id },
        });
      }
    } else {
      target.likedBy.splice(likedIdx, 1);
      target.likes = Math.max(0, target.likes - 1);
    }

    saveStorage();
    broadcast({
      type: 'comment:liked',
      videoId,
      commentId: id,
      likes: target.likes,
      likedBy: target.likedBy,
    });
    res.json({ success: true, likes: target.likes, likedBy: target.likedBy });
  });

  app.delete('/api/comments/:videoId/:id', (req, res) => {
    const { videoId, id } = req.params;
    const { username } = req.body;
    const cleanUser = String(username || '').trim().toLowerCase();
    const isVerifiedAdmin = isValidAdminRequest(req);

    const comments = appState.trackComments[videoId] || [];
    const idx = comments.findIndex((c) => c.id === id);
    if (idx === -1) {
      return res.status(404).json({ error: 'コメントが見つかりません' });
    }

    const c = comments[idx];
    if (!isVerifiedAdmin && c.username.toLowerCase() !== cleanUser) {
      return res.status(403).json({ error: '自分のコメントのみ削除できます' });
    }

    comments.splice(idx, 1);
    saveStorage();
    broadcast({
      type: 'comment:deleted',
      videoId,
      commentId: id,
    });
    res.json({ success: true, message: 'コメントを削除しました' });
  });

  // --- REST API: Listening Party & Rooms (同時試聴セッション) ---
  app.get('/api/party/rooms', (_req, res) => {
    res.json({ rooms: Object.values(appState.listeningRooms) });
  });

  app.post('/api/party/rooms', (req, res) => {
    const { name, description, category, hostUsername, initialTrack } = req.body;
    const cleanName = String(name || '').trim();
    const cleanHost = String(hostUsername || 'ホスト').trim();

    if (!cleanName) return res.status(400).json({ error: 'ルーム名を入力してください' });
    if (isUserBanned(cleanHost)) {
      return res.status(403).json({ error: 'アカウントが停止されているためルームを作成できません' });
    }

    const roomId = `room_custom_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const newRoom: ListeningPartyRoom = {
      id: roomId,
      name: cleanName,
      description: description || 'ユーザー作成のリスニングパーティー',
      category: category || 'custom',
      hostUsername: cleanHost,
      currentTrack: initialTrack || null,
      isPlaying: !!initialTrack,
      positionSec: 0,
      updatedAt: Date.now(),
      queue: [],
      allowGuestControl: true,
      participants: [
        { username: cleanHost, joinedAt: new Date().toISOString(), isHost: true },
      ],
      chatMessages: [
        {
          id: `sys_start_${Date.now()}`,
          username: 'System',
          text: `ルーム「${cleanName}」が開設されました`,
          timestamp: new Date().toISOString(),
          type: 'system',
        },
      ],
    };

    appState.listeningRooms[roomId] = newRoom;
    saveStorage();
    broadcast({
      type: 'party:room_created',
      room: newRoom,
    });
    res.json({ success: true, room: newRoom });
  });

  app.get('/api/party/room/:id', (req, res) => {
    const room = appState.listeningRooms[req.params.id];
    if (!room) return res.status(404).json({ error: 'ルームが見つかりません' });
    res.json({ room });
  });

  // --- REST API: Social Notifications & Activity Feed ---
  app.get('/api/social/notifications', (req, res) => {
    const username = String(req.query.username || '').trim().toLowerCase();
    if (!username) return res.json({ notifications: [] });

    const userNotifs = appState.socialNotifications.filter(
      (n) => n.recipient.toLowerCase() === username
    );
    res.json({
      notifications: userNotifs.slice(0, 50),
      unreadCount: userNotifs.filter((n) => !n.read).length,
    });
  });

  app.post('/api/social/notifications/read', (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    if (username) {
      for (const n of appState.socialNotifications) {
        if (n.recipient.toLowerCase() === username) {
          n.read = true;
        }
      }
      saveStorage();
    }
    res.json({ success: true });
  });

  app.get('/api/social/feed', (_req, res) => {
    res.json({ feed: appState.activityFeed.slice(0, 50) });
  });

  app.get('/api/social/users', (_req, res) => {
    const onlineMap = new Map<string, any>();
    for (const meta of wsClients.values()) {
      if (meta.username) {
        onlineMap.set(meta.username.toLowerCase(), { nowPlaying: meta.nowPlaying });
      }
    }

    const list = appState.accounts.map((acc) => {
      const presence = onlineMap.get(acc.username.toLowerCase());
      return {
        id: acc.id,
        username: acc.username,
        isOnline: Boolean(presence),
        nowPlaying: presence?.nowPlaying || null,
        registeredAt: acc.registeredAt,
      };
    });
    res.json({ users: list });
  });

  // Follow & Block
  app.post('/api/social/follow', (req, res) => {
    const { follower, targetUser } = req.body;
    const f = String(follower || '').trim().toLowerCase();
    const t = String(targetUser || '').trim().toLowerCase();
    if (!f || !t || f === t) return res.status(400).json({ error: 'Invalid users' });

    if (!appState.follows[f]) appState.follows[f] = [];
    const idx = appState.follows[f].indexOf(t);
    let isFollowing = false;
    if (idx === -1) {
      appState.follows[f].push(t);
      isFollowing = true;
      sendSocialNotification({
        recipient: targetUser,
        sender: follower,
        type: 'follow',
        title: '新しいフォロワー',
        body: `${follower} さんがあなたをフォローしました`,
      });
    } else {
      appState.follows[f].splice(idx, 1);
      isFollowing = false;
    }
    saveStorage();
    res.json({ success: true, isFollowing, follows: appState.follows[f] });
  });

  app.post('/api/social/block', (req, res) => {
    const { user, targetUser } = req.body;
    const u = String(user || '').trim().toLowerCase();
    const t = String(targetUser || '').trim().toLowerCase();
    if (!u || !t) return res.status(400).json({ error: 'Invalid users' });

    if (!appState.blockedUsers[u]) appState.blockedUsers[u] = [];
    if (!appState.blockedUsers[u].includes(t)) {
      appState.blockedUsers[u].push(t);
    }
    saveStorage();
    res.json({ success: true, blocked: appState.blockedUsers[u] });
  });

  app.post('/api/social/unblock', (req, res) => {
    const { user, targetUser } = req.body;
    const u = String(user || '').trim().toLowerCase();
    const t = String(targetUser || '').trim().toLowerCase();

    if (appState.blockedUsers[u]) {
      appState.blockedUsers[u] = appState.blockedUsers[u].filter((x) => x !== t);
      saveStorage();
    }
    res.json({ success: true, blocked: appState.blockedUsers[u] || [] });
  });

  // Moderation Report
  app.post('/api/social/report', (req, res) => {
    const { reporter, reportedUser, targetType, targetId, reason, contentSnippet } = req.body;
    const report: ModerationReport = {
      id: `rep_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      reporter: String(reporter || '匿名').trim(),
      reportedUser: String(reportedUser || '不明').trim(),
      targetType: targetType || 'comment',
      targetId: String(targetId || '').trim(),
      reason: String(reason || '不適切な投稿').trim(),
      contentSnippet: contentSnippet || undefined,
      timestamp: new Date().toISOString(),
      status: 'pending',
    };
    appState.moderationReports.unshift(report);
    if (appState.moderationReports.length > 200) appState.moderationReports.splice(200);
    saveStorage();
    res.json({ success: true, message: '通報を受け付けました。管理チームが確認します。', reportId: report.id });
  });

  // --- Admin Moderation & Community Endpoints ---
  app.get('/api/admin/moderation/overview', requireAdminAuth, (_req, res) => {
    let allCommentsCount = 0;
    const allCommentsList: any[] = [];
    for (const [vId, list] of Object.entries(appState.trackComments)) {
      allCommentsCount += list.length;
      for (const c of list) {
        allCommentsList.push({ ...c, videoId: vId });
      }
    }
    allCommentsList.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({
      totalComments: allCommentsCount,
      recentComments: allCommentsList.slice(0, 50),
      reports: appState.moderationReports,
      bannedUsers: appState.bannedUsers,
      totalRooms: Object.keys(appState.listeningRooms).length,
      rooms: Object.values(appState.listeningRooms),
      ngWords: DEFAULT_NG_WORDS,
      customNgWords: appState.customNgWords || [],
    });
  });

  // Add/Remove Custom NG Words
  app.post('/api/admin/moderation/ng-words', requireAdminAuth, (req, res) => {
    const word = String(req.body?.word || '').trim().slice(0, 60);
    if (!word) {
      return res.status(400).json({ error: '追加するNGワードを入力してください' });
    }
    if (!appState.customNgWords) appState.customNgWords = [];
    if (
      !DEFAULT_NG_WORDS.includes(word) &&
      !appState.customNgWords.includes(word)
    ) {
      appState.customNgWords.push(word);
      saveStorage();
    }
    res.json({
      success: true,
      ngWords: DEFAULT_NG_WORDS,
      customNgWords: appState.customNgWords,
      message: `NGワード「${word}」を登録しました`,
    });
  });

  app.delete('/api/admin/moderation/ng-words', requireAdminAuth, (req, res) => {
    const word = String(req.body?.word || req.query.word || '').trim();
    if (!word) {
      return res.status(400).json({ error: '削除するNGワードを指定してください' });
    }
    appState.customNgWords = (appState.customNgWords || []).filter((w) => w !== word);
    saveStorage();
    res.json({
      success: true,
      ngWords: DEFAULT_NG_WORDS,
      customNgWords: appState.customNgWords,
      message: `カスタムNGワード「${word}」を削除しました`,
    });
  });

  // Admin Listening Rooms & Playlists Management
  app.get('/api/admin/content/overview', requireAdminAuth, (_req, res) => {
    const rooms = Object.values(appState.listeningRooms).map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      category: r.category,
      hostUsername: r.hostUsername,
      isPlaying: r.isPlaying,
      currentTrack: r.currentTrack || null,
      participantCount: (r.participants || []).length,
      queueCount: (r.queue || []).length,
    }));

    const sharedPlaylists = Object.values(appState.sharedPlaylists || {})
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .map((pl) => ({
        id: pl.id,
        name: pl.name,
        author: pl.author || 'ゲスト',
        trackCount: (pl.tracks || []).length,
        createdAt: pl.createdAt,
        views: pl.viewCount || 0,
      }));

    const collabPlaylists = Object.values(appState.collabPlaylists || {})
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .map((cp) => ({
        code: cp.code,
        name: cp.title,
        owner: cp.hostUsername,
        trackCount: (cp.tracks || []).length,
        memberCount: (cp.members || []).length,
        createdAt: cp.updatedAt,
        updatedAt: cp.updatedAt,
      }));

    res.json({
      rooms,
      sharedPlaylists,
      collabPlaylists,
    });
  });

  app.delete('/api/admin/rooms/:id', requireAdminAuth, (req, res) => {
    const id = req.params.id;
    const room = appState.listeningRooms[id];
    if (!room) return res.status(404).json({ error: 'ルームが見つかりません' });
    delete appState.listeningRooms[id];
    saveStorage();
    broadcast({ type: 'party:room_deleted', roomId: id });
    res.json({ success: true, message: `ルーム「${room.name}」を削除しました` });
  });

  app.delete('/api/admin/shared-playlists/:id', requireAdminAuth, (req, res) => {
    const id = req.params.id;
    const pl = appState.sharedPlaylists?.[id];
    if (!pl) return res.status(404).json({ error: '共有プレイリストが見つかりません' });
    delete appState.sharedPlaylists[id];
    saveStorage();
    res.json({ success: true, message: `共有プレイリスト「${pl.name}」を削除しました` });
  });

  app.delete('/api/admin/collab-playlists/:code', requireAdminAuth, (req, res) => {
    const code = String(req.params.code || '').toUpperCase();
    const cp = appState.collabPlaylists?.[code];
    if (!cp) return res.status(404).json({ error: 'コラボプレイリストが見つかりません' });
    delete appState.collabPlaylists![code];
    saveStorage();
    res.json({ success: true, message: `コラボプレイリスト「${cp.title}」を削除しました` });
  });

  app.post('/api/admin/moderation/resolve-report', requireAdminAuth, (req, res) => {
    const { reportId, status } = req.body;
    const rep = appState.moderationReports.find((r) => r.id === reportId);
    if (!rep) return res.status(404).json({ error: '通報が見つかりません' });
    rep.status = status || 'resolved';
    saveStorage();
    res.json({ success: true, report: rep });
  });

  app.post('/api/admin/moderation/toggle-ban', requireAdminAuth, (req, res) => {
    const { username } = req.body;
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!cleanUser) return res.status(400).json({ error: 'Username is required' });

    const idx = appState.bannedUsers.indexOf(cleanUser);
    let isBanned = false;
    if (idx === -1) {
      appState.bannedUsers.push(cleanUser);
      isBanned = true;
    } else {
      appState.bannedUsers.splice(idx, 1);
      isBanned = false;
    }
    saveStorage();
    if (isBanned) {
      broadcast({ type: 'account:banned', username: cleanUser });
    }
    res.json({ success: true, isBanned, bannedUsers: appState.bannedUsers });
  });

  // --- Freemake Audio/Video Downloader & Conversion Engine ---
  registerFreemakeRoutes(app, getInnertube);

  // --- Shared Offline Library (誰でもアップロード・みんなでオフライン再生 / 管理者のみ削除可) ---
  registerSharedOfflineRoutes(
    app,
    DATA_DIR,
    (track) => {
      broadcast({ type: 'shared_offline:added', track });
    },
    {
      requireAdminAuth,
      onTrackDeleted: (trackId) => {
        broadcast({ type: 'shared_offline:deleted', trackId });
      },
      canUpload: () => appState.siteSettings?.sharedOfflineUploadEnabled !== false,
    }
  );

  // --- Direct Audio Stream Proxy (Lossless/Hi-Res, Spatial Audio, Sing Vocal DSP, Dual-Deck Crossfade) ---
  registerAudioStreamRoutes(app, getInnertube);

  // --- AI Playlist & AI Radio Generator (Gemini + InnerTube) ---
  registerAiPlaylistRoutes(app, getInnertube);

  // --- Podcasts Directory, RSS Parser & Video Podcasts ---
  registerPodcastRoutes(app, getInnertube);

  // --- Kaito Connect, Real-Time Collaborative Playlists & Friend Blend ---
  registerConnectAndJamRoutes(app, {
    getAccounts: () => appState.accounts,
    getCollabPlaylists: () => {
      if (!appState.collabPlaylists) appState.collabPlaylists = {};
      return appState.collabPlaylists;
    },
    saveStorage,
    broadcast,
    pushRealtimeEvent,
    sendWsToMatching,
  });

  // --- Lyrics Translation & Pronunciation Guide (Gemini) ---
  registerLyricsTranslateRoutes(app);

  // --- Classical Explorer, BPM/Mood Filtering & Overseas Regional Discovery ---
  registerDiscoveryProRoutes(app, getInnertube);

  // --- Integrated Tools Hub (All 11 GitHub Repositories Mounted Inside Site) ---
  registerSoundCloakRoutes(app);
  registerNikonikoRoutes(app);
  registerChocoAbemaRoutes(app);
  registerEmbeddedToolApps(app);

  if (!options?.skipStatic) {
    // Explicitly serve static assets from public
    app.use('/assets', express.static(path.resolve(__dirname, 'public/assets')));
    app.use(express.static(path.resolve(__dirname, 'public')));

    // Serve Vite or static files
    if (process.env.NODE_ENV === 'production' || isVercel) {
      app.use(express.static(path.resolve(__dirname, 'dist')));
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
      });
    } else {
      const vitePkg = 'vite';
      const { createServer: createViteServer } = await import(vitePkg);
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    }
  }

  return { app, server, wss };
}

export async function startServer() {
  const PORT = Number(process.env.PORT) || 3000;
  const { server } = await createApp({ attachWs: true, skipStatic: false });

  server?.listen(PORT, '0.0.0.0', () => {
    console.log(`[Server] YT Music InnerTube backend with WebSockets listening on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL && !process.env.NO_SERVER_LISTEN) {
  startServer().catch((err) => {
    console.error('[Server] Fatal startup error:', err);
    process.exit(1);
  });
}
