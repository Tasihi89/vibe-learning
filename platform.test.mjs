import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cliCommand, findCodex } from './platform.mjs';

test('npm Windows shim resolves to the JS entry without a command shell', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-cli path-'));
  try {
    const shim = path.join(temp, 'codex.cmd');
    const entry = path.join(temp, 'node_modules/@openai/codex/bin/codex.js');
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, ''); fs.writeFileSync(shim, '');
    assert.deepEqual(cliCommand(shim), { command: process.execPath, args: [entry], path: shim });
    assert.deepEqual(cliCommand(entry), { command: process.execPath, args: [entry], path: entry });
    assert.throws(() => cliCommand(path.join(temp, 'other/codex.cmd')), /npm Codex/);
    const previous = process.env.VIBE_LEARNING_CODEX;
    try {
      process.env.VIBE_LEARNING_CODEX = shim;
      assert.deepEqual(findCodex(), cliCommand(shim));
    } finally {
      if (previous == null) delete process.env.VIBE_LEARNING_CODEX;
      else process.env.VIBE_LEARNING_CODEX = previous;
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});
