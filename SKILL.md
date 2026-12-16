---
name: vibe-learning
description: 打开 Vibe Learning：一个在本机网页里学东西的小程序，问一句，AI 边讲边画一张图讲给你听。Mac 和 Windows 都能跑。用户说「/vibe-learning」「打开 Vibe Learning」「打开学习页」「我想学 X」「用 Vibe Learning 学 X」「Vibe Learning 怎么用」「更新 Vibe Learning」「让 Vibe Learning 能读我电脑上的文件」「Vibe Learning 打不开 / 报错」「卸载 Vibe Learning」时使用。
---

# Vibe Learning

这个 skill 所在的文件夹（上面写的 Base directory，一般是 `~/.claude/skills/vibe-learning` 或 `~/.agents/skills/vibe-learning`）就是整个程序。学是在浏览器的网页里学，Claude Code 只负责打开、更新、修问题。跟用户说话用中文、用大白话，不讲技术细节，除非他问。

下面的命令里，`$VL` 指这个文件夹。**先看平台**：Windows 用 `node "$VL/serve.mjs"` 起服务、用桌面快捷方式打开；Mac 走 `open -a "Vibe Learning"`。

## 打开

Windows：

```
node "$VL/serve.mjs"
```

它会把服务在后台起来，再用默认浏览器打开首页。只想确认服务在跑：

```
curl.exe -s --noproxy '*' http://127.0.0.1:4178/__vl
```

Mac：

```
open -a "Vibe Learning"
```

找不到这个应用，运行 `node "$VL/setup.mjs"` 重新做图标、打开首页（没有 `node` 命令，就用 `~/.vibe-learning/_node/bin/node`）。

打开以后，用一两句话告诉他首页在浏览器里开好了。他是第一次用、或者问怎么用，照下面「怎么用」讲给他。

## 我想学 X

先照「打开」把服务开起来，等 `curl.exe -s --noproxy '*' http://127.0.0.1:4178/__vl` 有回应，再替他开一个项目（`<他的原话>` 照原样放进 JSON）：

```
curl.exe -s --noproxy '*' -X POST -H "Content-Type: application/json" -H "Origin: http://127.0.0.1:4178" -d "{\"q\":\"<他的原话>\"}" http://127.0.0.1:4178/api/new
```

拿到 `slug` 后打开 `http://127.0.0.1:4178/<slug>/?ask=<他的原话，URL 编码>`，页面会自己开始回答这句话。Windows 上用 `start "" "http://..."` 打开，Mac 上用 `open "http://..."`。告诉他回答在浏览器里。

## 怎么用（讲给他听）

- 在首页写一句想学的东西，按回车。AI 一边讲一边画图；有先后的事，图会分几页，点「下一步」往下翻。
- 哪一段没看懂，用鼠标选中它，点「问 Claude」，问答会挂在旁边；还能在旁边接着追问，或者点开成一整页。
- 想看看自己懂没懂：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍，AI 会把他讲的画出来、帮他改对。改好的图能收进首页的「思维模型」。
- 用的是他自己 Claude Code 的额度，每个回答用 Opus，比平时聊天花得多。学习记录只存在这台电脑的 `~/.vibe-learning/` 里。

## 更新

Mac：

```
bash "$VL/install.sh"
```

Windows：重新下载这个仓库，覆盖 `$VL`（学习记录在 `~/.vibe-learning/`，不动）。覆盖完运行 `node "$VL/setup.mjs"` 重做快捷方式。

## 让它能读电脑上的文件

页面上的 AI 默认只读得到每个学习项目自己的文件夹。他想让它讲自己电脑上的代码、软件、设置时，先用一句话说清：打开以后它能读这台电脑上的所有文件；它也会上网查资料，网页里万一藏着骗 AI 的话，可能被骗去读私人文件。他同意了，在 `~/.vibe-learning/settings.json` 里写 `{"readAnywhere": true}`（文件已经有别的内容就只加这一项），下一次提问起生效。想关掉，删掉这一项。

## 出问题

- **点图标没反应、首页打不开**：Windows 上直接双击 `~/.vibe-learning/open.vbs`；还不行运行 `node "$VL/serve.mjs"` 看它说什么。日志在 `~/.vibe-learning/server.log`。端口被占了，告诉他是哪个程序占的（换端口用环境变量 `VIBE_LEARNING_PORT`）。
- **页面上说「找不到 claude 命令」**：Claude Code 换了位置或者重装过。程序会自己找 PATH 和 WinGet 里的 `claude.exe`；还找不到就在 `~/.vibe-learning/settings.json` 里写 `{"claudePath": "C:\\完整路径\\claude.exe"}`。
- **页面上说「没有登录」**：让他在终端运行 `claude`，照提示登录。
- **页面上说「连不上 Claude」**：先看他自己的 Claude Code 现在能不能用。用自建网关的（`~/.claude/settings.json` 里 `ANTHROPIC_BASE_URL` 指到本机），网关没开就是这个错——把网关开起来再问。程序会把 `~/.claude/settings.json` 的 `env` 补进子进程，所以网关地址、token 跟着他的配置走。
- **用量到上限**：等额度恢复再问。

## 卸载

先 `node "$VL/serve.mjs" stop`，再删掉桌面和开始菜单里的「Vibe Learning」快捷方式（Mac 上是「应用程序」里的 `Vibe Learning.app` 和桌面上的快捷方式）、`~/.vibe-learning/open.vbs` 和 `$VL` 这个文件夹。学习记录在 `~/.vibe-learning/`，要不要删问他。

## 改它 / Windows 版改了什么

想改页面、回答的样子，或者换成别的 AI，在 `$VL` 里开一个 Claude Code 会话，先读 `AGENTS.md`。调用 AI 的地方只有一处：`serve.mjs` 里的 `startAgent()`。

相对上游（只支持 Mac 的原版）改了这几处：

- `serve.mjs`：打开浏览器按平台分派（Windows 走 `System32\cmd.exe /c start`，失败退到 `explorer.exe`）；结束进程在 Windows 上用 `taskkill /T /F` 的绝对路径（不依赖 PATH）；`claude` 改成自动定位（`settings.json` 的 `claudePath` → PATH → WinGet 链接目录 → WinGet 包目录），`.cmd`/`.bat` 经 `cmd.exe` 启动；把 `~/.claude/settings.json` 的 `env` 补进子进程（`--safe-mode` 不读它，不补会去打官方地址）。
- `setup.mjs`：加了 Windows 分支——生成静默启动器 `~/.vibe-learning/open.vbs`、桌面和开始菜单快捷方式、图标；Mac 那套 `.app` 逻辑原样保留。
- `win/icon.ico`、`win/make-icon.ps1`：Windows 图标和生成它的脚本。