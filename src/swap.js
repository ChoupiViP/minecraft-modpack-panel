// Remplacement des fichiers du panel lors d'une mise à jour, avec retour arrière.
// Dossier .update/ : new/ = version préparée, previous/ = version remplacée, result.json = résultat.
// Ce format est relu par launcher.js, qui peut être d'une version plus ancienne : ne pas le changer à la légère.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/** Jamais remplacés : données, configuration locale, dépôt git. */
const KEEP = new Set(['data', 'panel-config.cmd', '.git', '.update']);

export const updatePaths = (root) => {
  const dir = path.join(root, '.update');
  return { dir, staged: path.join(dir, 'new'), previous: path.join(dir, 'previous'), result: path.join(dir, 'result.json') };
};

/** Déplace en réessayant : sous Windows, un antivirus peut verrouiller un fichier quelques instants. */
async function move(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fsp.rename(from, to);
    } catch (e) {
      if (attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

const remove = (p) => fsp.rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });

/** Met en place la version préparée. En cas d'échec, l'ancienne version est remise avant de lever l'erreur. */
export async function swapIn(root) {
  const { staged, previous } = updatePaths(root);
  await remove(previous);
  await fsp.mkdir(previous, { recursive: true });
  const undo = [];
  try {
    for (const name of await fsp.readdir(staged)) {
      if (KEEP.has(name)) continue;
      const current = path.join(root, name);
      if (fs.existsSync(current)) {
        await move(current, path.join(previous, name));
        undo.push([path.join(previous, name), current]);
      }
      await move(path.join(staged, name), current);
      undo.push([current, path.join(staged, name)]);
    }
  } catch (e) {
    for (const [from, to] of undo.reverse()) await move(from, to);
    throw e;
  }
  await remove(staged).catch(() => {});
}

/** Remet la version remplacée par la dernière mise à jour. */
export async function restorePrevious(root) {
  const { previous } = updatePaths(root);
  for (const name of await fsp.readdir(previous)) {
    await remove(path.join(root, name));
    await move(path.join(previous, name), path.join(root, name));
  }
}

export function readResult(root) {
  try {
    return JSON.parse(fs.readFileSync(updatePaths(root).result, 'utf8'));
  } catch {
    return null;
  }
}

export function writeResult(root, result) {
  const { dir, result: file } = updatePaths(root);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...result }));
}
