// Mise à jour de bout en bout : un vrai panel, copié dans un dossier temporaire, se met à jour depuis un faux GitHub.
import { tempDir } from './setup.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import archiver from 'archiver';
import { parseVersion } from '../src/update.js';
import { requiredPermission } from '../src/users.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OLD = 'a'.repeat(40);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('version installée : lue dans version.txt seulement si GitHub y a inscrit le commit', () => {
  assert.deepEqual(parseVersion(`${OLD} 2026-12-29T18:00:00+01:00\n`), { sha: OLD, date: '2026-12-29T18:00:00+01:00' });
  assert.equal(parseVersion('$Format:%H %cI$'), null);
});

test('mise à jour réservée au propriétaire', () => {
  assert.equal(requiredPermission('POST', '/api/update').perm, 'owner');
  assert.equal(requiredPermission('GET', '/api/update').perm, 'owner');
});

// ---------- Panel de test ----------
const base = tempDir('update-');
const root = path.join(base, 'panel');
const dataDir = path.join(root, 'data');
const release = path.join(base, 'release');
let panel;
let port;
let cookie = '';
let output = '';

function copyPanel(dest, sha) {
  for (const name of ['src', 'public', 'package.json', 'package-lock.json']) fs.cpSync(path.join(REPO_ROOT, name), path.join(dest, name), { recursive: true });
  fs.writeFileSync(path.join(dest, 'version.txt'), `${sha} 2026-12-29T18:00:00Z\n`);
}

/** Publie une version sur le faux GitHub ; `change` modifie ses fichiers. */
async function publish(sha, change = () => {}) {
  const dir = path.join(base, 'build');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(release, { recursive: true });
  copyPanel(dir, sha);
  change(dir);
  const out = fs.createWriteStream(path.join(release, `${sha}.zip`));
  const zip = archiver('zip');
  zip.pipe(out);
  zip.directory(dir, `minecraft-modpack-panel-${sha}`);
  await Promise.all([new Promise((r) => out.on('close', r)), zip.finalize()]);
  fs.writeFileSync(path.join(release, 'latest'), sha);
}

async function api(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', cookie },
    body: body && JSON.stringify(body),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  return { status: res.status, body: await res.json() };
}

async function until(what, fn, timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await fn().catch(() => null);
    if (r) return r;
    await sleep(300);
  }
  assert.fail(`délai dépassé : ${what}\n${output}`);
}

/** Lance la mise à jour et attend qu'elle soit terminée (panel revenu, plus d'étape en cours). */
async function update() {
  const started = await api('POST', '/update');
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.equal((await api('POST', '/update')).status, 409, 'une seule mise à jour à la fois');
  return until('fin de la mise à jour', async () => {
    const { status, body } = await api('GET', '/update');
    return status === 200 && !body.stage && body;
  });
}

after(async () => {
  if (!panel || panel.exitCode !== null) return;
  const gone = new Promise((r) => panel.on('exit', r));
  panel.kill(); // le processus enfant s'arrête de lui-même quand son parent disparaît
  await gone;
  await sleep(1000);
});

test('démarrage du panel de test', async () => {
  copyPanel(root, OLD);
  fs.cpSync(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(root, 'panel-config.cmd'), 'set HOST=127.0.0.1');
  const mock = path.join(base, 'mock.mjs');
  fs.writeFileSync(
    mock,
    `import fs from 'node:fs';
     const real = globalThis.fetch;
     const dir = ${JSON.stringify(release)};
     globalThis.fetch = async (url, opts) => {
       const u = String(url);
       if (u.startsWith('https://api.github.com/')) return Response.json({ sha: fs.readFileSync(dir + '/latest', 'utf8'), commit: { committer: { date: '2026-12-30T10:00:00Z' } } });
       if (u.startsWith('https://github.com/')) return new Response(fs.readFileSync(dir + '/' + u.split('/').pop()));
       return real(url, opts);
     };`,
  );
  port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', PANEL_DATA_DIR: dataDir, PANEL_BACKGROUND: '1', NODE_OPTIONS: `--import ${pathToFileURL(mock)}` };
  delete env.NODE_TEST_CONTEXT;
  panel = spawn(process.execPath, ['src/server.js'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [panel.stdout, panel.stderr]) s.on('data', (d) => (output += d));
  await until('démarrage', async () => (await api('GET', '/auth/status')).status === 200);
  assert.equal((await api('POST', '/auth/setup', { username: 'Choupi', password: 'motdepasse-solide' })).status, 200);
});

test('mise à jour réussie : nouvelle version, données, session et serveurs allumés conservés', async () => {
  const sha = 'b'.repeat(40);
  // Faux serveur Minecraft (un script shell à la place de Java : pas sous Windows)
  const withServer = process.platform !== 'win32';
  if (withServer) {
    const dir = path.join(dataDir, 'servers', 'srv');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'server.jar'), '');
    const java = path.join(base, 'java.sh');
    fs.writeFileSync(java, '#!/bin/sh\necho "Done (1.0s)!"\nwhile read l; do [ "$l" = stop ] && echo "$l" >> stopped.txt && exit 0; done\n', { mode: 0o755 });
    fs.writeFileSync(
      path.join(dataDir, 'servers.json'),
      JSON.stringify([{ id: 'srv', name: 'srv', dir, javaPath: java, ramMB: 512, port: 25565, installed: true, missingMods: [], schedules: [] }]),
    );
    // Le panel ne lit servers.json qu'au démarrage : la première mise à jour sert aussi à le charger
    await publish('9'.repeat(40));
    await update();
    assert.equal((await api('GET', '/servers/srv')).body.runtime.status, 'stopped', "un serveur éteint n'est pas lancé");
    assert.equal((await api('POST', '/servers/srv/start')).status, 200);
    await until('serveur allumé', async () => (await api('GET', '/servers/srv')).body.runtime.status === 'running');
  }
  await publish(sha, (dir) => fs.writeFileSync(path.join(dir, 'public', 'nouveau.txt'), 'nouveau'));
  const status = (await api('GET', '/update?fresh=1')).body;
  assert.equal(status.available, true);
  const done = await update();
  assert.equal(done.error, '');
  assert.equal(done.installed.sha, sha);
  assert.equal(done.available, false);
  assert.ok(fs.existsSync(path.join(root, 'public', 'nouveau.txt')));
  assert.ok(fs.existsSync(path.join(root, 'panel-config.cmd')));
  if (withServer) {
    assert.ok(fs.existsSync(path.join(dataDir, 'servers', 'srv', 'stopped.txt')), 'arrêt propre avec « stop »');
    await until('serveur relancé', async () => (await api('GET', '/servers/srv')).body.runtime.status === 'running');
  }
  assert.equal((await api('POST', '/update')).status, 409, 'déjà à jour');
});

test("version qui ne démarre pas : refusée à l'essai, le panel continue", async () => {
  await publish('c'.repeat(40), (dir) => fs.appendFileSync(path.join(dir, 'src', 'util.js'), '\nthrow new Error("cassé");\n'));
  const pid = panel.pid;
  const done = await update();
  assert.match(done.error, /.+/);
  assert.equal(done.installed.sha, 'b'.repeat(40));
  assert.equal(panel.pid, pid);
});

test('version qui ne démarre pas avec les vraies données : retour à la précédente', async () => {
  await publish('d'.repeat(40), (dir) =>
    fs.appendFileSync(path.join(dir, 'src', 'util.js'), `\nif (!process.env.PANEL_DATA_DIR.includes('check')) throw new Error("cassé");\n`),
  );
  const done = await update();
  assert.match(done.error, /.+/);
  assert.equal(done.installed.sha, 'b'.repeat(40));
  assert.match(output, /retour à la précédente/);
  assert.equal(panel.exitCode, null);
});
