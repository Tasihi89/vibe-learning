// 假 AI 学会出错：真的服务，假的接口和假的 claude。每种模式都要能答，出错时页面要说对是谁的问题。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ANSWER = fs.readFileSync(path.join(REPO, 'eval', 'fixtures', 'answer-sample.txt'), 'utf8').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

const TEMPLATE = fs.readFileSync(path.join(REPO, 'template.html'), 'utf8');
const ERR = vm.runInNewContext('(' + /const ERR = (\{[\s\S]*?\n {2}\});/.exec(TEMPLATE)[1] + ')');

async function serve(t, env, fakeClaude = 'process.exit(1);') {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-fake-ai-'));
  const home = path.join(tmp, 'data');
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(home, 't1', 'data', 'qa'), { recursive: true });
  fs.writeFileSync(path.join(home, 't1', 'topic.json'), JSON.stringify({ slug: 't1', title: 't1', scope: '测试', brief: '底稿', starters: ['问'] }));
  fs.writeFileSync(path.join(bin, 'claude'), '#!/usr/bin/env node\n' + fakeClaude, { mode: 0o755 });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(REPO, 'serve.mjs'), 'run'], {
    cwd: REPO,
    env: { ...process.env, HOME: tmp, USERPROFILE: tmp, VIBE_LEARNING_HOME: home, VIBE_LEARNING_PORT: String(port), VIBE_LEARNING_DREAM: 'off', SENTRY_DSN: '', http_proxy: '', HTTP_PROXY: '', PATH: bin + path.delimiter + process.env.PATH, ...env },
    stdio: 'ignore',
  });
  t.after(async () => { const gone = new Promise((ok) => child.once('exit', ok)); child.kill('SIGKILL'); await gone; fs.rmSync(tmp, { recursive: true, force: true }); });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/__vl')).ok) break; } catch { /* 还没起来 */ } await sleep(100); }
  let n = 0;
  return async (mode) => {
    const id = 'q' + ++n;
    const r = await fetch(base + '/t1/api/ask', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, turns: [{ role: 'user', content: '问' }], qa: { id, q: '问', at: new Date().toISOString(), thread: id } }) });
    assert.equal(r.status, 200);
    const lines = (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
    return { end: lines.at(-1), statuses: lines.map((l) => l.status).filter(Boolean) };
  };
}

async function fakeApi(t) {
  const api = { plan: {}, hits: [] };
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const wajo = req.url === '/wajo';
    const tool = wajo ? body.params.name : '';
    api.hits.push({ url: req.url, tool, model: body.model, key: wajo ? req.headers['x-api-key'] : req.headers.authorization });
    const p = api.plan;
    if (p.status) { res.writeHead(p.status); return res.end(p.body || ''); }
    if (wajo) {
      if (tool === 'delete_session') return res.end('{"result":{}}');
      const result = tool === 'generate_session_id' ? { structuredContent: { sessionId: 's1' } }
        : p.toolError ? { isError: true, content: [{ text: p.toolError }] }
        : p.failed ? { structuredContent: { status: 'failed', response: p.failed } }
        : tool === 'chat_agent' ? { structuredContent: { status: 'working' } }
        : { structuredContent: { status: 'complete', response: ANSWER } };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.end('event: message\ndata: ' + JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) + '\n\n');
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (o) => 'data: ' + JSON.stringify(o) + '\n\n';
    if (p.streamError) return res.end(event({ error: { message: p.streamError } }));
    const text = p.cut ? ANSWER.slice(0, 40) : ANSWER;
    const all = Buffer.from(event({ choices: [{ delta: { reasoning_content: '先想一想' } }] })
      + event({ choices: [{ delta: { content: text } }] })
      + (p.cut ? '' : event({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'));
    // 每段 1001 字节：会从一个汉字中间切开
    for (let i = 0; i < all.length; i += 1001) { res.write(all.subarray(i, i + 1001)); await sleep(5); }
    if (p.cut) { await sleep(50); return res.destroy(); }
    res.end();
  });
  const port = await freePort();
  await new Promise((ok) => srv.listen(port, '127.0.0.1', ok));
  api.stop = () => new Promise((ok) => { srv.close(ok); srv.closeAllConnections(); });
  t.after(() => srv.listening && api.stop());
  const base = 'http://127.0.0.1:' + port;
  api.env = {
    VIBE_LEARNING_AGENT: 'openai',
    VIBE_LEARNING_OPENAI_BASE: base + '/deep', VIBE_LEARNING_OPENAI_MODEL: 'm-deep', VIBE_LEARNING_OPENAI_KEY: 'k-deep',
    VIBE_LEARNING_FAST_BASE: base + '/fast', VIBE_LEARNING_FAST_KEY: 'k-fast',
    VIBE_LEARNING_WAJO_URL: base + '/wajo', VIBE_LEARNING_WAJO_KEY: 'k-wajo',
  };
  return api;
}

const MODES = ['deep', 'fast', 'balanced'];

test('接口能答：三种模式各走各的地址和 key，回答一字不差', async (t) => {
  const api = await fakeApi(t);
  const ask = await serve(t, api.env);
  for (const mode of MODES) {
    api.hits = [];
    const { end, statuses } = await ask(mode);
    assert.equal(end.error, undefined, mode + '：' + end.message);
    assert.equal(end.text.trim(), ANSWER, mode);
    if (mode !== 'balanced') assert.ok(statuses.some((s) => s.includes('已想')), mode + ' 先想后答时要说在想');
    const [url, key] = { deep: ['/deep/chat/completions', 'Bearer k-deep'], fast: ['/fast/chat/completions', 'Bearer k-fast'], balanced: ['/wajo', 'k-wajo'] }[mode];
    assert.ok(api.hits.length && api.hits.every((h) => h.url === url && h.key === key), mode + '：' + JSON.stringify(api.hits));
    if (mode === 'balanced') assert.deepEqual(api.hits.slice(0, 3).map((h) => h.tool), ['generate_session_id', 'chat_agent', 'get_agent_reply']);
  }
});

test('接口出错：代号对，页面说的是接口的问题，不叫人去登录 Claude', async (t) => {
  const api = await fakeApi(t);
  const ask = await serve(t, api.env);
  const expect = async (mode, plan, code) => {
    api.plan = plan;
    const { end } = await ask(mode);
    const at = mode + ' ' + JSON.stringify(plan);
    assert.equal(end.error, code, at);
    assert.ok(ERR[code], at + '：页面没有这个代号的提示');
    assert.doesNotMatch(ERR[code], /claude|antigravity/i, at);
    return end;
  };
  for (const mode of MODES) {
    await expect(mode, { status: 401 }, 'session_expired_api');
    await expect(mode, { status: 403 }, 'session_expired_api');
    await expect(mode, { status: 429 }, 'rate_limited_api');
    await expect(mode, { status: 500, body: 'oops' }, 'upstream_error');
  }
  for (const mode of ['deep', 'fast']) {
    await expect(mode, { streamError: 'rate limit exceeded' }, 'rate_limited_api');
    const half = await expect(mode, { cut: true }, 'upstream_error');
    assert.equal(half.text, ANSWER.slice(0, 40), mode + '：断之前收到的字要留着');
  }
  await expect('balanced', { toolError: 'rate limit exceeded' }, 'rate_limited_api');
  await expect('balanced', { failed: 'something broke' }, 'upstream_error');
  await api.stop();
  for (const mode of MODES) await expect(mode, {}, 'network_api');
});

test('没设接口地址：说没设置，不说找不到 claude', async (t) => {
  const ask = await serve(t, { VIBE_LEARNING_AGENT: 'openai', VIBE_LEARNING_OPENAI_BASE: '', VIBE_LEARNING_FAST_KEY: '', VIBE_LEARNING_WAJO_KEY: '' });
  const { end } = await ask('deep');
  assert.equal(end.error, 'no_cli_api');
  assert.ok(ERR.no_cli_api);
  assert.doesNotMatch(ERR.no_cli_api, /claude/i);
});

test('claude 出错：限流、没登录、一个字没说就退出，都不能当成答完', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-fake-claude-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const planFile = path.join(dir, 'plan.json');
  const ask = await serve(t, { VIBE_LEARNING_AGENT: 'claude' }, `
const p = JSON.parse(require('node:fs').readFileSync(${JSON.stringify(planFile)}, 'utf8'));
process.stdin.resume().on('end', () => {
  if (p.stderr) { process.stderr.write(p.stderr); process.exitCode = 1; return; }
  process.stdout.write(JSON.stringify({ type: 'result', ...p.result }) + '\\n');
});
`);
  for (const [plan, code] of [
    [{ result: { subtype: 'success', is_error: true, result: 'Claude usage limit reached' } }, 'rate_limited'],
    [{ result: { subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' } }, 'session_expired'],
    [{ result: { subtype: 'error_during_execution', is_error: false } }, 'upstream_error'],
    [{ stderr: 'connect ECONNREFUSED' }, 'network'],
  ]) {
    fs.writeFileSync(planFile, JSON.stringify(plan));
    const { end } = await ask();
    assert.equal(end.error, code, JSON.stringify(plan));
    assert.ok(ERR[code], code);
  }
});
