@echo off
rem Lance Minecraft Modpack Panel et ouvre la page dans le navigateur.
rem Starts Minecraft Modpack Panel and opens the page in the browser.
setlocal
title Minecraft Modpack Panel
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js est introuvable : lance install-windows.cmd.
  echo Node.js not found: run install-windows.cmd.
  pause
  exit /b 1
)
if not exist "node_modules\" call npm ci --omit=dev --no-audit --no-fund
if exist "panel-config.cmd" call "panel-config.cmd"
set "PANEL_OPEN_BROWSER=1"
echo Demarrage du panel... Cette fenetre se ferme toute seule.
echo Starting the panel... This window closes by itself.
rem Le panel tourne ensuite sans fenetre. Pour l'arreter : Parametres, Arreter le panel.
rem S'il ne demarre pas, son journal (data\panel.log) s'ouvre.
node src\start.js
