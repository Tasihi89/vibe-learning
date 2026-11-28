# Vibe Learning：在 Windows 上安装，或者更新到最新。
#
# 用法（在这个文件夹里打开 PowerShell，然后运行）：
#   .\install.ps1                  装到 %LOCALAPPDATA%\Programs\VibeLearning
#   .\install.ps1 -NoOpen          装好但不自动打开浏览器
#   .\install.ps1 -FromGitHub      不用这份代码，从 GitHub 上下载最新的
#   .\install.ps1 -Source <文件夹>  从指定的文件夹装（改代码时用）
#   .\install.ps1 -Dir <文件夹>     装到别的地方
#
# 做的事：
#   1. 确认这台电脑上装了 Claude Code
#   2. 把程序放到 %LOCALAPPDATA%\Programs\VibeLearning\
#   3. 找一个 18 版以上的 Node（Claude Code 是 npm 装的，一般都有）
#   4. 运行 setup.mjs：做图标、在桌面和开始菜单放快捷方式、打开首页
# 学习记录在 %USERPROFILE%\.vibe-learning\，更新时不动。
#
# 默认装的是「这个脚本所在的这份代码」，不是网上的：改过代码、还没推到 GitHub 的时候也能装上。
[CmdletBinding()]
param(
  [string]$Source,
  [string]$Dir,
  [string]$Repo = 'Tasihi89/vibe-learning',
  [string]$Branch = 'main',
  [switch]$FromGitHub,
  [switch]$NoOpen
)
$ErrorActionPreference = 'Stop'
# 关掉进度条：它会把一堆 CLIXML 垃圾混进输出里，看着像报错
$ProgressPreference = 'SilentlyContinue'

function Step($msg) { Write-Host ""; Write-Host "[ $msg ]" -ForegroundColor Cyan }
function Fail($msg) { Write-Host ""; Write-Host "[x] 没装好：$msg" -ForegroundColor Red; exit 1 }

if ($env:OS -ne 'Windows_NT') { Fail '这个脚本是给 Windows 用的。Mac 上运行 install.sh。' }

if (-not $Dir) { $Dir = Join-Path $env:LOCALAPPDATA 'Programs\VibeLearning' }
if (-not $Source -and -not $FromGitHub) {
  # 脚本所在的文件夹就是一个完整的程序 → 直接装这份
  if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'serve.mjs')) { $Source = $PSScriptRoot }
}

# ---------- 1. Claude Code ----------
Step '检查 Claude Code'
$claudeCmd = Get-Command claude -ErrorAction SilentlyContinue
if (-not $claudeCmd) {
  Fail '这台电脑上找不到 Claude Code。先装好它并登录（npm i -g @anthropic-ai/claude-code，然后运行 claude 照提示登录），再运行一次。'
}
Write-Host "  找到了：$($claudeCmd.Source)"

# ---------- 2. Node ----------
Step '检查 Node'
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Fail '找不到 Node。Claude Code 一般是 npm 装的，那个 npm 会带一个 Node；也可以用 winget install OpenJS.NodeJS.LTS 装一个，再运行一次。'
}
$node = $nodeCmd.Source
$nodeMajor = & $node -p "process.versions.node.split('.')[0]"
if ([int]$nodeMajor -lt 18) {
  Fail "Node 太旧了（$(& $node -v)），要 18 版以上。用 winget install OpenJS.NodeJS.LTS 装一个新的，再运行一次。"
}
Write-Host "  用这个：$node（$(& $node -v)）"

# ---------- 3. 程序 ----------
Step '放置 Vibe Learning'
if (Test-Path -LiteralPath $Dir) {
  $isOurs = Test-Path -LiteralPath (Join-Path $Dir 'serve.mjs')
  # 空目录（上一次装到一半断了）可以接着用
  $isEmpty = -not (Get-ChildItem -LiteralPath $Dir -Force -ErrorAction SilentlyContinue)
  if (-not $isOurs -and -not $isEmpty) {
    Fail "$Dir 已经有别的东西了（不是 Vibe Learning）。挪走它再运行一次。"
  }
}
New-Item -ItemType Directory -Path $Dir -Force | Out-Null

if ($Source) {
  $src = (Resolve-Path -LiteralPath $Source).Path
  if (-not (Test-Path -LiteralPath (Join-Path $src 'serve.mjs'))) { Fail "$src 里没有 serve.mjs，不像 Vibe Learning 的程序。" }
  # /MIR 让目标跟源一样（多出来的删掉），.git 和 local 不复制
  # 这里不用 Start-Process：环境里同时有 HTTPS_PROXY 和 https_proxy 时它会崩（PowerShell 自己的毛病）
  & robocopy $src $Dir /MIR /XD .git local /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { Fail "复制失败（robocopy 退出码 $LASTEXITCODE）。" }
  Write-Host "  从 $src 复制好了"
} elseif (Test-Path -LiteralPath (Join-Path $Dir '.git')) {
  & git -C $Dir pull --ff-only --quiet
  if ($LASTEXITCODE -ne 0) { Fail "$Dir 里的文件改过，没法自动更新。用 git 自己合并一下，或者删掉这个文件夹再装。" }
  Write-Host '  更新好了'
} else {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Fail '找不到 git，也没指定 -Source。装一个 Git（winget install Git.Git），或者先手动下载这个仓库再运行 -Source。'
  }
  & git clone --quiet --depth 1 -b $Branch "https://github.com/$Repo.git" $Dir
  if ($LASTEXITCODE -ne 0) { Fail '下载失败，看看网络（上 GitHub 要开代理的话，先打开代理）。' }
  Write-Host '  下载好了'
}

if (-not (Test-Path -LiteralPath (Join-Path $Dir 'serve.mjs'))) { Fail "$Dir 里没有 serve.mjs，装出来的东西不对。" }

# ---------- 4. 图标、快捷方式、打开 ----------
Step '做图标和快捷方式，打开首页'
$old = $env:VIBE_LEARNING_NO_OPEN
if ($NoOpen) { $env:VIBE_LEARNING_NO_OPEN = '1' }
try {
  & $node (Join-Path $Dir 'setup.mjs')
  if ($LASTEXITCODE -ne 0) { Fail 'setup.mjs 没跑完，看上面的报错。' }
} finally {
  $env:VIBE_LEARNING_NO_OPEN = $old
}
