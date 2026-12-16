# Windows 移植说明

> 更新日期：2026-12-15

上游 `Tasihi89/vibe-learning` 只支持 macOS。本分支在同一份代码里加了 Windows 分支，Mac 路径保持原样。

## 一、改了哪些文件

| 文件 | 改动 |
| :--- | :--- |
| `serve.mjs` | 新增 `IS_WIN`、`sysExe()`、`launchBrowser()`、`killTree()`、`claudeCli()`、`claudeEnv()`、`vlEnv()`、`modelName()`、`effortLevel()`；`startAgent()` 改用解析出的 CLI 与可配置模型/力度；后台起服务加 `windowsHide` |
| `setup.mjs` | 拆成 `setupMac()` 与 `setupWindows()`；Windows 分支生成静默启动器与快捷方式；Node 解析排除临时运行时；收尾文案按平台区分 |
| `SKILL.md` | 命令改成 Windows 可用（`node serve.mjs`、`curl.exe --noproxy '*'`），补排错项与「Windows 版改了什么」 |
| `README.md` | 加「Windows」安装段 |
| `win/icon.ico` | 多尺寸图标（16–256），由 `win/make-icon.ps1` 生成 |
| `win/make-icon.ps1` | 用 System.Drawing 画图标并打包 ICO |
| `win/screenshot-win.png` | Windows 上首页实际渲染的截图 |

## 二、行为差异

- **打开浏览器**：Mac `open`，Linux `xdg-open`，Windows `%SystemRoot%\System32\cmd.exe /c start "" <url>`，失败退 `explorer.exe <url>`。
- **结束进程**：Mac/Linux `SIGTERM`；Windows `taskkill /pid <pid> /T /F`（连子进程一起收）。
- **找 Claude Code**：`~/.vibe-learning/settings.json` 的 `claudePath` → `PATH` → `%LOCALAPPDATA%\Microsoft\WinGet\Links` → `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Anthropic.ClaudeCode*\claude.exe`。`.cmd/.bat` 一律经 `cmd.exe` 起。
- **环境变量优先级**：`process.env` < `~/.claude/settings.json` 的 `env` < `~/.vibe-learning/settings.json` 的 `env`。
- **模型**：默认 `--model opus --effort high`；可在 `settings.json` 用 `{"model": "…", "effort": "…"}` 覆盖，`effort` 为 `none` 时不传该参数（兼容不吃这个参数的第三方网关）。

## 三、Windows 上的配置文件

```json
// ~/.vibe-learning/settings.json（可选，只影响 Vibe Learning）
{
  "readAnywhere": false,
  "claudePath": "C:\\path\\to\\claude.exe",
  "model": "opus",
  "effort": "high",
  "env": {
    "ANTHROPIC_BASE_URL": "https://ark.cn-beijing.volces.com/api/coding",
    "ANTHROPIC_AUTH_TOKEN": "<ARK_API_KEY>",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "doubao-seed-code-preview-latest"
  }
}
```

> 换火山方舟（豆包模型）走的是它的 Anthropic 兼容入口，代码不用改，只填上面这段 `env`。走自建网关同理，把 `ANTHROPIC_BASE_URL` 指过去即可。

## 四、怎么跑、怎么测

```
# 打开（服务起来后自己开浏览器）
node serve.mjs

# 确认服务
curl.exe -s --noproxy '*' http://127.0.0.1:4178/__vl

# 关闭
node serve.mjs stop

# 重做快捷方式 / 图标
node setup.mjs
```

隔离测试（不碰真实数据）：

```
$env:VIBE_LEARNING_HOME='<临时目录>'; $env:VIBE_LEARNING_PORT=4188; node serve.mjs run
```

无头截图：`"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --headless=new --screenshot=<文件> --window-size=1440,900 http://127.0.0.1:4178/`

## 五、实测记录（2026-12-15）

- 服务：`/__vl` 正常，`/` 200（约 20 KB），`/api/home` 正常。
- 开题管道：用假 CLI 跑 `/api/new`，`topic.json` 的 title/scope/brief/starters 全部落盘。
- 流式回答：`/api/ask` 逐段输出 NDJSON，末尾 `{"done":true}`。
- 删除：项目移入 `_deleted/<时间戳>-<slug>`，可恢复。
- 启动路径：`wscript open.vbs` 起服务成功，`server.log` 有记录，浏览器打开。
- 真实 CLI：`claude.exe` 能找到、能传参、能解析流；本机网关未启动时 183 秒后返回 `{"error":"network"}`。
- 未验证：真实模型的完整回答（缺少可用网关或 ARK key）。