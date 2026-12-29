import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { versionVendorRefs, versionVendorRefsAsync } from '../serve.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on('error', reject);
});

test('页面里的 /_vendor/ 引用带内容指纹，换了内容指纹就变', () => {
  const out = versionVendorRefs('<link rel="stylesheet" href="/_vendor/vl-theme.css">\n<script src="/_vendor/vl-theme.js"></script>\n<script src="/_vendor/katex/katex.min.js"></script>');
  assert.match(out, /href="\/_vendor\/vl-theme\.css\?v=[0-9a-f]{10}"/);
  assert.match(out, /src="\/_vendor\/vl-theme\.js\?v=[0-9a-f]{10}"/);
  assert.match(out, /src="\/_vendor\/katex\/katex\.min\.js\?v=[0-9a-f]{10}"/);
});

test('不存在的文件、越界路径和已带参数的引用原样不动', () => {
  const src = '<script src="/_vendor/nope.js"></script><script src="/_vendor/../serve.mjs"></script><script src="/_vendor/vl-theme.js?v=x"></script>';
  assert.equal(versionVendorRefs(src), src);
});

test('versionVendorRefsAsync 与同步版本输出一致，且保留不存在、越界与已带参数引用', async () => {
  const sample = [
    '<link rel="stylesheet" href="/_vendor/vl-theme.css">',
    '<script src="/_vendor/vl-theme.js"></script>',
    '<script src="/_vendor/katex/katex.min.js"></script>',
    '<script src="/_vendor/nope.js"></script>',
    '<script src="/_vendor/../serve.mjs"></script>',
    '<script src="/_vendor/vl-theme.js?v=x"></script>',
  ].join('\n');
  const expected = versionVendorRefs(sample);
  const results = await Promise.all(Array.from({ length: 6 }, () => versionVendorRefsAsync(sample)));
  for (const out of results) assert.equal(out, expected);
});

test('热缓存下 4 个 HTML 页面路由触发 0 次同步文件系统调用且全部带指纹', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-vendor-nosync-'));
  const vlHome = path.join(tmp, 'home');
  const topicDir = path.join(vlHome, 't1');
  fs.mkdirSync(path.join(topicDir, 'data', 'qa'), { recursive: true });
  fs.writeFileSync(path.join(topicDir, 'topic.json'), JSON.stringify({
    schema: 2,
    slug: 't1',
    title: '测试学习页',
    learner: 'tester',
    scope: 'scope',
    brief: 'brief',
    starters: ['q1'],
    course: { id: 'c1', name: '课程一', no: 1, total: 2 },
  }));
  const spyPath = path.join(tmp, 'sync-fs-spy.mjs');
  fs.writeFileSync(spyPath, `
import fs from 'node:fs';
let armed = false;
let calls = [];
for (const fn of ['statSync', 'readFileSync', 'existsSync']) {
  const orig = fs[fn];
  fs[fn] = function (...args) {
    if (armed) calls.push([fn, String(args[0])]);
    return orig.apply(fs, args);
  };
}
process.on('message', (msg) => {
  if (msg?.cmd === 'arm') { calls = []; armed = true; process.send({ ok: true }); }
  else if (msg?.cmd === 'read') { armed = false; process.send({ calls }); }
});
`, 'utf8');

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--import', pathToFileURL(spyPath).href, path.join(REPO, 'serve.mjs'), 'run'], {
    cwd: REPO,
    env: {
      ...process.env,
      VIBE_LEARNING_HOME: vlHome,
      VIBE_LEARNING_PORT: String(port),
      VIBE_LEARNING_DREAM: 'off',
      VIBE_LEARNING_AGENT: 'claude',
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  t.after(async () => {
    child.kill('SIGTERM');
    await Promise.race([new Promise((r) => child.once('exit', r)), sleep(2000).then(() => child.kill('SIGKILL'))]);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const rpc = (msg) => new Promise((resolve, reject) => {
    const onMsg = (reply) => { child.off('exit', onExit); resolve(reply); };
    const onExit = () => { child.off('message', onMsg); reject(new Error('child exited: ' + stderr)); };
    child.once('message', onMsg);
    child.once('exit', onExit);
    child.send(msg);
  });

  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/__vl`)).ok) break; } catch { /* wait */ }
    assert.ok(i < 100, 'serve.mjs did not start: ' + stderr);
    await sleep(100);
  }

  const routes = ['/', '/_course/c1/', '/_profile/', '/t1/'];
  // Warm up all 4 HTML routes
  for (const r of routes) {
    const res = await fetch(base + r);
    assert.equal(res.status, 200, `warmup ${r}`);
    await res.text();
  }

  // Arm spy and request all 4 HTML routes again on warm cache
  await rpc({ cmd: 'arm' });
  for (const r of routes) {
    const res = await fetch(base + r);
    assert.equal(res.status, 200, `warm ${r}`);
    const body = await res.text();
    assert.match(body, /src="\/_vendor\/vl-theme\.js\?v=[0-9a-f]{10}"/, `${r} should include fingerprinted vl-theme.js`);
    assert.doesNotMatch(body, /\s(?:src|href)="\/_vendor\/[^"?#]+"/, `${r} should not leave unversioned /_vendor/ refs`);
  }
  const { calls } = await rpc({ cmd: 'read' });
  assert.deepEqual(calls, [], `Expected 0 sync fs calls on warm HTML routes, got: ${JSON.stringify(calls)}`);
});

test('修改 vendor/ 文件后，4 个 HTML 页面路由的指纹自动刷新且无需重启', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-vendor-hotreload-'));
  const appDir = path.join(tmp, 'app');
  const vlHome = path.join(tmp, 'home');
  fs.mkdirSync(appDir, { recursive: true });
  const filesToCopy = [
    'serve.mjs', 'render.mjs', 'access.mjs', 'permissions.mjs',
    'visual-validator.mjs', 'view-schema.mjs', 'answer-repair.mjs',
    'sentry.mjs', 'feedback.mjs', 'mastery.mjs', 'mcp-read.mjs',
    'profile.mjs', 'package.json', 'home.html', 'profile.html',
    'template.html', 'answer-spec.md',
  ];
  for (const name of filesToCopy) {
    fs.copyFileSync(path.join(REPO, name), path.join(appDir, name));
  }
  fs.cpSync(path.join(REPO, 'vendor'), path.join(appDir, 'vendor'), { recursive: true });

  const topicDir = path.join(vlHome, 't1');
  fs.mkdirSync(path.join(topicDir, 'data', 'qa'), { recursive: true });
  fs.writeFileSync(path.join(topicDir, 'topic.json'), JSON.stringify({
    schema: 2,
    slug: 't1',
    title: '热更新验证',
    learner: 'tester',
    scope: 'scope',
    brief: 'brief',
    starters: ['q1'],
    course: { id: 'c1', name: '课程一', no: 1, total: 2 },
  }));

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(appDir, 'serve.mjs'), 'run'], {
    cwd: appDir,
    env: {
      ...process.env,
      VIBE_LEARNING_HOME: vlHome,
      VIBE_LEARNING_PORT: String(port),
      VIBE_LEARNING_DREAM: 'off',
      VIBE_LEARNING_AGENT: 'claude',
    },
    stdio: 'ignore',
  });
  t.after(async () => {
    child.kill('SIGTERM');
    await Promise.race([new Promise((r) => child.once('exit', r)), sleep(2000).then(() => child.kill('SIGKILL'))]);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/__vl`)).ok) break; } catch { /* wait */ }
    assert.ok(i < 100, 'isolated serve.mjs did not start');
    await sleep(100);
  }

  const vendorJs = path.join(appDir, 'vendor', 'vl-theme.js');
  const hashOf = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex').slice(0, 10);
  const v1 = hashOf(vendorJs);
  const routes = ['/', '/_course/c1/', '/_profile/', '/t1/'];
  for (const r of routes) {
    const body = await (await fetch(base + r)).text();
    assert.ok(body.includes(`src="/_vendor/vl-theme.js?v=${v1}"`), `${r} should initially have v=${v1}`);
  }

  const st1 = fs.statSync(vendorJs);
  fs.appendFileSync(vendorJs, '\n/* vendor-hot-reload-test */\n', 'utf8');
  const t2 = new Date(st1.mtimeMs + 2000);
  fs.utimesSync(vendorJs, t2, t2);
  const v2 = hashOf(vendorJs);
  assert.notEqual(v2, v1);

  for (const r of routes) {
    const body = await (await fetch(base + r)).text();
    assert.ok(body.includes(`src="/_vendor/vl-theme.js?v=${v2}"`), `${r} should refresh to v=${v2}`);
  }
});
