# Vibe Learning：在 Windows 上安装，或者更新到最新。（Mac / Linux 用 install.sh）
#
# 用法（在这个文件夹里打开 PowerShell，然后运行）：
#   .\install.ps1                  装到 %USERPROFILE%\.claude\skills\vibe-learning
#   .\install.ps1 -NoOpen          装好但不自动打开浏览器
#   .\install.ps1 -FromGitHub      不用这份代码，从 GitHub 上下载最新的
#   .\install.ps1 -Source <文件夹>  从指定的文件夹装（改代码时用）
#   .\install.ps1 -Dir <文件夹>     装到别的地方
#
# 做的事：
#   1. 确认这台电脑上装了 Claude Code
#   2. 把程序放到 %USERPROFILE%\.claude\skills\vibe-learning\（它同时是一个 Claude Code skill）
#   3. 找一个 18 版以上的 Node；没有就下载官方的一份，只放在 %USERPROFILE%\.vibe-learning\_node\
#   4. 运行 setup.mjs：做启动入口和快捷方式、打开首页
# 学习记录在 %USERPROFILE%\.vibe-learning\，更新时不动。
#
# 默认装的是「这个脚本所在的这份代码」，不是网上的：改过代码、还没推到 GitHub 的时候也能装上。
[CmdletBinding()]
param(
  [string]$Source,
  [string]$Dir,
  [string]$Repo = 'Xingkai98/vibe-learning',
  [string]$Branch = 'main',
  [switch]$FromGitHub,
  [switch]$NoOpen
)
$ErrorActionPreference = 'Stop'
# 关掉进度条：它会把一堆 CLIXML 垃圾混进输出里，看着像报错
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Step($msg) { Write-Host ""; Write-Host "[ $msg ]" -ForegroundColor Cyan }
function Fail($msg) { Write-Host ""; Write-Host "[x] 没装好：$msg" -ForegroundColor Red; exit 1 }

if ($env:OS -ne 'Windows_NT') { Fail '这个脚本是给 Windows 用的。Mac / Linux 上运行 install.sh。' }

if (-not $Dir) { $Dir = Join-Path $HOME '.claude\skills\vibe-learning' }
if (-not $Source -and -not $FromGitHub) {
  # 脚本所在的文件夹就是一个完整的程序 → 直接装这份
  if ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'serve.mjs'))) { $Source = $PSScriptRoot }
}

# ---------- 1. Claude Code ----------
Step '检查 Claude Code'
$claudeCmd = Get-Command claude -ErrorAction SilentlyContinue
if (-not $claudeCmd) {
  $candidates = @(
    (Join-Path $HOME '.local\bin\claude.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\claude\claude.exe'),
    (Join-Path $env:APPDATA 'npm\claude.cmd')
  )
  if (-not ($candidates | Where-Object { Test-Path -LiteralPath $_ })) {
    Fail '这台电脑上找不到 Claude Code。先装好它并登录（https://claude.com/claude-code），再运行一次。'
  }
}
Write-Host "  找到了：$($claudeCmd.Source)"

# ---------- 2. 程序 ----------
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

function Copy-Tree([string]$From, [string]$To) {
  $fromFull = (Resolve-Path -LiteralPath $From).Path.TrimEnd('\')
  $toFull = (Resolve-Path -LiteralPath $To).Path.TrimEnd('\')
  if ($fromFull -ieq $toFull) { Write-Host '  已经在这里了'; return }
  # /MIR 让目标跟源一样（多出来的删掉），.git 和 local 不复制
  & robocopy $fromFull $toFull /MIR /XD .git local /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { Fail "复制失败（robocopy 退出码 $LASTEXITCODE）。" }
}

if ($Source) {
  $src = (Resolve-Path -LiteralPath $Source).Path
  if (-not (Test-Path -LiteralPath (Join-Path $src 'serve.mjs'))) { Fail "$src 里没有 serve.mjs，不像 Vibe Learning 的程序。" }
  Copy-Tree $src $Dir
  Write-Host "  从 $src 复制好了"
} elseif ((Test-Path -LiteralPath (Join-Path $Dir '.git')) -and (Get-Command git -ErrorAction SilentlyContinue)) {
  & git -C $Dir pull --ff-only --quiet
  if ($LASTEXITCODE -ne 0) { Fail "$Dir 里的文件改过，没法自动更新。用 git 自己合并一下，或者删掉这个文件夹再装。" }
  Write-Host '  更新好了'
} else {
  # 没有 git，或者是要从 GitHub 重新装：下载压缩包
  Write-Host "  从 GitHub 下载 $Repo（$Branch）"
  $zip = Join-Path $env:TEMP ('vibe-learning-' + [guid]::NewGuid().ToString('N') + '.zip')
  $tmp = Join-Path $env:TEMP ('vibe-learning-' + [guid]::NewGuid().ToString('N'))
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/$Repo/zip/refs/heads/$Branch" -OutFile $zip
    Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
    $src = Get-ChildItem -LiteralPath $tmp -Directory | Select-Object -First 1
    if (-not $src -or -not (Test-Path -LiteralPath (Join-Path $src.FullName 'serve.mjs'))) { Fail '下载下来的东西不对。' }
    Copy-Tree $src.FullName $Dir
    Write-Host '  下载好了'
  } catch {
    Fail "下载失败，看看网络（上 GitHub 要开代理的话，先打开代理）。$($_.Exception.Message)"
  } finally {
    Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if (-not (Test-Path -LiteralPath (Join-Path $Dir 'serve.mjs'))) { Fail "$Dir 里没有 serve.mjs，装出来的东西不对。" }

# ---------- 3. Node ----------
Step '检查 Node'
function Test-Node([string]$exe) {
  if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { return $false }
  try { return ([int](& $exe -p "process.versions.node.split('.')[0]")) -ge 18 } catch { return $false }
}

$node = $null
foreach ($n in @((Join-Path $HOME '.vibe-learning\_node\node.exe'), (Get-Command node -ErrorAction SilentlyContinue).Source)) {
  if (-not $node -and (Test-Node $n)) { $node = $n }
}
if (-not $node) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $nodeDir = Join-Path $HOME '.vibe-learning\_node'
  $downloaded = $false
  foreach ($base in @('https://nodejs.org/dist/latest-v22.x', 'https://npmmirror.com/mirrors/node/latest-v22.x')) {
    Write-Host "  没有合适的 Node，从 $(([uri]$base).Host) 下载一份（只给 Vibe Learning 用）"
    try {
      $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
      $file = $null; $want = $null
      foreach ($line in ($sums -split "`n")) {
        $parts = $line.Trim() -split '\s+'
        if ($parts.Count -ge 2 -and $parts[1] -match "win-$arch\.zip$") { $want = $parts[0]; $file = $parts[1]; break }
      }
      if (-not $file) { continue }
      $zip = Join-Path $env:TEMP $file
      Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile $zip
      $got = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
      if ($got -ne $want.ToLower()) { Write-Host '  校验码对不上，换一个源'; continue }
      $tmp = Join-Path $env:TEMP ('vl-node-' + [guid]::NewGuid().ToString('N'))
      Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
      $inner = Get-ChildItem -LiteralPath $tmp -Directory | Select-Object -First 1
      Remove-Item -LiteralPath $nodeDir -Recurse -Force -ErrorAction SilentlyContinue
      New-Item -ItemType Directory -Path $nodeDir -Force | Out-Null
      Copy-Item -Path (Join-Path $inner.FullName '*') -Destination $nodeDir -Recurse -Force
      Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
      $node = Join-Path $nodeDir 'node.exe'
      if (Test-Node $node) { $downloaded = $true; break }
    } catch { Write-Host "  这个源不行：$($_.Exception.Message)" }
  }
  if (-not $downloaded) { Fail 'Node 下载失败，看看网络。也可以自己从 https://nodejs.org 装好 Node 18 以上，再运行一次。' }
}
Write-Host "  用这个：$node（$(& $node -v)）"

# ---------- 4. 启动入口、快捷方式、打开 ----------
Step '做图标和快捷方式，打开首页'
$old = $env:VIBE_LEARNING_NO_OPEN
if ($NoOpen) { $env:VIBE_LEARNING_NO_OPEN = '1' }
try {
  & $node (Join-Path $Dir 'setup.mjs')
  if ($LASTEXITCODE -ne 0) { Fail 'setup.mjs 没跑完，看上面的报错。' }
} finally {
  $env:VIBE_LEARNING_NO_OPEN = $old
}
