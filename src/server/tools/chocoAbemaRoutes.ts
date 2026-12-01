import express, { type Express, type Request, type Response } from 'express';
import { assertSafeHttpUrl } from './ssrfGuard.js';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const MOUNT_PREFIX = '/api/tools-app/choco-abema';
const MOUNT_BASE = `${MOUNT_PREFIX}/`;
const WORKER_LIST_URL =
  'https://raw.githubusercontent.com/kuru-bana/Link-list/refs/heads/main/proxy/worker/abema.json';
const WORKER_DECRYPT_KEY = Buffer.from('choco', 'utf8');
const WORKER_REFRESH_MS = 15 * 60 * 1000;
const WORKER_COOLDOWN_MS = 5 * 60 * 1000;

const FALLBACK_WORKERS = [
  'https://abema3.kuru-api-a64.workers.dev',
  'https://crimson-mouse-52ee.kuru-api-a64.workers.dev',
  'https://cf-all.a0966a-4e1.workers.dev',
];

const DROP_REQ_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'accept-encoding',
  'forwarded',
  'via',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'x-real-ip',
  'content-length',
]);

const DROP_RES_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
  'strict-transport-security',
  'x-frame-options',
  'set-cookie',
]);

const REWRITE_CONTENT_RE =
  /text\/html|application\/xhtml\+xml|javascript|ecmascript|text\/css|application\/json|mpegurl|dash\+xml|application\/xml|text\/xml/i;
const REQ_TEXT_RE = /json|x-www-form-urlencoded|text\/plain/i;

interface WorkerEntry {
  name: string;
  origin: string;
  limitedUntil: number;
}

const DEFAULT_FALLBACK_ORDER = [
  'https://abema3.kuru-api-a64.workers.dev',
  'https://crimson-mouse-52ee.kuru-api-a64.workers.dev',
  'https://cf-all.a0966a-4e1.workers.dev',
];

let workerPool: WorkerEntry[] = FALLBACK_WORKERS.map((origin, idx) => ({
  name: `鯖 ${idx + 1}`,
  origin,
  limitedUntil: 0,
}));
let lastPoolFetchAt = 0;
let refreshInFlight: Promise<WorkerEntry[]> | null = null;
let preferredWorkerOrigin: string = DEFAULT_FALLBACK_ORDER[0];

function decryptWorkerUrl(encoded: string): string {
  const clean = encoded.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean.padEnd(clean.length + ((4 - (clean.length % 4)) % 4), '=');
  const raw = Buffer.from(padded, 'base64');
  const out = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw[i] ^ WORKER_DECRYPT_KEY[i % WORKER_DECRYPT_KEY.length];
  }
  let decoded = out.toString('utf8').trim();
  for (let round = 0; round < 8 && !/^https?:\/\//i.test(decoded); round++) {
    const c = decoded.replace(/-/g, '+').replace(/_/g, '/');
    const p = c.padEnd(c.length + ((4 - (c.length % 4)) % 4), '=');
    decoded = Buffer.from(p, 'base64').toString('utf8').trim();
  }
  const parsed = assertSafeHttpUrl(decoded, ['workers.dev']);
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('Unexpected worker URL shape');
  }
  return parsed.origin;
}

async function refreshWorkerPool(force = false): Promise<WorkerEntry[]> {
  if (!force && Date.now() - lastPoolFetchAt < WORKER_REFRESH_MS && workerPool.length > 0) {
    return workerPool;
  }
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const resp = await fetch(WORKER_LIST_URL, {
        headers: { 'User-Agent': BROWSER_UA },
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as unknown;
      const list = Array.isArray(json)
        ? json
        : json && typeof json === 'object' && Array.isArray((json as any).workers)
          ? (json as any).workers
          : [];

      const existingMap = new Map(workerPool.map((w) => [w.origin, w]));
      const next: WorkerEntry[] = [];
      const seen = new Set<string>();

      for (const item of list) {
        if (typeof item !== 'string' || !item.trim()) continue;
        try {
          const origin = item.startsWith('http')
            ? assertSafeHttpUrl(item, ['workers.dev']).origin
            : decryptWorkerUrl(item);
          if (seen.has(origin)) continue;
          seen.add(origin);
          const prev = existingMap.get(origin);
          next.push({
            name: `鯖 ${next.length + 1}`,
            origin,
            limitedUntil: prev ? prev.limitedUntil : 0,
          });
        } catch {
          // Ignore malformed/disallowed worker entries
        }
      }

      if (next.length > 0) {
        workerPool = next;
        lastPoolFetchAt = Date.now();
        if (!next.some((w) => w.origin === preferredWorkerOrigin)) {
          const defaultAlive = next.find((w) => DEFAULT_FALLBACK_ORDER.includes(w.origin));
          preferredWorkerOrigin = defaultAlive ? defaultAlive.origin : next[0].origin;
        }
      }
    } catch {
      lastPoolFetchAt = Date.now();
    } finally {
      refreshInFlight = null;
    }
    return workerPool;
  })();

  return refreshInFlight;
}

function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(/;\s*/)) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}

function findWorkerByNameOrIndex(pool: WorkerEntry[], selector: string | null | undefined): WorkerEntry | null {
  if (!selector) return null;
  const trimmed = selector.trim();
  const byName = pool.find((w) => w.name === trimmed || w.origin === trimmed);
  if (byName) return byName;
  const idx = parseInt(trimmed, 10);
  if (!Number.isNaN(idx) && idx >= 0 && idx < pool.length) return pool[idx];
  return null;
}

function getSelectedWorker(req: Request): { worker: WorkerEntry | null; selectedByUser: boolean; list: WorkerEntry[] } {
  const cookieSel = parseCookieValue(req.headers.cookie, 'choco_abema_w');
  const found = findWorkerByNameOrIndex(workerPool, cookieSel);
  if (found) {
    return { worker: found, selectedByUser: true, list: workerPool };
  }
  const pref = workerPool.find((w) => w.origin === preferredWorkerOrigin) || workerPool[0] || null;
  return { worker: pref, selectedByUser: false, list: workerPool };
}

function getOrderedWorkers(req: Request, requestedIdx?: number): WorkerEntry[] {
  const now = Date.now();
  const available = workerPool.filter((w) => w.limitedUntil <= now);
  const pool = available.length > 0 ? available : workerPool;

  if (
    typeof requestedIdx === 'number' &&
    !Number.isNaN(requestedIdx) &&
    requestedIdx >= 0 &&
    requestedIdx < workerPool.length
  ) {
    const picked = workerPool[requestedIdx];
    return [picked, ...pool.filter((w) => w.origin !== picked.origin)];
  }

  const { worker: selected } = getSelectedWorker(req);
  if (selected && selected.limitedUntil <= now) {
    return [selected, ...pool.filter((w) => w.origin !== selected.origin)];
  }

  // Prefer known healthy fallback order first if no active preference
  const sorted = [...pool].sort((a, b) => {
    const ai = DEFAULT_FALLBACK_ORDER.indexOf(a.origin);
    const bi = DEFAULT_FALLBACK_ORDER.indexOf(b.origin);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
  return sorted;
}

function markWorkerLimited(origin: string, retryAfterHeader?: string | null) {
  const sec = retryAfterHeader ? parseInt(retryAfterHeader, 10) : NaN;
  const cooldown = Number.isFinite(sec) && sec > 0 ? Math.min(sec * 1000, 15 * 60 * 1000) : WORKER_COOLDOWN_MS;
  const entry = workerPool.find((w) => w.origin === origin);
  if (entry) {
    entry.limitedUntil = Date.now() + cooldown;
  }
}

function escHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function checkWorkerStatus(worker: WorkerEntry) {
  const now = Date.now();
  if (worker.limitedUntil > now) {
    return {
      ok: false,
      limited: true,
      leftMs: worker.limitedUntil - now,
      status: 429,
      ms: 0,
    };
  }
  const t0 = Date.now();
  try {
    const safe = assertSafeHttpUrl(worker.origin, ['workers.dev']);
    const resp = await fetch(`${safe.origin}/__info?json`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Choco-Abema-proxy-server/1.0',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(7000),
    });
    const ms = Date.now() - t0;
    if (resp.status === 429) {
      markWorkerLimited(safe.origin, resp.headers.get('retry-after'));
      return {
        ok: false,
        limited: true,
        leftMs: WORKER_COOLDOWN_MS,
        status: 429,
        ms,
      };
    }
    const text = await resp.text();
    let info: any = null;
    try {
      info = JSON.parse(text);
    } catch {
      info = null;
    }
    if (resp.status !== 200 || !info || !info.execution) {
      return {
        ok: false,
        status: resp.status,
        ms,
        error: resp.status >= 500 ? `HTTP ${resp.status}` : '応答を確認できませんでした',
      };
    }
    return {
      ok: true,
      status: 200,
      ms,
      colo: String(info.execution.colo || ''),
      place: String(info.execution.name || ''),
      country: String(info.execution.country || ''),
      inJapan: Boolean(info.inJapan),
      egress: info.egress
        ? {
            ip: String(info.egress.ip || ''),
            country: String(info.egress.country || ''),
            city: String(info.egress.city || ''),
          }
        : null,
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      ms: Date.now() - t0,
      error: err?.name === 'TimeoutError' ? 'タイムアウト' : '応答なし',
    };
  }
}

function buildServersPageHtml(req: Request): string {
  const { worker: active, selectedByUser, list } = getSelectedWorker(req);
  const cardsHtml = list
    .map((w, idx) => {
      const isCur = Boolean(active && w.origin === active.origin);
      const isUserSel = isCur && selectedByUser;
      const delay = (0.1 + idx * 0.06).toFixed(2);
      return `<li class="card${isCur ? ' cur' : ''}" data-w="${escHtml(w.name)}" style="animation-delay:${delay}s">
  <span class="dot"></span>
  <div class="main">
    <div class="name">${escHtml(w.name)}${isUserSel ? '<span class="badge">選択中</span>' : isCur ? '<span class="badge">自動選択</span>' : ''}</div>
    <div class="st">確認中…</div>
  </div>
  <a class="btn${isCur ? ' ghost' : ''}" href="${MOUNT_BASE}__select?w=${encodeURIComponent(w.name)}">${isCur ? 'このまま入る' : 'この鯖で入る'}</a>
</li>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Choco-Abema サーバー選択</title>
<style>
  *{box-sizing:border-box}
  html,body{margin:0;min-height:100%;background:#070709;color:#f4f4f5;font-family:system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif}
  .wrap{max-width:640px;margin:0 auto;padding:24px 16px 40px}
  .head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
  .title{margin:0;font-size:20px;font-weight:800;letter-spacing:-0.01em}
  .tag{margin:4px 0 0;font-size:12px;color:#a1a1aa}
  .sum{font-size:12px;font-weight:700;color:#d4d4d8;background:#141419;border:1px solid #27272a;padding:6px 10px;border-radius:8px}
  ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
  .card{display:flex;align-items:center;gap:12px;padding:13px 14px;border-radius:12px;background:#111116;border:1px solid #27272a;transition:border-color .15s,background .15s}
  .card.cur{border-color:#ef1d36;background:#191015}
  .dot{width:10px;height:10px;border-radius:50%;background:#52525b;flex:none}
  .card[data-state="ok"] .dot{background:#22c55e;box-shadow:0 0 8px rgba(34,197,94,.6)}
  .card[data-state="lock"] .dot{background:#f59e0b}
  .card[data-state="down"] .dot{background:#ef4444}
  .main{flex:1;min-width:0}
  .name{font-size:14px;font-weight:700;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .badge{font-size:10px;font-weight:700;padding:2px 7px;border-radius:6px;background:rgba(239,29,54,.18);color:#fca5a5;border:1px solid rgba(239,29,54,.4)}
  .st{margin-top:4px;font-size:12px;color:#a1a1aa;line-height:1.45;word-break:break-word}
  .ok{color:#4ade80}
  .warn{color:#fbbf24}
  .ng{color:#f87171}
  .btn{flex:none;text-decoration:none;padding:9px 14px;border-radius:9px;font-size:12px;font-weight:700;background:#ef1d36;color:#fff;white-space:nowrap}
  .btn.ghost{background:#27272a;color:#f4f4f5;border:1px solid #3f3f46}
  .foot{margin-top:16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  .re{cursor:pointer;padding:8px 14px;border-radius:9px;border:1px solid #3f3f46;background:#18181b;color:#f4f4f5;font-size:12px;font-weight:700}
  .note{margin:12px 0 0;font-size:11.5px;line-height:1.6;color:#71717a}
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <div>
      <h1 class="title">Choco-Abema サーバー選択</h1>
      <p class="tag">接続する中継鯖を選んでください（「日本」表示の鯖が推奨です）</p>
    </div>
    <div class="sum" id="sum">確認中…</div>
  </div>
  <ul>
${cardsHtml}
  </ul>
  <div class="foot">
    <button class="re" id="re" type="button">すべての鯖を再確認</button>
  </div>
  <p class="note">選んだサーバーはこのセッションに記憶されます。動作が重い場合や再生できない場合は別の「稼働中（日本）」サーバーに切り替えてください。</p>
</div>
<script>
(function(){
  var cards = Array.prototype.slice.call(document.querySelectorAll('.card'));
  var sum = document.getElementById('sum');
  function e(s){ var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }
  function setState(li, state, html){ li.dataset.state = state; li.querySelector('.st').innerHTML = html; }

  async function check(li){
    try {
      var r = await fetch(${JSON.stringify(`${MOUNT_BASE}__servers/status?w=`)} + encodeURIComponent(li.dataset.w), { cache: 'no-store' });
      var d = await r.json();
      if (d.limited) {
        setState(li, 'lock', '<b class="warn">制限中(429)</b> / あと約 ' + Math.ceil((d.leftMs || 60000) / 60000) + ' 分は使いません');
        return 'down';
      }
      if (!d.ok) {
        setState(li, 'down', '<b class="ng">停止中の可能性</b> / ' + e(d.error || ('エラー ' + d.status)));
        return 'down';
      }
      var parts = ['<b class="ok">稼働中</b>'];
      if (d.colo) {
        parts.push((d.inJapan ? '<span class="ok">日本</span> ' : '') + e(d.colo) + (d.place ? ' / ' + e(d.place) : ''));
      }
      if (d.egress && d.egress.ip) {
        parts.push('出口 ' + e(d.egress.ip));
      }
      parts.push(e(d.ms) + ' ms');
      setState(li, 'ok', parts.join(' / '));
      return 'ok';
    } catch (err) {
      setState(li, 'down', '<b class="ng">確認できませんでした</b>');
      return 'down';
    }
  }

  async function checkAll(){
    sum.textContent = '確認中…';
    cards.forEach(function(li){ setState(li, 'check', '確認中…'); });
    var res = await Promise.all(cards.map(check));
    var okCount = res.filter(function(x){ return x === 'ok'; }).length;
    sum.textContent = '稼働 ' + okCount + ' / ' + cards.length;
  }

  document.getElementById('re').addEventListener('click', checkAll);
  checkAll();
})();
</script>
</body>
</html>`;
}

function swapOriginToMountPrefix(text: string, fromOrigin: string): string {
  if (!text || !fromOrigin) return text;
  const fromUrl = new URL(fromOrigin);
  const httpFrom = fromUrl.origin;
  const wsFrom = httpFrom.replace(/^http/i, 'ws');

  let out = text;
  if (out.includes(httpFrom)) {
    out = out.split(httpFrom).join(MOUNT_PREFIX);
  }
  if (out.includes(wsFrom)) {
    out = out.split(wsFrom).join(MOUNT_PREFIX);
  }
  return out;
}

function swapMountUrlsToWorkerOrigin(text: string, workerOrigin: string): string {
  if (!text) return text;
  const safeWorker = new URL(workerOrigin).origin;
  const wsWorker = safeWorker.replace(/^http/i, 'ws');
  return text
    .replace(new RegExp(`https?://[^/"'\\s<>]+${MOUNT_PREFIX}`, 'gi'), safeWorker)
    .replace(new RegExp(`wss?://[^/"'\\s<>]+${MOUNT_PREFIX}`, 'gi'), wsWorker)
    .split(MOUNT_PREFIX)
    .join(safeWorker);
}

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return req.secure || forwardedProto === 'https';
}

function stripCookieName(cookieHeader: string, nameToStrip: string): string {
  return cookieHeader
    .split(/;\s*/)
    .map((p) => p.trim())
    .filter((p) => {
      if (!p) return false;
      const eq = p.indexOf('=');
      const k = (eq === -1 ? p : p.slice(0, eq)).trim();
      return k !== nameToStrip;
    })
    .join('; ');
}

function rewriteUpstreamSetCookie(rawCookie: string, isHttps: boolean): string {
  const parts = rawCookie.split(';');
  const first = (parts[0] || '').trim();
  const attrs: string[] = [];
  for (let i = 1; i < parts.length; i++) {
    const a = parts[i].trim();
    if (!a) continue;
    if (/^(domain|path|samesite|secure|partitioned)=?/i.test(a)) continue;
    attrs.push(a);
  }
  attrs.push('Path=/');
  if (isHttps) {
    attrs.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  return [first, ...attrs].join('; ');
}

function forwardUpstreamSetCookies(upstream: globalThis.Response, res: Response, isHttps: boolean) {
  const setCookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
  for (const sc of setCookies) {
    if (!sc) continue;
    res.append('Set-Cookie', rewriteUpstreamSetCookie(sc, isHttps));
  }
}

function toB64Url(str: string): string {
  return Buffer.from(str, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function rewriteHtmlSvgUseHref(html: string): string {
  return html.replace(
    /(\bxlink:href\s*=\s*["'])(\/(?!\/|api\/tools-app\/)[^"']*)/gi,
    (_m, prefix: string, relPath: string) => {
      const hashIdx = relPath.indexOf('#');
      const pathPart = hashIdx === -1 ? relPath : relPath.slice(0, hashIdx);
      const hashPart = hashIdx === -1 ? '' : relPath.slice(hashIdx);
      const encoded = toB64Url(`https://abema.tv${pathPart}`);
      return `${prefix}${MOUNT_BASE}${encoded}/${hashPart}`;
    }
  );
}

function normalizeOutboundReferer(referer: string | undefined, req: Request, workerOrigin: string): string {
  const safeWorker = new URL(workerOrigin).origin;
  if (!referer) return `${safeWorker}/`;
  let out = swapMountUrlsToWorkerOrigin(referer, safeWorker);
  try {
    const refUrl = new URL(out);
    const reqHosts = new Set<string>();
    const rawHost = String(req.headers.host || '').split(',')[0].trim();
    const fwdHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
    if (rawHost) reqHosts.add(rawHost.toLowerCase());
    if (fwdHost) reqHosts.add(fwdHost.toLowerCase());
    if (reqHosts.has(refUrl.host.toLowerCase())) {
      let p = refUrl.pathname;
      if (p === MOUNT_PREFIX) p = '/';
      else if (p.startsWith(`${MOUNT_PREFIX}/`)) p = p.slice(MOUNT_PREFIX.length);
      out = `${safeWorker}${p}${refUrl.search}${refUrl.hash}`;
    }
  } catch {
    out = `${safeWorker}/`;
  }
  return out;
}

function patchWorkerClientBootstrap(html: string): string {
  if (!html.includes('window.__px')) return html;

  let out = html;

  // 0. Resolve PROXY from browser `location.origin` when rewritten to root-relative `/api/tools-app/choco-abema`
  //    so HTTPS previews never get `http://` mixed-content or `localhost` URLs from proxy headers.
  out = out.replace(
    /(\(function\s*\(REAL,\s*PROXY(?:,\s*[^)]*)?\)\s*\{\s*)(if\s*\(window\.__px\))/,
    `$1if (PROXY && PROXY.charAt(0) === '/') { PROXY = location.origin + PROXY; } $2`
  );

  // 1. Allow the ABEMA compatibility plugin (Request.url, abm_token reset, responseURL, about:blank block)
  //    to activate inside EmbeddedToolFrame's iframe (`window.top !== window`).
  out = out.replace(
    'if (!ok || window.top !== window) return;',
    'if (!ok) return;'
  );

  // 2. Align virtual pathname for ABEMA's React Router even inside EmbeddedToolFrame's iframe
  //    so ABEMA sees `/` instead of `/api/tools-app/choco-abema/`.
  out = out.replace(
    'var SPOOF = window.top === window;',
    'var SPOOF = /(^|\\.)(abema\\.tv|abema\\.io|ameba\\.jp)$/i.test(new NU(REAL).hostname);'
  );

  // 3. Teach `proxiedPath` to strip `/api/tools-app/choco-abema` prefix before matching `/<base64>/`.
  out = out.replace(
    /function proxiedPath\(p\)\s*\{\s*var m = p\.match\(/,
    `function proxiedPath(p) { var PFX = ${JSON.stringify(MOUNT_PREFIX)}; if (p === PFX) p = '/'; else if (p.indexOf(PFX + '/') === 0) p = p.slice(PFX.length); var m = p.match(`
  );

  // 4. Teach `ownUrl` to strip `/api/tools-app/choco-abema` from `a.pathname` before resolving against REAL.
  out = out.replace(
    /try\s*\{\s*return new NU\(a\.pathname \+ a\.search \+ a\.hash,\s*REAL\)\.href;\s*\}/,
    `try { var __pp = a.pathname; var __pfx = ${JSON.stringify(MOUNT_PREFIX)}; if (__pp === __pfx) __pp = '/'; else if (__pp.indexOf(__pfx + '/') === 0) __pp = __pp.slice(__pfx.length); return new NU(__pp + a.search + a.hash, REAL).href; }`
  );

  // 5. Teach outer `px` to also handle root-relative `/api/tools-app/choco-abema/...` paths without double-wrapping.
  out = out.replace(
    /function px\(u,\s*base\)\s*\{\s*if \(u == null\) return u;\s*var s = String\(u\)\.trim\(\);\s*if \(!s \|\| s\.charAt\(0\) === '#'/g,
    `function px(u, base) { if (u == null) return u; var s = String(u).trim(); var __pfx = ${JSON.stringify(MOUNT_PREFIX)}; if (s.indexOf(__pfx + '/') === 0) { if (proxiedPath(s)) return s; s = s.slice(__pfx.length) || '/'; } if (!s || s.charAt(0) === '#'`
  );

  // 6. Teach `real(u)` to strip `/api/tools-app/choco-abema` and match `a.href.indexOf(PROXY + '/') === 0`
  //    (since `PROXY` now includes `/api/tools-app/choco-abema` while `a.origin` does not).
  out = out.replace(
    /function real\(u\)\s*\{\s*try\s*\{\s*var a = new NU\(String\(u\),\s*location\.href\);\s*var m = a\.pathname\.match\(/,
    `function real(u) { try { var a = new NU(String(u), location.href); var __pfx = ${JSON.stringify(MOUNT_PREFIX)}; var __rp = a.pathname.indexOf(__pfx + '/') === 0 ? a.pathname.slice(__pfx.length) : a.pathname; var m = __rp.match(`
  );
  out = out.replace(
    /if \(m && a\.origin === PROXY\)/g,
    `if (m && (a.href.indexOf(PROXY + '/') === 0 || a.origin === new NU(PROXY).origin))`
  );

  // 7. Patch `wkBoot` inside Web Workers for root-relative `/api/tools-app/choco-abema/...` paths
  out = out.replace(
    /if \(s\.indexOf\(PROXY \+ '\/'\) === 0 \|\| s\.indexOf\(WSP \+ '\/'\) === 0\) return u;/,
    `var __pfx = ${JSON.stringify(MOUNT_PREFIX)}; if (s.indexOf(__pfx + '/') === 0) { return s.indexOf(PROXY + '/') === 0 ? u : (PROXY + s.slice(__pfx.length)); } if (s.indexOf(PROXY + '/') === 0 || s.indexOf(WSP + '/') === 0) return u;`
  );

  // 8. Fix ABEMA `unwrapUrl` so `a.origin === new NU(PROXY).origin` also strips MOUNT_PREFIX properly
  out = out.replace(
    /if\s*\(a\.origin\s*===\s*PROXY\)\s*return\s*new\s*NU\(a\.pathname\s*\+\s*a\.search\s*\+\s*a\.hash,\s*REAL\)\.href;/,
    `if (a.origin === new NU(PROXY).origin) { var __up = a.pathname; var __pfx2 = ${JSON.stringify(MOUNT_PREFIX)}; if (__up.indexOf(__pfx2 + '/') === 0) __up = __up.slice(__pfx2.length); return new NU(__up + a.search + a.hash, REAL).href; }`
  );

  // 9. Proxy SVG `<use xlink:href="...">` via setAttribute & setAttributeNS so header/UI icons load
  out = out.replace(
    /var URLATTR = \{ src: 1, href: 1, poster: 1, action: 1, formaction: 1, data: 1 \};/,
    `var URLATTR = { src: 1, href: 1, 'xlink:href': 1, poster: 1, action: 1, formaction: 1, data: 1 }; var sans = Element.prototype.setAttributeNS; if (sans) { Element.prototype.setAttributeNS = function (ns, n, v) { var l = String(n).toLowerCase(); if (l === 'href' || l === 'xlink:href') v = px(v); return sans.call(this, ns, n, v); }; }`
  );

  // 10. Ensure `document.cookie` writes persist inside cross-site HTTPS iframes (SameSite=None; Secure; Partitioned)
  out = out.replace(
    /\.filter\(function \(s\) \{ return s && !\/\^\(domain\|path\)=\/i\.test\(s\); \}\);\s*rest\.push\('path=\/'\);/,
    `.filter(function (s) { return s && !/^(domain|path|samesite|secure|partitioned)(?:=|$)/i.test(s); }); rest.push('path=/'); if (location.protocol === 'https:') { rest.push('SameSite=None', 'Secure', 'Partitioned'); }`
  );

  return out;
}

function buildChocoAbemaErrorHtml(status: number): string {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Choco-Abema</title>
</head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#09090b;color:#f4f4f5;font-family:system-ui,-apple-system,sans-serif;padding:24px;box-sizing:border-box;">
  <div style="max-width:480px;width:100%;background:#111114;border:1px solid #27272a;border-radius:16px;padding:24px;text-align:center;">
    <div style="font-size:18px;font-weight:700;margin-bottom:8px;">Choco-Abema 接続待機中</div>
    <p style="font-size:13px;line-height:1.65;color:#a1a1aa;margin:0 0 18px;">
      現在利用可能な中継サーバーが混雑しています（HTTP ${status}）。別のサーバーに切り替えて再接続できます。
    </p>
    <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
      <a href="${MOUNT_BASE}__servers" style="display:inline-flex;align-items:center;padding:10px 18px;border-radius:10px;background:#ef1d36;color:#fff;text-decoration:none;font-weight:700;font-size:13px;">サーバーを選択</a>
      <a href="${MOUNT_BASE}?mirror=0" style="display:inline-flex;align-items:center;padding:10px 18px;border-radius:10px;background:#27272a;color:#f4f4f5;text-decoration:none;font-weight:700;font-size:13px;border:1px solid #3f3f46;">別のサーバーで再試行</a>
    </div>
  </div>
</body>
</html>`;
}

export function registerChocoAbemaRoutes(app: Express) {
  // Warm up worker pool in background on server start
  refreshWorkerPool().catch(() => {});

  app.get(`${MOUNT_BASE}__servers`, async (req: Request, res: Response) => {
    await refreshWorkerPool();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(buildServersPageHtml(req));
  });

  app.get(`${MOUNT_BASE}__servers/status`, async (req: Request, res: Response) => {
    await refreshWorkerPool();
    res.setHeader('Cache-Control', 'no-store');
    const selector = typeof req.query.w === 'string' ? req.query.w : '';
    const worker = findWorkerByNameOrIndex(workerPool, selector);
    if (!worker) {
      return res.status(404).json({ ok: false, error: 'サーバーが見つかりません' });
    }
    const status = await checkWorkerStatus(worker);
    return res.json(status);
  });

  app.get(`${MOUNT_BASE}__select`, async (req: Request, res: Response) => {
    await refreshWorkerPool();
    const selector = typeof req.query.w === 'string' ? req.query.w : '';
    const picked = findWorkerByNameOrIndex(workerPool, selector);
    if (!picked) {
      return res.redirect(302, `${MOUNT_BASE}__servers`);
    }

    picked.limitedUntil = 0;
    preferredWorkerOrigin = picked.origin;

    const isHttps = isHttpsRequest(req);
    const cookieParts = [
      `choco_abema_w=${encodeURIComponent(picked.name)}`,
      `Path=${MOUNT_BASE}`,
      'Max-Age=2592000',
      'HttpOnly',
      isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax',
    ];
    res.setHeader('Set-Cookie', cookieParts.join('; '));
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, MOUNT_BASE);
  });

  app.all(
    [MOUNT_PREFIX, `${MOUNT_PREFIX}/*`],
    express.raw({ type: '*/*', limit: '5mb' }),
    async (req: Request, res: Response) => {
      if (req.path === MOUNT_PREFIX) {
        const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
        return res.redirect(`${MOUNT_BASE}${qs}`);
      }

      const rawTail = String(req.params[0] || '');
      if (rawTail.includes('\0') || rawTail.includes('\\') || rawTail.includes('..')) {
        return res.status(400).send('Invalid path');
      }

      await refreshWorkerPool();

      // Parse URL query cleanly and strip internal cache-buster `_v` / `mirror`
      const reqUrlObj = new URL(req.originalUrl, 'http://localhost');
      const mirrorParam = reqUrlObj.searchParams.get('mirror');
      const requestedIdx = mirrorParam !== null ? parseInt(mirrorParam, 10) : undefined;
      reqUrlObj.searchParams.delete('mirror');
      reqUrlObj.searchParams.delete('_v');
      const querySuffix = reqUrlObj.search ? reqUrlObj.search : '';

      // Always keep a single leading slash so `new URL(relPath, workerOrigin)` never changes origin
      const cleanRelPath = '/' + rawTail.replace(/^\/+/, '');
      const workers = getOrderedWorkers(req, requestedIdx);

      let lastStatus = 502;

      for (const worker of workers) {
        try {
          const safeWorker = assertSafeHttpUrl(worker.origin, ['workers.dev']);
          const targetUrl = new URL(cleanRelPath + querySuffix, safeWorker.origin);
          if (targetUrl.origin !== safeWorker.origin) {
            return res.status(400).send('Invalid upstream target');
          }

          const outHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers)) {
            const lk = k.toLowerCase();
            if (DROP_REQ_HEADERS.has(lk) || v === undefined) continue;
            outHeaders[lk] = Array.isArray(v) ? v.join(', ') : String(v);
          }

          outHeaders['user-agent'] = req.get('user-agent') || BROWSER_UA;
          outHeaders['accept-encoding'] = 'identity';
          if (outHeaders.cookie) {
            const stripped = stripCookieName(outHeaders.cookie, 'choco_abema_w');
            if (stripped) outHeaders.cookie = stripped;
            else delete outHeaders.cookie;
          }
          outHeaders.referer = normalizeOutboundReferer(outHeaders.referer, req, safeWorker.origin);
          if (outHeaders.origin) {
            outHeaders.origin = safeWorker.origin;
          } else if (req.method !== 'GET' && req.method !== 'HEAD') {
            outHeaders.origin = safeWorker.origin;
          }

          let outBody: Uint8Array<ArrayBuffer> | undefined;
          const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
          if (hasBody && req.body !== undefined) {
            const ctype = String(req.headers['content-type'] || '');
            let rawBuf: Buffer | null = null;
            if (Buffer.isBuffer(req.body)) {
              rawBuf = req.body;
            } else if (typeof req.body === 'string') {
              rawBuf = Buffer.from(req.body, 'utf8');
            } else if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
              rawBuf = Buffer.from(JSON.stringify(req.body), 'utf8');
            }
            if (rawBuf && rawBuf.length > 0) {
              if (REQ_TEXT_RE.test(ctype) && rawBuf.length <= 262144) {
                const swappedBody = swapMountUrlsToWorkerOrigin(rawBuf.toString('utf8'), safeWorker.origin);
                rawBuf = Buffer.from(swappedBody, 'utf8');
              }
              const copy = new Uint8Array(new ArrayBuffer(rawBuf.length));
              copy.set(rawBuf);
              outBody = copy;
            }
          }

          const upstream = await fetch(targetUrl.toString(), {
            method: req.method,
            headers: outHeaders,
            redirect: 'manual',
            body: outBody,
            signal: AbortSignal.timeout(15000),
          });

          lastStatus = upstream.status;

          // Rotate immediately if this worker is rate-limited (429) or failing with 5xx
          if (upstream.status === 429 || upstream.status === 502 || upstream.status === 503) {
            if (upstream.status === 429) {
              markWorkerLimited(safeWorker.origin, upstream.headers.get('retry-after'));
            }
            continue;
          }

          const ct = upstream.headers.get('content-type') || '';
          const isHttps = isHttpsRequest(req);

          // Handle 3xx redirects cleanly inside /api/tools-app/choco-abema/
          const loc = upstream.headers.get('location');
          if (loc && upstream.status >= 300 && upstream.status < 400) {
            forwardUpstreamSetCookies(upstream, res, isHttps);
            let nextLoc = swapOriginToMountPrefix(loc, safeWorker.origin);
            if (nextLoc.startsWith('/') && !nextLoc.startsWith('//') && !nextLoc.startsWith(MOUNT_PREFIX)) {
              nextLoc = `${MOUNT_PREFIX}${nextLoc}`;
            }
            return res.redirect(upstream.status, nextLoc);
          }

          // Forward safe response headers
          upstream.headers.forEach((value, key) => {
            const lk = key.toLowerCase();
            if (DROP_RES_HEADERS.has(lk)) return;
            if (lk === 'content-security-policy') {
              const relaxed = value
                .replace(/;?\s*frame-ancestors[^;]*/gi, '')
                .replace(/^\s*;\s*/, '');
              if (relaxed) res.setHeader(key, relaxed);
              return;
            }
            res.setHeader(key, value);
          });
          forwardUpstreamSetCookies(upstream, res, isHttps);

          // Pin this healthy worker for subsequent asset/API fetches
          preferredWorkerOrigin = safeWorker.origin;

          const canRewrite =
            req.method !== 'HEAD' &&
            upstream.status !== 204 &&
            upstream.status !== 304 &&
            REWRITE_CONTENT_RE.test(ct);

          if (canRewrite) {
            let text = await upstream.text();

            // Check if a worker itself returned ABEMA's geo-block page on root HTML; try next worker if so
            if (
              cleanRelPath === '/' &&
              ct.includes('text/html') &&
              text.includes('このサービスはお住まいの地域からはご利用になれません')
            ) {
              markWorkerLimited(safeWorker.origin);
              continue;
            }

            text = swapOriginToMountPrefix(text, safeWorker.origin);
            if (ct.includes('text/html')) {
              text = rewriteHtmlSvgUseHref(text);
              text = patchWorkerClientBootstrap(text);
            }

            res.setHeader('Content-Type', ct || 'text/html; charset=utf-8');
            return res.status(upstream.status).send(text);
          }

          const buf = Buffer.from(await upstream.arrayBuffer());
          return res.status(upstream.status).send(buf);
        } catch {
          // Try next worker in pool
        }
      }

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(buildChocoAbemaErrorHtml(lastStatus));
    }
  );
}
