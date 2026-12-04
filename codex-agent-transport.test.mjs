import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCodex } from './codex-agent.mjs';

for (const mode of ['success', 'tools', 'failure', 'early-exit', 'cancel']) {
  test(`app-server ${mode}`, async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-rpc-'));
    const cwd = path.join(temp, 'project'); fs.mkdirSync(cwd);
    const previous = process.env.VIBE_LEARNING_CODEX;
    process.env.VIBE_LEARNING_CODEX = fileURLToPath(new URL('./test-fixtures/mock-codex.mjs', import.meta.url));
    process.env.VL_TEST_MODE = mode;
    const deltas = [];
    try {
      const run = startCodex({ prompt: 'test', cwd, tools: mode === 'tools' ? 'learn' : 'none', onDelta: d => deltas.push(d) });
      if (mode === 'cancel') setTimeout(() => run.kill(), 100);
      const out = await run.done;
      if (mode === 'success') {
        assert.deepEqual(JSON.parse(out.text), { ok: true });
        assert.equal(deltas.length, 2);
        assert.equal(out.model, 'mock-model');
      } else if (mode === 'tools') {
        assert.equal(fs.readFileSync(path.join(cwd, 'files/速查.md'), 'utf8'), 'safe note');
        assert.equal(fs.existsSync(path.join(temp, 'escape.md')), false);
      } else assert.equal(out.error, mode === 'failure' ? 'session_expired' : mode === 'cancel' ? 'cancelled' : 'upstream_error');
    } finally {
      if (previous == null) delete process.env.VIBE_LEARNING_CODEX;
      else process.env.VIBE_LEARNING_CODEX = previous;
      delete process.env.VL_TEST_MODE;
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}
