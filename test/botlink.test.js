import { TEST_DATA_DIR } from './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as store from '../src/store.js';
import * as botlink from '../src/botlink.js';
import * as users from '../src/users.js';

test('clé du bot : générée une fois, vérifiée en temps constant, régénérable', () => {
  const secret = botlink.ensureSecret();
  assert.ok(secret.length >= 32);
  assert.equal(botlink.ensureSecret(), secret, 'la clé ne doit pas changer à chaque appel');
  assert.equal(botlink.isBotToken(`Bearer ${secret}`), true);
  assert.equal(botlink.isBotToken(`Bearer ${secret}x`), false);
  assert.equal(botlink.isBotToken(`Basic ${secret}`), false);
  assert.equal(botlink.isBotToken(''), false);
  const next = botlink.regenerateSecret();
  assert.notEqual(next, secret);
  assert.equal(botlink.isBotToken(`Bearer ${secret}`), false);
});

test('la clé du bot ne donne accès qu’aux routes nécessaires', () => {
  const allowed = [
    ['GET', '/api/servers'],
    ['GET', '/api/servers/atm9-1a2b3c'],
    ['POST', '/api/servers/atm9-1a2b3c/start'],
    ['POST', '/api/servers/atm9-1a2b3c/command'],
    ['GET', '/api/bot-config'],
    ['PUT', '/api/bot-config'],
    ['GET', '/ws'],
  ];
  const denied = [
    ['GET', '/api/settings'],
    ['PUT', '/api/settings'],
    ['GET', '/api/bot'],
    ['POST', '/api/bot/secret'],
    ['DELETE', '/api/servers/atm9-1a2b3c'],
    ['PATCH', '/api/servers/atm9-1a2b3c'],
    ['POST', '/api/servers/atm9-1a2b3c/kill'],
    ['GET', '/api/servers/atm9-1a2b3c/files/content'],
    ['POST', '/api/servers/atm9-1a2b3c/mods'],
    ['GET', '/api/servers/atm9-1a2b3c/backups'],
    ['POST', '/api/servers'],
    ['GET', '/index.html'],
  ];
  for (const [m, p] of allowed) assert.equal(botlink.botRouteAllowed(m, p), true, `${m} ${p} devrait être autorisé`);
  for (const [m, p] of denied) assert.equal(botlink.botRouteAllowed(m, p), false, `${m} ${p} devrait être refusé`);
});

test('configuration du bot : validation et fusion', () => {
  const ID = '123456789012345678';
  const clean = botlink.sanitizeGuildConfig(
    {
      language: 'de',
      servers: ['srv-2', 'supprime-9'],
      adminRoleIds: [ID, ID, ''],
      statusInterval: 2,
      serverAddress: '  play.example.com  ',
      chatChannels: { 'srv-1': ID, 'supprime-9': ID, 'srv-2': '' },
      inconnu: 'ignoré',
    },
    ['srv-1', 'srv-2'],
  );
  assert.deepEqual(clean, {
    language: 'fr',
    servers: ['srv-2'],
    adminRoleIds: [ID],
    statusInterval: 15,
    serverAddress: 'play.example.com',
    chatChannels: { 'srv-1': ID },
  });
  assert.throws(() => botlink.sanitizeGuildConfig({ statusChannelId: 'abc' }, []), (e) => e.code === 'bot_config_invalid' && e.status === 400);
  assert.throws(() => botlink.sanitizeGuildConfig({ chatChannels: [] }, []), (e) => e.code === 'bot_config_invalid');

  botlink.updateBotConfig({ guildId: ID, statusChannelId: ID });
  const saved = botlink.updateBotConfig({ statusMessageId: ID });
  assert.equal(saved.guildId, ID, 'une mise à jour partielle garde les autres valeurs');
  assert.equal(saved.statusMessageId, ID);
  assert.deepEqual(botlink.getBotConfig(), saved);
});

test('plusieurs Discord : conversion de l’ancien format, réglages séparés, bot pas mis à jour', () => {
  const [A, B, C] = ['111111111111111111', '222222222222222222', '333333333333333333'];
  const file = path.join(TEST_DATA_DIR, 'bot.json');
  for (const id of ['srv-1', 'srv-2']) store.listServers().push({ id, name: id });
  fs.writeFileSync(file, JSON.stringify({ language: 'en', guildId: A, adminRoleIds: [C], statusMessageId: C, chatChannels: { 'srv-1': C } }));
  const old = botlink.getBotConfig();
  assert.equal(old.guilds[A].servers, '*', 'le Discord déjà réglé garde tous ses serveurs');
  assert.deepEqual([old.guilds[A].language, old.guilds[A].adminRoleIds, old.guilds[A].statusMessageId], ['en', [C], C]);

  let c = botlink.updateBotConfig({ guilds: { [B]: { servers: ['srv-2', 'inconnu'], adminRoleIds: [B] } } });
  assert.deepEqual(c.guilds[B].servers, ['srv-2']);
  assert.deepEqual(c.guilds[A], old.guilds[A], 'l’autre Discord ne change pas');
  c = botlink.updateBotConfig({ guilds: { [B]: { statusMessageId: A } } });
  assert.deepEqual([c.guilds[B].servers, c.guilds[B].statusMessageId], [['srv-2'], A]);
  assert.deepEqual(botlink.getBotConfig(), c);

  // Ancien bot : lit et écrit à la racine, sans toucher aux autres Discord
  assert.deepEqual([c.guildId, c.language, c.chatChannels], [A, 'en', { 'srv-1': C }]);
  c = botlink.updateBotConfig({ statusMessageId: B });
  assert.deepEqual([c.guilds[A].statusMessageId, c.guilds[B].statusMessageId], [B, A]);
  c = botlink.updateBotConfig({ guildId: C, language: 'fr' });
  assert.deepEqual([Object.keys(c.guilds).sort(), c.guildId, c.guilds[C].servers], [[B, C], C, '*']);

  c = botlink.updateBotConfig({ guilds: { [C]: null } });
  c = botlink.updateBotConfig({ guilds: { [C]: { statusMessageId: A } } });
  assert.deepEqual([Object.keys(c.guilds), c.guildId], [[B], B], 'un Discord retiré ne revient pas');

  for (const bad of [{ guilds: [] }, { guilds: { abc: { servers: '*' } } }, { guilds: { [A]: { servers: 'srv-1' } } }]) {
    assert.throws(() => botlink.updateBotConfig(bad), (e) => e.code === 'bot_config_invalid');
  }
});

test('adresses : tunnel Cloudflare et validation', async () => {
  const line = '2026-11-17T20:00:00Z INF |  https://quiet-river-1234.trycloudflare.com                                      |';
  assert.equal(line.match(botlink.TUNNEL_URL_RE)[0], 'https://quiet-river-1234.trycloudflare.com');
  await botlink.updateLink({ url: 'https://mon-bot.onrender.com/' }, 8080);
  assert.equal(botlink.linkSettings().url, 'https://mon-bot.onrender.com');
  await assert.rejects(botlink.updateLink({ url: 'ftp://x' }, 8080), (e) => e.code === 'bot_url_invalid');
  // Pas encore de compte propriétaire : le tunnel est refusé
  await assert.rejects(botlink.updateLink({ tunnel: true }, 8080), (e) => e.code === 'tunnel_needs_password');
  botlink.stopBotLink();
});

test('tunnel nommé : token validé, masqué, adresse publique obligatoire', async () => {
  users.createOwner('proprio', 'motdepasse-solide');
  const token = 'eyJhIjoi' + 'A'.repeat(120) + 'In0=';
  await assert.rejects(botlink.updateLink({ tunnelToken: 'abc' }, 8080), (e) => e.code === 'tunnel_token_invalid');
  // Commande complète copiée depuis Cloudflare : seul le token est gardé
  await botlink.updateLink({ tunnelToken: `cloudflared.exe service install ${token}`, tunnel: false }, 8080);
  assert.equal(botlink.linkSettings().tunnelToken, token);
  assert.equal(botlink.botLinkStatus().tunnelToken, '••••••••In0=');
  // Valeur masquée renvoyée par l'interface : token inchangé
  await botlink.updateLink({ tunnelToken: '••••••••In0=' }, 8080);
  assert.equal(botlink.linkSettings().tunnelToken, token);
  await assert.rejects(botlink.updateLink({ tunnel: true, publicUrl: '' }, 8080), (e) => e.code === 'tunnel_needs_public_url');
  await botlink.updateLink({ tunnelToken: '' }, 8080);
  assert.equal(botlink.linkSettings().tunnelToken, '');
  botlink.stopBotLink();
});
