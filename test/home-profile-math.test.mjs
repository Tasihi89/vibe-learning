// 首页与学习画像页行内 KaTeX 渲染回归测试：
// 1. 单元测试 vendor/vl-math.js 的 VLMath.inlineMathHTML（含公式渲染、强制行内、降级与 XSS 防护）；
// 2. 真浏览器测试 home.html（项目卡片、课程叠放卡片、课程详情与分集卡片、思维模型卡片）与 profile.html（学习画像）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function loadUmd(file) {
  const mod = { exports: {} };
  const fn = vm.runInThisContext(`(function(exports, module) { ${fs.readFileSync(file, 'utf8')}\n})`, { filename: file });
  fn(mod.exports, mod);
  return mod.exports;
}
const VLMath = loadUmd(path.join(REPO, 'vendor', 'vl-math.js'));
const katex = loadUmd(path.join(REPO, 'vendor', 'katex', 'katex.min.js'));
function loadVLSvg() {
  const ctx = {
    window: { VLMath, katex, addEventListener: () => {} },
    document: {},
    setTimeout,
    clearTimeout,
    console,
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  const file = path.join(REPO, 'vendor', 'vl-svg.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  return ctx.window.VLSvg;
}
const VLSvg = loadVLSvg();
const CHROME = process.env.CHROME || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => fs.existsSync(p));

const HOUR = 3600000;
const iso = (ago) => new Date(Date.now() - ago).toISOString();
const write = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o)); };
const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// ============================================================================
// 1. Unit tests for VLMath.inlineMathHTML
// ============================================================================

test('VLMath.inlineMathHTML 渲染行内公式、强制 displayMode: false 并保留货币/变量与降级安全', () => {
  assert.equal(typeof VLMath.inlineMathHTML, 'function');

  // 基本行内公式 $...$ 与 \(...\)
  const emc2 = VLMath.inlineMathHTML('质能方程 $E = mc^2$ 与 \\(\\alpha + \\beta\\)', { katex });
  assert.match(emc2, /class="katex"/);
  assert.match(emc2, /class="katex-mathml"/);
  assert.match(emc2, /<math\b/);
  assert.match(emc2, /<semantics>/);
  assert.match(emc2, /class="katex-html"[^>]*aria-hidden="true"/);
  assert.doesNotMatch(emc2, /katex-display/);
  assert.doesNotMatch(emc2, /katex-error/);
  assert.ok(emc2.includes('质能方程 ') && emc2.includes(' 与 '));

  // $$...$$ 强制行内模式（不输出块级 .katex-display）
  const dispForced = VLMath.inlineMathHTML('勾股定理 $$a^2 + b^2 = c^2$$', { katex });
  assert.match(dispForced, /class="katex"/);
  assert.doesNotMatch(dispForced, /katex-display/);

  // 含裸 < 的数学式 $0 < x < 1$
  const ltMath = VLMath.inlineMathHTML('区间 $0 < x < 1$ 连续', { katex });
  assert.match(ltMath, /class="katex"/);
  assert.doesNotMatch(ltMath, /katex-error/);

  // 货币与 Shell 变量保持纯文本
  const plain = VLMath.inlineMathHTML('预算 $100 到 $200，环境变量 $PATH:$HOME', { katex });
  assert.doesNotMatch(plain, /class="katex"/);
  assert.equal(plain, '预算 $100 到 $200，环境变量 $PATH:$HOME');

  // 单个公式语法错误时降级为 <code class="math-fallback">，同串其他合法公式不受影响
  const mixed = VLMath.inlineMathHTML('错的 $\\notacommand{x}$ 和对的 $E = mc^2$', { katex });
  assert.match(mixed, /<code class="math-fallback">\\notacommand\{x\}<\/code>/);
  assert.match(mixed, /class="katex"/);
  assert.doesNotMatch(mixed, /katex-error/);

  // 缺少 katex 时回退为 HTML 转义文本
  const noKatex = VLMath.inlineMathHTML('标题 $E = mc^2$ <img src=x onerror=alert(1)>');
  assert.doesNotMatch(noKatex, /class="katex"/);
  assert.equal(noKatex, '标题 $E = mc^2$ &lt;img src=x onerror=alert(1)&gt;');
});

test('VLMath.inlineMathHTML 与 VLSvg.inlineMathHTML 在货币混排、\\$ 去转义、行内代码保护与 align 环境上行为一致', () => {
  const renderers = [
    ['VLMath.inlineMathHTML', (s) => VLMath.inlineMathHTML(s, { katex })],
    ['VLSvg.inlineMathHTML', (s) => VLSvg.inlineMathHTML(s)],
  ];

  for (const [name, render] of renderers) {
    // 1. 美元金额 + 中文 + 行内公式：不吞中文正文，仅渲染 $x$
    const curMath = render('成本$100，利润$x$');
    assert.ok(curMath.includes('成本$100，利润'), `${name} 应完整保留「成本$100，利润」`);
    assert.match(curMath, /class="katex"/, `${name} 应渲染 $x$`);
    assert.doesNotMatch(curMath, /math-fallback|katex-error/, `${name} 不应降级或报错`);

    // 2. 美元金额 + 百分比 + 中文 + 行内公式：不因 % 吞字
    const pctMath = render('成本$100，折扣20%后$x$');
    assert.ok(pctMath.includes('成本$100，折扣20%后'), `${name} 应完整保留「成本$100，折扣20%后」`);
    assert.match(pctMath, /class="katex"/, `${name} 应渲染 $x$`);

    // 3. 转义 \$ 去转义（含无公式快速返回路径、偶数反斜杠保持、行内代码内 \$ 保持）
    assert.equal(render('价格 \\$100'), '价格 $100', `${name} 无公式路径应还原 \\$100`);
    assert.equal(render('双反斜杠 \\\\$100 与三反斜杠 \\\\\\$200'), '双反斜杠 \\\\$100 与三反斜杠 \\\\$200', `${name} 仅还原未被前导反斜杠抵消的 \\$`);
    assert.equal(render('价格 \\$100，代码 `\\$200`'), '价格 $100，代码 `\\$200`', `${name} 行内代码内的 \\$ 不应去转义`);

    // 4. 默认开启行内代码保护：反引号内 `$x$` 保持纯代码文本
    const codeOnly = render('代码 `$x$` 保持原样');
    assert.doesNotMatch(codeOnly, /class="katex"/, `${name} 不应渲染反引号内的 $x$`);
    assert.equal(codeOnly, '代码 `$x$` 保持原样');

    // 5. 混合场景：\$100 + `$x$` + align 环境
    const combined = render('价格 \\$100，代码 `$x$`，对齐 $$\\begin{align}a &= 1\\\\ b &= 2\\end{align}$$');
    assert.ok(combined.includes('价格 $100，代码 `$x$`，对齐 '), `${name} 应输出 $100 并保留反引号代码字面量`);
    assert.match(combined, /class="katex-display"/, `${name} 应对 align 提升为 displayMode: true`);
    assert.doesNotMatch(combined, /math-fallback|katex-error/, `${name} 的 align 不应落入 math-fallback`);

    // 6. 普通 $$...$$ 仍维持行内模式，不产生 .katex-display
    const plainDisp = render('勾股定理 $$a^2 + b^2 = c^2$$');
    assert.match(plainDisp, /class="katex"/, `${name} 应渲染普通 $$...$$`);
    assert.doesNotMatch(plainDisp, /katex-display/, `${name} 普通 $$...$$ 不得产生 .katex-display`);
  }

  // 显式传 preserveCode: false 时仍允许关闭代码保护
  const codeDisabled = VLMath.inlineMathHTML('代码 `$x$`', { katex, preserveCode: false });
  assert.match(codeDisabled, /class="katex"/);
});

test('VLMath.inlineMathHTML 严格转义 XSS 载荷且不注入可执行标签', () => {
  const payloads = [
    '<img src=x onerror=alert(1)> 与 $E = mc^2$',
    '$<script>alert(1)</script>$',
    '$<img src=x onerror=alert(1)>$',
    '$\\notacommand<script>alert(1)</script>$',
    '& " \' <script>alert(1)</script> \\(x < y\\)',
  ];
  for (const input of payloads) {
    const html = VLMath.inlineMathHTML(input, { katex });
    assert.doesNotMatch(html, /<script\b/i, `不得包含 <script>: ${input}`);
    assert.doesNotMatch(html, /<img\b/i, `不得包含 <img>: ${input}`);
    assert.doesNotMatch(html, /<[^>]*\bonerror\s*=/i, `不得在 HTML 标签内包含事件属性: ${input}`);
  }
});

// ============================================================================
// 2. End-to-end browser tests for home.html and profile.html
// ============================================================================

const SAMPLE_SVG =
  "<svg viewBox='0 0 360 120'>" +
  "<rect x='16' y='20' width='328' height='80' rx='10' style='fill:var(--accent-soft);stroke:var(--accent)'/>" +
  "<text x='180' y='66' text-anchor='middle' font-size='16'>能量 $E = mc^2$</text>" +
  '</svg>';

function seed(root) {
  // 普通项目：含行内公式 + XSS 载荷 + 思维模型
  write(path.join(root, 'relativity', 'topic.json'), {
    slug: 'relativity',
    title: '相对论 $E = mc^2$ <img src=x onerror="window.__xss=1">',
    scope: '从 $v \\ll c$ 到洛伦兹变换',
    mode: 'deep',
    learner: '学习者',
    brief: '底稿',
    dream: {
      at: iso(10 * HOUR),
      mode: 'deep',
      qaCount: 2,
      qaIds: ['q1', 'r1'],
      left: 0,
      digest: { subject: '物理 $F = ma$', text: '小结' },
      points: [
        {
          id: 'p1',
          name: '质能方程 $E = mc^2$ <img src=x onerror="window.__xss=4">',
          level: '已掌握',
          why: '推导了 $E^2 = (pc)^2 + (mc^2)^2$',
          retell: '对',
          signs: ['复述'],
          qa: ['q1', 'r1'],
          at: iso(5 * HOUR),
        },
        {
          id: 'p2',
          name: '区间极限 $0 < x < 1$',
          level: '大概懂',
          why: '能举例说明',
          stuck: '分不清 $0 < \\delta < \\epsilon$ 与 $<script>window.__xss=5</script>$',
          myth: '误把 $\\frac{d}{dx}e^x$ 写成 $xe^{x-1}$',
          qa: ['q1'],
          at: iso(8 * HOUR),
        },
      ],
    },
  });
  write(path.join(root, 'relativity', 'data', 'qa', 'q1.json'), {
    id: 'q1',
    q: '为什么 $E = mc^2$ 成立？$<script>window.__xss=2</script>$',
    at: iso(6 * HOUR),
    blocks: [{ t: 'text', md: '因为质能等价。' }],
  });
  write(path.join(root, 'relativity', 'data', 'qa', 'r1.json'), {
    id: 'r1',
    q: '我的复述',
    at: iso(4 * HOUR),
    thread: 'rt1',
    retell: { qa: 'q1' },
    blocks: [
      { t: 'view', kind: 'draw', title: '质能关系 $\\Delta E = \\Delta m c^2$', alt: '质能图 $E = mc^2$', svg: SAMPLE_SVG, kept: iso(3 * HOUR) },
    ],
  });

  // 课程项目：测试首页课程叠放卡片 + 课程详情页头部与分集卡片
  write(path.join(root, 'qm-1', 'topic.json'), {
    slug: 'qm-1',
    title: 'L1 薛定谔方程 $i\\hbar\\frac{\\partial\\psi}{\\partial t} = \\hat{H}\\psi$',
    scope: '波函数归一化 $\\int |\\psi|^2 dx = 1$',
    mode: 'deep',
    learner: '学习者',
    brief: '底稿',
    course: { id: 'qm', name: '量子力学 $\\hat{H}\\psi = E\\psi$', no: 1, total: 2, teacher: '讲师 $\\hbar$', duration: '1:10:00' },
  });
  write(path.join(root, 'qm-1', 'data', 'qa', 'q1.json'), {
    id: 'q1',
    q: '什么是波函数？',
    at: iso(2 * HOUR),
    blocks: [{ t: 'text', md: '概率幅。' }],
  });

  // 学习画像数据：含项目替换 + 含 < 的行内公式 + XSS 载荷
  write(path.join(root, 'learner-profile.json'), {
    v: 2,
    at: iso(2 * HOUR),
    mode: 'deep',
    from: ['relativity'],
    general: '在项目 relativity 里验证了 $0 < x < 1$ 与 <img src=x onerror="window.__xss=3">。',
    subjects: {
      '物理 $F = ma$': '掌握了项目 relativity 的核心公式 $$p = \\gamma m v$$。',
    },
  });
}

async function serve(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-math-home-profile-'));
  seed(root);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const srv = spawn(process.execPath, [path.join(REPO, 'serve.mjs'), 'run'], {
    cwd: REPO,
    env: { ...process.env, VIBE_LEARNING_HOME: root, VIBE_LEARNING_PORT: String(port), VIBE_LEARNING_DREAM: 'off' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    srv.kill('SIGTERM');
    await new Promise((r) => {
      const k = setTimeout(() => { srv.kill('SIGKILL'); r(); }, 2000);
      srv.once('exit', () => { clearTimeout(k); r(); });
    });
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + '/__vl')).ok) break; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { root, base };
}

async function browser(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-math-chrome-'));
  const port = await freePort();
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, 'about:blank',
  ], { stdio: 'ignore' });
  let ws;
  t.after(async () => {
    try { ws?.close(); } catch { /* ignore */ }
    const gone = new Promise((r) => chrome.once('exit', r));
    chrome.kill('SIGTERM');
    await Promise.race([gone, new Promise((r) => setTimeout(() => { chrome.kill('SIGKILL'); r(); }, 3000))]);
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* ignore */ }
  });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'); } catch { /* wait */ }
    if (!target) await new Promise((r) => setTimeout(r, 100));
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let n = 0;
  const waits = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); } };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++n;
    waits.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: "try { localStorage.setItem('vl-tour-home', '1'); localStorage.setItem('vl-tour-learn', '1'); } catch {}",
  });
  return {
    send,
    run,
    async axSubtree(selector) {
      await send('Accessibility.enable');
      const evalRes = await send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
      const objectId = evalRes.result && evalRes.result.objectId;
      if (!objectId) return null;
      const { node: domNode } = await send('DOM.describeNode', { objectId });
      const { nodes } = await send('Accessibility.getFullAXTree');
      const byId = new Map(nodes.map((n) => [n.nodeId, n]));
      const root = nodes.find((n) => n.backendDOMNodeId === domNode.backendNodeId);
      if (!root) return null;
      let mathNodes = 0;
      const texts = [];
      const walk = (n) => {
        if (!n) return;
        if (!n.ignored) {
          const role = n.role && n.role.value;
          if (role === 'MathMLMath') mathNodes++;
          if (role === 'StaticText' && n.name && n.name.value) texts.push(n.name.value);
        }
        for (const cid of (n.childIds || [])) walk(byId.get(cid));
      };
      walk(root);
      return {
        role: root.role && root.role.value,
        name: root.name ? String(root.name.value || '') : '',
        mathNodes,
        text: texts.join('').normalize('NFKC'),
      };
    },
    async until(expr) {
      for (let i = 0; i < 100; i++) {
        if (await run(`!!(${expr})`)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('等不到：' + expr);
    },
    async open(url, width = 1280, height = 900) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await send('Page.navigate', { url: 'about:blank' });
      await send('Page.navigate', { url });
      await this.until('document.readyState === "complete" && location.protocol === "http:"');
    },
  };
}

test('profile.html 自动注入带指纹的 KaTeX 与 vl-math.js 引用', async (t) => {
  const s = await serve(t);
  const html = await (await fetch(s.base + '/_profile/')).text();
  assert.match(html, /href="\/_vendor\/katex\/katex\.min\.css\?v=[0-9a-f]{10}"/);
  assert.match(html, /src="\/_vendor\/katex\/katex\.min\.js\?v=[0-9a-f]{10}"/);
  assert.match(html, /src="\/_vendor\/vl-math\.js\?v=[0-9a-f]{10}"/);
});

test('真浏览器：首页项目卡片、课程卡片、课程详情页与思维模型渲染行内 KaTeX 且防 XSS', { skip: !CHROME }, async (t) => {
  const s = await serve(t);
  const b = await browser(t);

  // 1. 首页
  await b.open(s.base + '/', 1280, 900);
  await b.until('document.querySelectorAll("#list .proj").length === 2 && document.querySelectorAll("#mlist .model").length === 1');
  const homeInfo = await b.run(`(() => {
    const projCard = document.querySelector('#list .pw .proj');
    const stackCard = document.querySelector('#list .proj.stack');
    const modelCard = document.querySelector('#mlist .model');
    const delBtn = document.querySelector('#list .pdel');
    const titleB = projCard.querySelector('b');
    const titleKatex = titleB.querySelector('.katex');
    const allKatex = [...document.querySelectorAll('.katex')];
    const allMathml = [...document.querySelectorAll('.katex .katex-mathml')];
    return {
      xss: window.__xss ?? null,
      injectedNodes: document.querySelectorAll('#list img, #list script, #mlist img, #mlist script').length,
      katexErrors: document.querySelectorAll('.katex-error').length,
      katexDisplay: document.querySelectorAll('#list .katex-display, #mlist .katex-display').length,
      katexCount: allKatex.length,
      mathmlCount: allMathml.length,
      mathmlSemanticsCount: allMathml.filter((m) => m.querySelector('math semantics')).length,
      htmlHiddenCount: allKatex.filter((k) => k.querySelector('.katex-html[aria-hidden="true"]')).length,
      mathmlUserSelectNone: allMathml.every((m) => getComputedStyle(m).userSelect === 'none'),
      projTitleKatex: !!titleKatex,
      projDescKatex: !!projCard.querySelector('p .katex'),
      projTitleColorMatches: titleKatex ? getComputedStyle(titleKatex).color === getComputedStyle(titleB).color : false,
      stackTitleKatex: !!stackCard.querySelector('b .katex'),
      stackTeacherKatex: !!stackCard.querySelector('p .katex'),
      modelTitleKatex: !!modelCard.querySelector('b .katex'),
      modelProjKatex: !!modelCard.querySelector(':scope > span .katex'),
      modelTitleAttr: modelCard.getAttribute('title'),
      delAttr: delBtn.getAttribute('data-del'),
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  })()`);
  assert.equal(homeInfo.xss, null, '首页不得执行 XSS 载荷');
  assert.equal(homeInfo.injectedNodes, 0, '首页卡片内不得注入 img/script 标签');
  assert.equal(homeInfo.katexErrors, 0, '不应出现 .katex-error');
  assert.equal(homeInfo.katexDisplay, 0, '卡片内公式应强制行内模式');
  assert.equal(homeInfo.projTitleKatex, true, '项目卡片标题应渲染 KaTeX');
  assert.equal(homeInfo.projDescKatex, true, '项目卡片摘要应渲染 KaTeX');
  assert.equal(homeInfo.projTitleColorMatches, true, '项目标题内 KaTeX 颜色不应被 .proj span 覆盖');
  assert.equal(homeInfo.stackTitleKatex, true, '课程叠放卡片名称应渲染 KaTeX');
  assert.equal(homeInfo.stackTeacherKatex, true, '课程叠放卡片讲师应渲染 KaTeX');
  assert.equal(homeInfo.modelTitleKatex, true, '思维模型卡片标题应渲染 KaTeX');
  assert.equal(homeInfo.modelProjKatex, true, '思维模型来源项目名应渲染 KaTeX');
  assert.equal(homeInfo.modelTitleAttr, '质能图 $E = mc^2$', 'title 属性应保持纯文本');
  assert.equal(homeInfo.delAttr, 'relativity', 'data-del 属性应保持纯文本');
  assert.ok(homeInfo.katexCount > 0, '首页应包含 KaTeX 公式');
  assert.equal(homeInfo.mathmlCount, homeInfo.katexCount, '首页每个 .katex 均应包含 .katex-mathml');
  assert.equal(homeInfo.mathmlSemanticsCount, homeInfo.katexCount, '首页每个 .katex-mathml 均应包含 <math><semantics>');
  assert.equal(homeInfo.htmlHiddenCount, homeInfo.katexCount, '首页每个 .katex 均应包含 aria-hidden="true" 的 .katex-html');
  assert.equal(homeInfo.mathmlUserSelectNone, true, '首页 .katex .katex-mathml 的 user-select 应为 none');
  assert.ok(homeInfo.overflow <= 0, '首页不应横向溢出');

  const projLinkAx = await b.axSubtree('#list .pw .proj');
  const stackLinkAx = await b.axSubtree('#list .proj.stack');
  const modelLinkAx = await b.axSubtree('#mlist .model');
  assert.ok(projLinkAx && projLinkAx.mathNodes >= 1 && projLinkAx.text.includes('E=mc2'), `项目卡片链接无障碍树应包含公式语义，实得: ${JSON.stringify(projLinkAx)}`);
  assert.ok(stackLinkAx && stackLinkAx.mathNodes >= 1 && stackLinkAx.text.includes('ψ'), `课程叠放卡片链接无障碍树应包含公式语义，实得: ${JSON.stringify(stackLinkAx)}`);
  assert.ok(modelLinkAx && modelLinkAx.mathNodes >= 1 && modelLinkAx.text.includes('Δ') && modelLinkAx.text.includes('E'), `思维模型卡片链接无障碍树应包含公式语义，实得: ${JSON.stringify(modelLinkAx)}`);

  // 2. 课程详情页
  await b.open(s.base + '/_course/qm/', 1280, 900);
  await b.until('document.querySelector("#course-head h1") && document.querySelectorAll("#list .proj").length === 1');
  const courseInfo = await b.run(`(() => ({
    docTitle: document.title,
    headH1Katex: !!document.querySelector('#course-head h1 .katex'),
    headSubKatex: !!document.querySelector('#course-head p .katex'),
    epTitleKatex: !!document.querySelector('#list .proj b .katex'),
    epScopeKatex: !!document.querySelector('#list .proj p .katex'),
    katexCount: document.querySelectorAll('.katex').length,
    mathmlCount: document.querySelectorAll('.katex .katex-mathml').length,
    mathmlUserSelectNone: [...document.querySelectorAll('.katex .katex-mathml')].every((m) => getComputedStyle(m).userSelect === 'none'),
    katexDisplay: document.querySelectorAll('.katex-display').length,
    overflow: document.documentElement.scrollWidth - innerWidth,
  }))()`);
  assert.equal(courseInfo.docTitle, '量子力学 $\\hat{H}\\psi = E\\psi$ · Vibe Learning', 'document.title 应保持纯文本');
  assert.equal(courseInfo.headH1Katex, true, '课程详情页标题应渲染 KaTeX');
  assert.equal(courseInfo.headSubKatex, true, '课程详情页副标题应渲染 KaTeX');
  assert.equal(courseInfo.epTitleKatex, true, '课程分集标题应渲染 KaTeX');
  assert.equal(courseInfo.epScopeKatex, true, '课程分集简介应渲染 KaTeX');
  assert.equal(courseInfo.mathmlCount, courseInfo.katexCount, '课程页每个 .katex 均应包含 .katex-mathml');
  assert.equal(courseInfo.mathmlUserSelectNone, true, '课程页 .katex .katex-mathml 的 user-select 应为 none');
  assert.equal(courseInfo.katexDisplay, 0, '课程页卡片应强制行内模式');
  assert.ok(courseInfo.overflow <= 0, '课程页不应横向溢出');
  const courseH1Ax = await b.axSubtree('#course-head h1');
  const epLinkAx = await b.axSubtree('#list .proj');
  assert.ok(courseH1Ax && courseH1Ax.mathNodes >= 1 && courseH1Ax.text.includes('ψ'), `课程详情页标题无障碍树应包含公式语义，实得: ${JSON.stringify(courseH1Ax)}`);
  assert.ok(epLinkAx && epLinkAx.mathNodes >= 1 && epLinkAx.text.includes('ψ'), `课程分集链接无障碍树应包含公式语义，实得: ${JSON.stringify(epLinkAx)}`);
});

test('真浏览器：学习画像页渲染知识点/卡点/误区/摘要行内 KaTeX，保护属性与编辑草稿且防 XSS', { skip: !CHROME }, async (t) => {
  const s = await serve(t);
  const b = await browser(t);
  await b.open(s.base + '/_profile/', 1280, 900);
  await b.until('document.querySelectorAll(".pt").length === 2');

  const info = await b.run(`(() => {
    const generalTxt = document.querySelector('[data-sec="general"] .txt');
    const subjSec = document.querySelectorAll('.sec')[1];
    const pts = [...document.querySelectorAll('.pt')];
    const attrs = [...document.querySelectorAll('[aria-label], [data-del], [data-del-label], [data-pt], [data-lv]')]
      .flatMap((el) => ['aria-label', 'data-del', 'data-del-label', 'data-pt', 'data-lv'].map((a) => el.getAttribute(a)).filter(Boolean));
    const allKatex = [...document.querySelectorAll('.katex')];
    const allMathml = [...document.querySelectorAll('.katex .katex-mathml')];
    return {
      xss: window.__xss ?? null,
      injectedNodes: document.querySelectorAll('#list img, #list script').length,
      katexErrors: document.querySelectorAll('.katex-error').length,
      katexDisplay: document.querySelectorAll('.katex-display').length,
      katexCount: allKatex.length,
      mathmlCount: allMathml.length,
      mathmlSemanticsCount: allMathml.filter((m) => m.querySelector('math semantics')).length,
      htmlHiddenCount: allKatex.filter((k) => k.querySelector('.katex-html[aria-hidden="true"]')).length,
      mathmlUserSelectNone: allMathml.every((m) => getComputedStyle(m).userSelect === 'none'),
      generalKatexCount: generalTxt.querySelectorAll('.katex').length,
      generalHasProjectTitle: generalTxt.textContent.includes('「相对论'),
      subjH2Katex: !!subjSec.querySelector('h2 .katex'),
      subjTxtKatex: !!subjSec.querySelector('.txt .katex'),
      pt1NameKatex: !!pts[0].querySelector('b .katex'),
      pt1WhyKatex: !!pts[0].querySelector('p a .katex'),
      pt2NameKatex: !!pts[1].querySelector('b .katex'),
      pt2StuckKatex: !!pts[1].querySelectorAll('.stuck')[0]?.querySelector('.katex'),
      pt2MythKatex: !!pts[1].querySelectorAll('.stuck')[1]?.querySelector('.katex'),
      attrsHaveHtml: attrs.some((v) => v.includes('<span') || v.includes('katex')),
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  })()`);

  assert.equal(info.xss, null, '学习画像页不得执行 XSS 载荷');
  assert.equal(info.injectedNodes, 0, '学习画像页不得注入 img/script 标签');
  assert.equal(info.katexErrors, 0, '不应出现 .katex-error');
  assert.equal(info.katexDisplay, 0, '学习画像页公式应强制行内模式');
  assert.ok(info.generalKatexCount >= 2, '学习习惯应同时渲染替换后的项目名公式与 $0 < x < 1$');
  assert.equal(info.generalHasProjectTitle, true, '项目 id 仍应替换为项目名');
  assert.equal(info.subjH2Katex, true, '分节标题应渲染 KaTeX');
  assert.equal(info.subjTxtKatex, true, '学科摘要应渲染 KaTeX');
  assert.equal(info.pt1NameKatex, true, '知识点名称应渲染 KaTeX');
  assert.equal(info.pt1WhyKatex, true, '掌握依据链接应渲染 KaTeX');
  assert.equal(info.pt2NameKatex, true, '含 < 的知识点名称应渲染 KaTeX');
  assert.equal(info.pt2StuckKatex, true, '卡点应渲染 KaTeX');
  assert.equal(info.pt2MythKatex, true, '误区应渲染 KaTeX');
  assert.equal(info.attrsHaveHtml, false, 'aria-label 与 data-* 属性不得包含 HTML 标签');
  assert.ok(info.katexCount > 0, '学习画像页应包含 KaTeX 公式');
  assert.equal(info.mathmlCount, info.katexCount, '学习画像页每个 .katex 均应包含 .katex-mathml');
  assert.equal(info.mathmlSemanticsCount, info.katexCount, '学习画像页每个 .katex-mathml 均应包含 <math><semantics>');
  assert.equal(info.htmlHiddenCount, info.katexCount, '学习画像页每个 .katex 均应包含 aria-hidden="true" 的 .katex-html');
  assert.equal(info.mathmlUserSelectNone, true, '学习画像页 .katex .katex-mathml 的 user-select 应为 none');
  assert.ok(info.overflow <= 0, '学习画像页不应横向溢出');

  const subjH2Ax = await b.axSubtree('.sec:nth-of-type(2) h2');
  const pt1LinkAx = await b.axSubtree('.pt p a');
  assert.ok(subjH2Ax && subjH2Ax.mathNodes >= 1 && subjH2Ax.text.includes('F=ma'), `学习画像分节标题无障碍树应包含公式语义，实得: ${JSON.stringify(subjH2Ax)}`);
  assert.ok(pt1LinkAx && pt1LinkAx.mathNodes >= 1 && pt1LinkAx.text.includes('E2'), `学习画像掌握依据链接无障碍树应包含公式语义，实得: ${JSON.stringify(pt1LinkAx)}`);

  // 编辑框 textarea 应保留原始纯文本（不含 KaTeX HTML）
  await b.run('document.querySelector(\'[data-edit="general"]\').click()');
  await b.until('document.getElementById("edit-text")');
  const draftVal = await b.run('document.getElementById("edit-text").value');
  assert.ok(draftVal.includes('$0 < x < 1$') && !draftVal.includes('<span'), '编辑草稿应保持原始文本');
});
