# Windows 版说明

macOS 那一套（`install.sh`、`setup.mjs`、`mac/make-app.mjs`）原样留着，没动。Windows 走另外三个文件：

| 文件 | 作用 |
|---|---|
| `install.ps1` | 装：复制到 `%USERPROFILE%\.claude\skills\vibe-learning\`，检查 Node ≥ 18，再跑 `setup-win.mjs` |
| `setup-win.mjs` | 做桌面和开始菜单快捷方式、写启动器 `vibe-learning.cmd`、打开首页、打印用法 |
| `serve.mjs`（改了两处） | 打开浏览器、起 AI 进程，改成跨平台 |

## 装

在本目录打开 PowerShell：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
```

可选参数：`-Target <目录>`（装到别处）、`-NoOpen`（不打开浏览器）、`-Force`（目标已有内容时覆盖）。

装完双击桌面「Vibe Learning」，或者浏览器访问 `http://127.0.0.1:4178/`。

## 依赖

- Node 18 以上（不走自带 Node 下载，直接用系统里装好的）。
- `claude`（Claude Code）：`npm install -g @anthropic-ai/claude-code`，然后 `claude` 登录一次。没有它页面能开，提问会报 `no_cli`。
- 想换别的命令行 AI：设环境变量 `VIBE_LEARNING_AGENT` 指向那个命令（会经 shell 启动，系统提示改写进 stdin）。

## 两处改动为什么这么做

1. **打开浏览器**：Windows 没有 `open`/`xdg-open`，`start` 是 cmd 内建命令，参数摆法特殊（标题参数必须给一个空串）。所以包成 `cmd.exe /d /s /c start "" <url>`。
2. **起 claude**：`npm i -g` 生成的 `claude.cmd` 是个 shim，直接 `spawn('claude', [...])` 会因为 `.cmd` 必须过 shell 而失败；过 shell 又会被 `-p` 那一串带空格和中文的参数拆坏。所以先 `where claude.cmd`，把 shim 里指向的 js 入口挖出来，用 `process.execPath` 直接跑 —— 参数原样进，不经 cmd。挖不到才退回 shell，那时把系统提示并进 stdin，只留简单开关参数。

## 还没做

- `check.mjs`、`e2e.mjs` 里 Chrome 的路径还是 macOS 的（`/Applications/Google Chrome.app/...`），在 Windows 上跑要先改。
- 没有 `.ico` 图标：快捷方式用的是 Node 的图标。
- 没做「自动下载一份 Node 放进数据目录」，要求系统里已经有 Node。
