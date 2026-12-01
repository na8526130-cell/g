import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const GAS_DIR = path.join(ROOT_DIR, 'gas');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.gif':
      return 'image/gif';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'application/octet-stream';
  }
}

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

const MAX_HTML_CHUNK_BYTES = 450 * 1024; // Keep every file well under GitHub/GAS web editor limits
const LINE_SPLIT_CHARS = 8000;

function toSafeJsStringExpression(raw: string): string {
  const escapedLines: string[] = [];
  for (let i = 0; i < raw.length; i += LINE_SPLIT_CHARS) {
    const slice = raw.slice(i, i + LINE_SPLIT_CHARS);
    const lit = JSON.stringify(slice)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    escapedLines.push(lit);
  }
  return escapedLines.join(' +\n  ');
}

function splitStringForHtmlParts(
  raw: string,
  prefix: string,
  arrayVarName: string,
  maxBytesPerFile = MAX_HTML_CHUNK_BYTES
): string[] {
  const partNames: string[] = [];
  // Target raw slice size comfortably below maxBytesPerFile (accounting for JS wrapper & escaping overhead)
  const targetRawChunk = Math.floor(maxBytesPerFile * 0.85);
  let idx = 0;
  let partNum = 1;

  while (idx < raw.length || (raw.length === 0 && partNum === 1)) {
    let end = Math.min(raw.length, idx + targetRawChunk);
    if (end < raw.length) {
      const code = raw.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    let candidate = raw.slice(idx, end);
    let expr = toSafeJsStringExpression(candidate);
    let html = `<script>\nwindow.${arrayVarName} = window.${arrayVarName} || [];\nwindow.${arrayVarName}.push(\n  ${expr}\n);\n</script>\n`;

    // Shrink if escaping expanded beyond maxBytesPerFile
    while (Buffer.byteLength(html, 'utf8') > maxBytesPerFile && candidate.length > 1024) {
      end = idx + Math.floor(candidate.length * 0.8);
      if (end < raw.length) {
        const code = raw.charCodeAt(end - 1);
        if (code >= 0xd800 && code <= 0xdbff) end -= 1;
      }
      candidate = raw.slice(idx, end);
      expr = toSafeJsStringExpression(candidate);
      html = `<script>\nwindow.${arrayVarName} = window.${arrayVarName} || [];\nwindow.${arrayVarName}.push(\n  ${expr}\n);\n</script>\n`;
    }

    const partName = `${prefix}_${String(partNum).padStart(2, '0')}`;
    fs.writeFileSync(path.join(GAS_DIR, `${partName}.html`), html, 'utf8');
    partNames.push(partName);

    idx = end;
    partNum += 1;
    if (raw.length === 0) break;
  }

  return partNames;
}

function removeMatchingGasFiles(regex: RegExp) {
  if (!fs.existsSync(GAS_DIR)) return;
  for (const name of fs.readdirSync(GAS_DIR)) {
    if (regex.test(name)) {
      fs.unlinkSync(path.join(GAS_DIR, name));
    }
  }
}

function buildAssetsHtml(): { count: number; totalBytes: number; partNames: string[] } {
  removeMatchingGasFiles(/^assets_\d+\.html$/);

  const assetDirs = [
    path.join(PUBLIC_DIR, 'assets', 'covers'),
    path.join(PUBLIC_DIR, 'assets', 'images'),
  ];

  const assetMap: Record<string, string> = {};

  for (const dir of assetDirs) {
    for (const file of walkFiles(dir)) {
      const relFromPublic = '/' + path.relative(PUBLIC_DIR, file).replace(/\\/g, '/');
      const mime = getMimeType(file);
      const b64 = fs.readFileSync(file).toString('base64');
      assetMap[relFromPublic] = `data:${mime};base64,${b64}`;
    }
  }

  for (const iconFile of ['icon.svg', 'apple-touch-icon.png', 'favicon.ico', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png']) {
    const full = path.join(PUBLIC_DIR, iconFile);
    if (fs.existsSync(full)) {
      const mime = getMimeType(full);
      const b64 = fs.readFileSync(full).toString('base64');
      assetMap[`/${iconFile}`] = `data:${mime};base64,${b64}`;
    }
  }

  const assetJson = JSON.stringify(assetMap);
  const partNames = splitStringForHtmlParts(assetJson, 'assets', '__GAS_ASSET_JSON_PARTS__');

  const assetsLoaderHtml = [
    '<script>',
    '(function(){',
    '  try {',
    '    var raw = (window.__GAS_ASSET_JSON_PARTS__ || []).join("");',
    '    window.__GAS_LOCAL_ASSETS__ = raw ? JSON.parse(raw) : {};',
    '  } catch (e) {',
    '    console.error("[GAS] Failed to parse local assets:", e);',
    '    window.__GAS_LOCAL_ASSETS__ = {};',
    '  } finally {',
    '    window.__GAS_ASSET_JSON_PARTS__ = null;',
    '  }',
    '})();',
    '</script>',
    '',
  ].join('\n');

  fs.writeFileSync(path.join(GAS_DIR, 'assets.html'), assetsLoaderHtml, 'utf8');

  let totalBytes = Buffer.byteLength(assetsLoaderHtml, 'utf8');
  for (const pn of partNames) {
    totalBytes += fs.statSync(path.join(GAS_DIR, `${pn}.html`)).size;
  }

  return {
    count: Object.keys(assetMap).length,
    totalBytes,
    partNames,
  };
}

function buildIndexHtml(assetPartNames: string[]): { totalBytes: number; cssPartNames: string[]; jsPartNames: string[] } {
  removeMatchingGasFiles(/^app_(css|js)(?:_\d+)?\.html$/);

  const distIndexPath = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(distIndexPath)) {
    console.log('[build-gas] dist/index.html not found, running vite build...');
    execSync('npx vite build', { stdio: 'inherit', cwd: ROOT_DIR });
  }

  let html = fs.readFileSync(distIndexPath, 'utf8');

  // Remove PWA manifest & service worker script tags (not supported in GAS HtmlService)
  html = html.replace(/<link[^>]*rel=["']manifest["'][^>]*>\s*/gi, '');
  html = html.replace(/<script[^>]*id=["']vite-plugin-pwa:register-sw["'][^>]*><\/script>\s*/gi, '');
  html = html.replace(/<script[^>]*src=["']\/registerSW\.js["'][^>]*><\/script>\s*/gi, '');

  // Replace /apple-touch-icon.png, /icon.svg, /favicon.ico, and /pwa-*.png links with inline base64 data URIs
  for (const iconFile of ['apple-touch-icon.png', 'icon.svg', 'favicon.ico', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png']) {
    const full = path.join(PUBLIC_DIR, iconFile);
    if (fs.existsSync(full)) {
      const mime = getMimeType(full);
      const dataUri = `data:${mime};base64,${fs.readFileSync(full).toString('base64')}`;
      html = html.split(`"/${iconFile}"`).join(`"${dataUri}"`);
      html = html.split(`'/${iconFile}'`).join(`'${dataUri}'`);
    }
  }

  // Extract CSS <link rel="stylesheet" ... href="/assets/..."> into app_css_*.html parts
  const cssContents: string[] = [];
  html = html.replace(/<link[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi, (_match, href) => {
    const cleanRel = href.replace(/^\//, '');
    const cssPath = path.join(DIST_DIR, cleanRel);
    if (!fs.existsSync(cssPath)) {
      throw new Error(`Referenced CSS file not found: ${cssPath}`);
    }
    cssContents.push(fs.readFileSync(cssPath, 'utf8').replace(/<\/style/gi, '<\\/style'));
    return '<!--GAS_CSS_PLACEHOLDER-->';
  });

  const cssPartNames: string[] = [];
  if (cssContents.length > 0) {
    const combinedCss = cssContents.join('\n');
    const styleWrapped = `<style>\n${combinedCss}\n</style>\n`;
    if (Buffer.byteLength(styleWrapped, 'utf8') <= MAX_HTML_CHUNK_BYTES) {
      fs.writeFileSync(path.join(GAS_DIR, 'app_css_01.html'), styleWrapped, 'utf8');
      cssPartNames.push('app_css_01');
    } else {
      // Split across <style> blocks cleanly at CSS byte boundaries if ever > 450KB
      let pos = 0;
      let n = 1;
      const maxCss = MAX_HTML_CHUNK_BYTES - 32;
      while (pos < combinedCss.length) {
        let end = Math.min(combinedCss.length, pos + maxCss);
        if (end < combinedCss.length) {
          const braceIdx = combinedCss.lastIndexOf('}', end);
          if (braceIdx > pos + Math.floor(maxCss * 0.5)) {
            end = braceIdx + 1;
          }
        }
        const pn = `app_css_${String(n).padStart(2, '0')}`;
        fs.writeFileSync(path.join(GAS_DIR, `${pn}.html`), `<style>\n${combinedCss.slice(pos, end)}\n</style>\n`, 'utf8');
        cssPartNames.push(pn);
        pos = end;
        n += 1;
      }
    }
  }

  const cssIncludes = cssPartNames.map((pn) => `<?!= include('${pn}') ?>`).join('\n');
  let cssInjected = false;
  html = html.replace(/<!--GAS_CSS_PLACEHOLDER-->/g, () => {
    if (cssInjected) return '';
    cssInjected = true;
    return cssIncludes;
  });

  // Collect JS <script ... src="/assets/..."> tags and split into <=450KB chunked HTML files
  const scriptRe = /<script([^>]*)src=["']([^"']+)["']([^>]*)><\/script>/gi;
  const moduleJsChunks: string[] = [];
  const classicJsChunks: string[] = [];

  html = html.replace(scriptRe, (match, beforeAttr, src, afterAttr) => {
    if (!src.startsWith('/assets/') && !src.startsWith('./assets/') && !src.startsWith('assets/')) {
      return match;
    }
    const cleanRel = src.replace(/^\.?\//, '');
    const jsPath = path.join(DIST_DIR, cleanRel);
    if (!fs.existsSync(jsPath)) {
      throw new Error(`Referenced JS file not found: ${jsPath}`);
    }
    const jsContent = fs.readFileSync(jsPath, 'utf8');
    const isModule = /type=["']module["']/i.test(`${beforeAttr} ${afterAttr}`);
    if (isModule) {
      moduleJsChunks.push(jsContent);
    } else {
      classicJsChunks.push(jsContent);
    }
    return '';
  });

  const jsPartNames: string[] = [];
  if (classicJsChunks.length > 0) {
    jsPartNames.push(...splitStringForHtmlParts(classicJsChunks.join('\n;\n'), 'app_js_classic', '__GAS_CLASSIC_JS_PARTS__'));
  }
  const modulePartNames = moduleJsChunks.length > 0
    ? splitStringForHtmlParts(moduleJsChunks.join('\n;\n'), 'app_js', '__GAS_JS_PARTS__')
    : [];
  jsPartNames.push(...modulePartNames);

  const gasInjectionParts = [
    '<script>',
    '  window.__GAS_INIT_PARAMS__ = <?!= initParamsJson ?>;',
    '  window.__GAS_ASSET_JSON_PARTS__ = [];',
    '  window.__GAS_JS_PARTS__ = [];',
    '</script>',
    ...assetPartNames.map((pn) => `<?!= include('${pn}') ?>`),
    "<?!= include('assets') ?>",
    ...jsPartNames.map((pn) => `<?!= include('${pn}') ?>`),
  ];

  if (classicJsChunks.length > 0) {
    gasInjectionParts.push(
      '<script>',
      '(function(){',
      '  var code = (window.__GAS_CLASSIC_JS_PARTS__ || []).join("");',
      '  window.__GAS_CLASSIC_JS_PARTS__ = null;',
      '  if (!code) return;',
      '  var s = document.createElement("script");',
      '  s.textContent = code;',
      '  document.body.appendChild(s);',
      '})();',
      '</script>'
    );
  }

  if (modulePartNames.length > 0) {
    gasInjectionParts.push(
      '<script>',
      '(function(){',
      '  var code = (window.__GAS_JS_PARTS__ || []).join("");',
      '  window.__GAS_JS_PARTS__ = null;',
      '  if (!code) return;',
      '  var s = document.createElement("script");',
      '  s.type = "module";',
      '  s.textContent = code;',
      '  document.body.appendChild(s);',
      '})();',
      '</script>'
    );
  }

  const gasInjection = gasInjectionParts.join('\n');

  const bodyCloseIdx = html.lastIndexOf('</body>');
  if (bodyCloseIdx === -1) {
    throw new Error('</body> tag not found in dist/index.html');
  }

  const finalHtml = html.slice(0, bodyCloseIdx) + gasInjection + '\n' + html.slice(bodyCloseIdx);
  const outPath = path.join(GAS_DIR, 'index.html');
  fs.writeFileSync(outPath, finalHtml, 'utf8');

  return {
    totalBytes: Buffer.byteLength(finalHtml, 'utf8'),
    cssPartNames,
    jsPartNames,
  };
}

function main() {
  fs.mkdirSync(GAS_DIR, { recursive: true });
  const assetsInfo = buildAssetsHtml();
  const indexInfo = buildIndexHtml(assetsInfo.partNames);
  console.log(
    `[build-gas] Generated gas/assets.html + ${assetsInfo.partNames.length} parts (${assetsInfo.count} assets, ${(assetsInfo.totalBytes / 1024).toFixed(1)} KB total)`
  );
  console.log(
    `[build-gas] Generated gas/index.html (${(indexInfo.totalBytes / 1024).toFixed(1)} KB) + ${indexInfo.cssPartNames.length} CSS part(s) + ${indexInfo.jsPartNames.length} JS part(s)`
  );
}

main();
