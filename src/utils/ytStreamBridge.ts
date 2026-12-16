/**
 * Kaito-Music Origin:null Sandboxed Iframe InnerTube Stream Bridge
 * Mirrors the KaiteTube reference stream resolver:
 * - Hidden sandbox="allow-scripts" iframe with referrer="no-referrer" (Origin: null)
 * - Simple-request CORS POSTs (text/plain;charset=UTF-8, no credentials) from the user's own IP
 * - Dual API bases (www.googleapis.com / youtubei.googleapis.com)
 * - Modern client stack (ANDROID_VR 1.60.19, ANDROID 20.03.35, IOS 20.03.02, VISIONOS 1.02, TVHTML5, etc.)
 * - visitor_id handshake + LOGIN_REQUIRED/UNPLAYABLE retry
 * - Parallel &range=0-1023 pre-probing + ranged chunked Blob downloading + temporary LRU/IDB stream cache
 */

import Hls from 'hls.js';
import { AudioQualityMode } from '../types/music';
import {
  getTempCachedStream,
  putTempCachedStream,
  STREAM_TTL_MANIFEST_MS,
  STREAM_TTL_SEGMENT_MS,
} from './streamTempCache';

const YT_API_BASES = [
  'https://www.googleapis.com/youtubei/v1',
  'https://youtubei.googleapis.com/youtubei/v1',
];

interface ClientConfig {
  clientName: string;
  clientVersion: string;
  hl: string;
  gl: string;
  androidSdkVersion?: number;
  osName?: string;
  osVersion?: string;
  deviceMake?: string;
  deviceModel?: string;
  platform?: string;
  visitorData?: string;
}

function getStreamClients(gl = 'JP', hl = 'ja'): Record<string, ClientConfig> {
  return {
    ANDROID_VR: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      hl,
      gl,
    },
    ANDROID_VR_ALT: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.56.21',
      androidSdkVersion: 32,
      osName: 'Android',
      osVersion: '12L',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      hl,
      gl,
    },
    ANDROID: {
      clientName: 'ANDROID',
      clientVersion: '20.03.35',
      osName: 'Android',
      osVersion: '14',
      androidSdkVersion: 34,
      hl,
      gl,
    },
    ANDROID_SDKLESS: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      osName: 'Android',
      osVersion: '15',
      hl,
      gl,
    },
    IOS: {
      clientName: 'IOS',
      clientVersion: '20.03.02',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.2.1.22C161',
      hl,
      gl,
    },
    IOS_ALT: {
      clientName: 'IOS',
      clientVersion: '20.11.6',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl,
      gl,
    },
    VISIONOS: {
      clientName: 'VISIONOS',
      clientVersion: '1.02',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice17,1',
      osName: 'visionOS',
      osVersion: '26.5.23O471',
      hl,
      gl,
    },
    TVHTML5: {
      clientName: 'TVHTML5',
      clientVersion: '7.20260707.07.00',
      platform: 'TV',
      hl,
      gl,
    },
  };
}

export interface BridgeAudioTrack {
  url: string;
  label: string;
  mimeType: string;
  codecLabel: string;
  bitrateKbps: number;
  sampleRateHz: number;
  contentLength: number;
  codecScore: number;
  clientKey: string;
  verified: boolean;
  isMuxed?: boolean;
  isHls?: boolean;
}

export interface BridgeVideoTrack {
  url: string;
  audioUrl: string;
  label: string;
  mimeType: string;
  height: number;
  hasAudio: boolean;
  codecScore: number;
  clientKey: string;
  verified: boolean;
  isHls?: boolean;
}

export interface ResolvedDirectYtStreams {
  videoId: string;
  clientKey: string;
  videoDetails: {
    title?: string;
    author?: string;
    lengthSeconds?: string | number;
    channelId?: string;
  };
  audioList: BridgeAudioTrack[];
  combined: BridgeVideoTrack[];
  hqList: BridgeVideoTrack[];
  hlsManifestUrl: string;
  hlsAudioManifestUrl?: string;
  diag: string;
  resolvedAt: number;
  videoProbed?: boolean;
}

interface BridgeResponse {
  type: 'KT_BRIDGE_RES';
  id: number;
  ok: boolean;
  status?: number;
  contentType?: string;
  contentLength?: number;
  text?: string;
  json?: any;
  buffer?: ArrayBuffer;
  error?: string;
}

interface PendingReq {
  resolve: (res: BridgeResponse) => void;
  reject: (err: Error) => void;
}

let bridgeFrame: HTMLIFrameElement | null = null;
let bridgeReady = false;
let bridgeListenerBound = false;
let reqIdCounter = 0;
const bridgeQueue: any[] = [];
const pendingReqs = new Map<number, PendingReq>();
const visitorDataByClient: Record<string, string> = {};

const resolvedStreamCache = new Map<string, ResolvedDirectYtStreams>();
const resolvedStreamInflight = new Map<string, Promise<ResolvedDirectYtStreams | null>>();
const STREAM_CACHE_TTL_MS = 20 * 60 * 1000;

export function isGasEnvironment(): boolean {
  if (typeof window === 'undefined') return false;
  const g = (window as any).google;
  return Boolean(g && g.script && g.script.run);
}

export function extractYtVideoId(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s.startsWith('http') ? s : `https://${s}`);
    const v = u.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const m = u.pathname.match(/\/(?:shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})/);
    if (m) return m[1];
    const host = u.hostname.replace(/\.$/, '').toLowerCase();
    if (host === 'youtu.be') {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (/^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
    }
  } catch {}
  const fallback = s.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([a-zA-Z0-9_-]{11})/);
  return fallback ? fallback[1] : '';
}

function buildBridgeSrcdoc(): string {
  return (
    '<!DOCTYPE html><html><head><meta name="referrer" content="no-referrer"></he' +
    'ad><body><scr' +
    'ipt>' +
    'window.addEventListener("message", async (ev) => {' +
    '  const d = ev.data;' +
    '  if (!d || d.type !== "KT_BRIDGE_FETCH") return;' +
    '  try {' +
    '    const opts = { method: d.method || "GET", mode: "cors", credentials: "omit", cache: "no-store" };' +
    '    if (d.body) {' +
    '      opts.headers = { "Content-Type": "text/plain;charset=UTF-8" };' +
    '      opts.body = typeof d.body === "string" ? d.body : JSON.stringify(d.body);' +
    '    }' +
    '    const r = await fetch(d.url, opts);' +
    '    const ct = r.headers.get("content-type") || "";' +
    '    const cl = Number(r.headers.get("content-length") || 0) || 0;' +
    '    if (d.asArrayBuffer) {' +
    '      if (!r.ok) { ev.source.postMessage({ type: "KT_BRIDGE_RES", id: d.id, ok: false, status: r.status, error: "HTTP " + r.status }, "*"); return; }' +
    '      const ab = await r.arrayBuffer();' +
    '      try {' +
    '        ev.source.postMessage({ type: "KT_BRIDGE_RES", id: d.id, ok: true, status: r.status, contentType: ct, contentLength: cl, buffer: ab }, "*", [ab]);' +
    '      } catch (_) {' +
    '        ev.source.postMessage({ type: "KT_BRIDGE_RES", id: d.id, ok: true, status: r.status, contentType: ct, contentLength: cl, buffer: ab }, "*");' +
    '      }' +
    '      return;' +
    '    }' +
    '    const text = await r.text();' +
    '    let json = null;' +
    '    try { json = JSON.parse(text); } catch (_) {}' +
    '    ev.source.postMessage({ type: "KT_BRIDGE_RES", id: d.id, ok: r.ok, status: r.status, contentType: ct, contentLength: cl, text, json }, "*");' +
    '  } catch (err) {' +
    '    ev.source.postMessage({ type: "KT_BRIDGE_RES", id: d.id, ok: false, error: String(err && err.message || err) }, "*");' +
    '  }' +
    '});' +
    'window.parent.postMessage({ type: "KT_BRIDGE_READY" }, "*");' +
    '</scr' +
    'ipt></bo' +
    'dy></html>'
  );
}

function ensureBridgeFrame(): HTMLIFrameElement | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;

  if (!bridgeListenerBound) {
    bridgeListenerBound = true;
    window.addEventListener('message', (ev) => {
      const d = ev.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'KT_BRIDGE_READY') {
        bridgeReady = true;
        while (bridgeQueue.length > 0 && bridgeFrame?.contentWindow) {
          bridgeFrame.contentWindow.postMessage(bridgeQueue.shift(), '*');
        }
        return;
      }
      if (d.type === 'KT_BRIDGE_RES') {
        const p = pendingReqs.get(d.id);
        if (!p) return;
        pendingReqs.delete(d.id);
        if (d.ok) p.resolve(d as BridgeResponse);
        else p.reject(new Error(d.error || `HTTP ${d.status || 0}`));
      }
    });
  }

  if (!bridgeFrame || !bridgeFrame.isConnected) {
    const parent = document.body || document.documentElement;
    if (!parent) return null;
    bridgeReady = false;
    const f = document.createElement('iframe');
    f.id = 'kaito-yt-null-bridge';
    f.setAttribute('sandbox', 'allow-scripts');
    f.setAttribute('aria-hidden', 'true');
    f.tabIndex = -1;
    f.style.display = 'none';
    f.srcdoc = buildBridgeSrcdoc();
    parent.appendChild(f);
    bridgeFrame = f;
  }

  return bridgeFrame;
}

export async function bridgeFetch(
  url: string,
  options: {
    method?: string;
    body?: any;
    timeoutMs?: number;
    asArrayBuffer?: boolean;
    signal?: AbortSignal;
  } = {}
): Promise<BridgeResponse> {
  const {
    method = 'GET',
    body = null,
    timeoutMs = 15000,
    asArrayBuffer = false,
    signal,
  } = options;

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const frame = ensureBridgeFrame();
  if (!frame) {
    throw new Error('Bridge iframe unavailable');
  }

  return new Promise<BridgeResponse>((resolve, reject) => {
    const id = ++reqIdCounter;
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      pendingReqs.delete(id);
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      pendingReqs.delete(id);
      cleanup();
      reject(new Error('通信タイムアウト'));
    }, timeoutMs);

    pendingReqs.set(id, {
      resolve: (res) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      },
      reject: (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    });

    const msg = { type: 'KT_BRIDGE_FETCH', id, url, method, body, asArrayBuffer };
    if (bridgeReady && frame.contentWindow) {
      frame.contentWindow.postMessage(msg, '*');
    } else {
      bridgeQueue.push(msg);
    }
  });
}

async function ytInnerTubeViaBridge(
  endpoint: string,
  payload: Record<string, any>,
  clientKey: string,
  opts: { skipVisitorData?: boolean; gl?: string; hl?: string } = {}
): Promise<any> {
  const clients = getStreamClients(opts.gl || 'JP', opts.hl || 'ja');
  const client: ClientConfig = { ...(clients[clientKey] || clients.ANDROID_VR) };
  if (!opts.skipVisitorData) {
    const vdSeed = visitorDataByClient[clientKey] || visitorDataByClient.WEB || '';
    if (vdSeed && !client.visitorData) {
      client.visitorData = vdSeed;
    }
  }

  const extraPayload: Record<string, any> = { ...payload };
  if (
    endpoint === 'player' &&
    !extraPayload.playbackContext &&
    clientKey === 'TVHTML5'
  ) {
    extraPayload.playbackContext = {
      contentPlaybackContext: { signatureTimestamp: 20795 },
    };
  }

  const body = { context: { client }, ...extraPayload };
  let lastErr: any = null;

  for (const base of YT_API_BASES) {
    try {
      const res = await bridgeFetch(`${base}/${endpoint}?prettyPrint=false`, {
        method: 'POST',
        body,
        timeoutMs: 12000,
      });
      if (res?.json) {
        const vd = res.json?.responseContext?.visitorData;
        if (vd && typeof vd === 'string') {
          visitorDataByClient[clientKey] = vd;
        }
        return res.json;
      }
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr || new Error('InnerTube API通信エラー');
}

function getCodecPriority(mime: string): number {
  const m = String(mime || '').toLowerCase();
  if (m.includes('avc1')) return 3;
  if (m.includes('mp4') && !m.includes('av01')) return 2;
  if (m.includes('av01')) return 1;
  return 0;
}

let testVideoEl: HTMLVideoElement | null = null;
let testAudioEl: HTMLAudioElement | null = null;

function canBrowserPlayVideo(mime: string): boolean {
  try {
    if (typeof document === 'undefined') return true;
    if (!testVideoEl) testVideoEl = document.createElement('video');
    const m = String(mime || '');
    if (!m) return true;
    return testVideoEl.canPlayType(m) !== '';
  } catch {
    return true;
  }
}

function canBrowserPlayAudio(mime: string): boolean {
  try {
    if (typeof document === 'undefined') return true;
    if (!testAudioEl) testAudioEl = document.createElement('audio');
    const m = String(mime || '');
    if (!m) return true;
    return testAudioEl.canPlayType(m) !== '';
  } catch {
    return true;
  }
}

function supportsNativeHls(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    if (!testVideoEl) testVideoEl = document.createElement('video');
    if (!testAudioEl) testAudioEl = document.createElement('audio');
    return (
      testVideoEl.canPlayType('application/vnd.apple.mpegurl') !== '' ||
      testAudioEl.canPlayType('application/vnd.apple.mpegurl') !== ''
    );
  } catch {
    return false;
  }
}

function canPlayHls(): boolean {
  return supportsNativeHls() || Hls.isSupported();
}

interface ParsedClientResult {
  clientKey: string;
  videoDetails: any;
  combined: BridgeVideoTrack[];
  hqList: BridgeVideoTrack[];
  audioList: BridgeAudioTrack[];
  hlsManifestUrl: string;
  hlsAudioManifestUrl?: string;
  status?: string;
  combinedOk?: boolean;
  hqTopOk?: boolean;
  hqLowOk?: boolean;
  hqAudioOk?: boolean;
  hlsOk?: boolean;
}

function parseClientPlayer(p: any, clientKey: string): ParsedClientResult | null {
  const sd = p?.streamingData;
  if (!sd) return null;

  const combined: BridgeVideoTrack[] = [];
  for (const f of sd.formats || []) {
    if (f?.url && canBrowserPlayVideo(f.mimeType)) {
      combined.push({
        url: String(f.url),
        audioUrl: '',
        label: f.qualityLabel || (f.height ? `${f.height}p` : '360p'),
        mimeType: String(f.mimeType || 'video/mp4').split(';')[0],
        height: Number(f.height) || 360,
        hasAudio: true,
        codecScore: getCodecPriority(f.mimeType),
        clientKey,
        verified: false,
      });
    }
  }
  combined.sort((a, b) => (b.height || 0) - (a.height || 0));

  const adaptive = (sd.adaptiveFormats || []).filter((f: any) => f && f.url);
  const audioTracks = adaptive.filter((f: any) => {
    const m = String(f.mimeType || '');
    return m.startsWith('audio/') && canBrowserPlayAudio(m);
  });

  const rankedAudioRaw: BridgeAudioTrack[] = audioTracks
    .map((f: any) => {
      const fullMime = String(f.mimeType || 'audio/mp4');
      const m = fullMime.toLowerCase();
      const bitrate = Number(f.bitrate || f.averageBitrate || 0);
      const kbps = bitrate > 0 ? Math.round(bitrate / 1000) : 128;
      const isAac = m.includes('mp4a');
      const isMp4 = isAac || m.includes('mp4');
      const codecLabel = isAac
        ? 'AAC'
        : m.includes('opus')
          ? 'Opus'
          : isMp4
            ? 'M4A'
            : 'Audio';
      const label = kbps > 0 ? `${kbps}kbps (${codecLabel})` : codecLabel;
      const score = bitrate + (isAac ? 10000000 : isMp4 ? 5000000 : 0);
      return {
        url: String(f.url),
        label,
        mimeType: fullMime.split(';')[0] || 'audio/mp4',
        codecLabel,
        bitrateKbps: kbps,
        sampleRateHz: Number(f.audioSampleRate) || 48000,
        contentLength: Number(f.contentLength) || 0,
        codecScore: score,
        clientKey,
        verified: false,
      };
    })
    .sort((a: BridgeAudioTrack, b: BridgeAudioTrack) => b.codecScore - a.codecScore);

  const audioByLabel = new Map<string, BridgeAudioTrack>();
  for (const track of rankedAudioRaw) {
    if (!audioByLabel.has(track.label)) {
      audioByLabel.set(track.label, track);
    }
  }
  const audioList = Array.from(audioByLabel.values());

  const bestAudio =
    audioTracks.find((f: any) => String(f.mimeType || '').includes('mp4a')) ||
    audioTracks.find((f: any) => String(f.mimeType || '').includes('mp4')) ||
    audioTracks[0] ||
    null;

  const byLabel = new Map<string, BridgeVideoTrack>();
  for (const f of adaptive) {
    const mime = String(f.mimeType || '');
    if (mime.startsWith('video/') && canBrowserPlayVideo(mime)) {
      const label = f.qualityLabel || (f.height ? `${f.height}p` : '');
      if (!label) continue;
      const score = getCodecPriority(mime);
      const prev = byLabel.get(label);
      if (!prev || score > prev.codecScore) {
        byLabel.set(label, {
          url: String(f.url),
          audioUrl: bestAudio ? String(bestAudio.url) : '',
          label,
          mimeType: mime.split(';')[0] || 'video/mp4',
          height: Number(f.height) || 0,
          hasAudio: false,
          codecScore: score,
          clientKey,
          verified: false,
        });
      }
    }
  }
  const hqList = Array.from(byLabel.values()).sort((a, b) => (b.height || 0) - (a.height || 0));

  return {
    clientKey,
    videoDetails: p.videoDetails || {},
    combined,
    hqList,
    audioList,
    hlsManifestUrl: String(sd.hlsManifestUrl || ''),
  };
}

function dedupeByUrl<T extends { url: string }>(list: T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item?.url || seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
  }
  return out;
}

function appendRangeQuery(rawUrl: string, start: number, end: number): string {
  try {
    const u = new URL(rawUrl);
    u.searchParams.set('range', `${start}-${end}`);
    return u.toString();
  } catch {
    const cleaned = rawUrl.replace(/([?&])range=[^&]*&?/i, '$1').replace(/[?&]$/, '');
    return cleaned + (cleaned.includes('?') ? '&' : '?') + `range=${start}-${end}`;
  }
}

async function probeRangeUrl(rawUrl: string): Promise<boolean> {
  if (!rawUrl) return false;
  try {
    const target = rawUrl.includes('range=') ? rawUrl : appendRangeQuery(rawUrl, 0, 1023);
    await bridgeFetch(target, { method: 'GET', timeoutMs: 4500 });
    return true;
  } catch {
    return false;
  }
}

async function probeHlsManifest(
  manifestUrl: string
): Promise<{ ok: boolean; audioPlaylistUrl: string }> {
  if (!manifestUrl) return { ok: false, audioPlaylistUrl: '' };
  try {
    const extractFirstUri = (txt: string, base: string) => {
      const lines = String(txt || '').split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('#')) {
          const m = line.match(/URI="([^"]+)"/i);
          if (m?.[1]) {
            try {
              return new URL(m[1], base).href;
            } catch {
              return m[1];
            }
          }
          continue;
        }
        try {
          return new URL(line, base).href;
        } catch {
          return line;
        }
      }
      return '';
    };

    const extractAudioPlaylistUri = (txt: string, base: string) => {
      const lines = String(txt || '').split(/\r?\n/);
      let fallbackUri = '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith('#EXT-X-MEDIA:')) continue;
        if (!/TYPE=AUDIO/i.test(line)) continue;
        const m = line.match(/URI="([^"]+)"/i);
        if (!m?.[1]) continue;
        let resolved = m[1];
        try {
          resolved = new URL(m[1], base).href;
        } catch {}
        if (/DEFAULT=YES/i.test(line)) return resolved;
        if (!fallbackUri) fallbackUri = resolved;
      }
      return fallbackUri;
    };

    const cachedRes1 = await getTempCachedStream(manifestUrl, 'text');
    let manifestText = cachedRes1?.text || '';
    if (!manifestText) {
      const res1 = await bridgeFetch(manifestUrl, { method: 'GET', timeoutMs: 4500 });
      manifestText = res1?.text || '';
      if (manifestText) {
        void putTempCachedStream(manifestUrl, 'text', {
          text: manifestText,
          contentType: res1.contentType,
          ttlMs: STREAM_TTL_MANIFEST_MS,
        });
      }
    }
    const audioPlaylistUrl = extractAudioPlaylistUri(manifestText, manifestUrl);
    const targetPlaylistUri = audioPlaylistUrl || extractFirstUri(manifestText, manifestUrl);
    if (!targetPlaylistUri) return { ok: true, audioPlaylistUrl };

    if (targetPlaylistUri.includes('.m3u8')) {
      const cachedRes2 = await getTempCachedStream(targetPlaylistUri, 'text');
      let playlist2Text = cachedRes2?.text || '';
      if (!playlist2Text) {
        const res2 = await bridgeFetch(targetPlaylistUri, { method: 'GET', timeoutMs: 4500 });
        playlist2Text = res2?.text || '';
        if (playlist2Text) {
          void putTempCachedStream(targetPlaylistUri, 'text', {
            text: playlist2Text,
            contentType: res2.contentType,
            ttlMs: STREAM_TTL_MANIFEST_MS,
          });
        }
      }
      const segUri = extractFirstUri(playlist2Text, targetPlaylistUri);
      if (!segUri) return { ok: true, audioPlaylistUrl };
      const segOk = await probeRangeUrl(segUri);
      return { ok: segOk, audioPlaylistUrl: segOk ? audioPlaylistUrl : '' };
    }

    const segOk = await probeRangeUrl(targetPlaylistUri);
    return { ok: segOk, audioPlaylistUrl: segOk ? audioPlaylistUrl : '' };
  } catch {
    return { ok: false, audioPlaylistUrl: '' };
  }
}

export function evictResolvedYtStream(videoId: string): void {
  const cleanId = extractYtVideoId(videoId) || videoId;
  resolvedStreamCache.delete(cleanId);
}

export async function resolveDirectYtStreams(
  rawVideoId: string,
  opts: { forceRefresh?: boolean; needVideo?: boolean } = {}
): Promise<ResolvedDirectYtStreams | null> {
  const videoId = extractYtVideoId(rawVideoId);
  if (!videoId || typeof window === 'undefined') return null;

  const needVideo = Boolean(opts.needVideo);

  if (opts.forceRefresh) {
    resolvedStreamCache.delete(videoId);
  } else {
    const cached = resolvedStreamCache.get(videoId);
    if (
      cached &&
      Date.now() - cached.resolvedAt < STREAM_CACHE_TTL_MS &&
      (!needVideo || cached.videoProbed)
    ) {
      return cached;
    }
  }

  const inflightKey = `${videoId}:${needVideo ? 'v' : 'a'}`;
  const inflight =
    resolvedStreamInflight.get(inflightKey) ||
    (!needVideo ? resolvedStreamInflight.get(`${videoId}:v`) : undefined);
  if (inflight) return inflight;

  const task = (async (): Promise<ResolvedDirectYtStreams | null> => {
    const hlsSupported = canPlayHls();
    const results: ParsedClientResult[] = [];
    const diag: string[] = [];

    async function fetchClient(clientKey: string, forceVisitorId = false): Promise<ParsedClientResult | null> {
      const tag = forceVisitorId ? `${clientKey}*` : clientKey;
      try {
        const needsDedicatedVisitor =
          clientKey === 'ANDROID_VR' ||
          clientKey === 'ANDROID_VR_ALT' ||
          clientKey === 'VISIONOS';
        if (forceVisitorId || (needsDedicatedVisitor && !visitorDataByClient[clientKey])) {
          await ytInnerTubeViaBridge('visitor_id', {}, clientKey, { skipVisitorData: true }).catch(() => null);
        }

        let p = await ytInnerTubeViaBridge(
          'player',
          {
            videoId,
            contentCheckOk: true,
            racyCheckOk: true,
          },
          clientKey
        );
        let status = p?.playabilityStatus?.status || 'NO_STATUS';

        if (!forceVisitorId && (status === 'LOGIN_REQUIRED' || status === 'UNPLAYABLE')) {
          const vRes = await ytInnerTubeViaBridge(
            'visitor_id',
            {},
            clientKey,
            { skipVisitorData: true }
          ).catch(() => null);
          if (vRes?.responseContext?.visitorData) {
            p = await ytInnerTubeViaBridge(
              'player',
              {
                videoId,
                contentCheckOk: true,
                racyCheckOk: true,
              },
              clientKey
            );
            status = p?.playabilityStatus?.status || 'NO_STATUS';
          }
        }

        const parsed = parseClientPlayer(p, clientKey);
        if (
          !parsed ||
          (parsed.combined.length === 0 &&
            parsed.hqList.length === 0 &&
            parsed.audioList.length === 0 &&
            !parsed.hlsManifestUrl)
        ) {
          diag.push(`${tag}:${status}`);
          return null;
        }

        let combinedOk = false;
        let hqTopOk = false;
        let hqLowOk = false;
        let hqAudioOk = true;
        let hlsOk = false;
        let hlsAudioManifestUrl = '';
        const probes: Promise<void>[] = [];

        if (hlsSupported && parsed.hlsManifestUrl) {
          probes.push(
            probeHlsManifest(parsed.hlsManifestUrl).then((res) => {
              hlsOk = res.ok;
              hlsAudioManifestUrl = res.audioPlaylistUrl || '';
            })
          );
        }

        const audioProbeUrl =
          parsed.audioList.find(
            (t) =>
              t.codecLabel === 'AAC' ||
              t.codecLabel === 'M4A' ||
              String(t.mimeType || '').toLowerCase().includes('mp4')
          )?.url ||
          parsed.audioList[0]?.url ||
          parsed.hqList[0]?.audioUrl ||
          '';
        if (audioProbeUrl) {
          probes.push(
            probeRangeUrl(audioProbeUrl).then((ok) => {
              hqAudioOk = ok;
            })
          );
        } else if (parsed.audioList.length === 0) {
          hqAudioOk = false;
        }

        if (needVideo) {
          if (parsed.combined.length > 0) {
            probes.push(
              probeRangeUrl(parsed.combined[0].url).then((ok) => {
                combinedOk = ok;
              })
            );
          }
          if (parsed.hqList.length > 0) {
            probes.push(
              probeRangeUrl(parsed.hqList[0].url).then((ok) => {
                hqTopOk = ok;
              })
            );
            const lowTrack = parsed.hqList.find((f) => f.height > 0 && f.height <= 360);
            if (lowTrack && lowTrack.url !== parsed.hqList[0].url) {
              probes.push(
                probeRangeUrl(lowTrack.url).then((ok) => {
                  hqLowOk = ok;
                })
              );
            }
          }
        } else if (!audioProbeUrl && !parsed.hlsManifestUrl && parsed.combined.length > 0) {
          probes.push(
            probeRangeUrl(parsed.combined[0].url).then((ok) => {
              combinedOk = ok;
            })
          );
        }

        await Promise.all(probes);
        parsed.status = status;
        parsed.combinedOk = combinedOk;
        parsed.hqTopOk = hqTopOk && hqAudioOk;
        parsed.hqLowOk = (hqTopOk || hqLowOk) && hqAudioOk;
        parsed.hqAudioOk = hqAudioOk;
        parsed.hlsOk = hlsOk;
        parsed.hlsAudioManifestUrl = hlsAudioManifestUrl;

        const anyHqOk = parsed.hqTopOk || parsed.hqLowOk;
        diag.push(
          `${tag}:${status}` +
            (parsed.hlsManifestUrl ? `(hls:${hlsOk ? 'OK' : hlsSupported ? '403' : 'skip'})` : '') +
            (parsed.combined.length ? `(mux:${combinedOk ? 'OK' : needVideo ? '403' : 'skip'})` : '') +
            (parsed.hqList.length ? `(hq:${anyHqOk ? 'OK' : hqAudioOk ? (needVideo ? '403' : 'aOK') : 'a403'})` : '')
        );
        return parsed;
      } catch {
        diag.push(`${tag}:ERR`);
        return null;
      }
    }

    const isMp4Track = (t: { mimeType?: string }) =>
      String(t?.mimeType || '').toLowerCase().includes('mp4');
    const isAacTrack = (t: BridgeAudioTrack) =>
      !t.isMuxed &&
      !t.isHls &&
      (t.codecLabel === 'AAC' ||
        t.codecLabel === 'M4A' ||
        String(t.mimeType || '').toLowerCase().includes('mp4'));

    const hasVerifiedHls = () =>
      hlsSupported && results.some((r) => Boolean(r.hlsManifestUrl && r.hlsOk));
    const hasVerifiedMp4Video = () =>
      results.some(
        (r) =>
          (r.combinedOk && r.combined.some(isMp4Track)) ||
          ((r.hqTopOk || r.hqLowOk) && r.hqList.some(isMp4Track))
      );
    const hasVerifiedVideo = () =>
      hasVerifiedHls() ||
      hasVerifiedMp4Video() ||
      results.some((r) => r.combinedOk || r.hqTopOk || r.hqLowOk);
    const hasVerifiedAacAudio = () =>
      results.some((r) => r.hqAudioOk && r.audioList.some(isAacTrack));
    const hasVerifiedAudio = () =>
      hasVerifiedHls() ||
      hasVerifiedAacAudio() ||
      results.some((r) => r.hqAudioOk || r.combinedOk);

    // Step 1: Primary HLS-capable client (IOS) so HLS (.m3u8) + AAC streams resolve immediately
    const iosPrimary = await fetchClient('IOS', false);
    if (iosPrimary) results.push(iosPrimary);

    // Step 2: Fallback clients if verified HLS is missing (or direct AAC/MP4 fallback isn't resolved yet)
    if (
      !hasVerifiedHls() ||
      !hasVerifiedAacAudio() ||
      (needVideo && !hasVerifiedMp4Video())
    ) {
      for (const k of ['VISIONOS', 'IOS_ALT', 'ANDROID_VR', 'ANDROID', 'ANDROID_VR_ALT']) {
        const r = await fetchClient(k, false);
        if (r) results.push(r);
        if (
          hasVerifiedHls() &&
          hasVerifiedAacAudio() &&
          (!needVideo || hasVerifiedMp4Video())
        ) {
          break;
        }
      }
    }

    // Step 3: Extended fallbacks only if neither verified HLS nor verified audio/video was found
    if (
      (needVideo && !hasVerifiedVideo()) ||
      (!needVideo && !hasVerifiedAudio())
    ) {
      for (const k of ['ANDROID_SDKLESS', 'TVHTML5']) {
        const r = await fetchClient(k, false);
        if (r) results.push(r);
        if (needVideo ? hasVerifiedVideo() : hasVerifiedAudio()) break;
      }
    }

    if (results.length === 0) {
      return null;
    }

    let bestDetails: any = {};
    for (const r of results) {
      if (r.videoDetails?.title) {
        bestDetails = r.videoDetails;
        break;
      }
    }

    const clientOrder = [
      'IOS',
      'VISIONOS',
      'IOS_ALT',
      'ANDROID_VR',
      'ANDROID_VR_ALT',
      'ANDROID',
      'ANDROID_SDKLESS',
      'TVHTML5',
    ];
    results.sort(
      (a, b) => clientOrder.indexOf(a.clientKey) - clientOrder.indexOf(b.clientKey)
    );

    const verifiedCombined: BridgeVideoTrack[] = [];
    const unverifiedCombined: BridgeVideoTrack[] = [];
    for (const r of results) {
      if (r.combinedOk) {
        verifiedCombined.push(...r.combined.map((f) => ({ ...f, verified: true })));
      } else {
        unverifiedCombined.push(...r.combined);
      }
    }

    const verifiedHlsRes = results.find((r) => r.hlsManifestUrl && r.hlsOk);
    const anyHlsRes = results.find((r) => r.hlsManifestUrl);
    const bestHls = verifiedHlsRes?.hlsManifestUrl || anyHlsRes?.hlsManifestUrl || '';
    const bestHlsAudio =
      verifiedHlsRes?.hlsAudioManifestUrl ||
      anyHlsRes?.hlsAudioManifestUrl ||
      bestHls;

    const verifiedHq: BridgeVideoTrack[] = [];
    const unverifiedHq: BridgeVideoTrack[] = [];
    for (const r of results) {
      if (r.hqTopOk) {
        verifiedHq.push(...r.hqList.map((f) => ({ ...f, verified: true })));
      } else if (r.hqLowOk) {
        for (const f of r.hqList) {
          if ((f.height || 0) <= 360) verifiedHq.push({ ...f, verified: true });
          else unverifiedHq.push(f);
        }
      } else {
        unverifiedHq.push(...r.hqList);
      }
    }

    const verifiedCombinedMp4 = verifiedCombined.filter(isMp4Track);
    const verifiedCombinedOther = verifiedCombined.filter((f) => !isMp4Track(f));
    const unverifiedCombinedMp4 = unverifiedCombined.filter(isMp4Track);
    const unverifiedCombinedOther = unverifiedCombined.filter((f) => !isMp4Track(f));

    const verifiedHqMp4 = verifiedHq.filter(isMp4Track);
    const verifiedHqOther = verifiedHq.filter((f) => !isMp4Track(f));
    const unverifiedHqMp4 = unverifiedHq.filter(isMp4Track);
    const unverifiedHqOther = unverifiedHq.filter((f) => !isMp4Track(f));

    const verifiedUpTo720Mp4 = verifiedHqMp4.filter((f) => (f.height || 0) <= 720);
    const unverifiedUpTo720Mp4 = unverifiedHqMp4.filter((f) => (f.height || 0) <= 720);

    const hlsNormalTrack: BridgeVideoTrack[] =
      hlsSupported && bestHls
        ? [
            {
              url: bestHls,
              audioUrl: '',
              label: '自動 (HLS)',
              mimeType: 'application/vnd.apple.mpegurl',
              height: 720,
              hasAudio: true,
              codecScore: 4,
              clientKey: verifiedHlsRes?.clientKey || anyHlsRes?.clientKey || 'IOS',
              verified: Boolean(verifiedHlsRes),
              isHls: true,
            },
          ]
        : [];

    const hlsHqTrack: BridgeVideoTrack[] =
      hlsSupported && bestHls
        ? [
            {
              url: bestHls,
              audioUrl: '',
              label: '自動 (HLS高画質)',
              mimeType: 'application/vnd.apple.mpegurl',
              height: 1080,
              hasAudio: true,
              codecScore: 4,
              clientKey: verifiedHlsRes?.clientKey || anyHlsRes?.clientKey || 'IOS',
              verified: Boolean(verifiedHlsRes),
              isHls: true,
            },
          ]
        : [];

    // Prioritize verified HLS first for MV playback, with direct MP4 streams immediately behind
    const normalRaw: BridgeVideoTrack[] = [
      ...(verifiedHlsRes ? hlsNormalTrack : []),
      ...verifiedCombinedMp4,
      ...verifiedUpTo720Mp4,
      ...verifiedHqMp4,
      ...(!verifiedHlsRes ? hlsNormalTrack : []),
      ...unverifiedCombinedMp4,
      ...unverifiedUpTo720Mp4,
      ...unverifiedHqMp4,
      ...verifiedCombinedOther,
      ...verifiedHqOther,
      ...unverifiedCombinedOther,
      ...unverifiedHqOther,
    ];

    const hqRaw: BridgeVideoTrack[] = [
      ...(verifiedHlsRes ? hlsHqTrack : []),
      ...verifiedHqMp4,
      ...verifiedCombinedMp4,
      ...(!verifiedHlsRes ? hlsHqTrack : []),
      ...unverifiedHqMp4,
      ...unverifiedCombinedMp4,
      ...verifiedHqOther,
      ...verifiedCombinedOther,
      ...unverifiedHqOther,
      ...unverifiedCombinedOther,
    ];

    const verifiedAudio: BridgeAudioTrack[] = [];
    const unverifiedAudio: BridgeAudioTrack[] = [];
    for (const r of results) {
      if (r.hqAudioOk) {
        verifiedAudio.push(...r.audioList.map((f) => ({ ...f, verified: true })));
      } else {
        unverifiedAudio.push(...r.audioList);
      }
    }

    const toMuxAudio = (f: BridgeVideoTrack, verified: boolean): BridgeAudioTrack => ({
      url: f.url,
      label: `標準音声 (${f.label} MP4)`,
      mimeType: f.mimeType || 'video/mp4',
      codecLabel: 'AAC/MP4',
      bitrateKbps: 128,
      sampleRateHz: 48000,
      contentLength: 0,
      codecScore: 1000,
      clientKey: f.clientKey,
      verified,
      isMuxed: true,
    });

    const verifiedMuxAsAudio = verifiedCombined.map((f) => toMuxAudio(f, true));
    const unverifiedMuxAsAudio = unverifiedCombined.map((f) => toMuxAudio(f, false));
    const verifiedHlsAudio: BridgeAudioTrack[] =
      hlsSupported && bestHlsAudio && verifiedHlsRes
        ? [
            {
              url: bestHlsAudio,
              label: 'HLS音声 (AAC)',
              mimeType: 'application/vnd.apple.mpegurl',
              codecLabel: 'HLS (AAC)',
              bitrateKbps: 128,
              sampleRateHz: 48000,
              contentLength: 0,
              codecScore: 20000000,
              clientKey: verifiedHlsRes.clientKey,
              verified: true,
              isHls: true,
            },
          ]
        : [];
    const unverifiedHlsAudio: BridgeAudioTrack[] =
      hlsSupported && bestHlsAudio && !verifiedHlsRes
        ? [
            {
              url: bestHlsAudio,
              label: 'HLS音声 (AAC)',
              mimeType: 'application/vnd.apple.mpegurl',
              codecLabel: 'HLS (AAC)',
              bitrateKbps: 128,
              sampleRateHz: 48000,
              contentLength: 0,
              codecScore: 20000000,
              clientKey: anyHlsRes?.clientKey || 'IOS',
              verified: false,
              isHls: true,
            },
          ]
        : [];

    // Prioritize HLS (AAC) first, then direct AAC (audio/mp4), then Opus/WebM, then muxed fallback
    const verifiedAac = verifiedAudio.filter(isAacTrack);
    const verifiedOtherAudio = verifiedAudio.filter((t) => !isAacTrack(t));
    const unverifiedAac = unverifiedAudio.filter(isAacTrack);
    const unverifiedOtherAudio = unverifiedAudio.filter((t) => !isAacTrack(t));

    const finalAudioList = dedupeByUrl([
      ...verifiedHlsAudio,
      ...verifiedAac,
      ...unverifiedHlsAudio,
      ...unverifiedAac,
      ...verifiedOtherAudio,
      ...unverifiedOtherAudio,
      ...verifiedMuxAsAudio,
      ...unverifiedMuxAsAudio,
    ]);

    const resolved: ResolvedDirectYtStreams = {
      videoId,
      clientKey:
        (
          results.find(
            (r) => r.hlsOk || r.hqAudioOk || r.combinedOk || r.hqTopOk || r.hqLowOk
          ) || results[0]
        ).clientKey || 'IOS',
      videoDetails: bestDetails,
      combined: dedupeByUrl(normalRaw),
      hqList: dedupeByUrl(hqRaw),
      audioList: finalAudioList,
      hlsManifestUrl: bestHls,
      hlsAudioManifestUrl: bestHlsAudio,
      diag: diag.join(' / '),
      resolvedAt: Date.now(),
      videoProbed: needVideo,
    };

    if (
      resolved.audioList.length === 0 &&
      resolved.combined.length === 0 &&
      resolved.hqList.length === 0
    ) {
      return null;
    }

    const hasVerified = needVideo ? hasVerifiedVideo() : hasVerifiedAudio();
    if (hasVerified) {
      if (resolvedStreamCache.size >= 80) {
        const oldest = resolvedStreamCache.keys().next().value;
        if (oldest) resolvedStreamCache.delete(oldest);
      }
      resolvedStreamCache.set(videoId, resolved);
    }
    return resolved;
  })();

  resolvedStreamInflight.set(inflightKey, task);
  try {
    return await task;
  } finally {
    resolvedStreamInflight.delete(inflightKey);
  }
}

export function pickAudioStreamFormat(
  resolved: ResolvedDirectYtStreams | null,
  quality: AudioQualityMode | string = 'high',
  opts: { preferHls?: boolean } = {}
): BridgeAudioTrack | null {
  if (!resolved || !resolved.audioList.length) return null;

  if (opts.preferHls && canPlayHls()) {
    const verifiedHls = resolved.audioList.find((t) => t.isHls && t.verified);
    if (verifiedHls) return verifiedHls;
  }

  // For file downloads / offline saves (preferHls=false), strictly use direct byte streams (!isHls)
  const directPool = resolved.audioList.filter((t) => !t.isHls);
  const pool =
    !opts.preferHls && directPool.length > 0
      ? directPool
      : opts.preferHls
      ? resolved.audioList
      : directPool;

  const workingPool = pool.length > 0 ? pool : resolved.audioList;
  const verifiedPool = workingPool.filter((t) => t.verified);
  const candidates = verifiedPool.length > 0 ? verifiedPool : workingPool;

  if (opts.preferHls && canPlayHls()) {
    const hlsCandidate = candidates.find((t) => t.isHls);
    if (hlsCandidate) return hlsCandidate;
  }

  const audioOnlyCandidates = candidates.filter((t) => !t.isMuxed && !t.isHls);
  const baseWorking = audioOnlyCandidates.length > 0 ? audioOnlyCandidates : candidates;

  // Strictly prefer AAC (audio/mp4 mp4a) over Opus/WebM whenever available
  const aacOnly = baseWorking.filter(
    (t) =>
      !t.isMuxed &&
      !t.isHls &&
      (t.codecLabel === 'AAC' ||
        t.codecLabel === 'M4A' ||
        String(t.mimeType || '').toLowerCase().includes('mp4'))
  );
  const working = aacOnly.length > 0 ? aacOnly : baseWorking;

  if (quality === 'low') {
    return [...working].sort((a, b) => (a.bitrateKbps || 128) - (b.bitrateKbps || 128))[0];
  }

  if (quality === 'normal') {
    return [...working].sort((a, b) => {
      const da = Math.abs((a.bitrateKbps || 128) - 140);
      const db = Math.abs((b.bitrateKbps || 128) - 140);
      if (da !== db) return da - db;
      return (b.codecScore || 0) - (a.codecScore || 0);
    })[0];
  }

  // high / lossless / hires / auto: highest quality verified AAC
  return [...working].sort((a, b) => (b.codecScore || 0) - (a.codecScore || 0))[0];
}

export function pickVideoStreamFormat(
  resolved: ResolvedDirectYtStreams | null,
  maxHeight = 0
): BridgeVideoTrack | null {
  if (!resolved) return null;
  // Prefer verified MP4 formats (muxed with audio first when downloading without FFmpeg muxing)
  const all = [...resolved.combined, ...resolved.hqList].filter((t) => !t.isHls);
  const mp4Only = all.filter((t) => String(t.mimeType || '').toLowerCase().includes('mp4'));
  const mp4Base = mp4Only.length > 0 ? mp4Only : all;
  const muxed = mp4Base.filter((t) => t.hasAudio);
  const pool = muxed.length > 0 ? muxed : mp4Base;
  if (!pool.length) return null;

  const verifiedPool = pool.filter((t) => t.verified);
  const candidates = verifiedPool.length > 0 ? verifiedPool : pool;

  return [...candidates].sort((a, b) => {
    const aMp4 = String(a.mimeType || '').toLowerCase().includes('mp4') ? 1 : 0;
    const bMp4 = String(b.mimeType || '').toLowerCase().includes('mp4') ? 1 : 0;
    if (aMp4 !== bMp4) return bMp4 - aMp4;
    const ha = a.height || 360;
    const hb = b.height || 360;
    if (maxHeight > 0) {
      const aFits = ha <= maxHeight ? 1 : 0;
      const bFits = hb <= maxHeight ? 1 : 0;
      if (aFits !== bFits) return bFits - aFits;
    }
    if (hb !== ha) return hb - ha;
    return (b.codecScore || 0) - (a.codecScore || 0);
  })[0];
}

export async function fetchStreamBlobViaBridge(
  rawUrl: string,
  opts: {
    mimeType?: string;
    contentLength?: number;
    chunkSize?: number;
    signal?: AbortSignal;
    onProgress?: (receivedBytes: number, totalBytes: number) => void;
  } = {}
): Promise<Blob> {
  const mimeType = (opts.mimeType || 'audio/mp4').split(';')[0] || 'audio/mp4';
  const chunkSize = opts.chunkSize || 1536 * 1024; // ~1.5 MB per range chunk
  let totalBytes = Number(opts.contentLength || 0) || 0;

  try {
    const u = new URL(rawUrl);
    const clen = Number(u.searchParams.get('clen') || 0);
    if (clen > 0 && totalBytes <= 0) totalBytes = clen;
  } catch {}

  const parts: ArrayBuffer[] = [];
  let offset = 0;

  while (totalBytes <= 0 || offset < totalBytes) {
    if (opts.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const end =
      totalBytes > 0
        ? Math.min(totalBytes - 1, offset + chunkSize - 1)
        : offset + chunkSize - 1;
    const chunkUrl = appendRangeQuery(rawUrl, offset, end);

    const cachedChunk = await getTempCachedStream(chunkUrl, 'binary');
    let ab: ArrayBuffer | undefined;
    if (cachedChunk?.buffer && cachedChunk.buffer.byteLength > 0) {
      ab = cachedChunk.buffer.slice(0);
    } else {
      const res = await bridgeFetch(chunkUrl, {
        method: 'GET',
        asArrayBuffer: true,
        timeoutMs: 25000,
        signal: opts.signal,
      });
      ab = res.buffer;
      if (ab && ab.byteLength > 0) {
        void putTempCachedStream(chunkUrl, 'binary', {
          buffer: ab,
          contentType: mimeType,
          contentLength: ab.byteLength,
          ttlMs: STREAM_TTL_SEGMENT_MS,
        });
      }
    }
    if (!ab || ab.byteLength === 0) break;

    const prevOffset = offset;
    const requestedLen = end - prevOffset + 1;
    parts.push(ab);
    offset += ab.byteLength;
    opts.onProgress?.(offset, totalBytes || offset);

    // If non-googlevideo mirror ignored ?range= and returned full payload in 1 shot, stop
    if (prevOffset === 0 && ab.byteLength > chunkSize * 1.15) {
      break;
    }
    // Reached EOF when server returned less than requested window
    if (ab.byteLength < requestedLen) {
      break;
    }
    if (totalBytes > 0 && offset >= totalBytes) {
      break;
    }
    // Safety guard against unexpectedly huge unbounded streams (> 350 MB)
    if (offset > 350 * 1024 * 1024) {
      break;
    }
  }

  if (parts.length === 0) {
    throw new Error('空のストリームが返されました');
  }

  return new Blob(parts, { type: mimeType });
}

export async function fetchHlsBlobViaBridge(
  manifestUrl: string,
  opts: {
    preferAudioOnly?: boolean;
    maxHeight?: number;
    signal?: AbortSignal;
    onProgress?: (receivedBytes: number, totalBytes: number) => void;
  } = {},
  depth = 0
): Promise<{ blob: Blob; ext: string; mimeType: string }> {
  if (!manifestUrl) {
    throw new Error('HLSマニフェストURLが空です');
  }

  const cachedManifest = await getTempCachedStream(manifestUrl, 'text');
  let text = cachedManifest?.text || '';
  if (!text) {
    const res = await bridgeFetch(manifestUrl, {
      method: 'GET',
      timeoutMs: 12000,
      signal: opts.signal,
    });
    text = res?.text || '';
    if (text) {
      void putTempCachedStream(manifestUrl, 'text', {
        text,
        contentType: res.contentType,
        ttlMs: STREAM_TTL_MANIFEST_MS,
      });
    }
  }

  if (!text.includes('#EXTM3U')) {
    throw new Error('有効なHLSプレイリストではありません');
  }
  if (text.includes('#EXT-X-KEY') && !text.includes('METHOD=NONE')) {
    throw new Error('暗号化されたHLSストリームには対応していません');
  }

  // Handle HLS Master Playlist (#EXT-X-STREAM-INF / #EXT-X-MEDIA:TYPE=AUDIO)
  if (text.includes('#EXT-X-STREAM-INF') && depth < 2) {
    const rawLines = text.split(/\r?\n/).map((l) => l.trim());
    if (opts.preferAudioOnly) {
      let defaultAudioUri = '';
      let fallbackAudioUri = '';
      for (const line of rawLines) {
        if (!line.startsWith('#EXT-X-MEDIA:') || !/TYPE=AUDIO/i.test(line)) continue;
        const m = line.match(/URI="([^"]+)"/i);
        if (!m?.[1]) continue;
        const resolvedUri = new URL(m[1], manifestUrl).toString();
        if (/DEFAULT=YES/i.test(line)) {
          defaultAudioUri = resolvedUri;
          break;
        }
        if (!fallbackAudioUri) fallbackAudioUri = resolvedUri;
      }
      const chosenAudioUri = defaultAudioUri || fallbackAudioUri;
      if (chosenAudioUri) {
        try {
          return await fetchHlsBlobViaBridge(chosenAudioUri, opts, depth + 1);
        } catch {}
      }
    }

    const variants: Array<{ url: string; bandwidth: number; height: number }> = [];
    for (let i = 0; i < rawLines.length; i++) {
      if (!rawLines[i].startsWith('#EXT-X-STREAM-INF')) continue;
      const bwMatch = rawLines[i].match(/BANDWIDTH=(\d+)/i);
      const resMatch = rawLines[i].match(/RESOLUTION=\d+x(\d+)/i);
      const bw = bwMatch ? Number(bwMatch[1]) : 0;
      const height = resMatch ? Number(resMatch[1]) : 0;
      const nextUri = rawLines.slice(i + 1).find((l) => l && !l.startsWith('#'));
      if (nextUri) {
        variants.push({
          url: new URL(nextUri, manifestUrl).toString(),
          bandwidth: bw,
          height,
        });
      }
    }

    if (variants.length > 0) {
      let chosen = variants[0];
      if (opts.preferAudioOnly) {
        variants.sort((a, b) => a.bandwidth - b.bandwidth);
        chosen = variants[0];
      } else {
        const capHeight = opts.maxHeight && opts.maxHeight > 0 ? opts.maxHeight : 1080;
        const fitting = variants.filter((v) => !v.height || v.height <= capHeight);
        const pool = fitting.length > 0 ? fitting : variants;
        pool.sort((a, b) => {
          if (b.height !== a.height) return (b.height || 0) - (a.height || 0);
          return b.bandwidth - a.bandwidth;
        });
        chosen = fitting.length > 0 ? pool[0] : pool[pool.length - 1];
      }
      return fetchHlsBlobViaBridge(chosen.url, opts, depth + 1);
    }
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  if (lines.length === 0) {
    throw new Error('HLSプレイリストが空です');
  }

  const initMatch = text.match(/#EXT-X-MAP:URI="([^"]+)"/i);
  const hasFmp4Init = Boolean(initMatch?.[1]);
  const segmentUrls: string[] = [];
  if (initMatch?.[1]) {
    segmentUrls.push(new URL(initMatch[1], manifestUrl).toString());
  }
  for (const line of lines.slice(0, 1500)) {
    segmentUrls.push(new URL(line, manifestUrl).toString());
  }

  const buffers: ArrayBuffer[] = new Array(segmentUrls.length);
  let receivedBytes = 0;
  let completedCount = 0;
  let firstContentType = '';
  const concurrency = 3;
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= segmentUrls.length) return;
      if (opts.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const segUrl = segmentUrls[idx];
      const cachedSeg = await getTempCachedStream(segUrl, 'binary');
      let ab: ArrayBuffer | undefined;
      let segCt = '';
      if (cachedSeg?.buffer && cachedSeg.buffer.byteLength > 0) {
        ab = cachedSeg.buffer.slice(0);
        segCt = cachedSeg.contentType || '';
      } else {
        const res = await bridgeFetch(segUrl, {
          method: 'GET',
          asArrayBuffer: true,
          timeoutMs: 25000,
          signal: opts.signal,
        });
        ab = res.buffer;
        segCt = res.contentType || '';
        if (ab && ab.byteLength > 0) {
          void putTempCachedStream(segUrl, 'binary', {
            buffer: ab,
            contentType: segCt || 'application/octet-stream',
            contentLength: ab.byteLength,
            ttlMs: STREAM_TTL_SEGMENT_MS,
          });
        }
      }
      if (!ab || ab.byteLength === 0) {
        throw new Error(`HLSセグメント ${idx + 1} が空でした`);
      }
      buffers[idx] = ab;
      if (idx === 0 && segCt) {
        firstContentType = segCt.toLowerCase();
      }
      receivedBytes += ab.byteLength;
      completedCount++;
      const estimatedTotal = Math.round((receivedBytes / completedCount) * segmentUrls.length);
      opts.onProgress?.(receivedBytes, estimatedTotal);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, segmentUrls.length) }, () => worker())
  );

  if (receivedBytes < 1024) {
    throw new Error('HLSストリームのデータが小さすぎます');
  }

  const firstUrlLower = (segmentUrls[0] || '').toLowerCase();
  const isFmp4 =
    hasFmp4Init ||
    firstContentType.includes('mp4') ||
    firstUrlLower.includes('.m4s') ||
    firstUrlLower.includes('.mp4') ||
    firstUrlLower.includes('.m4a');
  const isAac = !isFmp4 && (firstContentType.includes('aac') || firstUrlLower.includes('.aac'));

  const ext = isFmp4
    ? opts.preferAudioOnly
      ? 'm4a'
      : 'mp4'
    : isAac
    ? 'aac'
    : 'ts';
  const mimeType = isFmp4
    ? opts.preferAudioOnly
      ? 'audio/mp4'
      : 'video/mp4'
    : isAac
    ? 'audio/aac'
    : 'video/mp2t';

  return {
    blob: new Blob(buffers, { type: mimeType }),
    ext,
    mimeType,
  };
}

const BRIDGE_SEARCH_PARAMS: Record<string, string> = {
  song: 'EgWKAQIIAWoKEAMQBBAJEAoQBQ==',
  video: 'EgWKAQIQAWoKEAMQBBAJEAoQBQ==',
  album: 'EgWKAQIYAWoKEAMQBBAJEAoQBQ==',
  artist: 'EgWKAQIgAWoKEAMQBBAJEAoQBQ==',
  playlist: 'EgWKAQIoAWoKEAMQBBAJEAoQBQ==',
};

function bridgeRegionLocale(gl: string): { hl: string; gl: string } {
  const r = String(gl || 'JP').trim().toUpperCase();
  if (r === 'US' || r === 'GLOBAL') return { hl: 'en', gl: 'US' };
  if (r === 'KR') return { hl: 'ko', gl: 'KR' };
  if (r === 'GB') return { hl: 'en', gl: 'GB' };
  return { hl: 'ja', gl: 'JP' };
}

function bridgeUpgradeThumbUrl(rawUrl: string): string {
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

function bridgePickBestThumb(thumbObj: any): string {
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
  return bridgeUpgradeThumbUrl(best?.url || list[0]?.url || '');
}

function bridgeRunsText(node: any): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node.simpleText === 'string') return node.simpleText;
  if (Array.isArray(node.runs)) return node.runs.map((r: any) => r?.text || '').join('');
  return '';
}

function bridgeParseDurationSec(durationText: string): number {
  if (!durationText) return 0;
  const parts = durationText.split(':').map((p) => parseInt(p, 10));
  if (parts.length === 2) return (parts[0] || 0) * 60 + (parts[1] || 0);
  if (parts.length === 3) return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
  return 0;
}

function bridgeFindRenderers(node: any, targetKey: string, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) bridgeFindRenderers(node[i], targetKey, out);
    return out;
  }
  if (node[targetKey]) out.push(node[targetKey]);
  for (const k of Object.keys(node)) {
    if (k !== targetKey && typeof node[k] === 'object') {
      bridgeFindRenderers(node[k], targetKey, out);
    }
  }
  return out;
}

function bridgeIsMetaBadge(txt: string): boolean {
  return /^(曲|ビデオ|動画|アルバム|シングル|ep|アーティスト|プレイリスト|ライブ|ポッドキャスト|エピソード|ラジオ|song|songs|video|videos|album|albums|single|singles|artist|artists|playlist|playlists|podcast|episode|mix)$/i.test(
    String(txt || '').trim()
  );
}

interface BridgeParsedItem {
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

function bridgeParseMusicListItem(item: any): BridgeParsedItem | null {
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
    const nb = r?.navigationEndpoint?.browseEndpoint;
    if (nb?.browseId) {
      if (nb.browseId.startsWith('UC') && !artistId) {
        artist = txt;
        artistId = nb.browseId;
        continue;
      }
      if ((nb.browseId.startsWith('MPREb_') || nb.browseId.startsWith('OLAK5uy_')) && !album) {
        album = txt;
        albumId = nb.browseId;
        continue;
      }
    }
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(txt)) { duration = txt; continue; }
    const ym = txt.match(/^(\d{4})年?$/);
    if (ym) { year = ym[1]; continue; }
    if (/月間視聴者|チャンネル登録|subscribers|listeners/i.test(txt)) { subscribers = txt; continue; }
    if (/回視聴|再生|views|plays|人が視聴中/i.test(txt)) { views = txt; continue; }
    if (/\d+\s*(?:曲|tracks|songs|videos|本の動画)/i.test(txt)) { itemCount = txt; continue; }
    if (!bridgeIsMetaBadge(txt) && !/^\d+$/.test(txt) && !artist) artist = txt;
  }

  if (!duration && item.fixedColumns?.[0]) {
    duration = bridgeRunsText(item.fixedColumns[0].musicResponsiveListItemFixedColumnRenderer?.text);
  }

  return {
    id,
    videoId,
    browseId,
    title,
    artist: artist || (browseId.startsWith('UC') ? title : ''),
    artistId: artistId || (browseId.startsWith('UC') ? browseId : undefined),
    album,
    albumId: albumId || undefined,
    year,
    subscribers,
    views,
    itemCount,
    duration,
    durationSeconds: bridgeParseDurationSec(duration),
    thumbnail:
      bridgePickBestThumb(item.thumbnail) ||
      (videoId ? `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg` : ''),
  };
}

function bridgeParseMusicCardItem(card: any): BridgeParsedItem | null {
  if (!card) return null;
  const title = bridgeRunsText(card.title).trim();
  const onTap = card.onTap || card.title?.runs?.[0]?.navigationEndpoint || {};
  const videoId: string = onTap.watchEndpoint?.videoId || '';
  const browseId: string =
    onTap.browseEndpoint?.browseId || onTap.watchPlaylistEndpoint?.playlistId || '';
  const id = videoId || browseId;
  if (!id || !title) return null;

  let artist = '';
  let artistId = '';
  let duration = '';
  let year = '';
  let subscribers = '';
  let views = '';

  for (const r of card.subtitle?.runs || []) {
    const txt = String(r?.text || '').trim();
    if (!txt || txt === '•' || txt === '・') continue;
    const nb = r?.navigationEndpoint?.browseEndpoint;
    if (nb?.browseId?.startsWith('UC')) {
      artist = txt;
      artistId = nb.browseId;
      continue;
    }
    if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(txt)) { duration = txt; continue; }
    const ym = txt.match(/^(\d{4})年?$/);
    if (ym) { year = ym[1]; continue; }
    if (/月間視聴者|チャンネル登録|subscribers|listeners/i.test(txt)) { subscribers = txt; continue; }
    if (/回視聴|再生|views|plays/i.test(txt)) { views = txt; continue; }
    if (!bridgeIsMetaBadge(txt) && !/^\d+$/.test(txt) && !artist) artist = txt;
  }

  return {
    id,
    videoId,
    browseId,
    title,
    artist: artist || (browseId.startsWith('UC') ? title : ''),
    artistId: artistId || (browseId.startsWith('UC') ? browseId : undefined),
    album: '',
    year,
    subscribers,
    views,
    itemCount: '',
    duration,
    durationSeconds: bridgeParseDurationSec(duration),
    thumbnail:
      bridgePickBestThumb(card.thumbnail) ||
      (videoId ? `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg` : ''),
  };
}

function bridgeMatchesType(item: BridgeParsedItem, filterType: string): boolean {
  if (!item?.id) return false;
  const bId = item.browseId || '';
  if (filterType === 'artist') return bId.startsWith('UC');
  if (filterType === 'album') return bId.startsWith('MPREb_') || bId.startsWith('OLAK5uy_');
  if (filterType === 'playlist') {
    return bId.startsWith('VL') || bId.startsWith('PL') || bId.startsWith('RD');
  }
  if (filterType === 'song' || filterType === 'video') return Boolean(item.videoId);
  return true;
}

async function bridgeSearchSingleType(
  query: string,
  searchType: 'song' | 'video' | 'album' | 'artist' | 'playlist',
  gl: string
): Promise<BridgeParsedItem[]> {
  const locale = bridgeRegionLocale(gl);
  const out: BridgeParsedItem[] = [];
  const seen = new Set<string>();

  const postSearch = async (params?: string): Promise<any> => {
    const body = {
      context: {
        client: {
          clientName: 'WEB_REMIX',
          clientVersion: '1.20261208.11.00',
          hl: locale.hl,
          gl: locale.gl,
        },
      },
      query,
      ...(params ? { params } : {}),
    };
    for (const base of YT_API_BASES) {
      try {
        const res = await bridgeFetch(`${base}/search?prettyPrint=false`, {
          method: 'POST',
          body,
          timeoutMs: 8500,
        });
        if (res.json && !res.json.error) return res.json;
      } catch {}
    }
    return null;
  };

  const collect = (data: any) => {
    if (!data) return;
    for (const card of bridgeFindRenderers(data, 'musicCardShelfRenderer')) {
      const p = bridgeParseMusicCardItem(card);
      if (p && p.id && !seen.has(p.id) && bridgeMatchesType(p, searchType)) {
        seen.add(p.id);
        out.push(p);
      }
    }
    for (const it of bridgeFindRenderers(data, 'musicResponsiveListItemRenderer')) {
      const p = bridgeParseMusicListItem(it);
      if (p && p.id && !seen.has(p.id) && bridgeMatchesType(p, searchType)) {
        seen.add(p.id);
        out.push(p);
      }
    }
  };

  collect(await postSearch(BRIDGE_SEARCH_PARAMS[searchType]));
  if (out.length === 0) {
    collect(await postSearch());
  }
  return out;
}

function bridgeFormatSearchItem(
  item: BridgeParsedItem,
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
      name: item.title || item.artist,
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
      author: item.artist || '',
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

export async function clientSearchYtMusicViaBridge(
  query: string,
  type: 'all' | 'song' | 'video' | 'album' | 'artist' | 'playlist' | 'unofficial' = 'all',
  gl = 'JP'
): Promise<any | null> {
  if (typeof window === 'undefined' || !query.trim()) return null;
  try {
    if (type === 'unofficial') {
      const hasTag = /(歌ってみた|cover|カバー|live|ライブ|弾き語り|remix|acoustic|session|karaoke|arrange)/i.test(query);
      const unofficialQ = hasTag ? query : `${query} 歌ってみた OR ライブ OR cover`;
      const [v1, v2] = await Promise.all([
        bridgeSearchSingleType(unofficialQ, 'video', gl),
        bridgeSearchSingleType(`${query} live cover acoustic`, 'video', gl),
      ]);
      const seen = new Set<string>();
      const results: any[] = [];
      for (const item of [...v1, ...v2]) {
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        const lowerT = item.title.toLowerCase();
        const unofficialKind = /live|ライブ|武道館|arena|dome|tour|fes/.test(lowerT)
          ? 'ライブ音源'
          : /弾き語り|acoustic|piano/.test(lowerT)
          ? '弾き語り・アコースティック'
          : /remix|mashup|arrange|アレンジ/.test(lowerT)
          ? 'リミックス・アレンジ'
          : '歌ってみた・カバー';
        results.push({
          type: 'video',
          id: item.id,
          title: item.title,
          artist: item.artist,
          views: item.views || '',
          duration: item.duration || '',
          durationSeconds: item.durationSeconds || 0,
          thumbnail: item.thumbnail,
          isUnofficial: true,
          unofficialKind,
        });
        if (results.length >= 25) break;
      }
      return results.length > 0 ? { results, type: 'unofficial', region: gl } : null;
    }

    if (type === 'all') {
      const [songsRaw, artistsRaw, albumsRaw, playlistsRaw, videosRaw] = await Promise.all([
        bridgeSearchSingleType(query, 'song', gl),
        bridgeSearchSingleType(query, 'artist', gl),
        bridgeSearchSingleType(query, 'album', gl),
        bridgeSearchSingleType(query, 'playlist', gl),
        bridgeSearchSingleType(query, 'video', gl),
      ]);
      const songs = songsRaw.slice(0, 10).map((it) => bridgeFormatSearchItem(it, 'song'));
      const artists = artistsRaw.slice(0, 6).map((it) => bridgeFormatSearchItem(it, 'artist'));
      const albums = albumsRaw.slice(0, 6).map((it) => bridgeFormatSearchItem(it, 'album'));
      const playlists = playlistsRaw.slice(0, 6).map((it) => bridgeFormatSearchItem(it, 'playlist'));
      const videos = videosRaw.slice(0, 6).map((it) => bridgeFormatSearchItem(it, 'video'));
      const total = songs.length + artists.length + albums.length + playlists.length + videos.length;
      return total > 0 ? { songs, artists, albums, playlists, videos, region: gl } : null;
    }

    const items = await bridgeSearchSingleType(query, type, gl);
    const results = items.map((it) => bridgeFormatSearchItem(it, type));
    return results.length > 0 ? { results, type, region: gl } : null;
  } catch {
    return null;
  }
}

