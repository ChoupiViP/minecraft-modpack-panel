// Complément à CurseForge : Modrinth indique si un mod fonctionne côté serveur (`server_side`),
// alors que l'étiquette « Client » de CurseForge est facultative. API publique, sans clé.
const BASE = 'https://api.modrinth.com/v2';

async function mr(pathAndQuery, body) {
  const res = await fetch(BASE + pathAndQuery, {
    method: body ? 'POST' : 'GET',
    headers: { 'User-Agent': 'modpack-panel', Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Modrinth HTTP ${res.status}`);
  return res.json();
}

const simplify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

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
