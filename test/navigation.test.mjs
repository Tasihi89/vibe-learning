import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { HERE, renderTopic } from '../render.mjs';

const chrome = process.env.CHROME || [
  path.join(process.env.ProgramFiles || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(existsSync);

function exerciseNavigation() {
  let answer;
  let save;
  let written;
  const json = (value) => new Response(JSON.stringify(value));
  window.fetch = async (target, options) => {
    if (target === 'api/ask') {
      return new Response(new ReadableStream({
        start(controller) {
          answer = () => {
            const text = JSON.stringify({ t: 'text', md: 'Fixture answer' });
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ done: true, text }) + '\n'));
            controller.close();
          };
        },
      }));
    }
    if (options?.method === 'PUT') {
      await new Promise((resolve) => { save = resolve; });
      written = JSON.parse(options.body);
      return json({ ok: true });
    }
    if (target === 'api/rev') return json({ docs: {}, page: 1, topic: 1 });
    if (String(target).startsWith('api/col?')) return json({ docs: [] });
    throw new Error('Unexpected request: ' + target);
  };
  const guardsUnload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const wait = async (condition) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('Test page did not reach the expected state');
  };
  window.addEventListener('load', async () => {
    const result = document.createElement('pre');
    result.id = 'navigation-test';
    try {
      await wait(() => !document.getElementById('btn-send').disabled);
      const idleBefore = guardsUnload();
      document.getElementById('ask-input').value = 'Fixture question';
      document.getElementById('ask-form').requestSubmit();
      await wait(() => answer && document.getElementById('pending'));
      const generating = guardsUnload();
      answer();
      await wait(() => save && !document.getElementById('pending'));
      const saving = guardsUnload();
      save();
      await wait(() => written && !document.getElementById('btn-send').disabled);
      result.textContent = JSON.stringify({ idleBefore, generating, saving, idleAfter: guardsUnload(), question: written.q });
    } catch (error) {
      result.textContent = JSON.stringify({ error: error.message });
    }
    document.body.append(result);
  });
}

test('the learning page protects generation and saving, and allows leaving after the write', { skip: !chrome }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'vl-navigation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'topic.json'), JSON.stringify({ slug: 'fixture', title: 'Fixture project' }));
  const scripts = new Map();
  for (const asset of ['marked.min.js', 'purify.min.js', 'katex/katex.min.js']) {
    scripts.set('/_vendor/' + asset, await readFile(path.join(HERE, 'vendor', asset)));
  }
  const page = renderTopic(root).replace('<script src="/_vendor/marked.min.js">', '<script>(' + exerciseNavigation.toString() + ')();</script><script src="/_vendor/marked.min.js">');
  const server = createServer((req, res) => {
    if (req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
    if (scripts.has(req.url)) return res.writeHead(200, { 'Content-Type': 'application/javascript' }).end(scripts.get(req.url));
    res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const { stdout } = await promisify(execFile)(chrome, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--virtual-time-budget=10000', '--dump-dom', 'http://127.0.0.1:' + server.address().port + '/',
  ], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
  const result = stdout.match(/<pre id="navigation-test">([\s\S]*?)<\/pre>/);
  assert.ok(result, 'Chrome returned the navigation result');
  assert.deepEqual(JSON.parse(result[1]), { idleBefore: false, generating: true, saving: true, idleAfter: false, question: 'Fixture question' });
});
