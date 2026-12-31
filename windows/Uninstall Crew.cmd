@echo off
rem Crew brings its own Node. An older package without it uses the PC's.
set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" if exist "%LOCALAPPDATA%\Crew\runtime\node.exe" set "NODE=%LOCALAPPDATA%\Crew\runtime\node.exe"
if not exist "%NODE%" set "NODE=node.exe"
"%NODE%" -e "process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)" >nul 2>&1
if errorlevel 1 (
  echo This copy of Crew is not complete. Ask for the full one.
  pause
  exit /b 1
)
"%NODE%" "%~dp0install.mjs" --uninstall
pause
