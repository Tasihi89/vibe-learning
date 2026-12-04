[CmdletBinding()]
param(
    [string]$Source = '',
    [string]$Destination = '',
    [string]$NodeExe = '',
    [string]$Repo = 'A-DG-L/vibe-learning',
    [string]$Ref = 'main',
    [switch]$NoOpen,
    [switch]$NoShortcuts
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $PSBoundParameters.ContainsKey('Source')) { $Source = $PSScriptRoot }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
if (-not $Destination) {
    $codexDir = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
    $Destination = Join-Path $codexDir 'skills/vibe-learning'
}
$appRoot = [IO.Path]::GetFullPath($Destination)
if ($appRoot.TrimEnd('\','/') -eq [IO.Path]::GetPathRoot($appRoot).TrimEnd('\','/')) { throw 'Choose an application folder, not a drive root.' }
if ((Test-Path -LiteralPath $appRoot) -and -not (Test-Path -LiteralPath (Join-Path $appRoot '.vibe-learning-windows.json'))) {
    throw "Destination exists without a Vibe Learning Windows installation marker. Choose another folder: $appRoot"
}
$parent = Split-Path -Parent $appRoot
New-Item -ItemType Directory -Path $parent -Force | Out-Null
$stage = Join-Path $parent ('.vibe-learning-install-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null

function Get-NodeMajor([string]$Executable) {
    try {
        $v = & $Executable -p 'parseInt(process.versions.node)' 2>$null
        if ($LASTEXITCODE -eq 0 -and "$v" -match '^\d+$') { return [int]$v }
    } catch { }
    return 0
}

try {
    if (-not $Source -or -not (Test-Path -LiteralPath (Join-Path $Source 'serve.mjs'))) {
        if ($Repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { throw 'Invalid GitHub owner/repository.' }
        Write-Output "Downloading $Repo ($Ref)..."
        $zip = Join-Path $stage 'source.zip'
        Invoke-WebRequest -UseBasicParsing -Uri ('https://codeload.github.com/' + $Repo + '/zip/' + [Uri]::EscapeDataString($Ref)) -OutFile $zip
        $unpack = Join-Path $stage 'source'
        Expand-Archive -LiteralPath $zip -DestinationPath $unpack
        $roots = @(Get-ChildItem -LiteralPath $unpack -Directory)
        if ($roots.Count -ne 1) { throw 'Unexpected source archive layout.' }
        $Source = $roots[0].FullName
    }
    $sourceRoot = (Resolve-Path -LiteralPath $Source).Path
    foreach ($file in @('serve.mjs','setup-windows.mjs','platform.mjs','codex-agent.mjs','SKILL.md','LICENSE')) {
        if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot $file))) { throw "Incomplete Windows source: $file" }
    }
    if ($sourceRoot.TrimEnd('\') -eq $appRoot.TrimEnd('\')) { throw 'Install to a folder separate from the source checkout.' }
    $sourcePrefix = $sourceRoot.TrimEnd('\') + '\'
    if ($appRoot.StartsWith($sourcePrefix, [StringComparison]::OrdinalIgnoreCase)) {
        $topFolder = $appRoot.Substring($sourcePrefix.Length).Split('\')[0]
        if ($topFolder -notin @('.work','node_modules','_node','local')) { throw 'Choose an installation folder outside the source checkout.' }
    }
    if ($NodeExe) {
        $runtime = (Resolve-Path -LiteralPath $NodeExe).Path
        if ((Get-NodeMajor $runtime) -lt 22) { throw 'The specified NodeExe must be Node.js 22 or newer.' }
    } else {
        $runtime = Join-Path $appRoot '_node/node.exe'
        if ((Get-NodeMajor $runtime) -lt 22) {
            $systemNode = Get-Command node.exe -ErrorAction SilentlyContinue
            if ($systemNode -and (Get-NodeMajor $systemNode.Source) -ge 22) { $runtime = $systemNode.Source } else { $runtime = '' }
        }
        if (-not $runtime) {
            $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
            $base = 'https://nodejs.org/dist/latest-v22.x'
            Write-Output "Downloading private Node.js 22 runtime ($arch)..."
            $checksums = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
            $entry = @($checksums -split "`n" | Where-Object { $_ -match ("node-v[\d.]+-win-" + $arch + '\.zip$') })
            if ($entry.Count -ne 1) { throw 'Could not find an official Node.js archive.' }
            $fields = $entry[0].Trim() -split '\s+'
            $nodeZip = Join-Path $stage $fields[1]
            Invoke-WebRequest -UseBasicParsing -Uri "$base/$($fields[1])" -OutFile $nodeZip
            if ((Get-FileHash -LiteralPath $nodeZip -Algorithm SHA256).Hash -ne $fields[0]) { throw 'Node.js SHA-256 mismatch.' }
            $nodeUnpack = Join-Path $stage 'node'
            Expand-Archive -LiteralPath $nodeZip -DestinationPath $nodeUnpack
            $runtime = Join-Path (Get-ChildItem -LiteralPath $nodeUnpack -Directory | Select-Object -First 1).FullName 'node.exe'
        }
    }
    if ((Get-NodeMajor $runtime) -lt 22) { throw 'The Node.js runtime could not start.' }
    # Resolve Codex before modifying an existing installation.
    & $runtime --input-type=module -e 'const {findCodex}=await import(process.argv[1]); console.log(findCodex().path)' ([Uri](Join-Path $sourceRoot 'platform.mjs')).AbsoluteUri
    if ($LASTEXITCODE -ne 0) { throw 'Install and log in to Codex first, then run this installer again.' }
    $oldNode = Join-Path $appRoot '_node/node.exe'
    if (Test-Path -LiteralPath $oldNode) {
        & $oldNode (Join-Path $appRoot 'serve.mjs') stop
        if ($LASTEXITCODE -ne 0) { throw 'Could not stop the previous installation.' }
    }
    New-Item -ItemType Directory -Path $appRoot -Force | Out-Null
    Get-ChildItem -LiteralPath $sourceRoot -Force | Where-Object { $_.Name -notin @('.git','.work','node_modules','_node','local','.vibe-learning-windows.json') } | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination $appRoot -Recurse -Force
    }
    $nodeDir = Join-Path $appRoot '_node'
    New-Item -ItemType Directory -Path $nodeDir -Force | Out-Null
    $installedNode = Join-Path $nodeDir 'node.exe'
    if ($runtime -ne $installedNode) { Copy-Item -LiteralPath $runtime -Destination $installedNode -Force }
    $license = Join-Path (Split-Path -Parent $runtime) 'LICENSE'
    if (Test-Path -LiteralPath $license) { Copy-Item -LiteralPath $license -Destination $nodeDir -Force }
    $previousNoOpen = $env:VIBE_LEARNING_NO_OPEN
    $previousNoShortcuts = $env:VIBE_LEARNING_NO_SHORTCUTS
    try {
        if ($NoOpen) { $env:VIBE_LEARNING_NO_OPEN = '1' }
        if ($NoShortcuts) { $env:VIBE_LEARNING_NO_SHORTCUTS = '1' }
        & $installedNode (Join-Path $appRoot 'setup-windows.mjs')
        if ($LASTEXITCODE -ne 0) { throw 'Windows setup failed.' }
    } finally {
        $env:VIBE_LEARNING_NO_OPEN = $previousNoOpen
        $env:VIBE_LEARNING_NO_SHORTCUTS = $previousNoShortcuts
    }
    Write-Output "Installed: $appRoot"
} finally {
    # Only remove this invocation's staging directory, next to the chosen destination.
    $resolvedStage = [IO.Path]::GetFullPath($stage)
    if ((Split-Path -Parent $resolvedStage) -ne $parent -or (Split-Path -Leaf $resolvedStage) -notlike '.vibe-learning-install-*') { throw 'Unexpected staging path.' }
    Remove-Item -LiteralPath $resolvedStage -Recurse -Force
}
