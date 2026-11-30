# Vibe Learning：在 Windows 上安装或更新。学习记录在 %USERPROFILE%\.vibe-learning\，更新时不动。
#
# 用法（在这个文件夹里打开 PowerShell，然后）：
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#
# 做的事：
#   1. 确认有 Node 18 以上、有 codex 命令
#   2. 把程序复制到 %USERPROFILE%\.codex\skills\vibe-learning\（它本身也是一个 Codex skill）
#   3. 运行 setup.mjs：做桌面快捷方式、打开首页
#
# 测试用的环境变量（平时不用）：VIBE_LEARNING_DIR（装到哪）、VIBE_LEARNING_HOME（数据目录）、
#   VIBE_LEARNING_DESKTOP（快捷方式放哪）、VIBE_LEARNING_NO_OPEN（不打开）
$ErrorActionPreference = 'Stop'

function Step($s) { Write-Host ("`n> " + $s) }
function Fail($s) { Write-Host ("`nX 没装好： " + $s) -ForegroundColor Red; exit 1 }

$Source = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($env:VIBE_LEARNING_DIR) { $Dir = $env:VIBE_LEARNING_DIR } else { $Dir = Join-Path $env:USERPROFILE '.codex\skills\vibe-learning' }

# ---------- 1. Node ----------
Step '检查 Node'
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Fail '找不到 node。先装 Node 18 以上（https://nodejs.org），再运行一次。' }
$major = & node -p "process.versions.node.split('.')[0]"
if ([int]$major -lt 18) { Fail ("Node 太旧了（" + (& node -v) + "），要 18 以上。") }
Write-Host ("  用这个： " + $nodeCmd.Source + "  (" + (& node -v) + ")")

# ---------- 2. Codex ----------
Step '检查 Codex'
$codexCmd = Get-Command codex -ErrorAction SilentlyContinue
if (-not $codexCmd) {
  Write-Host '  没找到 codex 命令。学习页要在它上面提问，先装：npm i -g @openai/codex' -ForegroundColor Yellow
} else {
  Write-Host ("  找到了： " + $codexCmd.Source)
}

# ---------- 3. 复制 ----------
Step '安装 Vibe Learning'
$from = $Source.TrimEnd('\')
$to = $Dir.TrimEnd('\')
if ($from -ne $to) {
  $parent = Split-Path -Parent $Dir
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
  & robocopy $Source $Dir /E /XD .git local /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { Fail ("复制文件失败（robocopy " + $LASTEXITCODE + "）。先关掉占用这些文件的程序再试。") }
  Write-Host ("  装到了： " + $Dir)
} else {
  Write-Host ("  就地使用： " + $Dir)
}

# ---------- 4. 快捷方式、打开 ----------
Step '做快捷方式，打开首页'
& node (Join-Path $Dir 'setup.mjs')
if ($LASTEXITCODE -ne 0) { Fail 'setup.mjs 没跑完，看上面的提示。' }
