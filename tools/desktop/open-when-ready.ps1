<#
    Waits for the dev server to accept connections, then opens the sim.

    Run detached from launch.ps1, which needs its own console for the server.
    Opening the browser immediately would land on a connection error, since
    Vite takes a moment to bind — so this polls the port first.
#>

$port = 5173
$url = "http://localhost:$port/"

$deadline = (Get-Date).AddSeconds(90)
$ready = $false

while ((Get-Date) -lt $deadline) {
    $client = New-Object Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $port); $ready = $true }
    catch { Start-Sleep -Milliseconds 350 }
    finally { $client.Dispose() }
    if ($ready) { break }
}

if (-not $ready) { exit 1 }

# A Chromium window in app mode: no tab strip, no omnibox, no bookmarks bar —
# just the letterboxed sim, which is the closest a browser gets to looking like
# the game it is. Any other default browser gets a plain window.
$browser = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LocalAppData\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if ($browser) {
    Start-Process $browser -ArgumentList "--app=$url", '--window-size=1600,900'
} else {
    Start-Process $url
}
