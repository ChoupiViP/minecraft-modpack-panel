// Mise à jour des mods et plugins installés, d'après Modrinth. Avant de remplacer les fichiers, le monde (et les données
// des plugins) est sauvegardé ; les anciens .jar sont gardés pour revenir en arrière sans toucher au monde.
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as modrinth from './modrinth.js';
import { modTarget, installedFinder, addDependencies, exclusive, fetchPlan } from './catalog.js';
import { installJars, listHashedMods, restoreOldJars } from './mods.js';
import { createBackup, hasWorld } from './backups.js';
import { loadPack } from './pack-files.js';
import { getInstance } from './process-manager.js';
import { BACKUPS_DIR, updateServer } from './store.js';
import { pool } from './util.js';
import { t, err } from './i18n.js';

const CACHE_MS = 10 * 60_000;
const cache = new Map(); // serveur -> { at, key, result }
const SOURCE = { resolve: modrinth.resolveProject };
const base = (file) => file.toLowerCase().replace(/\.disabled$/, '');
const oldJarsDir = (server) => path.join(BACKUPS_DIR, server.id, 'old-mods');

/**
 * Mods suivis : tous, sauf ceux d'un modpack, qui vont ensemble et se mettent à jour avec lui. Si le contenu
 * d'origine du modpack est inconnu (serveur installé par un ancien panel), aucun n'est suivi.
 */
async function trackedMods(server) {
  const mods = await listHashedMods(server);
  if (!server.pack) return mods;
  const pack = loadPack(server.id, server.pack.fileId);
  if (!pack) return [];
  const files = new Set(pack.mods.map((m) => base(m.file)));
  const ids = new Set(pack.mods.map((m) => m.modId).filter(Boolean));
  return mods.filter((m) => !files.has(base(m.fileName)) && !ids.has(m.modId));
}

/** { updates: [{ fileName, name, from, to, versionId, project }], unknown: [noms absents de Modrinth], tracked } */
export async function listUpdates(server, { fresh = false } = {}) {
  const target = modTarget(server);
  const mods = await trackedMods(server);
  const key = JSON.stringify([target, mods.map((m) => [m.fileName, m.sha1])]);
  const hit = cache.get(server.id);
  if (!fresh && hit?.key === key && Date.now() - hit.at < CACHE_MS) return hit.result;

  const versions = await modrinth.versionsOf(mods.map((m) => m.sha1));
  const known = mods.filter((m) => versions.get(m.sha1));
  const found = await pool(known, 5, async (m) => {
    const current = versions.get(m.sha1);
    const next = await modrinth.findUpdate(target, current).catch((e) => {
      if (e.status === 404) return null; // projet retiré du site
      throw e;
    });
    return next && { fileName: m.fileName, name: m.name || m.fileName, from: current.number, to: next.number, versionId: next.id, project: current.project };
  });
  const result = {
    updates: found.filter(Boolean),
    unknown: mods.filter((m) => !versions.get(m.sha1)).map((m) => m.name || m.fileName),
    tracked: mods.length,
  };
  cache.set(server.id, { at: Date.now(), key, result });
  return result;
}

/** Plan de mise à jour de `fileName` (ou de tout) : les nouvelles versions, puis les dépendances qui manquent. */
export async function planUpdate(server, fileName = null) {
  const target = modTarget(server);
  const { updates } = await listUpdates(server);
  const queue = fileName ? updates.filter((u) => u.fileName === fileName) : [...updates];
  if (!queue.length) throw err('mod_no_update', {}, 404);
  const installed = await installedFinder(server, 'modrinth');
  const plan = { files: [], enable: [], missing: [], conflicts: [] };
  const seen = new Set();
  while (queue.length) {
    const u = queue.shift();
    if (seen.has(u.fileName)) continue;
    seen.add(u.fileName);
    const item = await modrinth.resolveProject(target, { versionId: u.versionId });
    plan.files.push({ ...item, name: u.name, from: u.from, replaces: u.fileName });
    // Une nouvelle version demande souvent une bibliothèque plus récente : elle est mise à jour avec
    for (const dep of item.requires) queue.push(...updates.filter((x) => x.project === dep.id));
  }
  await addDependencies(plan, SOURCE, target, installed);
  return plan;
}

/** Met à jour `fileName`, ou tout. Renvoie { updated, added, java, backup }. */
export const updateMods = (server, fileName = null) =>
  exclusive(server, async (tmp) => {
    const inst = getInstance(server.id);
    if (inst.backupInProgress) throw err('backup_in_progress', {}, 409);
    const log = (l) => inst.log(l);
    inst.setStatus('installing'); // empêche de démarrer le serveur pendant l'échange
    try {
      const plan = await planUpdate(server, fileName);
      const { jars, java } = await fetchPlan(server, plan, tmp);
      const backup = hasWorld(server) ? await createBackup(server, { kind: 'mods' }) : null;
      const stamp = String(Date.now());
      const oldDir = path.join(oldJarsDir(server), stamp);
      await installJars(server, jars, plan.enable.map((m) => m.fileName), oldDir);
      const replaced = plan.files.filter((f) => f.replaces);
      const items = replaced.map((f) => ({ name: f.name, from: f.from, to: f.version, oldFile: f.replaces, newFile: f.file.name }));
      updateServer(server.id, { lastModUpdate: { date: new Date().toISOString(), backup, stamp, items }, ...(java ? { javaMin: java } : {}) });
      for (const d of await fsp.readdir(oldJarsDir(server))) {
        if (d !== stamp) await fsp.rm(path.join(oldJarsDir(server), d), { recursive: true, force: true }).catch(() => {});
      }
      for (const i of items) log(t('mod_updated', i));
      return { updated: items.map((i) => i.name), added: plan.files.filter((f) => !f.replaces).map((f) => f.name), java, backup };
    } catch (e) {
      log(t('mod_update_failed', { error: e.message }));
      throw e;
    } finally {
      inst.setStatus('stopped');
    }
  });

/** Remet les versions d'avant la dernière mise à jour ; le monde et les données des plugins ne changent pas. */
export const rollbackMods = (server) =>
  exclusive(server, async (tmp) => {
    const last = server.lastModUpdate;
    if (!last) throw err('mod_no_rollback', {}, 404);
    const oldDir = path.join(oldJarsDir(server), last.stamp);
    const done = await restoreOldJars(server, last.items, oldDir, path.join(tmp, 'new'));
    updateServer(server.id, { lastModUpdate: null });
    await fsp.rm(oldDir, { recursive: true, force: true }).catch(() => {});
    for (const i of done) getInstance(server.id).log(t('mod_rolled_back', i));
    return done.map((i) => i.name);
  });

export function publicLastUpdate(server) {
  const last = server.lastModUpdate;
  return last ? { date: last.date, backup: last.backup, items: last.items.map(({ name, from, to }) => ({ name, from, to })) } : null;
}
