// Journal d'activité : qui a fait quoi, quand et depuis quelle adresse (data/audit.jsonl, une ligne JSON par action).
// Ne jamais y écrire de mot de passe, de clé ou de lien d'invitation : seuls les détails choisis ci-dessous sont gardés.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR, getServer, getSettings } from './store.js';
import { getUser } from './users.js';

const FILE = path.join(DATA_DIR, 'audit.jsonl');
const OLD_FILE = path.join(DATA_DIR, 'audit.old.jsonl');
const MAX_BYTES = 5 * 1024 * 1024; // le fichier plein devient audit.old.jsonl, qui remplace le précédent
const MAX_DETAIL = 300;

let lastId = 0;

/** Ajoute une ligne au journal. Une erreur d'écriture ne doit jamais bloquer l'action elle-même. */
export function record({ user, userId, ip, action, ok = true, server, detail, perms }) {
  lastId = Math.max(lastId + 1, Date.now() * 1000);
  const entry = { id: lastId, at: new Date().toISOString(), user: user || '', userId: userId || '', ip: ip || '', action, ok };
  if (server) Object.assign(entry, { serverId: server.id, server: server.name });
  if (detail) entry.detail = String(detail).slice(0, MAX_DETAIL);
  if (perms) entry.perms = perms;
  try {
    if (fs.existsSync(FILE) && fs.statSync(FILE).size > MAX_BYTES) fs.renameSync(FILE, OLD_FILE);
    fs.appendFileSync(FILE, JSON.stringify(entry) + '\n', { mode: 0o600 });
  } catch (e) {
    console.error(`[Panel] ${e.message}`);
  }
}

async function readEntries(file) {
  const text = await fsp.readFile(file, 'utf8').catch(() => '');
  const out = [];
  for (const line of text.split('\n')) {
    try {
      if (line) out.push(JSON.parse(line));
    } catch {
      /* ligne coupée par un arrêt brutal */
    }
  }
  return out;
}

/** Lignes les plus récentes d'abord. `before` : identifiant de la dernière ligne déjà affichée. */
export async function list({ userId, serverId, failed, before, limit = 100 } = {}) {
  const all = [...(await readEntries(OLD_FILE)), ...(await readEntries(FILE))].reverse();
  const match = all.filter(
    (e) => (!userId || e.userId === userId) && (!serverId || e.serverId === serverId) && (!failed || !e.ok) && (!before || e.id < before),
  );
  const names = (idKey, nameKey) => {
    const map = new Map();
    for (const e of all) if (e[idKey] && !map.has(e[idKey])) map.set(e[idKey], e[nameKey]);
    return [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  };
  return { entries: match.slice(0, limit), more: match.length > limit, users: names('userId', 'user'), servers: names('serverId', 'server') };
}

// ---------- Actions de l'API à noter ----------
const S = '/api/servers/([^/]+)';
const on = (method, suffix, action, detail) => [method, new RegExp(`^${suffix}$`), action, detail];

/** Champs modifiés entre deux états, avec les valeurs seulement si `values`. null = rien n'a changé. */
function changes(before, after, keys, values) {
  const show = (v) => (typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));
  const changed = keys.filter((k) => show(before[k]) !== show(after[k]));
  if (!changed.length) return null;
  return changed.map((k) => (values ? `${k}: ${show(before[k]) || '∅'} → ${show(after[k]) || '∅'}` : k)).join(', ');
}
const SERVER_FIELDS = ['name', 'port', 'ramMB', 'javaPath', 'jvmArgs', 'autoRestart', 'autoStart', 'autoBackup'];

const query = (name) => ({ req }) => req.query[name];
const part = ({ match }) => match[2];
const join = (...names) => ({ req }) => names.map((n) => req.query[n]).filter(Boolean).join('/');
const access = ({ target, req }) => ({ detail: target, perms: Array.isArray(req.body?.permissions) ? req.body.permissions.map(String).slice(0, 20) : undefined });

// Détail : texte, { detail, perms }, ou null pour ne rien noter
const ACTIONS = [
  on('POST', '/api/servers', 'server.create', ({ req }) => req.body?.name || req.body?.packName || req.body?.software?.type),
  on('DELETE', S, 'server.delete'),
  on('PATCH', S, 'server.settings', ({ before, server }) => changes(before, getServer(server.id) || before, SERVER_FIELDS, true)),
  on('PUT', `${S}/discord`, 'server.discord', ({ before, server }) => changes(before.discord || {}, getServer(server.id)?.discord || {}, ['mode', 'webhook', 'events', 'bot'], false)),
  on('POST', `${S}/reinstall`, 'server.reinstall'),
  on('POST', `${S}/update`, 'server.update'),
  on('POST', `${S}/start`, 'server.start'),
  on('POST', `${S}/stop`, 'server.stop'),
  on('POST', `${S}/restart`, 'server.restart'),
  on('POST', `${S}/kill`, 'server.kill'),
  on('POST', `${S}/command`, 'server.command', ({ req }) => req.body?.command),
  on('POST', `${S}/players`, 'server.players', ({ req }) => [req.body?.action, req.body?.player, req.body?.reason].filter(Boolean).join(' ')),
  on('PUT', `${S}/schedules`, 'server.schedules'),
  on('PUT', `${S}/properties`, 'files.write', () => 'server.properties'),
  on('POST', `${S}/mods`, 'mods.add', query('name')),
  on('POST', `${S}/mods/install`, 'mods.install', ({ req }) => `${req.body?.source}: ${req.body?.project}`),
  on('POST', `${S}/mods/update`, 'mods.update', ({ req }) => req.body?.file),
  on('POST', `${S}/mods/rollback`, 'mods.rollback'),
  on('POST', `${S}/mods/disable-client`, 'mods.disableClient'),
  on('POST', `${S}/mods/([^/]+)/toggle`, 'mods.toggle', ({ req, match }) => `${match[2]} → ${req.body?.enabled ? 'on' : 'off'}`),
  on('DELETE', `${S}/mods/([^/]+)`, 'mods.delete', part),
  on('PUT', `${S}/files/content`, 'files.write', query('path')),
  on('POST', `${S}/files/upload`, 'files.upload', join('path', 'name')),
  on('POST', `${S}/files/mkdir`, 'files.mkdir', ({ req }) => req.body?.path),
  on('DELETE', `${S}/files`, 'files.delete', query('path')),
  on('GET', `${S}/files/download`, 'files.download', query('path')),
  on('POST', `${S}/backups`, 'backups.create'),
  on('POST', `${S}/backups/([^/]+)/restore`, 'backups.restore', part),
  on('DELETE', `${S}/backups/([^/]+)`, 'backups.delete', part),
  on('GET', `${S}/backups/([^/]+)/download`, 'backups.download', part),
  on('PATCH', '/api/users/([^/]+)', 'users.access', access),
  on('DELETE', '/api/users/([^/]+)', 'users.delete', ({ target }) => target),
  on('PUT', '/api/users/([^/]+)/password', 'users.password', ({ target }) => target),
  on('DELETE', '/api/users/([^/]+)/2fa', 'users.2faReset', ({ target }) => target),
  on('POST', '/api/invites', 'users.invite', access),
  on('DELETE', '/api/invites/[^/]+', 'users.revoke'),
  on('PUT', '/api/settings', 'panel.settings', ({ settings }) => changes(settings, getSettings(), ['language', 'curseforgeApiKey', 'defaultJavaPath', 'defaultRamMB', 'discordWebhook', 'discordEvents'], false)),
  on('PUT', '/api/bot', 'panel.bot', ({ settings }) => changes(settings.bot || {}, getSettings().bot || {}, ['url', 'tunnel', 'publicUrl', 'tunnelToken'], false)),
  on('POST', '/api/bot/secret', 'panel.botKey'),
  on('PUT', '/api/bot-config', 'panel.botConfig'),
  on('POST', '/api/autostart', 'panel.autostart', ({ req }) => (req.body?.enabled ? 'on' : 'off')),
  on('POST', '/api/java/install', 'panel.java', ({ req }) => `Java ${Number(req.body?.version)}`),
  on('POST', '/api/update', 'panel.update'),
  on('POST', '/api/shutdown', 'panel.stop'),
];

/** Note la requête dans le journal une fois la réponse envoyée, si c'est une action (et pas une simple lecture). */
export function track(req, res, { user, userId, bot }) {
  let url;
  try {
    url = decodeURIComponent(req.originalUrl.split('?')[0]).replace(/\/+$/, '');
  } catch {
    return;
  }
  const found = ACTIONS.find(([method, re]) => method === req.method && re.test(url));
  if (!found) return;
  const [, re, action, describe] = found;
  if (bot && action === 'panel.botConfig') return; // le bot y enregistre ses propres identifiants de messages
  // État d'avant l'action : un serveur ou un compte supprimé n'aura plus de nom ensuite
  const match = url.match(re);
  const server = url.startsWith('/api/servers/') ? getServer(match[1]) : undefined;
  const ctx = {
    req,
    match,
    server: server && { id: server.id, name: server.name },
    before: server && { ...server },
    settings: { ...getSettings() },
    target: url.startsWith('/api/users/') ? getUser(match[1])?.username : undefined,
  };
  const ip = req.ip;
  res.on('close', () => {
    const ok = res.statusCode < 400;
    let info;
    try {
      info = describe?.(ctx);
    } catch {
      /* corps de requête inattendu : l'action est notée sans détail */
    }
    if (ok && info === null && describe) return; // enregistré sans rien changer
    record({ user, userId, ip, action, ok, server: ctx.server, ...(info && typeof info === 'object' ? info : { detail: info }) });
  });
}
