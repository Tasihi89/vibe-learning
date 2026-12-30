// 回归：SVG 单个 <text> 同行混排普通文本、样式化 <tspan> 与 KaTeX 公式时，
// 按 SVG text chunk 边界将含公式逻辑行统一渲染为单个 <foreignObject class="vlm-fo"> 行内流，
// 消除空白断层、对齐偏移与越界，同时保留多段样式、明暗主题对比度、碰撞避让与分步动效。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { renderTopic, HERE } from '../render.mjs';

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

function parseRgb(str) {
  const m = String(str || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return null;
  return [+m[1], +m[2], +m[3]];
}

function relLuminance([r, g, b]) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(c1, c2) {
  const l1 = relLuminance(c1);
  const l2 = relLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function buildHtml(tmpRoot, qas) {
  const topicDir = path.join(tmpRoot, 'math-inline-mixed');
  fs.mkdirSync(path.join(topicDir, 'data', 'qa'), { recursive: true });
  fs.writeFileSync(path.join(topicDir, 'topic.json'), JSON.stringify({
    slug: 'math-inline-mixed',
    title: '同行混排公式回归',
    scope: '验证 SVG 同行 tspan 与 KaTeX 混排',
    learner: '测试',
    starters: ['测试'],
  }));
  const baseHtml = renderTopic(topicDir).replaceAll('"/_vendor/', '"' + pathToFileURL(path.join(HERE, 'vendor')).href + '/');
  const probe = `<script>
try { localStorage.setItem('vl-tour-learn', '1'); localStorage.setItem('vl-tour-home', '1'); } catch {}
window.__VL_DATA = ${JSON.stringify({ qa: qas }).replace(/</g, '\\u003c')};
</script>`;
  const file = path.join(tmpRoot, 'index.html');
  fs.writeFileSync(file, baseHtml.replace('<div class="app"', probe + '\n<div class="app"'));
  return file;
}

async function withCdpPage(url, { width = 1280, height = 900 } = {}, fn) {
  const cdpPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-cdp-mixed-'));
  const chromeProc = spawn(CHROME, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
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
    let lastErr = '';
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
          lastErr = 'no page target';
        }
      } catch (e) { lastErr = e?.message || String(e); }
      await sleep(150);
    }
    if (!wsUrl) throw new Error(`Timed out waiting for Chrome CDP: ${lastErr}\n${chromeStderr}`);

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', (err) => reject(new Error(`CDP WS error: ${err?.message || err}`)), { once: true });
    });

    let cid = 0;
    const pend = new Map();
    ws.addEventListener('message', (m) => {
      const o = JSON.parse(m.data);
      if (o.id && pend.has(o.id)) { pend.get(o.id)(o.result); pend.delete(o.id); }
    });
    const send = (method, params = {}) => new Promise((r) => {
      const i = ++cid;
      pend.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const ev = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r?.exceptionDetails) throw new Error('Browser error: ' + JSON.stringify(r.exceptionDetails));
      return r?.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 500 });
    await send('Page.navigate', { url });

    for (let i = 0; i < 60; i++) {
      const ready = await ev(`(async () => {
        if (document.readyState !== 'complete') return false;
        if (!document.querySelector('foreignObject.vlm-fo .katex')) return false;
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        return true;
      })()`);
      if (ready) break;
      await sleep(100);
    }
    await sleep(250);

    return await fn({ send, ev });
  } finally {
    try { ws?.close(); } catch {}
    if (!chromeExit) {
      try { chromeProc.kill('SIGKILL'); } catch {}
      await new Promise((r) => {
        const t = setTimeout(r, 1500);
        chromeProc.once('exit', () => { clearTimeout(t); r(); });
      });
    }
    try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
}

test('Scenes A/B/C and multi-line mixed tspans render as unified inline-flow foreignObjects with <= 3px alignment error and no gaps or overflow', { skip: !CHROME }, async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-math-inline-abc-'));
  try {
    const qas = [{
      id: 'qa-abc',
      at: 'Thu 2026-01-01 8:00 AM CST (UTC+08:00)',
      q: '场景 A/B/C 与多行混排回归',
      blocks: [{
        t: 'view',
        kind: 'draw',
        title: '同行混排公式对齐验证',
        alt: '居中公式注释、居中高亮公式、右对齐高亮公式与多行混排',
        svg: `<svg viewBox="0 0 720 340">
          <rect class="frame" x="20" y="16" width="680" height="308" rx="10" style="fill:var(--sheet);stroke:var(--rule)"/>
          <line x1="360" y1="16" x2="360" y2="324" style="stroke:var(--rule);stroke-dasharray:4 4"/>
          <text class="scene-a" x="360" y="64" text-anchor="middle" font-size="16">$L = \\frac{1}{n}\\sum_{i=1}^{n}(y_i - \\hat{y}_i)^2$<tspan dx="6" style="fill:var(--ink-2)">（均方误差）</tspan></text>
          <text class="scene-b" x="360" y="128" text-anchor="middle" font-size="16">梯度：<tspan style="fill:var(--accent)" font-weight="bold">$\\nabla_{\\theta} L(\\theta) = \\frac{1}{m}\\sum_{i=1}^{m} \\nabla_{\\theta}\\ell_i$</tspan></text>
          <text class="scene-c" x="680" y="186" text-anchor="end" font-size="16">损失函数：<tspan style="fill:var(--ok)">$J(\\theta) = \\frac{1}{2}\\|y - \\hat{y}\\|^2$</tspan></text>
          <text class="multi-mixed" x="360" y="242" text-anchor="middle" font-size="15">
            <tspan class="pure-line" x="360" dy="0">纯文本说明行（保持原生 SVG）</tspan>
            <tspan x="360" dy="38">含嵌套高亮：<tspan class="nested-accent" style="fill:var(--accent)" font-style="italic">$E = mc^2$</tspan><tspan dx="5" dy="-2" style="fill:var(--ink-2)">（质能方程）</tspan></tspan>
          </text>
        </svg>`,
      }],
    }];
    const file = buildHtml(tmpRoot, qas);

    await withCdpPage(pathToFileURL(file).href, { width: 1280, height: 900 }, async ({ ev }) => {
      const measure = `(() => {
        const svg = document.querySelector('.dw > svg');
        const vb = svg.getAttribute('viewBox').trim().split(/[\\s,]+/).map(Number);
        const sr = svg.getBoundingClientRect();
        const scale = Math.min(sr.width / vb[2], sr.height / vb[3]);
        const ox = sr.left + (sr.width - vb[2] * scale) / 2 - vb[0] * scale;
        const oy = sr.top + (sr.height - vb[3] * scale) / 2 - vb[1] * scale;
        const toSvg = (r) => ({
          left: (r.left - ox) / scale,
          right: (r.right - ox) / scale,
          top: (r.top - oy) / scale,
          bottom: (r.bottom - oy) / scale,
          width: r.width / scale,
          height: r.height / scale,
          cx: ((r.left + r.right) / 2 - ox) / scale,
          cy: ((r.top + r.bottom) / 2 - oy) / scale,
        });
        const frame = toSvg(svg.querySelector('rect.frame').getBoundingClientRect());
        const inspectLine = (cls) => {
          const fos = [...svg.querySelectorAll('foreignObject.vlm-fo.' + cls)];
          const fo = fos[0];
          const vlm = fo.querySelector('.vlm');
          const segs = [...fo.querySelectorAll('.vlm-seg')];
          const vlmBox = toSvg(vlm.getBoundingClientRect());
          const segBoxes = segs.map((s) => ({
            text: s.textContent,
            hasKatex: !!s.querySelector('.katex'),
            color: getComputedStyle(s).color,
            inlineColor: s.style.color,
            fontWeight: getComputedStyle(s).fontWeight,
            fontStyle: getComputedStyle(s).fontStyle,
            marginLeft: s.style.marginLeft,
            top: s.style.top,
            box: toSvg(s.getBoundingClientRect()),
          }));
          return {
            foCount: fos.length,
            anchor: fo.dataset.vlmAnchor,
            vlmBox,
            segBoxes,
            insideFrame: vlmBox.left >= frame.left && vlmBox.right <= frame.right && vlmBox.top >= frame.top && vlmBox.bottom <= frame.bottom,
          };
        };
        const rootAccent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
        const rootOk = getComputedStyle(document.documentElement).getPropertyValue('--ok').trim();
        // Probe actual computed colors using temporary ref elements or reading from SVG
        const pureTextEl = svg.querySelector('text.multi-mixed');
        const pureTspan = pureTextEl && pureTextEl.querySelector('tspan.pure-line');
        return {
          viewBox: svg.getAttribute('viewBox'),
          textNodeCount: svg.querySelectorAll('text').length,
          foTotalCount: svg.querySelectorAll('foreignObject.vlm-fo').length,
          sceneA: inspectLine('scene-a'),
          sceneB: inspectLine('scene-b'),
          sceneC: inspectLine('scene-c'),
          multiMixedFo: inspectLine('multi-mixed'),
          pureLineKeptNative: Boolean(pureTextEl && pureTspan && pureTspan.textContent.includes('纯文本说明行')),
          rootAccent,
          rootOk,
        };
      })()`;

      const res = await ev(measure);

      // Pure-text line stayed native SVG <text>, only 4 math logical lines became <foreignObject>
      assert.equal(res.viewBox, '0 0 720 340', 'viewBox must not expand due to overflow');
      assert.equal(res.textNodeCount, 1, 'only the pure-text logical line should remain a native <text>');
      assert.equal(res.foTotalCount, 4, '4 math logical lines (A, B, C, multi-mixed line 2)');
      assert.equal(res.pureLineKeptNative, true, 'pure-text logical line should remain native SVG <text>/<tspan>');

      // Scene A: centered formula + dx="6" Chinese annotation
      assert.equal(res.sceneA.foCount, 1);
      assert.equal(res.sceneA.anchor, 'middle');
      assert.equal(res.sceneA.insideFrame, true, 'Scene A stays inside frame');
      assert.equal(res.sceneA.segBoxes.length, 2);
      const gapA = res.sceneA.segBoxes[1].box.left - res.sceneA.segBoxes[0].box.right;
      const centerShiftA = Math.abs(res.sceneA.vlmBox.cx - 360);
      assert.ok(gapA >= 3 && gapA <= 8, `Scene A formula-to-annotation gap ${gapA.toFixed(2)}px should be in [3, 8]px (dx=6)`);
      assert.ok(centerShiftA <= 3, `Scene A |centerShiftPx| ${centerShiftA.toFixed(2)}px should be <= 3px`);

      // Scene B: centered prefix + highlighted bold formula (hasPositioned === false)
      assert.equal(res.sceneB.foCount, 1);
      assert.equal(res.sceneB.anchor, 'middle');
      assert.equal(res.sceneB.insideFrame, true, 'Scene B stays inside frame (no left overflow)');
      assert.equal(res.sceneB.segBoxes.length, 2);
      const gapB = res.sceneB.segBoxes[1].box.left - res.sceneB.segBoxes[0].box.right;
      const centerShiftB = Math.abs(res.sceneB.vlmBox.cx - 360);
      assert.ok(gapB >= -1 && gapB <= 8, `Scene B prefix-to-formula gap ${gapB.toFixed(2)}px should be <= 8px`);
      assert.ok(centerShiftB <= 3, `Scene B |centerShiftPx| ${centerShiftB.toFixed(2)}px should be <= 3px`);
      assert.match(res.sceneB.segBoxes[1].inlineColor, /var\(--accent\)/, 'Scene B preserves var(--accent) on tspan');
      assert.equal(res.sceneB.segBoxes[1].fontWeight, '700', 'Scene B preserves bold font-weight on tspan');

      // Scene C: right-aligned prefix + --ok formula
      assert.equal(res.sceneC.foCount, 1);
      assert.equal(res.sceneC.anchor, 'end');
      assert.equal(res.sceneC.insideFrame, true, 'Scene C stays inside frame');
      assert.equal(res.sceneC.segBoxes.length, 2);
      const rightEdgeShiftC = Math.abs(res.sceneC.vlmBox.right - 680);
      assert.ok(rightEdgeShiftC <= 3, `Scene C |rightEdgeShiftPx| ${rightEdgeShiftC.toFixed(2)}px should be <= 3px`);
      assert.match(res.sceneC.segBoxes[1].inlineColor, /var\(--ok\)/, 'Scene C preserves var(--ok) on tspan');

      // Multi-line mixed: nested tspan style + inline dx/dy
      assert.equal(res.multiMixedFo.foCount, 1);
      assert.equal(res.multiMixedFo.anchor, 'middle');
      assert.equal(res.multiMixedFo.insideFrame, true);
      assert.equal(res.multiMixedFo.segBoxes.length, 3);
      assert.match(res.multiMixedFo.segBoxes[1].inlineColor, /var\(--accent\)/, 'Nested tspan preserves var(--accent)');
      assert.equal(res.multiMixedFo.segBoxes[1].fontStyle, 'italic', 'Nested tspan preserves italic');
      assert.equal(res.multiMixedFo.segBoxes[2].marginLeft, '5px', 'Inline dx=5 preserved as margin-left');
      assert.equal(res.multiMixedFo.segBoxes[2].top, '-2px', 'Inline dy=-2 preserved as relative top');
      const centerShiftMulti = Math.abs(res.multiMixedFo.vlmBox.cx - 360);
      assert.ok(centerShiftMulti <= 3, `Multi-line mixed |centerShiftPx| ${centerShiftMulti.toFixed(2)}px should be <= 3px`);

      // Retighten check: retightenAllMathFOs keeps alignment <= 3px
      await ev('window.VLSvg.retightenAllMathFOs()');
      const afterRetighten = await ev(measure);
      assert.ok(Math.abs(afterRetighten.sceneA.vlmBox.cx - 360) <= 3, 'Scene A stays centered after retightenAllMathFOs');
      assert.ok(Math.abs(afterRetighten.sceneB.vlmBox.cx - 360) <= 3, 'Scene B stays centered after retightenAllMathFOs');
      assert.ok(Math.abs(afterRetighten.sceneC.vlmBox.right - 680) <= 3, 'Scene C stays right-aligned after retightenAllMathFOs');
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Mixed inline math lines preserve theme colors across light/dark switches, guard dark contrast on bright boxes, avoid collision splitting, and support inline data-step', { skip: !CHROME }, async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-math-inline-guard-'));
  try {
    const qas = [
      {
        id: 'qa-theme-guard',
        at: 'Thu 2026-01-01 8:00 AM CST (UTC+08:00)',
        q: '主题切换、对比度兜底与碰撞避让',
        blocks: [{
          t: 'view',
          kind: 'draw',
          title: '主题与碰撞回归',
          alt: '亮色容器对比度与重叠避让测试',
          svg: `<svg viewBox="0 0 720 280">
            <rect class="bg-sheet" x="16" y="16" width="688" height="248" rx="10" style="fill:var(--sheet);stroke:var(--rule)"/>
            <text class="ref-accent" x="40" y="42" font-size="14" style="fill:var(--accent)">参考强调</text>
            <text class="ref-ok" x="140" y="42" font-size="14" style="fill:var(--ok)">参考正确</text>
            <g style="color:var(--accent)">
              <text class="line-theme" x="360" y="76" text-anchor="middle" font-size="16">权重：<tspan class="seg-accent" style="fill:var(--accent)" font-weight="bold">$w_i$</tspan> 与 <tspan class="seg-ok" style="fill:var(--ok)">$b$</tspan> 与 <tspan class="seg-cur" fill="currentColor">$\\eta$</tspan></text>
            </g>
            <rect class="bg-marker" x="120" y="106" width="480" height="58" rx="8" style="fill:var(--marker);stroke:var(--r-causes)"/>
            <text class="line-marker" x="360" y="140" text-anchor="middle" font-size="16">高亮框：<tspan class="seg-marker-accent" style="fill:var(--accent)" font-weight="bold">$\\nabla_{\\theta} L$</tspan></text>
            <text class="collide-top" x="360" y="206" text-anchor="middle" font-size="15">上方碰撞标签</text>
            <text class="collide-mixed" x="360" y="208" text-anchor="middle" font-size="15">下方混排：<tspan style="fill:var(--accent)">$f(x) = x^2 + 1$</tspan></text>
          </svg>`,
        }],
      },
      {
        id: 'qa-inline-step',
        at: 'Thu 2026-01-01 8:01 AM CST (UTC+08:00)',
        q: '同行内独立 data-step 的 tspan',
        blocks: [{
          t: 'view',
          kind: 'steps',
          title: '同行分步公式',
          alt: '同一行中后半段按 data-step 显隐',
          steps: [{ md: '第一步：只看前缀' }, { md: '第二步：亮出公式' }],
          svg: `<svg viewBox="0 0 720 140">
            <rect x="20" y="20" width="680" height="100" rx="8" style="fill:var(--sheet);stroke:var(--rule)"/>
            <text class="step-mixed" x="360" y="76" text-anchor="middle" font-size="16">牛顿第二定律：<tspan class="step2-seg" data-step="2" data-anim="scale" style="fill:var(--accent)">$F = ma$</tspan></text>
          </svg>`,
        }],
      },
    ];
    const file = buildHtml(tmpRoot, qas);

    await withCdpPage(pathToFileURL(file).href, { width: 1280, height: 900 }, async ({ send, ev }) => {
      const readState = `(() => {
        const svg = document.querySelectorAll('.dw > svg')[0];
        const bgSheet = getComputedStyle(svg.querySelector('rect.bg-sheet')).fill;
        const bgMarker = getComputedStyle(svg.querySelector('rect.bg-marker')).fill;
        const refAccent = getComputedStyle(svg.querySelector('text.ref-accent')).fill;
        const refOk = getComputedStyle(svg.querySelector('text.ref-ok')).fill;

        const foTheme = svg.querySelector('foreignObject.vlm-fo.line-theme');
        const segAccent = foTheme.querySelector('.vlm-seg.seg-accent');
        const segOk = foTheme.querySelector('.vlm-seg.seg-ok');
        const segCur = foTheme.querySelector('.vlm-seg.seg-cur');

        const foMarker = svg.querySelector('foreignObject.vlm-fo.line-marker');
        const boxMarker = foMarker.querySelector('.vlm-box');
        const segMarkerAccent = foMarker.querySelector('.vlm-seg.seg-marker-accent');

        const collideTop = svg.querySelector('text.collide-top');
        const collideMixed = svg.querySelector('foreignObject.vlm-fo.collide-mixed');
        const collideSegs = [...collideMixed.querySelectorAll('.vlm-seg')];
        const topRect = collideTop.getBoundingClientRect();
        const seg0Rect = collideSegs[0].getBoundingClientRect();
        const seg1Rect = collideSegs[1].getBoundingClientRect();

        return {
          bgSheet,
          bgMarker,
          refAccent,
          refOk,
          themeAccent: getComputedStyle(segAccent).color,
          themeOk: getComputedStyle(segOk).color,
          themeCur: getComputedStyle(segCur).color,
          markerBoxColor: getComputedStyle(boxMarker).color,
          markerSegColor: getComputedStyle(segMarkerAccent).color,
          markerBoxGuarded: boxMarker.getAttribute('data-vl-contrast-guard'),
          markerSegGuarded: segMarkerAccent.getAttribute('data-vl-contrast-guard'),
          markerSegInlineColor: segMarkerAccent.style.color,
          collideMixedTransform: collideMixed.getAttribute('transform') || '',
          collideSeparated: seg0Rect.top >= topRect.bottom - 2,
          collideSameLineDy: Math.abs((seg0Rect.top + seg0Rect.bottom) / 2 - (seg1Rect.top + seg1Rect.bottom) / 2),
        };
      })()`;

      // 1. Light mode
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      await sleep(120);
      const light = await ev(readState);

      assert.equal(light.themeAccent, light.refAccent, 'Light: .vlm-seg var(--accent) matches --accent');
      assert.equal(light.themeOk, light.refOk, 'Light: .vlm-seg var(--ok) matches --ok');
      assert.equal(light.themeCur, light.refAccent, 'Light: .vlm-seg currentColor matches ancestor --accent');
      assert.equal(light.markerBoxGuarded, null, 'Light: no dark contrast guard on marker box');
      assert.equal(light.markerSegGuarded, null, 'Light: no dark contrast guard on marker seg');
      assert.equal(light.collideSeparated, true, 'Collision avoidance pushes mixed math line below colliding top label');
      assert.ok(light.collideSameLineDy <= 4, `Prefix and formula stay on same line after collision nudge (dy=${light.collideSameLineDy.toFixed(2)}px)`);

      // 2. Dark mode
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
      await sleep(120);
      const dark = await ev(readState);

      assert.notEqual(dark.refAccent, light.refAccent, 'Dark theme switched --accent');
      assert.equal(dark.themeAccent, dark.refAccent, 'Dark: .vlm-seg var(--accent) tracks dark --accent');
      assert.equal(dark.themeOk, dark.refOk, 'Dark: .vlm-seg var(--ok) tracks dark --ok');
      assert.equal(dark.themeCur, dark.refAccent, 'Dark: .vlm-seg currentColor tracks dark --accent');

      // Contrast on bright --marker box in dark mode
      const markerBgRgb = parseRgb(dark.bgMarker);
      const markerBoxCr = contrastRatio(parseRgb(dark.markerBoxColor), markerBgRgb);
      const markerSegCr = contrastRatio(parseRgb(dark.markerSegColor), markerBgRgb);
      assert.equal(dark.markerBoxGuarded, 'var(--marker-ink)', 'Dark: .vlm-box on --marker guarded to var(--marker-ink)');
      assert.equal(dark.markerSegGuarded, 'var(--marker-ink)', 'Dark: explicit-colored .vlm-seg on --marker guarded to var(--marker-ink)');
      assert.ok(markerBoxCr >= 4.5, `Dark marker .vlm-box CR ${markerBoxCr.toFixed(2)} >= 4.5`);
      assert.ok(markerSegCr >= 4.5, `Dark marker .vlm-seg CR ${markerSegCr.toFixed(2)} >= 4.5`);

      // 3. Switch back to light mode -> lossless restoration
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      await sleep(120);
      const restored = await ev(readState);
      assert.equal(restored.markerBoxGuarded, null, 'Light restore removes guard from .vlm-box');
      assert.equal(restored.markerSegGuarded, null, 'Light restore removes guard from .vlm-seg');
      assert.match(restored.markerSegInlineColor, /var\(--accent\)/, 'Light restore restores original var(--accent) on .vlm-seg');

      // 4. Inline data-step on child <tspan> inside mixed math line
      const stepRes = await ev(`(() => {
        const st = document.querySelectorAll('.qa')[1].querySelector('.st.layer');
        const fo = st.querySelector('foreignObject.vlm-fo.step-mixed');
        const segs = [...fo.querySelectorAll('.vlm-seg')];
        const step2Seg = fo.querySelector('.vlm-seg.step2-seg');
        const s1FoOff = fo.classList.contains('st-off');
        const s1PrefixOff = segs[0].classList.contains('st-off');
        const s1Step2Off = step2Seg.classList.contains('st-off');
        const s1DataStep = step2Seg.getAttribute('data-step');
        const s1Display = step2Seg.style.display;
        st.querySelector('[data-stmove="1"]').click();
        const s2Step2Off = step2Seg.classList.contains('st-off');
        return { s1FoOff, s1PrefixOff, s1Step2Off, s1DataStep, s1Display, s2Step2Off };
      })()`);

      assert.equal(stepRes.s1FoOff, false, 'Whole foreignObject stays visible on step 1');
      assert.equal(stepRes.s1PrefixOff, false, 'Prefix segment stays visible on step 1');
      assert.equal(stepRes.s1Step2Off, true, 'data-step="2" inline segment starts hidden on step 1');
      assert.equal(stepRes.s1DataStep, '2', 'data-step attribute mapped to inline .vlm-seg');
      assert.equal(stepRes.s1Display, 'inline-block', 'data-anim inline segment uses inline-block for transforms');
      assert.equal(stepRes.s2Step2Off, false, 'data-step="2" inline segment becomes visible on step 2');
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Nested tspan leading Text nodes preserve outer styles without throwing TypeError or aborting subsequent SVGs in enhanceDrawingsBatch', { skip: !CHROME }, async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-math-nested-tspan-'));
  try {
    const qas = [
      {
        id: 'qa-nested-tspan-1',
        at: 'Thu 2026-01-01 8:00 AM CST (UTC+08:00)',
        q: '嵌套 tspan 前导文本与外层样式保留回归',
        blocks: [
          {
            t: 'view',
            kind: 'draw',
            title: '含嵌套 tspan 公式的图',
            alt: '外层带样式与前导文本、内层带显式坐标的公式 tspan',
            svg: `<svg viewBox="0 0 640 260">
              <rect x="16" y="16" width="608" height="228" rx="10" style="fill:var(--sheet);stroke:var(--rule)"/>
              <text class="nested-leading" x="40" y="64" font-size="16">
                <tspan id="outer-lead" class="outer-styled" style="fill:var(--accent)" font-weight="bold" dx="4" dy="2">前导说明：<tspan x="40" y="102">$E = mc^2$</tspan></tspan>
              </text>
              <text class="nested-after-math" x="40" y="150" font-size="15">
                <tspan x="40" y="150">$a^2 + b^2 = c^2$</tspan>
                <tspan id="outer-post" class="post-styled" style="fill:var(--ok)" font-weight="bold" x="40" y="192" dx="3" dy="1"><tspan class="post-head">后续段</tspan> <tspan class="post-mid">中段</tspan> 尾部说明：<tspan x="40" y="226">$x + y = z$</tspan></tspan>
              </text>
            </svg>`,
          },
          {
            t: 'view',
            kind: 'draw',
            title: '同批次第二张常规公式图',
            alt: '验证同批次后续 SVG 仍正常完成 KaTeX 渲染',
            svg: `<svg viewBox="0 0 640 140">
              <rect x="16" y="16" width="608" height="108" rx="10" style="fill:var(--sheet);stroke:var(--rule)"/>
              <text class="second-svg-math" x="320" y="76" text-anchor="middle" font-size="18">$F = ma$</text>
            </svg>`,
          },
        ],
      },
    ];
    const file = buildHtml(tmpRoot, qas);
    // Inject early error collector so any uncaught TypeError during initial enhanceDrawingsBatch is captured
    const rawHtml = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(
      file,
      rawHtml.replace(
        '<script>',
        '<script>window.__vlPageErrors = []; window.addEventListener("error", (e) => window.__vlPageErrors.push(String(e.message || e.error || e)));</script>\n<script>',
      ),
    );

    await withCdpPage(pathToFileURL(file).href, { width: 1280, height: 900 }, async ({ ev }) => {
      const res = await ev(`(() => {
        const svgs = [...document.querySelectorAll('.dw > svg')];
        const svg1 = svgs[0];
        const svg2 = svgs[1];

        const leadText = svg1.querySelector('text.nested-leading');
        const leadTspan = leadText && leadText.querySelector('tspan.outer-styled');
        const leadFo = svg1.querySelector('foreignObject.vlm-fo.nested-leading');

        const postTexts = [...svg1.querySelectorAll('text.nested-after-math')];
        const postTspans = postTexts.flatMap((el) => [...el.querySelectorAll('tspan.post-styled')]);
        const postFos = [...svg1.querySelectorAll('foreignObject.vlm-fo.nested-after-math')];

        const secondFo = svg2 && svg2.querySelector('foreignObject.vlm-fo.second-svg-math');

        const refAccent = (() => {
          const tmp = document.createElementNS('http://www.w3.org/2000/svg', 'text');
          tmp.setAttribute('style', 'fill:var(--accent)');
          svg1.appendChild(tmp);
          const c = getComputedStyle(tmp).fill;
          tmp.remove();
          return c;
        })();

        // Also invoke enhanceDrawingsBatch directly on a fresh pair of SVGs to guarantee zero TypeError
        const host = document.createElement('div');
        host.style.cssText = 'position:fixed;left:-9999px;top:0;width:640px';
        host.innerHTML = \`
          <svg class="direct-svg-1" viewBox="0 0 600 160">
            <text class="direct-nested" x="30" y="50" font-size="16"><tspan id="dup-id" class="direct-outer" style="fill:var(--accent)" font-weight="bold" dx="6" dy="4">标签：<tspan x="30" y="96">$E = mc^2$</tspan></tspan></text>
          </svg>
          <svg class="direct-svg-2" viewBox="0 0 600 120">
            <text class="direct-second" x="300" y="60" text-anchor="middle" font-size="16">$F = ma$</text>
          </svg>
        \`;
        document.body.appendChild(host);
        let directError = null;
        try {
          window.VLSvg.enhanceDrawingsBatch([...host.querySelectorAll('svg')]);
        } catch (err) {
          directError = String(err && err.stack ? err.stack : err);
        }
        const directOuter = host.querySelector('.direct-svg-1 text.direct-nested tspan.direct-outer');
        const directFo1 = host.querySelector('.direct-svg-1 foreignObject.vlm-fo .katex');
        const directFo2 = host.querySelector('.direct-svg-2 foreignObject.vlm-fo .katex');
        const directResult = {
          directError,
          outerText: directOuter ? directOuter.textContent : null,
          outerHasId: directOuter ? directOuter.hasAttribute('id') : null,
          outerHasDx: directOuter ? directOuter.hasAttribute('dx') : null,
          outerHasDy: directOuter ? directOuter.hasAttribute('dy') : null,
          outerX: directOuter ? directOuter.getAttribute('x') : null,
          outerY: directOuter ? directOuter.getAttribute('y') : null,
          outerFontWeight: directOuter ? getComputedStyle(directOuter).fontWeight : null,
          outerFill: directOuter ? getComputedStyle(directOuter).fill : null,
          hasFo1Katex: !!directFo1,
          hasFo2Katex: !!directFo2,
        };
        host.remove();

        return {
          pageErrors: window.__vlPageErrors || [],
          svgCount: svgs.length,
          refAccent,
          leadTextExists: !!leadText,
          leadTspanText: leadTspan ? leadTspan.textContent : null,
          leadTspanClass: leadTspan ? leadTspan.getAttribute('class') : null,
          leadTspanStyle: leadTspan ? leadTspan.getAttribute('style') : null,
          leadTspanFill: leadTspan ? getComputedStyle(leadTspan).fill : null,
          leadTspanFontWeight: leadTspan ? getComputedStyle(leadTspan).fontWeight : null,
          leadTspanHasId: leadTspan ? leadTspan.hasAttribute('id') : null,
          leadTspanHasDx: leadTspan ? leadTspan.hasAttribute('dx') : null,
          leadTspanHasDy: leadTspan ? leadTspan.hasAttribute('dy') : null,
          leadFoHasKatex: Boolean(leadFo && leadFo.querySelector('.katex')),
          postTextCount: postTexts.length,
          postTspanTexts: postTspans.map((el) => el.textContent),
          postTspanAnyHasId: postTspans.some((el) => el.hasAttribute('id')),
          postTspanAnyHasDx: postTspans.some((el) => el.hasAttribute('dx')),
          postTspanAnyHasDy: postTspans.some((el) => el.hasAttribute('dy')),
          postFoKatexCount: postFos.filter((fo) => fo.querySelector('.katex')).length,
          secondFoHasKatex: Boolean(secondFo && secondFo.querySelector('.katex')),
          secondSvgHasRawDollar: Boolean(svg2 && [...svg2.querySelectorAll('text')].some((el) => el.textContent.includes('$'))),
          directResult,
        };
      })()`);

      assert.deepEqual(res.pageErrors, [], 'Page load enhanceDrawingsBatch must not throw uncaught errors');
      assert.equal(res.svgCount, 2, 'Both SVGs should be mounted');
      assert.equal(res.leadTextExists, true, 'Original <text> hosting leading non-math chunk must remain');
      assert.equal(res.leadTspanText, '前导说明：', 'Leading text inside nested tspan must be preserved');
      assert.equal(res.leadTspanClass, 'outer-styled', 'Outer tspan class must be preserved');
      assert.match(res.leadTspanStyle || '', /var\(--accent\)/, 'Outer tspan inline style must be preserved');
      assert.equal(res.leadTspanFill, res.refAccent, 'Outer tspan computed fill must match --accent');
      assert.equal(res.leadTspanFontWeight, '700', 'Outer tspan font-weight must be preserved');
      assert.equal(res.leadTspanHasId, false, 'Cloned outer tspan must not retain duplicate id');
      assert.equal(res.leadTspanHasDx, false, 'Starter cloned outer tspan must clear dx');
      assert.equal(res.leadTspanHasDy, false, 'Starter cloned outer tspan must clear dy');
      assert.equal(res.leadFoHasKatex, true, 'Inner nested tspan formula must render as KaTeX foreignObject');

      assert.equal(res.postTextCount, 1, 'Post-math non-formula chunk should be hosted in a cloned sibling <text>');
      assert.ok(res.postTspanTexts.some((txt) => txt.includes('尾部说明：')), 'Post-math nested tspan text must be preserved');
      assert.equal(res.postTspanAnyHasId, false, 'Post-math cloned tspans must not retain id');
      assert.equal(res.postTspanAnyHasDx, false, 'Post-math cloned tspans must clear dx');
      assert.equal(res.postTspanAnyHasDy, false, 'Post-math cloned tspans must clear dy');
      assert.equal(res.postFoKatexCount, 2, 'Both formulas in nested-after-math text must render as KaTeX');

      assert.equal(res.secondFoHasKatex, true, 'Second SVG $F = ma$ in the same batch must render as KaTeX foreignObject');
      assert.equal(res.secondSvgHasRawDollar, false, 'Second SVG must not have unrendered raw $ text');

      assert.equal(res.directResult.directError, null, 'Direct enhanceDrawingsBatch call must not throw');
      assert.equal(res.directResult.outerText, '标签：');
      assert.equal(res.directResult.outerHasId, false);
      assert.equal(res.directResult.outerHasDx, false);
      assert.equal(res.directResult.outerHasDy, false);
      assert.equal(res.directResult.outerX, '36', 'Starter cloned tspan x should reflect original x + dx (30 + 6)');
      assert.equal(res.directResult.outerY, '54', 'Starter cloned tspan y should reflect original y + dy (50 + 4)');
      assert.equal(res.directResult.outerFontWeight, '700');
      assert.equal(res.directResult.outerFill, res.refAccent);
      assert.equal(res.directResult.hasFo1Katex, true);
      assert.equal(res.directResult.hasFo2Katex, true);
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
