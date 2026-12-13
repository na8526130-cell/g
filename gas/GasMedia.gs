/**
 * Kaito Music GAS - Audio Stream Proxy, Freemake Download/Probe & Shared Offline Storage
 */

var ZM_SO_CHUNK_CACHE_BYTES = 60000;
var ZM_SO_UPLOAD_BYTES = 2 * 1024 * 1024;
var ZM_SO_MAX_GAS_BYTES = 18 * 1024 * 1024;

var FREEMAKE_FORMATS_GAS = [
  { id: 'mp3_320', label: 'MP3 最高音質 (320kbps)', ext: 'mp3', mimeType: 'audio/mpeg', isVideo: false, bitrateLabel: '320 kbps' },
  { id: 'mp3_192', label: 'MP3 標準高音質 (192kbps)', ext: 'mp3', mimeType: 'audio/mpeg', isVideo: false, bitrateLabel: '192 kbps' },
  { id: 'mp3_128', label: 'MP3 軽量 (128kbps)', ext: 'mp3', mimeType: 'audio/mpeg', isVideo: false, bitrateLabel: '128 kbps' },
  { id: 'm4a_256', label: 'M4A / AAC 高音質 (256kbps)', ext: 'm4a', mimeType: 'audio/mp4', isVideo: false, bitrateLabel: '256 kbps' },
  { id: 'flac', label: 'FLAC ロスレス (Lossless)', ext: 'flac', mimeType: 'audio/flac', isVideo: false, bitrateLabel: 'Lossless' },
  { id: 'wav', label: 'WAV 非圧縮 (16-bit PCM)', ext: 'wav', mimeType: 'audio/wav', isVideo: false, bitrateLabel: '1411 kbps' },
  { id: 'ogg', label: 'OGG Vorbis (高効率)', ext: 'ogg', mimeType: 'audio/ogg', isVideo: false, bitrateLabel: '~192 kbps' },
  { id: 'mp4', label: 'MP4 動画 / MV (汎用高画質)', ext: 'mp4', mimeType: 'video/mp4', isVideo: true, bitrateLabel: 'H.264 + AAC' },
  { id: 'mkv', label: 'MKV 動画 (Matroska HD)', ext: 'mkv', mimeType: 'video/x-matroska', isVideo: true, bitrateLabel: 'H.264 + AAC' },
  { id: 'avi', label: 'AVI 動画 (互換フォーマット)', ext: 'avi', mimeType: 'video/x-msvideo', isVideo: true, bitrateLabel: 'MPEG-4 + MP3' },
  { id: 'webm', label: 'WEBM 動画 (VP9 / Opus)', ext: 'webm', mimeType: 'video/webm', isVideo: true, bitrateLabel: 'VP9 + Opus' }
];

var FREEMAKE_SITES_GAS = [
  { id: 'youtube-direct', name: 'YouTube Direct', category: 'youtube-mirror', supportsVideo: true, badge: 'InnerTube', description: 'YouTube 公式マルチクライアント直接抽出' },
  { id: 'piped', name: 'Piped Network', category: 'youtube-mirror', supportsVideo: true, badge: 'Mirror Pool', description: '公開 Piped API ノード群からのミラー取得' },
  { id: 'invidious', name: 'Invidious Mirrors', category: 'youtube-mirror', supportsVideo: true, badge: 'Mirror Pool', description: '公開 Invidious ミラー経由の取得' }
];

var PIPED_NODES_GAS = ['https://pipedapi.kavin.rocks', 'https://pipedapi.adminforge.de', 'https://api.piped.private.coffee'];
var INVIDIOUS_NODES_GAS = ['https://inv.nadeko.net', 'https://invidious.nerdvpn.de', 'https://yewtu.be'];

function parseCodecFromMimeGas(mime) {
  var l = String(mime || '').toLowerCase();
  if (l.indexOf('opus') !== -1) return 'Opus';
  if (l.indexOf('flac') !== -1) return 'FLAC';
  if (l.indexOf('mp4a') !== -1 || l.indexOf('aac') !== -1) return 'AAC';
  if (l.indexOf('vorbis') !== -1) return 'Vorbis';
  if (l.indexOf('mp3') !== -1 || l.indexOf('mpeg') !== -1) return 'MP3';
  return 'Audio';
}

var YT_PLAYER_BASES_GAS = [
  'https://www.googleapis.com/youtubei/v1',
  'https://youtubei.googleapis.com/youtubei/v1',
  'https://www.youtube.com/youtubei/v1'
];

function probeMediaUrlGas(url, headers) {
  try {
    var h = Object.assign({}, headers || {}, { Range: 'bytes=0-1023' });
    var resp = UrlFetchApp.fetch(url, { headers: h, muteHttpExceptions: true });
    var st = resp.getResponseCode();
    if (st < 400) {
      var rh = resp.getAllHeaders();
      var cr = getHeaderCI(rh, 'content-range');
      var m = cr.match(/\/(\d+)/);
      var total = m ? Number(m[1]) : (Number(getHeaderCI(rh, 'content-length')) || 0);
      return { ok: true, status: st, totalSize: total, contentType: getHeaderCI(rh, 'content-type') || 'audio/mp4' };
    }
  } catch (e) {}

  if (String(url || '').indexOf('range=') === -1) {
    try {
      var rangeUrl = url + (url.indexOf('?') !== -1 ? '&' : '?') + 'range=0-1023';
      var qr = UrlFetchApp.fetch(rangeUrl, { headers: headers || {}, muteHttpExceptions: true });
      var qst = qr.getResponseCode();
      if (qst < 400) {
        var qrh = qr.getAllHeaders();
        var clenM = String(url).match(/[?&]clen=(\d+)/);
        return { ok: true, status: qst, totalSize: clenM ? Number(clenM[1]) : 0, contentType: getHeaderCI(qrh, 'content-type') || 'audio/mp4' };
      }
    } catch (e2) {}
  }
  return { ok: false, status: 0, totalSize: 0, contentType: '' };
}

function selectFormatsByQualityGas(formats, quality) {
  var audioOnly = (formats || []).filter(function(f) {
    var m = String((f && (f.mimeType || f.mime_type)) || '').toLowerCase();
    return f && typeof f.url === 'string' && f.url.length > 0 && m.indexOf('audio/') === 0;
  });
  if (quality === 'low') return audioOnly.slice().sort(function(a, b) { return (Number(a.bitrate) || 0) - (Number(b.bitrate) || 0); });
  if (quality === 'normal') {
    return audioOnly.slice().sort(function(a, b) {
      return Math.abs((Number(a.bitrate) || 128000) - 140000) - Math.abs((Number(b.bitrate) || 128000) - 140000);
    });
  }
  return audioOnly.slice().sort(function(a, b) {
    var diff = (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0);
    if (Math.abs(diff) > 25000) return diff;
    return (String(a.mimeType || '').indexOf('mp4') !== -1 ? 0 : 1) - (String(b.mimeType || '').indexOf('mp4') !== -1 ? 0 : 1);
  });
}

function ytPlayerPostGas(endpoint, clientCfg, extraPayload, skipVisitor) {
  var cObj = Object.assign({}, clientCfg.client);
  var vdKey = 'gas_yt_vd_' + clientCfg.name;
  if (!skipVisitor) {
    var cachedVd = kvGet(vdKey);
    if (cachedVd && !cObj.visitorData) cObj.visitorData = cachedVd;
  }
  var pBody = Object.assign({ context: { client: cObj } }, extraPayload || {});
  if (clientCfg.thirdParty) pBody.context.thirdParty = clientCfg.thirdParty;

  for (var b = 0; b < YT_PLAYER_BASES_GAS.length; b++) {
    try {
      var resp = UrlFetchApp.fetch(YT_PLAYER_BASES_GAS[b] + '/' + endpoint + '?prettyPrint=false', {
        method: 'post',
        contentType: 'application/json',
        headers: { 'User-Agent': clientCfg.ua },
        payload: JSON.stringify(pBody),
        muteHttpExceptions: true
      });
      if (resp.getResponseCode() >= 400) continue;
      var parsed = JSON.parse(resp.getContentText() || '{}');
      var vd = parsed && parsed.responseContext && parsed.responseContext.visitorData;
      if (vd && typeof vd === 'string') kvSet(vdKey, vd, 1800);
      return parsed;
    } catch (e) {}
  }
  return null;
}

function resolveStreamGas(videoId, wantVideo, quality, maxHeight) {
  var qNorm = (quality === 'low' || quality === 'normal') ? quality : 'best';
  var ck = 'gas_stream_v2_' + videoId + '_' + (wantVideo ? 'v' + (maxHeight || 0) : qNorm);
  var cached = kvGet(ck);
  if (cached && cached.url) return cached;

  var clients = [
    { name: 'ANDROID_VR', needsVisitor: true, client: { clientName: 'ANDROID_VR', clientVersion: '1.60.19', deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32, osName: 'Android', osVersion: '12L', hl: 'ja', gl: 'JP' }, ua: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip' },
    { name: 'ANDROID', client: { clientName: 'ANDROID', clientVersion: '20.03.35', androidSdkVersion: 34, osName: 'Android', osVersion: '14', hl: 'ja', gl: 'JP' }, ua: 'com.google.android.youtube/20.03.35 (Linux; U; Android 14) gzip' },
    { name: 'ANDROID_VR_ALT', needsVisitor: true, client: { clientName: 'ANDROID_VR', clientVersion: '1.56.21', deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32, osName: 'Android', osVersion: '12L', hl: 'ja', gl: 'JP' }, ua: 'com.google.android.apps.youtube.vr.oculus/1.56.21 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip' },
    { name: 'IOS', client: { clientName: 'IOS', clientVersion: '20.03.02', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.2.1.22C161', hl: 'ja', gl: 'JP' }, ua: 'com.google.ios.youtube/20.03.02 (iPhone16,2; U; CPU iOS 18_2_1 like Mac OS X;)' },
    { name: 'VISIONOS', needsVisitor: true, client: { clientName: 'VISIONOS', clientVersion: '1.02', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1', osName: 'visionOS', osVersion: '26.5.23O471', hl: 'ja', gl: 'JP' }, ua: GAS_BROWSER_UA },
    { name: 'ANDROID_SDKLESS', client: { clientName: 'ANDROID', clientVersion: '20.10.38', osName: 'Android', osVersion: '15', hl: 'ja', gl: 'JP' }, ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 15) gzip' },
    { name: 'IOS_ALT', client: { clientName: 'IOS', clientVersion: '20.11.6', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82', hl: 'ja', gl: 'JP' }, ua: 'com.google.ios.youtube/20.11.6 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)' },
    { name: 'TVHTML5', client: { clientName: 'TVHTML5', clientVersion: '7.20260707.07.00', platform: 'TV', hl: 'ja', gl: 'JP' }, playbackContext: { contentPlaybackContext: { signatureTimestamp: 20795 } }, ua: GAS_BROWSER_UA },
    { name: 'TV_EMBEDDED', client: { clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0', hl: 'ja', gl: 'JP' }, thirdParty: { embedUrl: 'https://www.youtube.com/watch?v=' + videoId }, ua: GAS_BROWSER_UA }
  ];

  for (var i = 0; i < clients.length; i++) {
    var c = clients[i];
    try {
      if (c.needsVisitor && !kvGet('gas_yt_vd_' + c.name)) {
        ytPlayerPostGas('visitor_id', c, {}, true);
      }
      var pExtra = { videoId: videoId, contentCheckOk: true, racyCheckOk: true };
      if (c.playbackContext) pExtra.playbackContext = c.playbackContext;
      var json = ytPlayerPostGas('player', c, pExtra, false);
      var stPlay = (json && json.playabilityStatus && json.playabilityStatus.status) || 'NO_STATUS';
      if (stPlay === 'LOGIN_REQUIRED' || stPlay === 'UNPLAYABLE') {
        var vRes = ytPlayerPostGas('visitor_id', c, {}, true);
        if (vRes && vRes.responseContext && vRes.responseContext.visitorData) {
          json = ytPlayerPostGas('player', c, pExtra, false);
        }
      }
      if (!json) continue;
      var sd = json.streamingData || {};
      var streamHdr = { 'User-Agent': c.ua };
      var cands = [];
      if (wantVideo) {
        var combined = (sd.formats || []).filter(function(f) { return f && f.url; });
        combined.sort(function(a, b) {
          var ha = Number(a.height) || 360;
          var hb = Number(b.height) || 360;
          if (maxHeight > 0) {
            var aOk = ha <= maxHeight ? 1 : 0;
            var bOk = hb <= maxHeight ? 1 : 0;
            if (aOk !== bOk) return bOk - aOk;
          }
          return hb - ha;
        });
        cands = combined;
      } else {
        cands = selectFormatsByQualityGas(sd.adaptiveFormats || [], qNorm);
        if (!cands.length && Array.isArray(sd.formats)) {
          cands = sd.formats.filter(function(f) { return f && f.url; });
        }
      }
      for (var k = 0; k < Math.min(3, cands.length); k++) {
        var fmt = cands[k];
        if (!fmt || !fmt.url) continue;
        var probe = probeMediaUrlGas(fmt.url, streamHdr);
        if (probe.ok) {
          var mime = String(fmt.mimeType || probe.contentType || (wantVideo ? 'video/mp4' : 'audio/mp4')).split(';')[0];
          var resObj = {
            url: fmt.url,
            headers: streamHdr,
            mimeType: mime,
            codec: parseCodecFromMimeGas(mime),
            bitrateKbps: Math.round((Number(fmt.bitrate) || 128000) / 1000),
            sampleRateHz: Number(fmt.audioSampleRate) || 48000,
            contentLength: Number(fmt.contentLength) || probe.totalSize || 0,
            sourceLabel: 'YouTube Direct (' + c.name + ')'
          };
          kvSet(ck, resObj, 1200);
          return resObj;
        }
      }
    } catch (e) {}
  }

  for (var p = 0; p < PIPED_NODES_GAS.length; p++) {
    var pd = gasFetchJson(PIPED_NODES_GAS[p] + '/streams/' + encodeURIComponent(videoId), { headers: { 'User-Agent': GAS_BROWSER_UA } });
    var listP = wantVideo ? (pd && pd.videoStreams) : (pd && pd.audioStreams);
    if (Array.isArray(listP)) {
      var pickP = listP.filter(function(s) { return s && s.url && (!wantVideo || !s.videoOnly); }).sort(function(a, b) { return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0); })[0];
      if (pickP && probeMediaUrlGas(pickP.url, { 'User-Agent': GAS_BROWSER_UA }).ok) {
        var pRes = { url: pickP.url, headers: { 'User-Agent': GAS_BROWSER_UA }, mimeType: pickP.mimeType || (wantVideo ? 'video/mp4' : 'audio/mp4'), codec: 'AAC/Opus', bitrateKbps: 160, sampleRateHz: 48000, contentLength: 0, sourceLabel: 'Piped Mirror' };
        kvSet(ck, pRes, 900);
        return pRes;
      }
    }
  }

  for (var iv = 0; iv < INVIDIOUS_NODES_GAS.length; iv++) {
    var idata = gasFetchJson(INVIDIOUS_NODES_GAS[iv] + '/api/v1/videos/' + encodeURIComponent(videoId), { headers: { 'User-Agent': GAS_BROWSER_UA } });
    var listI = wantVideo ? (idata && idata.formatStreams) : (idata && idata.adaptiveFormats);
    if (Array.isArray(listI)) {
      var pickI = listI.filter(function(s) { return s && s.url && (wantVideo || String(s.type || '').indexOf('audio/') === 0); })[0];
      if (pickI && probeMediaUrlGas(pickI.url, { 'User-Agent': GAS_BROWSER_UA }).ok) {
        var iRes = { url: pickI.url, headers: { 'User-Agent': GAS_BROWSER_UA }, mimeType: String(pickI.type || (wantVideo ? 'video/mp4' : 'audio/mp4')).split(';')[0], codec: 'AAC/Opus', bitrateKbps: 160, sampleRateHz: 48000, contentLength: 0, sourceLabel: 'Invidious Mirror' };
        kvSet(ck, iRes, 900);
        return iRes;
      }
    }
  }
  return null;
}

function extractYtVideoIdGas(raw) {
  var s = String(raw || '').trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  var m = s.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : '';
}

function getSoXorKeyBytesGas() {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'zero-music-shared-offline-xor-obfuscation-key-v1', Utilities.Charset.UTF_8);
}

function xorSoBytesGas(bytes, startOffset) {
  var key = getSoXorKeyBytesGas();
  var keyLen = key.length;
  var out = new Array(bytes.length);
  for (var i = 0; i < bytes.length; i++) {
    var u = (bytes[i] & 0xff) ^ (key[(startOffset + i) % keyLen] & 0xff);
    out[i] = u > 127 ? u - 256 : u;
  }
  return out;
}

function storeSoBytesInCacheGas(trackId, obfBytes) {
  var cache = CacheService.getScriptCache();
  var count = Math.ceil(obfBytes.length / ZM_SO_CHUNK_CACHE_BYTES);
  var toPut = {};
  for (var i = 0; i < count; i++) {
    var slice = obfBytes.slice(i * ZM_SO_CHUNK_CACHE_BYTES, Math.min(obfBytes.length, (i + 1) * ZM_SO_CHUNK_CACHE_BYTES));
    toPut['ZM_SO_' + trackId + '_' + i] = Utilities.base64Encode(slice);
  }
  cache.putAll(toPut, 21600);
  return count;
}

function readSoBytesFromCacheGas(item) {
  var cache = CacheService.getScriptCache();
  var count = item.cacheChunkCount || 0;
  if (!count) return null;
  var keys = [];
  for (var i = 0; i < count; i++) keys.push('ZM_SO_' + item.id + '_' + i);
  var got = cache.getAll(keys);
  var all = [];
  for (var j = 0; j < keys.length; j++) {
    if (!got[keys[j]]) return null;
    var dec = Utilities.base64Decode(got[keys[j]]);
    for (var k = 0; k < dec.length; k++) all.push(dec[k]);
  }
  return item.isObfuscated ? xorSoBytesGas(all, 0) : all;
}

function resolveSoExtGas(filename, mime) {
  var m = String(filename || '').toLowerCase().match(/(\.[a-z0-9]{2,5})$/);
  var ext = m ? m[1] : '';
  var mimeMap = {
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.m4a': 'audio/mp4',
    '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/opus', '.webm': 'audio/webm',
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo'
  };
  if (mimeMap[ext]) return { ext: ext, mimeType: mimeMap[ext] };
  var lm = String(mime || '').toLowerCase();
  if (lm.indexOf('mp4') !== -1 || lm.indexOf('m4a') !== -1) return lm.indexOf('video/') === 0 ? { ext: '.mp4', mimeType: 'video/mp4' } : { ext: '.m4a', mimeType: 'audio/mp4' };
  if (lm.indexOf('wav') !== -1) return { ext: '.wav', mimeType: 'audio/wav' };
  if (lm.indexOf('flac') !== -1) return { ext: '.flac', mimeType: 'audio/flac' };
  if (lm.indexOf('ogg') !== -1) return { ext: '.ogg', mimeType: 'audio/ogg' };
  if (lm.indexOf('webm') !== -1) return { ext: '.webm', mimeType: 'audio/webm' };
  return { ext: '.mp3', mimeType: 'audio/mpeg' };
}

function buildSoFallbackSvg() {
  return '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#059669"/><stop offset="100%" stop-color="#0f172a"/></linearGradient></defs><rect width="512" height="512" rx="64" fill="url(#g)"/><circle cx="256" cy="256" r="124" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="18"/><path d="M298 156v146a44 44 0 1 1-24-39V194l92-22v106a44 44 0 1 1-24-39v-95z" fill="#ffffff"/></svg>';
}

function dispatchMediaRoute(method, path, query, body, rawBodyStr, reqHeaders) {
  // 1. Direct Audio Stream
  if (path === '/api/music/audio-stream/capability' && method === 'GET') {
    var capCached = kvGet('audio_stream_cap_gas_v1');
    if (capCached) return jsonResponse(capCached);
    var p = resolveStreamGas('dQw4w9WgXcQ', false, 'high', 0);
    var cRes = p ? { available: true } : { available: false, reason: 'UNAVAILABLE' };
    kvSet('audio_stream_cap_gas_v1', cRes, p ? 600 : 180);
    return jsonResponse(cRes);
  }

  if (path.indexOf('/api/music/audio-stream/info/') === 0 && method === 'GET') {
    var vidInfo = path.replace('/api/music/audio-stream/info/', '').trim();
    if (!/^[a-zA-Z0-9_-]{11}$/.test(vidInfo)) return jsonResponse({ error: 'Invalid videoId' }, 400);
    var rInfo = resolveStreamGas(vidInfo, false, String(query.quality || 'high'), 0);
    if (!rInfo) return jsonResponse({ available: false, error: 'Direct audio stream unavailable' }, 404);
    return jsonResponse({ available: true, codec: rInfo.codec, bitrateKbps: rInfo.bitrateKbps, sampleRateHz: rInfo.sampleRateHz, mimeType: rInfo.mimeType, sourceLabel: rInfo.sourceLabel, contentLength: rInfo.contentLength });
  }

  if (path.indexOf('/api/music/audio-stream/') === 0 && method === 'GET') {
    var vidStr = path.replace('/api/music/audio-stream/', '').trim();
    var qStr = String(query.quality || 'high').trim();
    if (!/^[a-zA-Z0-9_-]{11}$/.test(vidStr)) return jsonResponse({ error: 'Invalid videoId' }, 400);
    var rStr = resolveStreamGas(vidStr, false, qStr, 0);
    if (!rStr) return jsonResponse({ error: 'Audio stream unavailable' }, 404);
    var upHdr = Object.assign({}, rStr.headers);
    var rng = getHeaderCI(reqHeaders, 'range');
    if (rng) upHdr.Range = rng;
    var aResp = UrlFetchApp.fetch(rStr.url, { headers: upHdr, muteHttpExceptions: true });
    var stCode = aResp.getResponseCode();
    if (stCode >= 400) return jsonResponse({ error: 'Upstream audio status ' + stCode }, 502);
    var rh = aResp.getAllHeaders();
    return binaryResponse(aResp.getBlob().getBytes(), getHeaderCI(rh, 'content-type') || rStr.mimeType, stCode === 206 ? 206 : 200, {
      'Accept-Ranges': 'bytes',
      'Content-Range': getHeaderCI(rh, 'content-range') || '',
      'X-Audio-Codec': rStr.codec,
      'X-Audio-Bitrate': String(rStr.bitrateKbps),
      'X-Sample-Rate': String(rStr.sampleRateHz),
      'X-Quality-Mode': qStr
    });
  }

  // 2. Freemake Engine
  if (path === '/api/freemake/formats' && method === 'GET') {
    return jsonResponse({
      engine: 'Freemake Audio & Video Engine (Direct Stream Mode)',
      ffmpegAvailable: false,
      ffmpegVersion: null,
      isVercel: true,
      downloadSites: FREEMAKE_SITES_GAS,
      formats: FREEMAKE_FORMATS_GAS
    });
  }

  if (path === '/api/freemake/probe' && method === 'GET') {
    var rawInp = String(query.videoId || query.url || '').trim();
    var vId = extractYtVideoIdGas(rawInp);
    var rTitle = String(query.title || '').trim();
    var rArtist = String(query.artist || '').trim();
    var rDurSec = Number(query.durationSeconds) || 0;
    if (!vId && rTitle) {
      var srHit = searchYouTubeMusic((rTitle + ' ' + rArtist).trim(), 'song')[0];
      if (srHit && srHit.id) vId = srHit.id;
    }
    var thumbUrl = vId ? ('https://i.ytimg.com/vi/' + vId + '/maxresdefault.jpg') : '';
    if (vId && !rTitle) {
      try {
        var vd = (ytWebPost('player', { videoId: vId }).videoDetails) || {};
        rTitle = vd.title || vId;
        rArtist = normalizeArtistName(vd.author || '');
        rDurSec = parseInt(vd.lengthSeconds || '0', 10) || rDurSec;
      } catch (e) {}
    }
    return jsonResponse({
      videoId: vId || null,
      resolvedSiteName: vId ? 'YouTube' : null,
      resolvedUrl: vId ? ('https://www.youtube.com/watch?v=' + vId) : null,
      resolvedArtist: rArtist || null,
      thumbnailUrl: thumbUrl || null,
      album: null,
      playlistId: null,
      playlistTitle: null,
      playlistItems: [],
      fullTrackAvailable: Boolean(vId),
      fullTrackSource: vId ? 'YouTube Direct (GAS)' : null,
      fullTrackTitle: rTitle || null,
      fullTrackDurationSec: rDurSec || null,
      matchedSites: vId ? [{ siteId: 'youtube-direct', siteName: 'YouTube Direct', title: rTitle || vId, durationSec: rDurSec || 0, score: 150 }] : [],
      officialPreviewAvailable: false,
      officialPreviewSource: null,
      hasServerCookie: false,
      hasCobaltServer: false
    });
  }

  if (path === '/api/freemake/artwork' && method === 'GET') {
    var artUrl = String(query.url || '').trim();
    if (!artUrl) return jsonResponse({ error: 'Missing url parameter' }, 400);
    try {
      var safeArt = assertSafePublicHttpUrl(artUrl);
      var ar = UrlFetchApp.fetch(safeArt.href, { headers: { 'User-Agent': GAS_BROWSER_UA }, muteHttpExceptions: true });
      if (ar.getResponseCode() >= 400) return jsonResponse({ error: 'Artwork image unavailable' }, 404);
      var blob = ar.getBlob();
      return binaryResponse(blob.getBytes(), blob.getContentType() || 'image/jpeg', 200, { 'X-Artwork-Source-Url': safeArt.href });
    } catch (e) {
      return jsonResponse({ error: e.message || 'Invalid artwork URL' }, 400);
    }
  }

  if (path === '/api/freemake/download/start' && method === 'POST') {
    return jsonResponse({ jobId: 'fm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), isVercel: true }, 202);
  }
  if (path.indexOf('/api/freemake/jobs/') === 0) {
    if (method === 'DELETE') return jsonResponse({ success: true });
    return jsonResponse({ error: 'GAS環境ではダイレクトダウンロードを使用します' }, 404);
  }

  if (path === '/api/freemake/download' && method === 'POST') {
    var fmtId = String(body.format || 'm4a_256');
    var fmtSpec = FREEMAKE_FORMATS_GAS.find(function(f) { return f.id === fmtId; }) || FREEMAKE_FORMATS_GAS[3];
    var dlVid = extractYtVideoIdGas(body.videoId || body.url || '');
    var dlTitle = String(body.title || '').trim();
    var dlArtist = String(body.artist || '').trim();
    if (!dlVid && dlTitle) {
      var dlHit = searchYouTubeMusic((dlTitle + ' ' + dlArtist).trim(), fmtSpec.isVideo ? 'video' : 'song')[0];
      if (dlHit && dlHit.id) dlVid = dlHit.id;
    }
    if (!dlVid) return jsonResponse({ error: '有効な動画IDまたは曲名を指定してください' }, 400);
    var qParam = body.quality || body.videoQuality;
    var maxH = qParam === '2160' ? 2160 : qParam === '1080' ? 1080 : qParam === '720' ? 720 : qParam === '480' ? 480 : qParam === '360' ? 360 : 0;
    var dlStream = resolveStreamGas(dlVid, fmtSpec.isVideo, 'high', maxH);
    if (!dlStream) return jsonResponse({ error: 'ストリームを取得できませんでした' }, 502);
    var fileResp = UrlFetchApp.fetch(dlStream.url, { headers: dlStream.headers, muteHttpExceptions: true });
    if (fileResp.getResponseCode() >= 400) return jsonResponse({ error: '音源データの取得に失敗しました (HTTP ' + fileResp.getResponseCode() + ')' }, 502);
    var rawBytes = fileResp.getBlob().getBytes();
    var outExt = dlStream.mimeType.indexOf('mp4') !== -1 ? (fmtSpec.isVideo ? 'mp4' : 'm4a') : (dlStream.mimeType.indexOf('webm') !== -1 ? 'webm' : fmtSpec.ext);
    var cleanBase = ((dlArtist ? dlArtist + ' - ' : '') + (dlTitle || dlVid)).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 100) || dlVid;
    var outName = cleanBase + '_freemake.' + outExt;
    var asciiFb = outName.replace(/[^\x20-\x7e]/g, '_') || ('track.' + outExt);
    return binaryResponse(rawBytes, dlStream.mimeType, 200, {
      'Content-Disposition': 'attachment; filename="' + asciiFb + '"; filename*=UTF-8\'\'' + encodeURIComponent(outName),
      'X-Freemake-Source-Kind': 'youtube-direct',
      'X-Freemake-Source-Label': encodeURIComponent(dlStream.sourceLabel),
      'X-Freemake-Duration-Sec': String(Number(body.durationSeconds) || 0),
      'X-Freemake-Passthrough': '1'
    });
  }

  if (path === '/api/freemake/convert-upload' && method === 'POST') {
    return jsonResponse({ error: '現在のサーバー環境 (GAS等) にはFFmpegが搭載されていないため、ファイル形式変換は利用できません。「楽曲ダウンロード」タブのダイレクト取得をご利用ください。' }, 501);
  }

  // 3. Shared Offline Catalog
  if (path === '/api/shared-offline' && method === 'GET') {
    var stList = loadState();
    var metas = Array.isArray(stList.sharedOfflineMeta) ? stList.sharedOfflineMeta : [];
    var totalBytes = metas.reduce(function(s, t) { return s + (t.fileSize || 0); }, 0);
    return jsonResponse({
      tracks: metas,
      totalCount: metas.length,
      totalBytes: totalBytes,
      deletedIds: Array.isArray(stList.sharedOfflineDeletedIds) ? stList.sharedOfflineDeletedIds : [],
      runtime: 'gas-apps-script',
      ephemeralStorage: false,
      maxDirectUploadBytes: 3670016
    });
  }

  if (path === '/api/shared-offline/upload' && method === 'POST') {
    var stUp = loadState();
    if (stUp.siteSettings && stUp.siteSettings.sharedOfflineUploadEnabled === false) {
      return jsonResponse({ error: '現在、管理者により共有オフラインへの新規アップロードが一時停止されています' }, 403);
    }
    var bytesUp = decodeGasBodyBytes(rawBodyStr);
    if (!bytesUp || bytesUp.length < 32) return jsonResponse({ error: 'アップロードされた音声ファイルが空です' }, 400);
    if (bytesUp.length > ZM_SO_MAX_GAS_BYTES) return jsonResponse({ error: 'ファイルサイズがGAS上限(18MB)を超えています' }, 413);
    var fnUp = String(query.filename || 'shared_audio.mp3').slice(0, 180);
    var resExt = resolveSoExtGas(fnUp, getHeaderCI(reqHeaders, 'x-file-mime') || query.mime || '');
    var soId = (query.preserveId && /^shared_[a-zA-Z0-9_-]{3,80}$/.test(query.preserveId)) ? query.preserveId : ('shared_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8));
    var obf = xorSoBytesGas(bytesUp, 0);
    var chunkCnt = storeSoBytesInCacheGas(soId, obf);
    var metaUp = {
      id: soId,
      title: String(query.title || fnUp.replace(/\.[^.]+$/, '') || '共有トラック').slice(0, 120),
      artist: String(query.artist || '共有アップロード').slice(0, 120),
      album: String(query.album || 'Shared Offline').slice(0, 120),
      duration: String(query.duration || '0:00'),
      durationSeconds: Number(query.durationSeconds) || 0,
      thumbnail: String(getHeaderCI(reqHeaders, 'x-track-thumbnail') || query.thumbnail || ('/api/shared-offline/cover/' + encodeURIComponent(soId))),
      fileName: fnUp,
      fileExt: resExt.ext,
      mimeType: resExt.mimeType,
      fileSize: bytesUp.length,
      uploadedBy: String(query.uploadedBy || 'ゲスト').slice(0, 80),
      uploadedAt: query.uploadedAt || new Date().toISOString(),
      isObfuscated: true,
      cacheChunkCount: chunkCnt,
      plays: 0
    };
    if (!Array.isArray(stUp.sharedOfflineMeta)) stUp.sharedOfflineMeta = [];
    stUp.sharedOfflineMeta.unshift(metaUp);
    saveState(stUp);
    pushSocketEvent({ all: true }, { type: 'shared_offline:added', track: metaUp });
    return jsonResponse({ success: true, track: metaUp });
  }

  if (path === '/api/shared-offline/upload-begin' && method === 'POST') {
    var stBg = loadState();
    if (stBg.siteSettings && stBg.siteSettings.sharedOfflineUploadEnabled === false) {
      return jsonResponse({ error: '現在、管理者により共有オフラインへの新規アップロードが一時停止されています' }, 403);
    }
    var fsBytes = Number(body.fileSize || 0);
    if (!fsBytes || fsBytes < 32) return jsonResponse({ error: '音声ファイルが空、または小さすぎます' }, 400);
    if (fsBytes > ZM_SO_MAX_GAS_BYTES) return jsonResponse({ error: 'GAS版は18MB以下の音声ファイルに対応しています' }, 400);
    var upId = 'up_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    var cnt = Math.ceil(fsBytes / ZM_SO_UPLOAD_BYTES);
    CacheService.getScriptCache().put('ZM_SO_UP_' + upId, JSON.stringify(Object.assign({}, body, { uploadId: upId, chunkCount: cnt })), 1800);
    return jsonResponse({ success: true, uploadId: upId, chunkSize: ZM_SO_UPLOAD_BYTES, chunkCount: cnt });
  }

  if (path === '/api/shared-offline/upload-chunk' && method === 'POST') {
    var chBytes = decodeGasBodyBytes(rawBodyStr);
    var chId = String(query.uploadId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    var chIdx = parseInt(String(query.chunkIndex || '-1'), 10);
    if (!chId || chIdx < 0 || !chBytes.length) return jsonResponse({ error: '無効なチャンクパラメータです' }, 400);
    var subCount = Math.ceil(chBytes.length / ZM_SO_CHUNK_CACHE_BYTES);
    var putMap = {};
    for (var s = 0; s < subCount; s++) {
      putMap['ZM_SO_CH_' + chId + '_' + chIdx + '_' + s] = Utilities.base64Encode(chBytes.slice(s * ZM_SO_CHUNK_CACHE_BYTES, (s + 1) * ZM_SO_CHUNK_CACHE_BYTES));
    }
    putMap['ZM_SO_CHMETA_' + chId + '_' + chIdx] = String(subCount);
    CacheService.getScriptCache().putAll(putMap, 1800);
    return jsonResponse({ success: true, uploadId: chId, chunkIndex: chIdx, receivedBytes: chBytes.length });
  }

  if (path === '/api/shared-offline/upload-abort' && method === 'POST') return jsonResponse({ success: true });

  if (path === '/api/shared-offline/upload-complete' && method === 'POST') {
    var ucId = String(body.uploadId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    var cacheUc = CacheService.getScriptCache();
    var sessRaw = cacheUc.get('ZM_SO_UP_' + ucId);
    if (!sessRaw) return jsonResponse({ error: 'アップロードセッションが見つかりません' }, 404);
    var sess = JSON.parse(sessRaw);
    var totalChunks = parseInt(String(body.totalChunks || sess.chunkCount || '0'), 10);
    var assembled = [];
    for (var ci = 0; ci < totalChunks; ci++) {
      var scCnt = parseInt(cacheUc.get('ZM_SO_CHMETA_' + ucId + '_' + ci) || '0', 10);
      if (!scCnt) return jsonResponse({ error: '分割データ(' + (ci + 1) + '/' + totalChunks + ')が見つかりません' }, 409);
      for (var si = 0; si < scCnt; si++) {
        var b64 = cacheUc.get('ZM_SO_CH_' + ucId + '_' + ci + '_' + si);
        if (!b64) return jsonResponse({ error: '分割データ(' + (ci + 1) + '/' + totalChunks + ')が不足しています' }, 409);
        var part = Utilities.base64Decode(b64);
        for (var pi = 0; pi < part.length; pi++) assembled.push(part[pi]);
      }
    }
    var finalId = (body.preserveId && /^shared_[a-zA-Z0-9_-]{3,80}$/.test(body.preserveId)) ? body.preserveId : ('shared_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8));
    var fnUc = String(body.filename || sess.filename || 'shared_audio.mp3').slice(0, 180);
    var extUc = resolveSoExtGas(fnUc, body.mimeType || sess.mimeType || '');
    var cacheCntUc = storeSoBytesInCacheGas(finalId, xorSoBytesGas(assembled, 0));
    var stUc = loadState();
    var metaUc = {
      id: finalId, title: String(body.title || sess.title || fnUc.replace(/\.[^.]+$/, '')).slice(0, 120),
      artist: String(body.artist || sess.artist || '共有アップロード').slice(0, 120),
      album: String(body.album || sess.album || 'Shared Offline').slice(0, 120),
      duration: String(body.duration || sess.duration || '0:00'),
      durationSeconds: Number(body.durationSeconds || sess.durationSeconds) || 0,
      thumbnail: String(body.thumbnail || sess.thumbnail || ('/api/shared-offline/cover/' + encodeURIComponent(finalId))),
      fileName: fnUc, fileExt: extUc.ext, mimeType: extUc.mimeType, fileSize: assembled.length,
      uploadedBy: String(body.uploadedBy || sess.uploadedBy || 'ゲスト').slice(0, 80),
      uploadedAt: body.uploadedAt || sess.uploadedAt || new Date().toISOString(),
      isObfuscated: true, cacheChunkCount: cacheCntUc, plays: 0
    };
    if (!Array.isArray(stUc.sharedOfflineMeta)) stUc.sharedOfflineMeta = [];
    stUc.sharedOfflineMeta.unshift(metaUc);
    saveState(stUc);
    pushSocketEvent({ all: true }, { type: 'shared_offline:added', track: metaUc });
    return jsonResponse({ success: true, track: metaUc });
  }

  if (path.indexOf('/api/shared-offline/file/') === 0) {
    var fId = decodeURIComponent(path.replace('/api/shared-offline/file/', '')).trim();
    var stF = loadState();
    var itemF = (stF.sharedOfflineMeta || []).find(function(t) { return t.id === fId; });
    if (!itemF) return jsonResponse({ error: '共有オフライン音源が見つかりません' }, 404);
    var plainBytes = readSoBytesFromCacheGas(itemF);
    if (!plainBytes) return jsonResponse({ error: '音声キャッシュの有効期限が切れました' }, 404);
    var tot = plainBytes.length;
    var rngHeader = getHeaderCI(reqHeaders, 'range');
    if (rngHeader) {
      var rm = rngHeader.replace(/bytes=/, '').split('-');
      var rStart = parseInt(rm[0], 10) || 0;
      var rEnd = rm[1] ? Math.min(tot - 1, parseInt(rm[1], 10)) : (tot - 1);
      return binaryResponse(plainBytes.slice(rStart, rEnd + 1), itemF.mimeType || 'audio/mpeg', 206, {
        'Accept-Ranges': 'bytes', 'Content-Range': 'bytes ' + rStart + '-' + rEnd + '/' + tot, 'Content-Length': String(rEnd - rStart + 1)
      });
    }
    return binaryResponse(plainBytes, itemF.mimeType || 'audio/mpeg', 200, { 'Accept-Ranges': 'bytes', 'Content-Length': String(tot) });
  }

  if (path.indexOf('/api/shared-offline/cover/') === 0 && method === 'GET') {
    var cId = decodeURIComponent(path.replace('/api/shared-offline/cover/', '')).trim();
    var customArt = CacheService.getScriptCache().get('ZM_SO_COV_' + cId);
    if (customArt) {
      var parsedCov = JSON.parse(customArt);
      return binaryResponse(Utilities.base64Decode(parsedCov.b64), parsedCov.mime, 200);
    }
    var itemC = (loadState().sharedOfflineMeta || []).find(function(t) { return t.id === cId; });
    if (itemC && itemC.title) {
      var itArt = gasFetchJson('https://itunes.apple.com/search?term=' + encodeURIComponent(itemC.title + ' ' + (itemC.artist || '')) + '&country=JP&media=music&limit=3', { headers: { 'User-Agent': GAS_BROWSER_UA } });
      var hitArt = (itArt && itArt.results && itArt.results[0] && itArt.results[0].artworkUrl100) || '';
      if (hitArt) {
        try {
          var arResp = UrlFetchApp.fetch(hitArt.replace(/100x100bb/, '600x600bb'), { muteHttpExceptions: true });
          if (arResp.getResponseCode() === 200) return binaryResponse(arResp.getBlob().getBytes(), 'image/jpeg', 200);
        } catch (e) {}
      }
    }
    return textResponse(buildSoFallbackSvg(), 'image/svg+xml', 200);
  }

  var mSoCov = path.match(/^\/api\/shared-offline\/([^/]+)\/cover$/);
  if (mSoCov && method === 'POST') {
    var covId = decodeURIComponent(mSoCov[1]);
    var dm = String(body.thumbnail || '').match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i);
    if (!dm) return jsonResponse({ error: '対応形式の画像 (JPEG / PNG) を指定してください' }, 400);
    CacheService.getScriptCache().put('ZM_SO_COV_' + covId, JSON.stringify({ mime: dm[1], b64: dm[2] }), 21600);
    return jsonResponse({ success: true, thumbnail: '/api/shared-offline/cover/' + encodeURIComponent(covId) });
  }

  var mSoPlay = path.match(/^\/api\/shared-offline\/([^/]+)\/play$/);
  if (mSoPlay && method === 'POST') {
    var pSoId = decodeURIComponent(mSoPlay[1]);
    var stP = loadState();
    var trP = (stP.sharedOfflineMeta || []).find(function(t) { return t.id === pSoId; });
    if (trP) { trP.plays = (trP.plays || 0) + 1; saveState(stP); }
    return jsonResponse({ success: true });
  }

  if (path === '/api/shared-offline/recover' && method === 'POST') {
    var metasRec = loadState().sharedOfflineMeta || [];
    return jsonResponse({ success: true, recoveredCount: 0, totalCount: metasRec.length, tracks: metasRec });
  }

  if (path === '/api/admin/shared-offline' && method === 'GET') {
    var authErrA = requireAdminAuthGas(reqHeaders);
    if (authErrA) return authErrA;
    var stAdm = loadState();
    var mAdm = stAdm.sharedOfflineMeta || [];
    return jsonResponse({ tracks: mAdm, totalCount: mAdm.length, totalBytes: mAdm.reduce(function(s, t) { return s + (t.fileSize || 0); }, 0), deletedIds: stAdm.sharedOfflineDeletedIds || [] });
  }

  if (path.indexOf('/api/admin/shared-offline/') === 0 && method === 'DELETE') {
    var authErrD = requireAdminAuthGas(reqHeaders);
    if (authErrD) return authErrD;
    var dSoId = decodeURIComponent(path.replace('/api/admin/shared-offline/', '')).trim();
    var stD = loadState();
    var listD = stD.sharedOfflineMeta || [];
    var idxD = listD.findIndex(function(t) { return t.id === dSoId; });
    if (idxD === -1) return jsonResponse({ error: '共有オフライン音源が見つかりません' }, 404);
    var remD = listD.splice(idxD, 1)[0];
    if (!Array.isArray(stD.sharedOfflineDeletedIds)) stD.sharedOfflineDeletedIds = [];
    if (stD.sharedOfflineDeletedIds.indexOf(remD.id) === -1) stD.sharedOfflineDeletedIds.push(remD.id);
    saveState(stD);
    pushSocketEvent({ all: true }, { type: 'shared_offline:deleted', id: remD.id });
    return jsonResponse({ success: true, deletedId: remD.id, title: remD.title, message: '共有オフライン曲「' + remD.title + '」を削除しました' });
  }

  if (path.indexOf('/api/shared-offline/') === 0 && method === 'DELETE') {
    return jsonResponse({ error: '共有投稿の削除は管理者のみ実行できます' }, 403);
  }

  return null;
}
