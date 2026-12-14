/**
 * Kaito Music GAS - Nikoniko, SoundCloak, Choco-Abema & Embedded Tools Proxy Routes
 */

var NICO_API_HEADERS_GAS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'X-Frontend-Id': '6',
  'X-Frontend-Version': '0',
  Referer: 'https://www.nicovideo.jp/',
  Origin: 'https://www.nicovideo.jp'
};
var NICO_MEDIA_ALLOWLIST = ['dmc.nico', 'nicovideo.jp', 'nimg.jp', 'akamaized.net', 'cloudfront.net', 'edgesuite.net'];
var SOUNDCLOUD_ALLOWLIST = ['soundcloud.com', 'soundcloud.cloud', 'soundcloud.net', 'sndcdn.com', 'akamaized.net', 'cloudfront.net'];
var NICO_COLOR_MAP_GAS = { white: '#FFFFFF', red: '#FF0000', pink: '#FF8080', orange: '#FFC000', yellow: '#FFFF00', green: '#00FF00', cyan: '#00FFFF', blue: '#0000FF', purple: '#C000FF', black: '#000000' };

function stripHtmlTagsGas(str) {
  return String(str || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
}

function fmtDurSecGas(sec) {
  var s = Math.max(0, Math.floor(sec || 0));
  var h = Math.floor(s / 3600);
  var m = Math.floor((s % 3600) / 60);
  var r = s % 60;
  return h > 0 ? (h + ':' + (m < 10 ? '0' + m : m) + ':' + (r < 10 ? '0' + r : r)) : (m + ':' + (r < 10 ? '0' + r : r));
}

function extractSetCookieHeaderGas(resp) {
  var hdrs = resp.getAllHeaders();
  var sc = hdrs['Set-Cookie'] || hdrs['set-cookie'];
  if (!sc) return '';
  var arr = Array.isArray(sc) ? sc : [sc];
  return arr.map(function(c) { return String(c).split(';')[0]; }).filter(Boolean).join('; ');
}

function rewriteM3u8TextGas(text, baseUrl, proxyPrefix) {
  var out = String(text || '').replace(/(URI=")([^"]+)(")/g, function(_m, p1, uri, p3) {
    return p1 + proxyPrefix + encodeURIComponent(resolveRelUrl(uri, baseUrl)) + p3;
  });
  return out.split(/\r?\n/).map(function(line) {
    var tr = line.trim();
    if (tr && tr.charAt(0) !== '#') return proxyPrefix + encodeURIComponent(resolveRelUrl(tr, baseUrl));
    return line;
  }).join('\n');
}

// ==========================================
// 1. Nikoniko Helpers & Handler
// ==========================================
function sanitizeNicoIdGas(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'sm9';
}

function mapNvapiItemGas(item) {
  var v = (item && (item.essential || item.video)) || item || {};
  var owner = v.owner || (item && item.owner) || {};
  return {
    id: String(v.id || ''),
    title: String(v.title || ''),
    channel: String(owner.name || 'ニコニコユーザー'),
    channelAvatar: String(owner.iconUrl || ''),
    thumbnail: String((v.thumbnail && (v.thumbnail.largeUrl || v.thumbnail.middleUrl || v.thumbnail.url)) || ''),
    duration: fmtDurSecGas(Number(v.duration || 0)),
    durationSeconds: Number(v.duration || 0),
    views: Number((v.count && v.count.view) || 0),
    commentCount: Number((v.count && v.count.comment) || 0),
    mylistCount: Number((v.count && v.count.mylist) || 0),
    likeCount: Number((v.count && v.count.like) || 0),
    uploadedAt: v.registeredAt ? String(v.registeredAt).slice(0, 10).replace(/-/g, '/') : '',
    shortDescription: stripHtmlTagsGas(v.shortDescription || '')
  };
}

function fetchNicoWatchV3Gas(id) {
  var cleanId = sanitizeNicoIdGas(id);
  var ck = 'nico_v3_' + cleanId;
  var c = kvGet(ck);
  if (c) return c;
  var trackId = Math.random().toString(16).slice(2, 12) + '_' + Date.now();
  var j = gasFetchJson('https://www.nicovideo.jp/api/watch/v3_guest/' + encodeURIComponent(cleanId) + '?actionTrackId=' + encodeURIComponent(trackId), { headers: NICO_API_HEADERS_GAS });
  if (j && j.meta && j.meta.status === 200 && j.data) {
    kvSet(ck, j.data, 300);
    return j.data;
  }
  return null;
}

function getNicoHlsSessionGas(id, quality, force) {
  var cleanId = sanitizeNicoIdGas(id);
  var qKey = String(quality || '720').replace(/\D/g, '') || '720';
  var ck = 'nico_hls_' + cleanId + '_' + qKey;
  if (!force) {
    var cached = kvGet(ck);
    if (cached && cached.m3u8Url) return cached;
  }
  try {
    var hr = UrlFetchApp.fetch('https://www.nicovideo.jp/watch/' + encodeURIComponent(cleanId), {
      headers: { 'User-Agent': NICO_API_HEADERS_GAS['User-Agent'], 'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8' },
      muteHttpExceptions: true
    });
    var ckHdr = extractSetCookieHeaderGas(hr);
    var html = hr.getContentText() || '';
    var m = html.match(/name="server-response"[^>]*content="([^"]+)"/) || html.match(/content="([^"]+)"[^>]*name="server-response"/);
    if (!m || !m[1]) return null;
    var parsed = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    var w = parsed && parsed.data && parsed.data.response && parsed.data.response['$watchV4'];
    var media = w && w.data && w.data.media;
    var ak = media && media.accessRightKey;
    var tid = w && w.data && w.data.client && w.data.client.watchTrackId;
    if (!ak || !tid || !media || !media.contents || !media.contents.videos || !media.contents.videos.length) return null;

    var avail = media.contents.videos.filter(function(v) { return v.isAvailable; });
    var videos = (avail.length ? avail : media.contents.videos).slice();
    var targetH = parseInt(qKey, 10) || 720;
    var getH = function(v) {
      var eh = Number(v.height || (v.metadata && v.metadata.resolution && v.metadata.resolution.height) || 0);
      if (eh > 0) return eh;
      var hm = String(v.id || '').match(/(\d+)p/);
      return hm ? parseInt(hm[1], 10) : 360;
    };
    videos.sort(function(a, b) { return getH(b) - getH(a) || (Number(b.bitRate) || 0) - (Number(a.bitRate) || 0); });
    var vChoice = videos.find(function(v) { return getH(v) <= targetH; }) || videos[videos.length - 1];
    var aChoice = (media.contents.audios || []).find(function(a) { return a.isAvailable; }) || (media.contents.audios && media.contents.audios[0]);

    var postRes = UrlFetchApp.fetch('https://nvapi.nicovideo.jp/v1/watch/' + encodeURIComponent(cleanId) + '/access-rights/hls?actionTrackId=' + encodeURIComponent(tid), {
      method: 'post',
      contentType: 'application/json',
      headers: Object.assign({}, NICO_API_HEADERS_GAS, {
        'X-Access-Right-Key': ak, 'X-Request-With': 'https://www.nicovideo.jp',
        Cookie: ckHdr, Referer: 'https://www.nicovideo.jp/watch/' + cleanId
      }),
      payload: JSON.stringify({ outputs: [[vChoice.id].concat(aChoice ? [aChoice.id] : [])] }),
      muteHttpExceptions: true
    });
    if (postRes.getResponseCode() >= 400) return null;
    var pCk = extractSetCookieHeaderGas(postRes);
    var pJson = JSON.parse(postRes.getContentText() || '{}');
    var m3u8Url = pJson && pJson.data && pJson.data.contentUrl;
    if (!m3u8Url) return null;
    var sess = { m3u8Url: m3u8Url, cookieHeader: [ckHdr, pCk].filter(Boolean).join('; ') };
    kvSet(ck, sess, 600);
    return sess;
  } catch (e) {
    return null;
  }
}

function handleNikonikoRouteGas(method, path, query, reqHeaders) {
  if (path === '/api/tools/nikoniko/ranking') {
    var genre = String(query.genre || 'all');
    var term = String(query.term || '24h');
    var j = gasFetchJson('https://nvapi.nicovideo.jp/v1/ranking/genre/' + encodeURIComponent(genre) + '?term=' + encodeURIComponent(term), { headers: NICO_API_HEADERS_GAS });
    var items = j && j.data && Array.isArray(j.data.items) ? j.data.items.slice(0, 24).map(mapNvapiItemGas) : [];
    if (items.length) return jsonResponse({ success: true, items: items, genre: genre, term: term });
    return jsonResponse({ success: false, items: [], error: 'ランキングを取得できませんでした' }, 502);
  }
  if (path === '/api/tools/nikoniko/search') {
    var nq = String(query.q || '').trim();
    if (!nq) return jsonResponse({ success: true, items: [], total: 0 });
    var sortMap = { v: 'viewCount', f: 'registeredAt', r: 'commentCount', m: 'mylistCount', l: 'likeCount' };
    var sk = sortMap[String(query.sort || 'v')] || 'viewCount';
    var pg = Math.max(1, parseInt(String(query.page || '1'), 10) || 1);
    var sj = gasFetchJson('https://nvapi.nicovideo.jp/v2/search/video?keyword=' + encodeURIComponent(nq) + '&sortKey=' + sk + '&sortOrder=desc&pageSize=24&page=' + pg, { headers: NICO_API_HEADERS_GAS });
    if (sj && sj.data) {
      var sItems = (sj.data.items || []).map(mapNvapiItemGas);
      return jsonResponse({ success: true, items: sItems, total: Number(sj.data.totalCount || sItems.length), hasNext: Boolean(sj.data.hasNext) });
    }
    return jsonResponse({ success: false, items: [], error: '検索に失敗しました' }, 502);
  }
  if (path.indexOf('/api/tools/nikoniko/video/') === 0) {
    var vId = sanitizeNicoIdGas(path.replace('/api/tools/nikoniko/video/', ''));
    var d = fetchNicoWatchV3Gas(vId);
    if (!d || !d.video) return jsonResponse({ success: false, error: '動画メタデータの取得に失敗しました' }, 404);
    var v = d.video;
    return jsonResponse({
      success: true,
      video: {
        id: vId, title: String(v.title || vId),
        channel: String((d.owner && d.owner.nickname) || (d.channel && d.channel.name) || 'ニコニコ動画'),
        channelAvatar: String((d.owner && d.owner.iconUrl) || (d.channel && d.channel.thumbnail && d.channel.thumbnail.url) || ''),
        thumbnail: String((v.thumbnail && (v.thumbnail.ogp || v.thumbnail.player || v.thumbnail.largeUrl || v.thumbnail.url)) || ''),
        duration: fmtDurSecGas(Number(v.duration || 0)), durationSeconds: Number(v.duration || 0),
        views: Number((v.count && v.count.view) || 0), commentCount: Number((v.count && v.count.comment) || 0),
        mylistCount: Number((v.count && v.count.mylist) || 0), likeCount: Number((v.count && v.count.like) || 0),
        description: stripHtmlTagsGas(v.description || ''),
        uploadedAt: v.registeredAt ? String(v.registeredAt).slice(0, 10).replace(/-/g, '/') : '',
        tags: Array.isArray(d.tag && d.tag.items) ? d.tag.items.map(function(t) { return String(t.name); }) : []
      }
    });
  }
  if (path.indexOf('/api/tools/nikoniko/comments/') === 0) {
    var cId = sanitizeNicoIdGas(path.replace('/api/tools/nikoniko/comments/', ''));
    var v3 = fetchNicoWatchV3Gas(cId);
    var nvc = v3 && v3.comment && v3.comment.nvComment;
    if (!nvc || !nvc.server || !nvc.threadKey) return jsonResponse({ success: true, comments: [] });
    try {
      var safeSrv = assertSafePublicHttpUrl(nvc.server, ['nicovideo.jp', 'nvcomment.nicovideo.jp']);
      var cr = UrlFetchApp.fetch(safeSrv.origin + '/v1/threads', {
        method: 'post', contentType: 'application/json', headers: NICO_API_HEADERS_GAS,
        payload: JSON.stringify({ params: nvc.params, threadKey: nvc.threadKey, additionals: {} }), muteHttpExceptions: true
      });
      if (cr.getResponseCode() >= 400) return jsonResponse({ success: true, comments: [] });
      var cj = JSON.parse(cr.getContentText() || '{}');
      var raw = [];
      ((cj.data && cj.data.threads) || []).forEach(function(th) {
        (th.comments || []).forEach(function(c) {
          if (typeof c.score === 'number' && c.score <= -10000) return;
          if (c.body) raw.push(c);
        });
      });
      raw.sort(function(a, b) { return (Number(a.vposMs) || 0) - (Number(b.vposMs) || 0); });
      var cmts = raw.slice(0, 800).map(function(c) {
        var col = '#FFFFFF', pos = 'naka', sz = 'medium';
        (c.commands || []).forEach(function(cmd) {
          var l = String(cmd || '').toLowerCase();
          if (l === 'ue' || l === 'shita') pos = l;
          else if (l === 'big' || l === 'small') sz = l;
          else if (/^#[0-9a-f]{6}$/i.test(l)) col = l;
          else if (NICO_COLOR_MAP_GAS[l]) col = NICO_COLOR_MAP_GAS[l];
        });
        return { id: String(c.id || c.vposMs), text: String(c.body), timeMs: Number(c.vposMs || 0), color: col, position: pos, size: sz };
      });
      return jsonResponse({ success: true, comments: cmts });
    } catch (e) { return jsonResponse({ success: true, comments: [] }); }
  }
  var mHls = path.match(/^\/api\/tools\/nikoniko\/hls\/([^/]+)\/master\.m3u8$/);
  if (mHls) {
    var hId = sanitizeNicoIdGas(mHls[1]);
    var hQ = String(query.quality || query.q || '720');
    var sessH = getNicoHlsSessionGas(hId, hQ, false);
    if (!sessH) return jsonResponse({ error: '動画ストリームを取得できませんでした' }, 502);
    var hrH = UrlFetchApp.fetch(sessH.m3u8Url, { headers: { 'User-Agent': NICO_API_HEADERS_GAS['User-Agent'], Referer: 'https://www.nicovideo.jp/', Cookie: sessH.cookieHeader }, muteHttpExceptions: true });
    if (hrH.getResponseCode() === 403 || hrH.getResponseCode() === 410) {
      sessH = getNicoHlsSessionGas(hId, hQ, true);
      if (!sessH) return jsonResponse({ error: 'Stream refresh failed' }, 502);
      hrH = UrlFetchApp.fetch(sessH.m3u8Url, { headers: { 'User-Agent': NICO_API_HEADERS_GAS['User-Agent'], Referer: 'https://www.nicovideo.jp/', Cookie: sessH.cookieHeader }, muteHttpExceptions: true });
    }
    if (hrH.getResponseCode() >= 400) return jsonResponse({ error: 'Upstream playlist error' }, hrH.getResponseCode());
    var rew = rewriteM3u8TextGas(hrH.getContentText(), sessH.m3u8Url, '/api/tools/nikoniko/hls/segment?id=' + encodeURIComponent(hId) + '&q=' + encodeURIComponent(hQ) + '&url=');
    return textResponse(rew, 'application/vnd.apple.mpegurl', 200, { 'Cache-Control': 'no-store' });
  }
  if (path === '/api/tools/nikoniko/hls/segment') {
    try {
      var sId = sanitizeNicoIdGas(query.id || 'sm9');
      var sQ = String(query.q || '720');
      var safeSeg = assertSafePublicHttpUrl(query.url || '', NICO_MEDIA_ALLOWLIST);
      var sCached = kvGet('nico_hls_' + sId + '_' + (sQ.replace(/\D/g, '') || '720'));
      var hdrS = { 'User-Agent': NICO_API_HEADERS_GAS['User-Agent'], Referer: 'https://www.nicovideo.jp/' };
      if (sCached && sCached.cookieHeader) hdrS.Cookie = sCached.cookieHeader;
      var rngS = getHeaderCI(reqHeaders, 'range');
      if (rngS) hdrS.Range = rngS;
      var sr = UrlFetchApp.fetch(safeSeg.href, { headers: hdrS, muteHttpExceptions: true });
      if (sr.getResponseCode() >= 400) return jsonResponse({ error: 'Segment error' }, sr.getResponseCode());
      var ctS = getHeaderCI(sr.getAllHeaders(), 'content-type') || 'video/mp4';
      if (ctS.indexOf('mpegurl') !== -1 || safeSeg.pathname.slice(-5) === '.m3u8') {
        var subM = rewriteM3u8TextGas(sr.getContentText(), safeSeg.href, '/api/tools/nikoniko/hls/segment?id=' + encodeURIComponent(sId) + '&q=' + encodeURIComponent(sQ) + '&url=');
        return textResponse(subM, 'application/vnd.apple.mpegurl', 200);
      }
      return binaryResponse(sr.getBlob().getBytes(), ctS, sr.getResponseCode() === 206 ? 206 : 200, { 'Content-Range': getHeaderCI(sr.getAllHeaders(), 'content-range') || '' });
    } catch (e) { return jsonResponse({ error: e.message }, 400); }
  }
  if (path === '/api/tools/nikoniko/live') {
    var lq = String(query.q || '').trim();
    var lSort = String(query.sort || 'viewCountDesc');
    var lOff = Math.max(0, parseInt(String(query.offset || '0'), 10) || 0);
    var lLim = Math.min(60, Math.max(1, parseInt(String(query.limit || '32'), 10) || 32));
    var apiL = lq
      ? ('https://live.nicovideo.jp/front/api/pages/search/v1/programs?keyword=' + encodeURIComponent(lq) + '&status=onair&sortOrder=' + encodeURIComponent(lSort) + '&offset=' + lOff + '&limit=' + lLim)
      : ('https://live.nicovideo.jp/front/api/pages/recent/v1/programs?offset=' + lOff + '&limit=' + lLim + '&sortOrder=' + (lSort === 'commentCountDesc' ? 'commentCount' : lSort === 'recentDesc' ? 'recent' : 'viewCount'));
    var lj = gasFetchJson(apiL, { headers: NICO_API_HEADERS_GAS });
    var rawL = (lj && lj.data && (lj.data.programs || lj.data)) || [];
    var itemsL = (Array.isArray(rawL) ? rawL : []).map(function(p) {
      return {
        id: String(p.nicoliveProgramId || p.id || '').toLowerCase(),
        title: String(p.title || '生放送'),
        thumbnail: String(p.listingThumbnail || ''),
        providerName: String((p.programProvider && p.programProvider.name) || '放送主'),
        providerAvatar: String((p.programProvider && p.programProvider.icon) || ''),
        watchCount: Number((p.statistics && p.statistics.watchCount) || 0),
        commentCount: Number((p.statistics && p.statistics.commentCount) || 0),
        liveCycle: 'ON_AIR'
      };
    }).filter(function(x) { return Boolean(x.id); });
    return jsonResponse({ success: true, items: itemsL, total: itemsL.length });
  }
  if (path.indexOf('/api/tools/nikoniko/live/info/') === 0) {
    var lvId = sanitizeNicoIdGas(path.replace('/api/tools/nikoniko/live/info/', '')).toLowerCase();
    try {
      var pr = UrlFetchApp.fetch('https://live.nicovideo.jp/watch/' + encodeURIComponent(lvId), { headers: NICO_API_HEADERS_GAS, muteHttpExceptions: true });
      var pm = (pr.getContentText() || '').match(/id="embedded-data"[^>]*data-props="([^"]+)"/);
      if (!pm) return jsonResponse({ success: false, error: '番組データを解析できませんでした' }, 404);
      var props = JSON.parse(pm[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
      var prog = props.program || {};
      return jsonResponse({
        success: true,
        program: {
          id: lvId, title: String(prog.title || lvId), description: stripHtmlTagsGas(prog.description || ''),
          status: String(prog.status || 'ON_AIR'),
          providerName: String((props.programBroadcaster && props.programBroadcaster.name) || '放送主'),
          providerAvatar: String((props.programBroadcaster && props.programBroadcaster.iconUrl) || ''),
          thumbnail: String((prog.thumbnail && (prog.thumbnail.large || prog.thumbnail.small)) || ''),
          watchCount: Number((prog.statistics && prog.statistics.watchCount) || 0),
          commentCount: Number((prog.statistics && prog.statistics.commentCount) || 0)
        }
      });
    } catch (e) { return jsonResponse({ success: false, error: e.message }, 502); }
  }
  if (path.indexOf('/api/tools/nikoniko/live/stop/') === 0) return jsonResponse({ success: true });
  if (path.indexOf('/api/tools/nikoniko/live/comments/') === 0) return jsonResponse({ success: true, comments: [], serverTime: Math.floor(Date.now() / 1000) });
  if (path.indexOf('/api/tools/nikoniko/live/hls/') === 0) {
    return jsonResponse({ error: 'GAS環境ではWebSocketが必要なニコニコ生放送ストリームには対応していません' }, 502);
  }
  return null;
}

// ==========================================
// 2. SoundCloak Helpers & Handler
// ==========================================
function getSoundCloudClientIdGas(force) {
  if (!force) {
    var c = kvGet('sc_client_id_gas');
    if (c && c.id) return c.id;
  }
  var r = UrlFetchApp.fetch('https://soundcloud.com/discover', { headers: { 'User-Agent': GAS_BROWSER_UA, 'Accept-Language': 'ja,en-US;q=0.9' }, muteHttpExceptions: true });
  var html = r.getContentText() || '';
  var hm = html.match(/"hydratable":"apiClient","data":\{"id":"([A-Za-z0-9]{32})"/);
  if (hm && hm[1]) { kvSet('sc_client_id_gas', { id: hm[1] }, 18000); return hm[1]; }
  var scripts = html.match(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js/g) || [];
  for (var i = scripts.length - 1; i >= Math.max(0, scripts.length - 6); i--) {
    try {
      var js = UrlFetchApp.fetch(scripts[i], { headers: { 'User-Agent': GAS_BROWSER_UA }, muteHttpExceptions: true }).getContentText() || '';
      var cm = js.match(/client_id\s*:\s*"([A-Za-z0-9]{32})"/) || js.match(/client_id=([A-Za-z0-9]{32})/);
      if (cm && cm[1]) { kvSet('sc_client_id_gas', { id: cm[1] }, 18000); return cm[1]; }
    } catch (e) {}
  }
  throw new Error('Could not resolve SoundCloud client_id');
}

function scApiFetchGas(pathQ) {
  var sep = pathQ.indexOf('?') !== -1 ? '&' : '?';
  var cid = getSoundCloudClientIdGas(false);
  var r = UrlFetchApp.fetch('https://api-v2.soundcloud.com' + pathQ + sep + 'client_id=' + encodeURIComponent(cid), {
    headers: { 'User-Agent': GAS_BROWSER_UA, Origin: 'https://soundcloud.com', Referer: 'https://soundcloud.com/' },
    muteHttpExceptions: true
  });
  if (r.getResponseCode() === 401 || r.getResponseCode() === 403) {
    cid = getSoundCloudClientIdGas(true);
    r = UrlFetchApp.fetch('https://api-v2.soundcloud.com' + pathQ + sep + 'client_id=' + encodeURIComponent(cid), {
      headers: { 'User-Agent': GAS_BROWSER_UA, Origin: 'https://soundcloud.com', Referer: 'https://soundcloud.com/' },
      muteHttpExceptions: true
    });
  }
  if (r.getResponseCode() >= 400) throw new Error('SoundCloud API HTTP ' + r.getResponseCode());
  return JSON.parse(r.getContentText() || '{}');
}

function rankScTranscodingsGas(transcodings) {
  var nonDrm = (Array.isArray(transcodings) ? transcodings : []).filter(function(t) {
    var pr = String((t && t.format && t.format.protocol) || '').toLowerCase();
    return t && t.url && pr !== 'ctr-encrypted-hls' && pr !== 'cbc-encrypted-hls';
  });
  function score(t) {
    var proto = String((t.format && t.format.protocol) || '').toLowerCase();
    var mime = String((t.format && t.format.mime_type) || '').toLowerCase();
    var preset = String(t.preset || '').toLowerCase();
    if (proto === 'progressive') {
      if (mime === 'audio/mpeg') return 100;
      if (mime.indexOf('mp4') !== -1) return 95;
      return 90;
    }
    if (proto === 'hls') {
      if (mime === 'audio/mpegurl' || preset.indexOf('abr_') === 0) return 10;
      if (preset.indexOf('aac_256') !== -1) return 88;
      if (preset.indexOf('aac_160') !== -1) return 85;
      if (mime.indexOf('mp4') !== -1 || preset.indexOf('aac_') !== -1) return 82;
      if (mime === 'audio/mpeg') return 75;
      if (mime.indexOf('ogg') !== -1) return 60;
      return 40;
    }
    return 20;
  }
  return nonDrm.slice().sort(function(a, b) { return score(b) - score(a); });
}

function mapScTrackGas(raw) {
  if (!raw) return null;
  var art = String(raw.artwork_url || (raw.user && raw.user.avatar_url) || '').replace('-large.', '-t500x500.').replace('-t50x50.', '-t500x500.');
  var trans = rankScTranscodingsGas((raw.media && raw.media.transcodings) || []);
  var chosen = trans[0] || null;
  return {
    id: String(raw.id || ''), title: String(raw.title || 'Untitled'),
    artist: String((raw.user && (raw.user.username || raw.user.full_name)) || 'Unknown Artist'),
    artistPermalink: String((raw.user && raw.user.permalink_url) || ''),
    permalinkUrl: String(raw.permalink_url || ''), artwork: art, genre: String(raw.genre || ''),
    durationMs: Number(raw.duration || raw.full_duration || 0),
    playbackCount: Number(raw.playback_count || 0), likesCount: Number(raw.likes_count || 0),
    waveformUrl: String(raw.waveform_url || ''), policy: String(raw.policy || 'ALLOW'),
    trackAuthorization: String(raw.track_authorization || ''),
    transcodingUrl: (chosen && chosen.url) ? String(chosen.url) : '',
    transcodingProtocol: (chosen && chosen.format && chosen.format.protocol) ? String(chosen.format.protocol) : '',
    transcodingMime: (chosen && chosen.format && chosen.format.mime_type) ? String(chosen.format.mime_type) : ''
  };
}

function handleSoundCloakRouteGas(method, path, query, reqHeaders) {
  if (path === '/api/tools/soundcloak/discover') {
    try {
      var tracks = [];
      var seen = {};
      try {
        var dMix = scApiFetchGas('/mixed-selections?limit=8&offset=0');
        var collections = Array.isArray(dMix && dMix.collection) ? dMix.collection : [];
        for (var ci = 0; ci < collections.length; ci++) {
          var pls = (collections[ci] && collections[ci].items && collections[ci].items.collection) || [];
          for (var pi = 0; pi < pls.length; pi++) {
            var pTracks = (pls[pi] && pls[pi].tracks) || [];
            for (var ti = 0; ti < pTracks.length; ti++) {
              var tr = pTracks[ti];
              if (tr && tr.title && tr.media && tr.media.transcodings && tr.media.transcodings.length && !seen[String(tr.id)]) {
                seen[String(tr.id)] = true;
                var mappedMix = mapScTrackGas(tr);
                if (mappedMix) tracks.push(mappedMix);
              }
            }
            if (tracks.length >= 24) break;
          }
          if (tracks.length >= 24) break;
        }
      } catch (eMix) {}

      if (!tracks.length) {
        try {
          var dChart = scApiFetchGas('/charts?kind=top&genre=soundcloud%3Agenres%3Aall-music&limit=24');
          ((dChart && dChart.collection) || []).forEach(function(e) {
            var tc = (e && e.track) || e;
            if (tc && tc.id && tc.media && tc.media.transcodings && tc.media.transcodings.length && !seen[String(tc.id)]) {
              seen[String(tc.id)] = true;
              var mappedC = mapScTrackGas(tc);
              if (mappedC) tracks.push(mappedC);
            }
          });
        } catch (eChart) {}
      }

      if (!tracks.length) {
        var sd = scApiFetchGas('/search/tracks?q=jpop%20electronic&limit=24&offset=0');
        ((sd && sd.collection) || []).forEach(function(ts) {
          if (ts && ts.id && ts.media && ts.media.transcodings && ts.media.transcodings.length && !seen[String(ts.id)]) {
            seen[String(ts.id)] = true;
            var mappedS = mapScTrackGas(ts);
            if (mappedS) tracks.push(mappedS);
          }
        });
      }
      return jsonResponse({ success: true, tracks: tracks.slice(0, 24) });
    } catch (e) { return jsonResponse({ success: false, error: e.message, tracks: [] }, 502); }
  }
  if (path === '/api/tools/soundcloak/search') {
    var q = String(query.q || '').trim();
    var kind = (query.kind === 'users' || query.kind === 'playlists') ? query.kind : 'tracks';
    if (!q) return jsonResponse({ success: true, tracks: [], users: [], playlists: [] });
    try {
      var sRes = scApiFetchGas('/search/' + kind + '?q=' + encodeURIComponent(q) + '&limit=24&offset=0');
      var col = sRes.collection || [];
      if (kind === 'tracks') return jsonResponse({ success: true, kind: 'tracks', tracks: col.map(mapScTrackGas).filter(Boolean) });
      if (kind === 'users') return jsonResponse({ success: true, kind: 'users', users: col.map(function(u) { return { id: String(u.id), username: String(u.username || ''), avatar: String(u.avatar_url || '').replace('-large.', '-t500x500.'), followersCount: Number(u.followers_count || 0), trackCount: Number(u.track_count || 0), permalinkUrl: String(u.permalink_url || '') }; }) });
      return jsonResponse({ success: true, kind: 'playlists', playlists: col.map(function(pl) { return { id: String(pl.id), title: String(pl.title || ''), artist: String((pl.user && pl.user.username) || ''), artwork: String(pl.artwork_url || '').replace('-large.', '-t500x500.'), trackCount: Number(pl.track_count || 0), tracks: (pl.tracks || []).map(mapScTrackGas).filter(Boolean) }; }) });
    } catch (e) { return jsonResponse({ success: false, error: e.message }, 502); }
  }
  if (path === '/api/tools/soundcloak/stream' || path === '/api/tools/soundcloak/download') {
    var tUrl = String(query.transcodingUrl || '').trim();
    var auth = String(query.auth || '').trim();
    var tId = String(query.id || '').trim();
    var proto = String(query.protocol || '').trim();
    try {
      if ((!tUrl || tUrl.indexOf('/abr_') !== -1) && tId) {
        var td = scApiFetchGas('/tracks/' + encodeURIComponent(tId));
        var mapped = mapScTrackGas(td);
        if (mapped) { tUrl = mapped.transcodingUrl; auth = mapped.trackAuthorization; proto = mapped.transcodingProtocol; }
      }
      var safeT = assertSafePublicHttpUrl(tUrl, SOUNDCLOUD_ALLOWLIST);
      var cid = getSoundCloudClientIdGas(false);
      var sepT = safeT.href.indexOf('?') !== -1 ? '&' : '?';
      var rUrl = safeT.href + sepT + 'client_id=' + encodeURIComponent(cid) + (auth ? '&track_authorization=' + encodeURIComponent(auth) : '');
      var rr = UrlFetchApp.fetch(rUrl, { headers: { 'User-Agent': GAS_BROWSER_UA, Origin: 'https://soundcloud.com', Referer: 'https://soundcloud.com/' }, muteHttpExceptions: true });
      if (rr.getResponseCode() === 401 || rr.getResponseCode() === 403) {
        cid = getSoundCloudClientIdGas(true);
        rUrl = safeT.href + sepT + 'client_id=' + encodeURIComponent(cid) + (auth ? '&track_authorization=' + encodeURIComponent(auth) : '');
        rr = UrlFetchApp.fetch(rUrl, { headers: { 'User-Agent': GAS_BROWSER_UA, Origin: 'https://soundcloud.com', Referer: 'https://soundcloud.com/' }, muteHttpExceptions: true });
      }
      var rj = JSON.parse(rr.getContentText() || '{}');
      var mediaUrl = rj.url || '';
      if (!mediaUrl) return jsonResponse({ success: false, error: 'ストリームを取得できませんでした' }, 404);
      var isHls = proto === 'hls' || mediaUrl.indexOf('.m3u8') !== -1;
      if (path === '/api/tools/soundcloak/stream') {
        return jsonResponse({
          success: true, isHls: isHls,
          playUrl: isHls ? ('/api/tools/soundcloak/hls?url=' + encodeURIComponent(mediaUrl)) : ('/api/tools/soundcloak/audio?url=' + encodeURIComponent(mediaUrl)),
          downloadUrl: '/api/tools/soundcloak/download?id=' + encodeURIComponent(tId) + '&transcodingUrl=' + encodeURIComponent(tUrl) + '&auth=' + encodeURIComponent(auth) + '&protocol=' + encodeURIComponent(proto)
        });
      }
      if (isHls) return jsonResponse({ success: false, error: 'GAS環境ではプログレッシブ音声トラックのみダウンロード可能です' }, 400);
      var safeM = assertSafePublicHttpUrl(mediaUrl, SOUNDCLOUD_ALLOWLIST);
      var ar = UrlFetchApp.fetch(safeM.href, { headers: { 'User-Agent': GAS_BROWSER_UA }, muteHttpExceptions: true });
      var label = String(query.title || ('soundcloak-' + (tId || 'track'))).replace(/[\\/:*?"<>|]/g, '_');
      return binaryResponse(ar.getBlob().getBytes(), getHeaderCI(ar.getAllHeaders(), 'content-type') || 'audio/mpeg', 200, {
        'Content-Disposition': 'attachment; filename="soundcloak.mp3"; filename*=UTF-8\'\'' + encodeURIComponent(label + '.mp3')
      });
    } catch (e) { return jsonResponse({ success: false, error: e.message }, 502); }
  }
  if (path === '/api/tools/soundcloak/hls') {
    try {
      var safeH = assertSafePublicHttpUrl(query.url || '', SOUNDCLOUD_ALLOWLIST);
      var hr = UrlFetchApp.fetch(safeH.href, { headers: { 'User-Agent': GAS_BROWSER_UA }, muteHttpExceptions: true });
      return textResponse(rewriteM3u8TextGas(hr.getContentText(), safeH.href, '/api/tools/soundcloak/audio?url='), 'application/vnd.apple.mpegurl', 200);
    } catch (e) { return jsonResponse({ error: e.message }, 400); }
  }
  if (path === '/api/tools/soundcloak/audio') {
    try {
      var safeA = assertSafePublicHttpUrl(query.url || '', SOUNDCLOUD_ALLOWLIST);
      var hA = { 'User-Agent': GAS_BROWSER_UA };
      var rngA = getHeaderCI(reqHeaders, 'range');
      if (rngA) hA.Range = rngA;
      var arA = UrlFetchApp.fetch(safeA.href, { headers: hA, muteHttpExceptions: true });
      return binaryResponse(arA.getBlob().getBytes(), getHeaderCI(arA.getAllHeaders(), 'content-type') || 'audio/mpeg', arA.getResponseCode() === 206 ? 206 : 200, {
        'Accept-Ranges': 'bytes', 'Content-Range': getHeaderCI(arA.getAllHeaders(), 'content-range') || ''
      });
    } catch (e) { return jsonResponse({ error: e.message }, 400); }
  }
  return null;
}

// ==========================================
// 3. Embedded Tools Proxy (Choco-Abema, Static GitHub, Proxy Apps)
// ==========================================
var CHOCO_FALLBACK_WORKERS = [
  'https://abema3.kuru-api-a64.workers.dev',
  'https://crimson-mouse-52ee.kuru-api-a64.workers.dev',
  'https://cf-all.a0966a-4e1.workers.dev'
];
var STATIC_GH_APPS = {
  kankin: { owner: 'na8526130-cell', repo: 'kankin', branch: 'main', baseDir: 'Win_game/www', defaultEntry: 'index.html' },
  aaaao: { owner: 'na8526130-cell', repo: 'Aaaao', branch: 'main', baseDir: 'GameDataFiles', defaultEntry: 'index.html' },
  kinokonun: { owner: 'na8526130-cell', repo: 'kinokonun', branch: 'main', baseDir: 'www', defaultEntry: 'index.html' },
  kawaiihakowaseru: { owner: 'renrender0209', repo: 'kawaiihakowaseru', branch: 'main', baseDir: 'www', defaultEntry: 'index.html' },
  aaaa: { owner: 'renrender0209', repo: 'aaaa', branch: 'main', baseDir: '', defaultEntry: 'index.html' },
  'cloudmoon-io': { owner: 'na8526130-cell', repo: 'cloudmoonapp.github.io', branch: 'main', baseDir: '', defaultEntry: 'ja/index.html', rewriteRoot: true },
  'cloudmoon-web': { owner: 'myproxy0108-prog', repo: 'cloudmoon', branch: 'main', baseDir: '', defaultEntry: 'index.html', rewriteRoot: true }
};
var PROXY_APP_SPECS = {
  mangarw: { slug: 'mangarw', label: 'MangaRW v2', origins: ['https://mangarw.com'], hostRe: /https?:\/\/[a-z0-9.-]*mangarw\.com/gi, referer: 'https://mangarw.com', b64Img: true },
  momonga: { slug: 'momonga', label: 'Momon-ga', origins: ['https://momonga-km.com'], hostRe: /https?:\/\/(?:[a-z0-9.-]*\.)?momonga-km\.com/gi, referer: 'https://momonga-km.com', b64Img: true },
  garticphone: { slug: 'garticphone', label: 'Gartic Phone', origins: ['https://grt-ph0n.nemu0001.workers.dev', 'https://grt-nemu.myproxy0108.workers.dev', 'https://garticphone.com'], hostRe: /https?:\/\/(?:grt-ph0n\.nemu0001\.workers\.dev|grt-nemu\.myproxy0108\.workers\.dev|grt\.72016\.workers\.dev|garticphone\.com)/gi }
};

function getChocoWorkersGas() {
  var cached = kvGet('choco_workers_gas_v1');
  if (Array.isArray(cached) && cached.length) return cached;
  var out = [];
  var keyBytes = Utilities.newBlob('choco', 'text/plain').getBytes();
  try {
    var list = gasFetchJson('https://raw.githubusercontent.com/kuru-bana/Link-list/refs/heads/main/proxy/worker/abema.json', { headers: { 'User-Agent': GAS_BROWSER_UA } });
    var rawArr = Array.isArray(list) ? list : (list && Array.isArray(list.workers) ? list.workers : []);
    rawArr.forEach(function(item) {
      if (typeof item !== 'string' || !item.trim()) return;
      try {
        var origin = '';
        if (item.indexOf('http') === 0) {
          origin = assertSafePublicHttpUrl(item, ['workers.dev']).origin;
        } else {
          var raw = Utilities.base64Decode(item.trim().replace(/-/g, '+').replace(/_/g, '/'));
          var xorOut = [];
          for (var i = 0; i < raw.length; i++) {
            var u = (raw[i] & 0xff) ^ (keyBytes[i % keyBytes.length] & 0xff);
            xorOut.push(u > 127 ? u - 256 : u);
          }
          var decoded = Utilities.newBlob(xorOut).getDataAsString('UTF-8').trim();
          for (var r = 0; r < 6 && !/^https?:\/\//i.test(decoded); r++) {
            decoded = Utilities.newBlob(Utilities.base64Decode(decoded.replace(/-/g, '+').replace(/_/g, '/'))).getDataAsString('UTF-8').trim();
          }
          origin = assertSafePublicHttpUrl(decoded, ['workers.dev']).origin;
        }
        if (origin && !out.some(function(w) { return w.origin === origin; })) {
          out.push({ name: '鯖 ' + (out.length + 1), origin: origin });
        }
      } catch (e) {}
    });
  } catch (e) {}
  if (!out.length) out = CHOCO_FALLBACK_WORKERS.map(function(o, i) { return { name: '鯖 ' + (i + 1), origin: o }; });
  kvSet('choco_workers_gas_v1', out, 900);
  return out;
}

function patchChocoHtmlGas(html, fromOrigin) {
  var pfx = '/api/tools-app/choco-abema';
  var out = String(html || '').split(fromOrigin).join(pfx).split(fromOrigin.replace(/^http/i, 'ws')).join(pfx);
  out = out.replace(/(\bxlink:href\s*=\s*["'])(\/(?!\/|api\/tools-app\/)[^"']*)/gi, function(_m, pr, rel) {
    var hIdx = rel.indexOf('#');
    var p = hIdx === -1 ? rel : rel.slice(0, hIdx);
    var h = hIdx === -1 ? '' : rel.slice(hIdx);
    return pr + pfx + '/' + Utilities.base64EncodeWebSafe('https://abema.tv' + p) + '/' + h;
  });
  if (out.indexOf('window.__px') !== -1) {
    out = out
      .replace(/(\(function\s*\(REAL,\s*PROXY(?:,\s*[^)]*)?\)\s*\{\s*)(if\s*\(window\.__px\))/, '$1if (PROXY && PROXY.charAt(0) === \'/\') { PROXY = location.origin + PROXY; } $2')
      .replace('if (!ok || window.top !== window) return;', 'if (!ok) return;')
      .replace('var SPOOF = window.top === window;', 'var SPOOF = /(^|\\.)(abema\\.tv|abema\\.io|ameba\\.jp)$/i.test(new NU(REAL).hostname);');
  }
  return out;
}

function handleChocoAbemaGas(method, path, query, rawBodyStr, reqHeaders) {
  var workers = getChocoWorkersGas();
  var cache = CacheService.getScriptCache();
  if (path === '/api/tools-app/choco-abema/__servers/status') {
    var wSel = String(query.w || '');
    var picked = workers.find(function(w) { return w.name === wSel; }) || workers[0];
    var t0 = Date.now();
    try {
      var r = UrlFetchApp.fetch(picked.origin + '/__info?json', { headers: { Accept: 'application/json', 'User-Agent': 'Choco-Abema-proxy-server/1.0' }, muteHttpExceptions: true });
      var ms = Date.now() - t0;
      if (r.getResponseCode() !== 200) return jsonResponse({ ok: false, status: r.getResponseCode(), ms: ms });
      var info = JSON.parse(r.getContentText() || '{}');
      return jsonResponse({ ok: Boolean(info.execution), status: 200, ms: ms, colo: (info.execution && info.execution.colo) || '', place: (info.execution && info.execution.name) || '', inJapan: Boolean(info.inJapan), egress: info.egress || null });
    } catch (e) { return jsonResponse({ ok: false, status: 0, ms: Date.now() - t0, error: '応答なし' }); }
  }
  if (path === '/api/tools-app/choco-abema/__select') {
    var selW = workers.find(function(w) { return w.name === String(query.w || ''); });
    if (selW) cache.put('ZM_CHOCO_ABEMA_WORKER', selW.origin, 21600);
    path = '/api/tools-app/choco-abema/';
  }
  if (path === '/api/tools-app/choco-abema/__servers') {
    var curOrigin = cache.get('ZM_CHOCO_ABEMA_WORKER') || workers[0].origin;
    var cards = workers.map(function(w) {
      var cur = w.origin === curOrigin;
      return '<li class="card' + (cur ? ' cur' : '') + '" data-w="' + w.name + '"><span class="dot"></span><div class="main"><div class="name">' + w.name + (cur ? '<span class="badge">選択中</span>' : '') + '</div><div class="st">確認中…</div></div><a class="btn' + (cur ? ' ghost' : '') + '" href="/api/tools-app/choco-abema/__select?w=' + encodeURIComponent(w.name) + '">' + (cur ? 'このまま入る' : 'この鯖で入る') + '</a></li>';
    }).join('');
    var sHtml = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Choco-Abema サーバー選択</title><style>body{margin:0;background:#070709;color:#f4f4f5;font-family:system-ui,sans-serif;padding:24px 16px}.wrap{max-width:640px;margin:0 auto}.card{display:flex;align-items:center;gap:12px;padding:13px 14px;border-radius:12px;background:#111116;border:1px solid #27272a;margin-bottom:10px}.card.cur{border-color:#ef1d36;background:#191015}.main{flex:1}.st{font-size:12px;color:#a1a1aa;margin-top:4px}.badge{margin-left:8px;font-size:10px;padding:2px 6px;border-radius:6px;background:rgba(239,29,54,.2);color:#fca5a5}.btn{padding:8px 14px;border-radius:9px;background:#ef1d36;color:#fff;text-decoration:none;font-size:12px;font-weight:700}.btn.ghost{background:#27272a}</style></head><body><div class="wrap"><h2>Choco-Abema サーバー選択</h2><ul style="list-style:none;padding:0">' + cards + '</ul></div><script>(function(){document.querySelectorAll(".card").forEach(function(li){fetch("/api/tools-app/choco-abema/__servers/status?w="+encodeURIComponent(li.dataset.w)).then(function(r){return r.json();}).then(function(d){li.querySelector(".st").textContent=d.ok?(d.inJapan?"日本 ":"")+d.colo+" ("+d.ms+" ms)":"停止中の可能性";}).catch(function(){});});})();</script></body></html>';
    return textResponse(sHtml, 'text/html; charset=utf-8', 200, { 'Cache-Control': 'no-store' });
  }
  var prefOrigin = cache.get('ZM_CHOCO_ABEMA_WORKER');
  var ordered = prefOrigin ? [prefOrigin].concat(workers.map(function(w) { return w.origin; }).filter(function(o) { return o !== prefOrigin; })) : workers.map(function(w) { return w.origin; });
  var tail = path.replace(/^\/api\/tools-app\/choco-abema\/?/, '');
  var rel = '/' + tail.replace(/^\/+/, '');
  var qs = Object.keys(query).filter(function(k) { return k !== 'mirror' && k !== '_v'; }).map(function(k) { return encodeURIComponent(k) + '=' + encodeURIComponent(query[k]); }).join('&');
  var relQ = rel + (qs ? '?' + qs : '');
  for (var i = 0; i < ordered.length; i++) {
    try {
      var opt = { method: method.toLowerCase(), headers: { 'User-Agent': getHeaderCI(reqHeaders, 'user-agent') || GAS_BROWSER_UA, Accept: getHeaderCI(reqHeaders, 'accept') || '*/*', Origin: ordered[i], Referer: ordered[i] + '/' }, followRedirects: false, muteHttpExceptions: true };
      if (method !== 'GET' && method !== 'HEAD' && rawBodyStr) opt.payload = decodeGasBodyBytes(rawBodyStr);
      var ur = UrlFetchApp.fetch(ordered[i] + relQ, opt);
      var st = ur.getResponseCode();
      if (st === 429 || st >= 500) continue;
      var ct = getHeaderCI(ur.getAllHeaders(), 'content-type') || 'text/html; charset=utf-8';
      if (/text\/html|javascript|text\/css|application\/json|mpegurl/i.test(ct)) {
        var txt = ur.getContentText();
        if (rel === '/' && txt.indexOf('このサービスはお住まいの地域からはご利用になれません') !== -1) continue;
        cache.put('ZM_CHOCO_ABEMA_WORKER', ordered[i], 21600);
        return textResponse(ct.indexOf('text/html') !== -1 ? patchChocoHtmlGas(txt, ordered[i]) : txt.split(ordered[i]).join('/api/tools-app/choco-abema'), ct, st);
      }
      return binaryResponse(ur.getBlob().getBytes(), ct, st);
    } catch (e) {}
  }
  return textResponse('<!doctype html><html lang="ja"><body style="background:#09090b;color:#f4f4f5;display:flex;align-items:center;justify-content:center;min-height:100vh;font-family:sans-serif"><div style="text-align:center"><h3>Choco-Abema 接続待機中</h3><a href="/api/tools-app/choco-abema/__servers" style="color:#ef1d36;font-weight:700">サーバーを選択</a></div></body></html>', 'text/html; charset=utf-8', 200);
}

function rewriteStaticHtmlGas(html, mountBase) {
  var out = String(html || '').replace(/(\b(?:href|src|action|poster|data-src)\s*=\s*["'])\/(?!\/|api\/tools-app\/)/gi, '$1' + mountBase).replace(/url\(\s*(['"]?)\/(?!\/|api\/tools-app\/)/gi, 'url($1' + mountBase);
  if (!/<(?:!doctype|html|head|body)\b/i.test(out)) return out;
  var inj = '<base href="' + mountBase + '"><script>(function(){try{var b=' + JSON.stringify(mountBase) + ';function rw(u){return(typeof u==="string"&&u.charAt(0)==="/"&&u.indexOf("//")!==0&&u.indexOf(b)!==0&&u.indexOf("/api/tools-app/")!==0)?(b+u.replace(/^\\/+/,"")):u;}var rf=window.fetch;if(rf)window.fetch=function(i,n){return rf.call(this,typeof i==="string"?rw(i):i,n);};}catch(e){}})();</script>';
  return /<head[^>]*>/i.test(out) ? out.replace(/<head[^>]*>/i, function(m) { return m + '\n' + inj; }) : (inj + '\n' + out);
}

function dispatchToolsRoute(method, path, query, body, rawBodyStr, reqHeaders) {
  if (path.indexOf('/api/tools/nikoniko/') === 0) return handleNikonikoRouteGas(method, path, query, reqHeaders);
  if (path.indexOf('/api/tools/soundcloak/') === 0) return handleSoundCloakRouteGas(method, path, query, reqHeaders);
  if (path === '/api/tools-app/choco-abema' || path.indexOf('/api/tools-app/choco-abema/') === 0) {
    return handleChocoAbemaGas(method, path, query, rawBodyStr, reqHeaders);
  }
  var mApp = path.match(/^\/api\/tools-app\/([^/]+)(\/.*)?$/);
  if (!mApp) return null;
  var slug = mApp[1];
  var tail = (mApp[2] || '').replace(/^\/+/, '');
  var mountBase = '/api/tools-app/' + slug + '/';

  if (STATIC_GH_APPS[slug]) {
    var cfg = STATIC_GH_APPS[slug];
    var rel = tail || cfg.defaultEntry;
    if (slug === 'cloudmoon-io' && rel === 'ja') rel = 'ja/index.html';
    if (slug === 'cloudmoon-web' && /^play/i.test(rel)) rel = 'play-260605.html';
    var fullRel = (cfg.baseDir ? cfg.baseDir + '/' : '') + rel;
    var ghUrl = 'https://raw.githubusercontent.com/' + cfg.owner + '/' + cfg.repo + '/' + cfg.branch + '/' + fullRel.split('/').map(encodeURIComponent).join('/');
    var gr = UrlFetchApp.fetch(ghUrl, { headers: { 'User-Agent': GAS_BROWSER_UA }, muteHttpExceptions: true });
    if (gr.getResponseCode() >= 400) {
      ghUrl = 'https://cdn.jsdelivr.net/gh/' + cfg.owner + '/' + cfg.repo + '@' + cfg.branch + '/' + fullRel.split('/').map(encodeURIComponent).join('/');
      gr = UrlFetchApp.fetch(ghUrl, { headers: { 'User-Agent': GAS_BROWSER_UA }, muteHttpExceptions: true });
    }
    if (gr.getResponseCode() >= 400) return textResponse('Asset not found (' + rel + ')', 'text/plain', 404);
    var extM = rel.toLowerCase().match(/\.[a-z0-9]+$/);
    var mimeMap = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg' };
    var ct = mimeMap[extM ? extM[0] : '.html'] || 'application/octet-stream';
    if (ct.indexOf('text/') === 0 || ct.indexOf('javascript') !== -1 || ct.indexOf('json') !== -1 || ct.indexOf('svg') !== -1) {
      var txt = gr.getContentText();
      if (ct.indexOf('text/html') !== -1) txt = rewriteStaticHtmlGas(txt, mountBase);
      return textResponse(txt, ct, 200);
    }
    return binaryResponse(gr.getBlob().getBytes(), ct, 200);
  }

  var spec = PROXY_APP_SPECS[slug];
  if (spec) {
    if (tail === '_img_b64_/' || tail === '_img_b64_') {
      try {
        var safeI = assertSafePublicHttpUrl(query.url || '');
        var ir = UrlFetchApp.fetch(safeI.href, { headers: { 'User-Agent': GAS_BROWSER_UA, Referer: (spec.referer || spec.origins[0]) + '/' }, muteHttpExceptions: true });
        if (ir.getResponseCode() >= 400) return jsonResponse({ error: 'Image unavailable' }, 502);
        var ib = ir.getBlob();
        return jsonResponse({ dataUri: 'data:' + (ib.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(ib.getBytes()) });
      } catch (e) { return jsonResponse({ error: e.message }, 400); }
    }
    if (slug === 'mangarw' && (tail === '_img_/' || tail === '_img_')) {
      try {
        var safeM = assertSafePublicHttpUrl(query.url || '');
        var mr = UrlFetchApp.fetch(safeM.href, { headers: { Referer: 'https://mangarw.com/', 'User-Agent': GAS_BROWSER_UA }, muteHttpExceptions: true });
        return binaryResponse(mr.getBlob().getBytes(), mr.getBlob().getContentType() || 'image/jpeg', mr.getResponseCode());
      } catch (e) { return jsonResponse({ error: e.message }, 400); }
    }
    var qsP = Object.keys(query).filter(function(k) { return k !== 'mirror' && k !== '_v'; }).map(function(k) { return encodeURIComponent(k) + '=' + encodeURIComponent(query[k]); }).join('&');
    for (var o = 0; o < spec.origins.length; o++) {
      try {
        var safeO = assertSafePublicHttpUrl(spec.origins[o]);
        var optP = { method: method.toLowerCase(), headers: { 'User-Agent': GAS_BROWSER_UA, Accept: '*/*', Referer: (spec.referer || safeO.origin) + '/' }, muteHttpExceptions: true };
        if (method !== 'GET' && method !== 'HEAD' && rawBodyStr) optP.payload = decodeGasBodyBytes(rawBodyStr);
        var pr = UrlFetchApp.fetch(safeO.origin + '/' + tail + (qsP ? '?' + qsP : ''), optP);
        if ((pr.getResponseCode() === 403 || pr.getResponseCode() === 503) && spec.origins.length > 1) continue;
        var pCt = getHeaderCI(pr.getAllHeaders(), 'content-type') || 'text/html; charset=utf-8';
        if (pCt.indexOf('text/html') !== -1) {
          var h = pr.getContentText().replace(spec.hostRe, mountBase.replace(/\/$/, ''));
          return textResponse(rewriteStaticHtmlGas(h, mountBase), 'text/html; charset=utf-8', pr.getResponseCode());
        }
        return binaryResponse(pr.getBlob().getBytes(), pCt, pr.getResponseCode());
      } catch (e) {}
    }
    return textResponse('<!doctype html><html lang="ja"><body style="background:#09090b;color:#f4f4f5;display:flex;align-items:center;justify-content:center;min-height:100vh;font-family:sans-serif"><div style="text-align:center"><h3>' + spec.label + ' ミラー接続待機中</h3><a href="' + mountBase + '?mirror=1" style="color:#ef1d36">別ミラーで再試行</a></div></body></html>', 'text/html; charset=utf-8', 200);
  }
  return null;
}
