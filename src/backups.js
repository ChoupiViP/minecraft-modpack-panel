// Sauvegardes du monde (zip), restauration et planification automatique.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import archiver from 'archiver';
import { BACKUPS_DIR, TMP_DIR, getServer, listServers, updateServer } from './store.js';
import { getInstance, isBusy, sendCommand, events } from './process-manager.js';
import { extractZip, setProperties, Moves } from './util.js';
import { levelName as readLevel, loadPack, savePack, forgetPack } from './pack-files.js';
import { t, err } from './i18n.js';

const NAME_RE = /^(auto|manual|manuel|update)-[\w.-]+\.zip$/; // "manuel" : anciennes sauvegardes

/** Sauvegarde du serveur entier (avant une mise à jour du modpack), et pas seulement du monde. */
const isFull = (name) => name.startsWith('update-');
const KEEP_FULL = 3;
// Fiche du serveur enregistrée à côté d'une sauvegarde complète
const PACK_FIELDS = ['pack', 'mcVersion', 'loader', 'missingMods', 'missingChecked', 'javaPath'];
const infoPath = (file) => file.replace(/\.zip$/, '.json');
// Inutiles pour relancer le serveur : hors de la sauvegarde complète, et gardés lors d'une restauration
const SKIPPED_RE = /^(logs|crash-reports|.*\.before-restore)$/;

function backupDir(id) {
  return path.join(BACKUPS_DIR, id);
}

export function backupPath(id, name) {
  if (!NAME_RE.test(name)) throw err('backup_invalid_name', {}, 400);
  return path.join(backupDir(id), name);
}

function levelName(server) {
  return readLevel(server.dir);
}

/** Dossiers du monde : Paper range le Nether et l'End à part (world_nether, world_the_end). */
const worldDirs = (level) => [level, `${level}_nether`, `${level}_the_end`];

export async function listBackups(id) {
  const dir = backupDir(id);
  if (!fs.existsSync(dir)) return [];
  const names = (await fsp.readdir(dir)).filter((n) => NAME_RE.test(n));
  const list = await Promise.all(
    names.map(async (name) => {
      const st = await fsp.stat(path.join(dir, name));
      return { name, size: st.size, date: st.mtime.toISOString(), auto: name.startsWith('auto-'), full: isFull(name) };
    }),
  );
  return list.sort((a, b) => b.date.localeCompare(a.date));
}

const timestamp = () => new Date().toISOString().replace(/[:T]/g, '-').replace(/\..+/, '');

/** Sauvegarde tout le dossier du serveur (arrêté) : monde, mods, configs et loader. Garde les 3 dernières. */
export async function createFullBackup(server) {
  const inst = getInstance(server.id);
  if (inst.proc) throw err('stop_first', {}, 409);
  if (inst.backupInProgress) throw err('backup_in_progress', {}, 409);
  inst.backupInProgress = true;
  const name = `update-${timestamp()}.zip`;
  const dest = path.join(backupDir(server.id), name);
  inst.log(t('backup_started', { name }));
  try {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const info = Object.fromEntries(PACK_FIELDS.map((k) => [k, server[k] ?? null]));
    await fsp.writeFile(infoPath(dest), JSON.stringify({ server: info, contents: loadPack(server.id, server.pack?.fileId) }));
    await writeZip(dest, (archive) =>
      archive.directory(server.dir, false, (entry) => {
        if (SKIPPED_RE.test(entry.name.split(/[\\/]/)[0]) || path.basename(entry.name) === 'session.lock') return false;
        if (/\.(jar|zip|mca|png|ogg)(\.disabled)?$/i.test(entry.name)) entry.store = true; // déjà compressés
        return entry;
      }),
    );
    inst.log(t('backup_done', { size: ((await fsp.stat(dest)).size / 1048576).toFixed(1) }));
  } catch (e) {
    for (const f of [dest, dest + '.part', infoPath(dest)]) await fsp.rm(f, { force: true }).catch(() => {});
    inst.log(t('backup_failed', { error: e.message }));
    events.emit('backup-failed', { id: server.id, error: e.message });
    throw e;
  } finally {
    inst.backupInProgress = false;
  }
  const old = (await listBackups(server.id)).filter((b) => b.full && b.name !== name);
  for (const b of old.slice(KEEP_FULL - 1)) await deleteBackup(server.id, b.name);
  return name;
}

export async function createBackup(server, { auto = false } = {}) {
  const inst = getInstance(server.id);
  if (inst.backupInProgress) throw err('backup_in_progress', {}, 409);
  const level = levelName(server);
  const worldDir = path.join(server.dir, level);
  if (!fs.existsSync(worldDir)) throw err('no_world', { level }, 409);

  inst.backupInProgress = true;
  const running = inst.status === 'running' && inst.proc;
  const stamp = timestamp();
  const name = `${auto ? 'auto' : 'manual'}-${stamp}.zip`;
  const dest = path.join(backupDir(server.id), name);
  await fsp.mkdir(path.dirname(dest), { recursive: true });

  inst.log(t('backup_started', { name }));
  try {
    if (running) {
      sendCommand(server.id, 'save-off');
      // Seule cette dernière ligne compte : « All chunks are saved » arrive avant que tout soit écrit
      const saved = inst.waitForLine(/Saved the (game|world)/i, 60_000);
      sendCommand(server.id, 'save-all flush');
      await saved.catch(() => inst.log(t('backup_no_confirm')));
    }
    await zipDirs(server.dir, worldDirs(level), dest);
    const size = (await fsp.stat(dest)).size;
    inst.log(t('backup_done', { size: (size / 1048576).toFixed(1) }));
  } catch (e) {
    await fsp.rm(dest + '.part', { force: true }).catch(() => {});
    inst.log(t('backup_failed', { error: e.message }));
    events.emit('backup-failed', { id: server.id, error: e.message });
    throw e;
  } finally {
    if (running && inst.proc) sendCommand(server.id, 'save-on');
    inst.backupInProgress = false;
    inst.lastAutoBackup = Date.now();
  }
  if (auto) await prune(server);
  return name;
}

function zipDirs(root, dirs, dest) {
  return writeZip(dest, (archive) => {
    for (const d of dirs.filter((name) => fs.existsSync(path.join(root, name)))) {
      // session.lock est verrouillé par le serveur sous Windows
      archive.glob('**/*', { cwd: path.join(root, d), dot: true, ignore: ['session.lock'] }, { prefix: d });
    }
  });
}

/** Un fichier remplacé pendant la copie (le serveur écrit encore) bloquerait l'archive : on recommence. */
async function writeZip(dest, addFiles) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await tryWriteZip(dest, addFiles);
    } catch (e) {
      if (e.code !== 'ENOENT' || attempt === 4) throw e;
      await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
}

function tryWriteZip(dest, addFiles) {
  return new Promise((resolve, reject) => {
    const tmp = dest + '.part';
    const out = fs.createWriteStream(tmp);
    const archive = archiver('zip', { zlib: { level: 6 } });
    let failure = null;
    const fail = (e) => {
      if (failure) return;
      failure = e;
      archive.abort();
      out.destroy(); // « close » suit : le fichier est alors libéré (Windows)
    };
    out.on('close', () => (failure ? reject(failure) : fsp.rename(tmp, dest).then(resolve, reject)));
    out.on('error', fail);
    archive.on('error', fail);
    archive.on('warning', fail);
    archive.pipe(out);
    addFiles(archive);
    archive.finalize();
  });
}

async function prune(server) {
  const keep = Math.max(1, Number(server.autoBackup?.keep) || 10);
  const autos = (await listBackups(server.id)).filter((b) => b.auto);
  for (const b of autos.slice(keep)) {
    await fsp.rm(path.join(backupDir(server.id), b.name), { force: true });
  }
}

export async function deleteBackup(id, name) {
  const file = backupPath(id, name);
  await fsp.rm(file, { force: true });
  if (isFull(name)) await fsp.rm(infoPath(file), { force: true });
}

/** Remet tout le serveur (fichiers et version du modpack) dans l'état d'une sauvegarde complète. */
async function restoreFull(server, file, keepWorld) {
  const level = levelName(server);
  const work = path.join(TMP_DIR, `${server.id}.restore`);
  const next = path.join(work, 'new');
  const old = path.join(work, 'old');
  const { server: info, contents } = JSON.parse(await fsp.readFile(infoPath(file), 'utf8'));
  await fsp.rm(work, { recursive: true, force: true });
  await extractZip(file, next);
  await fsp.mkdir(server.dir, { recursive: true });
  const moves = new Moves();
  try {
    for (const name of await fsp.readdir(server.dir)) {
      if (!SKIPPED_RE.test(name)) await moves.move(path.join(server.dir, name), path.join(old, name));
    }
    for (const name of await fsp.readdir(next)) await moves.move(path.join(next, name), path.join(server.dir, name));
    updateServer(server.id, { ...info, lastUpdate: null, updateError: null, updating: null });
  } catch (e) {
    await moves.undo();
    throw e;
  }
  if (contents) savePack(server.id, contents.fileId, contents);
  else forgetPack(server.id);
  setProperties(path.join(server.dir, 'server.properties'), { 'server-port': server.port });
  const oldWorld = path.join(old, level);
  if (keepWorld && fs.existsSync(oldWorld)) {
    const previous = path.join(server.dir, `${level}.before-restore`);
    await fsp.rm(previous, { recursive: true, force: true });
    await new Moves().move(oldWorld, previous);
  }
  await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
}

/** Remplace les dossiers du monde présents dans la sauvegarde ; en cas d'erreur, le monde actuel est remis en place. */
async function restoreWorld(server, file, level) {
  const work = path.join(TMP_DIR, `${server.id}.restore`);
  await fsp.rm(work, { recursive: true, force: true });
  const moves = new Moves();
  try {
    await extractZip(file, work);
    await fsp.mkdir(server.dir, { recursive: true });
    const found = worldDirs(level).filter((d) => fs.existsSync(path.join(work, d)));
    // Monde renommé depuis la sauvegarde (level-name) : on remet ce qu'elle contient
    for (const name of found.length ? found : await fsp.readdir(work)) {
      const current = path.join(server.dir, name);
      if (fs.existsSync(current)) {
        await fsp.rm(`${current}.before-restore`, { recursive: true, force: true });
        await moves.move(current, `${current}.before-restore`);
      }
      await moves.move(path.join(work, name), current);
    }
  } catch (e) {
    await moves.undo();
    throw e;
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Restaure une sauvegarde : le monde, ou tout le serveur si elle est complète.
 * L'ancien monde est conservé sous "<monde>.before-restore".
 */
export async function restoreBackup(server, name, { keepWorld = true } = {}) {
  const inst = getInstance(server.id);
  if (inst.proc || isBusy(server.id)) throw err('stop_before_restore', {}, 409);
  const file = backupPath(server.id, name);
  if (!fs.existsSync(file)) throw err('backup_not_found', {}, 404);
  const level = levelName(server);
  inst.setStatus('restoring');
  try {
    inst.log(t('restore_started', { name }));
    if (isFull(name)) {
      await restoreFull(server, file, keepWorld);
      inst.log(t('restore_done', { folder: `${level}.before-restore` }));
      return;
    }
    await restoreWorld(server, file, level);
    inst.log(t('restore_done', { folder: `${level}.before-restore` }));
  } finally {
    inst.setStatus('stopped');
  }
}

/** Vérifie chaque minute si une sauvegarde automatique est due (uniquement serveurs en marche). */
export function startScheduler() {
  setInterval(async () => {
    for (const { id } of listServers()) {
      const server = getServer(id);
      const inst = getInstance(id);
      const cfg = server.autoBackup;
      if (!cfg?.enabled || inst.status !== 'running' || inst.backupInProgress) continue;
      const intervalMs = Math.max(0.25, Number(cfg.intervalHours) || 6) * 3_600_000;
      const last = Math.max(inst.lastAutoBackup || 0, inst.startedAt || 0);
      if (Date.now() - last < intervalMs) continue;
      createBackup(server, { auto: true }).catch(() => {});
    }
  }, 60_000).unref();
}
