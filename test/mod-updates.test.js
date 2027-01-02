import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import { pickNewer } from '../src/modrinth.js';
import { listUpdates, planUpdate, updateMods, rollbackMods, publicLastUpdate } from '../src/mod-updates.js';
import { createBackup, listBackups, restoreBackup } from '../src/backups.js';
import { savePack } from '../src/pack-files.js';
import { createServer } from '../src/store.js';
import { allowed } from '../src/users.js';

async function jar(id, v) {
  const zip = archiver('zip');
  zip.append(JSON.stringify({ id, name: id, version: v }), { name: 'fabric.mod.json' });
  zip.append(`name: ${id}\nversion: ${v}\nmain: a.B`, { name: 'plugin.yml' });
  zip.finalize();
  return Buffer.concat(await zip.toArray());
}
const hash = (algo, buf) => crypto.createHash(algo).update(buf).digest('hex');
const code = (c) => (e) => e.code === c;

/** Faux Modrinth : { projet: [{ n, jar, deps, type, bad }] }, de la plus ancienne version à la plus récente. */
function modrinth(projects) {
  const view = (pid, i) => {
    const v = projects[pid][i];
    return {
      id: `${pid}-${i}`, project_id: pid, version_number: v.n, version_type: v.type || 'release', date_published: `2026-01-0${i + 1}`,
      game_versions: ['1.21.11'], loaders: ['fabric', 'paper'], dependencies: (v.deps || []).map((d) => ({ project_id: d, dependency_type: 'required' })),
      files: [{ filename: `${pid}-${v.n}.jar`, url: `https://cdn/${pid}/${i}`, size: 1, primary: true, hashes: { sha512: v.bad ? 'non' : hash('sha512', v.jar) } }],
    };
  };
  return async (input, init) => {
    const u = new URL(input);
    const parts = u.pathname.split('/').slice(1);
    if (u.host === 'cdn') return new Response(projects[parts[0]][parts[1]].jar);
    const [, kind, id, sub] = parts;
    if (kind === 'version_files') {
      const { hashes } = JSON.parse(init.body);
      const out = {};
      for (const [pid, list] of Object.entries(projects)) list.forEach((v, i) => hashes.includes(hash('sha1', v.jar)) && (out[hash('sha1', v.jar)] = view(pid, i)));
      return Response.json(out);
    }
    if (kind === 'version') return Response.json(view(...id.split('-')));
    if (sub) return Response.json(projects[id].map((_, i) => view(id, i)));
    return Response.json({ id, slug: id.toLowerCase(), title: `Titre ${id}` });
  };
}

let port = 25800;
function server(type = 'fabric') {
  const s = Object.assign(createServer({ name: `Maj ${type}`, port: port++, software: { type, version: '1.21.11' } }), { mcVersion: '1.21.11', installed: true });
  const dir = path.join(s.dir, type === 'paper' ? 'plugins' : 'mods');
  fs.mkdirSync(dir);
  fs.mkdirSync(path.join(s.dir, 'world'));
  fs.writeFileSync(path.join(s.dir, 'world', 'level.dat'), 'monde');
  return { s, dir, put: (name, data) => fs.writeFileSync(path.join(dir, name), data), ls: () => fs.readdirSync(dir).sort() };
}

test('nouvelle version : plus récente et au moins aussi stable', () => {
  const v = (version_number, version_type, date_published) => ({ version_number, version_type, date_published, files: [{ filename: 'a.jar' }] });
  const list = [v('1', 'release', '2026-01-01'), v('2', 'release', '2026-02-01'), v('3b', 'beta', '2026-03-01')];
  assert.equal(pickNewer(list, { type: 'release', date: '2026-01-01', number: '1' }).version_number, '2');
  assert.equal(pickNewer(list, { type: 'beta', date: '2026-01-15', number: 'x' }).version_number, '3b');
  assert.equal(pickNewer(list, { type: 'release', date: '2026-02-01', number: '2' }), null);
});

test('mise à jour : bibliothèque et dépendance suivent, état désactivé gardé, puis retour en arrière', async (t) => {
  const A = [{ n: '1', jar: await jar('a', '1') }, { n: '2', jar: await jar('a', '2'), deps: ['LIB', 'NEW'] }];
  const LIB = [{ n: '1', jar: await jar('lib', '1') }, { n: '2', jar: await jar('lib', '2') }];
  const OFF = [{ n: '1', jar: await jar('off', '1') }, { n: '2', jar: await jar('off', '2') }];
  t.mock.method(globalThis, 'fetch', modrinth({ A, LIB, OFF, NEW: [{ n: '1', jar: await jar('new', '1') }] }));
  const { s, dir, put, ls } = server();
  put('a.jar', A[0].jar);
  put('lib.jar', LIB[0].jar);
  put('off.jar.disabled', OFF[0].jar);
  put('perso.jar', await jar('perso', '1'));

  const found = await listUpdates(s);
  assert.deepEqual(found.updates.map((u) => [u.name, u.from, u.to]).sort(), [['a', '1', '2'], ['lib', '1', '2'], ['off', '1', '2']]);
  assert.deepEqual(found.unknown, ['perso']);
  assert.deepEqual((await planUpdate(s, 'a.jar')).files.map((f) => [f.name, f.from]), [['a', '1'], ['lib', '1'], ['Titre NEW', undefined]]);
  await assert.rejects(planUpdate(s, 'perso.jar'), code('mod_no_update'));

  const r = await updateMods(s);
  assert.deepEqual(r.added, ['Titre NEW']);
  assert.deepEqual(ls(), ['A-2.jar', 'LIB-2.jar', 'NEW-1.jar', 'OFF-2.jar.disabled', 'perso.jar']);
  assert.deepEqual((await listBackups(s.id)).map((b) => b.beforeMods), [true]);
  assert.equal((await listUpdates(s)).updates.length, 0);
  assert.equal(publicLastUpdate(s).items.length, 3);

  fs.rmSync(path.join(dir, 'LIB-2.jar')); // supprimé à la main : ne revient pas
  assert.deepEqual((await rollbackMods(s)).sort(), ['a', 'off']);
  assert.deepEqual(ls(), ['NEW-1.jar', 'a.jar', 'off.jar.disabled', 'perso.jar']);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'a.jar')), A[0].jar);
  await assert.rejects(rollbackMods(s), code('mod_no_rollback'));
});

test('mise à jour ratée : rien ne change', async (t) => {
  const B = [{ n: '1', jar: await jar('b', '1') }, { n: '2', jar: await jar('b', '2'), bad: true }];
  const C = [{ n: '1', jar: await jar('c', '1') }, { n: '2', jar: await jar('deja', '2') }];
  t.mock.method(globalThis, 'fetch', modrinth({ B, C }));
  const { s, put, ls } = server();
  put('b.jar', B[0].jar);
  await assert.rejects(updateMods(s), code('software_checksum'));
  assert.deepEqual(ls(), ['b.jar']);
  fs.rmSync(path.join(s.dir, 'mods', 'b.jar'));
  put('c.jar', C[0].jar);
  put('deja.jar', await jar('deja', '1')); // la nouvelle version entre en conflit avec un mod présent
  await assert.rejects(updateMods(s), code('mod_already'));
  assert.deepEqual(ls(), ['c.jar', 'deja.jar']);
  assert.equal(s.lastModUpdate, undefined);
});

test('modpack : seuls les mods ajoutés par l’utilisateur sont suivis', async (t) => {
  const D = [{ n: '1', jar: await jar('d', '1') }, { n: '2', jar: await jar('d', '2') }];
  const E = [{ n: '1', jar: await jar('e', '1') }, { n: '2', jar: await jar('e', '2') }];
  t.mock.method(globalThis, 'fetch', modrinth({ D, E }));
  const { s, put } = server();
  Object.assign(s, { software: null, loader: 'fabric-0.18', pack: { modId: 1, fileId: 7 } });
  put('d.jar', D[0].jar);
  put('e.jar', E[0].jar);
  assert.equal((await listUpdates(s)).tracked, 0);
  savePack(s.id, 7, { files: {}, mods: [{ file: 'd.jar', modId: 'd' }] });
  assert.deepEqual((await listUpdates(s)).updates.map((u) => u.name), ['e']);
});

test('sauvegarde Paper : plugins et données inclus, restaurés ou non au choix', async () => {
  const { s, dir, put, ls } = server('paper');
  const data = path.join(dir, 'Perms');
  const write = (txt) => {
    fs.writeFileSync(path.join(data, 'db.yml'), txt);
    fs.writeFileSync(path.join(s.dir, 'world', 'level.dat'), txt);
  };
  const read = () => [fs.readFileSync(path.join(s.dir, 'world', 'level.dat'), 'utf8'), fs.readFileSync(path.join(data, 'db.yml'), 'utf8')];
  fs.mkdirSync(data);
  fs.mkdirSync(path.join(dir, '.paper-remapped'));
  put('.paper-remapped/x.jar', 'x');
  fs.mkdirSync(path.join(dir, 'dynmap/web/tiles'), { recursive: true });
  put('dynmap/web/tiles/1.png', 'carte');
  write('avant');
  const name = await createBackup(s);
  assert.match(name, /-plugins\.zip$/);
  assert.equal((await listBackups(s.id))[0].plugins, true);

  write('après');
  await restoreBackup(s, name, { plugins: false });
  assert.deepEqual(read(), ['avant', 'après']);
  await restoreBackup(s, name);
  assert.deepEqual(read(), ['avant', 'avant']);
  assert.deepEqual(ls(), ['Perms', 'dynmap']);
  assert.ok(fs.existsSync(path.join(dir, 'dynmap/web/tiles/1.png')), 'cartes non sauvegardées mais gardées');
  assert.equal(fs.readFileSync(path.join(s.dir, 'plugins.before-restore/Perms/db.yml'), 'utf8'), 'après');
  assert.equal(fs.existsSync(path.join(s.dir, 'panel-skipped.json')), false);
});

test('droits : mettre à jour demande le droit « mods »', () => {
  for (const [m, p] of [['GET', 'updates'], ['GET', 'update-plan'], ['POST', 'update'], ['POST', 'rollback']]) {
    assert.equal(allowed({ role: 'manager', permissions: [], servers: '*' }, m, `/api/servers/x/mods/${p}`), false);
    assert.equal(allowed({ role: 'manager', permissions: ['mods'], servers: '*' }, m, `/api/servers/x/mods/${p}`), true);
  }
});
