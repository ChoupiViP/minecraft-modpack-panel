# Installe (ou met à jour) Minecraft Modpack Panel sur Windows.
#
#   Depuis Internet (PowerShell) :
#     irm https://raw.githubusercontent.com/ChoupiViP/minecraft-modpack-panel/main/install.ps1 | iex
#   Depuis un dossier déjà téléchargé : double-clic sur install-windows.cmd
#
# Étapes : Node.js (via winget, sinon l'installeur officiel), téléchargement du panel,
# dépendances npm, raccourcis Bureau + menu Démarrer. Relancer le script met le panel à jour
# sans toucher aux données (dossier data : serveurs, sauvegardes, comptes).

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # Invoke-WebRequest est très lent avec la barre de progression
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$Repo = 'ChoupiViP/minecraft-modpack-panel'
$Branch = 'main'
$AppName = 'Minecraft Modpack Panel'
$Fr = (Get-Culture).TwoLetterISOLanguageName -eq 'fr'

function T($fr, $en) { if ($Fr) { $fr } else { $en } }
function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Info($msg) { Write-Host "    $msg" }
function Warn($msg) { Write-Host "    $msg" -ForegroundColor Yellow }
function Ask($question, $default) {
  if ($env:PANEL_NONINTERACTIVE -eq '1') { return $default }
  $hint = if ($default) { T '(O/n)' '(Y/n)' } else { T '(o/N)' '(y/N)' }
  $a = Read-Host "    $question $hint"
  if ([string]::IsNullOrWhiteSpace($a)) { return $default }
  return $a.Trim().ToLower() -match '^(o|oui|y|yes)$'
}

function Get-NodeMajor {
  try {
    $v = & node --version 2>$null
    if ($v -match '^v(\d+)') { return [int]$Matches[1] }
  } catch {}
  return 0
}

function Update-PathFromRegistry {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

function Install-Node {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    Info (T 'Installation de Node.js LTS avec winget...' 'Installing Node.js LTS with winget...')
    & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements | Out-Host
    Update-PathFromRegistry
    if ((Get-NodeMajor) -ge 20) { return }
  }
  # Sans winget : installeur officiel (.msi) de la dernière version LTS
  Info (T "Téléchargement de l'installeur officiel de Node.js..." 'Downloading the official Node.js installer...')
  $index = Invoke-RestMethod 'https://nodejs.org/dist/index.json'
  $lts = $index | Where-Object { $_.lts } | Select-Object -First 1
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $msi = Join-Path $env:TEMP "node-$($lts.version)-$arch.msi"
  Invoke-WebRequest "https://nodejs.org/dist/$($lts.version)/node-$($lts.version)-$arch.msi" -OutFile $msi -UseBasicParsing
  Info (T "Windows va demander l'autorisation d'installer Node.js." 'Windows will ask for permission to install Node.js.')
  Start-Process msiexec.exe -ArgumentList '/i', "`"$msi`"", '/passive' -Wait
  Remove-Item $msi -ErrorAction SilentlyContinue
  Update-PathFromRegistry
}

function New-Shortcut($path, $target, $dir, $icon) {
  $shell = New-Object -ComObject WScript.Shell
  $lnk = $shell.CreateShortcut($path)
  $lnk.TargetPath = $target
  $lnk.WorkingDirectory = $dir
  $lnk.WindowStyle = 7 # fenêtre réduite le temps du démarrage : le panel tourne ensuite sans fenêtre
  $lnk.Description = $AppName
  if ($icon) { $lnk.IconLocation = "$icon,0" }
  $lnk.Save()
}

Write-Host "`n  $AppName - $(T 'installation' 'setup')" -ForegroundColor Green

# ---------- 1. Node.js ----------
Step 'Node.js'
if ((Get-NodeMajor) -lt 20) {
  Install-Node
  if ((Get-NodeMajor) -lt 20) {
    # throw plutôt que exit : avec « irm | iex », exit fermerait la fenêtre PowerShell
    throw (T "Node.js 20 ou plus récent n'a pas pu être installé. Installe-le depuis https://nodejs.org puis relance ce script." 'Node.js 20 or newer could not be installed. Install it from https://nodejs.org and run this script again.')
  }
}
Info "Node.js $(& node --version)"

# ---------- 2. Fichiers du panel ----------
if ($env:PANEL_LOCAL_INSTALL -eq '1') {
  # Lancé par install-windows.cmd depuis un dossier déjà téléchargé : on installe sur place
  $Dir = $env:PANEL_INSTALL_DIR.TrimEnd('\')
  Step (T "Installation dans $Dir" "Installing in $Dir")
} else {
  $Dir = if ($env:PANEL_INSTALL_DIR) { $env:PANEL_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'MinecraftModpackPanel' }
  $update = Test-Path (Join-Path $Dir 'package.json')
  Step $(if ($update) { T "Mise à jour de $Dir" "Updating $Dir" } else { T "Téléchargement dans $Dir" "Downloading to $Dir" })
  $running = $false
  try { $running = [bool](Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue) } catch {}
  if ($update -and $running) {
    Warn (T 'Le panel semble ouvert : arrête-le avant de continuer (Paramètres > Arrêter le panel, ou ferme sa fenêtre noire si elle est affichée).' 'The panel seems to be running: stop it before continuing (Settings > Stop the panel, or close its black window if there is one).')
    if ($env:PANEL_NONINTERACTIVE -ne '1') { Read-Host "    $(T 'Appuie sur Entrée pour continuer' 'Press Enter to continue')" | Out-Null }
  }
  $tmp = Join-Path $env:TEMP ("mcpanel-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force $tmp | Out-Null
  try {
    $zip = Join-Path $tmp 'panel.zip'
    Invoke-WebRequest "https://github.com/$Repo/archive/refs/heads/$Branch.zip" -OutFile $zip -UseBasicParsing
    Expand-Archive $zip -DestinationPath $tmp -Force
    $src = Get-ChildItem $tmp -Directory | Select-Object -First 1
    New-Item -ItemType Directory -Force $Dir | Out-Null
    # Les données (data) et la configuration locale ne sont jamais écrasées
    & robocopy $src.FullName $Dir /E /XD data node_modules /XF panel-config.cmd /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw (T 'Copie des fichiers impossible.' 'Could not copy the files.') }
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# ---------- 3. Dépendances ----------
Step (T 'Installation des dépendances (npm)' 'Installing dependencies (npm)')
Push-Location $Dir
try {
  # npm.cmd et pas npm : le script npm.ps1 lit mal ses arguments quand il est appelé avec « & » (« Unknown command: pm »)
  & npm.cmd ci --omit=dev --no-audit --no-fund | Out-Host
  if ($LASTEXITCODE -ne 0) { throw (T 'npm ci a échoué.' 'npm ci failed.') }
} finally {
  Pop-Location
}

# ---------- 4. Accès réseau ----------
$config = Join-Path $Dir 'panel-config.cmd'
if (-not (Test-Path $config)) {
  Step (T 'Accès depuis les autres appareils' 'Access from other devices')
  Info (T "Par défaut, le panel n'est accessible que depuis ce PC." 'By default the panel is only reachable from this PC.')
  Info (T 'Chaque personne se connecte avec son propre compte (le propriétaire choisit ses droits).' 'Everyone signs in with their own account (the owner chooses their permissions).')
  $lan = if ($env:PANEL_LAN) { $env:PANEL_LAN -eq '1' } else { Ask (T 'Ouvrir le panel aux autres appareils de ton réseau (téléphone, autre PC) ?' 'Open the panel to other devices on your network (phone, other PC)?') $false }
  $lines = @('@rem Reglages du panel, lus par start-panel.cmd (modifiable).', '@rem HOST=0.0.0.0 : accessible depuis le reseau local ; 127.0.0.1 : ce PC seulement.')
  $lines += if ($lan) { 'set HOST=0.0.0.0' } else { 'set HOST=127.0.0.1' }
  $lines += 'set PORT=8080'
  Set-Content -Path $config -Value $lines -Encoding ASCII
  if ($lan) { Info (T "Au premier lancement, accepte l'alerte du pare-feu Windows (réseaux privés)." 'On first launch, accept the Windows Firewall prompt (private networks).') }
}

# ---------- 5. Raccourcis ----------
Step (T 'Raccourcis' 'Shortcuts')
$launcher = Join-Path $Dir 'start-panel.cmd'
$icon = Join-Path $Dir 'public\favicon.ico'
$desktop = [Environment]::GetFolderPath('Desktop')
$programs = Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'
New-Shortcut (Join-Path $desktop "$AppName.lnk") $launcher $Dir $icon
New-Shortcut (Join-Path $programs "$AppName.lnk") $launcher $Dir $icon
Info (T "« $AppName » ajouté au Bureau et au menu Démarrer." "`"$AppName`" added to the Desktop and Start menu.")

# ---------- Fin ----------
Write-Host "`n  $(T 'Installation terminée !' 'Setup complete!')" -ForegroundColor Green
Info (T "Double-clique sur « $AppName » : la page s'ouvre dans ton navigateur et te demande de créer le compte propriétaire." "Double-click `"$AppName`": the page opens in your browser and asks you to create the owner account.")
Info (T 'Pour mettre à jour plus tard : Paramètres > Mise à jour du panel.' 'To update later: Settings > Panel update.')
Info (T "Le panel tourne sans fenêtre. Pour l'arrêter : Paramètres > Arrêter le panel." 'The panel runs without a window. To stop it: Settings > Stop the panel.')
if (Ask (T 'Lancer le panel maintenant ?' 'Start the panel now?') $true) {
  Start-Process -FilePath $launcher -WorkingDirectory $Dir -WindowStyle Minimized
}
