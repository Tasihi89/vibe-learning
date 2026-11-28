#!/usr/bin/env node
// 在 Windows 上做一个「Vibe Learning」快捷方式：双击它，和在命令行里运行 node serve.mjs 一样，
// 服务没开就在后台开起来，再用浏览器打开首页。桌面放一个，开始菜单也放一个。
// 用法：node win/make-shortcut.mjs
//
// 图标：Windows 只认 .ico，Mac 那个 icon.icns 它不认。这里拿 mac/icon.svg 用 Chromium 内核的浏览器
// 截成 256×256 的透明 PNG，再按 .ico 的格式封起来（.ico 允许直接内嵌一张 PNG）。
// 快捷方式：用一个 .lnk 指向 node.exe，参数是 serve.mjs 的路径。窗口设成最小化，
// 免得每次双击都闪一个黑框；serve.mjs 自己马上就会退出，服务在后台跑。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { IS_WIN, findBrowser } from '../platform.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.dirname(HERE);
const NAME = 'Vibe Learning';
const SVG = path.join(path.dirname(HERE), 'mac', 'icon.svg');
const ICO = path.join(HERE, 'icon.ico');

if (!IS_WIN) {
  console.error('这个脚本是给 Windows 用的。Mac 上运行 node mac/make-app.mjs。');
  process.exit(1);
}

const ico = await makeIco();
if (ico) console.log(`图标：${ico}`);
await makeShortcuts();
console.log('快捷方式做好了。桌面上双击「Vibe Learning」就能打开。');

// PowerShell 单引号字符串：里面的单引号写两遍
function q(s) {
  return String(s).replace(/'/g, "''");
}

// ---------- 图标 ----------
async function makeIco() {
  // .ico 比 icon.svg 新就不用重做
  try {
    if (fs.statSync(ICO).mtimeMs > fs.statSync(SVG).mtimeMs) return ICO;
  } catch { /* 还没有，做一份 */ }
  const browser = findBrowser();
  if (!browser) {
    console.warn('没找到 Chrome / Edge，跳过了图标（快捷方式会用 node 的默认图标）。');
    return '';
  }
  const png = path.join(HERE, '.icon-256.png');
  // 两道坑叠在一起，所以这里既不用 --screenshot，也不直接打开 .svg：
  // ① .svg 只有 viewBox（1024），浏览器按自己的尺寸渲染，256 的窗口只截到左上角一块 ⇒ 图标成半截；
  // ② 命令行 `--screenshot` 在受限环境里会被拦（连 about:blank 都截不出来），不给任何报错。
  // 所以：把 SVG 内联进一个固定 256 的页面，再用浏览器的调试协议截图（和页面测试脚本同一条路，稳）。
  const svgText = fs.readFileSync(SVG, 'utf8');
  try {
    await shotByCdp(browser, svgText, 256, png);
  } catch (e) {
    console.warn('图标没能生成（截图失败）：' + e.message);
    return '';
  }
  let data;
  try { data = fs.readFileSync(png); } catch { console.warn('图标没能生成：没有截出图片。'); return ''; }
  fs.rmSync(png, { force: true });
  if (data.length < 100) { console.warn('图标没能生成：截出来是空的。'); return ''; }
  fs.writeFileSync(ICO, pngToIco(data));
  return ICO;
}

// 把 SVG 画成 PNG：让浏览器用 canvas 自己画，再把像素取回来。
// 三轮踩坑记录（免得以后又绕回去）：
// ① 命令行 --screenshot 在受限环境里被静默拦掉（连 about:blank 都截不出来）；
// ② 直接打开 .svg 截图只截到左上角（它只有 viewBox，没有 width/height）；
// ③ 换成调试协议的 Page.captureScreenshot，页面里只要含 SVG 就卡住超时；而同一套办法截普通网页是好的。
// 所以这条路只依赖 Runtime.evaluate（一直可靠）：页面里 new Image + canvas.drawImage + toDataURL。
async function shotByCdp(browser, svgText, size, outPng) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const port = 9300 + Math.floor(Math.random() * 600);
  const prof = path.join(os.tmpdir(), 'vl-icon-' + Date.now());
  const child = spawn(browser, [
    '--headless=new', '--disable-gpu',
    `--window-size=${size},${size}`,
    `--remote-debugging-port=${port}`,
    '--user-data-dir=' + prof,
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  let ws;
  try {
    let wsUrl = '';
    for (let i = 0; i < 60 && !wsUrl; i++) {
      await sleep(200);
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const page = list.find((x) => x.type === 'page');
        if (page && page.webSocketDebuggerUrl) wsUrl = page.webSocketDebuggerUrl;
      } catch { /* 还没起来 */ }
    }
    if (!wsUrl) throw new Error('浏览器没起来');
    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('连不上浏览器')), { once: true });
    });
    let seq = 0;
    const rpc = (method, params = {}) => new Promise((res, rej) => {
      const id = ++seq;
      const timer = setTimeout(() => rej(new Error(method + ' 超时')), 25000);
      const on = (e) => {
        let m;
        try { m = JSON.parse(e.data); } catch { return; }
        if (m.id !== id) return;
        clearTimeout(timer);
        ws.removeEventListener('message', on);
        if (m.error) rej(new Error(m.error.message)); else res(m.result);
      };
      ws.addEventListener('message', on);
      ws.send(JSON.stringify({ id, method, params }));
    });
    await rpc('Runtime.enable');
    // 给 SVG 补上明确的宽高，否则它只有 viewBox 时按默认比例算，画出来会变形
    const sized = svgText.replace('<svg ', '<svg width="' + size + '" height="' + size + '" ');
    const dataUrl = 'data:image/svg+xml;base64,' + Buffer.from(sized, 'utf8').toString('base64');
    const expr = '(async () => {' +
      ' const img = new Image();' +
      ' img.src = ' + JSON.stringify(dataUrl) + ';' +
      ' await img.decode();' +
      ' const c = document.createElement("canvas"); c.width = ' + size + '; c.height = ' + size + ';' +
      ' c.getContext("2d").drawImage(img, 0, 0, ' + size + ', ' + size + ');' +
      ' return c.toDataURL("image/png");' +
      '})()';
    const r = await rpc('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    const out = r && r.result && r.result.value;
    if (!out || typeof out !== 'string' || !out.startsWith('data:image/png;base64,')) throw new Error('没画出图片');
    fs.writeFileSync(outPng, Buffer.from(out.split(',')[1], 'base64'));
  } finally {
    try { if (ws) ws.close(); } catch { /* 已经断了 */ }
    try { child.kill(); } catch { /* 已经退了 */ }
    await sleep(300);
    try { fs.rmSync(prof, { recursive: true, force: true }); } catch { /* 还被占着 */ }
  }
}

// 一张 256×256 的 PNG 装进 .ico 的容器里。.ico 允许这样放，Windows 10 认。
function pngToIco(png) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0); // 保留
  head.writeUInt16LE(1, 2); // 1 = 图标
  head.writeUInt16LE(1, 4); // 只有一张
  const entry = Buffer.alloc(16);
  entry.writeUInt8(0, 0); // 宽 256 写成 0
  entry.writeUInt8(0, 1); // 高 256 写成 0
  entry.writeUInt8(0, 2); // 调色板
  entry.writeUInt8(0, 3); // 保留
  entry.writeUInt16LE(1, 4); // 平面数
  entry.writeUInt16LE(32, 6); // 每像素 32 位
  entry.writeUInt32LE(png.length, 8); // 图片多大
  entry.writeUInt32LE(22, 12); // 从第 22 个字节开始
  return Buffer.concat([head, entry, png]);
}

// ---------- 快捷方式 ----------
// Windows 是按「路径」缓存图标缩略图的：同一个 icon.ico 内容换了，桌面还可能显示旧的
// （踩过：改了图标，桌面一直是上一版的错误图）。所以给快捷方式用一份文件名带内容指纹的副本——
// 内容一变，路径就变，缓存自然失效，不用去删系统图标缓存。
function iconForLink(icoPath) {
  const hash = crypto.createHash('sha1').update(fs.readFileSync(icoPath)).digest('hex').slice(0, 8);
  const out = path.join(HERE, 'icon-' + hash + '.ico');
  if (!fs.existsSync(out)) fs.copyFileSync(icoPath, out);
  for (const f of fs.readdirSync(HERE)) {
    if (!/^icon-[0-9a-f]{8}.ico$/.test(f)) continue;
    const p = path.join(HERE, f);
    if (p === out) continue;
    try { fs.rmSync(p, { force: true }); } catch { /* 被占用也无所谓 */ }
  }
  return out;
}

// 用 PowerShell 的 WScript.Shell 建 .lnk（Windows 没有别的正规办法）。
// 桌面路径让 PowerShell 自己问系统要，这样 OneDrive 把桌面挪走了也不会放错地方。
async function makeShortcuts() {
  const values = {
    NODE: process.execPath,
    SERVE: path.join(REPO, 'serve.mjs'),
    DIR: REPO,
    ICON: fs.existsSync(ICO) ? iconForLink(ICO) : process.execPath,
    NAME,
  };
  const ps = `
$ErrorActionPreference = 'Stop'
$ws = New-Object -ComObject WScript.Shell
$dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))
foreach ($d in $dirs) {
  if (-not $d) { continue }
  if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
  $lnk = Join-Path $d '${values.NAME}.lnk'
  $sc = $ws.CreateShortcut($lnk)
  $sc.TargetPath = '${q(values.NODE)}'
  $sc.Arguments = '"${values.SERVE.replace(/"/g, '""')}"'
  $sc.WorkingDirectory = '${q(values.DIR)}'
  $sc.IconLocation = '${q(values.ICON)},0'
  $sc.WindowStyle = 7
  $sc.Description = '${values.NAME}：问一句，AI 边讲边画一张图'
  $sc.Save()
  $chk = $ws.CreateShortcut($lnk)
  Write-Output ($lnk + '|ARGS=' + $chk.Arguments + '|ICON=' + $chk.IconLocation + '|DESC=' + $chk.Description)
}
`;
  const out = execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    // -EncodedCommand 走 UTF-16，路径里有中文也不会乱码
    '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64'),
  ], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  for (const line of out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) console.log(`快捷方式：${line}`);
}
