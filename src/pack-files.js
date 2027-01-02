// Fichiers apportés par le modpack : ce contenu d'origine est mémorisé à l'installation, puis comparé au
// dossier du serveur lors d'une mise à jour pour distinguer les fichiers du pack de ceux du joueur.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PACKS_DIR } from './store.js';
import { listMods, sha1File } from './mods.js';
import { readProperties } from './util.js';

const MOD_RE = /^mods\/[^/]+\.jar(\.disabled)?$/i;
// Mod loader et Minecraft : toujours remplacés en bloc
const LOADER_RE =
  /^(libraries|versions|\.fabric|run\.(sh|bat)|installer\.log|.*installer\.jar\.log|server\.jar|minecraft_server.*\.jar|(neo)?forge-.*\.jar|minecraftforge.*\.jar|(fabric|quilt)-server.*\.jar)$/i;
// Propres au serveur : jamais remplacés
const KEPT_RE =
  /^(eula\.txt|server\.properties|ops\.json|whitelist\.json|banned-(players|ips)\.json|user(name)?cache\.json|logs|crash-reports|modpack-new-configs|.*\.before-restore)$/i;

export const levelName = (dir) => readProperties(path.join(dir, 'server.properties'))['level-name'] || 'world';

/** Nature d'un élément à la racine du serveur : 'loader', 'kept', 'world' ou 'pack'. */
export function rootKind(name, level) {
  if (LOADER_RE.test(name)) return 'loader';
  if (KEPT_RE.test(name)) return 'kept';
  const world = level.split(/[\\/]/)[0];
  if ([world, `${world}_nether`, `${world}_the_end`, 'world'].includes(name)) return 'world';
  return 'pack';
}

const baseName = (file) => file.replace(/\.disabled$/i, '');

async function walk(dir, rel, out) {
  for (const e of await fsp.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(dir, p, out);
    else if (e.isFile() && !MOD_RE.test(p)) out.push(p);
  }
}

/** Mods d'un dossier de serveur : nom de fichier, identifiant, état. */
export async function modEntries(dir, projects = {}) {
  return (await listMods({ dir })).map((m) => ({
    file: baseName(m.fileName),
    modId: m.modId || null,
    project: projects[baseName(m.fileName)] || null,
    disabled: !m.enabled,
  }));
}

/** Contenu d'un modpack fraîchement extrait : empreinte de chaque fichier, et liste des mods. */
export async function snapshot(dir, { projects, missing = [] } = {}) {
  const level = levelName(dir);
  const paths = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    if (rootKind(e.name, level) !== 'pack') continue;
    if (e.isDirectory()) await walk(dir, e.name, paths);
    else if (e.isFile()) paths.push(e.name);
  }
  const files = {};
  for (const p of paths) files[p] = await sha1File(path.join(dir, p));
  const mods = await modEntries(dir, projects);
  for (const m of missing) if (m.fileName) mods.push({ file: m.fileName, modId: null, project: m.modId || null, missing: true });
  return { files, mods };
}

const packFile = (id) => path.join(PACKS_DIR, `${id}.json`);

export function savePack(id, fileId, snap) {
  const tmp = packFile(id) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ fileId, ...snap }));
  fs.renameSync(tmp, packFile(id));
}

/** Contenu d'origine mémorisé pour cette version du pack, ou null (serveur installé par un ancien panel). */
export function loadPack(id, fileId) {
  try {
    const data = JSON.parse(fs.readFileSync(packFile(id), 'utf8'));
    return data.fileId === fileId ? data : null;
  } catch {
    return null;
  }
}

export const forgetPack = (id) => fs.rmSync(packFile(id), { force: true });
