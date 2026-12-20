@echo off
rem Double-clic : installe Node.js si besoin, les dependances et les raccourcis (Bureau + menu Demarrer).
rem Double-click: installs Node.js if needed, the dependencies and the shortcuts (Desktop + Start menu).
setlocal
set "PANEL_LOCAL_INSTALL=1"
set "PANEL_INSTALL_DIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex ([IO.File]::ReadAllText($env:PANEL_INSTALL_DIR + 'install.ps1', [Text.Encoding]::UTF8))"
if errorlevel 1 (
  echo.
  echo Installation echouee / Setup failed.
)
echo.
pause
