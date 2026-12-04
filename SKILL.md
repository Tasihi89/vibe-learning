---
name: vibe-learning
description: 在 Windows 或 Mac 上打开 Vibe Learning，用本地学习页边讲边画，或协助配置、更新、排查和卸载。用户点名 Vibe Learning、要求用它学某个主题，或已在讨论该学习页并想开新题时使用。
---

# Vibe Learning

这个 skill 所在的文件夹（这份 SKILL.md 所在的目录，一般是 `~/.codex/skills/vibe-learning`）就是整个程序。学是在浏览器的网页里学，Codex 只负责打开、更新、修问题。跟用户说话用中文、用大白话，不讲技术细节，除非他问。

下面的命令里，`$VL` 指这份 SKILL.md 所在的文件夹。优先使用当前环境的 `node`。如果找不到，且安装器下载过专用 Node，请用 `~/.vibe-learning/_node/bin/node` 运行同一条命令。

使用当前会话已有的权限。本机服务默认监听 `127.0.0.1:4178`。如果沙箱确实拦住了请求的操作，并且宿主允许申请额外权限，只为这一步申请，说明需要访问的地址或目录。

## 打开

Windows：用安装目录中的专用 Node 运行服务，不执行 Mac 的 `open` 命令：

```powershell
& "$VL/_node/node.exe" "$VL/serve.mjs"
```

找不到快捷方式时，运行同一 Node 下的 `setup-windows.mjs`。Windows 的安装、更新、文件范围和卸载步骤见 [Windows 说明](docs/windows.md)。

Mac：

```
open -a "Vibe Learning"
```

它会在后台开好本机服务（`http://127.0.0.1:4178`），再在浏览器里打开首页。找不到这个应用，运行 `node "$VL/setup.mjs"` 重新做图标、打开首页。

打开以后，用一两句话告诉他首页在浏览器里开好了。他是第一次用、或者问怎么用，照下面「怎么用」讲给他。

## 我想学 X

Windows：通过 UTF-8 标准输入传问题；把 here-string 内的文字换成用户原话，选择不会出现在问题中独占一行的结束标记，避免插值。

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
@'
用户原话
'@ | & "$VL/_node/node.exe" "$VL/serve.mjs" --ask
```

Mac：

运行 `node "$VL/serve.mjs" --ask`，通过标准输入传入用户的问题。命令会启动本机服务、创建一个学习项目并直接打开学习页。用 shell 时，使用带单引号的 here-document，选一个不会在问题里单独占一行的结束标记。例如：

```
node "$VL/serve.mjs" --ask <<'VIBE_QUESTION_END'
为什么 "hello" 和 'hello' 在这里效果一样？
VIBE_QUESTION_END
```

把示例问题换成用户的原话，保留其中的引号和换行。页面打开后会自动提问。若项目已创建但浏览器没能打开，使用命令给出的原地址继续。

## 怎么用（讲给他听）

- 在首页写一句想学的东西，按回车。AI 一边讲一边画图；有先后的事，图会分几页，点「下一步」往下翻。
- 哪一段没看懂，用鼠标选中它，点「问 Codex」，问答会挂在旁边；还能在旁边接着追问，或者点开成一整页。
- 想看看自己懂没懂：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍，AI 会把他讲的画出来、帮他改对。改好的图能收进首页的「思维模型」。
- 用的是他自己 Codex 的额度和默认模型，每个回答都用高思考力度认真想，比平时聊天花得多。学习记录只存在这台电脑的 `~/.vibe-learning/` 里。

## 更新

Windows：从新版源码目录运行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\install-windows.ps1`，使用原先的 `-Destination` 和数据环境变量。不要运行下面的 Mac 安装命令。完整参数见 [Windows 说明](docs/windows.md)。

Mac：

拿到新版的文件夹后，运行新版文件夹里的 `install.sh`：

```
bash <新版文件夹>/install.sh
```

会把程序复制到 `~/.codex/skills/vibe-learning/`、重新做图标、重启服务，学习记录不动。如果 `$VL` 是用 git 装的（里面有 `.git`），直接 `bash "$VL/install.sh"` 就行，它会先拉最新的；不是的话，这样运行只会重新做图标、重启服务。跑完把最后那段「装好了」的话照着告诉他。

## 让它能读电脑上的文件

Windows：默认由宿主文件工具检查路径，仅可读项目和 `sources` 的本地资料，只可写 `files/`，命令工具关闭。`readAnywhere` 只放宽读取范围。Mac 的实现如下。

默认提示词要求 AI 仅读取当前学习项目的文件夹和材料中列出的路径。沙箱没有把可读范围锁定在这些路径。回答问题时，沙箱允许写入项目的 `files/` 和系统临时目录。开题时使用只读模式。

他想让它讲自己电脑上的代码、软件、设置时，先用一句话说清：打开以后它会去读这台电脑上相关的文件；它也会上网查资料，网页里万一藏着骗 AI 的话，可能被骗去读私人文件。他同意了，在 `~/.vibe-learning/settings.json` 里写 `{"readAnywhere": true}`（文件已经有别的内容就只加这一项），下一次提问起生效。想关掉，删掉这一项。

## 换模型、换思考力度

默认用他 Codex 设置里的模型，思考力度 high。想换，在 `~/.vibe-learning/settings.json` 里加 `"model": "<模型名>"`、`"effort": "medium"`（可选 `minimal`、`low`、`medium`、`high`、`xhigh`），下一次提问起生效。跟他说：力度调低会快一些，但回答格式更容易写坏，页面上会丢字、丢图。

## 出问题

- **点图标没反应、首页打不开**：运行 `node "$VL/serve.mjs"` 看它说什么；日志在 `~/.vibe-learning/server.log`。端口被占了，告诉他是哪个程序占的。
- **页面上说「找不到 codex 命令」**：Codex 命令行换了位置或者重装过，运行 `node "$VL/setup.mjs"` 重新做图标。
- **页面上说「Codex 没有登录」**：让他在终端运行 `codex login`，照提示登录。
- **页面上说「连不上 OpenAI」**：先看终端里的 Codex 能不能用。他上网要开代理的话，让他打开代理；代理写在 `~/.zshrc` 里的，图标每次打开会自己读到，改过代理要重新点一下图标（服务已经开着的，先运行 `node "$VL/serve.mjs" stop`）。
- **页面上说「设置里的模型用不了」**：`settings.json` 里的 `model` 写错了或者他的账号用不了，删掉或换一个。
- **用量到上限**：等额度恢复再问。
- **Codex 升级以后页面答不出来、一直转、报奇怪的错**：页面是通过 `codex app-server` 接 Codex 的，新版本可能改了接口。先看 `~/.vibe-learning/server.log`，再读 `$VL/AGENTS.md` 的「Codex 怎么接的」，照着改 `serve.mjs` 的 `startAgent()`。

## 卸载

Windows：先用专用 Node 运行 `serve.mjs stop`，再移除安装目录和指向该目录 `start-windows.vbs` 的桌面及开始菜单快捷方式。学习记录默认保留，删除前询问用户。Mac：

先 `node "$VL/serve.mjs" stop`，再删掉「应用程序」里的 `Vibe Learning.app`、桌面上的「Vibe Learning」快捷方式和 `$VL` 这个文件夹。学习记录在 `~/.vibe-learning/`，要不要删问他。

## 改它

想改页面、回答的样子，在 `$VL` 里开一个 Codex 会话，先读 `AGENTS.md`。
