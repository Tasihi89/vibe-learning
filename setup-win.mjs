// Vibe Learning：Windows 上装好以后做的事（对应 macOS 的 setup.mjs）。
// 做：检查 Claude Code 在不在、做桌面和开始菜单快捷方式、打开首页、打印用法。
// 单独再运行也可以：node setup-win.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NAME = 'Vibe Learning';
const NO_OPEN = process.env.VIBE_LEARNING_NO_OPEN === '1';
const DESKTOP = process.env.VIBE_LEARNING_DESKTOP || path.join(os.homedir(), 'Desktop');
const START_MENU = process.env.VIBE_LEARNING_START_MENU || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const LAUNCHER = path.join(HERE, 'vibe-learning.cmd');

if (process.platform !== 'win32') {
  console.error('这个脚本只给 Windows 用。macOS 用 install.sh / setup.mjs。');
  process.exit(1);
}

const node = process.execPath;
const has = spawnSync('where.exe', ['claude.cmd'], { encoding: 'utf8', windowsHide: true });
const claude = String(has.stdout || '').trim().split(/\r?\n/).filter(Boolean)[0];
// 没有 Claude Code 也照样能用：数据目录里配了接口就走接口
const dataHome = process.env.VIBE_LEARNING_HOME || path.join(os.homedir(), '.vibe-learning');
let llm = null;
try { llm = JSON.parse(fs.readFileSync(path.join(dataHome, 'llm.json'), 'utf8')); } catch { /* 没配 */ }

// 启动器：点它 = node serve.mjs
fs.writeFileSync(LAUNCHER, [
  '@echo off',
  'setlocal',
  `"${node}" "%~dp0serve.mjs" %*`,
  'if errorlevel 1 pause',
  '',
].join('\r\n'), 'utf8');

function shortcut(dir, file) {
  fs.mkdirSync(dir, { recursive: true });
  const ps = [
    '$ws = New-Object -ComObject WScript.Shell',
    `$s = $ws.CreateShortcut('${path.join(dir, file).replace(/'/g, "''")}')`,
    `$s.TargetPath = '${LAUNCHER.replace(/'/g, "''")}'`,
    `$s.WorkingDirectory = '${HERE.replace(/'/g, "''")}'`,
    '$s.WindowStyle = 7',
    `$s.Description = '${NAME}'`,
    '$s.Save()',
  ].join('; ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`做快捷方式失败：${(r.stderr || '').slice(-300)}`);
}

const made = [];
try { shortcut(DESKTOP, NAME + '.lnk'); made.push('桌面'); } catch (e) { console.error(e.message); }
try { shortcut(START_MENU, NAME + '.lnk'); made.push('开始菜单'); } catch (e) { console.error(e.message); }

if (!NO_OPEN) {
  const r = spawnSync(node, [path.join(HERE, 'serve.mjs')], { cwd: HERE, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) console.error((r.stderr || r.stdout || '').slice(-500));
}

console.log('');
console.log(`装好了${made.length ? '，快捷方式在：' + made.join('、') : '（快捷方式没做出来，可以直接双击 vibe-learning.cmd）'}`);
console.log('');
console.log('用法：');
console.log('  打开：双击桌面上的「Vibe Learning」，或者在浏览器里访问 http://127.0.0.1:4178/');
console.log('  学：首页写一句想学什么，回车。有先后的事，图会分页，点「下一步」往下翻。');
console.log('  追问：哪段没看懂，选中它，点「问 Claude」。');
console.log('  复述：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍。');
console.log('');
if (claude) console.log(`回答用的是这台电脑上的 Claude Code：${claude}`);
else if (llm && llm.model) console.log(`回答走 ${llm.baseURL} 的 ${llm.model}（配置在 ${path.join(dataHome, 'llm.json')}）`);
else {
  console.log('注意：还没找到可用的 AI，页面能打开，但提问会失败。两条路：');
  console.log('  1) 装 Claude Code：npm install -g @anthropic-ai/claude-code，然后 claude 登录一次；');
  console.log('  2) 在 ' + path.join(dataHome, 'llm.json') + ' 里写 {"baseURL":"https://api.deepseek.com","model":"deepseek-chat","apiKey":"sk-…"}。');
}
