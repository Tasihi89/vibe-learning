import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { checkDryRunGate } from '../eval/visual-eval.mjs';
import { CHROME, evalFixture } from '../eval/harness.mjs';
import { renderTopic, HERE } from '../render.mjs';

const sample = fs.readFileSync(new URL('../eval/fixtures/answer-sample.txt', import.meta.url), 'utf8').trim();

// 含对数刻度图（渲染 <p class="hint">对数刻度：每长一截是十倍。</p>）的正常回答不应误扣分或触发 dry-run 失败
test('E2E dry-run fixture: log-scale diagram is scored accurately', { skip: !CHROME }, async () => {
  const logScaleBlock = JSON.stringify({
    t: 'view',
    kind: 'scale',
    title: '延迟量级对比',
    alt: '对数刻度柱状对比图',
    log: true,
    unit: 'ms',
    items: [
      { name: '内存读取', value: 0.0001, label: '0.1 μs' },
      { name: '本机回环', value: 0.1, label: '0.1 ms' },
      { name: '跨洋往返', value: 150, label: '150 ms' },
    ],
  });
  const { r, baseline } = await evalFixture('log-scale', `${sample}\n${logScaleBlock}`);
  assert.equal(r.answered, true);
  assert.ok(r.layout.figs.some((f) => f.kind === 'scale'), 'expected a rendered scale figure');
  assert.equal(r.layout.fallbackHints, 0, `log-scale .hint should not be counted as fallbackHints`);
  assert.equal(r.score, 100, `log-scale diagram should not lose points, got ${r.score}`);
  assert.deepEqual(checkDryRunGate([r], baseline), []);
});

test('E2E dry-run fixture: sub-1 log, mixed signed linear, and all-negative linear scale diagrams score 100', { skip: !CHROME }, async () => {
  const blocks = [
    {
      t: 'view',
      kind: 'scale',
      title: '小于 1 对数概率',
      alt: '小于 1 对数刻度柱状对比',
      log: true,
      items: [
        { name: '万分之一', value: 0.0001 },
        { name: '千分之一', value: 0.001 },
        { name: '百分之一', value: 0.01 },
      ],
    },
    {
      t: 'view',
      kind: 'scale',
      title: '混合正负温度',
      alt: '正负温度线性双向对比',
      unit: '°C',
      items: [
        { name: '液氮沸点', value: -196 },
        { name: '冰点', value: 0 },
        { name: '沸点', value: 100 },
      ],
    },
    {
      t: 'view',
      kind: 'scale',
      title: '全负信号强度',
      alt: '全负分贝线性对比',
      unit: 'dBm',
      items: [
        { name: '极弱', value: -90 },
        { name: '中等', value: -20 },
        { name: '强', value: -1 },
      ],
    },
  ].map((b) => JSON.stringify(b)).join('\n');

  const { r, baseline } = await evalFixture('scale-domains', `${sample}\n${blocks}`);
  assert.equal(r.answered, true);
  assert.equal(r.layout.figs.filter((f) => f.kind === 'scale').length, 3, 'expected 3 rendered scale figures');
  assert.equal(r.layout.fallbackHints, 0, 'scale figures should not emit fallbackHints');
  assert.equal(r.score, 100, `scale domain diagrams should score 100, got ${r.score}`);
  assert.deepEqual(checkDryRunGate([r], baseline), []);
});

test('headless Chrome: RENDER.scale normalizes sub-1 log, bidirectional signed linear, all-negative linear, and equal-value edge cases', { skip: !CHROME }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-scale-chrome-'));
  try {
    const dir = path.join(tmp, 'scale-demo');
    fs.mkdirSync(path.join(dir, 'data', 'qa'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'topic.json'),
      JSON.stringify({ slug: 'scale-demo', title: '尺度视图测试', learner: '初学者', scope: '测试', brief: '底稿', starters: ['问'] }),
    );
    const scaleBlocks = [
      { t: 'view', kind: 'scale', title: 'sub1-a', log: true, items: [{ name: 'a', value: 0.0001 }, { name: 'b', value: 0.001 }, { name: 'c', value: 0.01 }] },
      { t: 'view', kind: 'scale', title: 'sub1-b', log: true, items: [{ name: 'a', value: 1e-9 }, { name: 'b', value: 1e-8 }, { name: 'c', value: 1e-7 }] },
      { t: 'view', kind: 'scale', title: 'mixed-lin', unit: '°C', items: [{ name: '液氮', value: -196 }, { name: '冰点', value: 0 }, { name: '沸点', value: 100 }] },
      { t: 'view', kind: 'scale', title: 'all-neg', unit: 'dBm', items: [{ name: '极弱', value: -90 }, { name: '中等', value: -20 }, { name: '强', value: -1 }] },
      { t: 'view', kind: 'scale', title: 'all-zero', items: [{ name: '零一', value: 0 }, { name: '零二', value: 0 }] },
      { t: 'view', kind: 'scale', title: 'eq-pos', items: [{ name: '甲', value: 5 }, { name: '乙', value: 5 }] },
      { t: 'view', kind: 'scale', title: 'eq-neg', items: [{ name: '甲', value: -50 }, { name: '乙', value: -50 }] },
    ];
    const qa = { id: 'q1', q: '尺度回归', at: '2026-01-01T00:00:00Z', blocks: [{ t: 'text', md: '尺度测试' }, ...scaleBlocks] };
    fs.writeFileSync(path.join(dir, 'data', 'qa', 'q1.json'), JSON.stringify(qa));

    const vendorUrl = pathToFileURL(path.join(HERE, 'vendor')).href + '/';
    let html = renderTopic(dir).replaceAll('"/_vendor/', '"' + vendorUrl);
    const dataProbe = `<script>window.__VL_DATA = ${JSON.stringify({ qa: [qa] }).replace(/</g, '\\u003c')};</script>`;
    const runner = `<script>
setTimeout(() => {
  const out = {};
  for (const fig of document.querySelectorAll('.v-scale')) {
    const cap = (fig.querySelector('figcaption')?.textContent || '').trim();
    const rows = [...fig.querySelectorAll('.sc-r')].map((r) => {
      const bar = r.querySelector('.sc-bar');
      const fill = r.querySelector('.sc-bar i');
      const axis = r.querySelector('.sc-axis');
      const br = bar.getBoundingClientRect();
      const fr = fill.getBoundingClientRect();
      return {
        cls: fill.className,
        style: fill.getAttribute('style') || '',
        axisStyle: axis ? (axis.getAttribute('style') || '') : '',
        barW: br.width,
        fillW: fr.width,
        fillLeftRel: fr.left - br.left,
        fillRightRel: fr.right - br.left,
      };
    });
    out[cap] = { rows, hasHint: !!fig.querySelector('p.hint') };
  }
  const el = document.createElement('pre');
  el.id = 'scale-probe';
  el.textContent = JSON.stringify(out);
  document.body.appendChild(el);
}, 300);
</script>`;
    html = html.replace('<div class="app"', dataProbe + '\n<div class="app"').replace(/<\/html>\s*$/, runner + '\n</html>\n');
    const pagePath = path.join(tmp, 'page.html');
    fs.writeFileSync(pagePath, html);

    const dom = execFileSync(
      CHROME,
      ['--headless=new', '--no-sandbox', '--disable-gpu', '--window-size=1280,900', '--virtual-time-budget=5000', '--dump-dom', pathToFileURL(pagePath).href],
      { encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const m = /<pre id="scale-probe">([\s\S]*?)<\/pre>/.exec(dom);
    assert.ok(m, 'expected #scale-probe JSON output from headless Chrome');
    const data = JSON.parse(m[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&'));

    // 1. Sub-1 log scales: exact 6.0% / 53.0% / 100.0%
    for (const key of ['sub1-a', 'sub1-b']) {
      assert.equal(data[key].hasHint, true, `${key} should render log-scale hint`);
      assert.deepEqual(
        data[key].rows.map((r) => r.style),
        ['width:6.0%', 'width:53.0%', 'width:100.0%'],
        `${key} bar widths should span 6.0% / 53.0% / 100.0%`,
      );
    }

    // 2. Mixed positive/negative linear (-196 / 0 / 100)
    const mixed = data['mixed-lin'].rows;
    assert.equal(mixed.length, 3);
    for (const r of mixed) {
      assert.ok(!/width:\s*-/.test(r.style), `no negative width allowed: ${r.style}`);
      assert.equal(r.axisStyle, 'left:66.2%', 'zero axis should be at 66.2%');
    }
    assert.equal(mixed[0].cls, 'neg');
    assert.equal(mixed[0].style, 'left:0.0%;width:66.2%');
    assert.ok(mixed[0].fillLeftRel <= 1, `expected -196 to reach left 0%, got ${mixed[0].fillLeftRel}`);

    assert.equal(mixed[1].cls, 'zero');
    assert.equal(mixed[1].style, 'left:66.2%');
    assert.ok(mixed[1].fillW > 0 && mixed[1].fillW <= 10, `expected 0 mark to be narrow, got ${mixed[1].fillW}px`);

    assert.equal(mixed[2].cls, 'pos');
    assert.equal(mixed[2].style, 'left:66.2%;width:33.8%');
    assert.ok(Math.abs(mixed[2].fillRightRel - mixed[2].barW) <= 2, `expected 100 to reach right 100%, got ${mixed[2].fillRightRel}/${mixed[2].barW}`);

    // 3. All-negative linear (-90 / -20 / -1)
    const allNeg = data['all-neg'].rows;
    assert.equal(allNeg.length, 3);
    for (const r of allNeg) {
      assert.equal(r.cls, 'neg');
      assert.equal(r.axisStyle, 'left:100.0%');
      assert.ok(!/width:\s*-/.test(r.style), `no negative width allowed: ${r.style}`);
    }
    assert.ok(
      allNeg[0].fillW > allNeg[1].fillW && allNeg[1].fillW > allNeg[2].fillW && allNeg[2].fillW > 0,
      `expected w(-90) > w(-20) > w(-1) > 0, got ${allNeg.map((r) => r.fillW).join(', ')}`,
    );

    // 4. Equal-value edge cases (no NaN, safe degradation)
    for (const r of data['all-zero'].rows) {
      assert.equal(r.cls, 'zero');
      assert.ok(!r.style.includes('NaN'));
      assert.ok(r.fillW > 0 && r.fillW <= 10);
    }
    assert.deepEqual(data['eq-pos'].rows.map((r) => r.style), ['width:100.0%', 'width:100.0%']);
    assert.deepEqual(data['eq-neg'].rows.map((r) => r.style), ['left:0.0%;width:100.0%', 'left:0.0%;width:100.0%']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

