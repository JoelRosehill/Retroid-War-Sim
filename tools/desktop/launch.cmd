@echo off
rem  The desktop shortcut's target.
rem
rem  A .cmd rather than the .ps1 directly, because a shortcut to a PowerShell
rem  script opens it in an editor instead of running it. All the work is in
rem  launch.ps1; this only sizes the console and hands over.

title RETROID // WAR SIM
mode con: cols=86 lines=34 >nul 2>&1
rem  The world server logs em-dashes and middots. Without this the console
rem  renders them as mojibake, since the default codepage is not UTF-8 and the
rem  child process writes to the console handle directly.
chcp 65001 >nul 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch.ps1" %*
