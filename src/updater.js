// Mise à jour du modpack d'un serveur : la nouvelle version est préparée à part, le serveur est sauvegardé
// en entier, puis les fichiers sont échangés. En cas d'erreur, le serveur retrouve son état d'avant.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as cf from './curseforge.js';
import * as pm from './process-manager.js';
import { createFullBackup, restoreBackup } from './backups.js';
import { installPack, extractPack, listPackMods } from './installer.js';
import { ensureServerJava } from './java.js';
import { sha1File } from './mods.js';
import { snapshot, modEntries, loadPack, savePack, rootKind, levelName } from './pack-files.js';
import { getServer, listServers, updateServer, TMP_DIR } from './store.js';
import { Moves } from './util.js';
import { t, err } from './i18n.js';

/** Dossier où sont déposées les nouvelles versions des configs que l'utilisateur avait modifiées. */
export const NEW_CONFIGS_DIR = 'modpack-new-configs';

// ---------- Recherche d'une nouvelle version ----------
const CACHE_MS = 10 * 60_000;
const filesCache = new Map(); // modId -> { at, files }

async function packVersions(modId, fresh) {
  const hit = filesCache.get(modId);
  if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit.files;
  const files = await cf.getModpackFiles(modId);
  filesCache.set(modId, { at: Date.now(), files });
  return files;
}

/**
 * Version à proposer : la plus récente au moins aussi stable que l'actuelle, de préférence pour la même
 * version de Minecraft (certains packs en publient plusieurs en parallèle). `files` : du plus récent au plus ancien.
 */
export function pickUpdate(files, { fileId, mcVersion }) {
  const maxType = Math.max(1, files.find((f) => f.id === fileId)?.releaseType || 1);
  const newer = files.filter((f) => f.id > fileId && (f.releaseType || 1) <= maxType);
  return newer.find((f) => f.gameVersions.includes(mcVersion)) || newer[0] || null;
}

export async function checkUpdate(server, { fresh = false } = {}) {
  if (!server.pack) return { latest: null, files: [] };
  const files = await packVersions(server.pack.modId, fresh);
  return { latest: pickUpdate(files, { fileId: server.pack.fileId, mcVersion: server.mcVersion }), files };
}

// ---------- Comparaison ----------
const lower = (s) => s.toLowerCase();
const sameMod = (a, b) =>
  lower(a.file) === lower(b.file) || Boolean(a.modId && a.modId === b.modId) || Boolean(a.project && a.project === b.project);

/**
 * Compare le serveur (`live`), la nouvelle version (`next`) et le contenu d'origine de l'ancienne (`base`).
 * Renvoie les chemins à retirer et à ajouter ([source dans next, destination dans live]) et un résumé.
 */
export async function planUpdate(live, next, base, nextSnap) {
  const level = levelName(live);
  const remove = [];
  const add = [];
  const at = (p) => path.join(live, p);

  // Racine : loader remplacé en bloc ; monde et fichiers propres au serveur gardés
  for (const name of await fsp.readdir(live)) if (rootKind(name, level) === 'loader') remove.push(name);
  for (const name of await fsp.readdir(next)) {
    const kind = rootKind(name, level);
    if (kind === 'loader' || (kind !== 'pack' && !fs.existsSync(at(name)))) add.push([name, name]);
  }

  // Mods : ceux de l'ancienne version partent, ceux ajoutés à la main restent sauf doublon
  const liveMods = await modEntries(live);
  const keptMods = [];
  for (const m of liveMods) {
    const fromPack = base.mods.some((b) => lower(b.file) === lower(m.file));
    if (fromPack || nextSnap.mods.some((n) => !n.missing && sameMod(n, m))) remove.push(`mods/${m.file}${m.disabled ? '.disabled' : ''}`);
    else keptMods.push(m.file);
  }
  for (const n of nextSnap.mods.filter((m) => !m.missing)) {
    const old = base.mods.find((b) => sameMod(b, n));
    const cur = liveMods.find((m) => (old && lower(old.file) === lower(m.file)) || sameMod(m, n));
    let disabled = n.disabled;
    if (cur && cur.disabled !== Boolean(old?.disabled)) disabled = cur.disabled; // activé / désactivé à la main
    else if (!cur && old && !old.missing) disabled = true; // supprimé à la main : ne pas le réactiver d'office
    const suffix = (off) => (off ? '.disabled' : '');
    add.push([`mods/${n.file}${suffix(n.disabled)}`, `mods/${n.file}${suffix(disabled)}`]);
  }

  // Autres fichiers : une config modifiée est gardée, la nouvelle version est déposée à côté
  const keptConfigs = [];
  for (const [p, sha] of Object.entries(nextSnap.files)) {
    const stat = await fsp.stat(at(p)).catch(() => null);
    if (!stat) {
      add.push([p, p]);
      continue;
    }
    const cur = stat.isFile() ? await sha1File(at(p)) : null;
    if (cur === sha) continue;
    if (cur && cur === base.files[p]) {
      remove.push(p);
      add.push([p, p]);
    } else if (sha !== base.files[p]) {
      keptConfigs.push(p);
      add.push([p, `${NEW_CONFIGS_DIR}/${p}`]);
    }
  }
  for (const [p, sha] of Object.entries(base.files)) {
    if (p in nextSnap.files || !fs.statSync(at(p), { throwIfNoEntry: false })?.isFile()) continue;
    if ((await sha1File(at(p))) === sha) remove.push(p);
  }
  if (fs.existsSync(at(NEW_CONFIGS_DIR))) remove.unshift(NEW_CONFIGS_DIR); // dépôt de la mise à jour précédente

  return { remove, add, keptMods, keptConfigs };
}

/** Échange les fichiers ; en cas d'erreur, tout est remis en place avant de la signaler. */
export async function applyPlan({ remove, add }, live, next, trash) {
  const moves = new Moves();
  try {
    for (const p of remove) await moves.move(path.join(live, p), path.join(trash, p));
    for (const [from, to] of add) await moves.move(path.join(next, from), path.join(live, to));
  } catch (e) {
    await moves.undo();
    throw e;
  }
  return moves;
}

// ---------- Mise à jour ----------
/** Contenu d'origine de la version installée : mémorisé, ou retrouvé en retéléchargeant cette version. */
async function installedPack(server, work, log) {
  const known = loadPack(server.id, server.pack.fileId);
  if (known) return known;
  const dir = path.join(work, 'base');
  const tmp = path.join(work, 'base-tmp');
  try {
    log(t('update_reading_old'));
    await fsp.mkdir(dir, { recursive: true });
    await fsp.mkdir(tmp, { recursive: true });
    const file = await cf.getFile(server.pack.modId, server.pack.fileId);
    const { usedServerPack, manifest } = await extractPack(file, server.pack.modId, dir, tmp, log);
    const snap = await snapshot(dir);
    if (!usedServerPack) snap.mods.push(...(await listPackMods(manifest.files || [])));
    return snap;
  } catch (e) {
    throw err('update_old_unknown', { error: e.message });
  }
}

/** La mise à jour peut-elle commencer ? Lève une erreur sinon. */
export function checkCanUpdate(server) {
  const inst = pm.getInstance(server.id);
  if (!server.pack) throw err('no_modpack', {}, 400);
  if (!server.installed) throw err('not_installed', {}, 409);
  if (inst.backupInProgress) throw err('backup_in_progress', {}, 409);
  if (!['running', 'stopped', 'crashed', 'install-failed'].includes(inst.status)) throw err('already_busy', { status: inst.status }, 409);
}

/**
 * Passe un serveur à la version `fileId` de son modpack. S'il tourne, il est arrêté puis relancé.
 * L'échec est enregistré dans `updateError` ; le serveur garde alors son ancienne version.
 */
export async function updatePack(server, { fileId, version }) {
  checkCanUpdate(server);
  const inst = pm.getInstance(server.id);
  const log = (l) => inst.log(l);
  const wasRunning = Boolean(inst.proc);
  const work = path.join(TMP_DIR, `${server.id}.up`);
  const next = path.join(work, 'new');
  const from = server.pack.version || String(server.pack.fileId);
  let ok = false;

  updateServer(server.id, { updateError: null });
  if (wasRunning) {
    try {
      pm.sendCommand(server.id, `say ${t('update_say')}`);
    } catch {
      /* arrêté entre-temps */
    }
    await pm.stop(server.id);
  }
  inst.setStatus('installing');
  log(t('update_started', { from, to: version }));
  try {
    await fsp.rm(work, { recursive: true, force: true });
    await fsp.mkdir(next, { recursive: true });
    const pack = { ...server.pack, fileId, version };
    const { result, projects } = await installPack({ ...server, dir: next, pack }, log, { reuseDir: path.join(server.dir, 'mods') });
    // Téléchargement raté (réseau) : mieux vaut ne rien changer que retirer un mod du monde
    const failed = result.missingMods.filter((m) => m.error);
    if (failed.length) throw err('update_mods_failed', { names: failed.map((m) => m.name).join(', ') });
    const nextSnap = await snapshot(next, { projects, missing: result.missingMods });

    const base = await installedPack(server, work, log);
    for (const m of server.missingMods || []) {
      if (!m.fileName) continue;
      const known = base.mods.find((b) => lower(b.file) === lower(m.fileName));
      if (known) known.missing = true;
      else base.mods.push({ file: m.fileName, modId: null, project: m.modId, missing: true });
    }
    const plan = await planUpdate(server.dir, next, base, nextSnap);

    const backup = await createFullBackup(server);
    updateServer(server.id, { updating: backup }); // panel fermé pendant l'échange : restauré au démarrage
    const moves = await applyPlan(plan, server.dir, next, path.join(work, 'old'));
    try {
      savePack(server.id, fileId, nextSnap);
      // Java choisi à la main : gardé tant que la version de Minecraft ne change pas
      if (result.mcVersion === server.mcVersion) delete result.javaPath;
      updateServer(server.id, {
        ...result,
        pack,
        updating: null,
        lastUpdate: { from, to: version, date: new Date().toISOString(), backup, keptMods: plan.keptMods, keptConfigs: plan.keptConfigs },
      });
    } catch (e) {
      await moves.undo();
      throw e;
    }
    if (plan.keptMods.length) log(t('update_kept_mods', { n: plan.keptMods.length, names: plan.keptMods.join(', ') }));
    if (plan.keptConfigs.length) log(t('update_kept_configs', { n: plan.keptConfigs.length, folder: NEW_CONFIGS_DIR, names: plan.keptConfigs.join(', ') }));
    log(t('update_done', { version }));
    ok = true;
  } catch (e) {
    updateServer(server.id, { updating: null, updateError: e.message });
    log(t('pack_update_failed', { error: e.message }));
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
    inst.setStatus('stopped');
  }

  if (!wasRunning) return ok;
  // Un mod à ajouter à la main manque : démarrer sans lui effacerait ses blocs et objets du monde
  if (ok && getServer(server.id).missingMods.length) {
    log(t('update_not_restarted'));
    return ok;
  }
  try {
    pm.start(await ensureServerJava(getServer(server.id), log));
  } catch (e) {
    log(`[Panel] ${e.message}`);
  }
  return ok;
}

/** Au démarrage du panel : remet en état les serveurs dont la mise à jour a été interrompue pendant l'échange. */
export async function recoverUpdates() {
  for (const s of listServers().filter((x) => x.updating)) {
    try {
      await restoreBackup(s, s.updating, { keepWorld: false });
      updateServer(s.id, { updating: null, updateError: t('update_interrupted') });
    } catch (e) {
      updateServer(s.id, { updateError: t('update_recover_failed', { name: s.updating, error: e.message }) });
    }
  }
}
