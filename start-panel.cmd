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
echo Le panel tourne dans cette fenetre : la fermer arrete le panel et les serveurs.
echo The panel runs in this window: closing it stops the panel and the servers.
echo.
rem Une seule ligne : ce fichier peut etre remplace par une mise a jour pendant que le panel tourne.
(node src\server.js || pause) & exit /b
