// Point d'entrée : API REST + WebSocket (console en direct) + interface web.
import { RESTART_CODE } from './launcher.js'; // en premier : voir launcher.js
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import { WebSocketServer } from 'ws';
import * as store from './store.js';
import * as cf from './curseforge.js';
import * as pm from './process-manager.js';
import * as backups from './backups.js';
import { checkUpdate, checkCanUpdate, updatePack, recoverUpdates } from './updater.js';
import { snapshot, savePack, forgetPack } from './pack-files.js';
import { installPack, refreshMissingMods } from './installer.js';
import { listVersions, checkSoftware, installSoftware } from './software.js';
import { t, err } from './i18n.js';
import { readProperties, setProperties } from './util.js';
import { findJavaInstalls, recommendedJava, serverJava, installJava, javaJobs, javaEvents, ensureServerJava } from './java.js';
import { getPlayers, playerAction } from './players.js';
import { startStats, stopStats, statsEvents, systemInfo, tpsCommand } from './stats.js';
import { listMods, stillMissing, setModEnabled, deleteMod, addMod, disableClientMods } from './mods.js';
import { searchCatalog, planInstall, publicPlan, installProject } from './catalog.js';
import { listUpdates, planUpdate, updateMods, rollbackMods, publicLastUpdate } from './mod-updates.js';
import { normalizeSchedules, nextRun, startScheduler } from './scheduler.js';
import * as files from './files.js';
import { listCrashes, latestCrash } from './crashes.js';
import { autostartStatus, enableAutostart, disableAutostart } from './autostart.js';
import { startNotifications, sendTest, serverDiscord, updateServerDiscord, notifyTarget, cleanWebhook, cleanEvents, DEFAULT_EVENTS } from './notify.js';
import * as botlink from './botlink.js';
import * as update from './update.js';
import * as users from './users.js';
import * as audit from './audit.js';
import { openBrowser } from './util.js';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 8080;
// Ancien mot de passe unique : sert maintenant de code pour créer le compte propriétaire à distance.
const SETUP_CODE = process.env.PANEL_PASSWORD || '';

const app = express();
// Le tunnel Cloudflare (cloudflared) se connecte en local : on fait confiance à ses en-têtes X-Forwarded-*.
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    // Seuls les scripts du panel s'exécutent, et aucun autre site ne peut l'afficher dans un cadre
    'Content-Security-Policy':
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
  if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '2mb' }));

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((e) => res.status(e.status || 500).json({ error: e.message, code: e.code }));

// ---------- Comptes et connexion ----------
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
/** Requête faite depuis ce PC (et pas relayée par le tunnel ou un reverse proxy). */
const isLocalRequest = (req) =>
  LOOPBACK.has(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'] && !req.headers.forwarded;

function currentUser(req) {
  return users.userFromSession(users.parseCookies(req.headers.cookie)[users.SESSION_COOKIE]);
}

/** Refuse les requêtes envoyées par un autre site (protection CSRF en plus du cookie SameSite=Strict). */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function login(req, res, user, extra = {}) {
  res.setHeader('Set-Cookie', [users.sessionCookie(users.createSession(user), req.secure), users.deviceCookie(user, req.secure)]);
  res.json({ user: users.publicUser(user), ...extra });
}

/** Note une action de connexion ou de compte dans le journal. */
const logAuth = (req, action, user, entry = {}) => audit.record({ user: user?.username, userId: user?.id, ip: req.ip, action, ...entry });

/** Refuse la requête si l'adresse (ou le compte visé) a trop d'échecs. Un appareil déjà connu, ou ce PC, échappe au blocage du compte. */
function checkRateLimit(req, username) {
  const knownDevice = isLocalRequest(req) || users.isKnownDevice(users.parseCookies(req.headers.cookie), username);
  const ms = users.loginBlocked(req.ip, username, { knownDevice });
  if (ms) throw err('too_many_attempts', { n: Math.ceil(ms / 60_000) }, 429);
}

/** Mot de passe (ou code) faux : compté, et noté dans le journal. Le nom tapé n'est gardé que s'il existe : ce peut être un mot de passe. */
function failed(req, username, { code = false, action = code ? 'auth.codeFailed' : 'auth.failed' } = {}) {
  const user = users.findByName(String(username || '').trim());
  const locked = users.loginFailed(req.ip, username === undefined ? undefined : String(username), { code });
  logAuth(req, action, user, { ok: false });
  if (locked) logAuth(req, 'auth.locked', user, { ok: false });
}

/** Vérifie nom et mot de passe, avec les limites d'essais. */
function checkLogin(req) {
  const { username, password } = req.body || {};
  checkRateLimit(req, username ?? '');
  const user = users.authenticate(username, password);
  if (!user) {
    failed(req, username ?? '');
    throw err('login_failed', {}, 401);
  }
  return user;
}

app.use('/api', (req, res, next) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: t('forbidden'), code: 'forbidden' });
  next();
});

app.get('/api/auth/status', (req, res) => {
  const user = currentUser(req);
  const local = isLocalRequest(req);
  res.json({
    setup: !users.hasAccounts(),
    setupAllowed: local || Boolean(SETUP_CODE),
    setupNeedsCode: !local && Boolean(SETUP_CODE),
    user: user ? users.publicUser(user) : null,
    language: store.getSettings().language,
  });
});

app.post('/api/auth/setup', wrap(async (req, res) => {
  checkRateLimit(req);
  if (users.hasAccounts()) throw err('setup_done', {}, 409);
  if (!isLocalRequest(req)) {
    if (!SETUP_CODE) throw err('setup_local_only', {}, 403);
    if (String(req.body?.code || '') !== SETUP_CODE) {
      failed(req);
      throw err('setup_code_wrong', {}, 403);
    }
  }
  const owner = users.createOwner(req.body?.username, req.body?.password);
  logAuth(req, 'auth.setup', owner);
  login(req, res, owner);
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const user = checkLogin(req);
  let method;
  if (user.totp) {
    if (!req.body.code) throw err('totp_required', {}, 401);
    method = users.useSecondFactor(user, req.body.code);
    if (!method) {
      failed(req, user.username, { code: true });
      throw err('totp_wrong', {}, 401);
    }
  }
  users.loginSucceeded(req.ip, user.username);
  logAuth(req, { recovery: 'auth.recovery', rescue: 'auth.rescued' }[method] || 'auth.login', user);
  login(req, res, user, { method, recoveryLeft: users.twoFactorStatus(user.id).recoveryLeft });
}));

// Propriétaire sans téléphone ni codes de secours : code écrit dans un fichier sur le PC du panel
app.post('/api/auth/rescue', wrap(async (req, res) => {
  const user = checkLogin(req);
  if (users.startRescue(user)) logAuth(req, 'auth.rescue', user);
  res.json({ file: isLocalRequest(req) ? users.RESCUE_FILE : `data/${path.basename(users.RESCUE_FILE)}` });
}));

app.get('/api/auth/invite/:token', wrap(async (req, res) => {
  checkRateLimit(req);
  const invite = users.getInvite(req.params.token);
  if (!invite) {
    failed(req, undefined, { action: 'auth.badInvite' });
    throw err('invite_invalid', {}, 404);
  }
  res.json({ permissions: invite.permissions, expiresAt: invite.expiresAt });
}));

app.post('/api/auth/register', wrap(async (req, res) => {
  checkRateLimit(req);
  if (!users.getInvite(req.body?.token)) {
    failed(req, undefined, { action: 'auth.badInvite' });
    throw err('invite_invalid', {}, 404);
  }
  const user = users.acceptInvite(req.body.token, req.body.username, req.body.password);
  logAuth(req, 'auth.register', user);
  login(req, res, user);
}));

app.post('/api/auth/logout', (req, res) => {
  const user = currentUser(req);
  if (user) logAuth(req, 'auth.logout', user);
  res.setHeader('Set-Cookie', users.sessionCookie('', req.secure));
  res.json({ ok: true });
});

// ---------- Mon compte : mot de passe et double authentification ----------
/** Route réservée au compte connecté ; un mot de passe ou un code faux compte comme un essai de connexion raté. */
const account = (fn) => wrap(async (req, res) => {
  const user = currentUser(req);
  if (!user) throw err('auth_required', {}, 401);
  checkRateLimit(req, user.username);
  try {
    await fn(req, res, user);
  } catch (e) {
    if (e.code === 'password_wrong' || e.code === 'totp_wrong') failed(req, user.username, { code: e.code === 'totp_wrong' });
    throw e;
  }
});

app.put('/api/auth/password', account((req, res, user) => {
  users.changeOwnPassword(user.id, req.body?.current, req.body?.password);
  logAuth(req, 'auth.password', user);
  disconnectUser(user.id);
  login(req, res, user); // nouveau cookie : les autres sessions de ce compte sont déconnectées
}));
app.get('/api/auth/2fa', account((req, res, user) => res.json(users.twoFactorStatus(user.id))));
app.post('/api/auth/2fa/setup', account((req, res, user) => res.json(users.startTwoFactor(user.id, req.body?.password))));
app.post('/api/auth/2fa/confirm', account((req, res, user) => {
  const recoveryCodes = users.confirmTwoFactor(user.id, req.body?.code);
  logAuth(req, 'auth.2faOn', user);
  disconnectUser(user.id);
  login(req, res, user, { recoveryCodes });
}));
app.post('/api/auth/2fa/disable', account((req, res, user) => {
  users.disableTwoFactor(user.id, req.body?.password, req.body?.code);
  logAuth(req, 'auth.2faOff', user);
  res.json({ user: users.publicUser(user) });
}));

// Toutes les autres routes de l'API : compte connecté (ou clé du bot) avec le bon droit.
app.use('/api', (req, res, next) => {
  // Clé du bot Discord : accès limité aux routes dont le bot a besoin
  if (botlink.isBotToken(req.headers.authorization)) {
    audit.track(req, res, { user: 'Bot Discord', userId: 'bot', bot: true });
    if (botlink.botRouteAllowed(req.method, req.originalUrl)) return next();
    return res.status(403).json({ error: t('bot_forbidden'), code: 'bot_forbidden' });
  }
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: t('auth_required'), code: 'auth_required' });
  audit.track(req, res, { user: user.username, userId: user.id }); // avant le contrôle des droits : un refus est noté aussi
  if (!users.allowed(user, req.method, req.originalUrl)) return res.status(403).json({ error: t('forbidden'), code: 'forbidden' });
  req.user = user;
  next();
});

app.use(express.static(path.join(store.ROOT, 'public')));

/** Le compte (ou le bot, sans compte) peut-il voir ce serveur ? */
const canSee = (req, id) => (req.user ? users.canAccessServer(req.user, id) : botlink.botCanSee(id));

function serverOr404(req) {
  const s = store.getServer(req.params.id);
  if (!s || !canSee(req, s.id)) throw err('server_not_found', {}, 404);
  return s;
}

function publicServer(s) {
  const { mode, bot } = serverDiscord(s);
  // Le webhook est un secret : seulement (et masqué) par /api/servers/:id/discord
  return { ...s, discord: { mode, bot }, missingMods: stillMissing(s), runtime: pm.getInstance(s.id).summary(), recommendedJava: serverJava(s) };
}

// ---------- Utilisateurs (propriétaire seulement) ----------
app.get('/api/users', (req, res) => {
  res.json({
    users: users.listUsers(),
    invites: users.listInvites(),
    permissions: users.PERMISSIONS,
    presets: users.PRESETS,
  });
});
app.patch('/api/users/:id', wrap(async (req, res) => {
  res.json(users.publicUser(users.updateUser(req.params.id, req.body || {})));
}));
app.delete('/api/users/:id', wrap(async (req, res) => {
  users.deleteUser(req.params.id);
  disconnectUser(req.params.id);
  res.json({ ok: true });
}));
app.put('/api/users/:id/password', wrap(async (req, res) => {
  const u = users.getUser(req.params.id);
  if (u?.role === 'owner') throw err('owner_immutable', {}, 400);
  users.setPassword(req.params.id, req.body?.password);
  disconnectUser(req.params.id);
  res.json({ ok: true });
}));
app.delete('/api/users/:id/2fa', wrap(async (req, res) => {
  if (users.getUser(req.params.id)?.role === 'owner') throw err('owner_immutable', {}, 400);
  users.removeTwoFactor(req.params.id);
  res.json({ ok: true });
}));
app.post('/api/invites', wrap(async (req, res) => {
  res.status(201).json(users.createInvite(req.user, req.body || {}));
}));
app.delete('/api/invites/:token', (req, res) => {
  users.revokeInvite(req.params.token);
  res.json({ ok: true });
});

// ---------- Journal d'activité (propriétaire seulement) ----------
app.get('/api/audit', wrap(async (req, res) => {
  const { user, server, failed, before } = req.query;
  res.json(await audit.list({ userId: user && String(user), serverId: server && String(server), failed: failed === '1', before: Number(before) || undefined }));
}));

// ---------- Paramètres ----------
const mask = (secret, keep) => (secret ? '••••••••' + secret.slice(-keep) : '');

app.get('/api/settings', (req, res) => {
  const s = store.getSettings();
  // Sans le droit « paramètres du panel » : seulement la langue
  if (req.user && !users.hasPermission(req.user, 'panel')) return res.json({ language: s.language });
  const { bot, ...rest } = s; // clé du bot et token du tunnel : seulement par /api/bot
  res.json({
    ...rest,
    curseforgeApiKey: mask(s.curseforgeApiKey, 4),
    discordWebhook: mask(s.discordWebhook, 6),
    discordEvents: { ...DEFAULT_EVENTS, ...s.discordEvents },
    autostart: autostartStatus(),
  });
});

app.put('/api/settings', wrap(async (req, res) => {
  const patch = {};
  const { curseforgeApiKey, defaultJavaPath, defaultRamMB, language, discordWebhook, discordEvents } = req.body;
  if (typeof curseforgeApiKey === 'string' && !curseforgeApiKey.startsWith('••')) patch.curseforgeApiKey = curseforgeApiKey.trim();
  if (defaultJavaPath) patch.defaultJavaPath = String(defaultJavaPath);
  if (defaultRamMB) patch.defaultRamMB = Number(defaultRamMB);
  if (language === 'fr' || language === 'en') patch.language = language;
  const webhook = cleanWebhook(discordWebhook);
  if (webhook !== undefined) patch.discordWebhook = webhook;
  if (discordEvents && typeof discordEvents === 'object') patch.discordEvents = cleanEvents(discordEvents);
  store.updateSettings(patch);
  res.json({ ok: true });
}));

app.post('/api/notify/test', wrap(async (req, res) => {
  await sendTest();
  res.json({ ok: true });
}));

app.post('/api/autostart', wrap(async (req, res) => {
  res.json(req.body?.enabled ? await enableAutostart() : await disableAutostart());
}));

// ---------- Mise à jour du panel (propriétaire seulement) ----------
app.get('/api/update', wrap(async (req, res) => {
  await update.checkForUpdate({ force: req.query.fresh === '1' });
  res.json(update.updateStatus());
}));
app.post('/api/update', wrap(async (req, res) => {
  await update.startUpdate({ assertIdle, stopEverything, restart: () => process.exit(RESTART_CODE) });
  res.status(202).json(update.updateStatus());
}));

/** Une installation, une restauration, une sauvegarde ou un téléchargement de Java ne doit pas être interrompu. */
function assertIdle() {
  if (shuttingDown) throw err('panel_stopping', {}, 409);
  const busy = pm.allInstances().some((i) => i.status === 'installing' || i.status === 'restoring' || i.backupInProgress);
  if (busy || javaJobs().length) throw err('update_busy', {}, 409);
}

// ---------- Arrêt du panel (propriétaire seulement) : il tourne sans fenêtre à fermer ----------
app.post('/api/shutdown', wrap(async (req, res) => {
  if (update.updateStatus().stage) throw err('update_running', {}, 409);
  assertIdle();
  res.status(202).json({ ok: true });
  shutdown('panel');
}));

/** Arrête les serveurs (en notant ceux à relancer après), puis le tunnel et l'interface web. */
async function stopEverything() {
  pm.blockStarts('update_running');
  const running = pm.allInstances().filter((i) => i.proc);
  update.saveResume(running.filter((i) => !i.stopRequested).map((i) => i.id));
  const withPlayers = running.filter((i) => i.status === 'running' && i.players.size);
  for (const i of withPlayers) pm.sendCommand(i.id, `say ${t('update_warn_players')}`);
  if (withPlayers.length) await new Promise((r) => setTimeout(r, 10_000));
  await pm.stopAll(120_000);
  botlink.stopBotLink();
  stopStats();
  for (const c of wss.clients) c.terminate();
  httpServer.close();
  httpServer.closeAllConnections();
}

// ---------- Bot Discord ----------
app.get('/api/bot', (req, res) => {
  botlink.ensureSecret();
  res.json(botlink.botLinkStatus());
});
app.put('/api/bot', wrap(async (req, res) => {
  const { url, tunnel, publicUrl, tunnelToken } = req.body || {};
  await botlink.updateLink({ url, tunnel, publicUrl, tunnelToken }, PORT);
  res.json(botlink.botLinkStatus());
}));
app.post('/api/bot/secret', (req, res) => {
  botlink.regenerateSecret();
  res.json(botlink.botLinkStatus());
});
app.post('/api/bot/ping', wrap(async (req, res) => {
  await botlink.pingBot();
  res.json(botlink.botLinkStatus());
}));
app.get('/api/bot-config', (req, res) => res.json(req.user ? botlink.getBotConfig() : botlink.botConfigForBot()));
app.put('/api/bot-config', wrap(async (req, res) => {
  const config = botlink.updateBotConfig(req.body, { fromBot: !req.user });
  res.json(req.user ? config : botlink.botConfigForBot(config));
}));

app.get('/api/java', wrap(async (req, res) => {
  res.json({ installs: await findJavaInstalls({ fresh: req.query.fresh === '1' }), downloading: javaJobs() });
}));

// Télécharge Java en arrière-plan ; la progression arrive par WebSocket ("java").
app.post('/api/java/install', wrap(async (req, res) => {
  const version = Number(req.body.version);
  const job = installJava(version);
  job.catch(() => {});
  // Optionnel : appliquer ce Java à un serveur une fois installé
  if (req.body.serverId && store.getServer(req.body.serverId)) {
    job.then((javaPath) => store.updateServer(req.body.serverId, { javaPath })).catch(() => {});
  }
  res.status(202).json({ ok: true });
}));

app.get('/api/system', (req, res) => res.json(systemInfo()));

// ---------- CurseForge ----------
app.get('/api/curseforge/search', wrap(async (req, res) => {
  res.json(await cf.searchModpacks(String(req.query.q || ''), req.query.version ? String(req.query.version) : undefined));
}));

app.get('/api/curseforge/modpacks/:modId/files', wrap(async (req, res) => {
  res.json(await cf.getModpackFiles(Number(req.params.modId)));
}));

// ---------- Serveurs sans modpack ----------
app.get('/api/software/:type/versions', wrap(async (req, res) => res.json(await listVersions(req.params.type))));

// ---------- Serveurs ----------
app.get('/api/servers', (req, res) => res.json(store.listServers().filter((s) => canSee(req, s.id)).map(publicServer)));

app.get('/api/servers/:id', wrap(async (req, res) => res.json(publicServer(serverOr404(req)))));

app.post('/api/servers', wrap(async (req, res) => {
  const { name, software, modId, fileId, packName, versionName, port, ramMB, javaPath, acceptEula } = req.body;
  if (!acceptEula) throw err('eula_required', {}, 400);
  if (!software && (!modId || !fileId)) throw err('no_modpack', {}, 400);
  const chosen = software ? await checkSoftware(software) : null;
  const p = Number(port) || 25565;
  if (store.listServers().some((s) => Number(s.port) === p)) {
    throw err('port_used_other', { port: p }, 400);
  }
  const server = store.createServer({
    name: name || packName || `${chosen.type} ${chosen.version}`,
    port: p,
    ramMB: Number(ramMB) || undefined,
    javaPath: javaPath || undefined,
    pack: chosen ? null : { modId: Number(modId), fileId: Number(fileId), name: packName, version: versionName },
    software: chosen,
  });
  users.grantServer(req.user, server.id);
  runInstall(server);
  res.status(201).json(publicServer(server));
}));

function runInstall(server) {
  const inst = pm.getInstance(server.id);
  inst.logs = [];
  inst.setStatus('installing');
  const log = (l) => inst.log(l);
  const install = async () => {
    if (server.software) return installSoftware(server, log);
    const { result, projects } = await installPack(server, log);
    // Contenu d'origine du modpack : permet ensuite de le mettre à jour sans toucher aux fichiers du joueur
    savePack(server.id, server.pack.fileId, await snapshot(server.dir, { projects, missing: result.missingMods }));
    return result;
  };
  install()
    .then((result) => {
      store.updateServer(server.id, { ...result, installed: true });
      inst.log(t('install_done', { loader: result.loader, mc: result.mcVersion || '?' }));
      inst.setStatus('stopped');
      const rec = recommendedJava(result.mcVersion);
      if (rec) inst.log(t('java_recommended', { version: rec, mc: result.mcVersion }));
    })
    .catch((e) => {
      inst.log(t('install_failed', { error: e.message }));
      inst.setStatus('install-failed');
    });
}

app.post('/api/servers/:id/reinstall', wrap(async (req, res) => {
  const s = serverOr404(req);
  if (pm.getInstance(s.id).proc || pm.isBusy(s.id)) throw err('stop_first', {}, 409);
  // Déjà installé : même chemin qu'une mise à jour, pour ne rien écraser ni laisser de mods en double
  if (s.installed) return startUpdate(s, Number(req.body?.fileId) || s.pack?.fileId, res);
  if (req.body?.fileId) store.updateServer(s.id, { pack: { ...s.pack, fileId: Number(req.body.fileId), version: req.body.versionName } });
  runInstall(s);
  res.json({ ok: true });
}));

// ---------- Mise à jour du modpack ----------
async function startUpdate(s, fileId, res) {
  checkCanUpdate(s);
  const file = await cf.getFile(s.pack.modId, fileId);
  checkCanUpdate(s); // l'état a pu changer pendant la requête
  updatePack(s, { fileId: file.id, version: file.displayName }).catch((e) => pm.getInstance(s.id).log(`[Panel] ${e.message}`));
  res.status(202).json({ ok: true });
}
app.get('/api/servers/:id/update', wrap(async (req, res) => {
  res.json(await checkUpdate(serverOr404(req), { fresh: req.query.fresh === '1' }));
}));
app.post('/api/servers/:id/update', wrap(async (req, res) => {
  const fileId = Number(req.body?.fileId);
  if (!fileId) throw err('no_modpack', {}, 400);
  await startUpdate(serverOr404(req), fileId, res);
}));

app.patch('/api/servers/:id', wrap(async (req, res) => {
  const s = serverOr404(req);
  const patch = {};
  const b = req.body;
  if (b.name) patch.name = String(b.name);
  if (b.ramMB) patch.ramMB = Math.max(512, Number(b.ramMB));
  if (b.javaPath) patch.javaPath = String(b.javaPath);
  if (typeof b.jvmArgs === 'string') patch.jvmArgs = b.jvmArgs;
  if (typeof b.autoRestart === 'boolean') patch.autoRestart = b.autoRestart;
  if (typeof b.autoStart === 'boolean') patch.autoStart = b.autoStart;
  if (b.autoBackup) {
    patch.autoBackup = {
      enabled: Boolean(b.autoBackup.enabled),
      intervalHours: Math.max(0.25, Number(b.autoBackup.intervalHours) || 6),
      keep: Math.max(1, Number(b.autoBackup.keep) || 10),
    };
  }
  if (b.port && Number(b.port) !== Number(s.port)) {
    const p = Number(b.port);
    if (store.listServers().some((o) => o.id !== s.id && Number(o.port) === p)) {
      throw err('port_used_other', { port: p }, 400);
    }
    patch.port = p;
    setProperties(path.join(s.dir, 'server.properties'), { 'server-port': p });
  }
  res.json(publicServer(store.updateServer(s.id, patch)));
}));

// Discord, serveur par serveur : notifications et accès du bot
function publicDiscord(s) {
  const d = serverDiscord(s);
  return {
    mode: d.mode,
    bot: d.bot,
    webhook: mask(d.webhook, 6),
    events: { ...DEFAULT_EVENTS, ...d.events },
    panelWebhook: Boolean(store.getSettings().discordWebhook),
    canTest: Boolean(notifyTarget(s).webhook),
  };
}
app.get('/api/servers/:id/discord', wrap(async (req, res) => res.json(publicDiscord(serverOr404(req)))));
app.put('/api/servers/:id/discord', wrap(async (req, res) => {
  const s = serverOr404(req);
  const { mode, webhook, events, bot } = req.body || {};
  const before = serverDiscord(s).bot;
  // Montrer un serveur au bot donne sa console à des membres Discord : réservé au droit « paramètres du panel »
  if (typeof bot === 'boolean' && bot !== before && !users.hasPermission(req.user, 'panel')) throw err('forbidden', {}, 403);
  updateServerDiscord(s, { mode, webhook, events, bot });
  if (serverDiscord(s).bot !== before) disconnectBot(); // il se reconnecte aussitôt et recharge serveurs et salons
  res.json(publicDiscord(s));
}));
app.post('/api/servers/:id/discord/test', wrap(async (req, res) => {
  await sendTest(serverOr404(req));
  res.json({ ok: true });
}));

app.delete('/api/servers/:id', wrap(async (req, res) => {
  const s = serverOr404(req);
  if (pm.getInstance(s.id).proc || pm.isBusy(s.id)) throw err('stop_before_delete', {}, 409);
  store.removeServer(s.id);
  users.forgetServer(s.id);
  forgetPack(s.id);
  await fsp.rm(s.dir, { recursive: true, force: true });
  if (req.query.backups === '1') await fsp.rm(path.join(store.BACKUPS_DIR, s.id), { recursive: true, force: true });
  res.json({ ok: true });
}));

app.post('/api/servers/:id/start', wrap(async (req, res) => {
  const s = serverOr404(req);
  const inst = pm.getInstance(s.id);
  if (inst.proc || pm.isBusy(s.id)) throw err('already_busy', { status: inst.status }, 409);
  if (!s.installed) throw err('not_installed', {}, 409);
  pm.start(await ensureServerJava(s, (l) => inst.log(l)));
  if (s.updateError) store.updateServer(s.id, { updateError: null });
  res.json({ ok: true });
}));
app.post('/api/servers/:id/stop', wrap(async (req, res) => {
  const s = serverOr404(req);
  pm.stop(s.id);
  res.json({ ok: true });
}));
app.post('/api/servers/:id/restart', wrap(async (req, res) => {
  const s = serverOr404(req);
  const log = (l) => pm.getInstance(s.id).log(l);
  ensureServerJava(s, log)
    .then((srv) => pm.restart(srv))
    .catch((e) => log(`[Panel] ${e.message}`));
  res.json({ ok: true });
}));
app.post('/api/servers/:id/kill', wrap(async (req, res) => {
  pm.kill(serverOr404(req).id);
  res.json({ ok: true });
}));
app.post('/api/servers/:id/command', wrap(async (req, res) => {
  const s = serverOr404(req);
  const cmd = String(req.body.command || '').trim().replace(/^\//, '');
  if (!cmd) throw err('empty_command', {}, 400);
  pm.getInstance(s.id).log(`> ${cmd}`);
  pm.sendCommand(s.id, cmd);
  res.json({ ok: true });
}));
app.get('/api/servers/:id/players', wrap(async (req, res) => res.json(getPlayers(serverOr404(req)))));
app.post('/api/servers/:id/players', wrap(async (req, res) => {
  res.json({ command: playerAction(serverOr404(req), req.body || {}) });
}));

app.get('/api/servers/:id/stats', wrap(async (req, res) => {
  const s = serverOr404(req);
  const inst = pm.getInstance(s.id);
  res.json({
    samples: inst.stats,
    lagEvents: inst.lagEvents,
    tpsAvailable: Boolean(tpsCommand(s)) && !inst.tpsUnsupported,
    ramMax: s.ramMB,
    system: systemInfo(),
  });
}));

// ---------- Mods ----------
app.get('/api/servers/:id/mods', wrap(async (req, res) => {
  const s = serverOr404(req);
  res.json({ mods: await listMods(s), running: Boolean(pm.getInstance(s.id).proc) });
}));
app.post('/api/servers/:id/mods/disable-client', wrap(async (req, res) => {
  const s = serverOr404(req);
  if (pm.getInstance(s.id).proc || pm.isBusy(s.id)) throw err('stop_before_mods', {}, 409);
  res.json({ disabled: (await disableClientMods(s)).map((m) => m.name || m.fileName) });
}));
// Recherche et installation depuis Modrinth ou CurseForge
app.get('/api/servers/:id/mods/search', wrap(async (req, res) => {
  const { source, q, offset } = req.query;
  res.json(await searchCatalog(serverOr404(req), { source: String(source), query: String(q || ''), offset: Math.max(0, Math.floor(Number(offset)) || 0) }));
}));
app.get('/api/servers/:id/mods/plan', wrap(async (req, res) => {
  res.json(publicPlan(await planInstall(serverOr404(req), { source: String(req.query.source), project: String(req.query.project) })));
}));
app.get('/api/servers/:id/mods/updates', wrap(async (req, res) => {
  const s = serverOr404(req);
  res.json({ ...(await listUpdates(s, { fresh: req.query.fresh === '1' })), last: publicLastUpdate(s) });
}));
// Sans fichier précisé : tout ce qui a une nouvelle version
app.get('/api/servers/:id/mods/update-plan', wrap(async (req, res) => {
  res.json(publicPlan(await planUpdate(serverOr404(req), req.query.file ? String(req.query.file) : null)));
}));
app.post('/api/servers/:id/mods/update', wrap(async (req, res) => {
  res.json(await updateMods(serverOr404(req), req.body?.file ? String(req.body.file) : null));
}));
app.post('/api/servers/:id/mods/rollback', wrap(async (req, res) => {
  res.json({ restored: await rollbackMods(serverOr404(req)) });
}));
app.post('/api/servers/:id/mods/install', wrap(async (req, res) => {
  res.status(201).json(await installProject(serverOr404(req), { source: String(req.body?.source), project: String(req.body?.project) }));
}));
app.post('/api/servers/:id/mods/:file/toggle', wrap(async (req, res) => {
  res.json({ fileName: await setModEnabled(serverOr404(req), req.params.file, Boolean(req.body?.enabled)) });
}));
app.delete('/api/servers/:id/mods/:file', wrap(async (req, res) => {
  await deleteMod(serverOr404(req), req.params.file);
  res.json({ ok: true });
}));
// Upload d'un .jar : corps brut, nom de fichier dans ?name=
app.post('/api/servers/:id/mods', express.raw({ type: () => true, limit: '256mb' }), wrap(async (req, res) => {
  res.status(201).json({ fileName: await addMod(serverOr404(req), String(req.query.name || ''), req.body) });
}));

// ---------- Fichiers ----------
app.get('/api/servers/:id/files', wrap(async (req, res) => {
  res.json(await files.listDir(serverOr404(req), String(req.query.path || '')));
}));
app.get('/api/servers/:id/files/content', wrap(async (req, res) => {
  res.json(await files.readText(serverOr404(req), String(req.query.path || '')));
}));
app.put('/api/servers/:id/files/content', express.text({ type: () => true, limit: '4mb' }), wrap(async (req, res) => {
  await files.writeText(serverOr404(req), String(req.query.path || ''), typeof req.body === 'string' ? req.body : '');
  res.json({ ok: true });
}));
app.post('/api/servers/:id/files/upload', express.raw({ type: () => true, limit: '512mb' }), wrap(async (req, res) => {
  await files.uploadFile(serverOr404(req), String(req.query.path || ''), String(req.query.name || ''), req.body);
  res.status(201).json({ ok: true });
}));
app.post('/api/servers/:id/files/mkdir', wrap(async (req, res) => {
  await files.makeDir(serverOr404(req), String(req.body?.path || ''));
  res.status(201).json({ ok: true });
}));
app.delete('/api/servers/:id/files', wrap(async (req, res) => {
  await files.deletePath(serverOr404(req), String(req.query.path || ''));
  res.json({ ok: true });
}));
app.get('/api/servers/:id/files/download', wrap(async (req, res) => {
  res.download(await files.downloadPath(serverOr404(req), String(req.query.path || '')));
}));

// ---------- Crash reports ----------
app.get('/api/servers/:id/crashes', wrap(async (req, res) => res.json(await listCrashes(serverOr404(req)))));
app.get('/api/servers/:id/crashes/latest', wrap(async (req, res) => {
  const s = serverOr404(req);
  // Par défaut : seulement un crash survenu depuis le dernier démarrage
  const since = req.query.all === '1' ? 0 : pm.getInstance(s.id).startedAt || 0;
  res.json(await latestCrash(s, since));
}));

// ---------- Tâches planifiées ----------
app.get('/api/servers/:id/schedules', wrap(async (req, res) => {
  const s = serverOr404(req);
  res.json((s.schedules || []).map((sc) => ({ ...sc, nextRun: nextRun(sc) })));
}));
app.put('/api/servers/:id/schedules', wrap(async (req, res) => {
  const s = serverOr404(req);
  const schedules = normalizeSchedules(req.body);
  store.updateServer(s.id, { schedules });
  res.json(schedules.map((sc) => ({ ...sc, nextRun: nextRun(sc) })));
}));

app.get('/api/servers/:id/logs', wrap(async (req, res) => res.json(pm.getInstance(serverOr404(req).id).logs)));

app.get('/api/servers/:id/properties', wrap(async (req, res) => {
  const file = path.join(serverOr404(req).dir, 'server.properties');
  res.type('text/plain').send(fs.existsSync(file) ? await fsp.readFile(file, 'utf8') : '');
}));
app.put('/api/servers/:id/properties', express.text({ limit: '1mb' }), wrap(async (req, res) => {
  const s = serverOr404(req);
  const text = typeof req.body === 'string' ? req.body : '';
  await fsp.writeFile(path.join(s.dir, 'server.properties'), text);
  const port = Number(readProperties(path.join(s.dir, 'server.properties'))['server-port']);
  if (port && port !== Number(s.port)) store.updateServer(s.id, { port });
  res.json({ ok: true });
}));

// ---------- Sauvegardes ----------
app.get('/api/servers/:id/backups', wrap(async (req, res) => res.json(await backups.listBackups(serverOr404(req).id))));
app.post('/api/servers/:id/backups', wrap(async (req, res) => {
  res.json({ name: await backups.createBackup(serverOr404(req)) });
}));
app.post('/api/servers/:id/backups/:name/restore', wrap(async (req, res) => {
  await backups.restoreBackup(serverOr404(req), req.params.name, { plugins: req.body?.plugins !== false });
  res.json({ ok: true });
}));
app.delete('/api/servers/:id/backups/:name', wrap(async (req, res) => {
  await backups.deleteBackup(serverOr404(req).id, req.params.name);
  res.json({ ok: true });
}));
app.get('/api/servers/:id/backups/:name/download', wrap(async (req, res) => {
  res.download(backups.backupPath(serverOr404(req).id, req.params.name));
}));

// Requête illisible (JSON invalide, adresse mal formée...) : message simple, sans détail interne
app.use((e, req, res, next) => {
  if (res.headersSent) return next(e);
  res.status(e.status || 500).json({ error: e.status ? e.message : t('internal_error') });
});

// ---------- WebSocket ----------
const httpServer = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

httpServer.on('upgrade', (req, socket, head) => {
  const isBot = botlink.isBotToken(req.headers.authorization);
  const user = isBot ? null : currentUser(req);
  if (req.url !== '/ws' || !(isBot || user) || !sameOrigin(req)) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('error', () => ws.terminate()); // message invalide : sans ce gestionnaire, le panel s'arrêterait
    ws.isBot = isBot;
    ws.userId = user?.id;
    wss.emit('connection', ws, req);
  });
});
function disconnectBot() {
  for (const c of wss.clients) if (c.isBot) c.terminate();
}
// Nouvelle clé du bot : l'ancienne connexion du bot est coupée
botlink.onSecretChange(disconnectBot);
/** Compte supprimé ou mot de passe changé : ses connexions en direct sont coupées. */
function disconnectUser(id) {
  for (const c of wss.clients) if (c.userId === id) c.terminate();
}

/** Envoie un évènement ; ceux d'un serveur ne vont qu'aux comptes (et au bot) qui y ont accès. */
function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const c of wss.clients) {
    if (c.readyState !== 1) continue;
    if (c.isBot) {
      if (msg.id && msg.type !== 'java' && !botlink.botCanSee(msg.id)) continue;
    } else {
      const user = users.getUser(c.userId);
      if (!user || (msg.id && msg.type !== 'java' && !users.canAccessServer(user, msg.id))) continue;
    }
    c.send(data);
  }
}
pm.events.on('log', ({ id, line }) => broadcast({ type: 'log', id, line }));
pm.events.on('status', (summary) => broadcast({ type: 'status', ...summary }));
statsEvents.on('sample', ({ id, sample }) => broadcast({ type: 'stats', id, sample }));
javaEvents.on('progress', (p) => broadcast({ type: 'java', ...p }));

// ---------- Démarrage / arrêt ----------
// Une installation interrompue (panel fermé) est marquée comme échouée.
for (const s of store.listServers()) {
  if (!s.installed) pm.getInstance(s.id).status = 'install-failed';
}

const recovered = recoverUpdates();

backups.startScheduler();
startNotifications();

// Serveurs à démarrer automatiquement avec le panel, et ceux qui tournaient avant une mise à jour (espacés de 5 s pour ne pas tout charger d'un coup)
const resume = update.readResume();
store
  .listServers()
  .filter((s) => (s.autoStart || resume.has(s.id)) && s.installed)
  .forEach((s, i) =>
    setTimeout(() => {
      try {
        const log = (l) => pm.getInstance(s.id).log(l);
        log(t('autostart_server'));
        recovered
          .then(() => ensureServerJava(store.getServer(s.id), log))
          .then((srv) => pm.start(srv))
          .catch((e) => log(`[Panel] ${e.message}`));
      } catch (e) {
        pm.getInstance(s.id).log(`[Panel] ${e.message}`);
      }
    }, 2000 + i * 5000),
  );
startStats();
startScheduler();
botlink.startBotLink(PORT);
// Listes de mods manquants créées avant le tri serveur / joueurs (hors ligne : nouvel essai au prochain démarrage)
for (const s of store.listServers()) refreshMissingMods(s).catch(() => {});

httpServer.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? t('port_in_use', { port: PORT }) : e.message);
  process.exit(1);
});
httpServer.listen(PORT, HOST, () => {
  console.log(t('panel_ready', { url: `http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}` }));
  if (!users.hasAccounts()) console.log(t('setup_hint', { url: `http://localhost:${PORT}` }));
  if (HOST !== '127.0.0.1' && !users.hasAccounts() && !SETUP_CODE) console.warn(t('panel_exposed'));
  update.clearResume();
  process.send?.({ type: 'ready' }); // launcher.js : cette version démarre bien
  if (process.env.PANEL_OPEN_BROWSER === '1') openBrowser(`http://localhost:${PORT}`);
});

let shuttingDown = false;
async function shutdown(signal) {
  // Deuxième Ctrl+C : arrêt forcé. Les autres signaux peuvent arriver en double (launcher.js + systemd).
  if (shuttingDown) return signal === 'SIGINT' ? process.exit(1) : undefined;
  shuttingDown = true;
  console.log(t('shutting_down'));
  pm.blockStarts('panel_stopping');
  botlink.stopBotLink();
  await pm.stopAll(signal === 'panel' ? 120_000 : 60_000);
  stopStats();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// Fenêtre de console fermée (Windows) : arrêt propre des serveurs pendant le court délai accordé
process.on('SIGHUP', shutdown);
// Processus parent (launcher.js) disparu
process.on('disconnect', shutdown);
