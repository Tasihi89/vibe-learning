import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CODEX_MODEL = 'codex';
const CONFIGURED_MODEL = process.env.VIBE_LEARNING_CODEX_MODEL || '';

/**
 * Run one Vibe Learning prompt through the locally authenticated Codex CLI.
 * Codex emits complete agent-message items in exec JSONL mode, so onDelta is
 * called once per completed message. The caller still receives the same
 * `{ done, kill }` shape as the Claude adapter.
 */
export function startCodexAgent({ prompt, cwd, tools = 'none', onDelta = () => {}, onStatus = () => {} }) {
  const executable = process.env.VIBE_LEARNING_CODEX_BIN || (process.platform === 'win32' ? 'codex.exe' : 'codex');
  const args = buildArgs(cwd, tools);
  const env = { ...process.env };
  let text = '';
  let stderr = '';
  let settled = false;
  let pendingError = '';
  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });

  const finish = (result) => {
    if (settled) return;
    settled = true;
    resolveDone(result);
  };

  let child;
  try {
    child = spawn(executable, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    finish({ error: 'no_cli', message: error.message, text });
    return { done, kill: () => {} };
  }

  child.on('error', (error) => {
    finish({ error: error.code === 'ENOENT' ? 'no_cli' : classifyError(error.message), message: error.message, text });
  });
  child.stdin.on('error', () => {});
  child.stdin.end(String(prompt ?? ''), 'utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });

  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? '';
    for (const line of lines) handleEvent(line);
  });
  child.stdout.on('end', () => {
    if (pending.trim()) handleEvent(pending);
  });
  child.on('close', (code, signal) => {
    if (settled) return;
    const detail = pendingError || stderr.trim() || (signal ? `Codex stopped by ${signal}` : `Codex exited with code ${code}`);
    finish({ error: classifyError(detail), message: detail.slice(-800), text });
  });

  function handleEvent(line) {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type === 'item/agentMessage/delta') {
      // Current `codex exec --json` emits complete agent messages. Ignore
      // speculative app-server delta notifications if they appear.
      return;
    }
    if (event.type === 'item.completed' || event.type === 'item/completed') {
      const item = event.item ?? {};
      if (item.type === 'agent_message') {
        const message = String(item.text ?? '');
        if (message) text = message;
      } else reportStatus(item.type);
      return;
    }
    if (event.type === 'item.started' || event.type === 'item/started') {
      reportStatus((event.item ?? {}).type);
      return;
    }
    if (event.type === 'turn.completed' || event.type === 'turn/completed') {
      const turn = event.turn ?? {};
      if (turn.status === 'failed') {
        const detail = turn.error?.message || 'Codex turn failed';
        finish({ error: classifyError(detail), message: detail, text });
      } else if (turn.status === 'interrupted') {
        finish({ error: 'cancelled', message: 'Codex turn interrupted', text });
      } else if ((turn.status === 'completed' || !turn.status) && text) {
        onDelta(text);
        finish({ text, model: CODEX_MODEL });
      } else if (turn.status === 'completed' || !turn.status) {
        const detail = pendingError || 'Codex completed without a final message';
        finish({ error: classifyError(detail), message: detail, text });
      }
      return;
    }
    if (event.type === 'turn.failed') {
      const detail = event.error?.message || 'Codex turn failed';
      finish({ error: classifyError(detail), message: String(detail), text });
      return;
    }
    if (event.type === 'error') {
      pendingError = String(event.error?.message || event.message || event.detail || 'Codex request failed');
    }
  }

  function reportStatus(type) {
    const status = {
      web_search: '在查资料',
      mcp_tool_call: '在读学习材料',
    }[type];
    if (status) onStatus(status);
  }

  return {
    done,
    kill: () => {
      if (!settled) {
        finish({ error: 'cancelled', message: 'Codex request cancelled', text });
        child.kill('SIGTERM');
      }
    },
  };
}

function buildArgs(cwd, tools) {
  const args = [
    '-a', 'never', 'exec', '--ignore-user-config', '--ephemeral',
    '--skip-git-repo-check', '--sandbox', 'read-only',
    '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'apps',
    '--disable', 'hooks', '--disable', 'multi_agent', '--disable', 'multi_agent_v2',
    '--disable', 'shell_snapshot',
  ];

  if (CONFIGURED_MODEL) args.push('--model', CONFIGURED_MODEL);

  if (tools === 'none') args.push('-c', 'web_search="disabled"');
  else args.push('-c', 'web_search="cached"');

  // The host supplies this companion material server. It is scoped to this
  // project and receives no shell access or broad directory.
  const materialServer = path.join(path.dirname(fileURLToPath(import.meta.url)), 'codex-materials.mjs');
  if (tools !== 'none') {
    args.push(
      '-c', `mcp_servers.vibe_material.command=${JSON.stringify(process.execPath)}`,
      '-c', `mcp_servers.vibe_material.args=${JSON.stringify([materialServer, cwd, tools])}`,
      '-c', 'mcp_servers.vibe_material.required=true',
      '-c', 'mcp_servers.vibe_material.default_tools_approval_mode="approve"',
    );
  }
  args.push('-C', cwd, '--json', '-');
  return args;
}

function classifyError(message) {
  const text = String(message ?? '');
  if (/not logged in|log ?in|credential|api key|unauthori[sz]ed|401/i.test(text)) return 'session_expired';
  if (/rate.?limit|usage limit|limit reached|overloaded|429|529/i.test(text)) return 'rate_limited';
  if (/prompt is too long|context length|context window/i.test(text)) return 'prompt_too_large';
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|socket hang up|timed? ?out/i.test(text)) return 'network';
  return 'upstream_error';
}
