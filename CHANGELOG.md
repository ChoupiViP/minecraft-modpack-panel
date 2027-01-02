# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/) and the project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Several Discord servers for the bot**: the bot's settings (Minecraft servers, roles, status and chat channels) are now stored for each Discord server, so each one only manages the Minecraft servers chosen for it. Existing settings are converted, and a bot that is not updated yet keeps working with its Discord server.
- **Discord settings for each server** (the server's Discord tab): use the panel's notifications, its own webhook and events, or none, and choose whether the Discord bot sees the server. A hidden server disappears from the bot's status message, commands and chat; its chat channel is kept for when it is shown again. Existing servers keep working as before.
- **Two-factor authentication** (Users / My account): codes from an authenticator app, with a QR code and 8 single-use recovery codes. The owner can reset it for a manager; an owner who lost everything gets a rescue code written to a file on the PC running the panel.
- **Activity log** (owner only): who did what, when and from which address, including failed sign-ins and refused actions, with filters. Passwords, keys and invitation links are never written to it.
- **Stronger sign-in blocking**: attempts are also counted per account (20) and for two-factor codes (10, blocked for an hour), and IPv6 addresses are grouped by network. A device that already signed in to the account is not locked out by someone else's attempts.
- Security headers (content security policy, no framing, HSTS over HTTPS).
- **One-click mod and plugin updates** (Mods and Plugins tabs): new versions are looked up on Modrinth, for one mod or all of them, with the libraries they need. The world (and plugin data) is backed up first, and the previous versions can be put back in one click. Mods from a modpack are left out: they are updated with it.
- **Backups of Paper servers include the `plugins` folder** (plugins, settings, permissions, regions, money...). When restoring, you choose between everything and the world only.
- **Find and install mods and plugins** (Mods and Plugins tabs): search Modrinth (mods and Paper plugins, no key needed) or CurseForge (mods), filtered for the server's Minecraft version and loader. Before installing, the panel shows the version, the dependencies it will add, what the players also need, known conflicts and anything to download by hand. Files are verified, a mod already present is never added twice, a newer Java is used when a plugin needs it, and if anything fails the folder is left as it was.
- **Servers without a modpack** (New server): Vanilla, Paper or Fabric, for any supported Minecraft version, without a CurseForge key. The server and the right Java are downloaded from the official sites, and the Vanilla and Paper files are verified. Minecraft versions for which Paper only has experimental builds are marked, and never selected by default.
- **Plugins tab** for Paper servers, with the name, version and description of each plugin.
- Vanilla 1.12 to 1.18 servers created from the panel are protected against the Log4Shell flaw (CVE-2021-44228) when they start.
- TPS on Paper before 1.20.3.
- **One-click panel update** (Settings → Panel update, owner only): the panel checks GitHub for a new version, downloads it, installs its dependencies and tries it out while the servers keep running. It then stops the servers cleanly (players are warned), replaces its files, restarts and starts the servers that were running. If the new version does not start, the previous one is restored. `data/` and `panel-config.cmd` are kept. To make this possible, the panel now runs in a child process watched by the one you start.
- **Accounts and several managers**: the first launch creates the **owner** account. The owner invites other people with a single-use link (valid 7 days) and chooses, per account, which servers they can see and what they can do (start/stop, console commands, players, mods, files, schedules, backups, server settings, create/delete servers, panel settings), with Viewer / Moderator / Manager / Administrator presets. Changes apply immediately; deleting an account or changing a password signs it out. Passwords are hashed with scrypt, sessions use a signed `HttpOnly` cookie, sign-in is blocked for 15 minutes after 10 failures, and live console/status events are only sent to accounts with access to the server.
- **Easy Windows install**: `install.ps1` (one PowerShell line) or `install-windows.cmd` (double-click) installs Node.js if needed, the panel and its dependencies, asks whether to open the panel to the local network, and creates Desktop and Start menu shortcuts. `start-panel.cmd` starts the panel and opens the browser. Running the installer again updates the panel and keeps `data/`.
- **Discord bot link** (Settings → Discord bot) for [minecraft-modpack-panel-bot](https://github.com/ChoupiViP/minecraft-modpack-panel-bot): limited-access bot key (`Bearer`, only servers, start/stop/restart, console and bot settings; regenerating it disconnects the bot), bot settings stored in `data/bot.json`, signal sent to the bot every 5 minutes with the panel's address.
- **Cloudflare tunnel** (optional): `cloudflared` is downloaded automatically and makes the panel reachable over HTTPS without opening a port, with a temporary `trycloudflare.com` address or a fixed address on your own domain (named tunnel token). Requires the owner account.
- **One-click modpack update** (banner and **Mods** tab): installs the latest version, or one you pick. The new version is prepared aside, the whole server (world, mods, configs, loader) is backed up, then the files are swapped; if anything fails the server keeps its previous version. Old mods and the old loader are removed, mods you added and files you changed are kept (the pack's new version of those files goes to `modpack-new-configs/`). A running server is stopped and restarted. **Go back** restores the previous version in one click. The last 3 pre-update backups are kept.
- **Logo**: shown in the sidebar, on the sign-in page, in the browser tab and on the Windows shortcuts.
- **Game core load** (Performance tab): tile and one-hour chart showing how much of each 50 ms tick Minecraft's main thread uses. Above 100% the server lags, even when the CPU of the whole machine looks low.

### Fixed
- **Security**: anyone able to reach the panel could stop it, without an account, with a single request containing a malformed cookie.
- **Security**: the Cloudflare tunnel token was sent unmasked to accounts with the "panel settings" permission. Unexpected errors no longer show internal details.
- **Security**: updated `ws` and `cross-spawn`, which had known flaws.
- A backup could hang forever, with world saving turned off, when the server replaced a file during the copy (seen on Minecraft 1.16.5). The panel now waits until the save is really finished, and starts the copy again if a file disappears.
- Backups and restores now include the Nether and the End when they have their own folders (`world_nether`, `world_the_end`), as on Paper.
- A mod to download manually is no longer requested once its file is in the `mods` folder, whether it was added from the panel or copied there by hand.
- The list of mods to download manually no longer includes files the server doesn't need: resource packs, shaders and client-only mods (according to CurseForge tags and Modrinth). Lists of already installed servers are cleaned up when the panel starts.
- Client-only mods that keep a server from starting (Oculus, WaterMedia...) are now disabled when a server is built from a client pack. On an already installed server, use **Mods → Disable client-only mods**. Mods that a server mod depends on are left enabled.
- The Performance tab said "cores" for what are the processor's threads (an i5-13400F has 10 cores and 16 threads).
- Minecraft versions numbered by year (26.1 and newer) were given Java 8, so servers such as NeoForge 26.1.2 failed to start (`impossible de trouver ou charger la classe principale @libraries/...`). They now get Java 25.
- Before starting a server (button, restart, schedule, start with the panel), the panel checks its Java: if it is missing or too old for the server's Minecraft version, the right Java is used instead and downloaded if needed.

### Changed
- `PANEL_PASSWORD` no longer enables HTTP Basic authentication: accounts replace it. It is now only a setup code to create the owner account remotely.
- On Windows, the shortcut now runs the panel in the background, without a console window. Double-clicking it again opens the page of the running panel. **Settings → Stop the panel** (owner only) stops the panel and its servers cleanly; its messages go to `data/panel.log`.

## [0.4.0] - 2026-11-13

### Added
- **Files tab**: browse the server folder, edit text files (configs, scripts…) with Ctrl+S, upload, download, create folders and delete. Paths are sandboxed to the server folder.
- **Crash analysis**: when a server crashes, the panel shows the description, exception, suspected mods and missing dependencies (Forge, NeoForge, Fabric formats) and links to the full crash report.
- **Discord notifications** through a webhook: server online/stopped, crash (with suspected mods), player join/leave, failed backup. Includes a test button.
- **Start with Windows**: creates a hidden startup script with the current network settings. Servers can be set to start automatically with the panel.
- Fallback when the CurseForge API key cannot use search or list files: featured modpacks, search by project ID, versions from the modpack's latest files.
- Forge 1.16.5 builds older than 36.2.26, which crash on recent Java (8u321+, 11.0.14+), are upgraded automatically to the recommended Forge 1.16.5 build during installation.

### Fixed
- TPS responses are no longer shown in the console when a busy server answers slowly (the capture now waits for the end of the response).
- Minecraft formatting codes (`§e`, `§r`…) are removed from console lines.

### Tested
- Real CurseForge installs: *Dragon Mine Z* (Forge 1.20.1, 133 mods, built from the client pack) and *Create: Above and Beyond* (Forge 1.16.5, official server pack, Java 8 downloaded automatically).

## [0.3.0] - 2026-11-13

### Added
- **Mods tab**: lists installed mods with the name, version and description read from the jar (Fabric, Quilt, Forge, NeoForge, legacy `mcmod.info`), enables/disables a mod (`.jar.disabled`), deletes mods, and adds `.jar` files by upload or drag and drop. Fabric mods marked as client-only are flagged.
- **Schedule tab**: per-server scheduled tasks (restart, start, stop, backup, console command) at a given time on selected days. Restarts and stops can warn players in game 5 min and 1 min before.
- Automated tests with Node's built-in test runner (`npm test`), covering TPS parsing, scheduling, mod metadata, launch detection, `server.properties` editing and FR/EN translation parity.
- GitHub Actions CI on Linux and Windows with Node 20 and 22.
- `PANEL_DATA_DIR` environment variable to store data outside the project folder.

### Changed
- Small file sizes are now shown in KB instead of "0.0 MB".

## [0.2.0] - 2026-11-12

### Added
- First public release: CurseForge modpack installation (server pack or client pack rebuild), Forge/NeoForge/Fabric loaders, automatic Java download, live console, player management, CPU/RAM/TPS monitoring, multiple servers, backups, bilingual (EN/FR) mobile-friendly interface.

[0.4.0]: https://github.com/ChoupiViP/minecraft-modpack-panel/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/ChoupiViP/minecraft-modpack-panel/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/ChoupiViP/minecraft-modpack-panel/releases/tag/v0.2.0
