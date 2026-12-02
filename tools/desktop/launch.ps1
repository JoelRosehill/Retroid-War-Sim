<#
    What the desktop icon actually runs.

    Two processes, and both matter:

      * the world server on 8080 — the one simulation. Every page is a
        spectator on it, which is what makes `/`, `/view`, `/admin` and `/live`
        four windows onto one war rather than four separate wars.
      * the Vite dev server on 5173 — serves the pages themselves.

    The world server is not optional. Without it every page rolls its own seed
    and runs its own private match, so the operator station and the broadcast
    show different battles, speeding one up does nothing to the others, and a
    gift on one is invisible everywhere else. That looks like a sync bug and is
    really just nothing being in charge.

    This console stays open for the life of both and is their log — closing the
    window closes the console, which takes them down with it. That is the
    intended stop button.

    Nothing is opened on screen. The launcher starts the two servers and prints
    the addresses; whoever wants a window opens one. That is the right default
    for a machine that runs this as a broadcast — the simulation idles while
    nobody is watching, so an auto-opened window is not a convenience, it is a
    viewer that pins the war to running whether or not anyone is at the desk.

    -Browser opens the operator page once the server is up, for when this is
    being run at a desk rather than left to serve.
    -NoWorld skips the world server, leaving every page on its own simulation.
#>

[CmdletBinding()]
param([switch]$Browser, [switch]$NoWorld)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$port = 5173
$url = "http://localhost:$port/"
# The world server's port. Pages look for it on the host they were loaded from,
# so this is the one number both halves have to agree on.
$WORLD_PORT = 8080

function Write-Status([string]$tag, [string]$text, [ConsoleColor]$color) {
    Write-Host '   [ ' -NoNewline -ForegroundColor DarkGray
    Write-Host $tag.PadRight(4) -NoNewline -ForegroundColor $color
    Write-Host ' ]  ' -NoNewline -ForegroundColor DarkGray
    Write-Host $text -ForegroundColor Gray
}

# A TCP connect rather than an HTTP request: the question is only whether
# something already holds the port. Vite would quietly move to 5174 if it does,
# and then the browser would open the wrong instance.
function Test-Port([int]$number) {
    $client = New-Object Net.Sockets.TcpClient
    try { $client.Connect('127.0.0.1', $number); return $true }
    catch { return $false }
    finally { $client.Dispose() }
}

$Host.UI.RawUI.WindowTitle = 'RETROID // WAR SIM'
Clear-Host

Write-Host ''
Write-Host '   ============================================================' -ForegroundColor DarkYellow
Write-Host ''
Write-Host '      R E T R O I D   / /   W A R   S I M' -ForegroundColor Yellow
Write-Host ''
Write-Host '      two autonomous commanders, one generated map' -ForegroundColor DarkGray
Write-Host ''
Write-Host '   ============================================================' -ForegroundColor DarkYellow
Write-Host ''

Set-Location $root

# Already up? Attach to it. Double-clicking the icon a second time should show
# the sim, not race a second server onto a port it cannot have.
if (Test-Port $port) {
    Write-Status 'OK' "already running on port $port - attaching" ([ConsoleColor]::Green)
    if ($Browser) { & "$PSScriptRoot\open-when-ready.ps1" }
    Start-Sleep -Seconds 2
    exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Status 'FAIL' 'node.js is not on PATH' ([ConsoleColor]::Red)
    Write-Host ''
    Write-Host '          install it from https://nodejs.org, then try again.' -ForegroundColor DarkGray
    Write-Host ''
    Read-Host '   press enter to close'
    exit 1
}
Write-Status 'OK' "node.js $(& node --version)" ([ConsoleColor]::Green)

# Keyed on the Windows shim rather than on node_modules itself. A tree
# installed on macOS and copied here has a node_modules that looks complete but
# whose .bin holds Unix symlink stubs and no .cmd shims, so `npm run dev`
# cannot resolve vite. Reinstalling regenerates them.
if (-not (Test-Path (Join-Path $root 'node_modules\.bin\vite.cmd'))) {
    Write-Status '....' 'installing dependencies - this takes a minute' ([ConsoleColor]::DarkYellow)
    & npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {
        Write-Status 'FAIL' 'npm install failed - see the output above' ([ConsoleColor]::Red)
        Read-Host '   press enter to close'
        exit 1
    }
}
Write-Status 'OK' 'dependencies' ([ConsoleColor]::Green)

if (-not (Test-Path (Join-Path $root 'public\favicon.ico'))) {
    & node (Join-Path $PSScriptRoot 'make-icon.mjs') | Out-Null
}

<#
    The one war, on 8080.

    Started with -NoNewWindow so it shares this console: it inherits the
    console's lifetime, so closing the window takes the world down with the
    pages instead of leaving an orphan holding the port. Its log lands here too,
    which is where anyone would look for it.
#>
$world = $null
if (-not $NoWorld) {
    if (Test-Port $WORLD_PORT) {
        Write-Status 'OK' "a world server already holds port $WORLD_PORT - using it" ([ConsoleColor]::Green)
    } else {
        Write-Status '....' "starting the world on port $WORLD_PORT - one match, every page watching" ([ConsoleColor]::DarkYellow)
        $world = Start-Process -PassThru -NoNewWindow -FilePath 'node' -ArgumentList @(
            "`"$(Join-Path $root 'tools\live\world-server.mjs')`"",
            '--port', "$WORLD_PORT"
        )
        foreach ($i in 1..60) {
            Start-Sleep -Milliseconds 500
            if (Test-Port $WORLD_PORT) { break }
        }
        if (Test-Port $WORLD_PORT) {
            Write-Status 'OK' 'the world is up' ([ConsoleColor]::Green)
        } else {
            Write-Status 'WARN' 'the world did not come up - pages will each run their own match' ([ConsoleColor]::Yellow)
        }
    }
}

Write-Status '....' "serving the pages on $url" ([ConsoleColor]::DarkYellow)

<#
    What is running, and where to point a browser at it.

    Printed because the whole system is one world and four windows onto it, and
    that is invisible from a console showing two servers starting. Every address
    below reaches the *same* match: the pages find the world on whichever host
    they were loaded from, so opening the LAN address from another machine
    joins the war already in progress rather than starting a second one.
#>
# Only addresses on an adapter that is actually up. A disconnected NIC keeps
# its last address, and advertising one is worse than advertising none: it
# sends somebody to a URL that will never answer.
#
# Trailing pipes, not leading ones: a line starting with `|` is a parse error
# in Windows PowerShell 5.1, which is what this console is.
$lan = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object {
        $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and
        (Get-NetAdapter -InterfaceIndex $_.InterfaceIndex -ErrorAction SilentlyContinue).Status -eq 'Up'
    } |
    Select-Object -ExpandProperty IPAddress)

Write-Host ''
Write-Host '   ONE WORLD, FOUR WINDOWS' -ForegroundColor Yellow
Write-Host ''
foreach ($page in @(
    @('/',       'clean feed - point a capture card here'),
    @('/view',   'a plain window, fills whatever it is opened in'),
    @('/admin',  'operator station - speed, seed, gift tests'),
    @('/live',   'the stream, 9:16 with the gift overlay')
)) {
    Write-Host '     ' -NoNewline
    Write-Host "$url$($page[0].TrimStart('/'))".PadRight(34) -NoNewline -ForegroundColor Gray
    Write-Host $page[1] -ForegroundColor DarkGray
}
if ($lan.Count -gt 0) {
    Write-Host ''
    Write-Host '     from another machine on this network:' -ForegroundColor DarkGray
    foreach ($ip in $lan) {
        Write-Host "       http://${ip}:$port/" -ForegroundColor Gray
    }
}
Write-Host ''
if (-not $Browser) {
    Write-Host '   nothing has been opened - the war idles until a page connects' -ForegroundColor DarkGray
    Write-Host '   (run with -Browser to open the operator page automatically)' -ForegroundColor DarkGray
    Write-Host ''
}
Write-Host '   ---- close this window to shut the sim down ----' -ForegroundColor DarkYellow
Write-Host ''

<#
    Only when asked for.

    This used to open the operator page on every launch. Two reasons it no
    longer does. The obvious one is that a machine left running this as a
    broadcast does not want a browser window taking over its screen. The one
    that matters more is that the world server *idles when nobody is watching* —
    so an auto-opened page is not a convenience, it is a permanent viewer, and
    the war runs at full cost for an empty room forever.

    Detached, because the server has to be in the foreground of this console to
    own it: the watcher waits for the port and then opens the browser.
#>
#
# The script path is quoted inside the argument string. Start-Process joins
# -ArgumentList with spaces and quotes nothing, so an unquoted path splits at
# the first space in the repo's own location and the watcher never starts.
if ($Browser) {
    Start-Process -WindowStyle Hidden -FilePath 'powershell' -ArgumentList @(
        '-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', "`"$PSScriptRoot\open-when-ready.ps1`""
    )
}

try {
    & npm run dev
} finally {
    # Belt and braces: sharing the console should already have taken it with us,
    # but a world server left holding 8080 would silently become the world the
    # *next* launch attaches to, running a match nobody can see the start of.
    if ($world -and -not $world.HasExited) {
        Write-Status '....' 'stopping the world' ([ConsoleColor]::DarkYellow)
        try { Stop-Process -Id $world.Id -Force -ErrorAction Stop } catch {}
    }
}

Write-Host ''
Write-Status 'STOP' 'the simulation has stopped' ([ConsoleColor]::DarkYellow)
Read-Host '   press enter to close'
