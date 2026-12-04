import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { findCodex } from './platform.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Windows requires Node.js 22 or later. Run install-windows.ps1.');
const cli = findCodex();
const envKeys = ['VIBE_LEARNING_HOME','VIBE_LEARNING_PORT','VISUAL_LEARNING_HOME','VISUAL_LEARNING_PORT'];
const env = Object.fromEntries(envKeys.filter(k => process.env[k]).map(k => [k, process.env[k]]));
try {
  execFileSync(cli.command, [...cli.args, 'login', 'status'], { windowsHide: true, stdio: ['ignore','pipe','pipe'], timeout: 20000 });
} catch (e) {
  if (/not logged in/i.test(String(e.stdout || '') + String(e.stderr || ''))) console.log('Codex 尚未登录，请在终端运行 codex login；自定义模型服务用户可使用现有配置。');
  else throw e;
}
fs.writeFileSync(path.join(here, '.vibe-learning-windows.json'), JSON.stringify({ format: 1, backend: 'codex', codex: cli.path, node: process.execPath, env }, null, 2));
if (!process.env.VIBE_LEARNING_NO_SHORTCUTS) {
  execFileSync('powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(here,'windows-shortcuts.ps1'),'-AppRoot',here], { windowsHide: true, stdio: 'inherit' });
}
if (!process.env.VIBE_LEARNING_NO_OPEN) execFileSync(process.execPath, [path.join(here,'serve.mjs')], { windowsHide: true, stdio: 'inherit' });
console.log(`Vibe Learning（Windows + Codex）已安装。\n首页：http://127.0.0.1:${env.VIBE_LEARNING_PORT || env.VISUAL_LEARNING_PORT || 4178}/\n学习记录：${env.VIBE_LEARNING_HOME || env.VISUAL_LEARNING_HOME || path.join(os.homedir(),'.vibe-learning')}\n以后点 Vibe Learning 快捷方式，或在 Codex 里说“打开 Vibe Learning”。`);
