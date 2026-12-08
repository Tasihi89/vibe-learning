// 各平台不一样的那几件事：Claude Code 装在哪、怎么打开浏览器、后台服务怎么不弹窗口、怎么关掉一整棵进程树。
//
// 为什么要单独抽出来：Mac 上 `claude` 是一个可执行文件，`spawn('claude')` 能跑；
// Windows 上 npm 只放了 claude.cmd / claude.ps1 两个启动器，直接按名字起会 ENOENT，
// 而 Node 从 18.20 / 20.12 起也禁止不带 shell 直接 spawn .cmd（CVE-2024-27980）。
// 所以这里统一把「启动器」翻译成「真正的入口」：claude.exe，或者它内部指向的 cli.js。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';

export const IS_WIN = process.platform === 'win32';
export const IS_MAC = process.platform === 'darwin';
export const IS_LINUX = process.platform === 'linux';

let cachedClaude;

// Claude Code 的入口。找不到返回 null。
// 返回 { command, args, shell }：一般直接 spawn(command, [...args, ...]) 就行；
// shell 为 true 表示只能退回 cmd.exe，这时参数里的换行会被压成空格。
export function resolveClaude() {
  if (cachedClaude === undefined) cachedClaude = findClaude();
  return cachedClaude;
}

function findClaude() {
  for (const p of claudeCandidates()) {
    const found = toClaudeEntry(p);
    if (found) return found;
  }
  return null;
}

function claudeCandidates() {
  const out = [];
  if (process.env.VIBE_LEARNING_CLAUDE) out.push(process.env.VIBE_LEARNING_CLAUDE);
  const dirs = String(process.env.PATH ?? '').split(path.delimiter).map((d) => d.replace(/^"|"$/g, '')).filter(Boolean);
  const names = IS_WIN ? ['claude.exe', 'claude.cmd', 'claude.bat', 'claude.ps1', 'claude'] : ['claude'];
  for (const d of dirs) for (const n of names) out.push(path.join(d, n));
  if (IS_WIN) {
    const home = os.homedir();
    const appdata = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    out.push(
      // 官方原生安装
      path.join(home, '.local', 'bin', 'claude.exe'),
      path.join(local, 'Programs', 'claude', 'claude.exe'),
      path.join(local, 'AnthropicClaude', 'claude.exe'),
      // npm 全局安装
      path.join(appdata, 'npm', 'claude.cmd'),
      path.join(appdata, 'npm', 'claude.exe'),
      path.join(appdata, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'),
    );
  } else {
    out.push(
      path.join(os.homedir(), '.local', 'bin', 'claude'),
      path.join(os.homedir(), '.claude', 'local', 'claude'),
      path.join(os.homedir(), '.npm-global', 'bin', 'claude'),
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      '/usr/bin/claude',
    );
  }
  return out;
}

// 一个路径能不能当 Claude Code 用；是启动器就换成它指向的真身
function toClaudeEntry(p) {
  let st;
  try { st = fs.statSync(p); } catch { return null; }
  if (!st.isFile()) return null;
  if (IS_WIN) {
    if (/\.exe$/i.test(p)) return { command: p, args: [], shell: false };
    if (/\.js$/i.test(p)) return { command: process.execPath, args: [p], shell: false };
    const target = shimTarget(p);
    if (target) return target;
    // 读不出真身：只能交给 cmd.exe。调用方会把参数里的换行压掉。
    let executable = false;
    try { fs.accessSync(p, fs.constants.X_OK); executable = true; } catch { /* 看扩展名 */ }
    if (executable || /\.(cmd|bat|ps1)$/i.test(p)) return { command: p, args: [], shell: true };
    return null;
  }
  try { fs.accessSync(p, fs.constants.X_OK); return { command: p, args: [], shell: false }; } catch { return null; }
}

// 启动器里指向的真身，例如 npm 的 claude.cmd 里写着
//   "%dp0%\node_modules\@anthropic-ai\claude-code\cli.js"
// 或原生安装时写着某个 claude.exe。
function shimTarget(shim) {
  let txt = '';
  try { txt = fs.readFileSync(shim, 'utf8').slice(0, 16000); } catch { return null; }
  const dir = path.dirname(shim);
  const resolve = (raw) => {
    // %~dp0 / %dp0% 本身带尾部反斜杠（cmd-shim 里是 SET dp0=%~dp0）；替换时要把分隔符补回来
    const withSep = dir.endsWith(path.sep) ? dir : dir + path.sep;
    let p = raw
      .replace(/%~?dp0%?/gi, withSep)
      .replace(/\$\{basedir\}/gi, dir)
      .replace(/\$basedir\b/gi, dir)
      .replace(/\$PSScriptRoot\b/gi, dir)
      .replace(/\//g, path.sep);
    p = path.normalize(p);
    if (!path.isAbsolute(p)) p = path.resolve(dir, p);
    try { return fs.statSync(p).isFile() ? p : ''; } catch { return ''; }
  };
  for (const m of txt.matchAll(/([^\s"'`]+?\.exe)/gi)) {
    const p = resolve(m[1]);
    if (p) return { command: p, args: [], shell: false };
  }
  for (const m of txt.matchAll(/([^\s"'`]+?\.js)/gi)) {
    const p = resolve(m[1]);
    if (p) return { command: process.execPath, args: [p], shell: false };
  }
  return null;
}

// 起 Claude Code：输入走 stdin，输出由调用方接。参数里的换行只在退回 cmd.exe 时压掉。
export function spawnClaude(args, opts = {}) {
  const c = resolveClaude();
  if (!c) return spawn('claude', args, opts);
  if (c.shell) {
    const line = [c.command, ...c.args, ...args].map(cmdQuote).join(' ');
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], {
      ...opts,
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(c.command, [...c.args, ...args], opts);
}

function cmdQuote(s) {
  return '"' + String(s).replace(/[\r\n]+/g, ' ').replace(/"/g, '""') + '"';
}

// 同步跑一次 Claude Code（目前只有 setup.mjs 查登录状态用）
export function spawnClaudeSync(args, opts = {}) {
  const c = resolveClaude();
  if (!c) return spawnSync('claude', args, opts);
  if (c.shell) {
    const line = [c.command, ...c.args, ...args].map(cmdQuote).join(' ');
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], {
      ...opts,
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
  }
  return spawnSync(c.command, [...c.args, ...args], opts);
}

// 用系统默认浏览器打开一个网址。打不开也不报错：不能让学习页因为浏览器起不来就停。
export function openUrl(url) {
  if (IS_WIN) {
    // rundll32 不经过 shell，网址里的 & 不会被吞；不行再退回 start。
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, timeout: 15000 }, (err) => {
      if (!err) return;
      execFile('cmd.exe', ['/d', '/c', `start "" "${url}"`], { windowsVerbatimArguments: true, windowsHide: true, timeout: 15000 }, () => {});
    });
    return;
  }
  if (IS_MAC) {
    execFile('open', [url], { timeout: 15000 }, () => {});
    return;
  }
  const tries = [
    ['xdg-open', [url]],
    ['gio', ['open', url]],
    ['sensible-browser', [url]],
    ['x-www-browser', [url]],
  ];
  const next = (i) => {
    if (i >= tries.length) return;
    execFile(tries[i][0], tries[i][1], { timeout: 15000 }, (e) => { if (e) next(i + 1); });
  };
  next(0);
}

// 在后台起一个 node（不挡着当前命令，也不弹窗口）。调用方自己 unref。
export function spawnBackground(script, args, { cwd, log } = {}) {
  const out = log ? fs.openSync(log, 'a') : 'ignore';
  const child = spawn(process.execPath, [script, ...args], {
    cwd,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
  });
  child.on('error', () => {});
  child.unref();
  return child;
}

// 关掉一个进程。Windows 上要连它下面的 claude 一起收掉，所以用 taskkill /T。
export function killPid(pid) {
  if (!pid) return false;
  if (IS_WIN) {
    try {
      execFileSync('taskkill.exe', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      return true;
    } catch {
      try { process.kill(pid); return true; } catch { return false; }
    }
  }
  try { process.kill(pid); return true; } catch { return false; }
}

// 关掉一个子进程（Windows 上 shell / .cmd 包出来的，要收整棵树）
export function killChild(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (IS_WIN && child.pid) { killPid(child.pid); return; }
  try { child.kill('SIGTERM'); } catch { /* 已经退出 */ }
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
  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
  ];
}

// 桌面文件夹：Windows 可能在 OneDrive 里，Linux 可以改到中文目录，都得问系统。
export function desktopDir() {
  if (IS_WIN) {
    try {
      const p = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('Desktop')"], { encoding: 'utf8', windowsHide: true }).trim();
      if (p) return p;
    } catch { /* 用下面的 */ }
    return path.join(os.homedir(), 'Desktop');
  }
  if (IS_LINUX) {
    try {
      const p = execFileSync('xdg-user-dir', ['DESKTOP'], { encoding: 'utf8', timeout: 3000 }).trim();
      if (p && p !== os.homedir()) return p;
    } catch { /* 用下面的 */ }
    try {
      const cfg = fs.readFileSync(path.join(os.homedir(), '.config', 'user-dirs.dirs'), 'utf8');
      const m = cfg.match(/^XDG_DESKTOP_DIR="(.*)"$/m);
      if (m) return m[1].replace(/^\$HOME/, os.homedir());
    } catch { /* 用下面的 */ }
  }
  return path.join(os.homedir(), 'Desktop');
}
