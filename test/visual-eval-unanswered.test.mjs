import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CHROME } from '../eval/harness.mjs';

const VISUAL_EVAL = fileURLToPath(new URL('../eval/visual-eval.mjs', import.meta.url));

test('真模型评测：有题没答出来，就以失败退出', { skip: !CHROME }, async () => {
  const model = http.createServer((req, res) => { res.writeHead(500); res.end('down'); });
  await new Promise((r) => model.listen(0, '127.0.0.1', r));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-eval-unanswered-'));
  try {
    const out = path.join(tmp, 'out');
    const env = {
      ...process.env, CHROME, GITHUB_STEP_SUMMARY: '',
      VL_EVAL_OPENAI_BASE: `http://127.0.0.1:${model.address().port}`, VL_EVAL_OPENAI_MODEL: 'down',
      VL_EVAL_OPENAI_KEY: '', VL_EVAL_WAJO_KEY: '', VL_EVAL_FAST_KEY: '',
    };
    const { code, stderr } = await new Promise((r) => {
      execFile(process.execPath, [VISUAL_EVAL, '--mode', 'deep', '--limit', '1', '--timeout-sec', '60', '--out', out],
        { env, timeout: 180000 }, (err, stdout, stderr) => r({ code: err ? err.code : 0, stderr }));
    });
    const { results } = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
    assert.equal(results[0].answered, false);
    assert.equal(code, 1, stderr);
    assert.match(stderr, new RegExp(`没答出来：${results[0].id}`));
  } finally {
    model.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
