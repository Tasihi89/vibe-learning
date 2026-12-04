// Platform operations shared by Windows setup and the local server.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, execFileSync } from 'node:child_process';

export function cliCommand(file, node = process.execPath) {
  if (/\.(?:m?js)$/i.test(file)) return { command: node, args: [file], path: file };
  if (/\.(?:cmd|bat)$/i.test(file)) {
    // npm's Windows shim must not be spawned via a shell with model input.
    const entry = path.join(path.dirname(file), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (!fs.existsSync(entry)) throw new Error('找不到 npm Codex 入口。请重新安装 @openai/codex，或用 VIBE_LEARNING_CODEX 指定 codex.exe / codex.js。');
    return { command: node, args: [entry], path: file };
  }
  return { command: file, args: [], path: file };
}

export function findCodex() {
  if (process.env.VIBE_LEARNING_CODEX) return cliCommand(process.env.VIBE_LEARNING_CODEX);
  const names = process.platform === 'win32' ? ['codex.exe', 'codex.cmd'] : ['codex'];
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const file = path.join(dir.replace(/^"|"$/g, ''), name);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return cliCommand(file);
    }
  }
  if (process.platform === 'win32') {
    // A desktop shortcut inherits Explorer's PATH, not the Codex app's PATH.
    try {
      const saved = JSON.parse(fs.readFileSync(new URL('./.vibe-learning-windows.json', import.meta.url), 'utf8'));
      if (saved.codex && fs.existsSync(saved.codex)) return cliCommand(saved.codex);
    } catch { /* source checkout or app updated */ }
    const npm = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'codex.cmd');
    if (fs.existsSync(npm)) return cliCommand(npm);
    try {
      const ps = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
      const file = execFileSync(ps, ['-NoProfile', '-Command', "Get-AppxPackage -Name OpenAI.Codex | ForEach-Object { Join-Path $_.InstallLocation 'app/resources/codex.exe' }"], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim();
      if (file && fs.existsSync(file)) return cliCommand(file);
    } catch { /* error below also covers a missing Codex installation */ }
  }
  throw Object.assign(new Error('找不到 Codex。请安装并登录 Codex CLI，或安装 Codex Windows 桌面版。'), { code: 'ENOENT' });
}

export function openBrowser(url, callback = () => {}) {
  if (process.env.VIBE_LEARNING_NO_OPEN) return callback(null);
  if (process.platform === 'win32') execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }, callback);
  else execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], callback);
}

export function killProcessTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (process.platform === 'win32') {
      execFileSync(path.join(process.env.SystemRoot || 'C:/Windows', 'System32/taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    } else process.kill(pid, 'SIGTERM');
  } catch { /* process already exited */ }
}
