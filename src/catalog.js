// Recherche et installation de mods (Modrinth, CurseForge) et de plugins (Modrinth) depuis l'onglet Mods.
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as cf from './curseforge.js';
import * as modrinth from './modrinth.js';
import { ensureStopped, installJars, listHashedMods, requiredJava } from './mods.js';
import { isServerMod } from './installer.js';
import { loadPack } from './pack-files.js';
import { downloadJar } from './software.js';
import { serverJava } from './java.js';
import { TMP_DIR, updateServer } from './store.js';
import { pool } from './util.js';
import { err } from './i18n.js';

const LOADERS = {
  paper: ['paper', 'spigot', 'bukkit'],
  fabric: ['fabric'],
  quilt: ['quilt', 'fabric'],
  forge: ['forge'],
  neoforge: ['neoforge'],
};
const MAX_FILES = 60;

/** Ce que le serveur sait charger : { plugins, loaders, mc }. */
export function modTarget(server) {
  const type = server.software?.type || String(server.loader || '').split('-')[0].toLowerCase();
  const mc = server.mcVersion || server.software?.version;
  if (!Object.hasOwn(LOADERS, type) || !mc) throw err('mods_unsupported', {}, 400);
  const loaders = [...LOADERS[type]];
  if (type === 'neoforge' && mc === '1.20.1') loaders.push('forge'); // NeoForge 1.20.1 charge encore les mods Forge
  return { plugins: type === 'paper', loaders, mc };
}

const SOURCES = {
  modrinth: { search: modrinth.searchProjects, resolve: modrinth.resolveProject, idRe: /^[A-Za-z0-9]{8}$/ },
  curseforge: { search: searchCurseforge, resolve: cf.resolveMod, idRe: /^\d{1,9}$/ },
};

/** CurseForge ne dit pas toujours qu'un mod est réservé aux joueurs : Modrinth complète (s'il répond). */
async function searchCurseforge(target, query, offset) {
  const found = await cf.searchMods(target, query, offset);
  const clientOnly = await modrinth.findClientOnly(found.results.map((m) => ({ key: m.id, slug: m.slug, name: m.name }))).catch(() => new Set());
  return { ...found, results: found.results.filter((m) => !clientOnly.has(m.id)) };
}

function sourceFor(name, target) {
  // Les plugins de CurseForge n'indiquent pas de façon fiable leur version de Minecraft
  if (!Object.hasOwn(SOURCES, name) || (name === 'curseforge' && target.plugins)) throw err('mod_source_unknown', {}, 400);
  return SOURCES[name];
}

/** Retrouve un projet parmi les mods du serveur : par son identifiant, sinon par son nom. */
export async function installedFinder(server, source) {
  const mods = await listHashedMods(server);
  const ids = new Map(); // identifiant de projet -> mod
  if (source === 'modrinth') {
    const versions = await modrinth.versionsOf(mods.map((m) => m.sha1));
    for (const m of mods) if (versions.get(m.sha1)) ids.set(versions.get(m.sha1).project, m);
  } else if (server.pack) {
    const known = new Map((loadPack(server.id, server.pack.fileId)?.mods || []).map((m) => [m.file.toLowerCase(), m.project]));
    for (const m of mods) {
      const project = known.get(m.fileName.toLowerCase().replace(/\.disabled$/, ''));
      if (project) ids.set(project, m);
    }
  }
  const same = (a, b) => Boolean(modrinth.simplify(a)) && modrinth.simplify(a) === modrinth.simplify(b);
  return {
    byId: (id) => ids.get(id),
    find: (p) => ids.get(p.id) || mods.find((m) => same(m.name, p.name) || same(m.modId, p.slug)),
  };
}

export async function searchCatalog(server, { source, query, offset }) {
  const target = modTarget(server);
  const src = sourceFor(source, target);
  const [found, installed] = await Promise.all([src.search(target, query.trim(), offset), installedFinder(server, source)]);
  return { ...found, mc: target.mc, results: found.results.map((r) => ({ ...r, installed: Boolean(installed.find(r)) })) };
}

/**
 * Ce qu'il faut pour installer un projet : `files` (le mod puis ses dépendances absentes), `enable` (dépendances
 * présentes mais désactivées), `missing` (à prendre à la main) et `conflicts` (mods présents déclarés incompatibles).
 */
export async function planInstall(server, { source, project }) {
  const target = modTarget(server);
  const src = sourceFor(source, target);
  if (!src.idRe.test(String(project))) throw err('mod_project_not_found', {}, 404);
  const installed = await installedFinder(server, source);
  const plan = { files: [], enable: [], missing: [], conflicts: [] };
  const item = await src.resolve(target, { id: source === 'curseforge' ? Number(project) : project });
  if (installed.byId(item.id)) throw err('mod_already', { name: item.name }, 409);
  if (!item.file) throw err('mod_no_version', { name: item.name, mc: target.mc }, 404);
  if (!isServerMod({ gameVersions: item.gameVersions })) throw err('mod_client_only', { name: item.name }, 400);
  if (item.blocked) plan.missing.push({ name: item.name, url: item.url }); // à prendre à la main
  else {
    plan.files.push(item);
    await addDependencies(plan, src, target, installed);
  }
  return plan;
}

/** Complète un plan avec ce dont ses fichiers ont besoin et qui manque sur le serveur. */
export async function addDependencies(plan, src, target, installed) {
  const seen = new Set(plan.files.map((f) => f.id));
  const queue = [];
  const add = (item) => {
    for (const id of item.conflicts) {
      const other = installed.byId(id);
      const name = other?.name || other?.fileName;
      if (other?.enabled && !plan.conflicts.includes(name)) plan.conflicts.push(name);
    }
    queue.push(...item.requires);
  };
  plan.files.forEach(add);

  while (queue.length) {
    const want = queue.shift();
    if (!want.id && !want.versionId) {
      plan.missing.push({ name: want.name || '?' }); // dépendance hors du site : seul son nom est connu
      continue;
    }
    if (seen.has(want.id)) continue;
    let item;
    try {
      item = await src.resolve(target, want);
    } catch (e) {
      if (e.status !== 404) throw e;
      plan.missing.push({ name: want.name || String(want.id || want.versionId) }); // projet retiré du site
      continue;
    }
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const present = installed.find(item);
    if (present) {
      if (!present.enabled) plan.enable.push({ name: present.name || present.fileName, fileName: present.fileName });
      continue;
    }
    if (!item.file || item.blocked) plan.missing.push({ name: item.name, url: item.url });
    else plan.files.push(item);
    add(item);
    if (seen.size > MAX_FILES) throw err('mod_too_many_deps', {}, 400);
  }
}

/** Version du plan destinée à l'interface. */
export function publicPlan(plan) {
  return {
    files: plan.files.map((f) => ({ name: f.name, version: f.version, from: f.from, size: f.file.size, forPlayers: Boolean(f.forPlayers) })),
    enable: plan.enable.map((m) => m.name),
    missing: plan.missing,
    conflicts: plan.conflicts,
  };
}

const installing = new Set(); // serveurs dont une installation est en cours

const NEWEST_JAVA = 25;

/**
 * Java plus récent exigé par des .jar, ou null si celui du serveur suffit. Un serveur sans modpack (Minecraft 1.20.5 et
 * plus) peut en changer ; un modpack et les anciennes versions de Minecraft sont faits pour un Java précis.
 */
async function newerJava(server, jars) {
  const java = Math.max(...(await Promise.all(jars.map((j) => requiredJava(j.file, server).catch(() => 0)))));
  const current = serverJava(server);
  if (!current || java <= current) return null;
  if (!server.software || current < 21 || java > NEWEST_JAVA) throw err('mod_needs_java', { java, current }, 400);
  return java;
}

/** Une seule installation ou mise à jour à la fois par serveur ; `fn` reçoit un dossier temporaire, vidé ensuite. */
export async function exclusive(server, fn) {
  ensureStopped(server);
  if (installing.has(server.id)) throw err('mod_install_running', {}, 409);
  installing.add(server.id);
  const tmp = path.join(TMP_DIR, `${server.id}.mods`);
  try {
    await fsp.rm(tmp, { recursive: true, force: true });
    return await fn(tmp);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    installing.delete(server.id);
  }
}

/** Télécharge les fichiers d'un plan et vérifie le Java qu'ils demandent : { jars, java }. */
export async function fetchPlan(server, plan, tmp) {
  // Noms de fichiers du site non utilisés ici : ils sont vérifiés par installJars
  const jars = await pool(plan.files, 4, async ({ file, replaces }, i) => {
    const dest = path.join(tmp, `${i}.jar`);
    await downloadJar(file.url, dest, file.algo, file.hash, () => {});
    return { file: dest, fileName: file.name, replaces };
  });
  return { jars, java: await newerJava(server, jars) };
}

/** Installe un mod ou un plugin avec ses dépendances : { added (le mod demandé en premier), java (nouveau Java, ou null) }. */
export const installProject = (server, { source, project }) =>
  exclusive(server, async (tmp) => {
    const plan = await planInstall(server, { source, project });
    if (!plan.files.length) throw err('mod_manual_only', { name: plan.missing[0].name }, 400);
    const { jars, java } = await fetchPlan(server, plan, tmp);
    ensureStopped(server); // démarré pendant le téléchargement ?
    const added = await installJars(server, jars, plan.enable.map((m) => m.fileName));
    if (java) updateServer(server.id, { javaMin: java }); // téléchargé au prochain démarrage
    return { added, java };
  });
