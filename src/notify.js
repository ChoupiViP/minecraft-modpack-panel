// Notifications Discord (webhook) : serveur en ligne / arrêté / crash, joueurs, sauvegarde ratée.
import { events, getInstance } from './process-manager.js';
import { getSettings, getServer, updateServer } from './store.js';
import { latestCrash } from './crashes.js';
import { t, err } from './i18n.js';

export const WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
export const EVENT_TYPES = ['online', 'offline', 'crash', 'players', 'backupFailed'];
export const DEFAULT_EVENTS = { online: true, offline: true, crash: true, players: false, backupFailed: true };
const COLORS = { online: 0x4caf50, offline: 0x9097a3, crash: 0xe5534b, players: 0x4a9eda, backupFailed: 0xd6a23a, test: 0x4caf50 };

let queue = Promise.resolve();

async function post(webhook, description, kind) {
  const body = JSON.stringify({ username: 'Modpack Panel', embeds: [{ description, color: COLORS[kind] ?? 0x4a9eda }] });
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    if (res.status === 429 && attempt === 0) {
      const wait = Number((await res.json().catch(() => ({}))).retry_after) || 2;
      await new Promise((r) => setTimeout(r, Math.min(wait, 30) * 1000));
      continue;
    }
    if (!res.ok) throw err('notify_failed', { status: res.status });
    return;
  }
}

// Réglage d'un serveur (server.discord) : 'panel' = comme les paramètres du panel, 'own' = réglage propre, 'off' = aucune notification.
// bot : le bot Discord voit et contrôle ce serveur (voir botlink.js).
export const DISCORD_MODES = ['panel', 'own', 'off'];
const DEFAULT_SERVER_DISCORD = { mode: 'panel', webhook: '', events: {}, bot: true };

export const serverDiscord = (server) => ({ ...DEFAULT_SERVER_DISCORD, ...server.discord });

/** Nouvelle valeur masquée renvoyée par l'interface = undefined (inchangée). */
export function cleanWebhook(value) {
  if (typeof value !== 'string' || value.startsWith('••')) return undefined;
  const url = value.trim();
  if (url && !WEBHOOK_RE.test(url)) throw err('webhook_invalid', {}, 400);
  return url;
}
export const cleanEvents = (events) => Object.fromEntries(EVENT_TYPES.map((k) => [k, Boolean(events[k])]));

export function updateServerDiscord(server, { mode, webhook, events, bot }) {
  const next = serverDiscord(server);
  if (mode !== undefined) {
    if (!DISCORD_MODES.includes(mode)) throw err('discord_mode_invalid', {}, 400);
    next.mode = mode;
  }
  next.webhook = cleanWebhook(webhook) ?? next.webhook;
  if (events && typeof events === 'object') next.events = cleanEvents(events);
  if (typeof bot === 'boolean') next.bot = bot;
  updateServer(server.id, { discord: next });
}

/** Webhook et événements qui s'appliquent à ce serveur. */
export function notifyTarget(server) {
  const { discordWebhook = '', discordEvents } = getSettings();
  const { mode, webhook, events } = serverDiscord(server);
  if (mode === 'off') return { webhook: '', events: {} };
  // Réglage propre sans webhook : même salon que le panel, mais ses propres événements
  if (mode === 'own') return { webhook: webhook || discordWebhook, events: { ...DEFAULT_EVENTS, ...events } };
  return { webhook: discordWebhook, events: { ...DEFAULT_EVENTS, ...discordEvents } };
}

/** Envoie une notification si un webhook s'applique à ce serveur et que l'événement est activé (file d'attente séquentielle). */
function notify(server, kind, description) {
  const { webhook, events: wanted } = notifyTarget(server);
  if (!webhook || !wanted[kind]) return;
  queue = queue.then(() => post(webhook, description, kind)).catch((e) => console.warn(`[Discord] ${e.message}`));
}

/** Message de test : webhook du panel, ou celui qui s'applique à un serveur. */
export async function sendTest(server) {
  const webhook = server ? notifyTarget(server).webhook : getSettings().discordWebhook;
  if (!webhook) throw err('webhook_missing', {}, 400);
  await post(webhook, server ? t('notify_test_server', { server: server.name }) : t('notify_test'), 'test');
}

const lastStatus = new Map();

export function startNotifications() {
  events.on('status', async ({ id, status }) => {
    const prev = lastStatus.get(id);
    lastStatus.set(id, status);
    if (prev === status) return;
    const server = getServer(id);
    if (!server) return;
    const name = server.name;
    if (status === 'running' && prev === 'starting') notify(server, 'online', t('notify_online', { server: name }));
    else if (status === 'stopped' && prev === 'stopping') notify(server, 'offline', t('notify_offline', { server: name }));
    else if (status === 'crashed') {
      let detail = '';
      try {
        const crash = await latestCrash(server, getInstance(id).startedAt || 0);
        if (crash?.description) detail += `\n> ${crash.description}`;
        if (crash?.suspects?.length) detail += `\n${t('notify_suspects', { mods: crash.suspects.join(', ') })}`;
      } catch {
        /* pas de crash report lisible */
      }
      notify(server, 'crash', t('notify_crash', { server: name }) + detail);
    }
  });
  events.on('player', ({ id, name, joined }) => {
    const server = getServer(id);
    if (server) notify(server, 'players', t(joined ? 'notify_join' : 'notify_leave', { player: name, server: server.name }));
  });
  events.on('backup-failed', ({ id, error }) => {
    const server = getServer(id);
    if (server) notify(server, 'backupFailed', t('notify_backup_failed', { server: server.name, error }));
  });
}
