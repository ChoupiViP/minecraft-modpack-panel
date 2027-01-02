import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import { modTarget, searchCatalog, planInstall, publicPlan, installProject } from '../src/catalog.js';
import { pickVersion } from '../src/modrinth.js';
import { pickModFile } from '../src/curseforge.js';
import { serverJava } from '../src/java.js';
import { createServer, updateSettings } from '../src/store.js';
import { allowed } from '../src/users.js';

async function jar(files) {
  const zip = archiver('zip');
  for (const [name, text] of Object.entries(files)) zip.append(text, { name });
  zip.finalize();
  return Buffer.concat(await zip.toArray());
}
const fabricJar = (id, name) => jar({ 'fabric.mod.json': JSON.stringify({ id, name, version: '1' }) });
const hash = (algo, buf) => crypto.createHash(algo).update(buf).digest('hex');

/** Faux Modrinth : `mods` = { id: { slug, title, jar, deps, ... } }. */
function fakeModrinth(mods, { hits = [] } = {}) {
  const calls = [];
  const version = (id, m) => ({
    id: `v-${id}`, project_id: id, version_number: '1.0', version_type: 'release', date_published: '2026-01-01',
    game_versions: ['1.21.11'], loaders: m.loaders || ['fabric'], dependencies: m.deps || [],
    files: [{ filename: m.file || `${m.slug}.jar`, url: `https://cdn/${id}`, size: m.jar.length, primary: true, hashes: { sha512: m.sha512 || hash('sha512', m.jar) } }],
  });
  const fetch = async (input, init) => {
    const url = new URL(input);
    calls.push(url);
    const [, , kind, id, sub] = url.pathname.split('/');
    if (url.host === 'cdn') return new Response(mods[url.pathname.slice(1)].jar);
    if (kind === 'search') return Response.json({ hits, total_hits: 50 });
    if (kind === 'version_files') {
      const { hashes } = JSON.parse(init.body);
      const found = Object.entries(mods).filter(([, m]) => hashes.includes(hash('sha1', m.jar)));
      return Response.json(Object.fromEntries(found.map(([pid, m]) => [hash('sha1', m.jar), version(pid, m)])));
    }
    if (kind === 'projects') return Response.json([]);
    if (kind === 'version') return Response.json(version(id.slice(2), mods[id.slice(2)]));
    if (!mods[id]) return new Response('', { status: 404 });
    if (sub) return Response.json(mods[id].noVersion ? [] : [version(id, mods[id])]);
    return Response.json({ id, slug: mods[id].slug, title: mods[id].title, client_side: mods[id].client || 'optional' });
  };
  return { fetch, calls };
}

let port = 25700;
function server(type = 'fabric') {
  const s = createServer({ name: `Catalogue ${type}`, port: port++, software: { type, version: '1.21.11' } });
  return Object.assign(s, { mcVersion: '1.21.11', installed: true });
}
const files = (s, dir = 'mods') => (fs.existsSync(path.join(s.dir, dir)) ? fs.readdirSync(path.join(s.dir, dir)).sort() : []);
const need = (project_id, extra) => ({ project_id, version_id: null, dependency_type: 'required', ...extra });
const code = (c) => (e) => e.code === c;

test('type de serveur : loaders acceptés', () => {
  assert.deepEqual(modTarget({ loader: 'neoforge-21.1.5', mcVersion: '1.21.1' }), { plugins: false, loaders: ['neoforge'], mc: '1.21.1' });
  assert.deepEqual(modTarget({ loader: 'neoforge-47.1.5', mcVersion: '1.20.1' }).loaders, ['neoforge', 'forge']);
  assert.deepEqual(modTarget({ software: { type: 'paper' }, loader: 'paper-6', mcVersion: '1.21.11' }), { plugins: true, loaders: ['paper', 'spigot', 'bukkit'], mc: '1.21.11' });
  assert.throws(() => modTarget({ software: { type: 'vanilla' }, loader: 'vanilla', mcVersion: '1.21.11' }), code('mods_unsupported'));
  assert.throws(() => modTarget({ loader: 'forge-1' }), code('mods_unsupported'));
});

test('version choisie : la plus récente stable, sinon la plus récente', () => {
  const v = (id, version_type, date_published, filename = 'a.jar') => ({ id, version_type, date_published, files: [{ filename }] });
  assert.equal(pickVersion([v(1, 'release', '2026-01-01'), v(2, 'beta', '2026-02-01'), v(3, 'release', '2026-03-01', 'a.zip')]).id, 1);
  assert.equal(pickVersion([v(1, 'alpha', '2026-01-01'), v(2, 'beta', '2026-02-01')]).id, 2);
  assert.equal(pickVersion([]), null);
  const f = (fileId, gameVersion, modLoader, releaseType = 1) => ({ fileId, gameVersion, modLoader, releaseType });
  const list = [f(1, '1.20.1', 1), f(2, '1.20.1', 1, 2), f(3, '1.20.1', 4), f(4, '1.19', 1)];
  assert.equal(pickModFile(list, { mc: '1.20.1', loaders: ['forge'] }).fileId, 1);
  assert.equal(pickModFile(list, { mc: '1.20.1', loaders: ['neoforge'] }), null);
  assert.equal(pickModFile([f(5, '1.12.2', null)], { mc: '1.12.2', loaders: ['forge'] }).fileId, 5);
});

test('recherche Modrinth : filtrée pour le serveur, mods déjà installés repérés', async (t) => {
  const mods = { AAAAAAAA: { slug: 'lithium', title: 'Lithium', jar: await fabricJar('lithium', 'Autre nom') } };
  const hit = (project_id, slug, title) => ({ project_id, slug, title, description: '', downloads: 1, author: 'x' });
  const api = fakeModrinth(mods, { hits: [hit('AAAAAAAA', 'lithium-x', 'Lithium X'), hit('BBBBBBBB', 'krypton', 'Krypton')] });
  t.mock.method(globalThis, 'fetch', api.fetch);
  const s = server();
  fs.mkdirSync(path.join(s.dir, 'mods'));
  fs.writeFileSync(path.join(s.dir, 'mods', 'l.jar'), mods.AAAAAAAA.jar);
  const r = await searchCatalog(s, { source: 'modrinth', query: 'a&b', offset: 20 });
  assert.deepEqual(r.results.map((x) => [x.name, x.installed]), [['Lithium X', true], ['Krypton', false]]);
  assert.equal(r.more, true);
  const url = api.calls.find((u) => u.pathname.endsWith('/search'));
  assert.equal(url.searchParams.get('query'), 'a&b');
  assert.deepEqual(JSON.parse(url.searchParams.get('facets')), [['categories:fabric'], ['versions:1.21.11'], ['server_side!=unsupported'], ['project_type:mod']]);
});

test('installation avec dépendances : en chaîne, une seule fois, et réactivées si désactivées', async (t) => {
  const mods = {
    AAAAAAAA: { slug: 'principal', title: 'Principal', client: 'required', jar: await fabricJar('principal', 'Principal'), deps: [need('BBBBBBBB'), need('CCCCCCCC'), need(null, { version_id: 'v-DDDDDDDD' }), need('EEEEEEEE'), need('FFFFFFFF'), need(null, { file_name: 'Externe' })] },
    BBBBBBBB: { slug: 'lib-b', title: 'Lib B', jar: await fabricJar('libb', 'Lib B'), deps: [need('CCCCCCCC'), need('AAAAAAAA')] },
    CCCCCCCC: { slug: 'lib-c', title: 'Lib C', jar: await fabricJar('libc', 'Lib C') },
    DDDDDDDD: { slug: 'lib-d', title: 'Lib D', jar: await fabricJar('libd', 'Lib D') },
    EEEEEEEE: { slug: 'lib-e', title: 'Lib E', jar: await fabricJar('libe', 'Lib E'), noVersion: true },
  };
  t.mock.method(globalThis, 'fetch', fakeModrinth(mods).fetch);
  const s = server();
  fs.mkdirSync(path.join(s.dir, 'mods'));
  fs.writeFileSync(path.join(s.dir, 'mods', 'c.jar.disabled'), mods.CCCCCCCC.jar);
  const want = { source: 'modrinth', project: 'AAAAAAAA' };
  const plan = publicPlan(await planInstall(s, want));
  assert.deepEqual(plan.files.map((f) => f.name), ['Principal', 'Lib B', 'Lib D']);
  assert.deepEqual(plan.files.map((f) => f.forPlayers), [true, false, false]);
  assert.deepEqual(plan.enable, ['Lib C']);
  assert.deepEqual(plan.missing.map((m) => m.name).sort(), ['Externe', 'FFFFFFFF', 'Lib E']);
  assert.deepEqual(files(s), ['c.jar.disabled']);

  assert.deepEqual((await installProject(s, want)).added, ['Principal', 'Lib B', 'Lib D']);
  assert.deepEqual(files(s), ['c.jar', 'lib-b.jar', 'lib-d.jar', 'principal.jar']);
  await assert.rejects(installProject(s, want), code('mod_already'));
});

test('installation refusée : fichier corrompu, nom dangereux, doublon ; le dossier ne change pas', async (t) => {
  const mods = {
    AAAAAAAA: { slug: 'a', title: 'A', jar: await fabricJar('a', 'A'), sha512: 'mauvais' },
    BBBBBBBB: { slug: 'b', title: 'B', jar: await fabricJar('b', 'B'), file: '../../b.jar' },
    CCCCCCCC: { slug: 'c', title: 'C', jar: await fabricJar('c', 'C'), deps: [need('BBBBBBBB')] },
    DDDDDDDD: { slug: 'd', title: 'D', jar: await fabricJar('deja', 'D') },
    EEEEEEEE: { slug: 'e', title: 'E', jar: await fabricJar('e', 'E'), noVersion: true },
  };
  t.mock.method(globalThis, 'fetch', fakeModrinth(mods).fetch);
  const s = server();
  fs.mkdirSync(path.join(s.dir, 'mods'));
  fs.writeFileSync(path.join(s.dir, 'mods', 'vieux.jar'), await fabricJar('deja', 'Vieux nom'));
  const install = (project, source = 'modrinth') => installProject(s, { source, project });
  await assert.rejects(install('AAAAAAAA'), code('software_checksum'));
  await assert.rejects(install('BBBBBBBB'), code('mod_invalid_name'));
  await assert.rejects(install('CCCCCCCC'), code('mod_invalid_name'));
  await assert.rejects(install('DDDDDDDD'), code('mod_already'));
  await assert.rejects(install('EEEEEEEE'), code('mod_no_version'));
  await assert.rejects(install('ZZZZZZZZ'), code('mod_project_not_found'));
  await assert.rejects(install('../search'), code('mod_project_not_found'));
  await assert.rejects(install('1', 'constructor'), code('mod_source_unknown'));
  assert.deepEqual(files(s), ['vieux.jar']);
});

test('Paper : plugin installé dans le dossier plugins, CurseForge non proposé', async (t) => {
  const mods = { AAAAAAAA: { slug: 'perms', title: 'Perms', loaders: ['bukkit'], client: 'required', jar: await jar({ 'plugin.yml': 'name: Perms\nversion: 1' }) } };
  t.mock.method(globalThis, 'fetch', fakeModrinth(mods).fetch);
  const s = server('paper');
  assert.equal(publicPlan(await planInstall(s, { source: 'modrinth', project: 'AAAAAAAA' })).files[0].forPlayers, false);
  await installProject(s, { source: 'modrinth', project: 'AAAAAAAA' });
  assert.deepEqual(files(s, 'plugins'), ['perms.jar']);
  await assert.rejects(searchCatalog(s, { source: 'curseforge', query: '', offset: 0 }), code('mod_source_unknown'));
});

test('plugin compilé pour un Java plus récent : Java du serveur relevé, refusé si le serveur ne peut pas suivre', async (t) => {
  const cls = Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 69]);
  const mods = {
    AAAAAAAA: { slug: 'we', title: 'WE', loaders: ['bukkit'], jar: await jar({ 'plugin.yml': 'name: WE\nmain: a.b.Main', 'a/b/Main.class': cls }) },
    BBBBBBBB: { slug: 'fab', title: 'Fab', jar: await jar({ 'fabric.mod.json': JSON.stringify({ id: 'fab', depends: { java: '>=25' } }) }) },
  };
  t.mock.method(globalThis, 'fetch', fakeModrinth(mods).fetch);
  const s = server('paper');
  assert.equal(serverJava(s), 21);
  assert.deepEqual(await installProject(s, { source: 'modrinth', project: 'AAAAAAAA' }), { added: ['WE'], java: 25 });
  assert.equal(serverJava(s), 25);
  const pack = Object.assign(server(), { software: null, loader: 'fabric-0.18', pack: { modId: 1, fileId: 1 } });
  await assert.rejects(installProject(pack, { source: 'modrinth', project: 'BBBBBBBB' }), code('mod_needs_java'));
  assert.deepEqual(files(pack), []);
});

test('CurseForge : dépendance bloquée signalée, clé sans recherche acceptée', async (t) => {
  updateSettings({ curseforgeApiKey: 'cle' });
  const main = await fabricJar('cf', 'CF');
  const mod = (id, name, fileId) => ({ id, name, slug: name.toLowerCase(), classId: 6, links: { websiteUrl: `https://cf/${id}` }, latestFilesIndexes: [{ fileId, gameVersion: '1.21.11', modLoader: 4, releaseType: 1 }] });
  const file = (id, extra) => ({ id, displayName: `v${id}`, fileName: `f${id}.jar`, fileLength: 1, gameVersions: ['Fabric'], hashes: [{ algo: 1, value: hash('sha1', main) }], ...extra });
  const data = {
    '/v1/mods/1111': mod(1111, 'Main', 10), '/v1/mods/1111/files/10': file(10, { downloadUrl: 'https://cdn/10', dependencies: [{ modId: 2222, relationType: 3 }, { modId: 3333, relationType: 2 }] }),
    '/v1/mods/2222': mod(2222, 'Dep', 20), '/v1/mods/2222/files/20': file(20, { downloadUrl: null }),
    '/v1/mods/4444': mod(4444, 'Zoom', 40), '/v1/mods/4444/files/40': file(40, { downloadUrl: 'https://cdn/40', gameVersions: ['Client'] }),
  };
  t.mock.method(globalThis, 'fetch', async (input) => {
    const u = new URL(input);
    if (u.host === 'cdn') return new Response(main);
    if (u.pathname === '/v1/mods/search') return new Response('', { status: 403 });
    return data[u.pathname] ? Response.json({ data: data[u.pathname] }) : new Response('', { status: 404 });
  });
  const s = server();
  assert.equal((await searchCatalog(s, { source: 'curseforge', query: 'main', offset: 0 })).restricted, true);
  assert.deepEqual((await searchCatalog(s, { source: 'curseforge', query: '1111', offset: 0 })).results.map((r) => r.name), ['Main']);
  const plan = await planInstall(s, { source: 'curseforge', project: '1111' });
  assert.deepEqual(plan.missing, [{ name: 'Dep', url: 'https://cf/2222/files/20' }]);
  assert.deepEqual((await installProject(s, { source: 'curseforge', project: '1111' })).added, ['CF']);
  await assert.rejects(installProject(s, { source: 'curseforge', project: '2222' }), code('mod_manual_only'));
  await assert.rejects(installProject(s, { source: 'curseforge', project: '4444' }), code('mod_client_only'));
});

test('droits : chercher et installer demandent le droit « mods »', () => {
  const user = (permissions) => ({ role: 'manager', permissions, servers: '*' });
  for (const [m, p] of [['GET', 'search?q=a'], ['GET', 'plan?project=a'], ['POST', 'install']]) {
    assert.equal(allowed(user([]), m, `/api/servers/x/mods/${p}`), false);
    assert.equal(allowed(user(['mods']), m, `/api/servers/x/mods/${p}`), true);
  }
});
