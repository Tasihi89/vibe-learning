import { spawn } from 'node:child_process';
import os from 'node:os';
import readline from 'node:readline';

// Exec reports completed assistant messages. Use the last one as the answer;
// progress events aren't necessarily incremental answer text.
export function startExec({ command, prompt, model, effort, env, offFeatures, errorCode, onDelta = () => {} }) {
  const args = [
    '-a', 'never', 'exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules',
    '--skip-git-repo-check', '--color', 'never', '-s', 'read-only',
    '-c', 'web_search="disabled"', '-c', 'mcp_servers={}', '-c', 'project_doc_max_bytes=0',
    '-c', 'model_reasoning_effort=' + JSON.stringify(effort),
  ];
  for (const f of [...offFeatures, 'shell_tool', 'unified_exec']) args.push('--disable', f);
  if (model) args.push('-m', model);
  args.push('-');

  const child = spawn(command, args, {
    cwd: os.tmpdir(), env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '', stderr = '', failure = '', completed = false, settled = false;
  let resolve;
  const done = new Promise((r) => { resolve = r; });
  const finish = (result) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(result);
  };
  const stop = (error) => {
    if (settled) return;
    finish({ error, text: '' });
    child.kill();
  };
  const timer = setTimeout(() => stop('network'), 180_000);
  child.once('error', (e) => finish({ error: e.code === 'ENOENT' ? 'no_cli' : 'upstream_error', text: '' }));
  child.stdin.on('error', () => {});
  child.stdin.end('你是学习页面上的导师。只用消息里的材料，直接按指定格式回答。'
    + '这次没有读写文件或搜索工具，不要承诺使用它们。\n\n' + prompt);

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    if (settled) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
      output = event.item.text;
    } else if (event.type === 'turn.completed') {
      completed = true;
    } else if (event.type === 'turn.failed' || event.type === 'error') {
      failure = event.error?.message || event.message || failure;
    }
  });
  child.once('close', (code) => {
    if (settled) return;
    if (code !== 0 || !completed || !output.trim()) {
      const detail = failure || stderr;
      const error = /model/i.test(detail) && /not (found|supported)|unknown|does not exist/i.test(detail)
        ? 'bad_model' : errorCode(detail);
      finish({ error, text: '' });
      return;
    }
    onDelta(output);
    finish({ text: output, model: model || 'codex' });
  });
  return { done, kill: () => stop('cancelled') };
}
