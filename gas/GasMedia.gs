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
  { id: 'webm', label: 'WebM 動画 (VP8 / Vorbis)', ext: 'webm', mimeType: 'video/webm', isVideo: true, bitrateLabel: 'VP8 + Vorbis' }
];

var FREEMAKE_SITES_GAS = [
  { id: 'youtube-direct', name: 'YouTube Direct', category: 'youtube-mirror', supportsVideo: true, badge: 'InnerTube', description: 'YouTube 公式マルチクライアント直接抽出' },
  { id: 'cobalt', name: 'Cobalt Network', category: 'youtube-mirror', supportsVideo: true, badge: 'Cobalt API', description: 'Cobalt インスタンス経由の高速取得' },
  { id: 'piped', name: 'Piped Network', category: 'youtube-mirror', supportsVideo: true, badge: 'Mirror Pool', description: '公開 Piped API ノード群からのミラー取得' },
  { id: 'invidious', name: 'Invidious Mirrors', category: 'youtube-mirror', supportsVideo: true, badge: 'Mirror Pool', description: '公開 Invidious API ノード群からのミラー取得' },
  { id: 'bilibili-full', name: 'Bilibili', category: 'full-track-search', supportsVideo: true, badge: 'Music / MV', description: '高音質 DASH 音声・公式 MV・URL直接解析対応' },
  { id: 'niconico-full', name: 'ニコニコ動画', category: 'full-track-search', supportsVideo: true, badge: 'URL / Watch', description: 'nicovideo.jp / nico.ms URLメタデータ＆音声・動画解決' },
  { id: 'soundcloud-full', name: 'SoundCloud', category: 'full-track-search', supportsVideo: false, badge: 'MP3 / HLS', description: 'フル尺 Progressive / HLS オーディオ・URL直接取得' },
  { id: 'dailymotion-full', name: 'Dailymotion', category: 'full-track-search', supportsVideo: true, badge: 'MV / HD MP4', description: '公式 MV HD MP4 / HLS ストリーム・URL直接取得' },
  { id: 'vimeo-full', name: 'Vimeo', category: 'full-track-search', supportsVideo: true, badge: 'URL / HD MP4', description: 'Vimeo URL 直接解析・高画質 MP4 取得' },
  { id: 'jiosaavn-full', name: 'JioSaavn', category: 'full-track-search', supportsVideo: false, badge: '320k AAC', description: '最大320kbps AAC 公式フル音源エンジン' },
  { id: 'audius-full', name: 'Audius', category: 'full-track-search', supportsVideo: false, badge: 'MP3 Stream', description: 'オープン音楽プラットフォーム直接 MP3 配信' },
  { id: 'hearthis-full', name: 'Hearthis.at', category: 'full-track-search', supportsVideo: false, badge: 'Full MP3', description: 'クリエイター・DJ フル尺オーディオ配信' },
  { id: 'odysee-full', name: 'Odysee / LBRY', category: 'full-track-search', supportsVideo: true, badge: 'MP4 / Audio', description: '分散型メディア LBRY 動画＆音声直接取得' },
  { id: 'peertube-full', name: 'PeerTube', category: 'full-track-search', supportsVideo: true, badge: 'SepiaSearch', description: '分散型 PeerTube ネットワーク横断 MP4 取得' },
  { id: 'archive-full', name: 'Internet Archive', category: 'full-track-search', supportsVideo: false, badge: 'FLAC / MP3', description: 'アーカイブ公式高音質 MP3 / FLAC 音源' }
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
      var ct = (getHeaderCI(rh, 'content-type') || 'audio/mp4').toLowerCase();
      if (ct.indexOf('text/html') !== -1) return { ok: false, status: st, totalSize: 0, contentType: ct };
      var cr = getHeaderCI(rh, 'content-range');
      var m = cr.match(/\/(\d+)/);
      var total = m ? Number(m[1]) : (Number(getHeaderCI(rh, 'content-length')) || 0);
      return { ok: true, status: st, totalSize: total, contentType: ct };
    }
  } catch (e) {}

  if (String(url || '').indexOf('range=') === -1 && String(url || '').indexOf('googlevideo.com') !== -1) {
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

function resolveStreamGas(videoId, wantVideo, quality, maxHeight, enabledSiteSet) {
  var allowSite = function(id) { return !enabledSiteSet || enabledSiteSet[id]; };
  var onlyYtDirect = Boolean(enabledSiteSet && enabledSiteSet['youtube-direct'] && Object.keys(enabledSiteSet).length === 1);
  var qNorm = (quality === 'low' || quality === 'normal') ? quality : 'best';
  var ck = 'gas_stream_v3_' + (onlyYtDirect ? 'yt_' : '') + videoId + '_' + (wantVideo ? 'v' + (maxHeight || 0) : qNorm);
  if (!enabledSiteSet || onlyYtDirect) {
    var cached = kvGet(ck);
    if (cached && cached.url) return cached;
  }

  if (allowSite('youtube-direct')) {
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
              sourceKind: 'youtube-direct',
              sourceLabel: 'YouTube Direct (' + c.name + ')'
            };
            kvSet(ck, resObj, 1200);
            return resObj;
          }
        }
      } catch (e) {}
    }
  }

  if (allowSite('piped')) {
    for (var p = 0; p < PIPED_NODES_GAS.length; p++) {
      var pd = gasFetchJson(PIPED_NODES_GAS[p] + '/streams/' + encodeURIComponent(videoId), { headers: { 'User-Agent': GAS_BROWSER_UA } });
      var listP = wantVideo ? (pd && pd.videoStreams) : (pd && pd.audioStreams);
      if (Array.isArray(listP)) {
        var pickP = listP.filter(function(s) { return s && s.url && (!wantVideo || !s.videoOnly); }).sort(function(a, b) { return (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0); })[0];
        if (pickP && probeMediaUrlGas(pickP.url, { 'User-Agent': GAS_BROWSER_UA }).ok) {
          var pRes = { url: pickP.url, headers: { 'User-Agent': GAS_BROWSER_UA }, mimeType: pickP.mimeType || (wantVideo ? 'video/mp4' : 'audio/mp4'), codec: 'AAC/Opus', bitrateKbps: 160, sampleRateHz: 48000, contentLength: 0, sourceKind: 'piped', sourceLabel: 'Piped Mirror' };
          kvSet(ck, pRes, 900);
          return pRes;
        }
      }
    }
  }

  if (allowSite('invidious')) {
    for (var iv = 0; iv < INVIDIOUS_NODES_GAS.length; iv++) {
      var idata = gasFetchJson(INVIDIOUS_NODES_GAS[iv] + '/api/v1/videos/' + encodeURIComponent(videoId), { headers: { 'User-Agent': GAS_BROWSER_UA } });
      var listI = wantVideo ? (idata && idata.formatStreams) : (idata && idata.adaptiveFormats);
      if (Array.isArray(listI)) {
        var pickI = listI.filter(function(s) { return s && s.url && (wantVideo || String(s.type || '').indexOf('audio/') === 0); })[0];
        if (pickI && probeMediaUrlGas(pickI.url, { 'User-Agent': GAS_BROWSER_UA }).ok) {
          var iRes = { url: pickI.url, headers: { 'User-Agent': GAS_BROWSER_UA }, mimeType: String(pickI.type || (wantVideo ? 'video/mp4' : 'audio/mp4')).split(';')[0], codec: 'AAC/Opus', bitrateKbps: 160, sampleRateHz: 48000, contentLength: 0, sourceKind: 'invidious', sourceLabel: 'Invidious Mirror' };
          kvSet(ck, iRes, 900);
          return iRes;
        }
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

function formatSecLabelGas(sec) {
  var s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return '';
  var m = Math.floor(s / 60);
  var r = s % 60;
  return m + ':' + (r < 10 ? '0' + r : r);
}

function cleanSearchTitleGas(rawTitle, artist) {
  var s = String(rawTitle || '')
    .replace(/[\(\[【（〔《「『][^)\]】）〕》」』]*(?:official|music\s*video|lyric|audio|mv|pv|live|ver\.?|version|short|teaser|trailer|topic|hd|hq|4k|1080p|full)[^)\]】）〕》」』]*[\)\]】）〕》」』]/gi, ' ')
    .replace(/(?:official\s*(?:music\s*video|video|audio)|music\s*video)/gi, ' ');
  if (artist) {
    var escA = String(artist).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (escA) s = s.replace(new RegExp('^' + escA + '\\s*[-–—|｜:/]\\s*', 'i'), '');
  }
  return s.replace(/\s+/g, ' ').trim();
}

function tokenizeNormGas(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u3000\s\-–—_.,!?;:'"「」『』【】（）()\[\]\/\\]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function scoreCandidateTrackGas(params) {
  var candTitle = String(params.candidateTitle || '').toLowerCase();
  var candAuthor = String(params.candidateAuthor || '').toLowerCase();
  var colTitle = String(params.collectionTitle || '').toLowerCase();
  var durSec = Number(params.durationSec) || 0;
  var tTitle = cleanSearchTitleGas(params.targetTitle || '', params.targetArtist || '').toLowerCase() || String(params.targetTitle || '').toLowerCase();
  var tArtist = String(params.targetArtist || '').toLowerCase().trim();

  var score = 0;
  var titleTokens = tokenizeNormGas(tTitle);
  var matchedTokens = 0;
  for (var i = 0; i < titleTokens.length; i++) {
    if (candTitle.indexOf(titleTokens[i]) !== -1) matchedTokens++;
  }
  if (titleTokens.length > 0) {
    var ratio = matchedTokens / titleTokens.length;
    if (ratio < 0.45) return -100;
    score += Math.round(ratio * 100);
  }
  if (tTitle && candTitle.indexOf(tTitle) !== -1) score += 25;

  if (tArtist) {
    var artistTokens = tokenizeNormGas(tArtist);
    var combinedMeta = candTitle + ' ' + candAuthor + ' ' + colTitle;
    var hitA = artistTokens.some(function(tok) { return tok.length >= 2 && combinedMeta.indexOf(tok) !== -1; });
    if (hitA) score += 45;
  }

  var rejectRe = /\b(nightcore|8d audio|slowed|reverb|karaoke|instrumental|8-bit|ringtone|piano cover|guitar cover|drum cover)\b/i;
  if (rejectRe.test(candTitle) && !rejectRe.test(String(params.targetTitle || ''))) {
    score -= 80;
  }

  if (params.expectedDurationSec > 45 && durSec > 0) {
    var diff = Math.abs(durSec - params.expectedDurationSec);
    if (diff <= 6) score += 40;
    else if (diff <= 15) score += 25;
    else if (diff <= 35) score += 10;
    else if (diff > 90) score -= 45;
  }

  return score;
}

// ---------- Pure-JS DES-ECB Decryption (for JioSaavn 320kbps AAC) ----------
var DES_PC1 = [57,49,41,33,25,17,9,1,58,50,42,34,26,18,10,2,59,51,43,35,27,19,11,3,60,52,44,36,63,55,47,39,31,23,15,7,62,54,46,38,30,22,14,6,61,53,45,37,29,21,13,5,28,20,12,4];
var DES_PC2 = [14,17,11,24,1,5,3,28,15,6,21,10,23,19,12,4,26,8,16,7,27,20,13,2,41,52,31,37,47,55,30,40,51,45,33,48,44,49,39,56,34,53,46,42,50,36,29,32];
var DES_SHIFTS = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
var DES_IP = [58,50,42,34,26,18,10,2,60,52,44,36,28,20,12,4,62,54,46,38,30,22,14,6,64,56,48,40,32,24,16,8,57,49,41,33,25,17,9,1,59,51,43,35,27,19,11,3,61,53,45,37,29,21,13,5,63,55,47,39,31,23,15,7];
var DES_FP = [40,8,48,16,56,24,64,32,39,7,47,15,55,23,63,31,38,6,46,14,54,22,62,30,37,5,45,13,53,21,61,29,36,4,44,12,52,20,60,28,35,3,43,11,51,19,59,27,34,2,42,10,50,18,58,26,33,1,41,9,49,17,57,25];
var DES_E = [32,1,2,3,4,5,4,5,6,7,8,9,8,9,10,11,12,13,12,13,14,15,16,17,16,17,18,19,20,21,20,21,22,23,24,25,24,25,26,27,28,29,28,29,30,31,32,1];
var DES_P = [16,7,20,21,29,12,28,17,1,15,23,26,5,18,31,10,2,8,24,14,32,27,3,9,19,13,30,6,22,11,4,25];
var DES_S = [
  [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
  [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
  [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
  [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
  [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
  [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
  [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
  [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11]
];

function desBytesToBitsGas(bytes) {
  var bits = [];
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] & 0xff;
    for (var bit = 7; bit >= 0; bit--) bits.push((b >> bit) & 1);
  }
  return bits;
}

function desBitsToBytesGas(bits) {
  var out = [];
  for (var i = 0; i < bits.length; i += 8) {
    var v = 0;
    for (var j = 0; j < 8; j++) v = (v << 1) | (bits[i + j] & 1);
    out.push(v);
  }
  return out;
}

function desPermuteGas(bits, table) {
  var out = new Array(table.length);
  for (var i = 0; i < table.length; i++) out[i] = bits[table[i] - 1];
  return out;
}

function desDecryptEcbBase64Gas(b64, keyStr) {
  var raw = Utilities.base64Decode(String(b64 || ''));
  var keyBytes = Utilities.newBlob(String(keyStr || '38346591')).getBytes();
  var keyBits = desBytesToBitsGas(keyBytes);
  var k56 = desPermuteGas(keyBits, DES_PC1);
  var C = k56.slice(0, 28);
  var D = k56.slice(28, 56);
  var subkeys = [];
  for (var r = 0; r < 16; r++) {
    var sh = DES_SHIFTS[r];
    C = C.slice(sh).concat(C.slice(0, sh));
    D = D.slice(sh).concat(D.slice(0, sh));
    subkeys.push(desPermuteGas(C.concat(D), DES_PC2));
  }

  var decBytes = [];
  for (var off = 0; off + 8 <= raw.length; off += 8) {
    var blkBits = desPermuteGas(desBytesToBitsGas(raw.slice(off, off + 8)), DES_IP);
    var L = blkBits.slice(0, 32);
    var R = blkBits.slice(32, 64);
    for (var round = 15; round >= 0; round--) {
      var expR = desPermuteGas(R, DES_E);
      var sk = subkeys[round];
      var sOut = [];
      for (var sIdx = 0; sIdx < 8; sIdx++) {
        var b0 = expR[sIdx * 6] ^ sk[sIdx * 6];
        var b1 = expR[sIdx * 6 + 1] ^ sk[sIdx * 6 + 1];
        var b2 = expR[sIdx * 6 + 2] ^ sk[sIdx * 6 + 2];
        var b3 = expR[sIdx * 6 + 3] ^ sk[sIdx * 6 + 3];
        var b4 = expR[sIdx * 6 + 4] ^ sk[sIdx * 6 + 4];
        var b5 = expR[sIdx * 6 + 5] ^ sk[sIdx * 6 + 5];
        var row = (b0 << 1) | b5;
        var col = (b1 << 3) | (b2 << 2) | (b3 << 1) | b4;
        var val = DES_S[sIdx][row * 16 + col];
        sOut.push((val >> 3) & 1, (val >> 2) & 1, (val >> 1) & 1, val & 1);
      }
      var fOut = desPermuteGas(sOut, DES_P);
      var newR = new Array(32);
      for (var xi = 0; xi < 32; xi++) newR[xi] = L[xi] ^ fOut[xi];
      L = R;
      R = newR;
    }
    var outBlock = desBitsToBytesGas(desPermuteGas(R.concat(L), DES_FP));
    for (var bi = 0; bi < outBlock.length; bi++) decBytes.push(outBlock[bi]);
  }
  if (decBytes.length > 0) {
    var pad = decBytes[decBytes.length - 1];
    if (pad > 0 && pad <= 8) decBytes = decBytes.slice(0, decBytes.length - pad);
  }
  var signed = decBytes.map(function(u) { return u > 127 ? u - 256 : u; });
  return Utilities.newBlob(signed).getDataAsString('UTF-8');
}

// ---------- Multi-Site Search & Direct Stream Engines (GAS) ----------
function searchMultiSiteCandidatesGas(title, artist, expectedDur, wantsVideo, enabledSiteSet) {
  var allowSite = function(id) { return !enabledSiteSet || enabledSiteSet[id]; };
  var cleanT = cleanSearchTitleGas(title, artist) || title;
  var keyword = [artist, cleanT].filter(Boolean).join(' ').trim();
  if (!keyword) return [];
  var candidates = [];

  // 1. JioSaavn (320kbps AAC full track)
  if (!wantsVideo && allowSite('jiosaavn-full')) {
    try {
      var jsRes = gasFetchJson('https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&ctx=web6dot0&n=8&q=' + encodeURIComponent(keyword), { headers: { 'User-Agent': GAS_BROWSER_UA } });
      var jsList = (jsRes && Array.isArray(jsRes.results)) ? jsRes.results : [];
      for (var i = 0; i < jsList.length; i++) {
        var it = jsList[i];
        var enc = String((it && it.more_info && it.more_info.encrypted_media_url) || (it && it.encrypted_media_url) || '').trim();
        if (!enc) continue;
        var cTitle = stripHtmlTagsGas(it.title || it.song || '');
        var cArtist = stripHtmlTagsGas((it.more_info && it.more_info.artistMap && Array.isArray(it.more_info.artistMap.primary_artists) ? it.more_info.artistMap.primary_artists.map(function(a) { return a.name; }).filter(Boolean).join(', ') : '') || it.primary_artists || it.subtitle || '');
        var dur = Number((it.more_info && it.more_info.duration) || it.duration) || 0;
        if (dur > 0 && dur < 45) continue;
        var sc = scoreCandidateTrackGas({ candidateTitle: cTitle, candidateAuthor: cArtist, durationSec: dur, targetTitle: title, targetArtist: artist, expectedDurationSec: expectedDur });
        if (sc >= 65) {
          (function(encUrl, titleVal, artistVal, durVal, scoreVal) {
            candidates.push({
              siteId: 'jiosaavn-full', siteName: 'JioSaavn', title: titleVal, author: artistVal, durationSec: durVal, score: scoreVal, hasVideo: false,
              resolveUrl: function() {
                var base = desDecryptEcbBase64Gas(encUrl, '38346591').replace(/^http:\/\//i, 'https://');
                if (base.indexOf('https://') !== 0) return null;
                var sfxs = ['_160.mp4', '_320.mp4', '_96.mp4'];
                for (var s = 0; s < sfxs.length; s++) {
                  var u = base.replace(/_(?:96|160|320)\.mp4$/i, sfxs[s]);
                  var pr = probeMediaUrlGas(u, { 'User-Agent': GAS_BROWSER_UA });
                  if (pr.ok && (!pr.totalSize || pr.totalSize <= GAS_MAX_BINARY_BYTES)) {
                    return { url: u, headers: { 'User-Agent': GAS_BROWSER_UA }, mimeType: 'audio/mp4', durationSec: durVal, sourceLabel: 'JioSaavn (AAC)' };
                  }
                }
                return null;
              }
            });
          })(enc, cTitle, cArtist, dur, sc);
        }
      }
    } catch (e) {}
  }

  // 2. Audius (MP3 Stream)
  if (!wantsVideo && allowSite('audius-full')) {
    try {
      var auRes = gasFetchJson('https://discoveryprovider.audius.co/v1/tracks/search?query=' + encodeURIComponent(keyword) + '&app_name=KaitoMusic', { headers: { 'User-Agent': GAS_BROWSER_UA } });
      var auList = (auRes && Array.isArray(auRes.data)) ? auRes.data : [];
      for (var ai = 0; ai < Math.min(8, auList.length); ai++) {
        var at = auList[ai];
        if (!at || !at.id || at.is_streamable === false) continue;
        var aTitle = String(at.title || '');
        var aAuthor = String((at.user && (at.user.name || at.user.handle)) || '');
        var aDur = Number(at.duration) || 0;
        if (aDur > 0 && aDur < 45) continue;
        var aSc = scoreCandidateTrackGas({ candidateTitle: aTitle, candidateAuthor: aAuthor, durationSec: aDur, targetTitle: title, targetArtist: artist, expectedDurationSec: expectedDur });
        if (aSc >= 65) {
          (function(tid, titleVal, authorVal, durVal, scoreVal) {
            candidates.push({
              siteId: 'audius-full', siteName: 'Audius', title: titleVal, author: authorVal, durationSec: durVal, score: scoreVal, hasVideo: false,
              resolveUrl: function() {
                var u = 'https://discoveryprovider.audius.co/v1/tracks/' + encodeURIComponent(tid) + '/stream?app_name=KaitoMusic';
                var pr = probeMediaUrlGas(u, { 'User-Agent': GAS_BROWSER_UA });
                if (pr.ok && (!pr.totalSize || pr.totalSize <= GAS_MAX_BINARY_BYTES)) {
                  return { url: u, headers: { 'User-Agent': GAS_BROWSER_UA }, mimeType: 'audio/mpeg', durationSec: durVal, sourceLabel: 'Audius フル音源' };
                }
                return null;
              }
            });
          })(String(at.id), aTitle, aAuthor, aDur, aSc);
        }
      }
    } catch (e) {}
  }

  // 3. Hearthis.at (Direct MP3 / Stream)
  if (!wantsVideo && allowSite('hearthis-full')) {
    try {
      var htRes = gasFetchJson('https://api-v2.hearthis.at/search/?t=' + encodeURIComponent(keyword) + '&count=8', { headers: { 'User-Agent': GAS_BROWSER_UA } });
      if (Array.isArray(htRes)) {
        for (var hi = 0; hi < htRes.length; hi++) {
          var ht = htRes[hi];
          if (!ht || ht.private) continue;
          var hUrl = String(ht.download_url || ht.stream_url || '').trim();
          if (hUrl.indexOf('http') !== 0) continue;
          var hTitle = String(ht.title || '');
          var hAuthor = String((ht.user && ht.user.username) || '');
          var hDur = Number(ht.duration) || 0;
          if (hDur > 0 && hDur < 45) continue;
          var hSc = scoreCandidateTrackGas({ candidateTitle: hTitle, candidateAuthor: hAuthor, durationSec: hDur, targetTitle: title, targetArtist: artist, expectedDurationSec: expectedDur });
          if (hSc >= 65) {
            (function(sUrl, titleVal, authorVal, durVal, scoreVal) {
              candidates.push({
                siteId: 'hearthis-full', siteName: 'Hearthis.at', title: titleVal, author: authorVal, durationSec: durVal, score: scoreVal, hasVideo: false,
                resolveUrl: function() {
                  var hdr = { 'User-Agent': GAS_BROWSER_UA, Referer: 'https://hearthis.at/' };
                  var pr = probeMediaUrlGas(sUrl, hdr);
                  if (pr.ok && (!pr.totalSize || pr.totalSize <= GAS_MAX_BINARY_BYTES)) {
                    return { url: sUrl, headers: hdr, mimeType: pr.contentType || 'audio/mpeg', durationSec: durVal, sourceLabel: 'Hearthis.at フル音源' };
                  }
                  return null;
                }
              });
            })(hUrl, hTitle, hAuthor, hDur, hSc);
          }
        }
      }
    } catch (e) {}
  }

  // 4. SoundCloud Progressive (using GasTools scApiFetchGas)
  if (!wantsVideo && allowSite('soundcloud-full')) {
    try {
      var scRes = scApiFetchGas('/search/tracks?q=' + encodeURIComponent(keyword) + '&limit=8&offset=0');
      var scCol = (scRes && Array.isArray(scRes.collection)) ? scRes.collection : [];
      for (var si = 0; si < scCol.length; si++) {
        var st = scCol[si];
        if (!st || st.policy === 'BLOCK') continue;
        var scDur = Math.round((Number(st.duration) || 0) / 1000);
        if (scDur > 0 && scDur < 45) continue;
        var mappedSc = mapScTrackGas(st);
        if (!mappedSc || !mappedSc.transcodingUrl || mappedSc.transcodingProtocol !== 'progressive') continue;
        var scSc = scoreCandidateTrackGas({ candidateTitle: mappedSc.title, candidateAuthor: mappedSc.artist, durationSec: scDur, targetTitle: title, targetArtist: artist, expectedDurationSec: expectedDur });
        if (scSc >= 65) {
          (function(scItem, durVal, scoreVal) {
            candidates.push({
              siteId: 'soundcloud-full', siteName: 'SoundCloud', title: scItem.title, author: scItem.artist, durationSec: durVal, score: scoreVal, hasVideo: false,
              resolveUrl: function() {
                var cid = getSoundCloudClientIdGas(false);
                var sep = scItem.transcodingUrl.indexOf('?') !== -1 ? '&' : '?';
                var rj = gasFetchJson(scItem.transcodingUrl + sep + 'client_id=' + encodeURIComponent(cid) + (scItem.trackAuthorization ? '&track_authorization=' + encodeURIComponent(scItem.trackAuthorization) : ''), {
                  headers: { 'User-Agent': GAS_BROWSER_UA, Origin: 'https://soundcloud.com', Referer: 'https://soundcloud.com/' }
                });
                if (rj && rj.url) {
                  var pr = probeMediaUrlGas(rj.url, { 'User-Agent': GAS_BROWSER_UA });
                  if (pr.ok && (!pr.totalSize || pr.totalSize <= GAS_MAX_BINARY_BYTES)) {
                    return { url: rj.url, headers: { 'User-Agent': GAS_BROWSER_UA }, mimeType: 'audio/mpeg', durationSec: durVal, sourceLabel: 'SoundCloud フル音源' };
                  }
                }
                return null;
              }
            });
          })(mappedSc, scDur, scSc);
        }
      }
    } catch (e) {}
  }

  // 5. Internet Archive (Direct MP3 / FLAC / M4A / OGG)
  if (!wantsVideo && allowSite('archive-full')) {
    try {
      var iaQ = 'title:(' + cleanT + ') AND mediatype:(audio)' + (artist ? ' AND (' + artist + ')' : '');
      var iaRes = gasFetchJson('https://archive.org/advancedsearch.php?q=' + encodeURIComponent(iaQ) + '&fl[]=identifier,title,creator&rows=3&output=json', { headers: { 'User-Agent': GAS_BROWSER_UA } });
      var iaDocs = (iaRes && iaRes.response && Array.isArray(iaRes.response.docs)) ? iaRes.response.docs : [];
      for (var di = 0; di < iaDocs.length; di++) {
        var docId = String(iaDocs[di] && iaDocs[di].identifier || '').trim();
        if (!docId) continue;
        var iaFiles = gasFetchJson('https://archive.org/metadata/' + encodeURIComponent(docId) + '/files', { headers: { 'User-Agent': GAS_BROWSER_UA } });
        var fList = (iaFiles && Array.isArray(iaFiles.result)) ? iaFiles.result : [];
        for (var fi = 0; fi < fList.length; fi++) {
          var f = fList[fi];
          var fname = String(f && f.name || '');
          if (!/\.(mp3|m4a|ogg|flac)$/i.test(fname) || /(sample|preview|snippet|_64kb\.mp3$)/i.test(fname)) continue;
          var fDur = Math.round(Number(f.length) || 0);
          var fSize = Number(f.size) || 0;
          if ((fDur > 0 && fDur < 45) || fSize > GAS_MAX_BINARY_BYTES) continue;
          var fTitle = String(f.title || fname.replace(/\.[^.]+$/, ''));
          var fArt = String(f.artist || f.creator || iaDocs[di].creator || '');
          var fSc = scoreCandidateTrackGas({ candidateTitle: fTitle, candidateAuthor: fArt, collectionTitle: String(iaDocs[di].title || ''), durationSec: fDur, targetTitle: title, targetArtist: artist, expectedDurationSec: expectedDur });
          if (fSc >= 65) {
            var dlU = 'https://archive.org/download/' + encodeURIComponent(docId) + '/' + fname.split('/').map(encodeURIComponent).join('/');
            (function(sUrl, titleVal, authorVal, durVal, scoreVal) {
              candidates.push({
                siteId: 'archive-full', siteName: 'Internet Archive', title: titleVal, author: authorVal, durationSec: durVal, score: scoreVal, hasVideo: false,
                resolveUrl: function() {
                  var pr = probeMediaUrlGas(sUrl, { 'User-Agent': GAS_BROWSER_UA });
                  if (pr.ok && (!pr.totalSize || pr.totalSize <= GAS_MAX_BINARY_BYTES)) {
                    return { url: sUrl, headers: { 'User-Agent': GAS_BROWSER_UA }, mimeType: pr.contentType || 'audio/mpeg', durationSec: durVal, sourceLabel: 'Internet Archive フル音源' };
                  }
                  return null;
                }
              });
            })(dlU, fTitle, fArt, fDur, fSc);
            break;
          }
        }
      }
    } catch (e) {}
  }

  // 6. Dailymotion Progressive MP4
  if (allowSite('dailymotion-full')) {
    try {
      var dmRes = gasFetchJson('https://api.dailymotion.com/videos?fields=id,title,duration,owner.screenname&search=' + encodeURIComponent(keyword) + '&limit=6', { headers: { 'User-Agent': GAS_BROWSER_UA } });
      var dmList = (dmRes && Array.isArray(dmRes.list)) ? dmRes.list : [];
      for (var dmi = 0; dmi < dmList.length; dmi++) {
        var dm = dmList[dmi];
        if (!dm || !dm.id) continue;
        var dmTitle = String(dm.title || '');
        var dmArt = String(dm['owner.screenname'] || '');
        var dmDur = Number(dm.duration) || 0;
        if (dmDur > 0 && dmDur < 45) continue;
        var dmSc = scoreCandidateTrackGas({ candidateTitle: dmTitle, candidateAuthor: dmArt, durationSec: dmDur, targetTitle: title, targetArtist: artist, expectedDurationSec: expectedDur });
        if (dmSc >= 65) {
          (function(vid, titleVal, authorVal, durVal, scoreVal) {
            candidates.push({
              siteId: 'dailymotion-full', siteName: 'Dailymotion', title: titleVal, author: authorVal, durationSec: durVal, score: scoreVal, hasVideo: true,
              resolveUrl: function() {
                var dmHdr = { 'User-Agent': GAS_BROWSER_UA, Referer: 'https://www.dailymotion.com/' };
                var meta = gasFetchJson('https://www.dailymotion.com/player/metadata/video/' + encodeURIComponent(vid), { headers: dmHdr });
                var quals = meta && meta.qualities;
                if (!quals) return null;
                var keys = ['480', '380', '720', '240'];
                for (var ki = 0; ki < keys.length; ki++) {
                  var qArr = Array.isArray(quals[keys[ki]]) ? quals[keys[ki]] : [];
                  for (var qi = 0; qi < qArr.length; qi++) {
                    var item = qArr[qi];
                    if (item && typeof item.url === 'string' && String(item.type || '').indexOf('mp4') !== -1) {
                      var pr = probeMediaUrlGas(item.url, dmHdr);
                      if (pr.ok && (!pr.totalSize || pr.totalSize <= GAS_MAX_BINARY_BYTES)) {
                        return { url: item.url, headers: dmHdr, mimeType: 'video/mp4', durationSec: durVal, sourceLabel: 'Dailymotion MP4' };
                      }
                    }
                  }
                }
                return null;
              }
            });
          })(String(dm.id), dmTitle, dmArt, dmDur, dmSc);
        }
      }
    } catch (e) {}
  }

  candidates.sort(function(a, b) {
    if (wantsVideo && a.hasVideo !== b.hasVideo) return a.hasVideo ? -1 : 1;
    return b.score - a.score;
  });
  return candidates;
}

function resolveExternalPageUrlGas(rawUrl, wantsVideo, resolveStreams, enabledSiteSet) {
  var safe = assertSafePublicHttpUrl(rawUrl);
  var targetUrl = safe.href;
  var host = safe.hostname.toLowerCase();
  var allowSite = function(id) { return !enabledSiteSet || enabledSiteSet[id]; };

  // Bilibili URL
  if (host.indexOf('bilibili.com') !== -1 && allowSite('bilibili-full')) {
    var bvM = targetUrl.match(/\/video\/(BV[a-zA-Z0-9]+)/i);
    if (bvM && bvM[1]) {
      var bHdr = { 'User-Agent': GAS_BROWSER_UA, Referer: 'https://www.bilibili.com/' };
      var vj = gasFetchJson('https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bvM[1]), { headers: bHdr });
      var bd = vj && vj.data;
      if (bd && bd.bvid && bd.cid) {
        var directB = '';
        if (resolveStreams) {
          var pj = gasFetchJson('https://api.bilibili.com/x/player/playurl?bvid=' + encodeURIComponent(bd.bvid) + '&cid=' + bd.cid + '&qn=64&fnval=1&platform=html5', { headers: bHdr });
          var durl = pj && pj.data && Array.isArray(pj.data.durl) ? pj.data.durl[0] : null;
          if (durl && durl.url) directB = durl.url;
        }
        return {
          siteId: 'bilibili-full', siteName: 'Bilibili', pageUrl: targetUrl,
          title: String(bd.title || bd.bvid), artist: String((bd.owner && bd.owner.name) || 'Bilibili'),
          album: 'Bilibili URL取得', thumbnailUrl: bd.pic ? String(bd.pic).replace(/^http:\/\//i, 'https://') : '',
          durationSec: Number(bd.duration) || 0, directStreamUrl: directB, directHeaders: bHdr, directMime: 'video/mp4'
        };
      }
    }
  }

  // SoundCloud URL
  if (host.indexOf('soundcloud.com') !== -1 && allowSite('soundcloud-full')) {
    try {
      var scTrack = scApiFetchGas('/resolve?url=' + encodeURIComponent(targetUrl));
      var scMap = (scTrack && scTrack.kind === 'track') ? mapScTrackGas(scTrack) : null;
      if (scMap) {
        var directSc = '';
        if (resolveStreams && scMap.transcodingUrl && scMap.transcodingProtocol === 'progressive') {
          var cid = getSoundCloudClientIdGas(false);
          var sep = scMap.transcodingUrl.indexOf('?') !== -1 ? '&' : '?';
          var rj = gasFetchJson(scMap.transcodingUrl + sep + 'client_id=' + encodeURIComponent(cid) + (scMap.trackAuthorization ? '&track_authorization=' + encodeURIComponent(scMap.trackAuthorization) : ''), { headers: { 'User-Agent': GAS_BROWSER_UA, Origin: 'https://soundcloud.com', Referer: 'https://soundcloud.com/' } });
          if (rj && rj.url) directSc = rj.url;
        }
        return {
          siteId: 'soundcloud-full', siteName: 'SoundCloud', pageUrl: targetUrl,
          title: scMap.title, artist: scMap.artist, album: 'SoundCloud URL取得',
          thumbnailUrl: scMap.artwork || '', durationSec: Math.round((scMap.durationMs || 0) / 1000),
          directStreamUrl: directSc, directHeaders: { 'User-Agent': GAS_BROWSER_UA }, directMime: 'audio/mpeg'
        };
      }
    } catch (e) {}
  }

  // Vimeo URL
  if (host.indexOf('vimeo.com') !== -1 && allowSite('vimeo-full')) {
    var vmM = targetUrl.match(/vimeo\.com\/(?:video\/|channels\/[^/]+\/|)(\d{5,12})/);
    if (vmM && vmM[1]) {
      var vmCfg = gasFetchJson('https://player.vimeo.com/video/' + vmM[1] + '/config', { headers: { 'User-Agent': GAS_BROWSER_UA, Referer: 'https://vimeo.com/' } });
      var prog = (vmCfg && vmCfg.request && vmCfg.request.files && Array.isArray(vmCfg.request.files.progressive)) ? vmCfg.request.files.progressive : [];
      prog = prog.slice().sort(function(a, b) { return (Number(a.height) || 0) - (Number(b.height) || 0); });
      return {
        siteId: 'vimeo-full', siteName: 'Vimeo', pageUrl: targetUrl,
        title: String((vmCfg && vmCfg.video && vmCfg.video.title) || ('Vimeo ' + vmM[1])),
        artist: String((vmCfg && vmCfg.video && vmCfg.video.owner && vmCfg.video.owner.name) || 'Vimeo'),
        album: 'Vimeo URL取得',
        thumbnailUrl: (vmCfg && vmCfg.video && vmCfg.video.thumbs && (vmCfg.video.thumbs['640'] || vmCfg.video.thumbs.base)) || '',
        durationSec: Number(vmCfg && vmCfg.video && vmCfg.video.duration) || 0,
        directStreamUrl: (resolveStreams && prog[0] && prog[0].url) ? prog[0].url : '',
        directHeaders: { 'User-Agent': GAS_BROWSER_UA }, directMime: 'video/mp4'
      };
    }
  }

  // Dailymotion URL
  if (host.indexOf('dailymotion.com') !== -1 && allowSite('dailymotion-full')) {
    var dmM = targetUrl.match(/\/video\/([a-zA-Z0-9]+)/i);
    if (dmM && dmM[1]) {
      var dmHdr = { 'User-Agent': GAS_BROWSER_UA, Referer: 'https://www.dailymotion.com/' };
      var dmMeta = gasFetchJson('https://www.dailymotion.com/player/metadata/video/' + encodeURIComponent(dmM[1]), { headers: dmHdr });
      if (dmMeta && dmMeta.title) {
        var directDm = '';
        if (resolveStreams && dmMeta.qualities) {
          var qKeys = ['480', '380', '720', '240'];
          for (var qi = 0; qi < qKeys.length && !directDm; qi++) {
            var qL = dmMeta.qualities[qKeys[qi]];
            if (Array.isArray(qL)) {
              for (var k = 0; k < qL.length; k++) {
                if (qL[k] && qL[k].url && String(qL[k].type || '').indexOf('mp4') !== -1) { directDm = qL[k].url; break; }
              }
            }
          }
        }
        return {
          siteId: 'dailymotion-full', siteName: 'Dailymotion', pageUrl: targetUrl,
          title: String(dmMeta.title || ''), artist: String((dmMeta.owner && (dmMeta.owner.screenname || dmMeta.owner.username)) || 'Dailymotion'),
          album: 'Dailymotion URL取得', thumbnailUrl: (dmMeta.posters && (dmMeta.posters['720'] || dmMeta.posters['480'])) || '',
          durationSec: Number(dmMeta.duration) || 0, directStreamUrl: directDm, directHeaders: dmHdr, directMime: 'video/mp4'
        };
      }
    }
  }

  // Direct media URL
  if (/\.(mp4|mp3|m4a|aac|webm|mkv|avi|ogg|flac|wav)(\?.*)?$/i.test(targetUrl)) {
    var baseName = decodeURIComponent((safe.pathname.split('/').pop() || 'Media')).replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
    return {
      siteId: 'cobalt', siteName: host, pageUrl: targetUrl,
      title: baseName || host, artist: host, album: host + ' 直接URL',
      durationSec: 0, directStreamUrl: targetUrl, directHeaders: { 'User-Agent': GAS_BROWSER_UA },
      directMime: wantsVideo ? 'video/mp4' : 'audio/mpeg'
    };
  }
  return null;
}

function lookupItunesPreviewGas(title, artist) {
  var q = [cleanSearchTitleGas(title, artist) || title, artist].filter(Boolean).join(' ').trim();
  if (!q) return null;
  var res = gasFetchJson('https://itunes.apple.com/search?term=' + encodeURIComponent(q) + '&country=JP&media=music&limit=5', { headers: { 'User-Agent': GAS_BROWSER_UA } });
  var hit = (res && Array.isArray(res.results)) ? res.results.find(function(r) { return r && r.previewUrl; }) : null;
  if (!hit) return null;
  return {
    previewUrl: hit.previewUrl,
    artworkUrl: hit.artworkUrl100 ? String(hit.artworkUrl100).replace(/100x100bb/, '1200x1200bb') : '',
    album: hit.collectionName || ''
  };
}

function detectContainerFromBytesGas(bytes, contentType, wantsVideo) {
  if (bytes && bytes.length >= 12) {
    var b0 = bytes[0] & 0xff, b1 = bytes[1] & 0xff, b2 = bytes[2] & 0xff, b3 = bytes[3] & 0xff;
    if (b0 === 0x66 && b1 === 0x4c && b2 === 0x61 && b3 === 0x43) return { ext: 'flac', mimeType: 'audio/flac' };
    if (b0 === 0x4f && b1 === 0x67 && b2 === 0x67 && b3 === 0x53) return { ext: 'ogg', mimeType: 'audio/ogg' };
    if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46) {
      if ((bytes[8] & 0xff) === 0x57 && (bytes[9] & 0xff) === 0x41) return { ext: 'wav', mimeType: 'audio/wav' };
      if ((bytes[8] & 0xff) === 0x41 && (bytes[9] & 0xff) === 0x56) return { ext: 'avi', mimeType: 'video/x-msvideo' };
    }
    if (b0 === 0x49 && b1 === 0x44 && b2 === 0x33) return { ext: 'mp3', mimeType: 'audio/mpeg' };
    if (b0 === 0xff && (b1 & 0xe0) === 0xe0) {
      return (b1 & 0x06) === 0x00 ? { ext: 'aac', mimeType: 'audio/aac' } : { ext: 'mp3', mimeType: 'audio/mpeg' };
    }
    if (b0 === 0x1a && b1 === 0x45 && b2 === 0xdf && b3 === 0xa3) {
      return { ext: 'webm', mimeType: wantsVideo ? 'video/webm' : 'audio/webm' };
    }
    if ((bytes[4] & 0xff) === 0x66 && (bytes[5] & 0xff) === 0x74 && (bytes[6] & 0xff) === 0x79 && (bytes[7] & 0xff) === 0x70) {
      var brand = String.fromCharCode(bytes[8] & 0xff, bytes[9] & 0xff, bytes[10] & 0xff, bytes[11] & 0xff).toLowerCase();
      if (brand.indexOf('m4a') !== -1) return { ext: 'm4a', mimeType: 'audio/mp4' };
      return wantsVideo ? { ext: 'mp4', mimeType: 'video/mp4' } : { ext: 'm4a', mimeType: 'audio/mp4' };
    }
  }
  var ct = String(contentType || '').toLowerCase();
  if (ct.indexOf('mpeg') !== -1 || ct.indexOf('mp3') !== -1) return { ext: 'mp3', mimeType: 'audio/mpeg' };
  if (ct.indexOf('aac') !== -1 && ct.indexOf('mp4') === -1) return { ext: 'aac', mimeType: 'audio/aac' };
  if (ct.indexOf('flac') !== -1) return { ext: 'flac', mimeType: 'audio/flac' };
  if (ct.indexOf('wav') !== -1) return { ext: 'wav', mimeType: 'audio/wav' };
  if (ct.indexOf('ogg') !== -1) return { ext: 'ogg', mimeType: 'audio/ogg' };
  if (ct.indexOf('webm') !== -1) return { ext: 'webm', mimeType: wantsVideo ? 'video/webm' : 'audio/webm' };
  if (ct.indexOf('video/mp4') !== -1) return { ext: 'mp4', mimeType: 'video/mp4' };
  return { ext: wantsVideo ? 'mp4' : 'm4a', mimeType: wantsVideo ? 'video/mp4' : 'audio/mp4' };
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
    var p = resolveStreamGas('dQw4w9WgXcQ', false, 'high', 0, { 'youtube-direct': true });
    var cRes = p ? { available: true } : { available: false, reason: 'UNAVAILABLE' };
    kvSet('audio_stream_cap_gas_v1', cRes, p ? 600 : 180);
    return jsonResponse(cRes);
  }

  if (path.indexOf('/api/music/audio-stream/info/') === 0 && method === 'GET') {
    var vidInfo = path.replace('/api/music/audio-stream/info/', '').trim();
    if (!/^[a-zA-Z0-9_-]{11}$/.test(vidInfo)) return jsonResponse({ error: 'Invalid videoId' }, 400);
    var rInfo = resolveStreamGas(vidInfo, false, String(query.quality || 'high'), 0, { 'youtube-direct': true });
    if (!rInfo) return jsonResponse({ available: false, error: 'Direct audio stream unavailable' }, 404);
    return jsonResponse({ available: true, codec: rInfo.codec, bitrateKbps: rInfo.bitrateKbps, sampleRateHz: rInfo.sampleRateHz, mimeType: rInfo.mimeType, sourceLabel: rInfo.sourceLabel, contentLength: rInfo.contentLength });
  }

  if (path.indexOf('/api/music/audio-stream/') === 0 && method === 'GET') {
    var vidStr = path.replace('/api/music/audio-stream/', '').trim();
    var qStr = String(query.quality || 'high').trim();
    if (!/^[a-zA-Z0-9_-]{11}$/.test(vidStr)) return jsonResponse({ error: 'Invalid videoId' }, 400);
    var rStr = resolveStreamGas(vidStr, false, qStr, 0, { 'youtube-direct': true });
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
    var isExtUrl = !vId && /^https?:\/\//i.test(rawInp);
    var extPage = null;
    if (isExtUrl) {
      try { extPage = resolveExternalPageUrlGas(rawInp, true, false, null); } catch (eExt) { return jsonResponse({ error: eExt.message || '不正または許可されていないURLです' }, 400); }
    }
    var rTitle = String(query.title || (extPage && extPage.title) || '').trim();
    var rArtist = String(query.artist || (extPage && extPage.artist) || '').trim();
    var rDurSec = Number(query.durationSeconds) || (extPage && extPage.durationSec) || 0;
    if (!vId && !extPage && rTitle) {
      try {
        var srHit = searchYouTubeMusic((rTitle + ' ' + rArtist).trim(), 'song')[0];
        if (srHit && srHit.id) {
          vId = srHit.id;
          if (!rDurSec && srHit.durationSeconds) rDurSec = srHit.durationSeconds;
        }
      } catch (e) {}
    }
    var thumbUrl = (extPage && extPage.thumbnailUrl) || (vId ? ('https://i.ytimg.com/vi/' + vId + '/maxresdefault.jpg') : '');
    if (vId && !rTitle) {
      try {
        var vd = (ytWebPost('player', { videoId: vId }).videoDetails) || {};
        rTitle = vd.title || vId;
        rArtist = normalizeArtistName(vd.author || '');
        rDurSec = parseInt(vd.lengthSeconds || '0', 10) || rDurSec;
      } catch (e) {}
    }
    var multiCands = (rTitle || rArtist) ? searchMultiSiteCandidatesGas(rTitle, rArtist, rDurSec, false, null) : [];
    var matchedSites = [];
    if (extPage) {
      matchedSites.push({ siteId: extPage.siteId, siteName: extPage.siteName, title: extPage.title, durationSec: extPage.durationSec || rDurSec || 0, score: 200 });
    }
    if (vId) {
      matchedSites.push({ siteId: 'youtube-direct', siteName: 'YouTube Direct', title: rTitle || vId, durationSec: rDurSec || 0, score: 150 });
    }
    var seenProbeSites = {};
    for (var mc = 0; mc < multiCands.length && matchedSites.length < 6; mc++) {
      var cItem = multiCands[mc];
      if (!seenProbeSites[cItem.siteId] && (!extPage || cItem.siteId !== extPage.siteId)) {
        seenProbeSites[cItem.siteId] = true;
        matchedSites.push({ siteId: cItem.siteId, siteName: cItem.siteName, title: cItem.title, durationSec: cItem.durationSec || rDurSec || 0, score: cItem.score });
      }
    }
    var itPrev = rTitle ? lookupItunesPreviewGas(rTitle, rArtist) : null;
    if (!thumbUrl && itPrev && itPrev.artworkUrl) thumbUrl = itPrev.artworkUrl;
    var bestSite = matchedSites[0] || null;
    return jsonResponse({
      videoId: vId || null,
      resolvedSiteName: (extPage && extPage.siteName) || (vId ? 'YouTube' : (bestSite && bestSite.siteName) || null),
      resolvedUrl: (extPage && extPage.pageUrl) || (vId ? ('https://www.youtube.com/watch?v=' + vId) : null),
      resolvedArtist: rArtist || null,
      thumbnailUrl: thumbUrl || null,
      album: (extPage && extPage.album) || (itPrev && itPrev.album) || null,
      playlistId: null,
      playlistTitle: null,
      playlistItems: [],
      fullTrackAvailable: Boolean(extPage || bestSite || vId),
      fullTrackSource: extPage ? (extPage.siteName + ' URL直接対応') : (bestSite ? ('フル音源 (' + bestSite.siteName + (bestSite.durationSec ? ' / ' + formatSecLabelGas(bestSite.durationSec) : '') + ')') : null),
      fullTrackTitle: (extPage && extPage.title) || (bestSite && bestSite.title) || rTitle || null,
      fullTrackDurationSec: (extPage && extPage.durationSec) || (bestSite && bestSite.durationSec) || rDurSec || null,
      matchedSites: matchedSites,
      officialPreviewAvailable: Boolean(itPrev && itPrev.previewUrl),
      officialPreviewSource: (itPrev && itPrev.previewUrl) ? 'Apple iTunes 公式30秒プレビュー' : null,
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
    var rawDlUrl = String(body.url || '').trim();
    var dlVid = extractYtVideoIdGas(rawDlUrl || body.videoId || '');
    var dlTitle = String(body.title || '').trim();
    var dlArtist = String(body.artist || '').trim();
    var dlDurSec = Number(body.durationSeconds) || 0;
    var allowPreviewFallback = Boolean(body.allowPreviewFallback);
    var enabledSiteSet = null;
    if (Array.isArray(body.enabledSites) && body.enabledSites.length > 0) {
      enabledSiteSet = {};
      body.enabledSites.forEach(function(s) { if (s) enabledSiteSet[String(s).trim()] = true; });
    }
    var qParam = body.quality || body.videoQuality;
    var maxH = qParam === '2160' ? 2160 : qParam === '1080' ? 1080 : qParam === '720' ? 720 : qParam === '480' ? 480 : qParam === '360' ? 360 : 0;

    var extPageDl = null;
    if (!dlVid && /^https?:\/\//i.test(rawDlUrl)) {
      try { extPageDl = resolveExternalPageUrlGas(rawDlUrl, fmtSpec.isVideo, true, enabledSiteSet); } catch (e) {}
      if (extPageDl) {
        if (!dlTitle) dlTitle = extPageDl.title || '';
        if (!dlArtist) dlArtist = extPageDl.artist || '';
        if (!dlDurSec && extPageDl.durationSec) dlDurSec = extPageDl.durationSec;
      }
    }

    if (!dlVid && !extPageDl && dlTitle) {
      try {
        var dlHit = searchYouTubeMusic((dlTitle + ' ' + dlArtist).trim(), fmtSpec.isVideo ? 'video' : 'song')[0];
        if (dlHit && dlHit.id) {
          dlVid = dlHit.id;
          if (!dlDurSec && dlHit.durationSeconds) dlDurSec = dlHit.durationSeconds;
        }
      } catch (e) {}
    }

    if (!dlVid && !extPageDl && !dlTitle) {
      return jsonResponse({ error: '有効な動画IDまたは曲名を指定してください' }, 400);
    }

    var fetchedBytes = null;
    var fetchedMime = '';
    var fetchedKind = 'youtube-direct';
    var fetchedLabel = '';
    var fetchedDur = dlDurSec;

    var tryFetchBinaryGas = function(url, headers, kind, label, dur) {
      try {
        var resp = UrlFetchApp.fetch(url, { headers: headers || { 'User-Agent': GAS_BROWSER_UA }, muteHttpExceptions: true });
        if (resp.getResponseCode() >= 400) return false;
        var rh = resp.getAllHeaders();
        var ct = String(getHeaderCI(rh, 'content-type') || '').toLowerCase();
        if (ct.indexOf('text/html') !== -1) return false;
        var b = resp.getBlob().getBytes();
        if (!b || b.length < 1024 || b.length > GAS_MAX_BINARY_BYTES) return false;
        fetchedBytes = b;
        fetchedMime = ct;
        fetchedKind = kind;
        fetchedLabel = label;
        if (dur > 0) fetchedDur = dur;
        return true;
      } catch (e) {
        return false;
      }
    };

    // Strategy A0: Direct external page stream URL
    if (extPageDl && extPageDl.directStreamUrl) {
      tryFetchBinaryGas(extPageDl.directStreamUrl, extPageDl.directHeaders, extPageDl.siteId, extPageDl.siteName + ' URL直接抽出', extPageDl.durationSec || dlDurSec);
    }

    // Strategy A: YouTube / Piped / Invidious
    if (!fetchedBytes && dlVid) {
      var dlStream = resolveStreamGas(dlVid, fmtSpec.isVideo, 'high', maxH, enabledSiteSet);
      if (dlStream && dlStream.url) {
        tryFetchBinaryGas(dlStream.url, dlStream.headers, dlStream.sourceKind || 'youtube-direct', dlStream.sourceLabel, dlDurSec);
      }
    }

    // Strategy B1: Multi-site Full-Track engines (JioSaavn, Audius, Hearthis, SoundCloud, Archive, Dailymotion)
    if (!fetchedBytes && (dlTitle || dlArtist)) {
      var multiCandsDl = searchMultiSiteCandidatesGas(dlTitle, dlArtist, dlDurSec, fmtSpec.isVideo, enabledSiteSet);
      for (var mi = 0; mi < Math.min(8, multiCandsDl.length); mi++) {
        var resolvedCand = multiCandsDl[mi].resolveUrl();
        if (resolvedCand && resolvedCand.url) {
          if (tryFetchBinaryGas(resolvedCand.url, resolvedCand.headers, multiCandsDl[mi].siteId, resolvedCand.sourceLabel, resolvedCand.durationSec || dlDurSec)) {
            break;
          }
        }
      }
    }

    // Strategy C: Official 30s Preview ONLY when explicitly allowed
    var previewInfo = (!fetchedBytes && dlTitle) ? lookupItunesPreviewGas(dlTitle, dlArtist) : null;
    if (!fetchedBytes && allowPreviewFallback && previewInfo && previewInfo.previewUrl) {
      if (tryFetchBinaryGas(previewInfo.previewUrl, { 'User-Agent': GAS_BROWSER_UA }, 'official-preview-30s', 'Apple iTunes 公式30秒プレビュー', 30)) {
        fetchedDur = 30;
      }
    }

    if (!fetchedBytes) {
      return jsonResponse({
        error: (previewInfo && previewInfo.previewUrl)
          ? 'フル尺音源の取得に失敗しました（30秒プレビューの自動保存は誤保存防止のため停止しています）。'
          : 'ストリームを取得できませんでした',
        requiresCookieOrCobalt: true,
        previewAvailable: Boolean(previewInfo && previewInfo.previewUrl),
        fallbackVideoId: dlVid || undefined
      }, 502);
    }

    var detected = detectContainerFromBytesGas(fetchedBytes, fetchedMime, fmtSpec.isVideo);
    var cleanBase = ((dlArtist ? dlArtist + ' - ' : '') + (dlTitle || dlVid || 'track')).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100) || (dlVid || 'track');
    var outName = cleanBase + '.' + detected.ext;
    var asciiFb = outName.replace(/[^\x20-\x7e]/g, '_') || ('track.' + detected.ext);
    return binaryResponse(fetchedBytes, detected.mimeType, 200, {
      'Content-Disposition': 'attachment; filename="' + asciiFb + '"; filename*=UTF-8\'\'' + encodeURIComponent(outName),
      'X-Freemake-Source-Kind': fetchedKind,
      'X-Freemake-Source-Label': encodeURIComponent(fetchedLabel + ' (無変換ダイレクト)'),
      'X-Freemake-Duration-Sec': String(fetchedDur || 0),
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
