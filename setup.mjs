#!/usr/bin/env node
// 装好以后做的事：install 脚本最后运行它。图标坏了、程序挪了地方，也可以单独运行：node setup.mjs
//   1. 确认 Codex 命令行在
//   2. Mac：在「应用程序」里做「Vibe Learning」图标（mac/make-app.mjs）；Windows/Linux：做启动入口
//   3. 桌面上放一个快捷方式
//   4. 打开它：服务在后台开起来，浏览器打开首页
//   5. 打印几句用法
// 测试用的环境变量：VIBE_LEARNING_APP_DIR（图标放哪）、VIBE_LEARNING_DESKTOP（快捷方式放哪）、VIBE_LEARNING_NO_OPEN（不打开）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'Vibe Learning';
const DATA = process.env.VIBE_LEARNING_HOME || process.env.VISUAL_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
const PORT = Number(process.env.VIBE_LEARNING_PORT || process.env.VISUAL_LEARNING_PORT) || 4178;
const SERVE = path.join(HERE, 'serve.mjs');
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const notes = [];

// 1. Codex（Mac/Linux 找 codex 命令；Windows 找 npm 装的 codex.js 或 codex.exe）
const codex = findCodex();
if (!codex) {
  console.error('找不到 Codex 命令行（codex 命令）。先装好它：npm i -g @openai/codex');
  process.exit(1);
}
console.log(`  Codex：${codex}`);

// 2. 图标 / 启动入口
let APP = '';
if (MAC) {
  const APP_DIR = process.env.VIBE_LEARNING_APP_DIR || (writable('/Applications') ? '/Applications' : path.join(os.homedir(), 'Applications'));
  fs.mkdirSync(APP_DIR, { recursive: true });
  execFileSync(process.execPath, [path.join(HERE, 'mac', 'make-app.mjs'), APP_DIR], { stdio: 'inherit' });
  APP = path.join(APP_DIR, NAME + '.app');
} else if (WIN) {
  APP = makeWindowsLauncher();
} else {
  APP = makeLinuxLauncher();
}

// 3. 桌面快捷方式：那里已经有别的同名东西就不动
const DESKTOP = process.env.VIBE_LEARNING_DESKTOP || desktopDir();
const link = path.join(DESKTOP, NAME + (WIN ? '.lnk' : ''));
try {
  if (WIN) {
    if (fs.existsSync(link)) console.log(`桌面上已经有一个「${NAME}」，没有动它。`);
    else { shortcut(link); console.log(`桌面上放了快捷方式：${link}`); }
  } else {
    let st = null;
    try { st = fs.lstatSync(link); } catch { /* 没有 */ }
    if (st && st.isSymbolicLink()) fs.unlinkSync(link);
    if (!st || st.isSymbolicLink()) {
      fs.symlinkSync(APP, link);
      console.log(`桌面上放了快捷方式：${link}`);
    } else console.log(`桌面上已经有一个「${NAME}」，没有动它。`);
  }
} catch (e) {
  notes.push(`桌面上的快捷方式没放上（${e.message}）。可以直接运行 node "${SERVE}"。`);
}

// 4. 打开：服务没开就在后台开起来，再用浏览器打开首页
let up = false;
if (!process.env.VIBE_LEARNING_NO_OPEN) {
  try { spawnSync(process.execPath, [SERVE], { stdio: 'inherit', timeout: 60000 }); } catch { /* 下面说 */ }
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try { up = (await (await fetch(`http://127.0.0.1:${PORT}/__vl`, { signal: AbortSignal.timeout(500) })).json()).app === 'vibe-learning'; } catch { /* 还没起来 */ }
  }
  if (!up) notes.push(`首页没能自动打开。运行一次 node "${SERVE}" 看看它说什么；还不行，看日志 ${path.join(DATA, 'server.log')}。`);
}

// 5. 用法
console.log(`
✓ Vibe Learning 装好了。${up ? '浏览器里已经打开了首页。' : ''}

以后怎么打开
  · 点桌面上的「${NAME}」${MAC ? '（「应用程序」里也有，可以拖到程序坞）' : ''}
  · 或者在终端里运行 node "${SERVE}"

怎么用
  1. 在首页写一句想学的东西，按回车。AI 一边讲一边画图；有先后的事，图会分几页，点「下一步」往下翻。
  2. 哪一段没看懂，用鼠标选中它，点「问 Codex」，问答会挂在旁边。
  3. 想看看自己懂没懂：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍，AI 会把你讲的画出来，帮你改对。

要知道的
  · 用的是你自己 Codex 的额度。每个回答都比平时聊天花得多，一般要一两分钟。
  · 学习记录只存在这台电脑上（${DATA.replace(os.homedir(), '~')}）。
  · AI 只读得到每个学习项目自己的文件夹。想让它讲你电脑上的代码、软件，在 Codex 里说「让 Vibe Learning 能读我电脑上的文件」。
  · 更新：用新版文件夹再运行一次安装命令（Mac 上是 install.sh，Windows 上是 install.ps1）。
${notes.length ? '\n还要注意\n' + notes.map((n) => '  · ' + n).join('\n') + '\n' : ''}`);

// ---------- 各平台的东西 ----------
function findCodex() {
  const dirs = String(process.env.PATH ?? '').split(path.delimiter).map((d) => d.replace(/^"|"$/g, '')).filter(Boolean);
  if (WIN) {
    for (const d of dirs) {
      const js = path.join(d, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (fs.existsSync(js)) return js;
    }
    for (const d of dirs) {
      const exe = path.join(d, 'codex.exe');
      if (fs.existsSync(exe)) return exe;
    }
    return '';
  }
  try {
    const p = execFileSync('/bin/sh', ['-c', 'command -v codex'], { encoding: 'utf8' }).trim();
    return p || '';
  } catch { return ''; }
}

// Windows：做一个「Vibe Learning.cmd」，双击等于 node serve.mjs。快捷方式指向它，路径里有空格也不会坏。
// 后台起不来（有的电脑上杀毒软件会拦）就改成前台跑，页面照样能打开，关掉窗口才停。
function makeWindowsLauncher() {
  const dir = process.env.VIBE_LEARNING_APP_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', NAME);
  fs.mkdirSync(dir, { recursive: true });
  const cmd = path.join(dir, NAME + '.cmd');
  const node = pickNode();
  fs.writeFileSync(cmd, [
    '@echo off',
    'chcp 65001 >nul',
    'rem  Vibe Learning：双击它等于在终端里运行 node serve.mjs',
    `"${node}" "${SERVE}"`,
    'if not errorlevel 1 goto :eof',
    'rem 后台没起来（有的电脑上杀毒软件会拦）：开一个最小化的窗口跑服务，再打开首页',
    'echo.',
    'echo   后台服务没起来，改成一个最小化的窗口跑着。关掉「Vibe Learning」那个窗口就停。',
    `start "Vibe Learning" /min "${node}" "${SERVE}" run`,
    'timeout /t 3 /nobreak >nul',
    'start "" "http://127.0.0.1:4178/"',
    '',
  ].join('\r\n'), 'utf8');
  return cmd;
}

// 快捷方式和启动脚本用哪个 node：优先 PATH 里系统装的，别用 WorkBuddy 自带的（它会跟着应用升级搬家）
function pickNode() {
  const dirs = String(process.env.PATH ?? '').split(path.delimiter).map((d) => d.replace(/^"|"$/g, '')).filter(Boolean);
  for (const d of dirs) {
    const p = path.join(d, 'node' + (WIN ? '.exe' : ''));
    if (!fs.existsSync(p)) continue;
    if (/[\\/]\.workbuddy[\\/]/i.test(p)) continue;
    return p;
  }
  return process.execPath;
}

function makeLinuxLauncher() {
  const dir = process.env.VIBE_LEARNING_APP_DIR || path.join(os.homedir(), '.local', 'share', 'applications');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'vibe-learning.desktop');
  fs.writeFileSync(f, `[Desktop Entry]\nType=Application\nName=${NAME}\nComment=问一句，AI 边讲边画一张图讲给你听\nExec="${process.execPath}" "${SERVE}"\nTerminal=false\nCategories=Education;\n`);
  fs.chmodSync(f, 0o755);
  return f;
}

// Windows 桌面在 OneDrive 里时 os.homedir()/Desktop 是错的，问系统
function desktopDir() {
  if (!WIN) return path.join(os.homedir(), 'Desktop');
  try {
    const p = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetFolderPath('Desktop')"], { encoding: 'utf8', windowsHide: true }).trim();
    if (p) return p;
  } catch { /* 用下面的 */ }
  return path.join(os.homedir(), 'Desktop');
}

// 用 PowerShell 的 WScript.Shell 做 .lnk：双击它最小化地跑 node serve.mjs，浏览器自己弹出来
function shortcut(lnk) {
  const ico = makeIcon();
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const ps = [
    '$ErrorActionPreference = "Stop"',
    '$ws = New-Object -ComObject WScript.Shell',
    `$s = $ws.CreateShortcut(${q(lnk)})`,
    `$s.TargetPath = ${q(pickNode())}`,
    `$s.Arguments = ${q(`"${SERVE}"`)}`,
    `$s.WorkingDirectory = ${q(HERE)}`,
    '$s.WindowStyle = 7',
    '$s.Description = "Vibe Learning"',
    ico ? `$s.IconLocation = ${q(ico + ',0')}` : '',
    '$s.Save()',
  ].filter(Boolean).join('\n');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], { input: ps, stdio: 'pipe', windowsHide: true });
}

// 把 mac/icon.svg 画成 .ico（Windows 的快捷方式不认 svg）。
// 借 Edge/Chrome 的无头模式截一张透明 PNG，再原样塞进 ICO 容器。任何一步不行就不带图标，不影响使用。
function makeIcon() {
  try {
    const ico = path.join(DATA, 'icon.ico');
    if (fs.existsSync(ico) && fs.statSync(ico).size > 0) return ico;
    const svg = fs.readFileSync(path.join(HERE, 'mac', 'icon.svg'), 'utf8');
    const chrome = [
      path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(process.env.ProgramFiles || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(process.env.ProgramFiles || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env['ProgramFiles(x86)'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ].find((p) => p && fs.existsSync(p));
    if (!chrome) return '';
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-icon-'));
    const html = path.join(tmp, 'icon.html');
    const png = path.join(tmp, 'icon.png');
    fs.writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:transparent}svg{width:256px;height:256px;display:block}</style>${svg}`);
    execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=256,256', '--default-background-color=00000000', `--screenshot=${png}`, 'file:///' + html.replace(/\\/g, '/')], { stdio: 'ignore', timeout: 60000, windowsHide: true });
    if (!fs.existsSync(png)) { fs.rmSync(tmp, { recursive: true, force: true }); return ''; }
    const p = fs.readFileSync(png);
    // ICO 容器：6 字节目录头 + 16 字节条目 + 原始 PNG（Vista 以后支持 PNG 压缩的图标）
    const head = Buffer.alloc(22);
    head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(1, 4);
    head.writeUInt8(0, 6); head.writeUInt8(0, 7); head.writeUInt8(0, 8); head.writeUInt8(0, 9);
    head.writeUInt16LE(1, 10); head.writeUInt16LE(32, 12);
    head.writeUInt32LE(p.length, 14); head.writeUInt32LE(22, 18);
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(ico, Buffer.concat([head, p]));
    fs.rmSync(tmp, { recursive: true, force: true });
    return ico;
  } catch { return ''; }
}

function writable(dir) {
  try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
}
