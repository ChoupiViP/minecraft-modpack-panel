<img src="public/logo.svg" alt="" width="96" height="96">

# Minecraft Modpack Panel

**English** · [Français](README.fr.md)

A lightweight, self-hosted web panel to create and manage **modded Minecraft servers** from **CurseForge modpacks**. Pick a modpack and the panel installs it, along with the right mod loader and the right Java version. You then manage it from your browser or your phone.

![Performance tab](docs/screenshots/performance.png)

## Features

- **One-click modpack install** from CurseForge. The panel uses the official *server pack* when there is one. Otherwise it rebuilds the server from the client pack (overrides, mods, loader).
- **Servers without a modpack**: **Vanilla**, **Paper** (plugins) or **Fabric** (your own mods), created from the panel in a few clicks. No CurseForge key needed.
- **Mod loaders**: Forge, NeoForge and Fabric, installed automatically.
- **Automatic Java**: the right version (8, 17, 21 or 25) is downloaded from Adoptium (Eclipse Temurin) and its checksum is verified.
- **Live console** over WebSocket, with command history (↑/↓).
- **Controls**: start, graceful stop, restart and kill. The server restarts automatically after a crash.
- **Players**: online list, op/deop, kick, ban/unban, whitelist, game mode and returning players.
- **Performance**: live CPU, game core load (main thread), RAM and TPS with one-hour charts and lag warnings. TPS is read with `forge tps`, `neoforge tps` or `tick query` (1.20.3+), without cluttering the console.
- **Mods**: list installed mods with their real name and version, enable/disable one in a click (handy when a mod crashes the server), add `.jar` files by drag and drop, and spot *client-only* mods. On Paper, the same tab manages **plugins**.
- **Find mods and plugins** on Modrinth and CurseForge from the panel: only versions made for your server are offered, and their dependencies are installed too.
- **One-click mod and plugin updates** from Modrinth: backup first, and a button to put the previous versions back.
- **One-click modpack update**: full backup first (world, mods, configs), old mods removed, your own mods and modified configs kept, and a button to go back to the previous version.
- **Scheduled tasks**: nightly restart with in-game warnings (5 min and 1 min before), scheduled start/stop/backup/command, per day of the week.
- **File manager**: browse the server folder, edit configs (`.toml`, `.json`, `.cfg`…) in the browser, upload, download and delete files.
- **Crash reports**: when a server crashes, the panel shows the cause, the suspected mods and the missing dependencies, with a link to the full report.
- **Discord notifications** (webhook): server online/stopped, crash with suspected mods, players joining/leaving, failed backups. One shared setting, or a channel and choices for each server (the server's **Discord** tab).
- **Discord bot** ([minecraft-modpack-panel-bot](https://github.com/ChoupiViP/minecraft-modpack-panel-bot)): live status message, `/start`, `/stop`, remote console and Minecraft ↔ Discord chat. The panel gives it a limited-access key and can open a free Cloudflare tunnel so the bot can be hosted elsewhere (e.g. Render).
- **Accounts and permissions**: invite other managers with a link and choose, server by server, what each one can do.
- **Security**: two-factor authentication, blocking after too many failed attempts, and an activity log (who did what, and from which address).
- **Easy Windows install**: one PowerShell line (or a double-click) installs Node.js, the panel and a Desktop shortcut.
- **One-click updates** of the panel from its settings, with automatic rollback.
- **Start with Windows**: the panel can start itself at login (no window), and each server can start automatically with the panel.
- **Multiple servers** side by side, each on its own port.
- **Backups**: manual or scheduled. Saving is paused (`save-off` / `save-all`) during the copy. Old backups are rotated out, and backups can be downloaded or restored.
- `server.properties` editor, RAM and JVM argument settings.
- **Bilingual interface** (English / Français) that also works on mobile.

| Mods | Scheduled tasks |
|---|---|
| ![Mods](docs/screenshots/mods.png) | ![Scheduled tasks](docs/screenshots/schedules.png) |
| **Crash analysis** | **File manager** |
| ![Crash analysis](docs/screenshots/crash.png) | ![File manager](docs/screenshots/files.png) |

| Players | Console | Mobile |
|---|---|---|
| ![Players](docs/screenshots/players.png) | ![Console](docs/screenshots/console.png) | ![Mobile](docs/screenshots/mobile.png) |

## Requirements

- [Node.js](https://nodejs.org/) 20 or newer (installed automatically by the Windows installer)
- A free **CurseForge API key**, for modpacks only: <https://console.curseforge.com/> → *API Keys*
- Windows, Linux or macOS. Java is downloaded automatically if needed.

## Windows install (easiest)

Open **PowerShell** and paste this line:

```powershell
irm https://raw.githubusercontent.com/ChoupiViP/minecraft-modpack-panel/main/install.ps1 | iex
```

The script installs Node.js if needed (with winget, otherwise the official installer), downloads the panel to `%LOCALAPPDATA%\MinecraftModpackPanel`, installs the dependencies and creates a **Minecraft Modpack Panel** shortcut on the Desktop and in the Start menu. It also asks whether other devices on your network may reach the panel.

Already downloaded the folder (ZIP or `git clone`)? Double-click **`install-windows.cmd`**: same thing, in place.

Then double-click the shortcut: the page opens in your browser. The panel runs in the background, without a window, and keeps running when you close the page; the shortcut opens it again. To stop the panel and its servers, use **Settings → Stop the panel**. Its messages are in `data/panel.log`, which opens by itself if the panel cannot start. To **update**, see [Updating](#updating).

## Updating

When a new version is out, the owner sees **⬆ Update available** in the sidebar. **Settings → Panel update → Update** does the rest: the new version is downloaded and tried out while your servers keep running, then the servers are stopped cleanly, the panel restarts and the servers that were running are started again. Servers, backups and accounts in `data/` are kept. If the new version doesn't start, the previous one is put back.

- Versions installed before this feature existed must be updated one last time by running the setup again.
- Installed with `git clone`: run `git pull`, then `npm ci`, and restart the panel.

## Getting started (Linux, macOS or manual install)

```bash
git clone https://github.com/ChoupiViP/minecraft-modpack-panel.git
cd minecraft-modpack-panel
npm install
npm start
```

Then open <http://localhost:8080>:

1. **First launch**: create the **owner** account (username + password).
2. For modpacks, **Settings**: paste your CurseForge API key.
3. **New server**: search for a modpack, or choose Vanilla, Paper or Fabric, pick a version, accept the EULA and click **Create and install**.
4. When the installation is finished, click **Start**.

## Several managers

The panel always asks you to sign in. The first account is the **owner**: only the owner manages accounts, in **👥 Users**.

- **Invite someone**: choose their permissions and servers, then send them the invitation link. They pick their own password. The link works once and expires after 7 days.
- **Permissions** (combinable, with Viewer / Moderator / Manager / Administrator presets): start/stop, send commands, manage players, mods, files, scheduled tasks, backups, server settings, create or delete servers, panel settings.
- **Servers**: all of them (including future ones) or only some. An account does not even see servers it has no access to.
- The owner can change permissions at any time (immediate effect), set a new password for an account or delete it (it is signed out right away).

### Security

- **Two-factor authentication**: everyone turns it on for their own account, in **👥 Users** (owner) or **👤 My account**, with an app such as Google Authenticator, Microsoft Authenticator, Aegis or 2FAS. Eight single-use recovery codes are given when it is turned on.
  - A manager who lost their phone and codes: the owner clicks **Reset 2FA**.
  - The owner: on the code page, **Lost your phone and your recovery codes?** writes a code valid for 15 minutes to `data/2fa-rescue-code.txt`, on the PC running the panel. Using it turns two-factor authentication off, to be turned on again afterwards.
- **Failed attempts**: 10 from one address or 20 on one account block sign-in for 15 minutes; 10 wrong two-factor codes block it for an hour. A device that has already signed in to the account is not affected by the account block.
- **Activity log** (📜, owner only): sign-ins, failed attempts, servers, commands, files, mods, backups, accounts and settings. It is stored in `data/audit.jsonl` (about 10 MB at most, oldest lines are dropped).
- Passwords are hashed (scrypt).
- The **mods**, **files** and **server settings** permissions allow running code on the PC: only give them to people you trust.

## Access from your phone or another computer

By default the panel only listens on `127.0.0.1`. To reach it from your local network, answer **yes** in the Windows installer (or edit `panel-config.cmd`), or start the panel with `HOST=0.0.0.0`:

```bash
# Linux / macOS
HOST=0.0.0.0 npm start
```

```powershell
# Windows PowerShell
$env:HOST="0.0.0.0"; npm start
```

Then open `http://<your-pc-ip>:8080` on your phone and sign in with your account.

The owner account is created **from the PC running the panel** (`http://localhost:8080`). To create it remotely (headless server), start the panel with `PANEL_PASSWORD`: its value is used as a setup code.

| Variable | Default | Description |
|---|---|---|
| `HOST` | `127.0.0.1` | Address to listen on (`0.0.0.0` = whole network) |
| `PORT` | `8080` | Panel port |
| `PANEL_PASSWORD` | *(none)* | Code to create the owner account remotely |
| `PANEL_DATA_DIR` | `data/` | Data folder (servers, backups, accounts) |

> Do not open the panel's port to the internet: without HTTPS, passwords travel in clear text. Use a VPN (Tailscale, WireGuard…), the Cloudflare tunnel (HTTPS) or a reverse proxy with HTTPS, and turn on two-factor authentication.

## Discord bot

The companion bot [minecraft-modpack-panel-bot](https://github.com/ChoupiViP/minecraft-modpack-panel-bot) controls the panel from Discord. In **Settings → Discord bot**:

- **Bot key**: copy it into the bot's `BOT_SECRET` variable. It only gives access to the server list, start/stop/restart, the console and the bot's own settings (not files, mods, backups or panel settings). **Regenerate** revokes it immediately.
- **Cloudflare tunnel**: makes the panel reachable over HTTPS from the Internet without opening a port, so the bot can run on a host such as Render. `cloudflared` is downloaded automatically (Windows and Linux; on macOS, `brew install cloudflared`). The owner account must be created first.
  - Without a domain, the tunnel gets a temporary `trycloudflare.com` address that changes at each start (the bot is told automatically).
  - With your own domain (its DNS managed by Cloudflare, free): create a tunnel in **Cloudflare Zero Trust → Networks → Tunnels** with a public hostname such as `panel.example.com` pointing to `http://localhost:8080`, then paste the tunnel token and the address in the panel. The address never changes.
- The panel sends its current address to the bot every 5 minutes, which also keeps a free Render service awake. The bot's settings (channels, roles, chat) are stored by the panel in `data/bot.json`.
- **Several Discord servers**: with **Configure the bot**, choose for each Discord server which Minecraft servers it manages, with its own roles and channels.
- **Server by server**: in a server's **Discord** tab, untick “The Discord bot sees and controls this server” to hide it from the bot (status, commands and chat).

See the bot's README for the full setup.

## Start on boot

- **Windows**: in **Settings → Start with Windows**, click **Enable**. The panel then starts without a window when you log in, with the same address and port as now. Tick **Start automatically when the panel starts** in a server's settings to start that server too.
- **Linux**: create a systemd service, for example `/etc/systemd/system/mc-panel.service`:

```ini
[Unit]
Description=Minecraft Modpack Panel
After=network-online.target

[Service]
User=minecraft
WorkingDirectory=/opt/minecraft-modpack-panel
Environment=HOST=0.0.0.0
ExecStart=/usr/bin/node src/server.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Then run `sudo systemctl enable --now mc-panel`.

## Java versions

| Minecraft | Java |
|---|---|
| ≤ 1.16.5 | 8 |
| 1.17 – 1.20.4 | 17 |
| 1.20.5 – 1.21.x | 21 |
| ≥ 26.1 | 25 |

Old Forge 1.16.5 builds (before 36.2.26) crash on recent Java versions; the panel upgrades them automatically to the recommended Forge 1.16.5 build when installing a modpack.

The panel installs the required version into `data/java/` when it installs a modpack. You can also install versions from **Settings → Java versions**.

## Known limitations

- Some CurseForge API keys are not allowed to use full search or to list every version of a modpack. The panel then shows the featured modpacks and accepts a **project ID** (shown in the “About Project” box of the modpack page); versions come from the modpack's latest files.

- Some mod authors don't allow downloads through the CurseForge API. The ones the server needs are listed with a link so you can download them manually (resource packs and client-only mods, according to CurseForge and Modrinth, are left out).
- Plugins (Paper) are searched on Modrinth only. Searching mods on CurseForge needs an API key that allows it; otherwise, paste the project ID.
- When a server is built from a client pack, the panel disables the *client-only* mods it recognizes through CurseForge and Modrinth. If one it missed crashes the server, disable it in the **Mods** tab.
- Vanilla is offered from Minecraft 1.12, and Paper before 1.18.1 only in the last version of each branch (1.16.5, 1.12.2, 1.8.8…): the others are exposed to the Log4Shell flaw (CVE-2021-44228). The panel protects Vanilla 1.12 to 1.18 when it starts them.
- Backups contain the world (all dimensions) and, on Paper, the `plugins/` folder (except dynmap map images). On Windows, a plugin database locked by the running server cannot be copied: the console says so, and a backup made with the server stopped includes it.
- Mod and plugin updates are looked up on Modrinth only; a file Modrinth does not know is listed as "not tracked".
- Packs that rely on *ServerStarter* or unusual install scripts may need manual steps.
- TPS can't be measured automatically on Fabric before 1.20.3, because there is no built-in command.

## Project structure

```
src/launcher.js         restarts the panel after an update, goes back if it fails
src/update.js           panel update (check, download, trial run)
src/swap.js             file replacement and rollback for updates
src/server.js           REST API + WebSocket + static files
src/installer.js        modpack + loader installation, launch detection
src/software.js         servers without a modpack (Vanilla, Paper, Fabric)
src/updater.js          modpack update (compare, swap, recover)
src/pack-files.js       original content of each installed modpack
src/process-manager.js  Java processes, console, status, players, auto-restart
src/stats.js            CPU / RAM / TPS sampling
src/players.js          player management (ops, whitelist, bans)
src/backups.js          zip backups + automatic backup interval
src/mods.js             mod list (jar metadata), enable/disable, upload
src/scheduler.js        scheduled tasks (restart, start, stop, backup, command)
src/files.js            file manager (sandboxed to the server folder)
src/crashes.js          crash report analysis
src/notify.js           Discord notifications
src/autostart.js        start with Windows
src/users.js            accounts, sessions, invitations and permissions
src/botlink.js          Discord bot link (bot key, Cloudflare tunnel, bot settings)
src/java.js             Java detection and download (Adoptium)
src/curseforge.js       CurseForge API client
src/modrinth.js         Modrinth API: search, files, client-only mod lookup
src/catalog.js          find and install mods and plugins with their dependencies
src/mod-updates.js      update installed mods and plugins, go back
src/i18n.js             backend messages (FR / EN)
public/                 web UI (plain HTML/CSS/JS, no build step)
public/i18n.js          UI translations (FR / EN)
test/                   automated tests (node:test)
data/                   servers, backups, Java, settings, accounts (created at runtime, git-ignored)
install.ps1             Windows installer (Node.js, dependencies, shortcuts)
start-panel.cmd         Windows launcher (used by the shortcut)
src/start.js            starts the panel in the background, or opens it if it is already running
```

## Contributing

Issues and pull requests are welcome.

- The project has **no build step**: edit the files and refresh the page. Run `npm run dev` to restart the server when the backend changes.
- Run `npm test` before opening a pull request. The tests use Node's built-in test runner, so there's nothing extra to install. CI runs them on Linux and Windows.
- Every new UI or backend message must be added in **both** languages. A test checks this.
- To **add a language**, copy the `en` block in [`public/i18n.js`](public/i18n.js) and [`src/i18n.js`](src/i18n.js), translate the values, then register it in `LANGS`.

## License

[MIT](LICENSE) © ChoupiViP

*Not affiliated with Mojang, Microsoft or CurseForge/Overwolf. Minecraft is a trademark of Mojang Synergies AB.*
