import { tempDir } from './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import { listVersions, checkSoftware, installSoftware, safePaperVersions, pickPaperBuild, safetyArgs } from '../src/software.js';
import { createBackup, restoreBackup } from '../src/backups.js';
import { listMods, setModEnabled } from '../src/mods.js';
import { parseTps, tpsCommand } from '../src/stats.js';
import { BACKUPS_DIR, createServer } from '../src/store.js';
import { readProperties } from '../src/util.js';
import { allowed } from '../src/users.js';

const JAR = Buffer.from('contenu du serveur');
const hash = (algo) => crypto.createHash(algo).update(JAR).digest('hex');
const build = (id, channel, sha256 = hash('sha256')) => ({ id, channel, downloads: { 'server:default': { url: `https://dl/paper-${id}.jar`, checksums: { sha256 } } } });

/** Simule les sites officiels : chaque clé est un morceau d'adresse, du plus précis au plus général. */
const sites = (routes) => async (url) => {
  const key = Object.keys(routes).find((k) => String(url).includes(k));
  if (!key) return new Response('', { status: 404 });
  return Buffer.isBuffer(routes[key]) ? new Response(routes[key]) : Response.json(routes[key]);
};
const MOJANG = {
  version_manifest: { versions: [{ id: '26.2-snapshot-1', type: 'snapshot' }, { id: '1.21.11', type: 'release', url: 'https://meta/1.21.11.json' }, { id: '1.12', type: 'release' }, { id: '1.8.9', type: 'release' }] },
  'meta/1.21.11': { downloads: { server: { url: 'https://dl/vanilla.jar', sha1: hash('sha1') } } },
  'dl/vanilla.jar': JAR,
};
const PAPER = {
  'versions/26.2/builds': [build(3, 'ALPHA')],
  'versions/1.21.11/builds': [build(7, 'BETA'), build(6, 'STABLE'), build(5, 'STABLE')],
  'projects/paper': { versions: { 26.2: ['26.2', '26.2-rc-1'], 1.21: ['1.21.11', '1.21.10'], 1.16: ['1.16.5', '1.16.4'] } },
  'dl/paper-': JAR,
};

test('versions proposées : ni snapshot, ni version touchée par Log4Shell sans protection', async (t) => {
  t.mock.method(globalThis, 'fetch', sites({ ...MOJANG, ...PAPER }));
  assert.deepEqual(await listVersions('vanilla'), [{ id: '1.21.11' }, { id: '1.12' }]);
  assert.deepEqual(await listVersions('paper'), [{ id: '26.2', experimental: true }, { id: '1.21.11' }, { id: '1.21.10' }, { id: '1.16.5' }]);
  await assert.rejects(listVersions('constructor'), (e) => e.code === 'software_unknown');
  await assert.rejects(checkSoftware({ type: 'vanilla', version: '../../x' }), (e) => e.code === 'software_version_unknown');
  assert.deepEqual(await checkSoftware({ type: 'vanilla', version: '1.12', autre: 1 }), { type: 'vanilla', version: '1.12' });
});

test('Paper : dernière version de chaque ancienne branche, build stable en priorité', () => {
  assert.deepEqual(safePaperVersions(['1.18.1', '1.18', '1.17.1', '1.17', '1.12.2', '1.12', '1.8.8', '1.7.10']), ['1.18.1', '1.17.1', '1.12.2', '1.8.8']);
  assert.equal(pickPaperBuild([build(1, 'STABLE'), build(2, 'ALPHA')]).id, 1);
  assert.equal(pickPaperBuild([build(1, 'ALPHA'), build(2, 'ALPHA')]).id, 2);
  assert.equal(pickPaperBuild([]), null);
});

test('installation : jar vérifié, EULA et port écrits', async (t) => {
  t.mock.method(globalThis, 'fetch', sites({ ...MOJANG, ...PAPER }));
  for (const [type, loader] of [['vanilla', 'vanilla'], ['paper', 'paper-6']]) {
    const s = createServer({ name: `Essai ${type}`, port: 25570, software: { type, version: '1.21.11' } });
    const result = await installSoftware(s, () => {});
    assert.equal(result.loader, loader);
    assert.equal(result.mcVersion, '1.21.11');
    assert.deepEqual(fs.readFileSync(path.join(s.dir, 'server.jar')), JAR);
    assert.match(fs.readFileSync(path.join(s.dir, 'eula.txt'), 'utf8'), /eula=true/);
    assert.equal(readProperties(path.join(s.dir, 'server.properties'))['server-port'], '25570');
  }
});

test('installation : un jar corrompu est refusé et supprimé', async (t) => {
  t.mock.method(globalThis, 'fetch', sites({ ...PAPER, 'versions/1.21.11/builds': [build(6, 'STABLE', 'mauvais')] }));
  const s = createServer({ name: 'Corrompu', port: 25571, software: { type: 'paper', version: '1.21.11' } });
  await assert.rejects(installSoftware(s, () => {}), (e) => e.code === 'software_checksum');
  assert.equal(fs.existsSync(path.join(s.dir, 'server.jar')), false);
});

test('Log4Shell : protection ajoutée aux anciens serveurs Vanilla seulement', () => {
  const dir = tempDir();
  const args = (type, mcVersion) => safetyArgs({ dir, mcVersion, software: type && { type } });
  assert.deepEqual(args('vanilla', '1.21.11'), []);
  assert.deepEqual(args('vanilla', '26.1'), []);
  assert.deepEqual(args('vanilla', '1.18'), ['-Dlog4j2.formatMsgNoLookups=true']);
  assert.deepEqual(args('vanilla', '1.16.5'), ['-Dlog4j.configurationFile=log4j2-panel.xml']);
  assert.ok(fs.existsSync(path.join(dir, 'log4j2-panel.xml')));
  assert.deepEqual(args('paper', '1.16.5'), []);
  assert.deepEqual(args(null, '1.16.5'), []);
});

test('sauvegarde Paper : le Nether et l’End sont sauvegardés et restaurés avec le monde', async () => {
  const s = createServer({ name: 'Dimensions', port: 25572, software: { type: 'paper', version: '1.21.11' } });
  const dirs = ['world', 'world_nether', 'world_the_end'];
  const write = (text) => dirs.forEach((d) => {
    fs.mkdirSync(path.join(s.dir, d), { recursive: true });
    fs.writeFileSync(path.join(s.dir, d, 'level.dat'), `${text} ${d}`);
  });
  write('avant');
  const name = await createBackup(s);
  write('après');
  await restoreBackup(s, name);
  for (const d of dirs) {
    assert.equal(fs.readFileSync(path.join(s.dir, d, 'level.dat'), 'utf8'), `avant ${d}`);
    assert.equal(fs.readFileSync(path.join(s.dir, `${d}.before-restore`, 'level.dat'), 'utf8'), `après ${d}`);
  }
});

test('sauvegarde : un fichier supprimé pendant la copie ne la bloque pas', { timeout: 20_000 }, async () => {
  const s = createServer({ name: 'Mouvant', port: 25574 });
  const world = path.join(s.dir, 'world');
  fs.mkdirSync(world, { recursive: true });
  const files = Array.from({ length: 200 }, (_, i) => path.join(world, `f${i}`));
  for (const f of files) fs.writeFileSync(f, Buffer.alloc(50_000, 1));
  const part = path.join(BACKUPS_DIR, s.id);
  fs.mkdirSync(part, { recursive: true });
  const watcher = fs.watch(part, () => {
    watcher.close();
    for (const f of files.slice(100)) fs.rmSync(f);
  });
  const name = await createBackup(s);
  await restoreBackup(s, name);
  assert.equal(fs.readdirSync(world).length, 100);
});

test('plugins : lus dans le dossier plugins, avec les informations de plugin.yml', async () => {
  const s = createServer({ name: 'Plugins', port: 25573, software: { type: 'paper', version: '1.21.11' } });
  fs.mkdirSync(path.join(s.dir, 'plugins'));
  const zip = archiver('zip');
  zip.append("name: EssentialsX\nmain: a.B\nversion: '2.21.0' # build\ndescription: \"Commandes: de base\"\ncommands:\n  spawn:\n    description: non\n", { name: 'plugin.yml' });
  const out = fs.createWriteStream(path.join(s.dir, 'plugins', 'ess.jar'));
  zip.pipe(out);
  zip.finalize();
  await new Promise((r) => out.on('close', r));
  const [p] = await listMods(s);
  assert.deepEqual([p.name, p.version, p.description], ['EssentialsX', '2.21.0', 'Commandes: de base']);
  await setModEnabled(s, 'ess.jar', false);
  assert.ok(fs.existsSync(path.join(s.dir, 'plugins', 'ess.jar.disabled')));
});

test('TPS de Paper avant 1.20.3, et droit de créer un serveur', () => {
  assert.equal(tpsCommand({ loader: 'paper-388', mcVersion: '1.16.5' }), 'tps');
  assert.equal(tpsCommand({ loader: 'paper-6', mcVersion: '1.21.11' }), 'tick query');
  assert.equal(tpsCommand({ loader: 'vanilla', mcVersion: '1.16.5' }), null);
  assert.deepEqual(parseTps(['[12:00:00 INFO]: TPS from last 1m, 5m, 15m: *20.0, 19.5, 18.2']), { tps: 20, mspt: null });
  const user = (permissions) => ({ role: 'member', permissions, servers: '*' });
  assert.equal(allowed(user(['create']), 'GET', '/api/software/paper/versions'), true);
  assert.equal(allowed(user(['mods']), 'GET', '/api/software/paper/versions'), false);
});
