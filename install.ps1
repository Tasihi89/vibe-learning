# Vibe Learning：Windows 安装（对应 macOS 的 install.sh）
#
# 做的事：把本文件夹复制到 %USERPROFILE%\.claude\skills\vibe-learning\，
# 检查 Node，再跑 setup-win.mjs 做桌面快捷方式并打开首页。
#
# 用法（在本文件所在目录打开 PowerShell）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
# 可选参数：
#   -Target <目录>      装到别处（默认 ~\.claude\skills\vibe-learning）
#   -NoOpen             装完不打开浏览器（测试用）
#   -Force              目标已存在时覆盖

param(
  [string]$Target = (Join-Path $env:USERPROFILE ".claude\skills\vibe-learning"),
  [switch]$NoOpen,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$name = 'vibe-learning'

function Info($m) { Write-Host $m }
function Fail($m) { Write-Host $m -ForegroundColor Red; exit 1 }

Info "Vibe Learning：装到 $Target"

# 1. 复制
if (Test-Path $Target) {
  if (-not $Force -and -not (Test-Path (Join-Path $Target 'serve.mjs'))) {
    Fail "目标目录已存在且不是 Vibe Learning：$Target。换个 -Target，或者先自己处理掉。"
  }
  Info '目标已存在，更新其中的文件（学习记录不在这个目录里，不受影响）。'
} else {
  New-Item -ItemType Directory -Path $Target -Force | Out-Null
}
# 学习记录在 ~\.vibe-learning，这里只同步程序文件
$skip = @('.git', 'node_modules', '.vibe-learning')
Get-ChildItem -Path $here -Force | Where-Object { $skip -notcontains $_.Name } | ForEach-Object {
  Copy-Item -Path $_.FullName -Destination $Target -Recurse -Force
}

# 2. Node
$node = (Get-Command node -ErrorAction SilentlyContinue)
if (-not $node) {
  Fail "没找到 node。装一个 Node 18 以上（https://nodejs.org），重开 PowerShell 再运行本脚本。"
}
$ver = (& node -v).TrimStart('v')
if ([int]($ver.Split('.')[0]) -lt 18) {
  Fail "Node 版本太低（$ver），需要 18 以上。"
}
Info "Node $ver"

# 3. 交给 setup-win.mjs：快捷方式、打开首页、打印用法
$env:VIBE_LEARNING_NO_OPEN = if ($NoOpen) { '1' } else { '0' }
Push-Location $Target
try {
  & node (Join-Path $Target 'setup-win.mjs') (Split-Path -Parent $Target)
  if ($LASTEXITCODE -ne 0) { Fail "setup-win.mjs 出错（退出码 $LASTEXITCODE）" }
} finally {
  Pop-Location
}
