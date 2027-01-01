import './setup.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isServerMod, refreshMissingMods } from '../src/installer.js';
import { stillMissing } from '../src/mods.js';
import { createServer, getServer, updateServer, updateSettings } from '../src/store.js';

// Les 5 fichiers réclamés pour Weebec Adventures (Forge 1.20.1) : seul Easy NPC sert au serveur.
const PACK = [
  { modId: 1, fileId: 5963803, name: 'Crops 3D Reforged', fileName: 'crops3d1.20.1.zip', classId: 12, gameVersions: ['1.20.1'] },
  { modId: 2, fileId: 7900073, name: 'Entity Culling', fileName: 'entityculling-forge-1.10.1-mc1.20.1.jar', classId: 6, gameVersions: ['Client', '1.20.1', 'Forge'] },
  { modId: 3, fileId: 5335125, name: 'Easy NPC', fileName: 'easy_npc_1.20.1-4.5.1.jar', classId: 6, gameVersions: ['1.20.1', 'Forge'] },
  { modId: 4, fileId: 7670377, name: 'Fresh Animations', fileName: 'FreshAnimations_v1.10.4.zip', classId: 12, gameVersions: ['1.20.1'] },
  { modId: 5, fileId: 7775504, name: 'Enchantment Glows', fileName: 'Enchantment Glows 1.9 1.20.x.zip', classId: 12, gameVersions: ['1.20.1'] },
];

test('mods manquants : seuls les mods utiles au serveur sont réclamés', () => {
  assert.deepEqual(PACK.filter(isServerMod).map((m) => m.name), ['Easy NPC']);
  assert.equal(isServerMod({ fileName: 'a.jar', gameVersions: ['Client', 'Server', '1.20.1'] }), true);
  assert.equal(isServerMod({ fileName: null, classId: 12 }), false);
  assert.equal(isServerMod({ fileName: null }), true, 'sans indication, le mod reste réclamé');
});

/** Simule CurseForge, et Modrinth (`modrinth` : fonction du chemin, ou absente = site injoignable). */
const fakeApis = (pack, modrinth) => async (url) => {
  const u = String(url);
  let body;
  if (u.includes('api.modrinth.com')) {
    if (!modrinth) throw new Error('injoignable');
    body = modrinth(u);
  } else if (u.endsWith('/mods/files')) {
    body = { data: pack.map((m) => ({ id: m.fileId, fileName: m.fileName, gameVersions: m.gameVersions, hashes: m.sha1 ? [{ algo: 1, value: m.sha1 }] : [] })) };
  } else {
    body = { data: pack.map((m) => ({ id: m.modId, classId: m.classId, name: m.name, slug: m.slug })) };
  }
  return { ok: true, status: 200, json: async () => body };
};

test('mods manquants : nettoie la liste des serveurs déjà installés, une seule fois', async (t) => {
  updateSettings({ curseforgeApiKey: 'test' });
  const { id } = createServer({ name: 'Weebec', port: 25566 });
  const old = PACK.map(({ modId, fileId, name, fileName }) => ({ modId, fileId, name, fileName }));
  updateServer(id, { missingMods: old });

  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('hors ligne');
  });
  await assert.rejects(refreshMissingMods(getServer(id)));
  assert.equal(getServer(id).missingMods.length, 5, 'liste intacte si CurseForge ne répond pas');

  fetchMock.mock.mockImplementation(fakeApis(PACK));
  await refreshMissingMods(getServer(id));
  assert.deepEqual(getServer(id).missingMods.map((m) => m.name), ['Easy NPC']);

  const calls = fetchMock.mock.callCount();
  await refreshMissingMods(getServer(id));
  assert.equal(fetchMock.mock.callCount(), calls);
});

test('mods manquants : Modrinth repère les mods client sans étiquette CurseForge', async (t) => {
  updateSettings({ curseforgeApiKey: 'test' });
  const jar = (modId, name, slug, sha1) => ({ modId, fileId: modId * 10, name, slug, sha1, fileName: `${slug}.jar`, classId: 6, gameVersions: ['1.20.1'] });
  const pack = [
    jar(1, 'Par empreinte', 'autre-slug', 'aaa'),
    jar(2, 'Entity Culling Fabric/Forge', 'entityculling'),
    jar(3, 'Easy NPC', 'easy-npc'),
    jar(4, 'Homonyme', 'waypoints'),
  ];
  const { id } = createServer({ name: 'Modrinth', port: 25567 });
  updateServer(id, { missingMods: pack.map(({ modId, fileId, name, fileName }) => ({ modId, fileId, name, fileName })) });
  t.mock.method(globalThis, 'fetch', fakeApis(pack, (u) =>
    u.endsWith('/version_files')
      ? { aaa: { project_id: 'P1' } }
      : [
          { id: 'P1', slug: 'x', title: 'X', server_side: 'unsupported' },
          { id: 'P2', slug: 'entityculling', title: 'Entity Culling', server_side: 'unsupported' },
          { id: 'P3', slug: 'easy-npc', title: 'Easy NPC', server_side: 'required' },
          { id: 'P4', slug: 'waypoints', title: 'Waypoints', server_side: 'unsupported' },
        ],
  ));
  await refreshMissingMods(getServer(id));
  assert.deepEqual(getServer(id).missingMods.map((m) => m.name), ['Easy NPC', 'Homonyme']);
});

test('mods manquants : un mod présent dans le dossier mods n\'est plus réclamé', () => {
  const { id, dir } = createServer({ name: 'Présents', port: 25568 });
  const names = () => stillMissing(getServer(id)).map((m) => m.name);
  updateServer(id, {
    missingMods: [
      { name: 'Easy NPC', fileName: 'easy_npc_1.20.1-4.5.1.jar' },
      { name: 'Désactivé', fileName: 'Autre.jar' },
      { name: 'Sans fichier', fileName: null },
    ],
  });
  assert.equal(names().length, 3, 'dossier mods absent');

  const mods = path.join(dir, 'mods');
  fs.mkdirSync(mods);
  fs.writeFileSync(path.join(mods, 'easy_npc_1.20.1-4.5.0.jar'), '');
  assert.equal(names().length, 3, 'une autre version ne compte pas');

  fs.writeFileSync(path.join(mods, 'easy_npc_1.20.1-4.5.1.jar'), '');
  fs.writeFileSync(path.join(mods, 'autre.jar.disabled'), '');
  assert.deepEqual(names(), ['Sans fichier']);

  fs.rmSync(path.join(mods, 'easy_npc_1.20.1-4.5.1.jar'));
  assert.deepEqual(names(), ['Easy NPC', 'Sans fichier'], 'réclamé de nouveau après suppression');
});
