// 回归与性能测试：增量段落提交 splitStableMarkdown、KaTeX LRU 缓存、fold 展开状态保留与异步贴底滚动。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TEMPLATE_PATH = path.join(ROOT, 'template.html');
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

function sliceFunctionFromTemplate(html, marker) {
  const idx = html.indexOf(marker);
  assert(idx >= 0, `Marker not found in template.html: ${marker}`);
  let brace = 0;
  let end = -1;
  for (let i = html.indexOf('{', idx); i < html.length; i++) {
    if (html[i] === '{') brace++;
    else if (html[i] === '}') {
      brace--;
      if (brace === 0) { end = i + 1; break; }
    }
  }
  assert(end > idx, `Could not find end of ${marker}`);
  return html.slice(idx, end);
}

function loadSplitStableMarkdown() {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const fnSrc = sliceFunctionFromTemplate(html, 'function splitStableMarkdown(src)');
  const ctx = vm.createContext({});
  vm.runInContext(fnSrc, ctx);
  return (s) => {
    const r = ctx.splitStableMarkdown(s);
    return { committed: r.committed, active: r.active };
  };
}

function loadVlSvgUnitContext() {
  const mathJs = fs.readFileSync(path.join(ROOT, 'vendor', 'vl-math.js'), 'utf8');
  const svgJs = fs.readFileSync(path.join(ROOT, 'vendor', 'vl-svg.js'), 'utf8');
  let katexCalls = 0;
  const katexArgs = [];
  const mathErrors = [];
  const win = {
    katex: {
      renderToString(src, opts) {
        katexCalls++;
        katexArgs.push({ src, displayMode: !!opts.displayMode });
        if (src.includes('\\badcmd')) throw new Error('Undefined control sequence \\badcmd');
        if (src === 'EMPTY_OUT') return '';
        return `<span class="katex" data-disp="${opts.displayMode ? '1' : '0'}">${src}</span>`;
      },
    },
    DOMPurify: null,
  };
  const ctx = vm.createContext({
    window: win,
    globalThis: win,
    document: { documentElement: {} },
    console: { warn() {}, error() {} },
    Map,
    Set,
    RegExp,
    Error,
    String,
    Boolean,
    Number,
    Math,
    Array,
    Object,
  });
  vm.runInContext(mathJs, ctx);
  vm.runInContext(svgJs, ctx);
  win.VLSvg.init({ onMathError: (err) => mathErrors.push(err) });
  return {
    VLSvg: win.VLSvg,
    getCalls: () => katexCalls,
    resetCalls: () => { katexCalls = 0; katexArgs.length = 0; },
    getArgs: () => katexArgs.slice(),
    getErrors: () => mathErrors.slice(),
    resetErrors: () => { mathErrors.length = 0; },
  };
}

// ---------- 1. splitStableMarkdown unit tests ----------

test('splitStableMarkdown: plain paragraphs, trailing blank lines, and leading blank lines', () => {
  const split = loadSplitStableMarkdown();

  assert.deepEqual(split(''), { committed: '', active: '' });
  assert.deepEqual(split('Single paragraph without break'), {
    committed: '',
    active: 'Single paragraph without break',
  });
  // Trailing blank line without following content does not prematurely commit
  assert.deepEqual(split('Para 1\n\n'), {
    committed: '',
    active: 'Para 1\n\n',
  });
  // Once a new non-blank line begins, previous paragraph commits cleanly
  assert.deepEqual(split('Para 1\n\nPara 2'), {
    committed: 'Para 1\n\n',
    active: 'Para 2',
  });
  // Multiple paragraphs commit all except the active last paragraph
  assert.deepEqual(split('Para 1\n\nPara 2\n\nPara 3 typing'), {
    committed: 'Para 1\n\nPara 2\n\n',
    active: 'Para 3 typing',
  });
  // Leading blank lines are never committed alone
  assert.deepEqual(split('\n\nPara 1'), {
    committed: '',
    active: '\n\nPara 1',
  });
  assert.deepEqual(split('\n\nPara 1\n\nPara 2'), {
    committed: '\n\nPara 1\n\n',
    active: 'Para 2',
  });
  // CRLF line endings preserve exact concatenation
  const crlf = 'Para 1\r\n\r\nPara 2';
  const r = split(crlf);
  assert.equal(r.committed + r.active, crlf);
  assert.equal(r.committed, 'Para 1\r\n\r\n');
  assert.equal(r.active, 'Para 2');
});

test('splitStableMarkdown: nested & loose lists and blockquotes stay intact until terminated', () => {
  const split = loadSplitStableMarkdown();

  // Loose unordered list stays in active while list continues
  const looseList = '- item 1\n\n- item 2\n\n  continuation para';
  assert.deepEqual(split(looseList), { committed: '', active: looseList });

  // Loose list commits once a non-list, non-indented paragraph begins
  const listThenPara = '- item 1\n\n  - nested 1\n\n- item 2\n\nAfter list';
  assert.deepEqual(split(listThenPara), {
    committed: '- item 1\n\n  - nested 1\n\n- item 2\n\n',
    active: 'After list',
  });

  // Ordered list continuity
  const orderedList = '1. First\n\n2. Second\n\n   indented detail';
  assert.deepEqual(split(orderedList), { committed: '', active: orderedList });
  const orderedThenPara = '1. First\n\n2. Second\n\nSummary paragraph';
  assert.deepEqual(split(orderedThenPara), {
    committed: '1. First\n\n2. Second\n\n',
    active: 'Summary paragraph',
  });

  // Blockquote continuity
  const quoteCont = '> line 1\n>\n> line 2\n\n> line 3';
  assert.deepEqual(split(quoteCont), { committed: '', active: quoteCont });
  const quoteThenPara = '> line 1\n\n> line 2\n\nNormal text';
  assert.deepEqual(split(quoteThenPara), {
    committed: '> line 1\n\n> line 2\n\n',
    active: 'Normal text',
  });

  // Horizontal rule is NOT a list marker, so it commits cleanly
  const hrThenPara = '---\n\nNext paragraph';
  assert.deepEqual(split(hrThenPara), {
    committed: '---\n\n',
    active: 'Next paragraph',
  });
});

test('splitStableMarkdown: fenced code blocks (backticks & tildes, varying lengths)', () => {
  const split = loadSplitStableMarkdown();

  // Unclosed backtick fence with blank lines stays in active; prior para commits
  const unclosedTick = 'Intro\n\n```js\nconst a = 1;\n\nconst b = 2;';
  assert.deepEqual(split(unclosedTick), {
    committed: 'Intro\n\n',
    active: '```js\nconst a = 1;\n\nconst b = 2;',
  });

  // 4-backtick fence is NOT closed by 3 backticks inside
  const fourTickUnclosed = 'Intro\n\n````md\n```\ncode\n```\n\nstill inside';
  assert.deepEqual(split(fourTickUnclosed), {
    committed: 'Intro\n\n',
    active: '````md\n```\ncode\n```\n\nstill inside',
  });

  // 4-backtick fence closed by 4+ backticks commits once next para arrives
  const fourTickClosed = 'Intro\n\n````md\n```\ncode\n```\n````\n\nAfter fence';
  assert.deepEqual(split(fourTickClosed), {
    committed: 'Intro\n\n````md\n```\ncode\n```\n````\n\n',
    active: 'After fence',
  });

  // Tilde fence with blank lines
  const unclosedTilde = 'Intro\n\n~~~~python\ndef f():\n\n    return 1\n~~~\n\nstill in tilde';
  assert.deepEqual(split(unclosedTilde), {
    committed: 'Intro\n\n',
    active: '~~~~python\ndef f():\n\n    return 1\n~~~\n\nstill in tilde',
  });
  const closedTilde = 'Intro\n\n~~~~python\ndef f():\n\n    return 1\n~~~~\n\nDone';
  assert.deepEqual(split(closedTilde), {
    committed: 'Intro\n\n~~~~python\ndef f():\n\n    return 1\n~~~~\n\n',
    active: 'Done',
  });

  // Backtick in info string does not open a fenced code block (CommonMark)
  const inlineTicks = '```not a fence``` text\n\nNext para';
  assert.deepEqual(split(inlineTicks), {
    committed: '```not a fence``` text\n\n',
    active: 'Next para',
  });
});

test('splitStableMarkdown: multi-line $$...$$ and \\[...\\] display math and tables', () => {
  const split = loadSplitStableMarkdown();

  // Unclosed $$...$$ with internal blank line stays in active
  const unclosedDollar = 'Intro\n\n$$\nE = mc^2\n\n+ p^2 c^2';
  assert.deepEqual(split(unclosedDollar), {
    committed: 'Intro\n\n',
    active: '$$\nE = mc^2\n\n+ p^2 c^2',
  });

  // Closed $$...$$ commits once next para arrives
  const closedDollar = 'Intro\n\n$$\nE = mc^2\n\n+ p^2 c^2\n$$\n\nNext para';
  assert.deepEqual(split(closedDollar), {
    committed: 'Intro\n\n$$\nE = mc^2\n\n+ p^2 c^2\n$$\n\n',
    active: 'Next para',
  });

  // Unclosed \[...\] with internal blank line stays in active
  const unclosedBracket = 'Intro\n\n\\[\n\\int_0^1 x^2 dx\n\n= \\frac{1}{3}';
  assert.deepEqual(split(unclosedBracket), {
    committed: 'Intro\n\n',
    active: '\\[\n\\int_0^1 x^2 dx\n\n= \\frac{1}{3}',
  });

  // Closed \[...\] commits once next para arrives
  const closedBracket = 'Intro\n\n\\[\n\\int_0^1 x^2 dx\n\n= \\frac{1}{3}\n\\]\n\nAfter math';
  assert.deepEqual(split(closedBracket), {
    committed: 'Intro\n\n\\[\n\\int_0^1 x^2 dx\n\n= \\frac{1}{3}\n\\]\n\n',
    active: 'After math',
  });

  // Inline code spans containing $$ or \[ and escaped \$$ do not falsely open math
  const codeAndEscaped = 'Use `$$` and `\\[` or \\$$ literally.\n\nNext para';
  assert.deepEqual(split(codeAndEscaped), {
    committed: 'Use `$$` and `\\[` or \\$$ literally.\n\n',
    active: 'Next para',
  });

  // GFM table stays whole while active, commits after blank line + next para
  const activeTable = '| A | B |\n|---|---|\n| 1 | 2 |';
  assert.deepEqual(split(activeTable), { committed: '', active: activeTable });
  const closedTable = '| A | B |\n|---|---|\n| 1 | 2 |\n\nConclusion';
  assert.deepEqual(split(closedTable), {
    committed: '| A | B |\n|---|---|\n| 1 | 2 |\n\n',
    active: 'Conclusion',
  });
});

test('splitStableMarkdown: streaming prefix monotonicity and incremental slicing equivalence', () => {
  const split = loadSplitStableMarkdown();
  const doc = [
    '第一段含行内公式 $E = mc^2$。',
    '',
    '```python',
    'def area(r):',
    '',
    '    return 3.14 * r * r',
    '```',
    '',
    '$$',
    '\\sum_{i=1}^n i = \\frac{n(n+1)}{2}',
    '',
    '$$',
    '',
    '- 列表项 1',
    '',
    '- 列表项 2',
    '',
    '| 列1 | 列2 |',
    '|---|---|',
    '| $x$ | $y$ |',
    '',
    '最后一段结论。',
  ].join('\n');

  let prevCommitted = '';
  for (let i = 1; i <= doc.length; i += 3) {
    const slice = doc.slice(0, i);
    const full = split(slice);
    assert.equal(full.committed + full.active, slice, `Exact split invariant failed at len=${i}`);
    assert.equal(full.committed.startsWith(prevCommitted), true, `Committed prefix must grow monotonically at len=${i}`);
    // Incremental slicing from prevCommitted must match full split!
    const inc = split(slice.slice(prevCommitted.length));
    assert.equal(prevCommitted + inc.committed, full.committed, `Incremental committed mismatch at len=${i}`);
    assert.equal(inc.active, full.active, `Incremental active mismatch at len=${i}`);
    prevCommitted = full.committed;
  }

  // Simulated repair() rollback: string no longer starts with prevCommitted
  const rolledBack = '第一段改写\n\n新尾部';
  assert.equal(rolledBack.startsWith(prevCommitted), false);
  assert.deepEqual(split(rolledBack), { committed: '第一段改写\n\n', active: '新尾部' });
});

// ---------- 2. vendor/vl-svg.js renderKatex LRU cache unit tests ----------

test('vendor/vl-svg.js renderKatex LRU: cache hit, capacity eviction, displayMode isolation, and error non-caching', () => {
  const { VLSvg, getCalls, resetCalls, getErrors, resetErrors } = loadVlSvgUnitContext();
  VLSvg.clearKatexCache();
  assert.equal(VLSvg.KATEX_CACHE_LIMIT, 512);
  assert.equal(VLSvg.getKatexCacheSize(), 0);

  // 1. Cache hit & normalization
  const h1 = VLSvg.renderKatex('  x^2 + y^2  ', { displayMode: false });
  const h2 = VLSvg.renderKatex('x^2 + y^2', { displayMode: false });
  assert.equal(h1, h2);
  assert.equal(getCalls(), 1, 'Second identical call must hit LRU cache');
  assert.equal(VLSvg.getKatexCacheSize(), 1);

  // 2. Inline vs display mode key isolation
  const hDisp = VLSvg.renderKatex('x^2 + y^2', { displayMode: true });
  assert.notEqual(hDisp, h1);
  assert.equal(getCalls(), 2, 'displayMode=true must use distinct cache key');
  assert.equal(VLSvg.getKatexCacheSize(), 2);

  // Display environment forces effectiveDisplay=true and shares display cache key
  const envTex = '\\begin{align}a &= b\\end{align}';
  const hEnv1 = VLSvg.renderKatex(envTex, { displayMode: false });
  const hEnv2 = VLSvg.renderKatex(envTex, { displayMode: true });
  assert.equal(hEnv1, hEnv2);
  assert.equal(getCalls(), 3, 'Display environment must share effectiveDisplay=true cache entry');

  // 3. Invalid formula is NOT cached and still invokes onMathError + math-fallback
  resetCalls();
  resetErrors();
  const bad1 = VLSvg.renderKatex('\\badcmd{1}', { displayMode: false, context: 'unit' });
  const bad2 = VLSvg.renderKatex('\\badcmd{1}', { displayMode: false, context: 'unit' });
  assert.equal(bad1, null);
  assert.equal(bad2, null);
  assert.equal(getCalls(), 2, 'Failed KaTeX render must never be cached');
  assert.equal(getErrors().length, 2, 'onMathError must fire on every failed render');
  const out = VLSvg.mathOut('Test $\\badcmd{1}$ end');
  assert.equal(out.box.length, 1);
  assert.match(out.box[0], /^<code class="math-fallback">.*\\badcmd\{1\}.*<\/code>$/);

  // Empty render output is not cached
  const sizeBeforeEmpty = VLSvg.getKatexCacheSize();
  assert.equal(VLSvg.renderKatex('EMPTY_OUT'), '');
  assert.equal(VLSvg.getKatexCacheSize(), sizeBeforeEmpty, 'Empty string output must not be cached');

  // 4. Capacity limit (512) & LRU eviction order
  VLSvg.clearKatexCache();
  resetCalls();
  for (let i = 0; i < 512; i++) {
    VLSvg.renderKatex(`x_{${i}}`, { displayMode: false });
  }
  assert.equal(VLSvg.getKatexCacheSize(), 512);
  assert.equal(getCalls(), 512);

  // Touch x_{0} so it becomes most-recently-used; x_{1} becomes least-recently-used
  VLSvg.renderKatex('x_{0}', { displayMode: false });
  assert.equal(getCalls(), 512, 'Touching x_{0} must be a cache hit');

  // Insert 513th formula -> must evict x_{1}, keep x_{0}
  VLSvg.renderKatex('x_{512}', { displayMode: false });
  assert.equal(VLSvg.getKatexCacheSize(), 512, 'Cache size must stay bounded at 512');
  assert.equal(getCalls(), 513);

  VLSvg.renderKatex('x_{0}', { displayMode: false });
  assert.equal(getCalls(), 513, 'x_{0} must still be cached after LRU refresh');

  VLSvg.renderKatex('x_{1}', { displayMode: false });
  assert.equal(getCalls(), 514, 'x_{1} must have been evicted as LRU');
});

// ---------- 3 & 4. Headless Chrome integration & 30-paragraph streaming benchmark ----------

async function withMockServerAndChrome(mockAgentScript, fn) {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-inc-md-bench-'));
  const HOME = path.join(TMP, 'home');
  const BIN = path.join(TMP, 'bin');
  const CHROME_PROF = path.join(TMP, 'chrome-prof');
  const SLUG = 'inc-md-topic';
  const TOPIC_DIR = path.join(HOME, SLUG);
  fs.mkdirSync(path.join(TOPIC_DIR, 'data', 'qa'), { recursive: true });
  fs.mkdirSync(BIN, { recursive: true });
  fs.mkdirSync(CHROME_PROF, { recursive: true });

  fs.writeFileSync(path.join(TOPIC_DIR, 'topic.json'), JSON.stringify({
    title: '增量段落提交与 KaTeX LRU 测试',
    created: '2026-12-29T00:00:00Z',
    outline: '验证长公式流式渲染的 DOM 稳定性、折叠块展开保留与性能收益。',
  }));

  const PORT = await getFreePort();
  const BASE = `http://127.0.0.1:${PORT}`;
  fs.writeFileSync(path.join(BIN, 'claude'), mockAgentScript, { mode: 0o755 });

  const server = spawn(process.execPath, [path.join(ROOT, 'serve.mjs'), 'run'], {
    env: {
      ...process.env,
      VIBE_LEARNING_HOME: HOME,
      VIBE_LEARNING_PORT: String(PORT),
      VIBE_LEARNING_AGENT: 'claude',
      PATH: `${BIN}:${process.env.PATH || ''}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let chromeProc = null;
  let ws = null;
  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(`${BASE}/__vl`)).ok) break; } catch {}
      await sleep(100);
    }

    const CDP_PORT = await getFreePort();
    chromeProc = spawn(CHROME, [
      '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${CHROME_PROF}`,
      '--window-size=1280,900',
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    let wsUrl = null;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`, { signal: AbortSignal.timeout(2000) });
        if (res.ok) {
          const tabs = await res.json();
          const page = Array.isArray(tabs) ? tabs.find((t) => t && t.type === 'page' && t.webSocketDebuggerUrl) : null;
          if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
        }
      } catch {}
      await sleep(150);
    }
    if (!wsUrl) throw new Error('Timed out waiting for Chrome CDP');

    ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let cid = 0;
    const pend = new Map();
    ws.addEventListener('message', (m) => {
      const o = JSON.parse(m.data);
      if (o.id && pend.has(o.id)) { pend.get(o.id)(o.result); pend.delete(o.id); }
    });
    const send = (method, params = {}) => new Promise((r) => {
      const id = ++cid;
      pend.set(id, r);
      ws.send(JSON.stringify({ id, method, params }));
    });
    const ev = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r?.exceptionDetails) throw new Error('Browser error: ' + JSON.stringify(r.exceptionDetails));
      return r?.result?.value;
    };

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Page.navigate', { url: `${BASE}/${SLUG}/` });

    for (let i = 0; i < 40; i++) {
      await sleep(100);
      const ready = await ev(`(() => {
        try { localStorage.setItem('vl-tour-learn', '1'); localStorage.setItem('vl-tour-home', '1'); } catch {}
        const inp = document.getElementById('ask-input');
        const btn = document.getElementById('btn-send');
        return !!(document.readyState === 'complete' && inp && btn && !btn.disabled && window.DOMPurify && window.VLSvg && window.katex);
      })()`);
      if (ready) break;
    }

    await fn({ BASE, SLUG, send, ev });
  } finally {
    try { ws?.close(); } catch {}
    try { chromeProc?.kill('SIGKILL'); } catch {}
    try { server.kill('SIGTERM'); } catch {}
    await sleep(150);
    try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); } catch {}
  }
}

function build30ParagraphMathMarkdown() {
  const paras = [];
  for (let i = 1; i <= 30; i++) {
    paras.push(
      `### 第 ${i} 步推导：能量与动量关系\n` +
      `考虑第 ${i} 个自由度 $q_{${i}}(t)$ 与共轭动量 $p_{${i}} = m_{${i}} \\dot{q}_{${i}}$，` +
      `其哈密顿量贡献为 $H_{${i}} = \\frac{p_{${i}}^2}{2 m_{${i}}} + \\frac{1}{2} k_{${i}} q_{${i}}^2$，` +
      `并满足正则方程 $\\dot{q}_{${i}} = \\frac{\\partial H_{${i}}}{\\partial p_{${i}}}$ 与 ` +
      `$\\dot{p}_{${i}} = -\\frac{\\partial H_{${i}}}{\\partial q_{${i}}}$。\n` +
      `$$\\mathcal{L}_{${i}} = \\int_{0}^{T_{${i}}} \\left(\\frac{1}{2} m_{${i}} \\dot{q}_{${i}}^2 - V_{${i}}(q_{${i}})\\right) dt$$`
    );
  }
  return paras.join('\n\n');
}

test('headless Chrome: DOM identity stability for text & fold tails, fold open preservation, scroll-up respect, and 30-paragraph formula benchmark', async (t) => {
  if (!CHROME) { t.skip('Headless Chrome not found'); return; }

  const benchMd = build30ParagraphMathMarkdown();
  const benchBlock = JSON.stringify({ t: 'text', md: benchMd }) + '\n';

  const domTestText = JSON.stringify({
    t: 'text',
    md: [
      '第一段稳定内容，包含行内公式 $\\alpha_1 + \\beta_1 = \\gamma_1$。',
      '',
      '第二段稳定内容，包含公式 $\\int_0^1 x^2 dx = \\frac{1}{3}$。',
      '',
      '第三段正在流式输出的活跃段落，用来检查已提交节点保持引用不变且光标落在最后一段。'.repeat(2),
    ].join('\n'),
  }) + '\n';

  const domTestFold = JSON.stringify({
    t: 'fold',
    kind: 'quiz',
    title: '参考答案与分步解析',
    md: [
      '（1）第一段解析：代入 $E = mc^2$ 化简。',
      '',
      '（2）第二段解析：得到 $\\Delta x \\cdot \\Delta p \\ge \\frac{\\hbar}{2}$。',
      '',
      '（3）第三段正在流式输出的折叠内容，用来确认用户展开折叠块后 open 属性不会被重置。'.repeat(2),
    ].join('\n'),
  }) + '\n';

  const mockClaude = `#!${process.execPath}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const delta = (t) => emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } });

const BENCH_BLOCK = ${JSON.stringify(benchBlock)};
const DOM_TEXT = ${JSON.stringify(domTestText)};
const DOM_FOLD = ${JSON.stringify(domTestFold)};

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', async () => {
  if (prompt.includes('BENCH_30_PARA')) {
    const chunkSize = 40;
    for (let i = 0; i < BENCH_BLOCK.length; i += chunkSize) {
      delta(BENCH_BLOCK.slice(i, i + chunkSize));
      await sleep(16);
    }
    await sleep(120);
    emit({ type: 'result', subtype: 'success', is_error: false, result: BENCH_BLOCK });
    return;
  }
  // DOM_IDENTITY_TEST: stream text block slowly, then fold block slowly
  const split1 = DOM_TEXT.indexOf('第三段正在流式输出');
  delta(DOM_TEXT.slice(0, split1 + 12));
  await sleep(150);
  for (let i = split1 + 12; i < DOM_TEXT.length; i += 8) {
    delta(DOM_TEXT.slice(i, i + 8));
    await sleep(70);
  }
  await sleep(150);
  const fSplit = DOM_FOLD.indexOf('（3）第三段');
  delta(DOM_FOLD.slice(0, fSplit + 10));
  await sleep(250);
  for (let i = fSplit + 10; i < DOM_FOLD.length; i += 8) {
    delta(DOM_FOLD.slice(i, i + 8));
    await sleep(70);
  }
  await sleep(150);
  emit({ type: 'result', subtype: 'success', is_error: false, result: DOM_TEXT + DOM_FOLD });
});
`;

  await withMockServerAndChrome(mockClaude, async ({ BASE, SLUG, send, ev }) => {
    const waitServerIdle = async () => {
      for (let i = 0; i < 60; i++) {
        const rev = await (await fetch(`${BASE}/${SLUG}/api/rev`)).json();
        const enabled = await ev(`!document.getElementById('btn-send').disabled`);
        if (enabled && !rev.live && !(rev.lives && rev.lives.length)) break;
        await sleep(50);
      }
    };

    // --- Part A: DOM identity stability for text & fold tails + fold open preservation ---
    await ev(`(() => {
      const inp = document.getElementById('ask-input');
      inp.value = 'DOM_IDENTITY_TEST 验证增量节点引用与折叠块状态';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btn-send').click();
    })()`);

    // Wait until text tail has at least 3 child elements (2 committed paragraphs + 1 active)
    let textReady = false;
    for (let i = 0; i < 50; i++) {
      await sleep(50);
      textReady = await ev(`(() => {
        const box = document.querySelector('[data-pend] > .pend-tail > .a-text.typing');
        return !!(box && box.children.length >= 3);
      })()`);
      if (textReady) break;
    }
    assert.equal(textReady, true, 'Expected streaming text tail with committed + active paragraphs');

    // Capture references to container and first 2 committed paragraphs
    const textSnap1 = await ev(`(() => {
      const box = document.querySelector('[data-pend] > .pend-tail > .a-text.typing');
      window.__TEXT_CONTAINER = box;
      window.__TEXT_COMMITTED = [box.children[0], box.children[1]];
      const last = box.lastElementChild;
      const afterStyle = getComputedStyle(last, '::after');
      return {
        childCount: box.children.length,
        lastLen: last.textContent.length,
        cursorAnim: afterStyle.animationName || '',
        cursorWidth: parseFloat(afterStyle.width) || 0,
      };
    })()`);
    assert(textSnap1.cursorWidth > 0, `Blinking cursor ::after must be active on last child, got ${JSON.stringify(textSnap1)}`);

    // Wait for more chunks to arrive in the active paragraph and re-check DOM node identity
    await sleep(450);
    const textSnap2 = await ev(`(() => {
      const box = document.querySelector('[data-pend] > .pend-tail > .a-text.typing');
      if (!box) return { stillTextTail: false };
      return {
        stillTextTail: true,
        sameContainer: box === window.__TEXT_CONTAINER,
        sameFirst: box.children[0] === window.__TEXT_COMMITTED[0],
        sameSecond: box.children[1] === window.__TEXT_COMMITTED[1],
        lastLen: box.lastElementChild.textContent.length,
      };
    })()`);
    assert.equal(textSnap2.stillTextTail, true, 'Text block should still be streaming');
    assert.equal(textSnap2.sameContainer, true, 'div.md.a-text.typing container must be reused');
    assert.equal(textSnap2.sameFirst, true, 'First committed paragraph DOM node must keep exact identity');
    assert.equal(textSnap2.sameSecond, true, 'Second committed paragraph DOM node must keep exact identity');
    assert(textSnap2.lastLen > textSnap1.lastLen, 'Active trailing paragraph should have advanced');

    // Wait for fold block to appear in .pend-tail
    let foldReady = false;
    for (let i = 0; i < 60; i++) {
      await sleep(60);
      foldReady = await ev(`(() => {
        const det = document.querySelector('[data-pend] > .pend-tail > details.fold.typing');
        const mdEl = det && det.querySelector(':scope > .md');
        return !!(det && mdEl && mdEl.children.length >= 3);
      })()`);
      if (foldReady) break;
    }
    assert.equal(foldReady, true, 'Expected streaming fold tail with committed + active paragraphs');

    // User opens the fold mid-stream; capture details & committed paragraph refs
    const foldSnap1 = await ev(`(() => {
      const det = document.querySelector('[data-pend] > .pend-tail > details.fold.typing');
      det.querySelector('summary').click();
      const mdEl = det.querySelector(':scope > .md');
      window.__FOLD_DETAILS = det;
      window.__FOLD_SUMMARY = det.querySelector('summary');
      window.__FOLD_COMMITTED = [mdEl.children[0], mdEl.children[1]];
      return {
        isOpen: det.open,
        lastLen: mdEl.lastElementChild.textContent.length,
      };
    })()`);
    assert.equal(foldSnap1.isOpen, true, 'Clicking summary should open streaming fold');

    await sleep(450);
    const foldSnap2 = await ev(`(() => {
      const det = document.querySelector('[data-pend] > .pend-tail > details.fold.typing');
      if (!det) return { stillFoldTail: false };
      const mdEl = det.querySelector(':scope > .md');
      return {
        stillFoldTail: true,
        sameDetails: det === window.__FOLD_DETAILS,
        sameSummary: det.querySelector('summary') === window.__FOLD_SUMMARY,
        stillOpen: det.open,
        sameFirst: mdEl.children[0] === window.__FOLD_COMMITTED[0],
        sameSecond: mdEl.children[1] === window.__FOLD_COMMITTED[1],
        lastLen: mdEl.lastElementChild.textContent.length,
      };
    })()`);
    assert.equal(foldSnap2.stillFoldTail, true, 'Fold block should still be streaming');
    assert.equal(foldSnap2.sameDetails, true, 'details.fold.typing container must be reused');
    assert.equal(foldSnap2.sameSummary, true, 'summary node must be reused');
    assert.equal(foldSnap2.stillOpen, true, 'User-opened fold must stay open during streaming');
    assert.equal(foldSnap2.sameFirst, true, 'First committed fold paragraph must keep exact identity');
    assert.equal(foldSnap2.sameSecond, true, 'Second committed fold paragraph must keep exact identity');
    assert(foldSnap2.lastLen > foldSnap1.lastLen, 'Active fold paragraph should have advanced');

    // Wait for Part A to settle
    for (let i = 0; i < 60; i++) {
      await sleep(80);
      const settled = await ev(`!document.querySelector('[data-pend]') && document.querySelectorAll('#main .qa[data-qa]').length === 1`);
      if (settled) break;
    }
    await waitServerIdle();

    // --- Part B: 30-paragraph formula-heavy streaming benchmark (40 chars/frame) ---
    await ev(`(() => {
      VLSvg.clearKatexCache();
      if (!window.__origKatexRender) window.__origKatexRender = window.katex.renderToString.bind(window.katex);
      if (!window.__origRaf2) window.__origRaf2 = window.requestAnimationFrame.bind(window);
      window.__mdBench = {
        katexCalls: 0,
        uniqueTex: new Set(),
        frameDurations: [],
        streamDurations: [],
        closureDurations: [],
      };
      window.katex.renderToString = function(tex, opts) {
        if (document.querySelector('[data-pend]')) {
          window.__mdBench.katexCalls++;
          window.__mdBench.uniqueTex.add((opts && opts.displayMode ? 'D:' : 'I:') + tex);
        }
        return window.__origKatexRender(tex, opts);
      };
      window.requestAnimationFrame = function(cb) {
        return window.__origRaf2((ts) => {
          const pendBefore = document.querySelector('[data-pend]');
          const doneBefore = pendBefore ? pendBefore.querySelectorAll(':scope > .pend-done > *').length : 0;
          const t0 = performance.now();
          cb(ts);
          const dt = performance.now() - t0;
          const pendAfter = document.querySelector('[data-pend]');
          if (pendBefore || pendAfter) {
            const doneAfter = pendAfter ? pendAfter.querySelectorAll(':scope > .pend-done > *').length : doneBefore;
            window.__mdBench.frameDurations.push(dt);
            if (doneAfter > doneBefore) window.__mdBench.closureDurations.push(dt);
            else window.__mdBench.streamDurations.push(dt);
          }
        });
      };
    })()`);

    await ev(`(() => {
      const inp = document.getElementById('ask-input');
      inp.value = 'BENCH_30_PARA 30段含公式流式基准测试';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('btn-send').click();
    })()`);

    // Wait mid-stream to capture screenshot and test manual scroll-up respect
    let capturedMid = false;
    let scrollUpChecked = false;
    let scrollUpRespected = false;
    for (let i = 0; i < 250; i++) {
      await sleep(60);
      const st = await ev(`(() => {
        const pend = document.querySelector('[data-pend]');
        const box = pend && pend.querySelector(':scope > .pend-tail > .a-text.typing');
        const sc = document.getElementById('stream-scroll');
        const qaCount = document.querySelectorAll('#main .qa[data-qa]').length;
        return {
          hasPend: !!pend,
          childCount: box ? box.children.length : 0,
          canScroll: sc ? (sc.scrollHeight - sc.clientHeight > 200) : false,
          settled: !pend && qaCount === 2,
        };
      })()`);
      if (st.hasPend && st.childCount >= 18 && !capturedMid) {
        const shot = await send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync('/tmp/vl-inc-md-mid.png', Buffer.from(shot.data, 'base64'));
        capturedMid = true;
      }
      if (st.hasPend && st.canScroll && !scrollUpChecked) {
        scrollUpChecked = true;
        // Scroll up to top (more than 80px away from bottom) and wait 250ms while streaming continues
        await ev(`document.getElementById('stream-scroll').scrollTop = 0`);
        await sleep(250);
        scrollUpRespected = await ev(`document.getElementById('stream-scroll').scrollTop < 40`);
      }
      if (st.settled) break;
    }

    await sleep(150);
    const settledShot = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync('/tmp/vl-inc-md-settled.png', Buffer.from(settledShot.data, 'base64'));

    const bench = await ev(`(() => {
      const qas = [...document.querySelectorAll('#main .qa[data-qa]')];
      const lastQa = qas[qas.length - 1];
      const durs = window.__mdBench.frameDurations;
      const streamDurs = window.__mdBench.streamDurations;
      const closureDurs = window.__mdBench.closureDurations;
      const totalMs = durs.reduce((a, b) => a + b, 0);
      const streamTotalMs = streamDurs.reduce((a, b) => a + b, 0);
      const maxMs = durs.length ? Math.max(...durs) : 0;
      const sortedStream = streamDurs.slice().sort((a, b) => a - b);
      const medianStreamMs = sortedStream.length ? sortedStream[Math.floor(sortedStream.length / 2)] : 0;
      const p95StreamMs = sortedStream.length ? sortedStream[Math.floor(sortedStream.length * 0.95)] : 0;
      const maxStreamMs = streamDurs.length ? Math.max(...streamDurs) : 0;
      const longTasks50 = streamDurs.filter((d) => d > 50).length;
      const longTaskRatio = streamDurs.length ? longTasks50 / streamDurs.length : 0;
      const uniqueCount = window.__mdBench.uniqueTex.size;
      const amp = uniqueCount ? window.__mdBench.katexCalls / uniqueCount : 0;
      return {
        settled: qas.length === 2 && !!lastQa,
        finalKatexCount: lastQa ? lastQa.querySelectorAll('.katex').length : 0,
        finalHeadingCount: lastQa ? lastQa.querySelectorAll('.a-text h3').length : 0,
        frameCount: durs.length,
        streamFrameCount: streamDurs.length,
        totalMs: +totalMs.toFixed(2),
        streamTotalMs: +streamTotalMs.toFixed(2),
        medianStreamMs: +medianStreamMs.toFixed(2),
        p95StreamMs: +p95StreamMs.toFixed(2),
        maxMs: +maxMs.toFixed(2),
        maxStreamMs: +maxStreamMs.toFixed(2),
        closureMs: closureDurs.map((d) => +d.toFixed(2)),
        longTasks50,
        longTaskRatio: +(longTaskRatio * 100).toFixed(2),
        katexCalls: window.__mdBench.katexCalls,
        uniqueCount,
        amp: +amp.toFixed(2),
      };
    })()`);

    console.log('[bench-30-para]', JSON.stringify(bench));
    assert.equal(bench.settled, true, '30-paragraph benchmark answer must settle');
    assert.equal(bench.finalHeadingCount, 30, 'All 30 section headings must render in final settled DOM');
    assert.equal(bench.finalKatexCount, 180, 'All 180 KaTeX formulas (6 per paragraph x 30) must render');
    assert.equal(scrollUpRespected, true, 'Scrolling up >80px during streaming must not be forced back to bottom');
    // Success metrics from task specification:
    // 1. Total main-thread time reduced >80% from 28,476.9ms baseline (< 5,695ms)
    assert(bench.totalMs < 5695, `Expected totalMs < 5695ms (>80% below 28476.9ms), got ${bench.totalMs}ms`);
    // 2. Streaming frames stay within 60fps median & <50ms p95, and Long Task (>50ms) ratio < 5%
    assert(bench.medianStreamMs < 16.67, `Expected medianStreamMs < 16.67ms, got ${bench.medianStreamMs}ms`);
    assert(bench.p95StreamMs < 50, `Expected p95StreamMs < 50ms, got ${bench.p95StreamMs}ms`);
    assert(bench.longTaskRatio < 5, `Expected Long Task (>50ms) ratio < 5%, got ${bench.longTaskRatio}%`);
    // 3. katex.renderToString amplification < 2x
    assert(bench.amp < 2, `Expected KaTeX renderToString amplification < 2x, got ${bench.amp}x (${bench.katexCalls}/${bench.uniqueCount})`);
  });
});
