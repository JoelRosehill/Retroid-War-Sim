<#
    Puts "Retroid War Sim" on the desktop, wearing the baked icon.

    Safe to re-run: it overwrites the same shortcut rather than accumulating
    copies, so it doubles as the way to repair one after the repo moves.

    -Remove deletes it again.
#>

[CmdletBinding()]
param(
    [switch]$Remove,
    [string]$Name = 'Retroid War Sim'
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$desktop = [Environment]::GetFolderPath('Desktop')
$link = Join-Path $desktop "$Name.lnk"

if ($Remove) {
    if (Test-Path $link) { Remove-Item $link; Write-Host "removed  $link" }
    else { Write-Host "nothing to remove at  $link" }
    exit 0
}

$icon = Join-Path $root 'public\favicon.ico'
& node (Join-Path $PSScriptRoot 'make-icon.mjs')
if ($LASTEXITCODE -ne 0) { throw 'could not bake the icon' }

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($link)
$shortcut.TargetPath = Join-Path $PSScriptRoot 'launch.cmd'
$shortcut.WorkingDirectory = $root
# ",0" picks the first icon group in the file — the whole 16..256 family, so
# the shell resolves the right size per view instead of scaling one of them.
$shortcut.IconLocation = "$icon,0"
$shortcut.Description = 'RETROID // WAR SIM - two autonomous commanders, one generated map'
$shortcut.WindowStyle = 1
$shortcut.Save()

Write-Host ''
Write-Host "shortcut  $link" -ForegroundColor Green
Write-Host "target    $($shortcut.TargetPath)" -ForegroundColor DarkGray
Write-Host "icon      $icon" -ForegroundColor DarkGray
Write-Host ''
