import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as users from '../src/users.js';

test('premier lancement : un seul compte propriétaire, mot de passe vérifié', () => {
  assert.equal(users.hasAccounts(), false);
  assert.throws(() => users.createOwner('ab', 'motdepasse'), (e) => e.code === 'username_invalid');
  assert.throws(() => users.createOwner('Choupi', 'court'), (e) => e.code === 'password_too_short');
  const owner = users.createOwner('Choupi', 'motdepasse-solide');
  assert.equal(owner.role, 'owner');
  assert.ok(!JSON.stringify(users.listUsers()).includes(owner.hash), 'le hash ne doit pas être exposé');
  assert.throws(() => users.createOwner('Autre', 'motdepasse-solide'), (e) => e.code === 'setup_done');
  assert.equal(users.authenticate('choupi', 'motdepasse-solide')?.id, owner.id, 'nom insensible à la casse');
  assert.equal(users.authenticate('Choupi', 'mauvais'), null);
  assert.equal(users.authenticate('Inconnu', 'motdepasse-solide'), null);
});

test('session : cookie signé, refusé si modifié, invalidé par un changement de mot de passe', () => {
  const owner = users.authenticate('Choupi', 'motdepasse-solide');
  const token = users.createSession(owner);
  assert.equal(users.userFromSession(token)?.id, owner.id);
  assert.equal(users.userFromSession(token + 'x'), null);
  assert.equal(users.userFromSession('abc.def'), null);
  assert.equal(users.userFromSession(''), null);
  assert.throws(() => users.changeOwnPassword(owner.id, 'faux', 'nouveau-mdp-123'), (e) => e.code === 'password_wrong');
  users.changeOwnPassword(owner.id, 'motdepasse-solide', 'nouveau-mdp-123');
  assert.equal(users.userFromSession(token), null, 'les anciennes sessions sont déconnectées');
  assert.equal(users.userFromSession(users.createSession(owner))?.id, owner.id);
  assert.equal(users.parseCookies(`a=1; ${users.SESSION_COOKIE}=${token}`)[users.SESSION_COOKIE], token);
});

test('invitation : usage unique, droits et serveurs repris dans le compte', () => {
  const owner = users.authenticate('Choupi', 'nouveau-mdp-123');
  const invite = users.createInvite(owner, { permissions: ['control', 'console', 'inconnu'], servers: ['srv-a'] });
  assert.deepEqual(invite.permissions, ['control', 'console']);
  assert.ok(users.getInvite(invite.token));
  assert.throws(() => users.acceptInvite(invite.token, 'Choupi', 'motdepasse-2'), (e) => e.code === 'username_taken');
  const member = users.acceptInvite(invite.token, 'Ami', 'motdepasse-2');
  assert.equal(member.role, 'member');
  assert.deepEqual(member.servers, ['srv-a']);
  assert.equal(users.getInvite(invite.token), null, "l'invitation ne sert qu'une fois");
  assert.throws(() => users.acceptInvite(invite.token, 'Ami2', 'motdepasse-2'), (e) => e.code === 'invite_invalid');
});

test('droits : par action et par serveur, propriétaire tout-puissant', () => {
  const owner = users.authenticate('Choupi', 'nouveau-mdp-123');
  const ami = users.authenticate('Ami', 'motdepasse-2');
  const can = (u, m, url) => users.allowed(u, m, url);

  // Serveur autorisé : voir, démarrer, console ; pas les fichiers ni la suppression
  assert.equal(can(ami, 'GET', '/api/servers'), true);
  assert.equal(can(ami, 'GET', '/api/servers/srv-a/logs'), true);
  assert.equal(can(ami, 'POST', '/api/servers/srv-a/start'), true);
  assert.equal(can(ami, 'POST', '/api/servers/srv-a/command'), true);
  assert.equal(can(ami, 'GET', '/api/servers/srv-a/files?path='), false);
  assert.equal(can(ami, 'PUT', '/api/servers/srv-a/properties'), false);
  assert.equal(can(ami, 'DELETE', '/api/servers/srv-a'), false);
  assert.equal(can(ami, 'POST', '/api/servers/srv-a/backups/x.zip/restore'), false);
  // Autre serveur : rien
  assert.equal(can(ami, 'GET', '/api/servers/srv-b/logs'), false);
  assert.equal(can(ami, 'POST', '/api/servers/srv-b/start'), false);
  // Panel : ni paramètres, ni création, ni gestion des comptes ; routes inconnues réservées au propriétaire
  assert.equal(can(ami, 'GET', '/api/settings'), true);
  assert.equal(can(ami, 'PUT', '/api/settings'), false);
  assert.equal(can(ami, 'POST', '/api/servers'), false);
  assert.equal(can(ami, 'GET', '/api/users'), false);
  assert.equal(can(ami, 'POST', '/api/invites'), false);
  assert.equal(can(ami, 'GET', '/api/bot'), false);
  assert.equal(can(ami, 'GET', '/api/nouvelle-route'), false);

  for (const [m, url] of [['GET', '/api/users'], ['DELETE', '/api/servers/srv-b'], ['PUT', '/api/settings'], ['GET', '/api/servers/srv-b/files']]) {
    assert.equal(can(owner, m, url), true, `${m} ${url}`);
  }

  // Le propriétaire change les droits : effet immédiat
  users.updateUser(ami.id, { permissions: ['files', 'create'], servers: '*' });
  assert.equal(can(ami, 'GET', '/api/servers/srv-b/files'), true);
  assert.equal(can(ami, 'POST', '/api/servers/srv-b/start'), false);
  assert.equal(can(ami, 'GET', '/api/curseforge/search?q=x'), true);
  assert.throws(() => users.updateUser(owner.id, { permissions: [] }), (e) => e.code === 'owner_immutable');
});

test('serveur créé par un gestionnaire limité : ajouté à ses accès, retiré à la suppression', () => {
  const ami = users.authenticate('Ami', 'motdepasse-2');
  users.updateUser(ami.id, { servers: ['srv-a'] });
  users.grantServer(ami, 'srv-c');
  assert.deepEqual(users.getUser(ami.id).servers, ['srv-a', 'srv-c']);
  users.forgetServer('srv-c');
  assert.deepEqual(users.getUser(ami.id).servers, ['srv-a']);
});

test('suppression d’un compte : sa session ne marche plus', () => {
  const ami = users.authenticate('Ami', 'motdepasse-2');
  const token = users.createSession(ami);
  users.deleteUser(ami.id);
  assert.equal(users.userFromSession(token), null);
  assert.equal(users.authenticate('Ami', 'motdepasse-2'), null);
});

test('trop de mauvais mots de passe : connexion bloquée', () => {
  const ip = '203.0.113.7';
  for (let i = 0; i < 10; i++) users.loginFailed(ip);
  assert.equal(users.loginBlocked(ip), true);
  users.loginSucceeded(ip);
  assert.equal(users.loginBlocked(ip), false);
});
