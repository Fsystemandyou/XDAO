@echo off
rem X DAO server helper. Double-click to run. It does two things for the current Windows user:
rem   1. adds the folders of claude.exe and agy.exe to PATH, so both commands work in any new window;
rem   2. leaves English as the only keyboard language, because with Russian as the default language
rem      PowerShell reads Ctrl+V as a letter instead of pasting.
rem Nothing is downloaded and nothing else is changed. To get Russian back: Settings - Time and Language - Language.
setlocal
set "XDAO_CLAUDE_DIR=%USERPROFILE%\.local\bin"
set "XDAO_AGY_DIR=%LOCALAPPDATA%\agy\bin"
echo Adding claude and agy to PATH...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$parts = @(([string][Environment]::GetEnvironmentVariable('Path','User')) -split ';' | Where-Object { $_ }); foreach ($d in @($env:XDAO_CLAUDE_DIR, $env:XDAO_AGY_DIR)) { if ($parts -notcontains $d) { $parts += $d } }; [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'User'); Write-Host 'PATH: ok'"
echo Leaving English as the only keyboard language...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Set-WinUserLanguageList -LanguageList en-US -Force; Write-Host 'Keyboard: ok'"
echo.
if exist "%XDAO_CLAUDE_DIR%\claude.exe" (echo claude.exe found) else (echo claude.exe NOT found in %XDAO_CLAUDE_DIR%)
if exist "%XDAO_AGY_DIR%\agy.exe" (echo agy.exe found) else (echo agy.exe NOT found in %XDAO_AGY_DIR%)
echo.
echo Done. Close every PowerShell window and open a new one.
pause
