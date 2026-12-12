// Google Apps Script (HtmlService) runtime bridge
// Completely no-op when running on standard Node/Express/Vercel server.

import {
  extractYtVideoId,
  fetchStreamBlobViaBridge,
  pickAudioStreamFormat,
  resolveDirectYtStreams,
} from './ytStreamBridge';

interface GasSocketInstance {
  readyState: number;
  onopen: ((ev: any) => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((ev: any) => void) | null;
  onclose: ((ev: any) => void) | null;
  send: (data: string) => void;
  close: () => void;
}

interface GasDispatchResult {
  status?: number;
  headers?: Record<string, string>;
  data?: any;
  rawText?: string;
  base64Body?: string;
}

function getGasRunner(): any {
  if (typeof window === 'undefined') return null;
  const g = (window as any).google;
  return g && g.script && g.script.run ? g.script.run : null;
}

function callGasServer<T = any>(fnName: string, ...args: any[]): Promise<T> {
  return new Promise((resolve, reject) => {
    const runner = getGasRunner();
    if (!runner) {
      reject(new Error('GAS runner unavailable'));
      return;
    }
    runner
      .withSuccessHandler((res: T) => resolve(res))
      .withFailureHandler((err: any) => reject(err))
      [fnName](...args);
  });
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const len = binary.length;
  const buf = new ArrayBuffer(len);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function extractHeadersObj(rawHeaders?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders) return out;
  try {
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((v, k) => {
        out[k] = v;
      });
    } else if (Array.isArray(rawHeaders)) {
      for (const [k, v] of rawHeaders) {
        if (k) out[k] = String(v);
      }
    } else {
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (v !== undefined) out[k] = String(v);
      }
    }
  } catch {
    // ignore header parse errors
  }
  return out;
}

async function serializeBodyForGas(body: any): Promise<string> {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) {
    return `__GAS_B64__:${uint8ToBase64(new Uint8Array(body))}`;
  }
  if (ArrayBuffer.isView(body)) {
    return `__GAS_B64__:${uint8ToBase64(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))}`;
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) {
    const ab = await body.arrayBuffer();
    return `__GAS_B64__:${uint8ToBase64(new Uint8Array(ab))}`;
  }
  try {
    return JSON.stringify(body);
  } catch {
    return String(body);
  }
}

function normalizeAppPath(rawUrl: string): string {
  if (!rawUrl) return '';
  if (typeof window !== 'undefined' && rawUrl.startsWith(window.location.origin)) {
    return rawUrl.slice(window.location.origin.length);
  }
  if (rawUrl.startsWith('./')) {
    return rawUrl.slice(1);
  }
  return rawUrl;
}

function getLocalAssetDataUrl(pathAndQuery: string): string | null {
  const cleanNoQuery = pathAndQuery.split('?')[0].split('#')[0];
  const localMap = (window as any).__GAS_LOCAL_ASSETS__ || {};
  const dataUrl = localMap[cleanNoQuery];
  if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
    return dataUrl;
  }
  return null;
}

function buildResponseFromGasResult(result: GasDispatchResult | null | undefined): Response {
  const status = result?.status || 200;
  const headers = new Headers(result?.headers || { 'Content-Type': 'application/json' });

  if (typeof result?.base64Body === 'string') {
    const bytes = base64ToUint8(result.base64Body);
    return new Response(bytes, { status, headers });
  }

  const payload =
    result?.rawText !== undefined
      ? result.rawText
      : JSON.stringify(result?.data !== undefined ? result.data : {});
  return new Response(payload, { status, headers });
}

function buildIframeChildShim(): string {
  return `<script>
(function(){
  try {
    var parentWin = window.parent;
    if (!parentWin || !parentWin.__GAS_BRIDGE_FETCH__) return;
    function normUrl(u) {
      if (typeof u !== 'string') return '';
      if (u.indexOf(window.location.origin + '/api/') === 0) {
        return u.slice(window.location.origin.length);
      }
      return u;
    }
    var origFetch = window.fetch ? window.fetch.bind(window) : null;
    window.fetch = function(input, init) {
      var raw = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      var norm = normUrl(raw);
      if (norm.indexOf('/api/') === 0) {
        var reqHeaders = (init && init.headers) || {};
        var method = (init && init.method) || (input && input.method) || 'GET';
        var body = init && init.body !== undefined ? init.body : undefined;
        return parentWin.__GAS_BRIDGE_FETCH__(norm, { method: method, headers: reqHeaders, body: body });
      }
      return origFetch ? origFetch(input, init) : Promise.reject(new Error('fetch unavailable'));
    };
    var NativeXHR = window.XMLHttpRequest;
    if (NativeXHR) {
      window.XMLHttpRequest = function() {
        var xhr = new NativeXHR();
        var origOpen = xhr.open.bind(xhr);
        var targetPath = '';
        var targetMethod = 'GET';
        var reqHeaders = {};
        var self = this;
        var respType = '';
        this.readyState = 0;
        this.status = 0;
        this.statusText = '';
        this.responseText = '';
        this.response = null;
        this.onreadystatechange = null;
        this.onload = null;
        this.onloadend = null;
        this.onerror = null;
        this.open = function(m, u) {
          var norm = normUrl(String(u || ''));
          if (norm.indexOf('/api/') === 0) {
            targetPath = norm;
            targetMethod = String(m || 'GET').toUpperCase();
            self.readyState = 1;
            return;
          }
          targetPath = '';
          return origOpen.apply(xhr, arguments);
        };
        this.setRequestHeader = function(k, v) {
          if (targetPath) { reqHeaders[k] = v; return; }
          return xhr.setRequestHeader(k, v);
        };
        this.getResponseHeader = function(k) {
          if (targetPath) return (self._resHeaders && self._resHeaders.get(k)) || null;
          return xhr.getResponseHeader(k);
        };
        this.getAllResponseHeaders = function() {
          if (targetPath) return '';
          return xhr.getAllResponseHeaders();
        };
        this.abort = function() {
          if (!targetPath) xhr.abort();
        };
        Object.defineProperty(this, 'responseType', {
          get: function(){ return targetPath ? respType : xhr.responseType; },
          set: function(v){ respType = v; if (!targetPath) xhr.responseType = v; }
        });
        this.send = function(body) {
          if (!targetPath) {
            xhr.onreadystatechange = function(){ self.readyState = xhr.readyState; self.status = xhr.status; self.responseText = xhr.responseText; self.response = xhr.response; if (self.onreadystatechange) self.onreadystatechange(); };
            xhr.onload = function(e){ self.status = xhr.status; self.responseText = xhr.responseText; self.response = xhr.response; if (self.onload) self.onload(e); };
            xhr.onloadend = function(e){ if (self.onloadend) self.onloadend(e); };
            xhr.onerror = function(e){ if (self.onerror) self.onerror(e); };
            return xhr.send(body);
          }
          parentWin.__GAS_BRIDGE_FETCH__(targetPath, { method: targetMethod, headers: reqHeaders, body: body })
            .then(function(res){
              self._resHeaders = res.headers;
              self.status = res.status;
              self.readyState = 4;
              if (respType === 'arraybuffer') {
                return res.arrayBuffer().then(function(ab){ self.response = ab; });
              }
              return res.text().then(function(txt){
                self.responseText = txt;
                self.response = respType === 'json' ? JSON.parse(txt || '{}') : txt;
              });
            })
            .then(function(){
              if (self.onreadystatechange) self.onreadystatechange();
              if (self.onload) self.onload({});
              if (self.onloadend) self.onloadend({});
            })
            .catch(function(err){
              self.status = 500;
              self.readyState = 4;
              if (self.onerror) self.onerror(err);
              if (self.onloadend) self.onloadend({});
            });
        };
      };
    }
    document.addEventListener('click', function(ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      var href = a.getAttribute('href') || '';
      var norm = normUrl(href);
      if (norm.indexOf('/api/tools-app/') === 0 && window.frameElement && parentWin.__GAS_LOAD_IFRAME__) {
        ev.preventDefault();
        parentWin.__GAS_LOAD_IFRAME__(window.frameElement, norm);
      }
    }, true);
  } catch (e) {}
})();
</script>`;
}

function injectIframeChildShim(html: string): string {
  const shim = buildIframeChildShim();
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (m) => `${m}\n${shim}`);
  }
  return `${shim}\n${html}`;
}

function installGasBridge() {
  if (typeof window === 'undefined') return;
  const runner = getGasRunner();
  if (!runner) return;

  if ((window as any).__GAS_BRIDGE_INSTALLED__) return;
  (window as any).__GAS_BRIDGE_INSTALLED__ = true;

  // Disable Service Worker registration inside GAS HtmlService (googleusercontent.com sandbox)
  if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
    try {
      Object.defineProperty(navigator.serviceWorker, 'register', {
        value: () => Promise.resolve({}),
        configurable: true,
      });
    } catch {
      // ignore if non-configurable
    }
  }

  // Restore initial URL query parameters passed by doGet(e) if present
  const initParams = (window as any).__GAS_INIT_PARAMS__;
  if (initParams && typeof initParams === 'object' && Object.keys(initParams).length > 0) {
    try {
      const qs = new URLSearchParams(initParams).toString();
      if (qs && !window.location.search) {
        window.history.replaceState({}, '', `${window.location.pathname}?${qs}`);
      }
    } catch {
      // ignore
    }
  }

  // 1. Intercept fetch('/api/...') & local assets (/assets/*, /pwa-*.png, /icon.svg, etc.)
  const nativeFetch = window.fetch.bind(window);
  const gasFetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;

    const pathAndQuery = normalizeAppPath(rawUrl);

    // Serve embedded Base64 local assets when running in GAS
    const localDataUrl = getLocalAssetDataUrl(pathAndQuery);
    if (localDataUrl) {
      return nativeFetch(localDataUrl);
    }

    // Handle YouTube direct audio stream routes via browser Origin:null bridge first
    if (pathAndQuery.startsWith('/api/music/audio-stream')) {
      const reqObj = typeof input !== 'string' && !(input instanceof URL) ? input : null;
      const method = (init?.method || reqObj?.method || 'GET').toUpperCase();
      if (method === 'GET') {
        const qIdx = pathAndQuery.indexOf('?');
        const cleanPath = qIdx >= 0 ? pathAndQuery.slice(0, qIdx) : pathAndQuery;
        const qs = new URLSearchParams(qIdx >= 0 ? pathAndQuery.slice(qIdx + 1) : '');
        const quality = qs.get('quality') || 'high';

        if (cleanPath === '/api/music/audio-stream/capability') {
          try {
            const probe = await resolveDirectYtStreams('dQw4w9WgXcQ');
            if (probe && pickAudioStreamFormat(probe, 'high')) {
              return new Response(JSON.stringify({ available: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              });
            }
          } catch {}
        } else if (cleanPath.startsWith('/api/music/audio-stream/info/')) {
          const vid = extractYtVideoId(cleanPath.slice('/api/music/audio-stream/info/'.length));
          if (vid) {
            try {
              const resolved = await resolveDirectYtStreams(vid);
              const picked = pickAudioStreamFormat(resolved, quality);
              if (resolved && picked) {
                return new Response(
                  JSON.stringify({
                    available: true,
                    codec: picked.codecLabel,
                    bitrateKbps: picked.bitrateKbps || 128,
                    sampleRateHz: picked.sampleRateHz || 48000,
                    mimeType: picked.mimeType,
                    sourceLabel: `YouTube Bridge (${picked.clientKey})`,
                    contentLength: picked.contentLength || 0,
                  }),
                  { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
              }
            } catch {}
          }
        } else if (cleanPath.startsWith('/api/music/audio-stream/')) {
          const vid = extractYtVideoId(cleanPath.slice('/api/music/audio-stream/'.length));
          if (vid) {
            try {
              const resolved = await resolveDirectYtStreams(vid);
              const picked = pickAudioStreamFormat(resolved, quality);
              if (resolved && picked) {
                const blob = await fetchStreamBlobViaBridge(picked.url, {
                  mimeType: picked.mimeType,
                  contentLength: picked.contentLength,
                });
                return new Response(blob, {
                  status: 200,
                  headers: {
                    'Content-Type': picked.mimeType || blob.type || 'audio/mp4',
                    'X-Audio-Codec': picked.codecLabel,
                    'X-Audio-Bitrate': String(picked.bitrateKbps || 128),
                    'X-Sample-Rate': String(picked.sampleRateHz || 48000),
                    'X-Quality-Mode': quality,
                  },
                });
              }
            } catch {}
          }
        }
      }
    }

    // Route /api/* calls to Code.gs apiDispatch()
    if (pathAndQuery.startsWith('/api/')) {
      const reqObj = typeof input !== 'string' && !(input instanceof URL) ? input : null;
      const method = (init?.method || reqObj?.method || 'GET').toUpperCase();
      const headersObj = {
        ...extractHeadersObj(reqObj?.headers),
        ...extractHeadersObj(init?.headers),
      };
      const bodyStr = await serializeBodyForGas(init?.body);

      try {
        const result = await callGasServer<GasDispatchResult>(
          'apiDispatch',
          method,
          pathAndQuery,
          bodyStr,
          JSON.stringify(headersObj)
        );
        return buildResponseFromGasResult(result);
      } catch (err: any) {
        return new Response(
          JSON.stringify({ error: err?.message || String(err) || 'GAS API Error' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }

    return nativeFetch(input, init);
  };

  window.fetch = gasFetchImpl;
  (window as any).__GAS_BRIDGE_FETCH__ = gasFetchImpl;

  // 2. Intercept XMLHttpRequest for Hls.js (NikonikoTool / SoundCloakTool) & binary uploads
  const NativeXHR = window.XMLHttpRequest;
  if (NativeXHR) {
    class GasXMLHttpRequest {
      private nativeXhr: XMLHttpRequest | null = null;
      private isGasApi = false;
      private reqMethod = 'GET';
      private reqUrl = '';
      private reqHeaders: Record<string, string> = {};
      private _responseType: XMLHttpRequestResponseType = '';
      private _status = 0;
      private _statusText = '';
      private _readyState = 0;
      private _responseText = '';
      private _response: any = null;
      private _responseURL = '';
      private _resHeaders = new Headers();
      private _aborted = false;
      private _listeners: Record<string, Array<(ev: any) => void>> = {};

      onreadystatechange: ((this: any, ev: Event) => any) | null = null;
      onload: ((this: any, ev: ProgressEvent) => any) | null = null;
      onloadend: ((this: any, ev: ProgressEvent) => any) | null = null;
      onerror: ((this: any, ev: ProgressEvent) => any) | null = null;
      onabort: ((this: any, ev: ProgressEvent) => any) | null = null;
      onprogress: ((this: any, ev: ProgressEvent) => any) | null = null;
      timeout = 0;
      withCredentials = false;
      upload: any = {
        onprogress: null,
        addEventListener: () => {},
        removeEventListener: () => {},
      };

      get readyState() {
        return this.nativeXhr ? this.nativeXhr.readyState : this._readyState;
      }
      get status() {
        return this.nativeXhr ? this.nativeXhr.status : this._status;
      }
      get statusText() {
        return this.nativeXhr ? this.nativeXhr.statusText : this._statusText;
      }
      get responseText() {
        return this.nativeXhr ? this.nativeXhr.responseText : this._responseText;
      }
      get response() {
        return this.nativeXhr ? this.nativeXhr.response : this._response;
      }
      get responseURL() {
        return this.nativeXhr ? this.nativeXhr.responseURL : this._responseURL;
      }
      get responseType(): XMLHttpRequestResponseType {
        return this.nativeXhr ? this.nativeXhr.responseType : this._responseType;
      }
      set responseType(val: XMLHttpRequestResponseType) {
        this._responseType = val;
        if (this.nativeXhr) this.nativeXhr.responseType = val;
      }

      private dispatch(type: string, ev: any = {}) {
        const handler = (this as any)[`on${type}`];
        if (typeof handler === 'function') {
          try {
            handler.call(this, ev);
          } catch {}
        }
        const list = this._listeners[type] || [];
        for (const fn of [...list]) {
          try {
            fn.call(this, ev);
          } catch {}
        }
      }

      addEventListener(type: string, fn: any) {
        if (this.nativeXhr) {
          this.nativeXhr.addEventListener(type, fn);
          return;
        }
        if (!this._listeners[type]) this._listeners[type] = [];
        this._listeners[type].push(fn);
      }

      removeEventListener(type: string, fn: any) {
        if (this.nativeXhr) {
          this.nativeXhr.removeEventListener(type, fn);
          return;
        }
        if (this._listeners[type]) {
          this._listeners[type] = this._listeners[type].filter((x) => x !== fn);
        }
      }

      open(method: string, url: string | URL, async = true, user?: string | null, pass?: string | null) {
        const raw = typeof url === 'string' ? url : url.toString();
        const norm = normalizeAppPath(raw);
        if (norm.startsWith('/api/') || Boolean(getLocalAssetDataUrl(norm))) {
          this.isGasApi = true;
          this.nativeXhr = null;
          this.reqMethod = method.toUpperCase();
          this.reqUrl = norm;
          this._responseURL = raw;
          this._readyState = 1;
          this.dispatch('readystatechange', {});
          return;
        }

        this.isGasApi = false;
        const x = new NativeXHR();
        this.nativeXhr = x;
        x.responseType = this._responseType;
        x.timeout = this.timeout;
        x.withCredentials = this.withCredentials;
        x.onreadystatechange = (ev) => this.dispatch('readystatechange', ev);
        x.onload = (ev) => this.dispatch('load', ev);
        x.onloadend = (ev) => this.dispatch('loadend', ev);
        x.onerror = (ev) => this.dispatch('error', ev);
        x.onabort = (ev) => this.dispatch('abort', ev);
        x.onprogress = (ev) => this.dispatch('progress', ev);
        x.open(method, raw, async, user ?? undefined, pass ?? undefined);
      }

      setRequestHeader(name: string, value: string) {
        if (this.nativeXhr) {
          this.nativeXhr.setRequestHeader(name, value);
          return;
        }
        this.reqHeaders[name] = value;
      }

      overrideMimeType(mime: string) {
        if (this.nativeXhr) {
          this.nativeXhr.overrideMimeType(mime);
        }
      }

      getResponseHeader(name: string): string | null {
        if (this.nativeXhr) return this.nativeXhr.getResponseHeader(name);
        return this._resHeaders.get(name);
      }

      getAllResponseHeaders(): string {
        if (this.nativeXhr) return this.nativeXhr.getAllResponseHeaders();
        const lines: string[] = [];
        this._resHeaders.forEach((v, k) => lines.push(`${k}: ${v}`));
        return lines.join('\r\n');
      }

      abort() {
        this._aborted = true;
        if (this.nativeXhr) {
          this.nativeXhr.abort();
        } else {
          this._readyState = 0;
          this.dispatch('abort', {});
        }
      }

      send(body?: any) {
        if (this.nativeXhr) {
          this.nativeXhr.send(body);
          return;
        }
        if (!this.isGasApi) return;
        this._aborted = false;

        gasFetchImpl(this.reqUrl, {
          method: this.reqMethod,
          headers: this.reqHeaders,
          body,
        })
          .then(async (resp) => {
            if (this._aborted) return;
            this._resHeaders = resp.headers;
            this._status = resp.status;
            this._statusText = resp.statusText || '';

            if (this._responseType === 'arraybuffer') {
              const ab = await resp.arrayBuffer();
              this._response = ab;
              this.dispatch('progress', { lengthComputable: true, loaded: ab.byteLength, total: ab.byteLength });
            } else if (this._responseType === 'blob') {
              const b = await resp.blob();
              this._response = b;
              this.dispatch('progress', { lengthComputable: true, loaded: b.size, total: b.size });
            } else {
              const txt = await resp.text();
              this._responseText = txt;
              if (this._responseType === 'json') {
                try {
                  this._response = JSON.parse(txt);
                } catch {
                  this._response = null;
                }
              } else {
                this._response = txt;
              }
              this.dispatch('progress', { lengthComputable: true, loaded: txt.length, total: txt.length });
            }

            if (this._aborted) return;
            this._readyState = 4;
            this.dispatch('readystatechange', {});
            this.dispatch('load', {});
            this.dispatch('loadend', {});
          })
          .catch((err) => {
            if (this._aborted) return;
            this._status = 0;
            this._readyState = 4;
            this.dispatch('readystatechange', {});
            this.dispatch('error', err);
            this.dispatch('loadend', err);
          });
      }
    }

    (window as any).XMLHttpRequest = GasXMLHttpRequest;
  }

  // 3. Intercept navigator.sendBeacon for /api/presence/leave
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    const nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url: string | URL, data?: BodyInit | null): boolean => {
      const urlStr = normalizeAppPath(typeof url === 'string' ? url : url.toString());
      if (urlStr.startsWith('/api/')) {
        serializeBodyForGas(data)
          .then((bodyStr) => callGasServer('apiDispatch', 'POST', urlStr, bodyStr, '{}'))
          .catch(() => {});
        return true;
      }
      return nativeBeacon(url, data);
    };
  }

  // 4. Intercept <img>, <audio>/<video>, and <iframe> elements referencing /api/* or /assets/*
  const resolvedImageUrlCache = new Map<string, string>();
  const resolvedMediaBlobCache = new Map<string, string>();
  const logicalMediaSrcMap = new WeakMap<HTMLMediaElement, string>();
  const pendingMediaPlayMap = new WeakMap<HTMLMediaElement, boolean>();
  const nativeImgSrcDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  const nativeMediaSrcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
  const nativeMediaPlay = HTMLMediaElement.prototype.play;
  const nativeIframeSrcDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
  const iframeReqTokenMap = new WeakMap<HTMLIFrameElement, number>();

  function applyResolvedImageSrc(img: HTMLImageElement, rawUrl: string) {
    if (!nativeImgSrcDesc?.set) return;
    const norm = normalizeAppPath(rawUrl);
    const localDataUrl = getLocalAssetDataUrl(norm);
    if (localDataUrl) {
      nativeImgSrcDesc.set.call(img, localDataUrl);
      return;
    }
    if (norm.startsWith('/api/')) {
      const cached = resolvedImageUrlCache.get(norm);
      if (cached) {
        nativeImgSrcDesc.set.call(img, cached);
        return;
      }
      img.setAttribute('data-gas-src-req', norm);
      gasFetchImpl(norm)
        .then(async (resp) => {
          if (!resp.ok) return;
          const ct = resp.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const json = await resp.json().catch(() => null);
            if (json?.base64) return String(json.base64);
          }
          const blob = await resp.blob();
          if (blob && blob.size > 0) {
            return URL.createObjectURL(blob);
          }
          return undefined;
        })
        .then((resolvedUrl) => {
          if (resolvedUrl && img.getAttribute('data-gas-src-req') === norm) {
            resolvedImageUrlCache.set(norm, resolvedUrl);
            nativeImgSrcDesc.set!.call(img, resolvedUrl);
          }
        })
        .catch(() => {});
      return;
    }
    nativeImgSrcDesc.set.call(img, rawUrl);
  }

  if (nativeImgSrcDesc?.get && nativeImgSrcDesc?.set) {
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true,
      get() {
        return nativeImgSrcDesc.get!.call(this);
      },
      set(val: string) {
        const str = String(val ?? '');
        const norm = normalizeAppPath(str);
        if (norm.startsWith('/api/') || Boolean(getLocalAssetDataUrl(norm))) {
          applyResolvedImageSrc(this, str);
          return;
        }
        this.removeAttribute('data-gas-src-req');
        nativeImgSrcDesc.set!.call(this, str);
      },
    });
  }

  function applyResolvedMediaSrc(el: HTMLMediaElement, rawUrl: string) {
    if (!nativeMediaSrcDesc?.set) return;
    const norm = normalizeAppPath(rawUrl);
    logicalMediaSrcMap.set(el, rawUrl);
    el.setAttribute('data-gas-media-req', norm);

    const applyPlayableUrl = (playableUrl: string) => {
      if (el.getAttribute('data-gas-media-req') !== norm) return;
      const savedTime = el.currentTime || 0;
      nativeMediaSrcDesc.set!.call(el, playableUrl);
      el.load();
      if (savedTime > 0.5) {
        el.addEventListener(
          'loadedmetadata',
          () => {
            try {
              el.currentTime = savedTime;
            } catch {}
          },
          { once: true }
        );
      }
      if (pendingMediaPlayMap.get(el)) {
        pendingMediaPlayMap.set(el, false);
        nativeMediaPlay.call(el).catch(() => {});
      }
    };

    const cached = resolvedMediaBlobCache.get(norm);
    if (cached) {
      applyPlayableUrl(cached);
      return;
    }

    // For pure native <audio> (no crossorigin / no Web Audio DSP graph), assign direct googlevideo URL with no-referrer for instant playback
    if (
      norm.startsWith('/api/music/audio-stream/') &&
      !norm.startsWith('/api/music/audio-stream/info/') &&
      norm !== '/api/music/audio-stream/capability' &&
      !el.crossOrigin
    ) {
      const qIdx = norm.indexOf('?');
      const cleanPath = qIdx >= 0 ? norm.slice(0, qIdx) : norm;
      const qs = new URLSearchParams(qIdx >= 0 ? norm.slice(qIdx + 1) : '');
      const vid = extractYtVideoId(cleanPath.slice('/api/music/audio-stream/'.length));
      const quality = qs.get('quality') || 'high';
      if (vid) {
        resolveDirectYtStreams(vid)
          .then((resolved) => {
            if (el.getAttribute('data-gas-media-req') !== norm) return;
            const picked = pickAudioStreamFormat(resolved, quality);
            if (picked) {
              try {
                el.setAttribute('referrerpolicy', 'no-referrer');
                el.removeAttribute('crossorigin');
              } catch {}
              applyPlayableUrl(picked.url);
              return;
            }
            throw new Error('Bridge direct URL unavailable');
          })
          .catch(() => {
            if (el.getAttribute('data-gas-media-req') !== norm) return;
            gasFetchImpl(norm)
              .then(async (resp) => {
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                const blob = await resp.blob();
                if (!blob || blob.size === 0) throw new Error('Empty audio blob');
                return URL.createObjectURL(blob);
              })
              .then((blobUrl) => {
                resolvedMediaBlobCache.set(norm, blobUrl);
                applyPlayableUrl(blobUrl);
              })
              .catch(() => {
                pendingMediaPlayMap.set(el, false);
              });
          });
        return;
      }
    }

    gasFetchImpl(norm)
      .then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const blob = await resp.blob();
        if (!blob || blob.size === 0) throw new Error('Empty audio blob');
        return URL.createObjectURL(blob);
      })
      .then((blobUrl) => {
        resolvedMediaBlobCache.set(norm, blobUrl);
        applyPlayableUrl(blobUrl);
      })
      .catch(() => {
        pendingMediaPlayMap.set(el, false);
      });
  }

  if (nativeMediaSrcDesc?.get && nativeMediaSrcDesc?.set) {
    Object.defineProperty(HTMLMediaElement.prototype, 'src', {
      configurable: true,
      get() {
        return logicalMediaSrcMap.get(this) || nativeMediaSrcDesc.get!.call(this);
      },
      set(val: string) {
        const str = String(val ?? '');
        const norm = normalizeAppPath(str);
        if (norm.startsWith('/api/')) {
          applyResolvedMediaSrc(this, str);
          return;
        }
        logicalMediaSrcMap.delete(this);
        this.removeAttribute('data-gas-media-req');
        nativeMediaSrcDesc.set!.call(this, str);
      },
    });

    const nativeRemoveAttr = Element.prototype.removeAttribute;
    Element.prototype.removeAttribute = function (name: string) {
      if (this instanceof HTMLMediaElement && name.toLowerCase() === 'src') {
        logicalMediaSrcMap.delete(this);
        pendingMediaPlayMap.delete(this);
        nativeRemoveAttr.call(this, 'data-gas-media-req');
      }
      if (this instanceof HTMLImageElement && name.toLowerCase() === 'src') {
        nativeRemoveAttr.call(this, 'data-gas-src-req');
      }
      return nativeRemoveAttr.call(this, name);
    };

    HTMLMediaElement.prototype.play = function () {
      const req = this.getAttribute('data-gas-media-req');
      const nativeCur = String(nativeMediaSrcDesc.get!.call(this) || '');
      const hasResolvedMedia =
        nativeCur.startsWith('blob:') ||
        nativeCur.startsWith('https://') ||
        nativeCur.startsWith('http://');
      if (req && !hasResolvedMedia) {
        pendingMediaPlayMap.set(this, true);
        return Promise.resolve();
      }
      return nativeMediaPlay.call(this);
    };
  }

  const loadGasIframe = async (iframe: HTMLIFrameElement, targetUrl: string) => {
    const norm = normalizeAppPath(targetUrl);
    if (!norm.startsWith('/api/tools-app/')) return;
    const token = (iframeReqTokenMap.get(iframe) || 0) + 1;
    iframeReqTokenMap.set(iframe, token);

    try {
      const resp = await gasFetchImpl(norm, { method: 'GET' });
      if (iframeReqTokenMap.get(iframe) !== token) return;
      const ct = resp.headers.get('content-type') || '';
      if (ct.includes('text/html') || !ct) {
        const html = await resp.text();
        if (iframeReqTokenMap.get(iframe) !== token) return;
        iframe.removeAttribute('src');
        iframe.srcdoc = injectIframeChildShim(html);
      } else {
        const blob = await resp.blob();
        if (iframeReqTokenMap.get(iframe) !== token) return;
        const bUrl = URL.createObjectURL(blob);
        iframe.removeAttribute('srcdoc');
        if (nativeIframeSrcDesc?.set) {
          nativeIframeSrcDesc.set.call(iframe, bUrl);
        }
      }
    } catch (err: any) {
      if (iframeReqTokenMap.get(iframe) !== token) return;
      iframe.removeAttribute('src');
      iframe.srcdoc = `<!doctype html><html><body style="background:#09090b;color:#f4f4f5;font-family:system-ui;padding:24px;text-align:center"><p>${String(err?.message || '読み込みに失敗しました').replace(/</g, '&lt;')}</p></body></html>`;
    }
  };
  (window as any).__GAS_LOAD_IFRAME__ = loadGasIframe;

  if (nativeIframeSrcDesc?.get && nativeIframeSrcDesc?.set) {
    Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
      configurable: true,
      get() {
        return nativeIframeSrcDesc.get!.call(this);
      },
      set(val: string) {
        const str = String(val ?? '');
        const norm = normalizeAppPath(str);
        if (norm.startsWith('/api/tools-app/')) {
          loadGasIframe(this, str);
          return;
        }
        nativeIframeSrcDesc.set!.call(this, str);
      },
    });
  }

  const scanElementForGasUrls = (el: Element) => {
    if (el instanceof HTMLImageElement) {
      const raw = el.getAttribute('src');
      if (raw) {
        const norm = normalizeAppPath(raw);
        if (norm.startsWith('/api/') || Boolean(getLocalAssetDataUrl(norm))) {
          applyResolvedImageSrc(el, raw);
        }
      }
    } else if (el instanceof HTMLMediaElement) {
      const raw = el.getAttribute('src');
      if (raw && normalizeAppPath(raw).startsWith('/api/') && !logicalMediaSrcMap.has(el)) {
        applyResolvedMediaSrc(el, raw);
      }
    } else if (el instanceof HTMLIFrameElement) {
      const raw = el.getAttribute('src');
      if (raw && normalizeAppPath(raw).startsWith('/api/tools-app/')) {
        loadGasIframe(el, raw);
      }
    }
  };

  if (typeof MutationObserver !== 'undefined') {
    const startObserver = () => {
      if (!document.documentElement) return;
      document.querySelectorAll('img[src], audio[src], video[src], iframe[src]').forEach(scanElementForGasUrls);
      const obs = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.type === 'attributes' && m.target instanceof Element) {
            scanElementForGasUrls(m.target);
          } else if (m.type === 'childList') {
            m.addedNodes.forEach((n) => {
              if (n instanceof Element) {
                scanElementForGasUrls(n);
                n.querySelectorAll?.('img[src], audio[src], video[src], iframe[src]').forEach(scanElementForGasUrls);
              }
            });
          }
        }
      });
      obs.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src'],
      });
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startObserver);
    } else {
      startObserver();
    }
  }

  // 5. Emulate WebSocket for SocialSocketService over GAS polling
  const NativeWebSocket = window.WebSocket;
  const gasClientId = `gas_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  class GasWebSocket implements GasSocketInstance {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    readyState = 0;
    onopen: ((ev: any) => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onerror: ((ev: any) => void) | null = null;
    onclose: ((ev: any) => void) | null = null;

    private pollTimer: any = null;
    private lastSeq = 0;
    private meta: {
      username?: string;
      roomId?: string;
      videoId?: string;
      nowPlaying?: any;
      deviceId?: string;
      pairingCode?: string;
      collabCode?: string;
    } = {};

    constructor(url: string) {
      if (!url.includes(window.location.host)) {
        return new NativeWebSocket(url) as any;
      }

      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.({});
        this.poll();
        this.pollTimer = setInterval(() => this.poll(), 4000);
      }, 80);
    }

    private emitMessage(data: any) {
      try {
        this.onmessage?.({ data: JSON.stringify(data) });
      } catch {
        // ignore listener errors
      }
    }

    private async poll() {
      if (this.readyState !== 1) return;
      try {
        const res = await callGasServer<{ seq?: number; events?: any[] }>(
          'gasSocketPoll',
          gasClientId,
          this.lastSeq,
          JSON.stringify(this.meta)
        );
        if (typeof res?.seq === 'number') {
          this.lastSeq = res.seq;
        }
        if (Array.isArray(res?.events)) {
          for (const ev of res.events) {
            this.emitMessage(ev);
          }
        }
      } catch {
        // ignore transient polling failures
      }
    }

    send(raw: string) {
      if (this.readyState !== 1) return;
      try {
        const payload = JSON.parse(raw);
        if (payload.type === 'auth' && payload.username) {
          this.meta.username = payload.username;
        } else if (payload.type === 'presence') {
          if (payload.username) this.meta.username = payload.username;
          this.meta.nowPlaying = payload.nowPlaying || null;
          this.meta.videoId = payload.nowPlaying?.videoId || this.meta.videoId;
        } else if (payload.type === 'watch:video') {
          this.meta.videoId = payload.videoId;
        } else if (payload.type === 'party:join') {
          this.meta.roomId = payload.roomId;
          if (payload.username) this.meta.username = payload.username;
        } else if (payload.type === 'party:leave') {
          this.meta.roomId = undefined;
        } else if (payload.type === 'connect:bind') {
          if (payload.deviceId) this.meta.deviceId = String(payload.deviceId);
          if (payload.pairingCode) this.meta.pairingCode = String(payload.pairingCode).toUpperCase();
          if (payload.username) this.meta.username = String(payload.username);
        } else if (payload.type === 'collab:subscribe') {
          if (payload.code) this.meta.collabCode = String(payload.code).toUpperCase();
        }

        callGasServer<{ seq?: number; events?: any[] }>(
          'gasSocketSend',
          gasClientId,
          JSON.stringify(payload)
        )
          .then((res) => {
            if (typeof res?.seq === 'number' && res.seq > this.lastSeq) {
              this.lastSeq = res.seq;
            }
            if (Array.isArray(res?.events)) {
              for (const ev of res.events) {
                this.emitMessage(ev);
              }
            }
          })
          .catch(() => {});
      } catch {
        // ignore malformed send
      }
    }

    close() {
      this.readyState = 3;
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      this.onclose?.({});
    }
  }

  (window as any).WebSocket = GasWebSocket;
}

installGasBridge();
export {};
