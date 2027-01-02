// Recherche et fichiers des mods et plugins de Modrinth. API publique, sans clé.
// Complément aussi à CurseForge : Modrinth indique si un mod fonctionne côté serveur (`server_side`),
// alors que l'étiquette « Client » de CurseForge est facultative.
import { err } from './i18n.js';

const BASE = 'https://api.modrinth.com/v2';
const PAGE_SIZE = 20;

async function mr(pathAndQuery, body) {
  const res = await fetch(BASE + pathAndQuery, {
    method: body ? 'POST' : 'GET',
    headers: { 'User-Agent': 'modpack-panel', Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw Object.assign(new Error(`Modrinth HTTP ${res.status}`), { status: res.status });
  return res.json();
}

export const simplify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Parmi des mods ({ key, sha1, slug, name }), renvoie les `key` de ceux que Modrinth déclare
 * inutilisables sur un serveur. Un mod est reconnu par l'empreinte de son fichier, sinon par
 * le même identifiant d'URL et un nom qui concorde.
 */
export async function findClientOnly(items) {
  const hashes = items.map((it) => it.sha1).filter(Boolean);
  const versions = hashes.length ? await mr('/version_files', { hashes, algorithm: 'sha1' }) : {};
  const idOf = (it) => versions[it.sha1]?.project_id;

  const ids = [...new Set(items.map((it) => idOf(it) || it.slug).filter(Boolean))];
  const projects = [];
  for (let i = 0; i < ids.length; i += 100) {
    projects.push(...(await mr(`/projects?ids=${encodeURIComponent(JSON.stringify(ids.slice(i, i + 100)))}`)));
  }

  const sameName = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));
  const clientOnly = items.filter((it) => {
    const id = idOf(it);
    const project = projects.find((p) => (id ? p.id === id : p.slug === it.slug && sameName(simplify(p.title), simplify(it.name))));
    return project?.server_side === 'unsupported';
  });
  return new Set(clientOnly.map((it) => it.key));
}

// ---------- Recherche et installation depuis le panel ----------
async function ask(pathAndQuery, body) {
  try {
    return await mr(pathAndQuery, body);
  } catch (e) {
    if (e.status === 404) throw err('mod_project_not_found', {}, 404);
    throw err('software_unreachable', { host: 'modrinth.com', error: e.cause?.message || e.message }, 502);
  }
}
const pageUrl = (p) => `https://modrinth.com/project/${p.slug || p.project_id || p.id}`;
const param = (v) => encodeURIComponent(JSON.stringify(v));

/** Mods ou plugins compatibles avec `target` ({ loaders, mc }) ; ceux réservés aux joueurs sont écartés. */
export async function searchProjects(target, query, offset = 0) {
  const facets = [target.loaders.map((l) => `categories:${l}`), [`versions:${target.mc}`], ['server_side!=unsupported']];
  if (!target.plugins) facets.push(['project_type:mod']);
  const data = await ask(
    `/search?query=${encodeURIComponent(query)}&facets=${param(facets)}&index=${query ? 'relevance' : 'downloads'}&limit=${PAGE_SIZE}&offset=${offset}`,
  );
  return {
    results: data.hits.map((h) => ({
      id: h.project_id,
      slug: h.slug,
      name: h.title,
      summary: h.description,
      logo: h.icon_url || '',
      downloads: h.downloads,
      authors: h.author,
      url: pageUrl(h),
    })),
    more: offset + data.hits.length < data.total_hits,
  };
}

const jarOf = (v) => {
  const jars = v.files.filter((f) => /\.jar$/i.test(f.filename));
  return jars.find((f) => f.primary) || jars[0];
};

/** Version à installer parmi celles compatibles : la plus récente version stable, sinon la plus récente tout court. */
export function pickVersion(versions) {
  const usable = versions.filter(jarOf).sort((a, b) => new Date(b.date_published) - new Date(a.date_published));
  return usable.find((v) => v.version_type === 'release') || usable[0] || null;
}

/** Projet et fichier à installer pour `target`. `versionId` : version précise exigée par un autre mod. */
export async function resolveProject(target, { id, versionId }) {
  const fits = (v) => v.game_versions.includes(target.mc) && v.loaders.some((l) => target.loaders.includes(l));
  let pinned = null;
  if (versionId) {
    pinned = await ask(`/version/${encodeURIComponent(versionId)}`);
    id = pinned.project_id;
    if (!fits(pinned) || !jarOf(pinned)) pinned = null;
  }
  const project = await ask(`/project/${encodeURIComponent(id)}`);
  const version =
    pinned ||
    pickVersion(await fetchVersions(target, project.id));
  const file = version && jarOf(version);
  const related = (type) => (version?.dependencies || []).filter((d) => d.dependency_type === type);
  return {
    id: project.id,
    slug: project.slug,
    name: project.title,
    url: pageUrl(project),
    version: version?.version_number,
    forPlayers: !target.plugins && project.client_side === 'required',
    file: file && { name: file.filename, url: file.url, size: file.size, algo: 'sha512', hash: file.hashes.sha512 },
    requires: related('required').map((d) => ({ id: d.project_id, versionId: d.version_id, name: d.file_name })),
    conflicts: related('incompatible').map((d) => d.project_id).filter(Boolean),
  };
}

const versionBySha1 = new Map(); // empreinte -> version, ou null si Modrinth ne connaît pas le fichier

/** Version Modrinth de fichiers, d'après leur empreinte : Map sha1 -> { project, number, type, date }, ou null. */
export async function versionsOf(hashes) {
  const unknown = hashes.filter((h) => !versionBySha1.has(h));
  if (unknown.length) {
    const found = await ask('/version_files', { hashes: unknown, algorithm: 'sha1' });
    for (const h of unknown) {
      const v = found[h];
      versionBySha1.set(h, v ? { project: v.project_id, number: v.version_number, type: v.version_type, date: v.date_published } : null);
    }
  }
  return new Map(hashes.map((h) => [h, versionBySha1.get(h)]));
}

const STABILITY = ['release', 'beta', 'alpha'];
const fetchVersions = (target, id) =>
  ask(`/project/${id}/version?loaders=${param(target.loaders)}&game_versions=${param([target.mc])}&include_changelog=false`);

/** Version plus récente que `current` (voir versionsOf) et au moins aussi stable, parmi celles du projet ; null sinon. */
export function pickNewer(versions, current) {
  const level = Math.max(0, STABILITY.indexOf(current.type));
  const newer = versions.filter(
    (v) => jarOf(v) && new Date(v.date_published) > new Date(current.date) && v.version_number !== current.number && STABILITY.indexOf(v.version_type) <= level,
  );
  return newer.sort((a, b) => new Date(b.date_published) - new Date(a.date_published))[0] || null;
}

/** Nouvelle version d'un mod installé : { id, number }, ou null. */
export async function findUpdate(target, current) {
  const v = pickNewer(await fetchVersions(target, current.project), current);
  return v && { id: v.id, number: v.version_number };
}
