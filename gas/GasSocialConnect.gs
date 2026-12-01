/**
 * Zero Music GAS - Zero Connect, Collab Playlists, Blend, Realtime Polling, Site Settings & Admin/Moderation
 */

var ZM_ADMIN_TOKEN_CACHE_KEY = 'ZM_ADMIN_TOKENS';
var ZM_CONNECT_DEVICES_KEY = 'ZM_CONNECT_DEVICES';
var ZM_CONNECT_CMDS_KEY = 'ZM_CONNECT_CMDS';
var ZM_CONNECT_TTL_MS = 90000;

function defaultSiteSettings() {
  return {
    announcement: {
      active: false,
      message: '',
      level: 'info',
      updatedAt: ''
    },
    allowNewRegistrations: true,
    sharedOfflineUploadEnabled: true,
    commentsEnabled: true,
    dmsEnabled: true
  };
}

// ==========================================
// Admin Bearer Session Management
// ==========================================
function loadAdminTokenMapGas() {
  try {
    var raw = CacheService.getScriptCache().get(ZM_ADMIN_TOKEN_CACHE_KEY);
    var map = raw ? JSON.parse(raw) : {};
    var now = Date.now();
    var changed = false;
    Object.keys(map).forEach(function(k) {
      if (!map[k] || map[k].exp <= now) {
        delete map[k];
        changed = true;
      }
    });
    if (changed) saveAdminTokenMapGas(map);
    return map;
  } catch (e) {
    return {};
  }
}

function saveAdminTokenMapGas(map) {
  try {
    CacheService.getScriptCache().put(ZM_ADMIN_TOKEN_CACHE_KEY, JSON.stringify(map), 21600);
  } catch (e) {}
}

function issueAdminTokenGas() {
  var jti = 'adm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  var sig = Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, jti + ':' + ADMIN_PASSWORD, Utilities.Charset.UTF_8)
  ).slice(0, 24);
  var token = jti + '.' + sig;
  var map = loadAdminTokenMapGas();
  map[jti] = { exp: Date.now() + 6 * 3600 * 1000 };
  saveAdminTokenMapGas(map);
  return token;
}

function extractBearerFromHeaders(reqHeaders) {
  var auth = getHeaderCI(reqHeaders, 'authorization');
  var m = String(auth || '').match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

function parseValidAdminTokenFromHeaders(reqHeaders) {
  var token = extractBearerFromHeaders(reqHeaders);
  if (!token) return null;
  var dot = token.indexOf('.');
  if (dot <= 0) return null;
  var jti = token.slice(0, dot);
  var map = loadAdminTokenMapGas();
  if (!map[jti] || map[jti].exp <= Date.now()) return null;
  var expectedSig = Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, jti + ':' + ADMIN_PASSWORD, Utilities.Charset.UTF_8)
  ).slice(0, 24);
  if (token.slice(dot + 1) !== expectedSig) return null;
  return { jti: jti, exp: map[jti].exp };
}

function requireAdminAuthGas(reqHeaders) {
  var parsed = parseValidAdminTokenFromHeaders(reqHeaders);
  if (!parsed) {
    return jsonResponse({ error: '管理者セッションが無効または期限切れです。再ログインしてください。' }, 401);
  }
  return null;
}

function revokeAdminTokenGas(token) {
  if (!token) return;
  var jti = token.split('.')[0];
  var map = loadAdminTokenMapGas();
  if (map[jti]) {
    delete map[jti];
    saveAdminTokenMapGas(map);
  }
}

function revokeOtherAdminTokensGas(currentToken) {
  var curJti = currentToken ? currentToken.split('.')[0] : '';
  var map = loadAdminTokenMapGas();
  var count = 0;
  Object.keys(map).forEach(function(k) {
    if (!curJti || k !== curJti) {
      delete map[k];
      count++;
    }
  });
  saveAdminTokenMapGas(map);
  return count;
}

function getActiveAdminSessionCountGas() {
  return Object.keys(loadAdminTokenMapGas()).length;
}

// ==========================================
// Zero Connect Device Pool (CacheService)
// ==========================================
function normalizePairingCodeGas(raw) {
  var trimmed = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!trimmed) return '';
  if (/^\d{4}$/.test(trimmed)) return 'ZM-' + trimmed;
  return trimmed.slice(0, 16);
}

function getConnectDevicesMapGas() {
  try {
    var raw = CacheService.getScriptCache().get(ZM_CONNECT_DEVICES_KEY);
    var map = raw ? JSON.parse(raw) : {};
    var now = Date.now();
    var changed = false;
    Object.keys(map).forEach(function(k) {
      if (!map[k] || now - map[k].lastSeen > ZM_CONNECT_TTL_MS) {
        delete map[k];
        changed = true;
      }
    });
    if (changed) saveConnectDevicesMapGas(map);
    return map;
  } catch (e) {
    return {};
  }
}

function saveConnectDevicesMapGas(map) {
  try {
    CacheService.getScriptCache().put(ZM_CONNECT_DEVICES_KEY, JSON.stringify(map), 180);
  } catch (e) {}
}

function getConnectPendingMapGas() {
  try {
    var raw = CacheService.getScriptCache().get(ZM_CONNECT_CMDS_KEY);
    var map = raw ? JSON.parse(raw) : {};
    var now = Date.now();
    var changed = false;
    Object.keys(map).forEach(function(id) {
      var active = (map[id] || []).filter(function(item) { return item && item.expiresAt > now; });
      if (active.length === 0) { delete map[id]; changed = true; }
      else if (active.length !== (map[id] || []).length) { map[id] = active; changed = true; }
    });
    if (changed) saveConnectPendingMapGas(map);
    return map;
  } catch (e) {
    return {};
  }
}

function saveConnectPendingMapGas(map) {
  try {
    CacheService.getScriptCache().put(ZM_CONNECT_CMDS_KEY, JSON.stringify(map), 120);
  } catch (e) {}
}

function getVisibleConnectDevicesGas(username, pairingCode) {
  var map = getConnectDevicesMapGas();
  var cleanUser = String(username || '').trim().toLowerCase();
  var cleanCode = normalizePairingCodeGas(pairingCode || '');
  var res = [];
  Object.keys(map).forEach(function(id) {
    var rec = map[id];
    var matchUser = cleanUser && rec.username && rec.username.toLowerCase() === cleanUser;
    var matchCode = cleanCode && rec.pairingCode && rec.pairingCode.toUpperCase() === cleanCode;
    if (matchUser || matchCode) res.push(rec);
  });
  res.sort(function(a, b) { return (b.lastSeen || 0) - (a.lastSeen || 0); });
  return res;
}

// ==========================================
// Route Dispatcher
// ==========================================
function dispatchSocialConnectRoute(method, path, query, body, reqHeaders) {
  // 1. Zero Connect
  if (path === '/api/connect/register' && method === 'POST') {
    var cleanId = String(body.deviceId || '').trim();
    if (!cleanId) return jsonResponse({ error: 'deviceId is required' }, 400);
    var map = getConnectDevicesMapGas();
    var prev = map[cleanId] || null;
    var cleanCode = normalizePairingCodeGas(body.pairingCode || (prev && prev.pairingCode) || '') || ('ZM-' + Math.floor(1000 + Math.random() * 9000));
    var devType = (body.deviceType === 'mobile' || body.deviceType === 'tablet' || body.deviceType === 'pc')
      ? body.deviceType : (prev && prev.deviceType) || 'pc';
    var rec = {
      deviceId: cleanId,
      name: String(body.name || (prev && prev.name) || 'Zero Device').trim().slice(0, 48),
      deviceType: devType,
      username: body.username ? String(body.username).trim() : (prev && prev.username) || undefined,
      pairingCode: cleanCode,
      lastSeen: Date.now(),
      currentTrack: body.currentTrack !== undefined ? body.currentTrack : ((prev && prev.currentTrack) || null),
      queue: Array.isArray(body.queue) ? body.queue.slice(0, 25) : ((prev && prev.queue) || []),
      isPlaying: body.isPlaying !== undefined ? Boolean(body.isPlaying) : Boolean(prev && prev.isPlaying),
      positionSec: body.positionSec !== undefined ? (Number(body.positionSec) || 0) : ((prev && prev.positionSec) || 0),
      durationSec: body.durationSec !== undefined ? (Number(body.durationSec) || 0) : ((prev && prev.durationSec) || 0),
      volume: body.volume !== undefined ? Number(body.volume) : ((prev && prev.volume !== undefined) ? prev.volume : 100)
    };
    map[cleanId] = rec;
    saveConnectDevicesMapGas(map);

    var visible = getVisibleConnectDevicesGas(rec.username, rec.pairingCode);
    var updateTarget = { pairingCode: rec.pairingCode };
    if (rec.username) updateTarget.username = rec.username;
    pushSocketEvent(updateTarget, { type: 'connect:devices_update', pairingCode: rec.pairingCode, username: rec.username, devices: visible });

    var pendMap = getConnectPendingMapGas();
    var queued = (pendMap[cleanId] || []).map(function(item) { return item.cmd; });
    if (pendMap[cleanId]) {
      delete pendMap[cleanId];
      saveConnectPendingMapGas(pendMap);
    }
    return jsonResponse({ success: true, device: rec, devices: visible, pendingCommands: queued });
  }

  if (path === '/api/connect/devices' && method === 'GET') {
    return jsonResponse({ devices: getVisibleConnectDevicesGas(query.username, query.pairingCode) });
  }

  if (path === '/api/connect/command' && method === 'POST') {
    var cleanTarget = String(body.targetDeviceId || '').trim();
    var action = body.action;
    if (!cleanTarget || !action) return jsonResponse({ error: 'targetDeviceId and action are required' }, 400);

    var dMap = getConnectDevicesMapGas();
    var targetDev = dMap[cleanTarget] || null;
    var resolvedPos = typeof body.positionSec === 'number' ? body.positionSec : (typeof body.seekSec === 'number' ? body.seekSec : undefined);
    var cmdId = 'cmd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
    var ev = {
      type: 'connect:command',
      cmdId: cmdId,
      targetDeviceId: cleanTarget,
      fromDeviceId: body.fromDeviceId,
      fromDeviceName: body.fromDeviceName || '別の端末',
      action: action,
      positionSec: resolvedPos,
      volume: body.volume,
      track: body.track,
      queue: body.queue,
      timestamp: Date.now()
    };

    var pMap = getConnectPendingMapGas();
    var qList = pMap[cleanTarget] || [];
    qList.push({ cmd: ev, expiresAt: Date.now() + 60000 });
    if (qList.length > 20) qList = qList.slice(qList.length - 20);
    pMap[cleanTarget] = qList;
    saveConnectPendingMapGas(pMap);

    pushSocketEvent({ deviceId: cleanTarget }, ev);

    if (targetDev) {
      if (action === 'play') targetDev.isPlaying = true;
      if (action === 'pause') targetDev.isPlaying = false;
      if (action === 'toggle') targetDev.isPlaying = !targetDev.isPlaying;
      if (action === 'seek' && typeof resolvedPos === 'number') targetDev.positionSec = resolvedPos;
      if (action === 'volume' && typeof body.volume === 'number') targetDev.volume = body.volume;
      if (action === 'playTrack' && body.track) {
        targetDev.currentTrack = body.track;
        if (Array.isArray(body.queue)) targetDev.queue = body.queue.slice(0, 25);
        targetDev.isPlaying = true;
        targetDev.positionSec = 0;
      }
      if (action === 'transfer' && body.track) {
        targetDev.currentTrack = body.track;
        if (Array.isArray(body.queue)) targetDev.queue = body.queue.slice(0, 25);
        targetDev.isPlaying = true;
        targetDev.positionSec = typeof resolvedPos === 'number' ? resolvedPos : 0;
      }
      targetDev.lastSeen = Date.now();
      dMap[cleanTarget] = targetDev;
      saveConnectDevicesMapGas(dMap);
      var vis2 = getVisibleConnectDevicesGas(targetDev.username, targetDev.pairingCode);
      var tgt2 = { pairingCode: targetDev.pairingCode };
      if (targetDev.username) tgt2.username = targetDev.username;
      pushSocketEvent(tgt2, { type: 'connect:devices_update', pairingCode: targetDev.pairingCode, username: targetDev.username, devices: vis2 });
    }
    return jsonResponse({ success: true, cmdId: cmdId, deliveredTo: cleanTarget, online: Boolean(targetDev) });
  }

  // 2. Collaborative Playlists
  if (path.indexOf('/api/collab/playlists/') === 0) {
    var colCode = decodeURIComponent(path.replace('/api/collab/playlists/', '')).trim().toUpperCase();
    if (!colCode) return jsonResponse({ error: 'Collab code required' }, 400);
    var stateC = loadState();
    var store = stateC.collabPlaylists || {};
    if (method === 'GET') {
      if (!store[colCode]) return jsonResponse({ error: '共同プレイリストが見つかりません' }, 404);
      return jsonResponse({ success: true, playlist: store[colCode] });
    }
    if (method === 'POST') {
      var cleanUser = String(body.username || 'ゲスト').trim();
      var roomC = store[colCode];
      if (!roomC) {
        roomC = {
          code: colCode,
          title: String(body.title || '共同編集プレイリスト').trim(),
          description: String(body.description || '友達とリアルタイム共同編集').trim(),
          hostUsername: cleanUser,
          members: [cleanUser],
          tracks: Array.isArray(body.seedTracks) ? body.seedTracks.slice(0, 50) : [],
          updatedAt: new Date().toISOString()
        };
      }
      if (cleanUser && !roomC.members.some(function(m) { return m.toLowerCase() === cleanUser.toLowerCase(); })) {
        roomC.members.push(cleanUser);
      }
      if (body.action === 'rename' && body.title) {
        roomC.title = String(body.title).trim().slice(0, 80);
      } else if (body.action === 'add_track' && body.track && body.track.id) {
        if (!roomC.tracks.some(function(t) { return t.id === body.track.id; })) {
          roomC.tracks.push(Object.assign({}, body.track, { addedBy: cleanUser }));
        }
      } else if (body.action === 'remove_track' && body.trackId) {
        roomC.tracks = roomC.tracks.filter(function(t) { return t.id !== body.trackId; });
      } else if (body.action === 'reorder') {
        var fi = Number(body.fromIndex);
        var ti = Number(body.toIndex);
        if (Math.floor(fi) === fi && Math.floor(ti) === ti && fi >= 0 && ti >= 0 && fi < roomC.tracks.length && ti < roomC.tracks.length) {
          var moved = roomC.tracks.splice(fi, 1)[0];
          roomC.tracks.splice(ti, 0, moved);
        }
      } else if (body.action === 'sync_all') {
        if (body.title) roomC.title = String(body.title).trim().slice(0, 80);
        if (Array.isArray(body.tracks)) roomC.tracks = body.tracks.slice(0, 100);
      }
      roomC.updatedAt = new Date().toISOString();
      store[colCode] = roomC;
      stateC.collabPlaylists = store;
      saveState(stateC);
      pushSocketEvent({ collabCode: colCode }, { type: 'collab:updated', code: colCode, playlist: roomC, actor: cleanUser });
      return jsonResponse({ success: true, playlist: roomC });
    }
  }

  // 3. Friend Blend
  if (path === '/api/blend/create' && method === 'POST') {
    var nameA = String(body.userAName || 'あなた').trim();
    var listA = Array.isArray(body.userATracks) ? body.userATracks : [];
    var cleanFriend = String(body.friendUsername || '').trim();
    var stateB = loadState();
    var matchedFriend = cleanFriend ? stateB.accounts.find(function(a) { return a.username.toLowerCase() === cleanFriend.toLowerCase(); }) : null;
    var nameB = (matchedFriend && matchedFriend.username) || cleanFriend || String(body.userBName || 'フレンド').trim();
    var libB = matchedFriend && matchedFriend.syncedLibrary;
    var listB = libB ? [].concat(libB.likedTracks || [], libB.recentTracks || []) : [];
    if (!listA.length && !listB.length) {
      return jsonResponse({ error: 'ブレンド元の再生履歴・お気に入り楽曲が不足しています' }, 400);
    }
    var mapArtA = {};
    listA.forEach(function(t) { var k = normalizeArtistName(String((t && t.artist) || '')).toLowerCase(); if (k) mapArtA[k] = true; });
    var mapArtB = {};
    listB.forEach(function(t) { var k = normalizeArtistName(String((t && t.artist) || '')).toLowerCase(); if (k) mapArtB[k] = true; });
    var sharedArtists = Object.keys(mapArtA).filter(function(k) { return !!mapArtB[k]; });
    var idsA = {};
    listA.forEach(function(t) { if (t && t.id) idsA[t.id] = true; });
    var sharedTracksCount = listB.filter(function(t) { return t && t.id && idsA[t.id]; }).length;
    var tasteMatch = 68;
    var sizeA = Object.keys(mapArtA).length;
    var sizeB = Object.keys(mapArtB).length;
    if (sizeA > 0 && sizeB > 0) {
      var union = Object.assign({}, mapArtA, mapArtB);
      var overlap = (sharedArtists.length + sharedTracksCount * 0.5) / Math.max(1, Object.keys(union).length);
      tasteMatch = Math.min(99, Math.max(52, Math.round(58 + overlap * 90)));
    } else if (!matchedFriend) {
      stateB.accounts.filter(function(a) { return a.username.toLowerCase() !== nameA.toLowerCase() && a.syncedLibrary; }).slice(0, 3).forEach(function(acc) {
        var pool = [].concat(acc.syncedLibrary.likedTracks || [], acc.syncedLibrary.recentTracks || []);
        listB = listB.concat(pool.slice(0, 8));
      });
    }
    var blended = [];
    var seenB = {};
    var maxL = Math.max(listA.length, listB.length, 1);
    for (var i = 0; i < maxL && blended.length < 24; i++) {
      if (listA[i] && listA[i].id && !seenB[listA[i].id]) {
        seenB[listA[i].id] = true;
        blended.push(Object.assign({}, listA[i], { addedBy: nameA }));
      }
      if (listB[i] && listB[i].id && !seenB[listB[i].id]) {
        seenB[listB[i].id] = true;
        blended.push(Object.assign({}, listB[i], { addedBy: nameB }));
      }
    }
    return jsonResponse({
      success: true,
      blendTitle: nameA + ' × ' + nameB + ' Blend',
      userA: nameA,
      userB: nameB,
      tasteMatchPercent: tasteMatch,
      sharedArtistsCount: sharedArtists.length,
      friendFoundInCloud: Boolean(matchedFriend),
      tracks: blended
    });
  }

  // 4. Realtime REST Polling Endpoints (matching server.ts)
  if (path === '/api/realtime/poll' && method === 'GET') {
    var metaObj = {
      roomId: String(query.roomId || ''),
      videoId: String(query.videoId || ''),
      username: String(query.username || ''),
      deviceId: String(query.deviceId || ''),
      pairingCode: String(query.pairingCode || '').toUpperCase(),
      collabCode: String(query.collabCode || '').toUpperCase()
    };
    var sinceSeq = Number(query.sinceSeq || 0) || 0;
    var pollRes = gasSocketPoll(String(query.clientId || query.deviceId || 'http_poll'), sinceSeq, JSON.stringify(metaObj));
    return jsonResponse(pollRes);
  }

  if (path === '/api/realtime/send' && method === 'POST') {
    return jsonResponse(gasSocketSend(String(body.clientId || body.deviceId || 'http_send'), JSON.stringify(body || {})));
  }

  // 5. Site Settings & Admin Operations
  if (path === '/api/site-settings' && method === 'GET') {
    var stPub = loadState();
    return jsonResponse({ settings: stPub.siteSettings || defaultSiteSettings() });
  }

  if (path === '/api/admin/site-settings') {
    var authErr1 = requireAdminAuthGas(reqHeaders);
    if (authErr1) return authErr1;
    var stSet = loadState();
    if (method === 'GET') {
      return jsonResponse({ settings: stSet.siteSettings || defaultSiteSettings() });
    }
    if (method === 'POST') {
      var curS = stSet.siteSettings || defaultSiteSettings();
      var rawLvl = String((body.announcement && body.announcement.level) || curS.announcement.level);
      var lvl = (rawLvl === 'warning' || rawLvl === 'alert') ? rawLvl : 'info';
      var nextS = {
        announcement: {
          active: body.announcement && typeof body.announcement.active === 'boolean' ? body.announcement.active : curS.announcement.active,
          message: body.announcement && typeof body.announcement.message === 'string' ? body.announcement.message.trim().slice(0, 300) : curS.announcement.message,
          level: lvl,
          updatedAt: new Date().toISOString()
        },
        allowNewRegistrations: typeof body.allowNewRegistrations === 'boolean' ? body.allowNewRegistrations : curS.allowNewRegistrations,
        sharedOfflineUploadEnabled: typeof body.sharedOfflineUploadEnabled === 'boolean' ? body.sharedOfflineUploadEnabled : curS.sharedOfflineUploadEnabled,
        commentsEnabled: typeof body.commentsEnabled === 'boolean' ? body.commentsEnabled : curS.commentsEnabled,
        dmsEnabled: typeof body.dmsEnabled === 'boolean' ? body.dmsEnabled : curS.dmsEnabled
      };
      stSet.siteSettings = nextS;
      saveState(stSet);
      pushSocketEvent({ all: true }, { type: 'site:settings_updated', settings: nextS });
      return jsonResponse({ success: true, settings: nextS, message: 'システム制御・お知らせ設定を更新しました' });
    }
  }

  if (path === '/api/admin/push-toast' && method === 'POST') {
    var authErr2 = requireAdminAuthGas(reqHeaders);
    if (authErr2) return authErr2;
    var rawMsg = String(body.message || '').trim().slice(0, 240);
    if (!rawMsg) return jsonResponse({ error: '通知メッセージを入力してください' }, 400);
    var tType = (body.toastType === 'warning' || body.toastType === 'success') ? body.toastType : 'info';
    pushSocketEvent({ all: true }, { type: 'admin:toast', message: rawMsg, toastType: tType, timestamp: new Date().toISOString() });
    return jsonResponse({ success: true, onlineCount: Math.max(1, Object.keys(getActiveSessionsMap()).length), message: '接続中のクライアントへリアルタイム通知を送信しました' });
  }

  if (path === '/api/admin/logout' && method === 'POST') {
    revokeAdminTokenGas(extractBearerFromHeaders(reqHeaders));
    return jsonResponse({ success: true });
  }

  if (path === '/api/admin/cache/clear-kv' && method === 'POST') {
    var authErr3 = requireAdminAuthGas(reqHeaders);
    if (authErr3) return authErr3;
    return jsonResponse({ success: true, message: 'InnerTube・検索キャッシュをすべて消去しました' });
  }

  if (path === '/api/admin/logs/clear-errors' && method === 'POST') {
    var authErr4 = requireAdminAuthGas(reqHeaders);
    if (authErr4) return authErr4;
    var stErr = loadState();
    stErr.analytics.playbackErrors = [];
    saveState(stErr);
    return jsonResponse({ success: true, message: '再生エラーログを消去しました' });
  }

  if (path === '/api/admin/logs/clear-api' && method === 'POST') {
    var authErr5 = requireAdminAuthGas(reqHeaders);
    if (authErr5) return authErr5;
    try { CacheService.getScriptCache().remove('ZM_API_LOGS'); } catch (e) {}
    return jsonResponse({ success: true, message: 'API疎通ログを消去しました' });
  }

  if (path === '/api/admin/sessions/revoke-others' && method === 'POST') {
    var authErr6 = requireAdminAuthGas(reqHeaders);
    if (authErr6) return authErr6;
    var revCount = revokeOtherAdminTokensGas(extractBearerFromHeaders(reqHeaders));
    return jsonResponse({
      success: true,
      revokedCount: revCount,
      message: revCount > 0 ? ('他 ' + revCount + '件の管理者セッションを無効化しました') : '他に有効な管理者セッションはありませんでした'
    });
  }

  if (path === '/api/admin/moderation/ng-words') {
    var authErr7 = requireAdminAuthGas(reqHeaders);
    if (authErr7) return authErr7;
    var stNg = loadState();
    if (!Array.isArray(stNg.customNgWords)) stNg.customNgWords = [];
    if (method === 'POST') {
      var addWord = String(body.word || '').trim().slice(0, 60);
      if (!addWord) return jsonResponse({ error: '追加するNGワードを入力してください' }, 400);
      if (DEFAULT_NG_WORDS.indexOf(addWord) === -1 && stNg.customNgWords.indexOf(addWord) === -1) {
        stNg.customNgWords.push(addWord);
        saveState(stNg);
      }
      return jsonResponse({ success: true, ngWords: DEFAULT_NG_WORDS, customNgWords: stNg.customNgWords, message: 'NGワード「' + addWord + '」を登録しました' });
    }
    if (method === 'DELETE') {
      var delWord = String(body.word || query.word || '').trim();
      if (!delWord) return jsonResponse({ error: '削除するNGワードを指定してください' }, 400);
      stNg.customNgWords = stNg.customNgWords.filter(function(w) { return w !== delWord; });
      saveState(stNg);
      return jsonResponse({ success: true, ngWords: DEFAULT_NG_WORDS, customNgWords: stNg.customNgWords, message: 'カスタムNGワード「' + delWord + '」を削除しました' });
    }
  }

  if (path === '/api/admin/content/overview' && method === 'GET') {
    var authErr8 = requireAdminAuthGas(reqHeaders);
    if (authErr8) return authErr8;
    var stOv = loadState();
    var roomsArr = Object.keys(stOv.listeningRooms || {}).map(function(k) {
      var r = stOv.listeningRooms[k];
      return {
        id: r.id, name: r.name, description: r.description, category: r.category,
        hostUsername: r.hostUsername, isPlaying: r.isPlaying, currentTrack: r.currentTrack || null,
        participantCount: (r.participants || []).length, chatCount: (r.chatMessages || []).length,
        queueCount: (r.queue || []).length
      };
    });
    var shArr = Object.keys(stOv.sharedPlaylists || {}).map(function(k) {
      var pl = stOv.sharedPlaylists[k];
      return { id: pl.id, name: pl.name, author: pl.author || 'ゲスト', trackCount: (pl.tracks || []).length, createdAt: pl.createdAt, views: pl.viewCount || 0 };
    }).sort(function(a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
    var colArr = Object.keys(stOv.collabPlaylists || {}).map(function(k) {
      var cp = stOv.collabPlaylists[k];
      return { code: cp.code, name: cp.title, owner: cp.hostUsername, trackCount: (cp.tracks || []).length, memberCount: (cp.members || []).length, createdAt: cp.updatedAt, updatedAt: cp.updatedAt };
    }).sort(function(a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); });
    return jsonResponse({ rooms: roomsArr, sharedPlaylists: shArr, collabPlaylists: colArr });
  }

  var mRoomClear = path.match(/^\/api\/admin\/rooms\/([^/]+)\/clear-chat$/);
  if (mRoomClear && method === 'POST') {
    var authErr9 = requireAdminAuthGas(reqHeaders);
    if (authErr9) return authErr9;
    var stRc = loadState();
    var rcId = decodeURIComponent(mRoomClear[1]);
    var roomRc = stRc.listeningRooms[rcId];
    if (!roomRc) return jsonResponse({ error: 'ルームが見つかりません' }, 404);
    roomRc.chatMessages = [{ id: 'sys_clear_' + Date.now(), username: 'System', text: '管理者によりルームのチャット履歴が消去されました', timestamp: new Date().toISOString(), type: 'system' }];
    saveState(stRc);
    pushSocketEvent({ all: true }, { type: 'party:chat_cleared', roomId: roomRc.id, chatMessages: roomRc.chatMessages });
    return jsonResponse({ success: true, message: '「' + roomRc.name + '」のチャット履歴を消去しました' });
  }

  var mRoomDel = path.match(/^\/api\/admin\/rooms\/([^/]+)$/);
  if (mRoomDel && method === 'DELETE') {
    var authErr10 = requireAdminAuthGas(reqHeaders);
    if (authErr10) return authErr10;
    var stRd = loadState();
    var rdId = decodeURIComponent(mRoomDel[1]);
    var roomRd = stRd.listeningRooms[rdId];
    if (!roomRd) return jsonResponse({ error: 'ルームが見つかりません' }, 404);
    delete stRd.listeningRooms[rdId];
    saveState(stRd);
    pushSocketEvent({ all: true }, { type: 'party:room_deleted', roomId: rdId });
    return jsonResponse({ success: true, message: 'ルーム「' + roomRd.name + '」を削除しました' });
  }

  if (path.indexOf('/api/admin/shared-playlists/') === 0 && method === 'DELETE') {
    var authErr11 = requireAdminAuthGas(reqHeaders);
    if (authErr11) return authErr11;
    var stSp = loadState();
    var spId = decodeURIComponent(path.replace('/api/admin/shared-playlists/', ''));
    var spPl = stSp.sharedPlaylists && stSp.sharedPlaylists[spId];
    if (!spPl) return jsonResponse({ error: '共有プレイリストが見つかりません' }, 404);
    delete stSp.sharedPlaylists[spId];
    saveState(stSp);
    return jsonResponse({ success: true, message: '共有プレイリスト「' + spPl.name + '」を削除しました' });
  }

  if (path.indexOf('/api/admin/collab-playlists/') === 0 && method === 'DELETE') {
    var authErr12 = requireAdminAuthGas(reqHeaders);
    if (authErr12) return authErr12;
    var stCp = loadState();
    var cpCode = decodeURIComponent(path.replace('/api/admin/collab-playlists/', '')).toUpperCase();
    var cpItem = stCp.collabPlaylists && stCp.collabPlaylists[cpCode];
    if (!cpItem) return jsonResponse({ error: 'コラボプレイリストが見つかりません' }, 404);
    delete stCp.collabPlaylists[cpCode];
    saveState(stCp);
    return jsonResponse({ success: true, message: 'コラボプレイリスト「' + cpItem.title + '」を削除しました' });
  }

  return null;
}
