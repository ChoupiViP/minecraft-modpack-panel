// Comptes du panel : un propriétaire, et des gestionnaires invités avec des droits choisis par lui.
// - mots de passe hachés avec scrypt ;
// - session = cookie signé (HMAC), valable 30 jours, invalidé quand le mot de passe change ou que le compte est supprimé ;
// - invitations : lien à usage unique, valable 7 jours, qui porte les droits du futur compte.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './store.js';
import { err } from './i18n.js';

const USERS_FILE = path.join(DATA_DIR, 'users.json');
export const SESSION_COOKIE = 'mcpanel_session';
const SESSION_DAYS = 30;
const INVITE_DAYS = 7;
const USERNAME_RE = /^[\p{L}\p{N}_.-]{3,32}$/u;
const MIN_PASSWORD = 8;

/**
 * Droits qu'un propriétaire peut donner. Voir un serveur (statut, console en lecture, joueurs, performances,
 * mods, tâches, sauvegardes) est toujours permis pour les serveurs auxquels le compte a accès.
 */
export const PERMISSIONS = ['control', 'console', 'players', 'mods', 'files', 'schedules', 'backups', 'config', 'create', 'delete', 'panel'];
/** Préréglages proposés dans l'interface. */
export const PRESETS = {
  viewer: [],
  moderator: ['control', 'console', 'players'],
  manager: ['control', 'console', 'players', 'mods', 'files', 'schedules', 'backups', 'config'],
  admin: PERMISSIONS,
};

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    return { secret: d.secret || '', users: d.users || [], invites: d.invites || [] };
  } catch {
    return { secret: '', users: [], invites: [] };
  }
}
let db = load();

function save() {
  const tmp = USERS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, USERS_FILE);
}

function sessionSecret() {
  if (!db.secret) {
    db.secret = crypto.randomBytes(32).toString('base64url');
    save();
  }
  return db.secret;
}

/** Relit le fichier (tests). */
export function reload() {
  db = load();
}

// ---------- Mots de passe ----------
function hashPassword(password, salt = crypto.randomBytes(16).toString('base64url')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('base64url');
  return { salt, hash };
}

function checkPassword(user, password) {
  const { hash } = hashPassword(password, user.salt);
  const a = Buffer.from(hash);
  const b = Buffer.from(user.hash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function validateCredentials(username, password) {
  const name = String(username || '').trim();
  if (!USERNAME_RE.test(name)) throw err('username_invalid', {}, 400);
  if (String(password || '').length < MIN_PASSWORD) throw err('password_too_short', { n: MIN_PASSWORD }, 400);
  if (findByName(name)) throw err('username_taken', {}, 409);
  return name;
}

// ---------- Comptes ----------
export const hasAccounts = () => db.users.length > 0;
export const listUsers = () => db.users.map(publicUser);
export const getUser = (id) => db.users.find((u) => u.id === id);
const findByName = (name) => db.users.find((u) => u.username.toLowerCase() === String(name).toLowerCase());

export function publicUser(u) {
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    permissions: u.role === 'owner' ? PERMISSIONS : u.permissions,
    servers: u.role === 'owner' ? '*' : u.servers,
    createdAt: u.createdAt,
  };
}

function cleanPermissions(list) {
  return PERMISSIONS.filter((p) => Array.isArray(list) && list.includes(p));
}
function cleanServers(servers) {
  if (servers === '*' || servers === undefined) return '*';
  if (!Array.isArray(servers)) throw err('user_invalid', {}, 400);
  return [...new Set(servers.map(String))];
}

function addUser({ username, password, role, permissions, servers }) {
  const name = validateCredentials(username, password);
  const user = {
    id: crypto.randomBytes(6).toString('hex'),
    username: name,
    role,
    permissions: role === 'owner' ? [] : cleanPermissions(permissions),
    servers: role === 'owner' ? '*' : cleanServers(servers),
    ...hashPassword(password),
    sessionVersion: 1,
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  save();
  return user;
}

/** Premier lancement : création du compte propriétaire. */
export function createOwner(username, password) {
  if (hasAccounts()) throw err('setup_done', {}, 409);
  return addUser({ username, password, role: 'owner' });
}

export function authenticate(username, password) {
  const user = findByName(String(username || '').trim());
  // Calcul fait même si le compte n'existe pas, pour ne pas révéler les identifiants valides par le temps de réponse
  const ok = user ? checkPassword(user, password) : (hashPassword(password), false);
  return ok ? user : null;
}

export function updateUser(id, { permissions, servers }) {
  const u = getUser(id);
  if (!u) throw err('user_not_found', {}, 404);
  if (u.role === 'owner') throw err('owner_immutable', {}, 400);
  if (permissions !== undefined) u.permissions = cleanPermissions(permissions);
  if (servers !== undefined) u.servers = cleanServers(servers);
  save();
  return u;
}

export function deleteUser(id) {
  const u = getUser(id);
  if (!u) throw err('user_not_found', {}, 404);
  if (u.role === 'owner') throw err('owner_immutable', {}, 400);
  db.users = db.users.filter((x) => x.id !== id);
  save();
}

/** Change le mot de passe et déconnecte les autres sessions du compte. */
export function setPassword(id, password) {
  const u = getUser(id);
  if (!u) throw err('user_not_found', {}, 404);
  if (String(password || '').length < MIN_PASSWORD) throw err('password_too_short', { n: MIN_PASSWORD }, 400);
  Object.assign(u, hashPassword(password));
  u.sessionVersion = (u.sessionVersion || 1) + 1;
  save();
  return u;
}

export function changeOwnPassword(id, current, password) {
  const u = getUser(id);
  if (!u || !checkPassword(u, current)) throw err('password_wrong', {}, 400);
  return setPassword(id, password);
}

/** Un serveur créé par un gestionnaire limité à certains serveurs lui est ajouté. */
export function grantServer(user, serverId) {
  const u = getUser(user?.id);
  if (u && Array.isArray(u.servers) && !u.servers.includes(serverId)) {
    u.servers.push(serverId);
    save();
  }
}

/** Retire un serveur supprimé des listes d'accès. */
export function forgetServer(serverId) {
  let changed = false;
  for (const u of db.users) {
    if (Array.isArray(u.servers) && u.servers.includes(serverId)) {
      u.servers = u.servers.filter((s) => s !== serverId);
      changed = true;
    }
  }
  if (changed) save();
}

// ---------- Droits ----------
export function canAccessServer(user, serverId) {
  if (!user) return false;
  return user.role === 'owner' || user.servers === '*' || (Array.isArray(user.servers) && user.servers.includes(serverId));
}

export function hasPermission(user, perm, serverId) {
  if (!user) return false;
  if (serverId !== undefined && !canAccessServer(user, serverId)) return false;
  if (user.role === 'owner') return true;
  if (perm === 'view') return true;
  if (perm === 'owner') return false;
  return user.permissions.includes(perm);
}

// Droit nécessaire pour chaque route de l'API : [méthode, chemin, droit]. 'view' = tout compte connecté
// (et, pour une route de serveur, ayant accès à ce serveur). Une route absente de la liste est réservée au propriétaire.
const S = '/api/servers/([^/]+)';
const ROUTES = [
  ['GET', /^\/api\/settings$/, 'view'],
  ['PUT', /^\/api\/settings$/, 'panel'],
  ['POST', /^\/api\/notify\/test$/, 'panel'],
  ['POST', /^\/api\/autostart$/, 'panel'],
  ['*', /^\/api\/bot(\/.*)?$/, 'panel'],
  ['*', /^\/api\/bot-config$/, 'panel'],
  ['GET', /^\/api\/java$/, 'view'],
  ['POST', /^\/api\/java\/install$/, 'panel'],
  ['GET', /^\/api\/system$/, 'view'],
  ['GET', /^\/api\/curseforge\//, ['create', 'config']],
  ['GET', /^\/api\/software\//, 'create'],
  ['GET', /^\/api\/servers$/, 'view'],
  ['POST', /^\/api\/servers$/, 'create'],
  ['GET', new RegExp(`^${S}$`), 'view'],
  ['PATCH', new RegExp(`^${S}$`), 'config'],
  ['DELETE', new RegExp(`^${S}$`), 'delete'],
  ['POST', new RegExp(`^${S}/reinstall$`), 'config'],
  ['*', new RegExp(`^${S}/update$`), 'config'],
  ['POST', new RegExp(`^${S}/(start|stop|restart|kill)$`), 'control'],
  ['POST', new RegExp(`^${S}/command$`), 'console'],
  ['GET', new RegExp(`^${S}/(logs|stats|players|mods|schedules|backups|crashes(/latest)?)$`), 'view'],
  ['POST', new RegExp(`^${S}/players$`), 'players'],
  ['*', new RegExp(`^${S}/mods(/.*)?$`), 'mods'],
  ['*', new RegExp(`^${S}/(files(/.*)?|properties)$`), 'files'],
  ['PUT', new RegExp(`^${S}/schedules$`), 'schedules'],
  ['*', new RegExp(`^${S}/backups(/.*)?$`), 'backups'],
];

/** Droit requis pour une requête : { perm, serverId }. */
export function requiredPermission(method, url) {
  const p = String(url).split('?')[0].replace(/\/+$/, '');
  for (const [m, re, perm] of ROUTES) {
    if (m !== '*' && m !== method) continue;
    const match = p.match(re);
    if (match) return { perm, serverId: p.startsWith('/api/servers/') ? decodeURIComponent(match[1]) : undefined };
  }
  return { perm: 'owner' };
}

export function allowed(user, method, url) {
  const { perm, serverId } = requiredPermission(method, url);
  const perms = Array.isArray(perm) ? perm : [perm];
  return perms.some((p) => hasPermission(user, p, serverId));
}

// ---------- Sessions (cookie signé) ----------
function sign(payload) {
  return crypto.createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
}

export function createSession(user) {
  const payload = Buffer.from(JSON.stringify({ u: user.id, v: user.sessionVersion || 1, e: Date.now() + SESSION_DAYS * 86400_000 })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function userFromSession(token) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig) return null;
  const expected = sign(payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const { u, v, e } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const user = getUser(u);
    if (!user || e < Date.now() || (user.sessionVersion || 1) !== v) return null;
    return user;
  } catch {
    return null;
  }
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token, secure) {
  const attrs = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${token ? SESSION_DAYS * 86400 : 0}`];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

// ---------- Invitations ----------
export function createInvite(by, { permissions, servers }) {
  const invite = {
    token: crypto.randomBytes(18).toString('base64url'),
    permissions: cleanPermissions(permissions),
    servers: cleanServers(servers),
    createdBy: by?.id || null,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + INVITE_DAYS * 86400_000).toISOString(),
  };
  pruneInvites();
  db.invites.push(invite);
  save();
  return invite;
}

function pruneInvites() {
  db.invites = db.invites.filter((i) => new Date(i.expiresAt).getTime() > Date.now());
}

export function listInvites() {
  pruneInvites();
  return db.invites;
}

export function getInvite(token) {
  const i = db.invites.find((x) => x.token === String(token || ''));
  return i && new Date(i.expiresAt).getTime() > Date.now() ? i : null;
}

export function revokeInvite(token) {
  db.invites = db.invites.filter((x) => x.token !== token);
  save();
}

/** Crée le compte d'un gestionnaire invité ; l'invitation ne sert qu'une fois. */
export function acceptInvite(token, username, password) {
  const invite = getInvite(token);
  if (!invite) throw err('invite_invalid', {}, 404);
  const user = addUser({ username, password, role: 'member', permissions: invite.permissions, servers: invite.servers });
  revokeInvite(invite.token);
  return user;
}

// ---------- Limite des tentatives de connexion ----------
const attempts = new Map(); // ip -> { count, until }
const MAX_ATTEMPTS = 10;
const LOCK_MS = 15 * 60_000;

export function loginBlocked(ip) {
  const a = attempts.get(ip);
  return Boolean(a && a.count >= MAX_ATTEMPTS && a.until > Date.now());
}
export function loginFailed(ip) {
  const a = attempts.get(ip);
  const fresh = !a || a.until < Date.now();
  attempts.set(ip, { count: fresh ? 1 : a.count + 1, until: Date.now() + LOCK_MS });
}
export function loginSucceeded(ip) {
  attempts.delete(ip);
}
