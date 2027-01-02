<img src="public/logo.svg" alt="" width="96" height="96">

# Minecraft Modpack Panel

[English](README.md) · **Français**

Un panel web léger, auto-hébergé, pour créer et gérer des **serveurs Minecraft moddés** à partir de **modpacks CurseForge**. Tu choisis un modpack et le panel l'installe, avec le bon mod loader et la bonne version de Java. Tu le gères ensuite depuis ton navigateur ou ton téléphone.

![Onglet Performances](docs/screenshots/performance.png)

## Fonctionnalités

- **Installation de modpacks en un clic** depuis CurseForge. Le panel utilise le *server pack* officiel quand il existe. Sinon, il reconstruit le serveur depuis le pack client (overrides, mods, loader).
- **Serveurs sans modpack** : **Vanilla**, **Paper** (plugins) ou **Fabric** (tes propres mods), créés depuis le panel en quelques clics. Pas besoin de clé CurseForge.
- **Mod loaders** : Forge, NeoForge et Fabric, installés automatiquement.
- **Java automatique** : la bonne version (8, 17, 21 ou 25) est téléchargée depuis Adoptium (Eclipse Temurin), avec vérification de la somme de contrôle.
- **Console en direct** (WebSocket), avec historique des commandes (↑/↓).
- **Contrôles** : démarrer, arrêter proprement, redémarrer, forcer l'arrêt. Le serveur redémarre automatiquement après un crash.
- **Joueurs** : liste des joueurs en ligne, op/deop, expulsion, bannissement, whitelist, mode de jeu, joueurs déjà venus.
- **Performances** : CPU, charge du cœur du jeu (thread principal), RAM et TPS en direct, avec graphiques sur une heure et alertes de lag. Le TPS est lu via `forge tps`, `neoforge tps` ou `tick query` (1.20.3+), sans encombrer la console.
- **Mods** : liste des mods installés avec leur vrai nom et leur version, activation ou désactivation en un clic (pratique quand un mod fait crasher le serveur), ajout de `.jar` par glisser-déposer, repérage des mods « client uniquement ». Sur Paper, le même onglet gère les **plugins**.
- **Recherche de mods et de plugins** sur Modrinth et CurseForge, depuis le panel : seules les versions faites pour ton serveur sont proposées, et les dépendances sont installées avec.
- **Mise à jour des mods et plugins en un clic**, d'après Modrinth : sauvegarde avant, et bouton pour remettre les versions d'avant.
- **Mise à jour du modpack en un clic** : sauvegarde complète avant (monde, mods, configs), anciens mods retirés, mods ajoutés et configs modifiées conservés, et un bouton pour revenir à la version précédente.
- **Tâches planifiées** : redémarrage chaque nuit avec annonces aux joueurs (5 min et 1 min avant), démarrage, arrêt, sauvegarde ou commande programmés selon les jours de la semaine.
- **Gestionnaire de fichiers** : parcourir le dossier du serveur, modifier les configs (`.toml`, `.json`, `.cfg`…) dans le navigateur, envoyer, télécharger et supprimer des fichiers.
- **Crash reports** : quand un serveur plante, le panel affiche la cause, les mods suspects et les dépendances manquantes, avec un lien vers le rapport complet.
- **Notifications Discord** (webhook) : serveur en ligne ou arrêté, crash avec mods suspects, joueurs qui se connectent ou se déconnectent, sauvegardes ratées. Un réglage commun, ou un salon et des choix propres à chaque serveur (onglet **Discord** du serveur).
- **Bot Discord** ([minecraft-modpack-panel-bot](https://github.com/ChoupiViP/minecraft-modpack-panel-bot)) : message de statut en direct, `/start`, `/stop`, console à distance et chat Minecraft ↔ Discord. Le panel lui donne une clé à accès limité et peut ouvrir un tunnel Cloudflare gratuit pour que le bot soit hébergé ailleurs (Render…).
- **Comptes et droits** : invite d'autres gestionnaires avec un lien et choisis, serveur par serveur, ce que chacun peut faire.
- **Sécurité** : double authentification, blocage après trop d'essais ratés et journal d'activité (qui a fait quoi, et depuis quelle adresse).
- **Installation facile sur Windows** : une ligne PowerShell (ou un double-clic) installe Node.js, le panel et un raccourci sur le Bureau.
- **Mise à jour du panel en un clic** depuis ses paramètres, avec retour automatique à l'ancienne version en cas de problème.
- **Démarrage avec Windows** : le panel peut se lancer tout seul à l'ouverture de session (sans fenêtre), et chaque serveur peut démarrer automatiquement avec le panel.
- **Plusieurs serveurs** en parallèle, chacun sur son port.
- **Sauvegardes** manuelles ou planifiées. La sauvegarde du monde est mise en pause (`save-off` / `save-all`) pendant la copie. Les anciennes sauvegardes sont supprimées par rotation, et chaque sauvegarde peut être téléchargée ou restaurée.
- Éditeur de `server.properties`, réglage de la RAM et des arguments JVM.
- **Interface bilingue** (English / Français), utilisable aussi sur mobile.

## Prérequis

- [Node.js](https://nodejs.org/) 20 ou plus récent (installé automatiquement par l'installeur Windows)
- Une **clé API CurseForge** gratuite, seulement pour les modpacks : <https://console.curseforge.com/> → *API Keys*
- Windows, Linux ou macOS. Java est téléchargé automatiquement si besoin.

## Installation sur Windows (le plus simple)

Ouvre **PowerShell** et colle cette ligne :

```powershell
irm https://raw.githubusercontent.com/ChoupiViP/minecraft-modpack-panel/main/install.ps1 | iex
```

Le script installe Node.js si besoin (via winget, sinon l'installeur officiel), télécharge le panel dans `%LOCALAPPDATA%\MinecraftModpackPanel`, installe les dépendances et crée un raccourci **Minecraft Modpack Panel** sur le Bureau et dans le menu Démarrer. Il te demande aussi si le panel doit être accessible depuis les autres appareils de ton réseau.

Tu as déjà téléchargé le dossier (ZIP ou `git clone`) ? Double-clique sur **`install-windows.cmd`** : même chose, sur place.

Ensuite, double-clique sur le raccourci : la page s'ouvre dans ton navigateur. Le panel tourne en arrière-plan, sans fenêtre, et continue quand tu fermes la page ; le raccourci la rouvre. Pour arrêter le panel et ses serveurs, utilise **Paramètres → Arrêter le panel**. Ses messages sont dans `data/panel.log`, qui s'ouvre tout seul si le panel ne démarre pas. Pour **mettre à jour**, voir [Mise à jour](#mise-à-jour).

## Mise à jour

Quand une nouvelle version sort, le propriétaire voit **⬆ Mise à jour disponible** dans la barre latérale. **Paramètres → Mise à jour du panel → Mettre à jour** s'occupe du reste : la nouvelle version est téléchargée et essayée pendant que tes serveurs tournent, puis les serveurs sont arrêtés proprement, le panel redémarre et les serveurs qui étaient allumés sont relancés. Les serveurs, sauvegardes et comptes dans `data/` sont conservés. Si la nouvelle version ne démarre pas, la précédente est remise en place.

- Une version installée avant l'arrivée de cette fonction doit être mise à jour une dernière fois en relançant l'installation.
- Installation avec `git clone` : lance `git pull`, puis `npm ci`, et redémarre le panel.

## Démarrage (Linux, macOS ou installation manuelle)

```bash
git clone https://github.com/ChoupiViP/minecraft-modpack-panel.git
cd minecraft-modpack-panel
npm install
npm start
```

Puis ouvre <http://localhost:8080> :

1. **Premier lancement** : crée le compte **propriétaire** (nom d'utilisateur + mot de passe).
2. Pour les modpacks, **Paramètres** : colle ta clé API CurseForge.
3. **Nouveau serveur** : cherche un modpack, ou choisis Vanilla, Paper ou Fabric, choisis la version, accepte l'EULA, puis clique sur **Créer et installer**.
4. Une fois l'installation terminée, clique sur **Démarrer**.

## Plusieurs gestionnaires

Le panel demande toujours de se connecter. Le premier compte créé est le **propriétaire** : lui seul gère les comptes, dans **👥 Utilisateurs**.

- **Inviter quelqu'un** : choisis ses droits et ses serveurs, puis envoie-lui le lien d'invitation. Il choisit lui-même son mot de passe. Le lien sert une seule fois et expire au bout de 7 jours.
- **Droits** (cumulables, avec des préréglages Spectateur / Modérateur / Gestionnaire / Administrateur) : démarrer/arrêter, envoyer des commandes, gérer les joueurs, les mods, les fichiers, les tâches planifiées, les sauvegardes, les réglages du serveur, créer ou supprimer des serveurs, paramètres du panel.
- **Serveurs** : tous (y compris les futurs) ou seulement certains. Un compte ne voit même pas les serveurs auxquels il n'a pas accès.
- Le propriétaire peut modifier les droits à tout moment (effet immédiat), définir un nouveau mot de passe pour un compte ou le supprimer (il est déconnecté tout de suite).

### Sécurité

- **Double authentification** : chacun l'active pour son compte, dans **👥 Utilisateurs** (propriétaire) ou **👤 Mon compte**, avec une application comme Google Authenticator, Microsoft Authenticator, Aegis ou 2FAS. Huit codes de secours à usage unique sont donnés à l'activation.
  - Un gestionnaire qui a perdu son téléphone et ses codes : le propriétaire clique sur **Réinitialiser la 2FA**.
  - Le propriétaire : sur la page du code, **Téléphone et codes de secours perdus ?** écrit un code valable 15 minutes dans `data/2fa-rescue-code.txt`, sur le PC du panel. S'en servir désactive la double authentification, à réactiver ensuite.
- **Essais ratés** : 10 depuis une même adresse ou 20 sur un même compte bloquent la connexion 15 minutes ; 10 codes de double authentification faux la bloquent une heure. Un appareil déjà connecté à ce compte n'est pas touché par le blocage du compte.
- **Journal d'activité** (📜, propriétaire seulement) : connexions, essais ratés, serveurs, commandes, fichiers, mods, sauvegardes, comptes et paramètres. Il est enregistré dans `data/audit.jsonl` (environ 10 Mo au maximum, les plus anciennes lignes sont effacées).
- Les mots de passe sont hachés (scrypt).
- Les droits **mods**, **fichiers** et **réglages du serveur** permettent de faire exécuter du code sur le PC : ne les donne qu'à des personnes de confiance.

## Accès depuis un téléphone ou un autre PC

Par défaut, le panel n'écoute que sur `127.0.0.1`. Pour y accéder depuis ton réseau local, réponds **oui** à la question de l'installeur Windows (ou modifie `panel-config.cmd`), ou lance le panel avec `HOST=0.0.0.0` :

```powershell
# Windows PowerShell
$env:HOST="0.0.0.0"; npm start
```

```bash
# Linux / macOS
HOST=0.0.0.0 npm start
```

Ouvre ensuite `http://<ip-du-pc>:8080` sur ton téléphone et connecte-toi avec ton compte.

Le compte propriétaire se crée **depuis le PC qui fait tourner le panel** (`http://localhost:8080`). Pour le créer à distance (serveur sans écran), lance le panel avec `PANEL_PASSWORD` : sa valeur sert de code d'installation.

| Variable | Défaut | Description |
|---|---|---|
| `HOST` | `127.0.0.1` | Adresse d'écoute (`0.0.0.0` = tout le réseau) |
| `PORT` | `8080` | Port du panel |
| `PANEL_PASSWORD` | *(aucun)* | Code pour créer le compte propriétaire à distance |
| `PANEL_DATA_DIR` | `data/` | Dossier des données (serveurs, sauvegardes, comptes) |

> N'ouvre pas le port du panel sur Internet : sans HTTPS, les mots de passe circulent en clair. Utilise un VPN (Tailscale, WireGuard…), le tunnel Cloudflare (HTTPS) ou un reverse proxy avec HTTPS, et active la double authentification.

## Bot Discord

Le bot [minecraft-modpack-panel-bot](https://github.com/ChoupiViP/minecraft-modpack-panel-bot) contrôle le panel depuis Discord. Dans **Paramètres → Bot Discord** :

- **Clé du bot** : copie-la dans la variable `BOT_SECRET` du bot. Elle donne seulement accès à la liste des serveurs, au démarrage, à l'arrêt, au redémarrage, à la console et aux réglages du bot (pas aux fichiers, mods, sauvegardes ni paramètres du panel). **Régénérer** la révoque immédiatement.
- **Tunnel Cloudflare** : rend le panel joignable en HTTPS depuis Internet sans ouvrir de port, pour héberger le bot ailleurs (Render…). `cloudflared` est téléchargé automatiquement (Windows et Linux ; sur macOS, `brew install cloudflared`). Le compte propriétaire doit d'abord être créé.
  - Sans domaine, le tunnel reçoit une adresse temporaire `trycloudflare.com` qui change à chaque démarrage (le bot est prévenu automatiquement).
  - Avec ton propre domaine (DNS géré par Cloudflare, gratuit) : crée un tunnel dans **Cloudflare Zero Trust → Networks → Tunnels** avec un nom d'hôte public comme `panel.exemple.fr` vers `http://localhost:8080`, puis colle le token du tunnel et l'adresse dans le panel. L'adresse ne change plus jamais.
- Le panel envoie son adresse actuelle au bot toutes les 5 minutes, ce qui garde aussi éveillé un service Render gratuit. Les réglages du bot (salons, rôles, chat) sont enregistrés par le panel dans `data/bot.json`.
- **Plusieurs Discord** : avec **Configurer le bot**, choisis pour chaque serveur Discord quels serveurs Minecraft y sont gérés, avec ses propres rôles et salons.
- **Serveur par serveur** : dans l'onglet **Discord** d'un serveur, décoche « Le bot Discord voit et contrôle ce serveur » pour le cacher au bot (statut, commandes et chat).

L'installation complète est décrite dans le README du bot.

## Démarrage automatique

- **Windows** : dans **Paramètres → Démarrage avec Windows**, clique sur **Activer**. Le panel se lance alors sans fenêtre à l'ouverture de ta session, avec la même adresse et le même port qu'actuellement. Coche **Démarrer automatiquement quand le panel se lance** dans les réglages d'un serveur pour qu'il démarre aussi.
- **Linux** : crée un service systemd, par exemple `/etc/systemd/system/mc-panel.service` :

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

Puis lance `sudo systemctl enable --now mc-panel`.

## Versions de Java

| Minecraft | Java |
|---|---|
| ≤ 1.16.5 | 8 |
| 1.17 – 1.20.4 | 17 |
| 1.20.5 – 1.21.x | 21 |
| ≥ 26.1 | 25 |

Les anciens Forge 1.16.5 (avant 36.2.26) plantent avec les versions récentes de Java : le panel les met automatiquement à jour vers la version de Forge recommandée lors de l'installation d'un modpack.

Le panel installe la version requise dans `data/java/` à l'installation d'un modpack. Tu peux aussi installer des versions depuis **Paramètres → Versions de Java**.

## Limites connues

- Certaines clés API CurseForge n'ont pas le droit d'utiliser la recherche complète ni de lister toutes les versions d'un modpack. Le panel affiche alors les modpacks mis en avant et accepte un **ID de projet** (encadré « About Project » de la page du modpack) ; les versions proposées sont les dernières du modpack.

- Certains auteurs interdisent le téléchargement de leurs mods via l'API CurseForge. Ceux qui sont utiles au serveur sont listés avec un lien pour les télécharger à la main (les packs de textures et les mods réservés aux joueurs, d'après CurseForge et Modrinth, sont écartés).
- La recherche de plugins (Paper) se fait sur Modrinth seulement. La recherche de mods sur CurseForge demande une clé API qui l'autorise ; sinon, colle l'ID du projet.
- Quand le serveur est construit depuis un pack client, le panel désactive les mods réservés aux joueurs qu'il reconnaît grâce à CurseForge et Modrinth. Si un mod oublié fait planter le serveur, désactive-le dans l'onglet **Mods**.
- Vanilla est proposé à partir de Minecraft 1.12, et Paper avant 1.18.1 seulement dans la dernière version de chaque branche (1.16.5, 1.12.2, 1.8.8…) : les autres sont exposées à la faille Log4Shell (CVE-2021-44228). Le panel protège Vanilla 1.12 à 1.18 au démarrage.
- Les sauvegardes contiennent le monde (toutes les dimensions) et, sur Paper, le dossier `plugins/` (sauf les images de carte de dynmap). Sous Windows, une base de données de plugin verrouillée par le serveur en marche ne peut pas être copiée : la console le signale, et une sauvegarde serveur arrêté l'inclut.
- Les mises à jour de mods et plugins sont cherchées sur Modrinth seulement ; un fichier que Modrinth ne connaît pas est listé comme « non suivi ».
- Les packs qui utilisent *ServerStarter* ou des scripts d'installation exotiques peuvent demander une intervention manuelle.
- Le TPS n'est pas mesurable automatiquement sur Fabric avant la 1.20.3, faute de commande intégrée.

## Contribuer

Les issues et les pull requests sont les bienvenues.

- Le projet n'a **pas d'étape de build** : modifie les fichiers et recharge la page. `npm run dev` relance le serveur à chaque modification du backend.
- Lance `npm test` avant d'ouvrir une pull request. Les tests utilisent le lanceur intégré à Node, donc rien à installer. La CI les exécute sous Linux et Windows.
- Chaque nouveau message de l'interface ou du backend doit être ajouté dans les **deux** langues. Un test le vérifie.
- Pour **ajouter une langue**, copie le bloc `en` de [`public/i18n.js`](public/i18n.js) et de [`src/i18n.js`](src/i18n.js), traduis les valeurs, puis ajoute-la à `LANGS`.

## Licence

[MIT](LICENSE) © ChoupiViP

*Projet non affilié à Mojang, Microsoft ou CurseForge/Overwolf. Minecraft est une marque de Mojang Synergies AB.*
