#!/usr/bin/env node
// Vibe Learning 的桥：一头连网页，一头连 支持 MCP 的客户端。
//
// 为什么这么设计：MCP 里「服务器反过来要模型」叫 sampling（采样），平台每次都要人点确认，太烦。
// 这里换成正向——由你的 Agent 客户端里的 AI 主动调工具来「取活干」：
//   网页提问 → 放进队列 → 正在待命的 AI 取走 → 平台模型回答 → 交回来 → 网页渲染
// 数据全在这台电脑上，模型用平台的，不弹确认卡片。
//
// 一个进程干两件事：
//   1. stdio 上跑 MCP 协议，给你的 Agent 客户端用（取问题、交答案、看状态）
//   2. 127.0.0.1:4179 上开一个只给本机网页用的小接口（提问、取结果）
//
// 规矩：stdout 只走 MCP 协议消息，其它一切日志写 stderr。
import http from 'node:http';
import readline from 'node:readline';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openUrl } from './platform.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'vibe-learning';
const VERSION = '0.4.0';
const PORT = Number(process.env.VIBE_LEARNING_BRIDGE_PORT) || 4179;
const HOST = '127.0.0.1';
const WEB_PORT = PORT - 1;          // 学习页服务就在桥的前一个端口上
const WEB_BASE = `http://${HOST}:${WEB_PORT}/`;
// 网页是从 4178 打开的，两个端口算「不同来源」，浏览器会拦；本地进程之间放行这两个来源即可
const WEB_ORIGINS = [`http://${HOST}:${WEB_PORT}`, `http://${HOST}:${PORT}`, `http://localhost:${WEB_PORT}`];

const log = (...a) => process.stderr.write('[vibe-learning 桥] ' + a.join(' ') + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 学习页服务：由桥来带，不靠命令行 ----------
// 为什么：用命令（Bash 工具）跑 `node serve.mjs`，命令一结束整个进程树会被回收，服务当场就没了，
// 浏览器也就打不开。桥是由客户端常驻拉起的，让它当父进程带着服务：客户端开着，服务就在。
let serveChild = null;

async function serveAlive() {
  try {
    const r = await fetch(WEB_BASE + '__vl', { signal: AbortSignal.timeout(800) });
    const j = await r.json();
    return j && j.app === NAME;
  } catch { return false; }
}

async function ensureServe() {
  if (await serveAlive()) return { started: false };
  if (serveChild && serveChild.exitCode === null) {
    // 自己起的那个还在起的过程中
  } else {
    serveChild = spawn(process.execPath, [path.join(HERE, 'serve.mjs'), 'run'], {
      cwd: HERE,
      stdio: 'ignore',
      windowsHide: true,
      detached: false,   // 跟着桥活；桥没了它也没了，正是要的
      env: { ...process.env, VIBE_LEARNING_PORT: String(WEB_PORT) },
    });
    serveChild.on('error', (e) => log('起学习页服务失败：' + e.message));
    serveChild.on('exit', (c) => { log('学习页服务退出了（code ' + c + '）'); serveChild = null; });
    log('学习页服务正在启动…');
  }
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    if (await serveAlive()) return { started: true };
  }
  return { error: '服务没能起来，看 ' + path.join(process.env.USERPROFILE || '', '.vibe-learning', 'server.log') };
}

// ---------- 队列：网页提的问题在这里等 AI 来取 ----------
const queue = [];            // [{ id, prompt, question, at }]
const answers = new Map();   // id -> { text, at }
let waiting = null;          // 正在等问题的 resolve（长轮询）
const MAX_ANSWER_KEEP = 200;

function enqueue(item) {
  queue.push(item);
  if (waiting) {
    const w = waiting;
    waiting = null;
    w(queue.shift());
  }
}

function takeQuestion(timeoutMs) {
  if (queue.length) return Promise.resolve(queue.shift());
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (waiting === done) waiting = null;
      resolve(null);
    }, timeoutMs);
    function done(item) { clearTimeout(timer); resolve(item); }
    waiting = done;
  });
}

function saveAnswer(id, text) {
  answers.set(id, { text, at: Date.now() });
  if (answers.size > MAX_ANSWER_KEEP) {
    const oldest = [...answers.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, answers.size - MAX_ANSWER_KEEP);
    for (const [k] of oldest) answers.delete(k);
  }
}

// ---------- MCP 协议（stdio） ----------
const TOOLS = [
  {
    name: 'vibe_open_page',
    description:
      '打开学习页：确保本机网页服务在跑（服务由桥带着，不靠命令行），再用系统默认浏览器打开首页。用户说「使用氛围学习」时第一个调它。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'vibe_wait_question',
    description:
      '待命：取一个学习页上等着回答的问题。有人提问就立刻返回题目和完整材料；没人提问就一直等到超时，返回 idle。' +
      '拿到 question 和 prompt 后，严格按 prompt 里「回答格式」的要求写答案，再用 vibe_save_answer 交回去，然后继续调用本工具待命。',
    inputSchema: {
      type: 'object',
      properties: {
        timeoutSec: { type: 'number', description: '最多等多少秒，默认 110，建议不超过 110' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'vibe_save_answer',
    description: '把回答交给学习页。text 放回答正文（按 prompt 里「回答格式」写的那些 JSON 行）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'vibe_wait_question 返回的 id' },
        text: { type: 'string', description: '回答正文' },
      },
      required: ['id', 'text'],
      additionalProperties: false,
    },
  },
  {
    name: 'vibe_status',
    description: '看看还有几个问题在排队、桥是否正常。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

const write = (o) => process.stdout.write(JSON.stringify(o) + '\n');

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch { return; }
  if (msg.method === undefined) return;

  const isRequest = msg.id !== undefined;
  const reply = (result) => { if (isRequest) write({ jsonrpc: '2.0', id: msg.id, result }); };
  const fail = (code, message) => { if (isRequest) write({ jsonrpc: '2.0', id: msg.id, error: { code, message } }); };

  try {
    switch (msg.method) {
      case 'initialize':
        log('客户端连上了：' + (msg.params?.clientInfo?.name || '?'));
        reply({ protocolVersion: msg.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: NAME, version: VERSION } });
        break;
      case 'notifications/initialized':
        log('握手完成，可以待命了');
        break;
      case 'ping':
        reply({});
        break;
      case 'tools/list':
        reply({ tools: TOOLS });
        break;
      case 'tools/call': {
        const name = msg.params?.name;
        const args = msg.params?.arguments ?? {};
        if (name === 'vibe_open_page') {
          const r = await ensureServe();
          if (r.error) { reply({ content: [{ type: 'text', text: r.error }], isError: true }); break; }
          openUrl(WEB_BASE);
          log('学习页开好了 ' + WEB_BASE + '（服务' + (r.started ? '刚起来' : '本来就在') + '）');
          reply({ content: [{ type: 'text', text: JSON.stringify({ ok: true, url: WEB_BASE, started: r.started }) }] });
          break;
        }
        if (name === 'vibe_wait_question') {
          const sec = Math.min(Math.max(Number(args.timeoutSec) || 110, 5), 240);
          log('待命中，最多等 ' + sec + ' 秒（队列里还有 ' + queue.length + ' 个）');
          const item = await takeQuestion(sec * 1000);
          if (!item) {
            reply({ content: [{ type: 'text', text: JSON.stringify({ idle: true, queued: queue.length }) }] });
            break;
          }
          log('取到问题 ' + item.id);
          reply({ content: [{ type: 'text', text: JSON.stringify({ id: item.id, question: item.question, prompt: item.prompt }) }] });
          break;
        }
        if (name === 'vibe_save_answer') {
          const id = String(args.id || '');
          const text = typeof args.text === 'string' ? args.text : '';
          if (!id || !text.trim()) { reply({ content: [{ type: 'text', text: '缺 id 或 text。' }], isError: true }); break; }
          saveAnswer(id, text);
          log('交了答案 ' + id + '（' + text.length + ' 字）');
          reply({ content: [{ type: 'text', text: JSON.stringify({ ok: true, id, chars: text.length }) }] });
          break;
        }
        if (name === 'vibe_status') {
          reply({ content: [{ type: 'text', text: JSON.stringify({ queued: queue.length, answers: answers.size, waiting: !!waiting, port: PORT, version: VERSION }) }] });
          break;
        }
        fail(-32602, '没有这个工具：' + name);
        break;
      }
      default:
        fail(-32601, '不支持的方法：' + msg.method);
    }
  } catch (e) {
    log('处理 ' + msg.method + ' 出错：' + (e && e.message));
    fail(-32603, String((e && e.message) || e));
  }
});
rl.on('close', () => { log('客户端断开了'); });

// ---------- 给本机网页用的小接口 ----------
const server = http.createServer((req, res) => {
  const origin = req.headers.origin || '';
  if (WEB_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };

  if (url.pathname === '/health') {
    // 网页先探这个：桥在不在、有没有 AI 正在待命
    return send(200, { ok: true, app: NAME, version: VERSION, waiting: !!waiting, queued: queue.length });
  }
  if (url.pathname === '/ask' && req.method === 'POST') {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 2_000_000) { send(413, { error: 'too_large' }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { error: 'json' }); }
      const prompt = typeof body?.prompt === 'string' ? body.prompt : '';
      if (!prompt.trim()) return send(400, { error: 'prompt' });
      const id = body?.id && /^[A-Za-z0-9_-]{1,64}$/.test(body.id) ? body.id : randomBytes(6).toString('hex');
      // 先记下来：入队会立刻唤醒待命的那个，之后 waiting 就变空了
      const wasWaiting = !!waiting;
      enqueue({ id, prompt, question: typeof body?.question === 'string' ? body.question.slice(0, 500) : '', at: Date.now() });
      log('网页来了个问题 ' + id + '（' + (wasWaiting ? '有人待命，马上处理' : '没人待命，先排队') + '）');
      send(200, { id, queued: queue.length, waiting: wasWaiting });
    });
    return;
  }
  if (url.pathname === '/result' && req.method === 'GET') {
    const id = url.searchParams.get('id') || '';
    const a = answers.get(id);
    if (!a) return send(200, { pending: true });
    answers.delete(id);
    return send(200, { pending: false, text: a.text });
  }
  return send(404, { error: 'not_found' });
});
server.on('error', (e) => log('端口 ' + PORT + ' 起不来：' + (e.code === 'EADDRINUSE' ? '被别的程序占了' : e.message)));
server.listen(PORT, HOST, () => log('网页那边可以连 http://' + HOST + ':' + PORT + '（版本 ' + VERSION + '）'));
// 桥收工时尽量把学习页服务一起带走，别留个孤儿进程占着端口
process.on('exit', () => { try { if (serveChild) serveChild.kill(); } catch { /* 已经退了 */ } });
process.on('uncaughtException', (e) => log('未捕获的错：' + ((e && e.stack) || e)));
