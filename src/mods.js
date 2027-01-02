// Gestion des mods d'un serveur : liste (avec métadonnées lues dans les jars), activation, suppression, ajout.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import yauzl from 'yauzl';
import { getInstance, isBusy } from './process-manager.js';
import { findClientOnly } from './modrinth.js';
import { Moves } from './util.js';
import { err } from './i18n.js';

const META_FILES = [
  'fabric.mod.json',
  'quilt.mod.json',
  'META-INF/neoforge.mods.toml',
  'META-INF/mods.toml',
  'mcmod.info',
  'paper-plugin.yml',
  'plugin.yml',
  'META-INF/MANIFEST.MF',
];
const MAX_META_SIZE = 1024 * 1024;
const FILE_RE = /^[^/\\:*?"<>|]+\.jar(\.disabled)?$/i;
const cache = new Map(); // "chemin|taille|mtime" -> métadonnées

/** Lit certains fichiers texte d'un jar (zip) sans l'extraire. */
function readJarEntries(file, wanted, encoding = 'utf8') {
  return new Promise((resolve, reject) => {
    const found = new Map();
    yauzl.open(file, { lazyEntries: true, autoClose: true }, (e, zip) => {
      if (e) return reject(e);
      zip.on('error', reject);
      zip.on('end', () => resolve(found));
      zip.on('entry', (entry) => {
        if (!wanted.includes(entry.fileName) || entry.uncompressedSize > MAX_META_SIZE) return zip.readEntry();
        zip.openReadStream(entry, (e2, stream) => {
          if (e2) return zip.readEntry();
          const chunks = [];
          stream.on('data', (c) => chunks.push(c));
          stream.on('end', () => {
            found.set(entry.fileName, Buffer.concat(chunks).toString(encoding));
            zip.readEntry();
          });
          stream.on('error', () => zip.readEntry());
        });
      });
      zip.readEntry();
    });
  });
}

/** Lit une valeur simple dans la première section [[mods]] d'un mods.toml. */
function tomlValue(section, key) {
  const m = section.match(new RegExp(`^\\s*${key}\\s*=\\s*("""[\\s\\S]*?"""|'''[\\s\\S]*?'''|"(?:[^"\\\\]|\\\\.)*"|'[^']*')`, 'm'));
  if (!m) return null;
  return m[1].replace(/^("""|'''|"|')|("""|'''|"|')$/g, '').trim();
}

/** Identifiants des mods exigés côté serveur par un mods.toml (dépendances « CLIENT » exclues). */
function tomlRequires(toml) {
  const ids = [];
  for (const block of toml.replace(/^\s*#.*$/gm, '').split(/^\s*\[\[\s*dependencies/m).slice(1)) {
    const section = block.split(/^\s*\[/m)[0];
    const required = /^\s*mandatory\s*=\s*true/m.test(section) || tomlValue(section, 'type')?.toLowerCase() === 'required';
    if (required && tomlValue(section, 'side')?.toUpperCase() !== 'CLIENT') ids.push(tomlValue(section, 'modId'));
  }
  return ids.filter(Boolean);
}

/** Lit une valeur simple à la racine d'un plugin.yml. */
function yamlValue(yaml, key) {
  const m = yaml.match(new RegExp(`^${key}[ \\t]*:[ \\t]*(.*)$`, 'm'));
  const quoted = m?.[1].match(/^(["'])(.*?)\1/);
  const value = quoted ? quoted[2] : m?.[1].replace(/\s+#.*$/, '').trim();
  return value && !/^[>|&*{[]/.test(value) ? value : null;
}

/** Métadonnées d'un plugin Paper / Spigot. */
function parsePluginMeta(yaml) {
  const name = yamlValue(yaml, 'name');
  const author = yamlValue(yaml, 'author');
  return {
    loader: 'paper',
    modId: name,
    name,
    version: yamlValue(yaml, 'version'),
    description: yamlValue(yaml, 'description') || '',
    authors: author ? [author] : [],
    clientOnly: false,
  };
}

/** Extrait nom / version / description à partir des fichiers de métadonnées d'un mod. */
export function parseModMeta(entries) {
  const manifestVersion = entries.get('META-INF/MANIFEST.MF')?.match(/^Implementation-Version:\s*(.+)$/m)?.[1]?.trim();

  const fabric = entries.get('fabric.mod.json');
  if (fabric) {
    try {
      const j = JSON.parse(fabric.replace(/^﻿/, ''));
      return {
        loader: 'fabric',
        modId: j.id,
        name: j.name || j.id,
        version: j.version,
        description: typeof j.description === 'string' ? j.description : '',
        authors: (j.authors || []).map((a) => (typeof a === 'string' ? a : a?.name)).filter(Boolean),
        clientOnly: j.environment === 'client',
        requires: Object.keys(j.depends || {}),
      };
    } catch {
      /* JSON invalide : on essaie les autres formats */
    }
  }

  const quilt = entries.get('quilt.mod.json');
  if (quilt) {
    try {
      const q = JSON.parse(quilt).quilt_loader || {};
      return {
        loader: 'quilt',
        modId: q.id,
        name: q.metadata?.name || q.id,
        version: q.version,
        description: q.metadata?.description || '',
        authors: Object.keys(q.metadata?.contributors || {}),
        clientOnly: JSON.parse(quilt).minecraft?.environment === 'client',
      };
    } catch {
      /* ignoré */
    }
  }

  const toml = entries.get('META-INF/neoforge.mods.toml') || entries.get('META-INF/mods.toml');
  if (toml) {
    const start = toml.search(/^\s*\[\[mods\]\]/m);
    const rest = start >= 0 ? toml.slice(start).replace(/^\s*\[\[mods\]\]/, '') : '';
    const end = rest.search(/^\s*\[/m);
    const section = end >= 0 ? rest.slice(0, end) : rest;
    let version = tomlValue(section, 'version');
    if (!version || version.includes('${')) version = manifestVersion || version;
    const authors = tomlValue(section, 'authors') || tomlValue(toml, 'authors');
    return {
      loader: entries.has('META-INF/neoforge.mods.toml') ? 'neoforge' : 'forge',
      modId: tomlValue(section, 'modId'),
      name: tomlValue(section, 'displayName') || tomlValue(section, 'modId'),
      version,
      description: (tomlValue(section, 'description') || '').replace(/\s+/g, ' ').trim(),
      authors: authors ? [authors] : [],
      clientOnly: false,
      requires: tomlRequires(toml),
    };
  }

  const mcmod = entries.get('mcmod.info');
  if (mcmod) {
    try {
      const j = JSON.parse(mcmod);
      const m = (Array.isArray(j) ? j : j.modList || [])[0] || {};
      return {
        loader: 'forge',
        modId: m.modid,
        name: m.name || m.modid,
        version: m.version,
        description: m.description || '',
        authors: m.authorList || m.authors || [],
        clientOnly: m.clientSideOnly === true,
      };
    } catch {
      /* ignoré */
    }
  }
  return { version: manifestVersion || null, authors: [], clientOnly: false };
}

async function readMeta(file, stat, plugin) {
  const key = `${file}|${stat.size}|${stat.mtimeMs}`;
  if (cache.has(key)) return cache.get(key);
  let meta;
  try {
    const entries = await readJarEntries(file, META_FILES);
    // Un même jar peut être à la fois un mod et un plugin : le type du serveur décide
    const yaml = plugin && (entries.get('paper-plugin.yml') || entries.get('plugin.yml'));
    meta = yaml ? parsePluginMeta(yaml) : parseModMeta(entries);
  } catch {
    meta = { authors: [], clientOnly: false, unreadable: true };
  }
  cache.set(key, meta);
  return meta;
}

/** Paper charge des plugins (dossier plugins), les autres des mods. */
const hasPlugins = (server) => server.software?.type === 'paper';
const modsDir = (server) => path.join(server.dir, hasPlugins(server) ? 'plugins' : 'mods');

function safeFile(server, fileName) {
  if (!FILE_RE.test(String(fileName || '')) || path.basename(fileName) !== fileName) {
    throw err('mod_invalid_name', {}, 400);
  }
  return path.join(modsDir(server), fileName);
}

export function ensureStopped(server) {
  if (getInstance(server.id).proc || isBusy(server.id)) throw err('stop_before_mods', {}, 409);
}

/**
 * Mods à télécharger manuellement dont le fichier n'est pas encore dans le dossier mods. La liste
 * enregistrée à l'installation ne change pas : un mod supprimé ensuite est de nouveau réclamé.
 */
export function stillMissing(server) {
  const missing = server.missingMods || [];
  if (!missing.length) return missing;
  let files;
  try {
    files = fs.readdirSync(modsDir(server));
  } catch {
    return missing; // dossier absent
  }
  const present = new Set(files.map((f) => f.toLowerCase().replace(/\.disabled$/, '')));
  return missing.filter((m) => !m.fileName || !present.has(m.fileName.toLowerCase()));
}

export async function listMods(server) {
  const dir = modsDir(server);
  if (!fs.existsSync(dir)) return [];
  const files = (await fsp.readdir(dir)).filter((f) => FILE_RE.test(f));
  const mods = await Promise.all(
    files.map(async (fileName) => {
      const full = path.join(dir, fileName);
      const stat = await fsp.stat(full);
      const meta = await readMeta(full, stat, hasPlugins(server));
      return { fileName, enabled: !fileName.toLowerCase().endsWith('.disabled'), size: stat.size, ...meta };
    }),
  );
  return mods.sort((a, b) => (a.name || a.fileName).localeCompare(b.name || b.fileName, undefined, { sensitivity: 'base' }));
}

export async function setModEnabled(server, fileName, enabled) {
  ensureStopped(server);
  const from = safeFile(server, fileName);
  if (!fs.existsSync(from)) throw err('mod_not_found', {}, 404);
  const base = fileName.replace(/\.disabled$/i, '');
  const target = enabled ? base : `${base}.disabled`;
  if (target === fileName) return fileName;
  await fsp.rename(from, path.join(modsDir(server), target));
  return target;
}

export const sha1File = async (file) => crypto.createHash('sha1').update(await fsp.readFile(file)).digest('hex');

/**
 * Désactive (.jar.disabled) les mods réservés aux joueurs, d'après leurs métadonnées, Modrinth et
 * `tagged` (noms de fichiers marqués « Client » sur CurseForge). Un mod dont un autre mod actif a
 * besoin côté serveur est laissé en place. `offlineOk` : continue si Modrinth ne répond pas.
 */
export async function disableClientMods(server, { tagged = [], offlineOk = false } = {}) {
  const mods = (await listMods(server)).filter((m) => m.enabled);
  const items = [];
  for (const m of mods) {
    items.push({ key: m.fileName, sha1: await sha1File(path.join(modsDir(server), m.fileName)), slug: m.modId, name: m.name });
  }
  const found = await findClientOnly(items).catch((e) => {
    if (offlineOk) return new Set();
    throw err('modrinth_unreachable', { error: e.message }, 502);
  });
  const isClient = (m) => m.clientOnly || tagged.includes(m.fileName) || found.has(m.fileName);

  let targets = mods.filter(isClient);
  for (let before = -1; before !== targets.length; ) {
    before = targets.length;
    const needed = new Set(mods.filter((m) => !targets.includes(m)).flatMap((m) => m.requires || []));
    targets = targets.filter((m) => !needed.has(m.modId));
  }
  for (const m of targets) {
    const file = path.join(modsDir(server), m.fileName);
    await fsp.rename(file, `${file}.disabled`);
  }
  return targets;
}

/**
 * Version de Java exigée par un .jar, d'après sa classe principale (et `depends.java` d'un mod Fabric) ; 0 si inconnue.
 * Un plugin compilé pour un Java plus récent que celui du serveur n'est pas chargé.
 */
export async function requiredJava(file, server) {
  const entries = await readJarEntries(file, META_FILES);
  const mains = [];
  let java = 0;
  const yaml = hasPlugins(server) && (entries.get('paper-plugin.yml') || entries.get('plugin.yml'));
  if (yaml) mains.push(yamlValue(yaml, 'main'));
  else if (entries.has('fabric.mod.json')) {
    try {
      const j = JSON.parse(entries.get('fabric.mod.json'));
      java = Number(String(j.depends?.java || '').match(/^>=\s*(\d+)$/)?.[1]) || 0;
      for (const e of j.entrypoints?.main || []) mains.push(String(e?.value || e).split('::')[0]);
    } catch {
      /* JSON invalide : rien à en tirer */
    }
  }
  const names = mains.filter(Boolean).map((m) => `${m.replaceAll('.', '/')}.class`);
  // Octets 6 et 7 d'un .class : version du format, soit 44 + version de Java
  for (const c of (await readJarEntries(file, names, 'latin1')).values()) java = Math.max(java, c.charCodeAt(6) * 256 + c.charCodeAt(7) - 44 || 0);
  return java;
}

/**
 * Remet les anciens fichiers de `oldDir` à la place des nouveaux ([{ oldFile, newFile }]). Un mod supprimé depuis
 * la mise à jour n'est pas remis. Renvoie les éléments remis en place.
 */
export async function restoreOldJars(server, items, oldDir, trash) {
  const moves = new Moves();
  const done = [];
  try {
    for (const it of items) {
      const base = it.newFile.replace(/\.disabled$/i, '');
      const current = [base, `${base}.disabled`].find((f) => fs.existsSync(safeFile(server, f)));
      const old = path.join(oldDir, it.oldFile);
      if (!current || !fs.existsSync(old)) continue;
      const suffix = current === base ? '' : '.disabled';
      await moves.move(safeFile(server, current), path.join(trash, current));
      await moves.move(old, safeFile(server, it.oldFile.replace(/\.disabled$/i, '') + suffix));
      done.push(it);
    }
  } catch (e) {
    await moves.undo();
    throw e;
  }
  return done;
}

const hashes = new Map(); // "chemin|taille|mtime" -> empreinte

/** Comme listMods, avec l'empreinte sha1 de chaque fichier (mémorisée : un gros modpack pèse plusieurs centaines de Mo). */
export async function listHashedMods(server) {
  const mods = await listMods(server);
  for (const m of mods) {
    const file = path.join(modsDir(server), m.fileName);
    const { size, mtimeMs } = await fsp.stat(file);
    const key = `${file}|${size}|${mtimeMs}`;
    if (!hashes.has(key)) hashes.set(key, await sha1File(file));
    m.sha1 = hashes.get(key);
  }
  return mods;
}

/**
 * Ajoute des .jar déjà téléchargés ([{ file, fileName, replaces }], le mod demandé en premier puis ses dépendances) et
 * réactive les fichiers `enable`. Un mod déjà présent sous un autre nom de fichier n'est pas ajouté en double.
 * `replaces` : ancien fichier, rangé dans `oldDir` ; le nouveau reste désactivé s'il l'était.
 * En cas d'erreur, le dossier retrouve son état d'avant.
 */
export async function installJars(server, jars, enable = [], oldDir = null) {
  const dir = modsDir(server);
  await fsp.mkdir(dir, { recursive: true });
  const present = await listMods(server);
  const byId = new Map(present.filter((m) => m.modId).map((m) => [m.modId.toLowerCase(), m]));
  const toEnable = new Set(enable);
  const added = [];
  const moves = new Moves();
  try {
    for (const [i, jar] of jars.entries()) {
      const meta = await readMeta(jar.file, await fsp.stat(jar.file), hasPlugins(server));
      if (meta.unreadable) throw err('mod_not_jar', {}, 400);
      safeFile(server, jar.fileName); // refuse un nom dangereux avant de toucher à quoi que ce soit
      const old = jar.replaces && present.find((m) => m.fileName === jar.replaces);
      if (old) {
        present.splice(present.indexOf(old), 1);
        if (byId.get(old.modId?.toLowerCase()) === old) byId.delete(old.modId.toLowerCase());
        await moves.move(safeFile(server, old.fileName), path.join(oldDir, old.fileName));
      }
      const twin =
        byId.get(meta.modId?.toLowerCase()) ||
        present.find((m) => m.fileName.toLowerCase().replace(/\.disabled$/, '') === jar.fileName.toLowerCase());
      if (twin) {
        if (i === 0 || old) throw err('mod_already', { name: twin.name || twin.fileName }, 409);
        if (!twin.enabled) toEnable.add(twin.fileName);
        continue;
      }
      const enabled = old?.enabled !== false;
      const mod = { ...meta, fileName: enabled ? jar.fileName : `${jar.fileName}.disabled`, enabled };
      if (meta.modId) byId.set(meta.modId.toLowerCase(), mod);
      present.push(mod);
      await moves.move(jar.file, safeFile(server, mod.fileName));
      added.push(mod.name || mod.fileName);
    }
    for (const f of toEnable) await moves.move(safeFile(server, f), path.join(dir, f.replace(/\.disabled$/i, '')));
  } catch (e) {
    await moves.undo();
    throw e;
  }
  return added;
}

export async function deleteMod(server, fileName) {
  ensureStopped(server);
  const file = safeFile(server, fileName);
  if (!fs.existsSync(file)) throw err('mod_not_found', {}, 404);
  await fsp.rm(file);
}

export async function addMod(server, fileName, buffer) {
  ensureStopped(server);
  if (!/\.jar$/i.test(fileName)) throw err('mod_invalid_name', {}, 400);
  const file = safeFile(server, fileName);
  if (fs.existsSync(file) || fs.existsSync(file + '.disabled')) throw err('mod_exists', {}, 409);
  // Un jar est un zip : il commence par "PK"
  if (!buffer?.length || buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw err('mod_not_jar', {}, 400);
  await fsp.mkdir(modsDir(server), { recursive: true });
  await fsp.writeFile(file, buffer);
  return fileName;
}
