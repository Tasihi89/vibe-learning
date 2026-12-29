import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  QUALITY_GATES,
  QUALITY_GATE_HINTS,
  validateSvgMarkup,
  validateAnswer,
  buildRepairPrompt,
} from '../visual-validator.mjs';
import { MEASURE, score, checkDryRunGate, summaryMd } from '../eval/visual-eval.mjs';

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
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-align-cdp-'));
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

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url });
    await sleep(600);
    return await fn({ evaluate, send });
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    try { chromeProc.kill('SIGTERM'); } catch { /* ignore */ }
    await new Promise((resolve) => {
      if (chromeExit) return resolve();
      const t = setTimeout(() => { try { chromeProc.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, 3000);
      chromeProc.once('exit', () => { clearTimeout(t); resolve(); });
    });
    for (let i = 0; i < 5; i++) {
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); break; } catch { await sleep(100); }
    }
  }
}

test('Layer 1: answer-spec.md and answer-repair.mjs document text-anchor="middle" and <tspan dy> x rules', () => {
  const spec = fs.readFileSync(path.join(REPO, 'answer-spec.md'), 'utf8');
  const repair = fs.readFileSync(path.join(REPO, 'answer-repair.mjs'), 'utf8');

  assert.ok(spec.includes('text-anchor="middle"'), 'answer-spec.md must require text-anchor="middle"');
  assert.ok(spec.includes('<tspan dy'), 'answer-spec.md must mention <tspan dy>');
  assert.ok(repair.includes('text-anchor="middle"'), 'answer-repair.mjs must require text-anchor="middle"');
  assert.ok(repair.includes('<tspan dy="...">'), 'answer-repair.mjs must mention <tspan dy="..."> x rule');
});

test('Layer 2: visual-validator.mjs svg_text_alignment catches missing text-anchor and <tspan dy> missing x while allowing valid layouts', () => {
  assert.ok(QUALITY_GATES.includes('svg_text_alignment'));
  assert.ok(QUALITY_GATE_HINTS.svg_text_alignment);

  // 1. Repro A: Rect center missing text-anchor="middle" ("57.5万站" right-overflowing card)
  const centerMissingAnchorSvg =
    '<svg viewBox="0 0 720 220">' +
    '<rect x="40" y="30" width="200" height="120" rx="10" style="fill:var(--paper);stroke:var(--rule)"/>' +
    '<text x="140" y="96" font-size="24" font-weight="bold" style="fill:var(--ink)">57.5万站</text>' +
    '<line x1="240" y1="90" x2="360" y2="90" style="stroke:var(--ink-2)"/>' +
    '<circle cx="420" cy="90" r="36" style="fill:var(--accent-soft);stroke:var(--accent)"/>' +
    '<text x="420" y="95" text-anchor="middle" font-size="14" style="fill:var(--ink)">影响范围</text>' +
    '</svg>';
  const rCenter = validateSvgMarkup(centerMissingAnchorSvg);
  assert.equal(rCenter.ok, false, 'Rect center missing text-anchor="middle" must fail');
  assert.equal(rCenter.gates.svg_text_alignment, false);
  assert.ok(rCenter.metrics.alignmentIssues >= 1);
  assert.match(rCenter.errors.join('\n'), /text-anchor="middle"/);

  // Validate full answer + repair prompt guidance
  const rawAns = [
    JSON.stringify({ t: 'text', md: '影响约 57.5 万个站点。' }),
    JSON.stringify({ t: 'view', kind: 'draw', title: '影响规模', alt: '数据卡', svg: centerMissingAnchorSvg }),
  ].join('\n');
  const ansRes = validateAnswer(rawAns);
  assert.equal(ansRes.ok, false);
  assert.equal(ansRes.gates.svg_text_alignment, false);
  const prompt = buildRepairPrompt('原提示词', rawAns, ansRes);
  assert.match(prompt, /svg_text_alignment/);
  assert.match(prompt, /text-anchor="middle"/);

  // 2. Repro B: Multi-line <tspan dy="20"> missing x
  const tspanMissingXSvg =
    '<svg viewBox="0 0 720 220">' +
    '<rect x="40" y="30" width="240" height="120" rx="10" style="fill:var(--paper);stroke:var(--rule)"/>' +
    '<text x="160" y="75" text-anchor="middle" font-size="16" style="fill:var(--ink)">' +
    '<tspan x="160">57.5万站</tspan>' +
    '<tspan dy="24">受此波影响</tspan>' +
    '</text>' +
    '<line x1="280" y1="90" x2="380" y2="90" style="stroke:var(--ink-2)"/>' +
    '</svg>';
  const rTspan = validateSvgMarkup(tspanMissingXSvg);
  assert.equal(rTspan.ok, false, '<tspan dy> missing x must fail');
  assert.equal(rTspan.gates.svg_text_alignment, false);
  assert.match(rTspan.errors.join('\n'), /缺少 x 坐标/);

  // 3. Valid centered text WITH text-anchor="middle" and <tspan x="..." dy="24"> passes
  const validCenteredSvg =
    '<svg viewBox="0 0 720 220">' +
    '<rect x="40" y="30" width="200" height="120" rx="10" style="fill:var(--paper);stroke:var(--rule)"/>' +
    '<text x="140" y="82" text-anchor="middle" font-size="22" font-weight="bold" style="fill:var(--ink)">' +
    '<tspan x="140">57.5万站</tspan>' +
    '<tspan x="140" dy="26" font-size="14" font-weight="normal">受此波影响</tspan>' +
    '</text>' +
    '<line x1="240" y1="90" x2="360" y2="90" style="stroke:var(--ink-2)"/>' +
    '</svg>';
  const rValid = validateSvgMarkup(validCenteredSvg);
  assert.equal(rValid.ok, true, `Valid centered SVG should pass: ${rValid.errors.join('; ')}`);
  assert.equal(rValid.gates.svg_text_alignment, true);
  assert.equal(rValid.metrics.alignmentIssues, 0);

  // 4. Valid left-aligned card title (like answer-spec.md examples) must NOT false-positive
  const validLeftAlignedSvg =
    '<svg viewBox="0 0 720 220">' +
    '<rect x="20" y="16" width="325" height="188" rx="10" style="fill:var(--paper);stroke:var(--rule)"/>' +
    '<text x="38" y="44" font-size="16" font-weight="bold" style="fill:var(--ok)">缓存命中（快）</text>' +
    '<line x1="60" y1="100" x2="220" y2="100" style="stroke:var(--ink-2)"/>' +
    '</svg>';
  const rLeft = validateSvgMarkup(validLeftAlignedSvg);
  assert.equal(rLeft.ok, true, `Left-aligned title should pass: ${rLeft.errors.join('; ')}`);
  assert.equal(rLeft.gates.svg_text_alignment, true);

  // 5. Inherited text-anchor="middle" from parent <g> passes
  const inheritedAnchorSvg =
    '<svg viewBox="0 0 720 220">' +
    '<g text-anchor="middle">' +
    '<rect x="40" y="30" width="200" height="120" rx="10" style="fill:var(--paper);stroke:var(--rule)"/>' +
    '<text x="140" y="96" font-size="24" font-weight="bold" style="fill:var(--ink)">57.5万站</text>' +
    '</g>' +
    '<line x1="240" y1="90" x2="360" y2="90" style="stroke:var(--ink-2)"/>' +
    '</svg>';
  const rInherited = validateSvgMarkup(inheritedAnchorSvg);
  assert.equal(rInherited.ok, true, `Inherited text-anchor="middle" should pass: ${rInherited.errors.join('; ')}`);

  // 6. Inline superscript <tspan dy="-6">2</tspan><tspan dy="6"> 与 </tspan> must NOT trigger Rule A
  const superscriptSvg =
    '<svg viewBox="0 0 720 160">' +
    '<rect x="20" y="20" width="260" height="100" rx="8" style="fill:var(--paper);stroke:var(--rule)"/>' +
    '<text x="40" y="70" font-size="16" style="fill:var(--ink)">x<tspan dy="-6">2</tspan><tspan dy="6"> 增长曲线</tspan></text>' +
    '<line x1="280" y1="70" x2="380" y2="70" style="stroke:var(--ink-2)"/>' +
    '</svg>';
  const rSup = validateSvgMarkup(superscriptSvg);
  assert.equal(rSup.ok, true, `Inline superscript should pass: ${rSup.errors.join('; ')}`);
  assert.equal(rSup.gates.svg_text_alignment, true);
});

test('Layer 3: vendor/vl-svg.js guardTextAlignmentBatch fixes legacy right-shifted SVGs before fitSvgViewBoxBatch', { skip: !CHROME }, async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-align-fe-'));
  try {
    const htmlPath = path.join(tmpDir, 'index.html');
    const vlSvgUrl = pathToFileURL(path.join(VENDOR, 'vl-svg.js')).href;
    const vlThemeUrl = pathToFileURL(path.join(VENDOR, 'vl-theme.css')).href;
    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="${vlThemeUrl}">
<style>
  body { margin: 0; padding: 16px; background: var(--paper, #f7f6f2); color: var(--ink, #222); font-family: sans-serif; }
  .dw { width: 720px; }
  svg { display: block; width: 100%; height: auto; }
</style>
<script src="${vlSvgUrl}"></script>
</head>
<body>
  <div class="dw">
    <svg id="s-center" viewBox="0 0 300 140">
      <rect id="r-center" x="20" y="20" width="220" height="100" rx="10" style="fill:var(--sheet);stroke:var(--rule)"/>
      <text id="t-center" x="130" y="78" font-size="28" font-weight="bold" style="fill:var(--ink)">57.5万站</text>
    </svg>
  </div>
  <div class="dw">
    <svg id="s-tspan" viewBox="0 0 300 140">
      <rect id="r-tspan" x="20" y="20" width="220" height="100" rx="10" style="fill:var(--sheet);stroke:var(--rule)"/>
      <text id="t-tspan" x="130" y="60" text-anchor="middle" font-size="18" style="fill:var(--ink)">
        <tspan x="130">57.5万站</tspan>
        <tspan id="ts-line2" dy="26">受此波影响</tspan>
      </text>
    </svg>
  </div>
  <div class="dw">
    <svg id="s-explicit" viewBox="0 0 300 140">
      <rect x="20" y="20" width="220" height="100" rx="10" style="fill:var(--sheet);stroke:var(--rule)"/>
      <text id="t-explicit" x="130" y="78" text-anchor="start" font-size="28" font-weight="bold" style="fill:var(--ink)">57.5万站</text>
    </svg>
  </div>
</body>
</html>`;
    fs.writeFileSync(htmlPath, html, 'utf8');

    const result = await withCdpPage(pathToFileURL(htmlPath).href, async ({ evaluate }) => {
      return await evaluate(`(() => {
        const sCenter = document.getElementById('s-center');
        const sTspan = document.getElementById('s-tspan');
        const sExplicit = document.getElementById('s-explicit');
        const beforeCenterBBox = document.getElementById('t-center').getBBox();
        const beforeTspanBBox = document.getElementById('ts-line2').getBBox();
        window.VLSvg.enhanceDrawingsBatch([sCenter, sTspan, sExplicit]);
        // Run guard a second time to verify idempotency
        const secondFixed = window.VLSvg.guardTextAlignmentBatch([sCenter, sTspan, sExplicit]);
        const rCenter = document.getElementById('r-center').getBBox();
        const afterCenterBBox = document.getElementById('t-center').getBBox();
        const afterTspanBBox = document.getElementById('ts-line2').getBBox();
        return {
          beforeCenterRight: beforeCenterBBox.x + beforeCenterBBox.width,
          afterCenterRight: afterCenterBBox.x + afterCenterBBox.width,
          rectRight: rCenter.x + rCenter.width,
          centerAnchor: document.getElementById('t-center').getAttribute('text-anchor'),
          centerFlag: document.getElementById('t-center').getAttribute('data-vl-align-fixed'),
          centerViewBox: sCenter.getAttribute('viewBox'),
          beforeTspanX: beforeTspanBBox.x,
          afterTspanX: afterTspanBBox.x,
          tspanXAttr: document.getElementById('ts-line2').getAttribute('x'),
          tspanFlag: document.getElementById('ts-line2').getAttribute('data-vl-align-fixed'),
          explicitAnchor: document.getElementById('t-explicit').getAttribute('text-anchor'),
          explicitFlag: document.getElementById('t-explicit').getAttribute('data-vl-align-fixed'),
          secondFixed,
        };
      })()`);
    });

    assert.ok(result.beforeCenterRight > result.rectRight - 2, 'Fixture should initially overflow rect right');
    assert.equal(result.centerAnchor, 'middle', 'Center text without text-anchor must be fixed to middle');
    assert.equal(result.centerFlag, '1');
    assert.ok(result.afterCenterRight <= result.rectRight, 'After fix, text must fit inside rect');
    assert.equal(result.centerViewBox, '0 0 300 140', 'fitSvgViewBoxBatch must not widen viewBox after alignment fix');

    assert.equal(result.tspanXAttr, '130', '<tspan dy> missing x must inherit parent x');
    assert.equal(result.tspanFlag, '1');
    assert.ok(result.afterTspanX < result.beforeTspanX, 'Fixed <tspan> must shift left to align under line 1');

    assert.equal(result.explicitAnchor, 'start', 'Explicit text-anchor="start" must NOT be modified');
    assert.equal(result.explicitFlag, null);
    assert.equal(result.secondFixed, 0, 'guardTextAlignmentBatch must be idempotent');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Layer 4: eval/visual-eval.mjs MEASURE, score, checkDryRunGate, and summaryMd detect and penalize containerOverflow', { skip: !CHROME }, async () => {
  // Unit assertions for score(), checkDryRunGate(), and summaryMd()
  const baseResult = {
    id: 'q-overflow',
    answered: true,
    seconds: 2,
    views: 1,
    kinds: ['draw'],
    format: { errors: [], warnings: [] },
    visual: { ok: true, failedGates: [], errors: [] },
    svg: { count: 1, rendered: 1, primitives: 3, invalid: 0, errors: [] },
    anim: { any: true, stepsViews: 0, dataStep: 0, dataSay: 0, smil: 1 },
    check: { failed: false, exit: 0, newIssues: [] },
    pageErrors: [],
    dark: { checked: 2, contrastViolations: 0, issues: [], failed: false, error: '' },
    layout: {
      overlaps: 0,
      outside: 0,
      tooWide: 0,
      containerOverflow: 0,
      renderedSvgs: 1,
      primitives: 3,
      fallbackHints: 0,
      mathFallbacks: 0,
      katexErrors: 0,
      leakedMathTokens: 0,
      darkContrastViolations: 0,
      figs: [{ i: 0, kind: 'draw', width: 700, height: 220, tooWide: false, svgs: 1, primitives: 3, fallbackHints: 0, texts: 2, overlaps: 0, outside: 0, containerOverflow: 0 }],
    },
  };
  const cleanScore = score(baseResult);
  assert.deepEqual(checkDryRunGate([baseResult], { failed: false }), []);

  const overflowResult = {
    ...baseResult,
    layout: {
      ...baseResult.layout,
      containerOverflow: 2,
      figs: [{ ...baseResult.layout.figs[0], containerOverflow: 2 }],
    },
  };
  const overflowScore = score(overflowResult);
  assert.equal(overflowScore, cleanScore - 4, 'Each containerOverflow should deduct 2 points from layout score');
  const gateFailures = checkDryRunGate([overflowResult], { failed: false });
  assert.equal(gateFailures.length, 1);
  assert.match(gateFailures[0], /容器右溢\(2\)/);
  const md = summaryMd({
    dryRun: true,
    mode: 'deep',
    finishedAt: '2026-12-29T00:00:00Z',
    baseline: { failed: false, issues: [] },
    results: [{ ...overflowResult, score: overflowScore }],
  });
  assert.match(md, /容器右溢 2/);

  // Headless Chrome MEASURE verification: normal fixture = 0, right-overflow fixture >= 1
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-eval-overflow-'));
  try {
    const htmlPath = path.join(tmpDir, 'eval.html');
    fs.writeFileSync(htmlPath, `<!doctype html>
<html>
<head><meta charset="utf-8"><style>body{margin:0;padding:16px}#main{width:720px}svg{display:block;width:720px;height:180px}</style></head>
<body>
<div id="main">
  <figure class="view-fig" data-kind="draw"><div class="dw">
    <svg viewBox="0 0 720 180">
      <rect x="40" y="30" width="180" height="100" rx="8" fill="#eee" stroke="#999"/>
      <text x="130" y="88" text-anchor="middle" font-size="24" fill="#111">57.5万站</text>
    </svg>
  </div></figure>
  <figure class="view-fig" data-kind="draw"><div class="dw">
    <svg viewBox="0 0 720 180">
      <rect x="40" y="30" width="180" height="100" rx="8" fill="#eee" stroke="#999"/>
      <text x="130" y="88" text-anchor="start" font-size="28" fill="#111">57.5万站超长标签</text>
    </svg>
  </div></figure>
</div>
</body>
</html>`, 'utf8');

    const measured = await withCdpPage(pathToFileURL(htmlPath).href, async ({ evaluate }) => {
      return JSON.parse(await evaluate(MEASURE));
    });
    assert.equal(measured.figs.length, 2);
    assert.equal(measured.figs[0].containerOverflow, 0, 'Normal centered fixture must have 0 containerOverflow');
    assert.equal(measured.figs[1].containerOverflow, 1, 'Injected right-overflow fixture must report containerOverflow=1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
