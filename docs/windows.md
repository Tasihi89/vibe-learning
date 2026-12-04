# Windows 安装和维护

这是基于 [Tasihi89/vibe-learning 的 codex 分支](https://github.com/Tasihi89/vibe-learning/tree/codex) 的 Windows 扩展。学习页面、备注、复述、模型收藏和数据格式沿用上游。Mac 继续使用原有 `install.sh`。

## 准备

- Windows 10/11，PowerShell 5.1 或更高版本。
- 安装并登录 Codex：可以使用 Windows 桌面版附带的 `codex.exe`，或通过 `npm install -g @openai/codex` 安装 CLI 后运行 `codex login`。
- 能访问 GitHub、nodejs.org 和你使用的模型服务。安装器不会代替你登录，也不收集或写入账号凭据。

Windows 适配通过 Codex 的实验性 app-server 接口工作。已验证 Codex CLI `0.173.0-alpha.4.1`；其他版本可能需要调整接口，发生错误时请附上版本号及去掉私人信息的错误日志。

## 安装

从仓库下载 ZIP 并解压，或运行：

```powershell
git clone https://github.com/A-DG-L/vibe-learning.git
cd vibe-learning
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-windows.ps1
```

安装器使用源码所在文件夹，不会把 `.git`、开发缓存或个人配置一起复制。默认安装到 `%USERPROFILE%\.codex\skills\vibe-learning`；设置过 `CODEX_HOME` 时安装到其 `skills` 子目录。安装后可点击桌面或开始菜单中的 **Vibe Learning**，也可以在 Codex 中说“打开 Vibe Learning”。

系统 Node 低于 22 或不存在时，安装器下载官方 Node.js 22，核对 SHA-256，独立放进安装目录的 `_node/`。已有 Node 22 以上时会复制可执行文件供此应用单独使用。不会修改系统 PATH，不需要管理员权限。通过 npm 安装 Codex 本身仍需要你准备 Node/npm，桌面版用户不需要这一项。

指定安装目录、数据目录和端口：

```powershell
$env:VIBE_LEARNING_HOME = 'F:\VibeLearningData'
$env:VIBE_LEARNING_PORT = '4178'
powershell -NoProfile -ExecutionPolicy Bypass -File .\install-windows.ps1 -Destination 'F:\Apps\VibeLearning'
```

快捷方式会记住安装时选择的数据目录和端口。自选目录里的程序可以直接使用；要让 Codex 自动发现其中的 skill，需要把该目录纳入 Codex 的技能发现目录。默认安装位置已包含这一步。

可选参数：

| 参数 | 用途 |
|---|---|
| `-Source <目录>` | 从另一个已下载的源码目录安装 |
| `-Destination <目录>` | 选择程序安装位置 |
| `-NodeExe <node.exe>` | 使用本机指定的 Node 22 以上运行时 |
| `-NoOpen` | 创建快捷方式但暂不打开首页 |
| `-NoShortcuts` | 不创建桌面和开始菜单快捷方式 |
| `-Repo owner/repo -Ref branch` | 本地没有完整源码时，从指定 GitHub 仓库和分支下载 |

## 使用和设置

学习记录默认保存在 `%USERPROFILE%\.vibe-learning`。输入主题即可学习，选中文字点“问 Codex”可以追问，回答右上角可以复述，复述图可以收藏。提问和后台开题会使用自己的 Codex 额度。模型默认沿用 Codex 设置，思考力度默认 `high`；可在数据目录的 `settings.json` 中调整 `model` 和 `effort`。

Windows 上，页面 AI 的命令、图片读取、插件、MCP 和技能工具关闭。项目资料通过宿主的 `read_file` 和 `list_files` 工具读取，笔记通过 `write_file` 写入项目 `files/`。宿主检查目录穿越、符号链接与 Windows junction，不允许写项目元数据或批准资料目录。默认可读项目和 `topic.json` 的 `sources` 本地路径；`readAnywhere: true` 放宽读取范围，写入范围仍限于 `files/`。读取整台电脑前，应了解网页中的不可信指令可能诱导读取私人文件。此实现的文件工具读取 UTF-8 文本，单个文件上限 512 KB；不直接解析 PDF 或 Office 文档。

Mac 上的后端和文件访问规则沿用上游 Codex 分支，见 README；Windows 的宿主文件工具不改变 Mac 后端。

## 更新与故障排查

从自己的 Fork 获取新版本后，再运行安装脚本。已有安装必须带本安装器的识别标记；其他同名目录会被拒绝覆盖。个人学习记录存放在独立数据目录，更新不覆盖它。

- 首页打不开：运行 `& '<安装目录>\_node\node.exe' '<安装目录>\serve.mjs' run` 查看错误，日志在数据目录的 `server.log`。
- Codex 找不到：安装器支持 PATH 中的原生 `codex.exe`、npm 的 `codex.cmd`，以及 Microsoft Store 安装的 Codex 桌面版。也可设置 `VIBE_LEARNING_CODEX` 为 `codex.exe`、`codex.js` 或标准 npm shim 的完整路径，再运行安装器。npm shim 通过 Node 运行对应 JS 入口，不把提问内容交给命令 shell。
- Codex 更新后出错：重新运行安装器以刷新 CLI 路径；检查 `codex --version`，接口变化时参考 AGENTS.md。
- 登录或用量错误：检查 Codex 本身是否可用，必要时运行 `codex login`。
- 停止服务：`& '<安装目录>\_node\node.exe' '<安装目录>\serve.mjs' stop`。它只关闭当前端口上的 Vibe Learning 及其子进程，不会全局结束其他 Codex 会话。

卸载时先停止服务，再移除程序目录和对应快捷方式。学习记录可单独备份并保留。

## 开发验证

`npm test` 使用本地模拟 app-server 检查流式输出、文件读写范围、认证失败、提前退出、取消和 npm shim 解析，不访问账号或消耗额度。GitHub Actions 在 Windows、macOS、Linux 上运行这些测试；它不执行真实模型提问。

真实模型和浏览器验证应使用独立数据目录及端口。`node e2e.mjs <地址> <问题> <截图目录> 240` 会消耗 Codex 额度，`node check.mjs <项目目录>` 检查四种窗口尺寸。浏览器脚本可通过 `CHROME` 指定 Chrome 或 Edge 路径。
