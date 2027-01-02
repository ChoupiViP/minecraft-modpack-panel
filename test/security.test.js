// Connexion, double authentification, blocages et journal, à travers le vrai serveur.
import { TEST_DATA_DIR } from './setup.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { codeAt, currentStep, verifyCode, newSecret, newRecoveryCode, looksLikeRecoveryCode } from '../src/totp.js';
import { Limiter, ipKey } from '../src/limiter.js';
import { messages } from '../public/i18n.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'motdepasse-solide';
let child;
let port;
const exited = () => child.exitCode !== null || child.signalCode !== null;

/** Navigateur minimal : garde ses cookies ; `ip` simule une connexion passée par le tunnel Cloudflare. */
function client(ip) {
  const jar = {};
  const send = async (method, url, body) => {
    const headers = { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
    if (body) headers['content-type'] = 'application/json';
    if (ip) headers['x-forwarded-for'] = ip;
    const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers, body: body && JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) {
      const [, k, v] = c.match(/^([^=]+)=([^;]*)/);
      jar[k] = v;
    }
    return { status: res.status, headers: res.headers, data: await res.json().catch(() => null) };
  };
  return { jar, get: (u) => send('GET', u), post: (u, b) => send('POST', u, b), put: (u, b) => send('PUT', u, b), del: (u) => send('DELETE', u), patch: (u, b) => send('PATCH', u, b) };
}
const login = (c, username, password, code) => c.post('/api/auth/login', { username, password, code });
const journal = async (c, q = '') => (await c.get(`/api/audit?${q}`)).data.entries;

const owner = client();

before(async () => {
  port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  fs.writeFileSync(
    path.join(TEST_DATA_DIR, 'servers.json'),
    JSON.stringify([{ id: 'srv', name: 'Survie', dir: path.join(TEST_DATA_DIR, 'servers', 'srv'), port: 25565, ramMB: 2048, installed: true, schedules: [] }]),
  );
  fs.mkdirSync(path.join(TEST_DATA_DIR, 'servers', 'srv'), { recursive: true });
  child = spawn(process.execPath, [path.join(root, 'src', 'server.js')], {
    env: { ...process.env, PANEL_CHILD: '1', HOST: '127.0.0.1', PORT: String(port), PANEL_DATA_DIR: TEST_DATA_DIR },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  await new Promise((resolve, reject) => {
    child.on('message', (m) => m?.type === 'ready' && resolve());
    child.on('exit', () => reject(new Error('le panel ne démarre pas')));
  });
  const res = await owner.post('/api/auth/setup', { username: 'Choupi', password: PASSWORD });
  assert.equal(res.status, 200);
});
after(() => child?.kill('SIGKILL'));

test('TOTP : vecteurs de la RFC 6238, tolérance et refus d’un code déjà utilisé', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890"
  for (const [s, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']]) {
    assert.equal(codeAt(secret, Math.floor(s / 30)), code);
  }
  const now = 1234567890_000;
  const step = currentStep(now);
  assert.equal(verifyCode(secret, '005 924', { now }), step);
  assert.equal(verifyCode(secret, '005924', { now: now + 30_000 }), step);
  assert.equal(verifyCode(secret, '005924', { now: now + 90_000 }), null);
  assert.equal(verifyCode(secret, '005924', { now, lastStep: step }), null);
  assert.match(newSecret(), /^[A-Z2-7]{32}$/);
  assert.ok(looksLikeRecoveryCode(newRecoveryCode().toLowerCase()));
});

test('blocage : seuil, expiration, et réseau IPv6 regroupé', () => {
  const l = new Limiter(3, 1000);
  assert.deepEqual([l.fail('a', 0), l.fail('a', 0), l.blockedFor('a', 1), l.fail('a', 0)], [false, false, 0, true]);
  assert.equal(l.blockedFor('a', 400), 600);
  assert.equal(l.blockedFor('b', 400), 0);
  assert.equal(l.blockedFor('a', 1000), 0);
  assert.equal(l.fail('a', 1000), false);
  assert.equal(ipKey('2001:db8:1:2:3:4:5:6'), ipKey('2001:db8:1:2::9'));
  assert.notEqual(ipKey('2001:db8:1:2::9'), ipKey('2001:db8:1:3::9'));
  assert.equal(ipKey('::ffff:192.0.2.4'), '192.0.2.4');
});

test('cookie mal formé, JSON invalide : refusés sans arrêter le panel ni montrer de détails internes', async () => {
  await new Promise((resolve) => {
    const s = net.connect(port, '127.0.0.1', () =>
      s.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nCookie: a=%\r\n\r\n'),
    );
    s.on('close', resolve).on('error', () => {}).resume();
  });
  const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
  assert.equal(res.status, 400);
  assert.doesNotMatch(await res.text(), /node_modules/);
  assert.equal(exited(), false);
});

test('en-têtes de sécurité, et secrets absents des paramètres', async () => {
  const { headers, data } = await owner.get('/api/settings');
  assert.match(headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(headers.get('x-powered-by'), null);
  assert.equal(headers.get('strict-transport-security'), null, 'pas en HTTP local');
  await owner.get('/api/bot'); // crée la clé du bot
  assert.equal('bot' in (await owner.get('/api/settings')).data, false);
  assert.ok(data.language !== undefined);
});

test('double authentification : activation, connexion, codes de secours, dépannage, désactivation', async () => {
  const other = client();
  assert.equal((await login(other, 'Choupi', PASSWORD)).status, 200);

  assert.equal((await owner.post('/api/auth/2fa/setup', { password: 'faux' })).data.code, 'password_wrong');
  const { secret, qr } = (await owner.post('/api/auth/2fa/setup', { password: PASSWORD })).data;
  assert.match(qr, /^<svg/);
  assert.equal((await login(client(), 'Choupi', PASSWORD)).status, 200, 'pas encore activée');
  const step = currentStep();
  const confirmed = await owner.post('/api/auth/2fa/confirm', { code: codeAt(secret, step) });
  const codes = confirmed.data.recoveryCodes;
  assert.equal(new Set(codes).size, 8);
  assert.equal((await other.get('/api/servers')).status, 401, 'autres sessions déconnectées');
  assert.equal((await owner.get('/api/servers')).status, 200);
  const stored = fs.readFileSync(path.join(TEST_DATA_DIR, 'users.json'), 'utf8');
  assert.ok(!codes.some((c) => stored.includes(c)));
  assert.ok(!JSON.stringify((await owner.get('/api/users')).data).includes(secret));

  const c = client();
  assert.equal((await login(c, 'Choupi', PASSWORD)).data.code, 'totp_required');
  assert.equal(Object.keys(c.jar).length, 0, 'aucune session sans le code');
  assert.equal((await login(c, 'Choupi', 'faux', codeAt(secret, step + 1))).data.code, 'login_failed');
  assert.equal((await login(c, 'Choupi', PASSWORD, codeAt(secret, step))).data.code, 'totp_wrong', 'code déjà utilisé');
  assert.equal((await login(c, 'Choupi', PASSWORD, codeAt(secret, step + 1))).status, 200);

  const r = await login(client(), 'Choupi', PASSWORD, codes[0].toLowerCase());
  assert.deepEqual([r.status, r.data.method, r.data.recoveryLeft], [200, 'recovery', 7]);
  assert.equal((await login(client(), 'Choupi', PASSWORD, codes[0])).data.code, 'totp_wrong', 'usage unique');

  // Téléphone et codes perdus : code lu sur le PC du panel
  const far = client('198.51.100.1');
  assert.equal((await far.post('/api/auth/rescue', { username: 'Choupi', password: 'faux' })).status, 401);
  const rescue = await far.post('/api/auth/rescue', { username: 'Choupi', password: PASSWORD });
  assert.equal(rescue.data.file, 'data/2fa-rescue-code.txt', 'pas de chemin complet à distance');
  const file = path.join(TEST_DATA_DIR, '2fa-rescue-code.txt');
  const code = fs.readFileSync(file, 'utf8').trim();
  assert.ok(!JSON.stringify(rescue.data).includes(code));
  assert.equal((await login(far, 'Choupi', PASSWORD, code)).data.method, 'rescue');
  assert.equal(fs.existsSync(file), false);
  assert.equal((await login(client(), 'Choupi', PASSWORD)).status, 200, 'désactivée après un dépannage');

  const again = (await owner.post('/api/auth/2fa/setup', { password: PASSWORD })).data.secret;
  const on = (await owner.post('/api/auth/2fa/confirm', { code: codeAt(again, currentStep()) })).data.recoveryCodes;
  assert.equal((await owner.post('/api/auth/2fa/disable', { password: PASSWORD, code: '000000' })).data.code, 'totp_wrong');
  assert.equal((await owner.post('/api/auth/2fa/disable', { password: PASSWORD, code: on[0] })).data.user.twoFactor, false);
});

test('journal : actions, refus et détails, sans secret, visible par le propriétaire seulement', async () => {
  const invite = (await owner.post('/api/invites', { permissions: ['control'], servers: '*' })).data;
  const ami = client('203.0.113.50');
  assert.equal((await ami.post('/api/auth/register', { token: invite.token, username: 'Ami', password: 'secret-de-ami' })).status, 200);
  assert.equal((await ami.get('/api/audit')).status, 403);
  assert.equal((await ami.del('/api/servers/srv')).status, 403);
  await owner.patch('/api/servers/srv', { ramMB: 4096, name: 'Survie' });
  await owner.patch('/api/servers/srv', { ramMB: 4096 }); // rien ne change : pas noté
  await owner.put('/api/settings', { curseforgeApiKey: 'cle-tres-secrete' });
  await owner.post('/api/servers/srv/files/mkdir', { path: 'config' });

  const all = await journal(owner);
  const find = (action) => all.filter((e) => e.action === action);
  assert.deepEqual(find('server.settings').map((e) => e.detail), ['ramMB: 2048 → 4096']);
  const denied = find('server.delete')[0];
  assert.deepEqual([denied.ok, denied.user, denied.server, denied.ip], [false, 'Ami', 'Survie', '203.0.113.50']);
  assert.deepEqual(find('users.invite')[0].perms, ['control']);
  assert.equal(find('panel.settings')[0].detail, 'curseforgeApiKey');
  assert.equal(find('files.mkdir')[0].detail, 'config');
  assert.ok(find('auth.recovery').length && find('auth.rescued').length && find('auth.2faOn').length);

  const raw = fs.readFileSync(path.join(TEST_DATA_DIR, 'audit.jsonl'), 'utf8');
  for (const s of [PASSWORD, 'secret-de-ami', 'cle-tres-secrete', invite.token]) assert.ok(!raw.includes(s), s);

  const amiId = denied.userId;
  assert.ok((await journal(owner, `user=${amiId}`)).every((e) => e.user === 'Ami'));
  assert.ok((await journal(owner, 'failed=1')).every((e) => !e.ok));
  const older = await journal(owner, `before=${all[2].id}`);
  assert.equal(older[0].id, all[3].id);
});

test('blocage : par adresse, puis par compte ; un appareil connu n’est pas enfermé dehors', async () => {
  const known = client('203.0.113.60');
  assert.equal((await login(known, 'Ami', 'secret-de-ami')).status, 200);

  const a = client('203.0.113.1');
  for (let i = 0; i < 10; i++) assert.equal((await login(a, 'Ami', 'faux')).status, 401);
  assert.equal((await login(a, 'Ami', 'secret-de-ami')).status, 429);
  const b = client('203.0.113.2');
  for (let i = 0; i < 10; i++) assert.equal((await login(b, 'Ami', 'faux')).status, 401);
  // 20 échecs sur ce compte : bloqué même depuis une nouvelle adresse, sauf appareil déjà connu
  assert.equal((await login(client('203.0.113.3'), 'Ami', 'secret-de-ami')).status, 429);
  assert.equal((await login(client('203.0.113.3'), 'Choupi', PASSWORD)).status, 200);
  assert.equal((await login(known, 'Ami', 'secret-de-ami')).status, 200);

  const typed = client('203.0.113.4');
  await login(typed, 'mon-mot-de-passe-tape-ici', 'x');
  const log = await journal(owner);
  assert.ok(log.some((e) => e.action === 'auth.locked' && e.user === 'Ami'));
  assert.ok(!JSON.stringify(log).includes('mon-mot-de-passe-tape-ici'));
});

test('chaque action du journal a un texte dans l’interface', () => {
  const source = fs.readFileSync(path.join(root, 'src', 'audit.js'), 'utf8') + fs.readFileSync(path.join(root, 'src', 'server.js'), 'utf8');
  const actions = new Set([...source.matchAll(/'((?:auth|server|mods|files|backups|users|panel)\.[a-zA-Z0-9]+)'/g)].map((m) => m[1]).filter((a) => a !== 'server.properties'));
  assert.ok(actions.size > 45);
  for (const a of actions) assert.ok(messages.fr[`act.${a}`], a);
  for (const k of Object.keys(messages.fr).filter((x) => x.startsWith('act.'))) assert.ok(actions.has(k.slice(4)), `${k} inutilisé`);
});
