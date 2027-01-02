// Discord serveur par serveur : notifications envoyées au bon salon, et serveurs cachés au bot.
import { TEST_DATA_DIR } from './setup.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const hook = (n) => `https://discord.com/api/webhooks/${n}/jeton-${n}`;
const CH1 = '111111111111111111';
const CH2 = '222222222222222222';
const server = (id, name, port) => ({ id, name, dir: path.join(TEST_DATA_DIR, 'servers', id), port, ramMB: 2048, installed: true, schedules: [] });
fs.writeFileSync(path.join(TEST_DATA_DIR, 'servers.json'), JSON.stringify([server('a', 'Survie', 25565), server('b', 'Créatif', 25566)]));

const store = await import('../src/store.js');
const notify = await import('../src/notify.js');
const pm = await import('../src/process-manager.js');

test('notifications : réglage du panel, réglage propre ou aucune', async (ctx) => {
  const sent = [];
  ctx.mock.method(globalThis, 'fetch', async (url, { body }) => {
    sent.push([url.match(/webhooks\/(\d+)/)[1], JSON.parse(body).embeds[0].description]);
    return { ok: true, status: 204 };
  });
  notify.startNotifications();
  const a = store.getServer('a');
  const failBoth = async () => {
    sent.length = 0;
    for (const id of ['a', 'b']) pm.events.emit('backup-failed', { id, error: 'x' });
    await new Promise((r) => setTimeout(r, 20));
    return sent.map(([n, text]) => `${n} ${text.match(/\*\*(.+?)\*\*/)[1]}`);
  };

  // Seulement un serveur, sans rien dans les paramètres du panel
  notify.updateServerDiscord(a, { mode: 'own', webhook: hook(1) });
  assert.deepEqual(await failBoth(), ['1 Survie']);
  // Les autres suivent le panel
  store.updateSettings({ discordWebhook: hook(9) });
  assert.deepEqual(await failBoth(), ['1 Survie', '9 Créatif']);
  // Valeur masquée = webhook inchangé ; événement décoché pour ce serveur seulement
  notify.updateServerDiscord(a, { webhook: '••••••••eton-1', events: { crash: true } });
  assert.equal(a.discord.webhook, hook(1));
  assert.deepEqual(await failBoth(), ['9 Créatif']);
  // Réglage propre sans webhook : salon du panel
  notify.updateServerDiscord(a, { webhook: '', events: { backupFailed: true } });
  assert.deepEqual(await failBoth(), ['9 Survie', '9 Créatif']);
  notify.updateServerDiscord(a, { mode: 'off' });
  assert.deepEqual(await failBoth(), ['9 Créatif']);
  await assert.rejects(notify.sendTest(a), (e) => e.code === 'webhook_missing');

  assert.throws(() => notify.updateServerDiscord(a, { webhook: 'https://exemple.fr/x' }), (e) => e.code === 'webhook_invalid');
  assert.throws(() => notify.updateServerDiscord(a, { mode: 'autre' }), (e) => e.code === 'discord_mode_invalid');
  assert.equal(a.discord.mode, 'off');
});

// ---------- À travers le vrai serveur ----------
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(TEST_DATA_DIR, 'panel');
let child;
let port;
let cookie;
let secret;

const call = async (auth, method, url, body) => {
  const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { ...auth, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: res.status, cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), data: await res.json().catch(() => null) };
};
const owner = (...args) => call({ cookie }, ...args);
const bot = (...args) => call({ authorization: `Bearer ${secret}` }, ...args);

before(async () => {
  port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  fs.mkdirSync(DATA);
  fs.writeFileSync(path.join(DATA, 'servers.json'), JSON.stringify([server('a', 'Survie', 25565), server('b', 'Créatif', 25566)]));
  child = spawn(process.execPath, [path.join(root, 'src', 'server.js')], {
    env: { ...process.env, PANEL_CHILD: '1', HOST: '127.0.0.1', PORT: String(port), PANEL_DATA_DIR: DATA },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  await new Promise((resolve, reject) => {
    child.on('message', (m) => m?.type === 'ready' && resolve());
    child.on('exit', () => reject(new Error('le panel ne démarre pas')));
  });
  cookie = (await call({}, 'POST', '/api/auth/setup', { username: 'Choupi', password: 'motdepasse-solide' })).cookie;
  secret = (await owner('GET', '/api/bot')).data.secret;
});
after(() => child?.kill('SIGKILL'));

test('serveur caché au bot : liste, commandes, console en direct et salon de chat', async () => {
  const ids = async () => (await bot('GET', '/api/servers')).data.map((s) => s.id);
  const G = '333333333333333333';
  await owner('PUT', '/api/bot-config', { guilds: { [G]: { servers: ['a', 'b'], chatChannels: { a: CH1, b: CH2 } } } });
  assert.deepEqual(await ids(), ['a', 'b'], 'visibles par défaut, comme avant');

  const open = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${secret}` } });
    await new Promise((resolve, reject) => ws.on('open', resolve).on('error', reject));
    return ws;
  };
  const first = await open();
  const closed = new Promise((r) => first.on('close', r));
  assert.equal((await owner('PUT', '/api/servers/b/discord', { bot: false })).status, 200);
  await closed; // le bot se reconnecte et recharge tout

  assert.deepEqual(await ids(), ['a']);
  for (const [m, u] of [['GET', ''], ['POST', '/start'], ['POST', '/command']]) assert.equal((await bot(m, `/api/servers/b${u}`, m === 'POST' ? { command: 'say x' } : undefined)).status, 404);

  const ws = await open();
  const logs = [];
  ws.on('message', (raw) => logs.push(JSON.parse(raw)));
  await owner('POST', '/api/servers/b/command', { command: 'say secret' });
  await owner('POST', '/api/servers/a/command', { command: 'say bonjour' });
  for (let i = 0; i < 100 && !logs.some((l) => l.id === 'a'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(logs.some((l) => l.id === 'a' && l.type === 'log'));
  assert.ok(!logs.some((l) => l.id === 'b'));
  ws.terminate();

  // Enregistrer depuis la page du bot n'efface pas le salon du serveur caché
  const seen = (r) => [r.data.guilds[G].servers, r.data.guilds[G].chatChannels];
  assert.deepEqual(seen(await bot('GET', '/api/bot-config')), [['a'], { a: CH1 }]);
  assert.deepEqual(seen(await bot('PUT', '/api/bot-config', { guilds: { [G]: { servers: ['a'], chatChannels: { a: CH2 } } } })), [['a'], { a: CH2 }]);
  assert.deepEqual(seen(await owner('GET', '/api/bot-config')), [['a', 'b'], { a: CH2, b: CH2 }]);
  assert.equal((await owner('GET', '/api/servers')).data.length, 2);
});

test('webhook d’un serveur : masqué, absent des listes et du journal ; droits', async () => {
  const saved = await owner('PUT', '/api/servers/a/discord', { mode: 'own', webhook: hook(123456) });
  assert.equal(saved.data.canTest, true);
  const list = await owner('GET', '/api/servers');
  assert.deepEqual(list.data[0].discord, { mode: 'own', bot: true });
  const audit = await owner('GET', '/api/audit');
  assert.ok(audit.data.entries.some((e) => e.action === 'server.discord' && e.server === 'Survie'));
  for (const r of [saved, list, audit, await bot('GET', '/api/servers/a')]) assert.ok(!JSON.stringify(r.data).includes(hook(123456)));
  assert.equal((await bot('GET', '/api/servers/a/discord')).status, 403);

  const invite = async (name, permissions) => {
    const { token } = (await owner('POST', '/api/invites', { permissions, servers: ['a'] })).data;
    const c = (await call({}, 'POST', '/api/auth/register', { token, username: name, password: 'motdepasse-solide' })).cookie;
    return (...args) => call({ cookie: c }, ...args);
  };
  const ami = await invite('Ami', ['control']);
  assert.equal((await ami('GET', '/api/servers/a/discord')).status, 403);
  const gerant = await invite('Gerant', ['config']);
  assert.equal((await gerant('PUT', '/api/servers/a/discord', { mode: 'off', bot: true })).status, 200);
  assert.equal((await gerant('PUT', '/api/servers/a/discord', { bot: false })).status, 403, 'accès du bot : droit « panel »');
  assert.equal((await gerant('PUT', '/api/servers/b/discord', { mode: 'off' })).status, 403);
});
