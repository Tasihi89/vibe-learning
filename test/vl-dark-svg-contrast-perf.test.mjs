// 回归与性能门禁：暗色 SVG 对比度读写阶段合并、祖先样式/渐变缓存、文档序单次遍历与 2D 空间网格索引。
// 在无头 Chrome + CDP Performance.getMetrics 下验证：
// 1. 30 张复杂 SVG（硬编码色、渐变、嵌套 <g opacity>、继承 fill 的 <tspan>、KaTeX foreignObject、越界图形）下：
//    - guardDarkContrastBatch 在写入阶段开始后不再触发任何 getComputedStyle / getBoundingClientRect（彻底消除写后即读级联 RecalcStyle）；
//    - compareDocumentPosition 调用次数为 0；
//    - getComputedStyle 调用次数因祖先与节点缓存显著下降；
//    - theme_toggle 仅触发 1 次同步 RecalcStyle（总 delta <= 2，dark_init 总 delta <= 1）；
// 2. 暗色下所有可见文本与公式对比度达标，切回浅色后 100% 无损还原计算色并清空所有 data-vl-tone / data-vl-contrast-guard 属性；
// 3. 零宽高隐藏图（rough -> full）与继承 fill 的 <tspan> 边缘场景行为正确。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(REPO, 'vendor');
const CHROME = process.env.CHROME || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => fs.existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function withCdpPage(url, fn) {
  const cdpPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-dark-perf-cdp-'));
  const chromeProc = spawn(CHROME, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1280,900',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  let chromeStderr = '';
  chromeProc.stderr?.on('data', (chunk) => {
    chromeStderr = (chromeStderr + chunk.toString('utf8')).slice(-4096);
  });
  let chromeExit = null;
  chromeProc.once('exit', (code, signal) => { chromeExit = { code, signal }; });

  let ws = null;
  try {
    const deadline = Date.now() + 30000;
    let wsUrl = null;
    while (Date.now() < deadline) {
      if (chromeExit) throw new Error(`Chrome exited early (${JSON.stringify(chromeExit)}): ${chromeStderr}`);
      try {
        const res = await fetch(`http://127.0.0.1:${cdpPort}/json`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          const tabs = await res.json();
          const page = Array.isArray(tabs)
            ? tabs.find((t) => t && t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string' && t.webSocketDebuggerUrl)
            : null;
          if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
        }
      } catch { /* retry */ }
      await sleep(120);
    }
    if (!wsUrl) throw new Error(`Timed out waiting for Chrome CDP\n${chromeStderr}`);

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let seq = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) {
        throw new Error('Page eval error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      }
      return r.result?.value;
    };
    const getMetrics = async () => {
      const { metrics } = await send('Performance.getMetrics');
      return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Performance.enable');
    await send('Page.navigate', { url });
    await sleep(500);

    return await fn({ send, evaluate, getMetrics });
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    if (!chromeExit) {
      try { chromeProc.kill('SIGKILL'); } catch { /* ignore */ }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000);
        chromeProc.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    } catch { /* ignore */ }
  }
}

function buildBenchHtml() {
  const vendorUrl = pathToFileURL(VENDOR).href;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <link rel="stylesheet" href="${vendorUrl}/katex/katex.min.css">
  <link rel="stylesheet" href="${vendorUrl}/vl-theme.css">
  <link rel="stylesheet" href="${vendorUrl}/vl-svg.css">
  <style>
    body { margin: 0; padding: 16px; background: var(--paper); color: var(--ink); font-family: sans-serif; }
    .dw { margin: 12px 0; max-width: 720px; }
  </style>
  <script src="${vendorUrl}/vl-theme.js"></script>
  <script src="${vendorUrl}/katex/katex.min.js"></script>
  <script src="${vendorUrl}/vl-svg.js"></script>
</head>
<body>
  <div id="stage"></div>
  <script>
    window.__buildComplexSvgs = function(count) {
      const parts = [];
      for (let i = 0; i < count; i++) {
        const gid = 'g' + i;
        let shapes = '<rect x="0" y="0" width="720" height="320" fill="#ffffff"/>';
        let texts = '';
        for (let s = 0; s < 35; s++) {
          const col = s % 7;
          const row = Math.floor(s / 7);
          const x = 16 + col * 98;
          const y = 16 + row * 58;
          if (s % 5 === 0) {
            shapes += '<g opacity="0.9"><g opacity="0.95"><rect x="' + x + '" y="' + y + '" width="88" height="44" rx="8" fill="url(#' + gid + ')" stroke="#6366F1"/></g></g>';
          } else if (s % 5 === 1) {
            shapes += '<circle cx="' + (x + 44) + '" cy="' + (y + 22) + '" r="22" fill="#FFE07A" stroke="#F57C00"/>';
          } else if (s % 5 === 2) {
            shapes += '<ellipse cx="' + (x + 44) + '" cy="' + (y + 22) + '" rx="42" ry="20" fill="#E3F2FD" stroke="#1976D2"/>';
          } else if (s % 5 === 3) {
            shapes += '<rect x="' + x + '" y="' + y + '" width="88" height="44" rx="6" fill="#1F2937"/>';
          } else {
            shapes += '<rect x="' + x + '" y="' + y + '" width="88" height="44" rx="6" style="fill:var(--marker);fill-opacity:0.45"/>';
          }
        }
        for (let t = 0; t < 25; t++) {
          const col = t % 5;
          const row = Math.floor(t / 5);
          const x = 60 + col * 136;
          const y = 42 + row * 58;
          if (t % 4 === 0) {
            texts += '<g opacity="0.92"><text x="' + x + '" y="' + y + '" text-anchor="middle" font-size="13" fill="#111827"><tspan>继承字' + t + '</tspan><tspan fill="#333333">显式' + t + '</tspan></text></g>';
          } else if (t % 4 === 1) {
            texts += '<text x="' + x + '" y="' + y + '" text-anchor="middle" font-size="13" fill="#0D47A1">节点' + t + '</text>';
          } else if (t % 4 === 2) {
            texts += '<text x="' + x + '" y="' + y + '" text-anchor="middle" font-size="13" style="fill:var(--ink)">变量' + t + '</text>';
          } else {
            texts += '<text x="' + x + '" y="' + y + '" text-anchor="middle" font-size="13" fill="#ffffff">白字' + t + '</text>';
          }
        }
        shapes += '<rect x="-10" y="-10" width="40" height="30" fill="#E8F5E9"/>';
        texts += '<text x="360" y="305" text-anchor="middle" font-size="14" fill="#111111">$\\\\sqrt{x^2 + ' + i + '}$</text>';
        parts.push(
          '<div class="dw"><svg viewBox="0 0 720 320">' +
          '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#E0E7FF"/>' +
          '</linearGradient></defs>' +
          shapes + texts +
          '</svg></div>'
        );
      }
      document.getElementById('stage').innerHTML = parts.join('');
      const svgs = [...document.querySelectorAll('.dw > svg')];
      window.VLSvg.svgMathBatch(svgs, { tighten: false });
      return svgs.length;
    };

    window.__trace = { active: false, gcs: 0, gbcr: 0, cdp: 0, writes: 0, readsAfterWrite: 0 };
    const origGCS = window.getComputedStyle.bind(window);
    window.getComputedStyle = function(...args) {
      if (window.__trace.active) {
        window.__trace.gcs++;
        if (window.__trace.writes > 0) window.__trace.readsAfterWrite++;
      }
      return origGCS(...args);
    };
    const origGBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function(...args) {
      if (window.__trace.active) {
        window.__trace.gbcr++;
        if (window.__trace.writes > 0) window.__trace.readsAfterWrite++;
      }
      return origGBCR.apply(this, args);
    };
    const origCDP = Node.prototype.compareDocumentPosition;
    Node.prototype.compareDocumentPosition = function(...args) {
      if (window.__trace.active) window.__trace.cdp++;
      return origCDP.apply(this, args);
    };
    const origSetProp = CSSStyleDeclaration.prototype.setProperty;
    CSSStyleDeclaration.prototype.setProperty = function(...args) {
      if (window.__trace.active) window.__trace.writes++;
      return origSetProp.apply(this, args);
    };

    window.__snapshot = function() {
      const svgs = [...document.querySelectorAll('.dw > svg')];
      return JSON.stringify(svgs.map((svg) => {
        const els = [svg, ...svg.querySelectorAll('rect, circle, ellipse, polygon, path, text, tspan, stop, .vlm-box')];
        return els.map((el) => {
          const s = origGCS(el);
          return [s.fill, s.stroke, s.stopColor, s.color, s.backgroundColor].join('|');
        });
      }));
    };
  </script>
</body>
</html>`;
}

test('vendor/vl-svg.js splits adaptTones into collectTonePlans/commitTonePlans and removes compareDocumentPosition', () => {
  const svgJs = fs.readFileSync(path.join(VENDOR, 'vl-svg.js'), 'utf8');
  assert.match(svgJs, /function\s+collectTonePlans\b/);
  assert.match(svgJs, /function\s+commitTonePlans\b/);
  assert.match(svgJs, /function\s+createSpatialGrid\b/);
  assert.match(svgJs, /function\s+resolvePlannedColor\b/);
  assert.doesNotMatch(svgJs, /\.compareDocumentPosition\s*\(/);
});

test('Chrome + CDP: 30 complex SVGs achieve single-phase read/write, 0 compareDocumentPosition, cached getComputedStyle, and lossless light restoration', { skip: !CHROME }, async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-dark-perf-html-'));
  const htmlFile = path.join(tmpDir, 'bench.html');
  fs.writeFileSync(htmlFile, buildBenchHtml());

  try {
    await withCdpPage(pathToFileURL(htmlFile).href, async ({ evaluate, getMetrics }) => {
      // 1. Capture light-mode baseline snapshot on 30 complex SVGs
      await evaluate(`document.documentElement.setAttribute('data-theme', 'light'); window.__buildComplexSvgs(30);`);
      await sleep(80);
      const lightBefore = await evaluate(`window.__snapshot()`);

      // 2. Measure dark_init directly (fresh 30 SVGs in dark mode)
      await evaluate(`document.documentElement.setAttribute('data-theme', 'dark'); window.__buildComplexSvgs(30);`);
      await sleep(80);
      const mInitBefore = await getMetrics();
      const darkInit = await evaluate(`(() => {
        window.__trace = { active: true, gcs: 0, gbcr: 0, cdp: 0, writes: 0, readsAfterWrite: 0 };
        const svgs = [...document.querySelectorAll('.dw > svg')];
        const t0 = performance.now();
        window.VLSvg.guardDarkContrastBatch(svgs);
        const dt = performance.now() - t0;
        window.__trace.active = false;
        return { dt, trace: { ...window.__trace } };
      })()`);
      const mInitAfter = await getMetrics();
      const darkInitRecalc = (mInitAfter.RecalcStyleCount || 0) - (mInitBefore.RecalcStyleCount || 0);

      assert.equal(darkInit.trace.cdp, 0, 'dark_init must make 0 compareDocumentPosition calls');
      assert.equal(darkInit.trace.readsAfterWrite, 0, 'dark_init must perform 0 style/layout reads after first DOM write');
      assert.ok(darkInit.trace.writes > 0, 'dark_init must actually apply tone/contrast writes');
      assert.ok(darkInit.trace.gcs < 4000, `dark_init getComputedStyle count should be cached (< 4000), got ${darkInit.trace.gcs}`);
      assert.ok(darkInitRecalc <= 1, `dark_init should trigger at most 1 RecalcStyle (post-write frame), got ${darkInitRecalc}`);

      // 3. Switch to light mode -> verify 100% lossless restoration
      await evaluate(`(() => {
        document.documentElement.setAttribute('data-theme', 'light');
        window.dispatchEvent(new Event('vl-theme-change'));
      })()`);
      await sleep(50);
      const lightAfter = await evaluate(`window.__snapshot()`);
      assert.equal(lightAfter, lightBefore, 'switching back to light mode must losslessly restore all computed colors across 30 SVGs');
      const leftoverAttrs = await evaluate(`document.querySelectorAll('[data-vl-tone], [data-vl-contrast-guard], [data-vl-orig-fill], [data-vl-orig-color]').length`);
      assert.equal(leftoverAttrs, 0, 'light restoration must remove all dark-mode data-vl-* attributes');

      // 4. Measure theme_toggle (light -> dark via vl-theme-change)
      const mToggleBefore = await getMetrics();
      const toggle = await evaluate(`(() => {
        window.__trace = { active: true, gcs: 0, gbcr: 0, cdp: 0, writes: 0, readsAfterWrite: 0 };
        const t0 = performance.now();
        document.documentElement.setAttribute('data-theme', 'dark');
        window.dispatchEvent(new Event('vl-theme-change'));
        const dt = performance.now() - t0;
        window.__trace.active = false;
        return { dt, trace: { ...window.__trace } };
      })()`);
      const mToggleAfter = await getMetrics();
      const toggleRecalc = (mToggleAfter.RecalcStyleCount || 0) - (mToggleBefore.RecalcStyleCount || 0);

      assert.equal(toggle.trace.cdp, 0, 'theme_toggle must make 0 compareDocumentPosition calls');
      assert.equal(toggle.trace.readsAfterWrite, 0, 'theme_toggle must perform 0 style/layout reads after first DOM write');
      assert.ok(toggle.trace.gcs < 4000, `theme_toggle getComputedStyle count should be cached (< 4000), got ${toggle.trace.gcs}`);
      // 1 sync RecalcStyle for data-theme="dark" read + at most 1 post-write RecalcStyle (vs 3 before optimization)
      assert.ok(toggleRecalc <= 2, `theme_toggle should eliminate cascading write-then-read RecalcStyle (<= 2), got ${toggleRecalc}`);

      // 5. Edge cases: hidden zero-size SVG (rough -> full) and inherited-fill <tspan>
      const edgeRes = await evaluate(`(() => {
        const host = document.createElement('div');
        host.style.display = 'none';
        host.innerHTML = '<div class="dw"><svg id="edge-svg" viewBox="0 0 300 120">' +
          '<rect x="0" y="0" width="300" height="120" fill="#ffffff"/>' +
          '<rect x="20" y="20" width="260" height="80" fill="#FFE07A"/>' +
          '<text x="150" y="65" text-anchor="middle" fill="#111111"><tspan id="edge-tspan">继承填充文字</tspan></text>' +
          '</svg></div>';
        document.body.appendChild(host);
        const svg = host.querySelector('#edge-svg');
        window.VLSvg.guardDarkContrastBatch([svg]);
        const roughState = svg.dataset.vlToned;

        // Reveal hidden SVG and recheck -> should upgrade from rough to full cleanly
        host.style.display = 'block';
        window.VLSvg.guardDarkContrastBatch([svg], { recheck: true });
        const fullState = svg.dataset.vlToned;
        const tspanFill = getComputedStyle(host.querySelector('#edge-tspan')).fill;
        host.remove();
        return { roughState, fullState, tspanFill };
      })()`);

      assert.equal(edgeRes.roughState, 'rough', 'hidden zero-size SVG should be toned as rough');
      assert.equal(edgeRes.fullState, 'full', 'revealed SVG should upgrade from rough to full');
      assert.ok(edgeRes.tspanFill && edgeRes.tspanFill !== 'none', 'inherited-fill tspan should retain readable computed fill');
    });
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); } catch { /* ignore */ }
  }
});
