import { TEST_DATA_DIR } from './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import archiver from 'archiver';
import { installPack } from '../src/installer.js';
import { pickUpdate, updatePack, recoverUpdates, NEW_CONFIGS_DIR } from '../src/updater.js';
import { snapshot, savePack, forgetPack } from '../src/pack-files.js';
import { listBackups, restoreBackup, backupPath } from '../src/backups.js';
import { getInstance, start } from '../src/process-manager.js';
import { createServer, getServer, updateServer, updateSettings } from '../src/store.js';

async function zip(files) {
  const archive = archiver('zip');
  const out = archive.pipe(new PassThrough());
  for (const [name, content] of Object.entries(files)) archive.append(content, { name });
  archive.finalize();
  return buffer(out);
}
const jar = (id, version) => zip({ 'fabric.mod.json': JSON.stringify({ id, name: id, version }) });
const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');

const PACK = 10;
/** Deux versions d'un pack Fabric : { fileId: { mods: [[projet, id, version, téléchargeable]], overrides } }. */
const VERSIONS = {
  100: {
    mods: [[1, 'alpha', '1'], [2, 'beta', '1'], [3, 'old', '1'], [4, 'manual', '1', false], [5, 'deleted', '1'], [6, 'off', '1']],
    overrides: { 'config/plain.toml': 'v1', 'config/edited.toml': 'v1', 'config/same.toml': 'v1', 'config/gone.toml': 'v1' },
  },
  200: {
    mods: [[1, 'alpha', '2'], [2, 'beta', '1'], [4, 'manual', '2', false], [5, 'deleted', '2'], [6, 'off', '2'], [7, 'fresh', '1'], [8, 'dup', '9']],
    overrides: { 'config/plain.toml': 'v2', 'config/edited.toml': 'v2', 'config/same.toml': 'v1', 'config/added.toml': 'v2' },
  },
};

/** Simule CurseForge, Fabric et les téléchargements. `broken` : nom d'un fichier dont le téléchargement échoue. */
async function fakeSites() {
  const downloads = new Map();
  const infos = new Map();
  for (const [id, v] of Object.entries(VERSIONS)) {
    const files = [];
    for (const [project, modId, version, ok = true] of v.mods) {
      const fileID = project * 1000 + Number(version);
      const fileName = `${modId}-${version}.jar`;
      const body = await jar(modId, version);
      downloads.set(`https://dl/${fileName}`, body);
      infos.set(fileID, {
        id: fileID, modId: project, fileName, gameVersions: ['1.20.1'],
        downloadUrl: ok ? `https://dl/${fileName}` : null, hashes: [{ algo: 1, value: sha1(body) }],
      });
      files.push({ projectID: project, fileID });
    }
    const manifest = { minecraft: { version: '1.20.1', modLoaders: [{ id: `fabric-0.${id}`, primary: true }] }, files, overrides: 'overrides' };
    const body = await zip({
      'manifest.json': JSON.stringify(manifest),
      ...Object.fromEntries(Object.entries(v.overrides).map(([p, c]) => [`overrides/${p}`, c])),
    });
    downloads.set(`https://dl/pack-${id}.zip`, body);
    infos.set(Number(id), { id: Number(id), modId: PACK, fileName: `pack-${id}.zip`, displayName: `Pack ${id}`, downloadUrl: `https://dl/pack-${id}.zip`, gameVersions: ['1.20.1'] });
  }
  const site = { broken: null, requested: [] };
  site.fetch = async (url, init) => {
    const u = String(url);
    site.requested.push(u);
    const json = (data) => new Response(JSON.stringify(data));
    if (u.endsWith('/versions/installer')) return json([{ version: '1', stable: true }]);
    if (u.startsWith('https://meta.fabricmc.net')) return new Response(`loader ${u.split('/')[7]}`);
    if (downloads.has(u)) return site.broken && u.endsWith(site.broken) ? new Response('', { status: 500 }) : new Response(downloads.get(u));
    const one = u.match(/\/mods\/10\/files\/(\d+)$/);
    if (one) return infos.has(Number(one[1])) ? json({ data: infos.get(Number(one[1])) }) : new Response('', { status: 404 });
    if (u.endsWith('/v1/mods/files')) return json({ data: JSON.parse(init.body).fileIds.map((id) => infos.get(id)) });
    if (u.endsWith('/v1/mods')) return json({ data: JSON.parse(init.body).modIds.map((id) => ({ id, classId: 6, name: `Projet ${id}` })) });
    throw new Error(`injoignable : ${u}`);
  };
  return site;
}

/** Serveur installé en version 100, puis modifié comme le ferait un joueur. */
async function installed(t, port, { remember = true } = {}) {
  updateSettings({ curseforgeApiKey: 'test', language: 'fr' });
  const site = await fakeSites();
  t.mock.method(globalThis, 'fetch', site.fetch);
  const s = createServer({ name: `Maj ${port}`, port, pack: { modId: PACK, fileId: 100, name: 'Pack', version: 'Pack 100' } });
  const { result, projects } = await installPack(s, () => {});
  savePack(s.id, 100, await snapshot(s.dir, { projects, missing: result.missingMods }));
  if (!remember) forgetPack(s.id);
  delete result.javaPath;
  updateServer(s.id, { ...result, installed: true });

  const p = (...a) => path.join(s.dir, ...a);
  const write = async (rel, content) => {
    await fsp.mkdir(path.dirname(p(rel)), { recursive: true });
    await fsp.writeFile(p(rel), content);
  };
  await write('world/level.dat', 'monde');
  await write('logs/latest.log', 'journal');
  await write('ops.json', '["moi"]');
  await write('config/edited.toml', 'perso');
  await write('config/same.toml', 'perso');
  await write('config/mine.toml', 'perso');
  await write('mods/manual-1.jar', await jar('manual', '1')); // ajouté à la main comme demandé par le panel
  await write('mods/mine-1.jar', await jar('mine', '1'));
  await write('mods/dup-3.jar', await jar('dup', '3')); // ajouté à la main, puis intégré au pack
  await fsp.rm(p('mods/deleted-1.jar'));
  await fsp.rename(p('mods/off-1.jar'), p('mods/off-1.jar.disabled'));
  return { id: s.id, p, site, read: (rel) => fs.readFileSync(p(rel), 'utf8'), mods: () => fs.readdirSync(p('mods')).sort() };
}

const V1_MODS = ['alpha-1.jar', 'beta-1.jar', 'dup-3.jar', 'manual-1.jar', 'mine-1.jar', 'off-1.jar.disabled', 'old-1.jar'];

/** État complet du dossier du serveur, pour vérifier que rien n'a bougé. */
const tree = (dir) =>
  Object.fromEntries(
    fs.readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.join(e.parentPath ?? e.path, e.name))
      .sort()
      .map((f) => [path.relative(dir, f), sha1(fs.readFileSync(f))]),
  );

for (const remember of [true, false]) {
  test(`mise à jour : mods remplacés, fichiers du joueur gardés (contenu d'origine ${remember ? 'mémorisé' : 'retéléchargé'})`, async (t) => {
    const s = await installed(t, remember ? 26001 : 26002, { remember });
    s.site.requested.length = 0;
    assert.equal(await updatePack(getServer(s.id), { fileId: 200, version: 'Pack 200' }), true, getServer(s.id).updateError);

    assert.deepEqual(s.mods(), ['alpha-2.jar', 'beta-1.jar', 'deleted-2.jar.disabled', 'dup-9.jar', 'fresh-1.jar', 'mine-1.jar', 'off-2.jar.disabled']);
    assert.ok(!s.site.requested.includes('https://dl/beta-1.jar'), 'un mod inchangé n\'est pas retéléchargé');
    assert.equal(s.read('config/plain.toml'), 'v2');
    assert.equal(s.read('config/added.toml'), 'v2');
    assert.equal(s.read('config/edited.toml'), 'perso');
    assert.equal(s.read(`${NEW_CONFIGS_DIR}/config/edited.toml`), 'v2');
    assert.equal(s.read('config/same.toml'), 'perso');
    assert.equal(s.read('config/mine.toml'), 'perso');
    assert.ok(!fs.existsSync(s.p('config/gone.toml')));
    assert.equal(s.read('world/level.dat'), 'monde');
    assert.equal(s.read('ops.json'), '["moi"]');
    assert.equal(s.read('fabric-server-launch.jar'), 'loader 0.200');

    const server = getServer(s.id);
    assert.equal(server.pack.fileId, 200);
    assert.equal(server.loader, 'fabric-0.200');
    assert.equal(server.updating, null);
    assert.deepEqual(server.missingMods.map((m) => m.fileName), ['manual-2.jar']);
    assert.deepEqual(server.lastUpdate.keptMods, ['mine-1.jar']);
    assert.deepEqual(server.lastUpdate.keptConfigs, ['config/edited.toml']);
    assert.equal(getInstance(s.id).status, 'stopped');
    assert.deepEqual(fs.readdirSync(path.join(TEST_DATA_DIR, 'tmp')), []);

    // Retour en arrière : tout le serveur, et le monde joué depuis est mis de côté
    await fsp.writeFile(s.p('world/level.dat'), 'monde v2');
    await restoreBackup(server, server.lastUpdate.backup);
    assert.deepEqual(s.mods(), V1_MODS);
    assert.equal(s.read('config/plain.toml'), 'v1');
    assert.equal(s.read('world/level.dat'), 'monde');
    assert.equal(s.read('world.before-restore/level.dat'), 'monde v2');
    assert.equal(s.read('logs/latest.log'), 'journal');
    assert.equal(s.read('fabric-server-launch.jar'), 'loader 0.100');
    const back = getServer(s.id);
    assert.equal(back.pack.fileId, 100);
    assert.equal(back.loader, 'fabric-0.100');
    assert.equal(back.lastUpdate, null);

    // Et la mise à jour fonctionne de nouveau ensuite
    assert.equal(await updatePack(getServer(s.id), { fileId: 200, version: 'Pack 200' }), true);
    assert.ok(s.mods().includes('alpha-2.jar') && !s.mods().includes('alpha-1.jar'));
  });
}

test('mise à jour : un téléchargement raté ne change rien au serveur', async (t) => {
  const s = await installed(t, 26003);
  const before = tree(s.p());
  s.site.broken = 'alpha-2.jar';
  assert.equal(await updatePack(getServer(s.id), { fileId: 200, version: 'Pack 200' }), false);
  assert.deepEqual(tree(s.p()), before);
  const server = getServer(s.id);
  assert.match(server.updateError, /Projet 1/);
  assert.equal(server.pack.fileId, 100);
  assert.equal(getInstance(s.id).status, 'stopped');
});

test('mise à jour : une erreur pendant l\'échange remet tout en place', async (t) => {
  const s = await installed(t, 26004);
  const before = tree(s.p());
  const rename = fsp.rename;
  t.mock.method(fsp, 'rename', async (from, to) => {
    if (String(to).endsWith('fresh-1.jar') && String(to).startsWith(s.p())) throw new Error('disque plein');
    return rename(from, to);
  });
  assert.equal(await updatePack(getServer(s.id), { fileId: 200, version: 'Pack 200' }), false);
  assert.match(getServer(s.id).updateError, /disque plein/);
  assert.deepEqual(tree(s.p()), before);
});

test('mise à jour interrompue (panel fermé) : serveur bloqué, puis restauré au démarrage du panel', async (t) => {
  const s = await installed(t, 26005);
  await updatePack(getServer(s.id), { fileId: 200, version: 'Pack 200' });
  const { backup } = getServer(s.id).lastUpdate;
  updateServer(s.id, { updating: backup });
  await fsp.rm(s.p('mods/beta-1.jar'));
  assert.throws(() => start(getServer(s.id)), { code: 'update_blocked' });
  await recoverUpdates();
  assert.deepEqual(s.mods(), V1_MODS);
  const server = getServer(s.id);
  assert.equal(server.pack.fileId, 100);
  assert.equal(server.updating, null);
  assert.ok(server.updateError);
});

test('sauvegardes complètes : seules les 3 dernières sont gardées', async (t) => {
  const s = await installed(t, 26006);
  const dir = path.dirname(backupPath(s.id, 'update-x.zip'));
  await fsp.mkdir(dir, { recursive: true });
  for (const n of [1, 2, 3, 4]) {
    for (const ext of ['zip', 'json']) await fsp.writeFile(path.join(dir, `update-2020-0${n}.${ext}`), '');
    await fsp.utimes(path.join(dir, `update-2020-0${n}.zip`), n, n);
  }
  await updatePack(getServer(s.id), { fileId: 200, version: 'Pack 200' });
  const names = (await listBackups(s.id)).map((b) => b.name);
  assert.deepEqual(names.slice(1), ['update-2020-04.zip', 'update-2020-03.zip']);
  assert.equal(fs.readdirSync(dir).length, 6);
});

test('version proposée : même Minecraft d\'abord, jamais une bêta pour une version stable', () => {
  const f = (id, mc, releaseType = 1) => ({ id, gameVersions: [mc, 'Forge'], releaseType });
  const files = [f(5, '1.21.1'), f(4, '1.20.1', 2), f(3, '1.20.1'), f(2, '1.20.1'), f(1, '1.20.1', 2)];
  assert.equal(pickUpdate(files, { fileId: 2, mcVersion: '1.20.1' }).id, 3);
  assert.equal(pickUpdate(files, { fileId: 3, mcVersion: '1.20.1' }).id, 5);
  assert.equal(pickUpdate(files, { fileId: 1, mcVersion: '1.20.1' }).id, 4, 'une bêta installée peut passer à une bêta');
  assert.equal(pickUpdate(files, { fileId: 5, mcVersion: '1.21.1' }), null);
});
