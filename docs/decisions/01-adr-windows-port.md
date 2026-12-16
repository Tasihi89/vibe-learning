# 架构决策记录 (ADR-01)：移植到 Windows

> 决策日期：2026-12-15

## 1. 背景与问题

上游程序只支持 macOS：`install.sh` 首行校验 `uname -s = Darwin`，`setup.mjs` 遇到非 darwin 直接退出，`serve.mjs` 用 `open`/`xdg-open` 开浏览器、用 `spawn('claude')` 必须靠 PATH 找到 CLI。Windows 用户没法直接装、也跑不起来。

## 2. 决策方案

1. **平台差异收敛到 4 个函数**：`serve.mjs` 的 `launchBrowser()`（Windows 走 `System32\cmd.exe /c start`，失败退 `explorer.exe`）、`killTree()`（`taskkill /T /F` 绝对路径）、`claudeCli()`（`claudePath` 配置 → PATH → WinGet 链接目录 → WinGet 包目录；`.cmd/.bat` 经 `cmd.exe` 启动）；`setup.mjs` 的 `setupWindows()`（生成 `~/.vibe-learning/open.vbs`、桌面＋开始菜单 `.lnk`、图标）。业务逻辑不写 `process.platform`。
2. **环境变量三层合并**：`process.env` < `~/.claude/settings.json` 的 `env`（`--safe-mode` 不读它，不补就会去打官方地址） < `~/.vibe-learning/settings.json` 的 `env`（只对 Vibe Learning 生效，换网关、换模型不动全局 Claude Code）。
3. **模型与思考力度可配**：`settings.json` 的 `model`、`effort` 覆盖默认的 `opus` / `high`；`effort` 写 `none` 或空串则不传 `--effort`，兼容不支持该参数的兼容网关。
4. **只动平台接口，业务逻辑保持上游原样**：新增改动不往业务逻辑里塞 `process.platform` 判断，方便后续跟随上游更新。

## 3. 约束与防踩坑警告

> ⚠️ 以下四条都是实际踩过或极易踩的：
>
> 1. **不要用 `spawn('taskkill')`、`spawn('cmd')` 这类裸名字**：PATH 被裁剪时会抛 `ENOENT` 且是异步 `error` 事件，未挂处理器会直接把服务进程打崩。一律走 `sysExe()` 拼 `System32` 绝对路径并挂 `on('error')`。
> 2. **行尾统一 LF**：仓库 `core.autocrlf=false`、`core.eol=lf`。在 Windows 上用别的工具另存为 CRLF，会让 `git diff` 变成整文件重写，评审失效。
> 3. **`--safe-mode` 会屏蔽 Claude Code 的配置**：网关卡在 `~/.claude/settings.json` 的 `ANTHROPIC_BASE_URL` 里时，必须由程序显式把 `env` 注入子进程，否则表现为「连不上 Claude」，且报错信息里看不出是配置没读到。
> 4. **不要为图省事把 `preparing` 卡死的项目删掉**：那是学习者的真实记录，先看 `topic.json` 再动，必要时只清 `preparing` 标志，正文别碰。