// Lien avec le bot Discord (Minecraft Modpack Panel Bot) :
// - clé d'accès limitée (BOT_SECRET) que le bot utilise à la place du mot de passe du panel ;
// - tunnel Cloudflare optionnel pour rendre le panel joignable depuis Internet (bot hébergé sur Render…) ;
// - signal envoyé au bot toutes les 5 min avec l'adresse du panel (le garde aussi éveillé sur Render) ;
// - configuration du bot (salons, rôles…), stockée ici pour survivre aux redémarrages du bot.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DATA_DIR, getSettings, updateSettings, listServers, getServer } from './store.js';
import { lineSplitter } from './util.js';
import { err } from './i18n.js';
import { hasAccounts } from './users.js';
import { serverDiscord } from './notify.js';

const BOT_CONFIG_FILE = path.join(DATA_DIR, 'bot.json');
const CF_DIR = path.join(DATA_DIR, 'cloudflared');
const PING_EVERY_MS = 5 * 60_000;
const SNOWFLAKE = /^\d{15,22}$/;
export const TUNNEL_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

// ---------- Réglages du lien (dans settings.json) ----------
// tunnelToken : tunnel nommé Cloudflare (adresse fixe sur ton domaine) ; vide = tunnel temporaire trycloudflare
const DEFAULT_LINK = { url: '', secret: '', tunnel: false, publicUrl: '', tunnelToken: '' };
const TUNNEL_TOKEN_RE = /^[A-Za-z0-9+/=_-]{50,}$/;
export const maskToken = (token) => (token ? '••••••••' + token.slice(-4) : '');

export function linkSettings() {
  return { ...DEFAULT_LINK, ...getSettings().bot };
}

function saveLink(patch) {
  updateSettings({ bot: { ...linkSettings(), ...patch } });
}

export function ensureSecret() {
  if (!linkSettings().secret) saveLink({ secret: crypto.randomBytes(24).toString('base64url') });
  return linkSettings().secret;
}

const secretListeners = new Set();
/** Appelé quand la clé change (le serveur ferme alors les connexions WebSocket du bot). */
export function onSecretChange(fn) {
  secretListeners.add(fn);
}

export function regenerateSecret() {
  saveLink({ secret: crypto.randomBytes(24).toString('base64url') });
  for (const fn of secretListeners) fn();
  pingSoon();
  return linkSettings().secret;
}

function cleanUrl(value, field) {
  const v = String(value || '').trim().replace(/\/+$/, '');
  if (!v) return '';
  try {
    const u = new URL(v);
    if (!/^https?:$/.test(u.protocol)) throw new Error();
  } catch {
    throw err('bot_url_invalid', { field }, 400);
  }
  return v;
}

/** Met à jour l'adresse du bot, le tunnel et l'adresse publique manuelle. */
export async function updateLink({ url, tunnel, publicUrl, tunnelToken }, port) {
  const before = linkSettings();
  const patch = {};
  if (url !== undefined) patch.url = cleanUrl(url, 'url');
  if (publicUrl !== undefined) patch.publicUrl = cleanUrl(publicUrl, 'publicUrl');
  // Valeur masquée renvoyée par l'interface = inchangée
  if (typeof tunnelToken === 'string' && !tunnelToken.startsWith('••')) {
    // Accepte aussi la commande complète copiée depuis Cloudflare ("cloudflared ... run --token eyJ...")
    const token = tunnelToken.trim().split(/\s+/).pop() || '';
    if (token && !TUNNEL_TOKEN_RE.test(token)) throw err('tunnel_token_invalid', {}, 400);
    patch.tunnelToken = token;
  }
  if (tunnel !== undefined) {
    if (tunnel && !hasAccounts()) throw err('tunnel_needs_password', {}, 400);
    patch.tunnel = Boolean(tunnel);
  }
  const next = { ...before, ...patch };
  if (next.tunnel && next.tunnelToken && !next.publicUrl) throw err('tunnel_needs_public_url', {}, 400);
  saveLink(patch);
  const restart = next.tunnel && before.tunnel && next.tunnelToken !== before.tunnelToken;
  if (!next.tunnel) stopTunnel();
  else if (!before.tunnel || restart) {
    if (restart) stopTunnel();
    startTunnel(port).catch(() => {});
  }
  pingSoon();
}

/** Authentification "Bearer <secret>" du bot (comparaison en temps constant). */
export function isBotToken(header) {
  const [type, value] = String(header || '').split(' ');
  const secret = linkSettings().secret;
  if (type !== 'Bearer' || !value || !secret) return false;
  const a = Buffer.from(value);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Ce que la clé du bot permet : lire les serveurs, les contrôler, la console, sa propre config.
const BOT_ROUTES = [
  ['GET', /^\/api\/servers\/?$/],
  ['GET', /^\/api\/servers\/[^/]+\/?$/],
  ['POST', /^\/api\/servers\/[^/]+\/(start|stop|restart|command)\/?$/],
  ['GET', /^\/api\/bot-config\/?$/],
  ['PUT', /^\/api\/bot-config\/?$/],
  ['GET', /^\/ws$/],
];
export function botRouteAllowed(method, url) {
  const p = String(url).split('?')[0];
  return BOT_ROUTES.some(([m, re]) => m === method && re.test(p));
}

/** Le bot voit-il ce serveur ? Réglé serveur par serveur (onglet Discord). */
export function botCanSee(serverId) {
  const server = getServer(serverId);
  return Boolean(server) && serverDiscord(server).bot;
}

// ---------- Configuration du bot (bot.json) ----------
// Un réglage par serveur Discord : guilds = { guildId → réglages }.
// servers : serveurs Minecraft gérés depuis ce Discord, ou '*' pour tous (y compris les prochains).
const DEFAULT_GUILD = {
  language: 'fr',
  servers: [],
  adminRoleIds: [],
  statusChannelId: '',
  statusInterval: 30,
  serverAddress: '',
  chatChannels: {}, // serverId → channelId
  statusMessageId: '',
};
const MAX_GUILDS = 100;

/**
 * Les réglages du Discord principal sont répétés à la racine : c'est le format d'avant la gestion de plusieurs Discord,
 * encore lu par un bot pas mis à jour (ou par l'ancienne version du panel après un retour en arrière).
 */
function botConfig(guilds, mainId) {
  const guildId = guilds[mainId] ? mainId : Object.keys(guilds)[0] || '';
  const { servers, ...main } = guilds[guildId] || DEFAULT_GUILD;
  return { ...main, guildId, guilds };
}

export function getBotConfig() {
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(BOT_CONFIG_FILE, 'utf8'));
  } catch {
    return botConfig({});
  }
  const { guildId, guilds, ...old } = saved;
  // Ancien format : un seul Discord, qui gère tous les serveurs
  return botConfig(guilds || (guildId ? { [guildId]: { ...DEFAULT_GUILD, ...old, servers: '*' } } : {}), guildId);
}

const snowflakeOrEmpty = (v, field) => {
  const s = String(v ?? '').trim();
  if (s && !SNOWFLAKE.test(s)) throw err('bot_config_invalid', { field }, 400);
  return s;
};

/** Valide un patch partiel des réglages d'un Discord ; ignore les clés inconnues. */
export function sanitizeGuildConfig(patch, serverIds) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  if ('language' in patch) out.language = patch.language === 'en' ? 'en' : 'fr';
  for (const key of ['statusChannelId', 'statusMessageId']) {
    if (key in patch) out[key] = snowflakeOrEmpty(patch[key], key);
  }
  if ('servers' in patch) {
    if (patch.servers !== '*' && !Array.isArray(patch.servers)) throw err('bot_config_invalid', { field: 'servers' }, 400);
    out.servers = patch.servers === '*' ? '*' : serverIds.filter((id) => patch.servers.includes(id));
  }
  if ('adminRoleIds' in patch) {
    if (!Array.isArray(patch.adminRoleIds)) throw err('bot_config_invalid', { field: 'adminRoleIds' }, 400);
    out.adminRoleIds = [...new Set(patch.adminRoleIds.map((id) => snowflakeOrEmpty(id, 'adminRoleIds')).filter(Boolean))];
  }
  if ('statusInterval' in patch) out.statusInterval = Math.min(3600, Math.max(15, Math.round(Number(patch.statusInterval) || 30)));
  if ('serverAddress' in patch) out.serverAddress = String(patch.serverAddress || '').trim().slice(0, 100);
  if ('chatChannels' in patch) {
    const map = patch.chatChannels;
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw err('bot_config_invalid', { field: 'chatChannels' }, 400);
    out.chatChannels = {};
    for (const [serverId, channelId] of Object.entries(map)) {
      const ch = snowflakeOrEmpty(channelId, 'chatChannels');
      if (ch && serverIds.includes(serverId)) out.chatChannels[serverId] = ch;
    }
  }
  return out;
}

const splitChannels = (map, keep) => Object.fromEntries(Object.entries(map).filter(([id]) => keep(id)));

/** Configuration envoyée au bot : sans les serveurs qui lui sont cachés, ni leur salon de chat. */
export function botConfigForBot(config = getBotConfig()) {
  const guilds = {};
  for (const [id, g] of Object.entries(config.guilds)) {
    guilds[id] = { ...g, servers: g.servers === '*' ? '*' : g.servers.filter(botCanSee), chatChannels: splitChannels(g.chatChannels, botCanSee) };
  }
  return botConfig(guilds, config.guildId);
}

/**
 * Applique un patch : { guilds: { guildId → réglages partiels, ou null pour ne plus gérer ce Discord } },
 * ou l'ancien format à un seul Discord (bot pas encore mis à jour).
 */
export function updateBotConfig(patch, { fromBot = false } = {}) {
  const before = getBotConfig();
  const guilds = { ...before.guilds };
  const serverIds = listServers().map((s) => s.id);
  const hidden = (id) => serverIds.includes(id) && !botCanSee(id);
  const merge = (id, changes, defaults) => {
    const old = guilds[id] || defaults;
    const clean = sanitizeGuildConfig(changes, serverIds);
    // Le bot ne connaît pas les serveurs cachés : leur réglage est gardé pour le jour où ils redeviennent visibles
    if (fromBot && clean.chatChannels) {
      clean.chatChannels = { ...splitChannels(clean.chatChannels, botCanSee), ...splitChannels(old.chatChannels, hidden) };
    }
    if (fromBot && Array.isArray(clean.servers) && Array.isArray(old.servers)) {
      clean.servers = [...clean.servers.filter(botCanSee), ...old.servers.filter(hidden)];
    }
    guilds[id] = { ...old, ...clean };
  };

  let mainId = before.guildId;
  if (patch && 'guilds' in patch) {
    if (!patch.guilds || typeof patch.guilds !== 'object' || Array.isArray(patch.guilds)) throw err('bot_config_invalid', { field: 'guilds' }, 400);
    for (const [id, changes] of Object.entries(patch.guilds)) {
      if (!SNOWFLAKE.test(id)) throw err('bot_config_invalid', { field: 'guildId' }, 400);
      if (changes === null) delete guilds[id];
      // Sans liste de serveurs, c'est une mise à jour partielle (message de statut) : elle ne recrée pas un Discord retiré
      else if (guilds[id] || (changes && typeof changes === 'object' && 'servers' in changes)) merge(id, changes, DEFAULT_GUILD);
    }
  } else if (patch && typeof patch === 'object') {
    const { servers, ...old } = patch;
    if ('guildId' in old) {
      mainId = snowflakeOrEmpty(old.guildId, 'guildId');
      if (mainId !== before.guildId) delete guilds[before.guildId]; // l'ancien bot remplace son unique Discord
    }
    if (mainId) merge(mainId, old, { ...DEFAULT_GUILD, servers: '*' });
  }
  if (Object.keys(guilds).length > MAX_GUILDS) throw err('bot_config_invalid', { field: 'guilds' }, 400);

  const next = botConfig(guilds, mainId);
  const tmp = BOT_CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, BOT_CONFIG_FILE);
  return next;
}

// ---------- Tunnel Cloudflare ----------
const tunnel = { proc: null, url: '', status: 'off', error: '', wanted: false, restartTimer: null };

function cloudflaredAsset() {
  const arch = { x64: 'amd64', arm64: 'arm64', ia32: '386', arm: 'arm' }[process.arch];
  if (process.platform === 'win32' && (arch === 'amd64' || arch === '386')) return `cloudflared-windows-${arch}.exe`;
  if (process.platform === 'linux' && arch) return `cloudflared-linux-${arch}`;
  return null; // macOS : `brew install cloudflared`
}

function cloudflaredInPath() {
  try {
    execFileSync('cloudflared', ['--version'], { stdio: 'ignore', windowsHide: true });
    return 'cloudflared';
  } catch {
    return null;
  }
}

/** Retourne le chemin de cloudflared (téléchargé depuis GitHub si absent). */
async function ensureCloudflared() {
  const asset = cloudflaredAsset();
  const local = path.join(CF_DIR, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  if (fs.existsSync(local)) return local;
  const inPath = cloudflaredInPath();
  if (inPath) return inPath;
  if (!asset) throw err('cloudflared_unsupported');
  tunnel.status = 'downloading';
  fs.mkdirSync(CF_DIR, { recursive: true });
  const res = await fetch(`https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`);
  if (!res.ok) throw err('cloudflared_download_failed', { status: res.status });
  const part = local + '.part';
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part));
  fs.renameSync(part, local);
  if (process.platform !== 'win32') fs.chmodSync(local, 0o755);
  return local;
}

export async function startTunnel(port) {
  tunnel.wanted = true;
  clearTimeout(tunnel.restartTimer);
  if (tunnel.proc) return;
  if (!hasAccounts()) {
    tunnel.status = 'error';
    tunnel.error = err('tunnel_needs_password').message;
    return;
  }
  tunnel.error = '';
  tunnel.url = '';
  let exe;
  try {
    exe = await ensureCloudflared();
  } catch (e) {
    tunnel.status = 'error';
    tunnel.error = e.message;
    return;
  }
  if (!tunnel.wanted || tunnel.proc) return;
  tunnel.status = 'starting';
  const { tunnelToken, publicUrl } = linkSettings();
  let proc;
  if (tunnelToken) {
    // Tunnel nommé : l'adresse (ex. https://panel.mondomaine.fr) et le service (http://localhost:8080)
    // sont réglés dans le tableau de bord Cloudflare. Le token passe par l'environnement, pas la ligne de commande.
    proc = spawn(exe, ['tunnel', '--no-autoupdate', 'run'], { windowsHide: true, env: { ...process.env, TUNNEL_TOKEN: tunnelToken } });
  } else {
    const host = !process.env.HOST || process.env.HOST === '0.0.0.0' ? '127.0.0.1' : process.env.HOST;
    proc = spawn(exe, ['tunnel', '--no-autoupdate', '--url', `http://${host}:${port}`], { windowsHide: true });
  }
  tunnel.proc = proc;
  tunnel.named = Boolean(tunnelToken);
  const onLine = (line) => {
    if (tunnel.proc !== proc) return;
    if (tunnelToken) {
      if (/Registered tunnel connection/i.test(line) && tunnel.status !== 'on') {
        tunnel.url = publicUrl;
        tunnel.status = 'on';
        tunnel.error = '';
        console.log(`[Tunnel] ${publicUrl}`);
        pingSoon();
      } else if (/\bERR\b/.test(line)) {
        tunnel.error = line.replace(/^.*?\bERR\b\s*/, '').slice(0, 200);
      }
      return;
    }
    const m = line.match(TUNNEL_URL_RE);
    if (m && m[0] !== tunnel.url) {
      tunnel.url = m[0];
      tunnel.status = 'on';
      console.log(`[Tunnel] ${tunnel.url}`);
      pingSoon();
    }
  };
  proc.stdout.on('data', lineSplitter(onLine));
  proc.stderr.on('data', lineSplitter(onLine));
  proc.on('error', (e) => {
    if (tunnel.proc !== proc) return;
    tunnel.status = 'error';
    tunnel.error = e.message;
  });
  proc.on('exit', (code) => {
    if (tunnel.proc !== proc) return; // ancien processus remplacé
    tunnel.proc = null;
    tunnel.url = '';
    if (!tunnel.wanted) {
      tunnel.status = 'off';
      return;
    }
    tunnel.status = 'error';
    tunnel.error ||= `cloudflared (code ${code})`;
    tunnel.restartTimer = setTimeout(() => startTunnel(port).catch(() => {}), 15_000);
  });
}

export function stopTunnel() {
  tunnel.wanted = false;
  clearTimeout(tunnel.restartTimer);
  tunnel.proc?.kill();
  tunnel.proc = null; // permet un redémarrage immédiat (le 'exit' de l'ancien processus est ignoré)
  tunnel.status = 'off';
  tunnel.url = '';
  tunnel.error = '';
}

/** Adresse à laquelle le bot peut joindre le panel. */
export function panelPublicUrl() {
  return linkSettings().publicUrl || tunnel.url || '';
}

// ---------- Signal au bot ----------
const link = { ok: null, at: null, error: '', bot: '', configUrl: '' };
let pingTimer = null;
let pingDelay = null;
let pinging = null;

export async function pingBot() {
  if (pinging) return pinging;
  pinging = (async () => {
    const { url, secret } = linkSettings();
    if (!url || !secret) {
      Object.assign(link, { ok: null, at: null, error: '', bot: '' });
      return link;
    }
    // Bot sur la même machine : l'adresse locale du panel suffit, pas besoin de tunnel
    const local = /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/i.test(url);
    const panelUrl = panelPublicUrl() || (local && panelPort ? `http://127.0.0.1:${panelPort}` : '');
    try {
      // Jusqu'à 90 s : un service Render gratuit en veille met environ une minute à se réveiller
      const res = await fetch(`${url}/api/link`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ panelUrl }),
        signal: AbortSignal.timeout(90_000),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) throw err('bot_secret_mismatch');
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      Object.assign(link, { ok: true, at: Date.now(), error: panelUrl ? '' : err('bot_no_public_url').message, bot: data.bot || '', configUrl: data.configUrl || url });
    } catch (e) {
      Object.assign(link, { ok: false, at: Date.now(), error: e.code === 'bot_secret_mismatch' ? e.message : e.cause?.message || e.message });
    }
    return link;
  })();
  try {
    return await pinging;
  } finally {
    pinging = null;
  }
}

function pingSoon() {
  clearTimeout(pingDelay);
  pingDelay = setTimeout(() => pingBot().catch(() => {}), 1000);
}

let panelPort = null;

export function startBotLink(port) {
  panelPort = port;
  if (linkSettings().tunnel) startTunnel(port).catch(() => {});
  pingSoon();
  pingTimer = setInterval(() => pingBot().catch(() => {}), PING_EVERY_MS);
}

export function stopBotLink() {
  clearInterval(pingTimer);
  clearTimeout(pingDelay);
  stopTunnel();
}

/** État pour l'interface du panel. */
export function botLinkStatus() {
  const s = linkSettings();
  return {
    url: s.url,
    secret: s.secret,
    tunnel: s.tunnel,
    publicUrl: s.publicUrl,
    tunnelToken: maskToken(s.tunnelToken),
    hasAccounts: hasAccounts(),
    tunnelState: { status: tunnel.status, url: tunnel.url, error: tunnel.error },
    panelUrl: panelPublicUrl(),
    link: { ...link },
  };
}
