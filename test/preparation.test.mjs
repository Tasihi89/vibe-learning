import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('opening an unfinished project after a restart shows that preparation stopped', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'vl-preparation-'));
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const closed = once(server, 'close');
      server.kill();
      await closed;
    }
    await rm(root, { recursive: true, force: true });
  });

  const slug = 'unfinished';
  const topic = { slug, title: 'Unfinished project', preparing: true };
  const topicDir = path.join(root, slug);
  const topicFile = path.join(topicDir, 'topic.json');
  await mkdir(topicDir);
  await writeFile(topicFile, JSON.stringify(topic));

  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [fileURLToPath(new URL('../serve.mjs', import.meta.url)), 'run'], {
    env: { ...process.env, VIBE_LEARNING_HOME: root, VIBE_LEARNING_PORT: String(port) },
    stdio: 'ignore',
  });
  let status;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { status = await (await fetch(base + '/__vl', { signal: AbortSignal.timeout(200) })).json(); } catch {}
    if (status?.pid === server.pid || server.exitCode !== null) break;
    await delay(50);
  }
  assert.equal(status?.pid, server.pid, 'isolated service started');

  const home = await (await fetch(base + '/api/home')).json();
  const reopened = home.topics.find((item) => item.slug === slug);
  assert.equal(reopened.preparing, false);
  assert.equal(reopened.preparationInterrupted, true);
  assert.equal(reopened.title, topic.title);
  const project = await (await fetch(base + '/' + slug + '/api/topic')).json();
  assert.equal(project.topic.preparing, false);
  assert.equal(project.topic.preparationInterrupted, true);
  assert.deepEqual(JSON.parse(await readFile(topicFile, 'utf8')), topic);
});
