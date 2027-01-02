// Client minimal de l'API CurseForge (https://docs.curseforge.com/rest-api/)
//
// Certaines clés API n'ont pas accès à toutes les routes (ex : /mods/search et /mods/{id}/files
// renvoient 403 alors que le reste fonctionne). Dans ce cas, le panel se rabat sur des routes
// autorisées : modpacks mis en avant, recherche par ID de projet, versions tirées de la fiche du modpack.
import { getSettings } from './store.js';
import { err } from './i18n.js';

const BASE = 'https://api.curseforge.com/v1';
const GAME_MINECRAFT = 432;
const CLASS_MODPACK = 4471;
export const CLASS_MOD = 6;
export const HASH_SHA1 = 1;
const RESTRICTED = Symbol('restricted');

async function cf(pathAndQuery, { method = 'GET', body, allowRestricted = false } = {}) {
  const key = getSettings().curseforgeApiKey;
  if (!key) throw err('NO_API_KEY', {}, 400);
  const res = await fetch(BASE + pathAndQuery, {
    method,
    headers: { 'x-api-key': key, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 403) {
    if (allowRestricted) return RESTRICTED;
    throw err('API_KEY_REFUSED', {}, 400);
  }
  if (res.status === 404) throw err('cf_not_found', {}, 404);
  if (!res.ok) throw err('cf_http', { status: res.status, path: pathAndQuery });
  return (await res.json()).data;
}

const toPack = (m) => ({
  id: m.id,
  name: m.name,
  summary: m.summary,
  logo: m.logo?.thumbnailUrl,
  downloads: m.downloadCount,
  authors: m.authors?.map((a) => a.name).join(', '),
  url: m.links?.websiteUrl,
  gameVersions: [...new Set(m.latestFilesIndexes?.map((f) => f.gameVersion))].slice(0, 5),
});

/** Modpacks mis en avant / populaires / récemment mis à jour (route accessible à toutes les clés). */
async function featuredModpacks() {
  const data = await cf('/mods/featured', { method: 'POST', body: { gameId: GAME_MINECRAFT, excludedModIds: [], gameVersionTypeId: null } });
  const seen = new Map();
  for (const m of [...(data.featured || []), ...(data.popular || []), ...(data.recentlyUpdated || [])]) {
    if (m.classId === CLASS_MODPACK && !seen.has(m.id)) seen.set(m.id, m);
  }
  return [...seen.values()].sort((a, b) => b.downloadCount - a.downloadCount);
}

/** Extrait un ID de projet d'une saisie : "715572" ou une URL contenant ?projectId= / /projects/715572. */
function parseProjectId(query) {
  const q = String(query || '').trim();
  if (/^\d{3,9}$/.test(q)) return Number(q);
  const m = q.match(/(?:projectId=|\/projects\/)(\d{3,9})/i);
  return m ? Number(m[1]) : null;
}

/**
 * Recherche de modpacks. Renvoie { results, restricted } : `restricted` indique que la recherche
 * complète n'est pas autorisée pour cette clé (résultats = modpacks mis en avant filtrés).
 */
export async function searchModpacks(query, gameVersion) {
  const projectId = parseProjectId(query);
  if (projectId) {
    const mod = await cf(`/mods/${projectId}`);
    if (mod.classId !== CLASS_MODPACK) throw err('cf_not_modpack', {}, 400);
    return { results: [toPack(mod)], restricted: false };
  }

  const params = new URLSearchParams({
    gameId: GAME_MINECRAFT,
    classId: CLASS_MODPACK,
    searchFilter: query || '',
    sortField: '2', // popularité
    sortOrder: 'desc',
    pageSize: '30',
  });
  if (gameVersion) params.set('gameVersion', gameVersion);
  const mods = await cf(`/mods/search?${params}`, { allowRestricted: true });
  if (mods !== RESTRICTED) return { results: mods.map(toPack), restricted: false };

  // Recherche non autorisée : filtrage local des modpacks mis en avant
  const q = String(query || '').trim().toLowerCase();
  const packs = (await featuredModpacks()).filter(
    (m) =>
      (!q || m.name.toLowerCase().includes(q) || m.slug?.includes(q.replace(/\s+/g, '-'))) &&
      (!gameVersion || m.latestFilesIndexes?.some((f) => f.gameVersion === gameVersion)),
  );
  return { results: packs.map(toPack), restricted: true };
}

const toFile = (f) => ({
  id: f.id,
  name: f.displayName,
  date: f.fileDate,
  gameVersions: f.gameVersions,
  hasServerPack: Boolean(f.serverPackFileId),
  releaseType: f.releaseType, // 1 release, 2 beta, 3 alpha
});

export async function getModpackFiles(modId) {
  let files = await cf(`/mods/${modId}/files?pageSize=50`, { allowRestricted: true });
  if (files === RESTRICTED) {
    // Liste complète non autorisée : on reconstruit à partir des dernières versions de la fiche
    const mod = await cf(`/mods/${modId}`);
    const ids = [...new Set([...(mod.latestFiles || []).map((f) => f.id), ...(mod.latestFilesIndexes || []).map((f) => f.fileId)])];
    files = ids.length ? await cf('/mods/files', { method: 'POST', body: { fileIds: ids } }) : [];
  }
  return files
    .filter((f) => !f.isServerPack)
    .sort((a, b) => new Date(b.fileDate) - new Date(a.fileDate))
    .map(toFile);
}

export const getMod = (modId) => cf(`/mods/${modId}`);
export const getFile = (modId, fileId) => cf(`/mods/${modId}/files/${fileId}`);
export const getFiles = (fileIds) => cf('/mods/files', { method: 'POST', body: { fileIds } });
export const getMods = (modIds) => cf('/mods', { method: 'POST', body: { modIds } });

// ---------- Mods, pour la recherche depuis l'onglet Mods ----------
const LOADER_TYPES = { forge: 1, fabric: 4, quilt: 5, neoforge: 6 };
const REQUIRED = 3;
const INCOMPATIBLE = 5;
const MOD_PAGE = 20;

/** Mods compatibles avec `target` ({ loaders, mc }). `restricted` : la clé API n'autorise pas la recherche. */
export async function searchMods(target, query, offset = 0) {
  const projectId = parseProjectId(query);
  if (projectId) {
    const mod = await cf(`/mods/${projectId}`);
    if (mod.classId !== CLASS_MOD) throw err('mod_project_not_found', {}, 404);
    return { results: [{ ...toPack(mod), slug: mod.slug }], more: false };
  }
  const params = new URLSearchParams({
    gameId: GAME_MINECRAFT,
    classId: CLASS_MOD,
    searchFilter: query,
    gameVersion: target.mc,
    modLoaderType: LOADER_TYPES[target.loaders[0]],
    sortField: '2', // popularité
    sortOrder: 'desc',
    pageSize: MOD_PAGE,
    index: offset,
  });
  const mods = await cf(`/mods/search?${params}`, { allowRestricted: true });
  if (mods === RESTRICTED) return { results: [], more: false, restricted: true };
  return { results: mods.map((m) => ({ ...toPack(m), slug: m.slug })), more: mods.length === MOD_PAGE };
}

/** Fichier le plus récent pour `target`, stable si possible, d'après l'index de la fiche (lisible avec toutes les clés). */
export function pickModFile(indexes, target) {
  const types = target.loaders.map((l) => LOADER_TYPES[l]);
  // Les anciens mods Forge n'indiquent pas leur loader
  const fits = (f) => f.gameVersion === target.mc && (f.modLoader ? types.includes(f.modLoader) : types.includes(LOADER_TYPES.forge));
  const files = (indexes || []).filter(fits).sort((a, b) => b.fileId - a.fileId);
  return files.find((f) => f.releaseType === 1) || files[0] || null;
}

/** Mod et fichier à installer pour `target` (même forme que resolveProject de Modrinth). */
export async function resolveMod(target, { id }) {
  const mod = await cf(`/mods/${Number(id)}`);
  if (mod.classId !== CLASS_MOD) throw err('mod_project_not_found', {}, 404);
  const index = pickModFile(mod.latestFilesIndexes, target);
  const file = index && (await getFile(mod.id, index.fileId));
  const related = (type) => (file?.dependencies || []).filter((d) => d.relationType === type);
  return {
    id: mod.id,
    slug: mod.slug,
    name: mod.name,
    // Certains auteurs interdisent le téléchargement par l'API : lien vers le fichier à prendre à la main
    url: file && mod.links?.websiteUrl ? `${mod.links.websiteUrl}/files/${file.id}` : mod.links?.websiteUrl,
    version: file?.displayName,
    gameVersions: file?.gameVersions,
    blocked: Boolean(file && !file.downloadUrl),
    file: file && {
      name: file.fileName,
      url: file.downloadUrl,
      size: file.fileLength,
      algo: 'sha1',
      hash: file.hashes?.find((h) => h.algo === HASH_SHA1)?.value,
    },
    requires: related(REQUIRED).map((d) => ({ id: d.modId })),
    conflicts: related(INCOMPATIBLE).map((d) => d.modId),
  };
}
