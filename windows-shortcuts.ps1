param([Parameter(Mandatory=$true)][string]$AppRoot)
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject WScript.Shell
$desktop = if ($env:VIBE_LEARNING_DESKTOP) { $env:VIBE_LEARNING_DESKTOP } else { [Environment]::GetFolderPath('Desktop') }
$menu = if ($env:VIBE_LEARNING_APP_DIR) { $env:VIBE_LEARNING_APP_DIR } else { Join-Path ([Environment]::GetFolderPath('Programs')) 'Vibe Learning' }
foreach ($folder in @($desktop, $menu)) {
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    $link = Join-Path $folder 'Vibe Learning.lnk'
    if (Test-Path -LiteralPath $link) {
        $previous = $shell.CreateShortcut($link)
        if ($previous.Arguments -ne ('"' + (Join-Path $AppRoot 'start-windows.vbs') + '"')) {
            throw "A different shortcut already exists: $link"
        }
    }
    $shortcut = $shell.CreateShortcut($link)
    $shortcut.TargetPath = Join-Path $env:WINDIR 'System32/wscript.exe'
    $shortcut.Arguments = '"' + (Join-Path $AppRoot 'start-windows.vbs') + '"'
    $shortcut.WorkingDirectory = $AppRoot
    $shortcut.IconLocation = (Join-Path $env:WINDIR 'System32/shell32.dll') + ',23'
    $shortcut.WindowStyle = 7
    $shortcut.Save()
    Write-Output "Shortcut: $link"
}
