// 各平台不一样的那几件事：Claude Code 装在哪、怎么打开浏览器、后台服务怎么不弹黑窗口。
//
// 为什么要单独抽出来：Mac 上 `claude` 是一个 shell 脚本，`spawn('claude')` 能跑；
// Windows 上没有 claude.exe 这个名字直接躺在 PATH 里，npm 只放了 claude.cmd / claude.ps1 两个启动器，
// 它们内部才指向真正的 claude.exe。直接 spawn('claude') 在 Windows 上会 ENOENT，
// 所以这里统一把「启动器」翻译成「真正的可执行文件」，再交出去。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

export const IS_WIN = process.platform === 'win32';
export const IS_MAC = process.platform === 'darwin';

let cached;

// Claude Code 的可执行文件在哪。找不到返回空字符串。
// 顺序：环境变量指定的 → PATH 里的 → 各平台常见的安装位置。
export function resolveClaude() {
  if (cached === undefined) cached = findClaude();
  return cached;
}

function findClaude() {
  for (const p of candidates()) {
    const exe = toExecutable(p);
    if (exe) return exe;
  }
  return '';
}

function candidates() {
  const out = [];
  if (process.env.VIBE_LEARNING_CLAUDE) out.push(process.env.VIBE_LEARNING_CLAUDE);
  const dirs = String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const names = IS_WIN ? ['claude.exe', 'claude.cmd', 'claude.bat', 'claude.ps1', 'claude'] : ['claude'];
  for (const d of dirs) for (const n of names) out.push(path.join(d, n));
  if (IS_WIN) {
    const appdata = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    out.push(
      // npm 全局安装：启动器和它的真身都在这里
      path.join(appdata, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
      path.join(local, 'Programs', 'claude', 'claude.exe'),
      path.join(local, 'AnthropicClaude', 'claude.exe'),
    );
  }
  out.push(path.join(os.homedir(), '.local', 'bin', 'claude'), path.join(os.homedir(), '.claude', 'local', 'claude'));
  return out;
}

// 一个路径能不能当可执行文件用；是启动器就换成它指向的真身
function toExecutable(p) {
  let st;
  try { st = fs.statSync(p); } catch { return ''; }
  if (!st.isFile()) return '';
  if (IS_WIN) {
    if (/\.exe$/i.test(p)) return p;
    // claude.cmd / claude.ps1 / 没有扩展名的 sh 脚本：读它，找出里面写的那个 .exe
    return shimTarget(p);
  }
  try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { return ''; }
}

// 启动器里指向的真身，例如 npm 的 claude.cmd 里写着 "%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe"
function shimTarget(shim) {
  let txt = '';
  try { txt = fs.readFileSync(shim, 'utf8').slice(0, 4000); } catch { return ''; }
  const dir = path.dirname(shim);
  const m = txt.match(/([^\s"'`]+\.exe)/i);
  if (!m) return '';
  const p = m[1]
    .replace(/%dp0%|%DP0%/gi, dir)
    .replace(/\$\{basedir\}/gi, dir)
    .replace(/\$basedir/gi, dir)
    .replace(/\//g, path.sep);
  const abs = path.isAbsolute(p) ? p : path.resolve(dir, p);
  try { return fs.statSync(abs).isFile() ? abs : ''; } catch { return ''; }
}

// 用系统默认浏览器打开一个网址。不问结果：打不开也不能让服务停下来。
export function openUrl(url) {
  if (IS_WIN) {
    // start 的第一个参数是窗口标题，必须空着；网址用引号包住，否则带 & 的地址会被截断。
    // windowsVerbatimArguments：别让 Node 再给这串加一层引号，cmd 会认不出来。
    execFile('cmd.exe', ['/d', '/c', `start "" "${url}"`], { windowsVerbatimArguments: true, windowsHide: true, timeout: 15000 }, () => {});
    return;
  }
  execFile(IS_MAC ? 'open' : 'xdg-open', [url], { timeout: 15000 }, () => {});
}

// 在后台起一个 node（不挡着当前命令，也不弹窗口）。返回子进程，调用方自己 unref。
export function spawnBackground(script, args, { cwd, log }) {
  const out = log ? fs.openSync(log, 'a') : 'ignore';
  const child = spawn(process.execPath, [script, ...args], {
    cwd, detached: true, windowsHide: true,
    stdio: ['ignore', out, out],
  });
  child.on('error', () => {});
  child.unref();
  return child;
}

// 关掉一个进程。Windows 上没有 SIGTERM，process.kill 会直接结束它，正是要的效果。
export function killPid(pid) {
  try { process.kill(pid); return true; } catch { return false; }
}

// 找一个能跑无头模式的浏览器（Chromium 内核）：Chrome 最好，Edge、Chromium 也行。
// check.mjs、e2e.mjs 用它开页面；找不到返回空字符串。
export function findBrowser() {
  if (process.env.CHROME) return process.env.CHROME;
  return browserCandidates().find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || '';
}

function browserCandidates() {
  if (IS_WIN) {
    const base = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean);
    const out = [];
    for (const b of base) {
      out.push(
        path.join(b, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(b, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(b, 'Chromium', 'Application', 'chrome.exe'),
      );
    }
    return out;
  }
  if (IS_MAC) {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ];
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'];
}
