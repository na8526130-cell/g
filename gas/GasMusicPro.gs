/**
 * Kaito Music GAS - Music Pro, Discovery, Lyrics Translate, AI Playlist, Podcasts & Safe URL Helpers
 */

var GAS_BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
var GAS_MAX_BINARY_BYTES = 24 * 1024 * 1024;

function parseHttpUrl(rawUrl) {
  var s = String(rawUrl || '').trim();
  var m = s.match(/^(https?):\/\/([^\/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i);
  if (!m) return null;
  var protocol = m[1].toLowerCase() + ':';
  var authority = m[2];
  var atIdx = authority.indexOf('@');
  if (atIdx !== -1) authority = authority.slice(atIdx + 1);
  var hostLower = authority.toLowerCase();
  var portIdx = hostLower.lastIndexOf(':');
  var hostname = (portIdx !== -1 && hostLower.indexOf(']') === -1) ? hostLower.slice(0, portIdx) : hostLower;
  var pathStr = m[3] || '/';
  var search = m[4] || '';
  var hash = m[5] || '';
  return {
    protocol: protocol,
    host: hostLower,
    hostname: hostname.replace(/^\[|\]$/g, ''),
    origin: protocol + '//' + hostLower,
    pathname: pathStr,
    search: search,
    hash: hash,
    href: protocol + '//' + hostLower + pathStr + search + hash
  };
}

function resolveRelUrl(rel, baseUrl) {
  var r = String(rel || '').trim();
  if (!r) return baseUrl;
  if (/^https?:\/\//i.test(r)) return r;
  var base = parseHttpUrl(baseUrl);
  if (!base) return r;
  if (r.indexOf('//') === 0) return base.protocol + r;
  if (r.charAt(0) === '/') return base.origin + r;
  if (r.charAt(0) === '?') return base.origin + base.pathname + r;
  var dir = base.pathname.replace(/\/[^\/]*$/, '/');
  var stacked = (dir + r).split('/');
  var out = [];
  for (var i = 0; i < stacked.length; i++) {
    var seg = stacked[i];
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return base.origin + '/' + out.join('/');
}

function assertSafePublicHttpUrl(rawUrl, allowlist) {
  var u = parseHttpUrl(rawUrl);
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) {
    throw new Error('Only http/https URLs are allowed');
  }
  var h = u.hostname;
  if (!h || h === 'localhost' || h === '0.0.0.0' || /\.local$/i.test(h) || /\.internal$/i.test(h)) {
    throw new Error('Blocked local/internal host');
  }
  if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|fe80)/i.test(h)) {
    throw new Error('Blocked private IP range');
  }
  if (Array.isArray(allowlist) && allowlist.length > 0) {
    var ok = allowlist.some(function(dom) {
      var d = String(dom).toLowerCase();
      return h === d || h.slice(-(d.length + 1)) === '.' + d;
    });
    if (!ok) throw new Error('Host not in allowlist: ' + h);
  }
  return u;
}

function getHeaderCI(headersObj, name) {
  if (!headersObj || typeof headersObj !== 'object') return '';
  var target = String(name || '').toLowerCase();
  var keys = Object.keys(headersObj);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === target) {
      var val = headersObj[keys[i]];
      return Array.isArray(val) ? String(val[val.length - 1] || '') : String(val || '');
    }
  }
  return '';
}

function binaryResponse(bytes, contentType, status, extraHeaders) {
  var h = Object.assign({ 'Content-Type': contentType || 'application/octet-stream' }, extraHeaders || {});
  if (bytes && bytes.length > GAS_MAX_BINARY_BYTES) {
    return jsonResponse({ error: 'ファイルサイズがGASプロキシ上限(24MB)を超えています' }, 413);
  }
  return {
    status: status || 200,
    headers: h,
    base64Body: Utilities.base64Encode(bytes || [])
  };
}

function textResponse(text, contentType, status, extraHeaders) {
  var h = Object.assign({ 'Content-Type': contentType || 'text/plain; charset=utf-8' }, extraHeaders || {});
  return {
    status: status || 200,
    headers: h,
    rawText: String(text == null ? '' : text)
  };
}

function decodeGasBodyBytes(bodyStr) {
  if (!bodyStr) return [];
  if (String(bodyStr).indexOf('__GAS_B64__:') === 0) {
    return Utilities.base64Decode(String(bodyStr).slice(12));
  }
  return Utilities.newBlob(String(bodyStr), 'application/octet-stream').getBytes();
}

function gasFetchJson(url, opts) {
  try {
    var res = UrlFetchApp.fetch(url, Object.assign({ muteHttpExceptions: true }, opts || {}));
    if (res.getResponseCode() >= 400) return null;
    var txt = res.getContentText() || '';
    if (txt.trim().charAt(0) !== '{' && txt.trim().charAt(0) !== '[') return null;
    return JSON.parse(txt);
  } catch (e) {
    return null;
  }
}

// ==========================================
// Regional InnerTube & Artist Social Links
// ==========================================
function normalizeRegionCode(raw) {
  var u = String(raw || 'JP').trim().toUpperCase();
  return (u === 'US' || u === 'KR' || u === 'GB' || u === 'GLOBAL') ? u : 'JP';
}

function getYtMusicClientConfigGas(forceRefresh) {
  var cacheKey = 'ytm_client_cfg_gas_v2';
  if (!forceRefresh) {
    var cached = kvGet(cacheKey);
    if (cached && cached.clientVersion && cached.visitorData) return cached;
  }
  var cfg = {
    clientVersion: '1.20261208.11.00',
    visitorData: '',
    apiKey: ''
  };
  try {
    var htmlRes = UrlFetchApp.fetch('https://music.youtube.com/?hl=ja&gl=JP', {
      headers: {
        'User-Agent': GAS_BROWSER_UA,
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
        'Cookie': 'SOCS=CAI'
      },
      muteHttpExceptions: true
    });
    if (htmlRes.getResponseCode() === 200) {
      var html = htmlRes.getContentText() || '';
      var vm = html.match(/"VISITOR_DATA":"([^"]+)"/);
      var cm = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
      var km = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
      if (vm && vm[1]) cfg.visitorData = vm[1];
      if (cm && cm[1]) cfg.clientVersion = cm[1];
      if (km && km[1]) cfg.apiKey = km[1];
    }
  } catch (e) {}

  if (!cfg.visitorData) {
    try {
      var vRes = UrlFetchApp.fetch('https://youtubei.googleapis.com/youtubei/v1/visitor_id?prettyPrint=false', {
        method: 'post',
        contentType: 'application/json',
        headers: {
          'User-Agent': GAS_BROWSER_UA,
          'Origin': 'https://music.youtube.com',
          'Referer': 'https://music.youtube.com/',
          'Cookie': 'SOCS=CAI'
        },
        payload: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: cfg.clientVersion,
              hl: 'ja',
              gl: 'JP'
            }
          }
        }),
        muteHttpExceptions: true
      });
      if (vRes.getResponseCode() === 200) {
        var vj = JSON.parse(vRes.getContentText() || '{}');
        if (vj && vj.responseContext && vj.responseContext.visitorData) {
          cfg.visitorData = vj.responseContext.visitorData;
        }
      }
    } catch (e2) {}
  }

  if (cfg.visitorData || cfg.apiKey) {
    kvSet(cacheKey, cfg, 1800);
  }
  return cfg;
}

function getRegionLocaleGas(gl) {
  var r = normalizeRegionCode(gl);
  return r === 'US' || r === 'GLOBAL' ? { hl: 'en', gl: 'US' }
    : r === 'KR' ? { hl: 'ko', gl: 'KR' }
    : r === 'GB' ? { hl: 'en', gl: 'GB' }
    : { hl: 'ja', gl: 'JP' };
}

function ytMusicPostWithRegion(endpoint, payload, gl, throwOnError) {
  var locale = getRegionLocaleGas(gl);
  var cfg = getYtMusicClientConfigGas(false);
  var hosts = ['music.youtube.com', 'youtubei.googleapis.com'];
  var lastErr = null;

  for (var attempt = 0; attempt < 2; attempt++) {
    if (attempt === 1) {
      cfg = getYtMusicClientConfigGas(true);
    }
    for (var hi = 0; hi < hosts.length; hi++) {
      var host = hosts[hi];
      var clientObj = {
        clientName: 'WEB_REMIX',
        clientVersion: cfg.clientVersion || '1.20261208.11.00',
        hl: locale.hl,
        gl: locale.gl
      };
      if (cfg.visitorData) clientObj.visitorData = cfg.visitorData;
      var body = Object.assign({
        context: { client: clientObj }
      }, payload || {});
      var headers = {
        'User-Agent': GAS_BROWSER_UA,
        'Accept-Language': locale.hl + ',en-US;q=0.9,en;q=0.8',
        'Origin': 'https://music.youtube.com',
        'Referer': 'https://music.youtube.com/',
        'X-Origin': 'https://music.youtube.com',
        'X-Goog-Api-Format-Version': '2',
        'Cookie': 'SOCS=CAI'
      };
      if (cfg.visitorData) headers['X-Goog-Visitor-Id'] = cfg.visitorData;
      var url = 'https://' + host + '/youtubei/v1/' + endpoint + '?prettyPrint=false' + (cfg.apiKey ? ('&key=' + encodeURIComponent(cfg.apiKey)) : '');
      try {
        var res = UrlFetchApp.fetch(url, {
          method: 'post',
          contentType: 'application/json',
          headers: headers,
          payload: JSON.stringify(body),
          muteHttpExceptions: true
        });
        var status = res.getResponseCode();
        if (status >= 200 && status < 300) {
          var parsed = JSON.parse(res.getContentText() || '{}');
          if (parsed && !parsed.error) return parsed;
          lastErr = new Error((parsed && parsed.error && parsed.error.message) || ('InnerTube API error'));
        } else {
          lastErr = new Error('InnerTube HTTP ' + status);
        }
      } catch (e) {
        lastErr = e;
      }
    }
  }
  if (throwOnError && lastErr) throw lastErr;
  return {};
}

function parseWebVideoRendererGas(v) {
  if (!v || !v.videoId) return null;
  var title = extractRunsText(v.title);
  if (!title) return null;
  var ownerRuns = (v.ownerText && v.ownerText.runs) || (v.longBylineText && v.longBylineText.runs) || [];
  var artist = normalizeArtistName(extractRunsText(v.ownerText) || extractRunsText(v.longBylineText) || 'Artist');
  var artistId = (ownerRuns[0] && ownerRuns[0].navigationEndpoint && ownerRuns[0].navigationEndpoint.browseEndpoint && ownerRuns[0].navigationEndpoint.browseEndpoint.browseId) || undefined;
  var duration = extractRunsText(v.lengthText);
  return {
    id: v.videoId,
    videoId: v.videoId,
    browseId: '',
    title: title,
    artist: artist,
    artistId: artistId,
    album: '',
    albumId: undefined,
    duration: duration,
    durationSeconds: parseDurationToSeconds(duration),
    views: extractRunsText(v.shortViewCountText) || extractRunsText(v.viewCountText),
    thumbnail: pickBestThumb(v.thumbnail) || ('https://i.ytimg.com/vi/' + v.videoId + '/maxresdefault.jpg')
  };
}

function searchYouTubeMusicWithRegion(query, type, gl) {
  var q = String(query || '').trim();
  if (!q) return [];
  var paramMap = {
    song: 'EgWKAQIIAWoKEAMQBBAJEAoQBQ==',
    video: 'EgWKAQIQAWoKEAMQBBAJEAoQBQ==',
    album: 'EgWKAQIYAWoKEAMQBBAJEAoQBQ==',
    artist: 'EgWKAQIgAWoKEAMQBBAJEAoQBQ==',
    playlist: 'EgWKAQIoAWoKEAMQBBAJEAoQBQ=='
  };
  var normType = paramMap[type] ? type : 'song';
  var data = ytMusicPostWithRegion('search', { query: q, params: paramMap[normType] }, gl, false);
  var out = [];
  var seen = {};

  function collect(respData, filterType) {
    if (!respData || typeof respData !== 'object') return;
    if (typeof parseMusicCardItem === 'function') {
      findRenderers(respData, 'musicCardShelfRenderer').forEach(function(card) {
        var cp = parseMusicCardItem(card, '');
        if (!cp || !cp.id || seen[cp.id]) return;
        if (filterType === 'artist' && (!cp.browseId || cp.browseId.indexOf('UC') !== 0)) return;
        if (filterType === 'album' && (!cp.browseId || (cp.browseId.indexOf('MPREb_') !== 0 && cp.browseId.indexOf('OLAK5uy_') !== 0))) return;
        if (filterType === 'playlist' && (!cp.browseId || (cp.browseId.indexOf('VL') !== 0 && cp.browseId.indexOf('PL') !== 0 && cp.browseId.indexOf('RD') !== 0))) return;
        if ((filterType === 'song' || filterType === 'video') && !cp.videoId) return;
        seen[cp.id] = true;
        out.push(cp);
      });
    }
    findRenderers(respData, 'musicResponsiveListItemRenderer').forEach(function(it) {
      var p = parseMusicListItem(it, '');
      if (!p || !p.id || seen[p.id]) return;
      if (filterType === 'artist' && (!p.browseId || p.browseId.indexOf('UC') !== 0)) return;
      if (filterType === 'album' && (!p.browseId || (p.browseId.indexOf('MPREb_') !== 0 && p.browseId.indexOf('OLAK5uy_') !== 0))) return;
      if (filterType === 'playlist' && (!p.browseId || (p.browseId.indexOf('VL') !== 0 && p.browseId.indexOf('PL') !== 0 && p.browseId.indexOf('RD') !== 0))) return;
      if ((filterType === 'song' || filterType === 'video') && !p.videoId) return;
      seen[p.id] = true;
      out.push(p);
    });
  }

  collect(data, '');

  if (out.length === 0) {
    var unfiltered = ytMusicPostWithRegion('search', { query: q }, gl, false);
    collect(unfiltered, normType);
  }

  if (out.length === 0 && (normType === 'song' || normType === 'video')) {
    try {
      var webQ = normType === 'song' ? (q + ' official audio') : q;
      var webData = ytWebPost('search', { query: webQ }, gl);
      findRenderers(webData, 'videoRenderer').forEach(function(v) {
        var pv = parseWebVideoRendererGas(v);
        if (pv && pv.id && !seen[pv.id]) {
          seen[pv.id] = true;
          out.push(pv);
        }
      });
    } catch (eW) {}
  }

  if (out.length === 0 && (normType === 'album' || normType === 'artist')) {
    try {
      var songFallback = ytMusicPostWithRegion('search', { query: q, params: paramMap.song }, gl, false);
      findRenderers(songFallback, 'musicResponsiveListItemRenderer').forEach(function(it) {
        var p = parseMusicListItem(it, '');
        if (!p) return;
        if (normType === 'album' && p.albumId && p.album && !seen[p.albumId]) {
          seen[p.albumId] = true;
          out.push({ id: p.albumId, browseId: p.albumId, videoId: '', title: p.album, artist: p.artist, artistId: p.artistId, thumbnail: p.thumbnail, year: p.year || '' });
        } else if (normType === 'artist' && p.artistId && p.artist && !seen[p.artistId]) {
          seen[p.artistId] = true;
          out.push({ id: p.artistId, browseId: p.artistId, videoId: '', title: p.artist, artist: p.artist, artistId: p.artistId, thumbnail: p.thumbnail, subscribers: '' });
        }
      });
    } catch (eS) {}
  }

  return out;
}

var VERIFIED_ARTIST_SOCIAL = {
  uc84rm0a3gimyxptqp5o_jrw: { xHandle: 'officialhige', instagramHandle: 'officialhigedandism', officialUrl: 'https://higedan.com/' },
  'official髭男dism': { xHandle: 'officialhige', instagramHandle: 'officialhigedandism', officialUrl: 'https://higedan.com/' },
  'official hige dandism': { xHandle: 'officialhige', instagramHandle: 'officialhigedandism', officialUrl: 'https://higedan.com/' },
  vaundy: { xHandle: 'vaundy_engawa', instagramHandle: 'vaundy_engawa', officialUrl: 'https://vaundy.jp/' },
  'mrs. green apple': { xHandle: 'AORINGOHUZIN', instagramHandle: 'mgaband', officialUrl: 'https://mrsgreenapple.com/' },
  'mrs green apple': { xHandle: 'AORINGOHUZIN', instagramHandle: 'mgaband', officialUrl: 'https://mrsgreenapple.com/' },
  yoasobi: { xHandle: 'YOASOBI_staff', instagramHandle: 'yoasobi_staff_', officialUrl: 'https://www.yoasobi-music.jp/' },
  'king gnu': { xHandle: 'kinggnu_jp', instagramHandle: 'kinggnu.jp', officialUrl: 'https://kinggnu.jp/' },
  '米津玄師': { xHandle: 'hachi_08', instagramHandle: 'hachi_08', officialUrl: 'https://reissuerecords.net/' },
  'kenshi yonezu': { xHandle: 'hachi_08', instagramHandle: 'hachi_08', officialUrl: 'https://reissuerecords.net/' },
  ado: { xHandle: 'ado1024imokenp', instagramHandle: 'ado1024sweetpotet', officialUrl: 'https://www.universal-music.co.jp/ado' }
};

function sanitizeSocialX(raw) {
  if (!raw) return '';
  var s = String(raw).trim();
  var m = s.match(/(?:x\.com|twitter\.com)\/(@?[A-Za-z0-9_]{1,30})(?:[/?#]|$)/i);
  if (m) s = m[1];
  s = s.replace(/^@+/, '').trim();
  if (!/^[A-Za-z0-9_]{1,30}$/.test(s)) return '';
  if (/^(search|explore|home|intent|share|hashtag|i|settings|privacy|tos|login|signup|compose|notifications|messages|about|help)$/i.test(s)) return '';
  return s;
}

function sanitizeSocialIg(raw) {
  if (!raw) return '';
  var s = String(raw).trim();
  var m = s.match(/instagram\.com\/(@?[A-Za-z0-9._]{1,40})(?:[/?#]|$)/i);
  if (m) s = m[1];
  s = s.replace(/^@+/, '').trim();
  if (!/^[A-Za-z0-9._]{1,40}$/.test(s)) return '';
  if (/^(explore|p|reel|reels|stories|accounts|about|tv|direct|developer|legal)$/i.test(s)) return '';
  return s;
}

function formatSocialLinksGas(inp) {
  var out = {};
  var xh = sanitizeSocialX(inp && inp.xHandle);
  var igh = sanitizeSocialIg(inp && inp.instagramHandle);
  var site = parseHttpUrl(inp && inp.officialUrl);
  if (xh) { out.xHandle = xh; out.xUrl = 'https://x.com/' + xh; }
  if (igh) { out.instagramHandle = igh; out.instagramUrl = 'https://www.instagram.com/' + igh + '/'; }
  if (site) out.officialUrl = site.href;
  return out;
}

function resolveArtistSocialLinksGas(artistName, artistId, description) {
  var cleanName = String(artistName || '').trim();
  var normId = String(artistId || '').trim().toLowerCase();
  var normName = cleanName.toLowerCase();
  var known = (normId && VERIFIED_ARTIST_SOCIAL[normId]) || (normName && VERIFIED_ARTIST_SOCIAL[normName]);
  if (known) return formatSocialLinksGas(known);

  var descText = String(description || '');
  var xm = descText.match(/https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/(@?[A-Za-z0-9_]{1,30})/i);
  var igm = descText.match(/https?:\/\/(?:www\.)?instagram\.com\/(@?[A-Za-z0-9._]{1,40})/i);
  var fromDesc = formatSocialLinksGas({ xHandle: xm && xm[1], instagramHandle: igm && igm[1] });
  if (!cleanName || normName === 'artist') return fromDesc;

  var cacheKey = 'artist_social_v3_' + normId + '_' + normName;
  var cached = kvGet(cacheKey);
  if (cached) return Object.assign({}, fromDesc, cached);

  var resolved = {};
  try {
    var sr = gasFetchJson('https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=ja&uselang=ja&type=item&limit=5&search=' + encodeURIComponent(cleanName), { headers: { 'User-Agent': 'KotoPlayer/1.0' } });
    var ids = ((sr && sr.search) || []).map(function(x) { return String(x.id || ''); }).filter(function(id) { return /^Q\d+$/.test(id); });
    if (ids.length > 0) {
      var ent = gasFetchJson('https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims|descriptions|labels&languages=ja|en&ids=' + encodeURIComponent(ids.join('|')), { headers: { 'User-Agent': 'KotoPlayer/1.0' } });
      var bestScore = -999;
      ids.forEach(function(qid) {
        var e = ent && ent.entities && ent.entities[qid];
        var claims = (e && e.claims) || {};
        var sLinks = formatSocialLinksGas({
          xHandle: claims.P2002 && claims.P2002[0] && claims.P2002[0].mainsnak && claims.P2002[0].mainsnak.datavalue && claims.P2002[0].mainsnak.datavalue.value,
          instagramHandle: claims.P2003 && claims.P2003[0] && claims.P2003[0].mainsnak && claims.P2003[0].mainsnak.datavalue && claims.P2003[0].mainsnak.datavalue.value,
          officialUrl: claims.P856 && claims.P856[0] && claims.P856[0].mainsnak && claims.P856[0].mainsnak.datavalue && claims.P856[0].mainsnak.datavalue.value
        });
        if (!sLinks.xHandle && !sLinks.instagramHandle && !sLinks.officialUrl) return;
        var sc = 0;
        var ytIds = (claims.P2397 || []).map(function(c) { return c && c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value; });
        if (artistId && ytIds.indexOf(artistId) !== -1) sc += 100;
        if (claims.P434 && claims.P434.length) sc += 20;
        if ((claims.P1902 && claims.P1902.length) || (claims.P2850 && claims.P2850.length)) sc += 15;
        var dStr = ((e.descriptions && e.descriptions.ja && e.descriptions.ja.value) || '') + ' ' + ((e.descriptions && e.descriptions.en && e.descriptions.en.value) || '');
        if (/歌手|バンド|ミュージシャン|ユニット|グループ|シンガー|音楽|singer|band|musician|group/i.test(dStr)) sc += 12;
        if (/アルバム|楽曲|曲|シングル|映画|album|song|single|film/i.test(dStr)) sc -= 50;
        if (sc >= 12 && sc > bestScore) { bestScore = sc; resolved = sLinks; }
      });
    }
  } catch (e) {}

  var combined = Object.assign({}, fromDesc, resolved);
  if (combined.xUrl || combined.instagramUrl || combined.officialUrl) {
    kvSet(cacheKey, combined, 21600);
  }
  return combined;
}

// ==========================================
// Classical, Mood/BPM, MV Canvas, Gemini AI, Podcasts
// ==========================================
var CLASSICAL_COMPOSERS = [
  { id: 'bach', name: 'J.S.バッハ', nameEn: 'Johann Sebastian Bach', era: 'baroque', eraLabel: 'バロック', years: '1685–1750', signatureQuery: 'Bach Goldberg Variations Glenn Gould Cello Suite' },
  { id: 'vivaldi', name: 'ヴィヴァルディ', nameEn: 'Antonio Vivaldi', era: 'baroque', eraLabel: 'バロック', years: '1678–1741', signatureQuery: 'Vivaldi Four Seasons Spring Winter concerto' },
  { id: 'mozart', name: 'モーツァルト', nameEn: 'Wolfgang Amadeus Mozart', era: 'classical', eraLabel: '古典派', years: '1756–1791', signatureQuery: 'Mozart Piano Concerto Symphony 40 Requiem' },
  { id: 'beethoven', name: 'ベートーヴェン', nameEn: 'Ludwig van Beethoven', era: 'classical', eraLabel: '古典派', years: '1770–1827', signatureQuery: 'Beethoven Moonlight Sonata Symphony 9 Symphony 5' },
  { id: 'chopin', name: 'ショパン', nameEn: 'Frédéric Chopin', era: 'romantic', eraLabel: 'ロマン派', years: '1810–1849', signatureQuery: 'Chopin Nocturne Op 9 No 2 Ballade No 1' },
  { id: 'tchaikovsky', name: 'チャイコフスキー', nameEn: 'Pyotr Ilyich Tchaikovsky', era: 'romantic', eraLabel: 'ロマン派', years: '1840–1893', signatureQuery: 'Tchaikovsky Swan Lake Piano Concerto 1 Waltz of the Flowers' },
  { id: 'rachmaninoff', name: 'ラフマニノフ', nameEn: 'Sergei Rachmaninoff', era: 'romantic', eraLabel: 'ロマン派', years: '1873–1943', signatureQuery: 'Rachmaninoff Piano Concerto 2 Vocalise' },
  { id: 'debussy', name: 'ドビュッシー', nameEn: 'Claude Debussy', era: 'modern', eraLabel: '近現代・印象派', years: '1862–1918', signatureQuery: 'Debussy Clair de Lune Arabesque La Mer' },
  { id: 'satie', name: 'エリック・サティ', nameEn: 'Erik Satie', era: 'modern', eraLabel: '近現代・印象派', years: '1866–1925', signatureQuery: 'Erik Satie Gymnopédie No 1 Gnossienne' },
  { id: 'hisaishi', name: '久石譲 / 現代オーケストラ', nameEn: 'Joe Hisaishi & Contemporary', era: 'modern', eraLabel: '近現代・映画音楽', years: '1950–', signatureQuery: '久石譲 Summer 交響組曲 オーケストラ クラシック' }
];

var MOOD_BPM_QUERIES = {
  workout: { label: 'ワークアウト・運動', baseQuery: 'ワークアウト ランニング ハイテンポ', defaultBpm: 138 },
  energy: { label: 'テンションUP・ライブ熱量', baseQuery: 'アップテンポ J-POP ロック 人気', defaultBpm: 132 },
  drive: { label: 'ドライブ・疾走感', baseQuery: 'ドライブ 爽快 邦楽 ヒット', defaultBpm: 124 },
  party: { label: 'パーティー・クラブ', baseQuery: 'EDM J-POP ダンス ビート', defaultBpm: 128 },
  happy: { label: '元気・ポジティブ', baseQuery: '元気 ポップ 明るい 邦楽', defaultBpm: 120 },
  focus: { label: '集中・作業用 Lo-Fi', baseQuery: 'Lo-Fi Beats 作業用 集中 Instrumental', defaultBpm: 88 },
  relax: { label: 'チル・リラックス', baseQuery: 'チル リラックス アコースティック 邦楽', defaultBpm: 82 },
  night: { label: '深夜・ミッドナイト', baseQuery: '深夜 シティポップ チル 夜', defaultBpm: 94 },
  emotional: { label: 'エモい・切ない夜', baseQuery: 'エモい 夜 バラード 邦楽', defaultBpm: 84 },
  sad: { label: '泣ける・スローバラード', baseQuery: 'バラード 泣ける 邦楽 スロー', defaultBpm: 72 },
  nostalgic: { label: '懐かしい・青春名曲', baseQuery: '平成 名曲 J-POP 懐メロ', defaultBpm: 106 }
};

var BPM_BAND_RANGES = {
  slow: { min: 55, max: 89, hint: 'バラード スロー チル Lo-Fi' },
  mid: { min: 90, max: 115, hint: 'ミドルテンポ シティポップ R&B' },
  upbeat: { min: 116, max: 135, hint: 'アップテンポ ダンス ポップ' },
  fast: { min: 136, max: 200, hint: 'ハイテンポ ロック BPM140 BPM160' }
};

function callGeminiJsonGas(promptText, schemaObj) {
  var key = (PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '').trim();
  if (!key || key === 'MY_GEMINI_API_KEY') return { error: 'NO_KEY' };
  var models = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];
  for (var i = 0; i < models.length; i++) {
    try {
      var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + models[i] + ':generateContent?key=' + encodeURIComponent(key), {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({
          contents: [{ parts: [{ text: promptText }] }],
          generationConfig: { responseMimeType: 'application/json', responseSchema: schemaObj }
        }),
        muteHttpExceptions: true
      });
      var code = res.getResponseCode();
      if (code === 200) {
        var j = JSON.parse(res.getContentText() || '{}');
        var txt = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts && j.candidates[0].content.parts[0] && j.candidates[0].content.parts[0].text;
        if (txt) return { data: JSON.parse(txt) };
      }
    } catch (e) {}
  }
  return { error: 'FAILED' };
}

function dispatchMusicProRoute(method, path, query, body, rawBodyStr, reqHeaders) {
  if (path === '/api/music/mv-canvas' && method === 'GET') {
    var id = String(query.id || '').trim();
    var title = String(query.title || '').trim();
    var artist = String(query.artist || '').trim();
    if (!title && !id) return jsonResponse({ hasMv: false, videoId: null });
    var ck = 'mv_canvas_gas_' + id + '_' + title.toLowerCase();
    var cached = kvGet(ck);
    if (cached) return jsonResponse(Object.assign({}, cached, { fromCache: true }));
    var vids = searchYouTubeMusicWithRegion((title + ' ' + artist + ' Official Video').trim(), 'video', 'JP');
    var best = vids.find(function(v) {
      return v.id && !/karaoke|カラオケ|off vocal|歌ってみた/i.test(v.title || '');
    }) || vids[0];
    var out = best ? { hasMv: true, videoId: best.id, title: best.title, chorusStartSec: Math.round((best.durationSeconds || 210) * 0.28), mvDurationSec: best.durationSeconds || 210 } : { hasMv: false, videoId: null };
    if (out.hasMv) kvSet(ck, out, 21600);
    return jsonResponse(out);
  }

  if (path === '/api/music/classical' && method === 'GET') {
    var era = String(query.era || 'all').toLowerCase();
    var compId = String(query.composer || '').toLowerCase().trim();
    var cq = String(query.q || '').trim();
    var reg = normalizeRegionCode(query.gl);
    var filtered = era === 'all' ? CLASSICAL_COMPOSERS : CLASSICAL_COMPOSERS.filter(function(c) { return c.era === era; });
    var selComp = compId ? CLASSICAL_COMPOSERS.find(function(c) { return c.id === compId; }) : null;
    var sq = cq ? (cq + ' classical') : selComp ? selComp.signatureQuery : 'Classical masterpieces Beethoven Chopin Mozart Bach orchestra piano';
    var ckC = 'classical_gas_v2_' + reg + '_' + era + '_' + compId + '_' + sq.toLowerCase();
    var cC = kvGet(ckC);
    if (cC) return jsonResponse(Object.assign({}, cC, { fromCache: true }));
    var works = searchYouTubeMusicWithRegion(sq, 'song', reg).slice(0, 24).map(function(it) {
      var om = String(it.title || '').match(/\b(Op\.?\s*\d+|BWV\s*\d+|K\.?\s*\d+|RV\s*\d+)/i);
      return Object.assign(it, { composerName: selComp ? selComp.name : undefined, era: selComp ? selComp.eraLabel : 'クラシック', opusNumber: om ? om[1] : undefined });
    });
    var pay = { era: era, composers: filtered, activeComposer: selComp || null, tracks: works, region: reg };
    if (works.length > 0) kvSet(ckC, pay, 21600);
    return jsonResponse(pay);
  }

  if (path === '/api/music/mood-bpm' && method === 'GET') {
    var mood = String(query.mood || 'all').toLowerCase().trim();
    var band = String(query.bpmRange || 'all').toLowerCase().trim();
    var customQ = String(query.q || '').trim();
    var regB = normalizeRegionCode(query.gl);
    var mCfg = MOOD_BPM_QUERIES[mood];
    var bCfg = BPM_BAND_RANGES[band] || null;
    var minBpm = Number(query.minBpm || 0) || (bCfg ? bCfg.min : 0);
    var maxBpm = Number(query.maxBpm || 0) || (bCfg ? bCfg.max : 999);
    var qParts = [];
    if (customQ) qParts.push(customQ);
    if (mCfg) qParts.push(mCfg.baseQuery);
    if (bCfg) qParts.push(bCfg.hint);
    if (!qParts.length) qParts.push('J-POP ヒット チャート 人気曲');
    var combQ = qParts.join(' ');
    var tracks = searchYouTubeMusicWithRegion(combQ, 'song', regB).slice(0, 24).map(function(tr) {
      var hash = 0;
      for (var i = 0; i < tr.id.length; i++) hash = (hash * 31 + tr.id.charCodeAt(i)) % 1000;
      var base = (mCfg && mCfg.defaultBpm) || 110;
      var bpm = Math.max(58, Math.min(188, base + ((hash % 19) - 9)));
      if (bCfg && (bpm < bCfg.min || bpm > bCfg.max)) bpm = bCfg.min + (Math.abs(hash) % Math.max(4, bCfg.max - bCfg.min));
      return Object.assign(tr, { bpm: bpm, moodTag: mCfg ? mCfg.label : undefined });
    }).filter(function(t) { return t.bpm >= minBpm && t.bpm <= maxBpm; });
    return jsonResponse({ mood: mood, moodLabel: mCfg ? mCfg.label : 'すべて', bpmRange: band, minBpm: minBpm, maxBpm: maxBpm, region: regB, tracks: tracks });
  }

  if (path === '/api/lyrics/translate-guide' && method === 'POST') {
    var cleaned = (Array.isArray(body.lines) ? body.lines : []).map(function(l) { return String(l || '').trim(); }).filter(Boolean).slice(0, 90);
    if (!cleaned.length) return jsonResponse({ error: '翻訳対象の歌詞行がありません' }, 400);
    var lang = String(body.targetLang || 'ja').toLowerCase();
    var pMode = String(body.pronunciationMode || 'romaji').toLowerCase();
    var ckL = ('lrc_tr_' + (body.videoId || body.trackTitle || '') + '_' + lang + '_' + pMode + '_' + cleaned.length).toLowerCase();
    var cL = kvGet(ckL);
    if (cL) return jsonResponse(Object.assign({}, cL, { fromCache: true }));
    var numbered = cleaned.map(function(l, i) { return i + ': ' + l; }).join('\n');
    var prompt = 'Translate these lyrics line-by-line into "' + lang + '" and provide "' + pMode + '" singing pronunciation guide for every line 0..' + (cleaned.length - 1) + '.\nSong: "' + (body.trackTitle || 'Unknown') + '" by "' + (body.artist || 'Unknown') + '"\n' + numbered;
    var gRes = callGeminiJsonGas(prompt, {
      type: 'OBJECT',
      properties: { items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { index: { type: 'INTEGER' }, translation: { type: 'STRING' }, pronunciation: { type: 'STRING' } }, required: ['index', 'translation', 'pronunciation'] } } },
      required: ['items']
    });
    if (gRes.error === 'NO_KEY') return jsonResponse({ error: 'GEMINI_API_KEY がスクリプトプロパティに設定されていないため、歌詞翻訳・発音ガイドを利用できません' }, 503);
    if (!gRes.data || !Array.isArray(gRes.data.items)) return jsonResponse({ error: '歌詞の翻訳・発音ガイド生成中にエラーが発生しました' }, 502);
    var byIdx = {};
    gRes.data.items.forEach(function(it, i) { byIdx[typeof it.index === 'number' ? it.index : i] = it; });
    var lines = cleaned.map(function(orig, i) {
      var h = byIdx[i] || {};
      return { original: orig, translation: String(h.translation || ''), pronunciation: String(h.pronunciation || '') };
    });
    var payL = { lines: lines, targetLang: lang, pronunciationMode: pMode };
    kvSet(ckL, payL, 21600);
    return jsonResponse(payL);
  }

  if (path === '/api/ai/playlist' && method === 'POST') {
    var pStr = String(body.prompt || '').trim();
    var seed = body.seedTrack || {};
    if (!pStr && !seed.title) return jsonResponse({ error: '作成したい気分・シチュエーション・プロンプトを入力してください' }, 400);
    var effP = pStr || ((seed.title || '') + ' ' + (seed.artist || '') + ' ミックス').trim();
    var count = Math.max(6, Math.min(20, Number(body.trackCount) || 12));
    var aiPrompt = 'YouTube Musicで検索できる実在の公式楽曲（「曲名 アーティスト名」）を' + count + '曲提案してください。\nリクエスト: ' + effP;
    var gAi = callGeminiJsonGas(aiPrompt, {
      type: 'OBJECT',
      properties: { playlistTitle: { type: 'STRING' }, description: { type: 'STRING' }, moodTag: { type: 'STRING' }, queries: { type: 'ARRAY', items: { type: 'OBJECT', properties: { query: { type: 'STRING' }, reason: { type: 'STRING' } }, required: ['query', 'reason'] } } },
      required: ['playlistTitle', 'description', 'moodTag', 'queries']
    });
    var plan = (gAi.data && Array.isArray(gAi.data.queries) && gAi.data.queries.length)
      ? Object.assign(gAi.data, { aiPowered: true })
      : { playlistTitle: 'AIミックス: ' + effP.slice(0, 24), description: 'リクエスト「' + effP + '」のAIキュレーション', moodTag: 'AIキュレーション', aiPowered: false, queries: [{ query: effP + ' Official', reason: 'テーマ一致' }, { query: effP + ' 人気曲', reason: '関連トラック' }] };
    var aiTracks = [];
    var seenIds = {};
    plan.queries.slice(0, count).forEach(function(qi) {
      var hit = searchYouTubeMusic(qi.query, 'song')[0];
      if (hit && hit.id && !seenIds[hit.id]) {
        seenIds[hit.id] = true;
        aiTracks.push(Object.assign(hit, { aiReason: qi.reason || 'AI選曲' }));
      }
    });
    if (aiTracks.length < count) {
      searchYouTubeMusic(effP, 'song').forEach(function(hit) {
        if (aiTracks.length < count && hit.id && !seenIds[hit.id]) {
          seenIds[hit.id] = true;
          aiTracks.push(Object.assign(hit, { aiReason: plan.moodTag }));
        }
      });
    }
    return jsonResponse({ success: true, playlistTitle: plan.playlistTitle, description: plan.description, moodTag: plan.moodTag, aiPowered: plan.aiPowered, coverUrl: (aiTracks[0] && aiTracks[0].thumbnail) || '/assets/covers/rejoice.jpg', tracks: aiTracks });
  }

  if (path === '/api/podcasts/discover' && method === 'GET') {
    var cPod = kvGet('podcasts_discover_gas_v1');
    if (cPod) return jsonResponse(cPod);
    var shows = searchItunesPodcastsGas('音楽 トーク テクノロジー ラジオ', 18);
    var vEps = searchYouTubeVideoPodcastsGas('音楽 トーク 対談', 10);
    var payPod = { shows: shows, videoEpisodes: vEps };
    if (shows.length || vEps.length) kvSet('podcasts_discover_gas_v1', payPod, 7200);
    return jsonResponse(payPod);
  }

  if (path === '/api/podcasts/search' && method === 'GET') {
    var pq = String(query.q || '').trim();
    if (!pq) return jsonResponse({ shows: [], videoEpisodes: [] });
    return jsonResponse({ shows: searchItunesPodcastsGas(pq, 14), videoEpisodes: searchYouTubeVideoPodcastsGas(pq, 10) });
  }

  if (path === '/api/podcasts/show' && method === 'GET') {
    var feedUrl = String(query.feedUrl || '').trim();
    if (!feedUrl) return jsonResponse({ error: 'feedUrl is required' }, 400);
    try {
      var safeFeed = assertSafePublicHttpUrl(feedUrl);
      var fRes = UrlFetchApp.fetch(safeFeed.href, { headers: { 'User-Agent': GAS_BROWSER_UA, Accept: 'application/rss+xml, application/xml, text/xml' }, muteHttpExceptions: true });
      if (fRes.getResponseCode() >= 400) return jsonResponse({ error: 'RSS HTTP ' + fRes.getResponseCode() }, 502);
      return jsonResponse(parseRssPodcastGas(fRes.getContentText(), String(query.showId || 'pod'), String(query.title || 'Podcast'), String(query.author || 'Creator'), String(query.thumbnail || ''), feedUrl));
    } catch (e) {
      return jsonResponse({ error: e.message || 'RSS読み込み失敗' }, 400);
    }
  }

  if (path === '/api/podcasts/proxy-audio' && method === 'GET') {
    var rawAu = String(query.url || '').trim();
    if (!rawAu) return jsonResponse({ error: 'url is required' }, 400);
    try {
      var safeAu = assertSafePublicHttpUrl(rawAu);
      var hdr = { 'User-Agent': GAS_BROWSER_UA };
      var rng = getHeaderCI(reqHeaders, 'range');
      if (rng) hdr.Range = rng;
      var aRes = UrlFetchApp.fetch(safeAu.href, { headers: hdr, muteHttpExceptions: true });
      var stCode = aRes.getResponseCode();
      if (stCode >= 400) return jsonResponse({ error: 'Audio HTTP ' + stCode }, 502);
      var rh = aRes.getAllHeaders();
      return binaryResponse(aRes.getBlob().getBytes(), getHeaderCI(rh, 'content-type') || 'audio/mpeg', stCode === 206 ? 206 : 200, {
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*'
      });
    } catch (e) {
      return jsonResponse({ error: e.message || 'Invalid podcast URL' }, 400);
    }
  }

  return null;
}

function searchItunesPodcastsGas(term, limit) {
  var d = gasFetchJson('https://itunes.apple.com/search?term=' + encodeURIComponent(term) + '&media=podcast&entity=podcast&country=JP&lang=ja_jp&limit=' + (limit || 16), { headers: { 'User-Agent': GAS_BROWSER_UA } });
  return ((d && d.results) || []).filter(function(r) { return r && r.feedUrl && r.collectionName; }).map(function(r) {
    return { id: 'itunes_' + r.collectionId, title: String(r.collectionName), author: String(r.artistName || 'Podcast'), thumbnail: String(r.artworkUrl600 || r.artworkUrl100 || ''), feedUrl: String(r.feedUrl), genre: String(r.primaryGenreName || 'ポッドキャスト'), episodeCount: Number(r.trackCount) || undefined, isVideoShow: false };
  });
}

function searchYouTubeVideoPodcastsGas(q, limit) {
  return searchYouTubeMusicWithRegion(q + ' ポッドキャスト ラジオ', 'video', 'JP').slice(0, limit || 10).map(function(v) {
    return { id: v.id, showId: 'ytpod_' + (v.artist || 'pod').toLowerCase().replace(/\s+/g, '_'), showTitle: v.artist || 'YouTube Podcast', title: v.title, artist: v.artist || 'YouTube Podcast', description: '', publishDate: '', duration: v.duration || '30:00', durationSeconds: v.durationSeconds || 1800, thumbnail: 'https://i.ytimg.com/vi/' + v.id + '/maxresdefault.jpg', videoId: v.id, isVideo: true };
  });
}

function parseRssPodcastGas(xml, showId, titleFb, authorFb, thumbFb, feedUrl) {
  var cleanXml = function(s) {
    return String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
  };
  var header = String(xml || '').split(/<item[\s>]/i)[0] || '';
  var imgM = header.match(/<itunes:image\s[^>]*href=["']([^"']+)["']/i);
  var showImg = (imgM && imgM[1]) || thumbFb;
  var items = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  var episodes = [];
  items.slice(0, 35).forEach(function(blk, idx) {
    var tm = blk.match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i);
    var em = blk.match(/<enclosure\s[^>]*url=["']([^"']+)["']/i);
    if (!tm || !em) return;
    var encUrl = em[1].replace(/&amp;/g, '&').trim();
    if (!/^https?:\/\//i.test(encUrl)) return;
    var dm = blk.match(/<itunes:duration(?:\s[^>]*)?>([\s\S]*?)<\/itunes:duration>/i);
    var dRaw = dm ? cleanXml(dm[1]) : '25:00';
    var eim = blk.match(/<itunes:image\s[^>]*href=["']([^"']+)["']/i);
    episodes.push({
      id: 'pod_rss_' + showId + '_' + idx,
      showId: showId,
      showTitle: titleFb,
      title: cleanXml(tm[1]),
      artist: authorFb || titleFb,
      description: '',
      publishDate: '',
      duration: dRaw,
      durationSeconds: parseDurationToSeconds(dRaw) || 1500,
      thumbnail: (eim && eim[1]) || showImg,
      audioUrl: '/api/podcasts/proxy-audio?url=' + encodeURIComponent(encUrl),
      isVideo: false,
      feedUrl: feedUrl
    });
  });
  return { show: { id: showId, title: titleFb, author: authorFb, description: '', thumbnail: showImg, feedUrl: feedUrl, episodeCount: episodes.length, isVideoShow: false }, episodes: episodes };
}
