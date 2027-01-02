// Serveurs sans modpack : Vanilla (Mojang), Paper (plugins) et Fabric (mods), depuis leurs sites officiels.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { installLoader } from './installer.js';
import { ensureJavaFor } from './java.js';
import { download, mcAtLeast, setProperties } from './util.js';
import { t, err } from './i18n.js';

const MOJANG = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const PAPER = 'https://fill.papermc.io/v3/projects/paper';
const FABRIC = 'https://meta.fabricmc.net/v2/versions';
const HEADERS = { 'User-Agent': 'modpack-panel', Accept: 'application/json' };
const JAR = 'server.jar';
const isRelease = (v) => /^\d+(\.\d+)+$/.test(v);

async function json(url) {
  let res;
  try {
    res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw err('software_unreachable', { host: new URL(url).host, error: e.cause?.message || e.message }, 502);
  }
  if (!res.ok) throw err('software_unreachable', { host: new URL(url).host, error: `HTTP ${res.status}` }, 502);
  return res.json();
}

/** Télécharge un .jar et vérifie son empreinte. */
export async function downloadJar(url, dest, algo, expected, log) {
  await download(url, dest, { headers: HEADERS, onProgress: (pct) => log(`  ${pct}%`) });
  const sum = crypto.createHash(algo).update(await fsp.readFile(dest)).digest('hex');
  if (expected && sum !== expected) {
    await fsp.rm(dest, { force: true });
    throw err('software_checksum');
  }
}

// ---------- Faille Log4Shell (CVE-2021-44228) : un simple message de chat permettait de prendre le contrôle du serveur ----------
// Minecraft 1.18.1 la corrige. Avant, Mojang n'a pas republié ses anciens serveurs : il faut les protéger au lancement.
const LOG4J_FILE = 'log4j2-panel.xml';
const LOG4J_CONFIG = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Protection contre la faille Log4Shell : ne pas supprimer. -->
<Configuration status="WARN">
  <Appenders>
    <Console name="SysOut" target="SYSTEM_OUT">
      <PatternLayout pattern="[%d{HH:mm:ss}] [%t/%level]: %msg{nolookups}%n"/>
    </Console>
    <RollingRandomAccessFile name="File" fileName="logs/latest.log" filePattern="logs/%d{yyyy-MM-dd}-%i.log.gz">
      <PatternLayout pattern="[%d{HH:mm:ss}] [%t/%level]: %msg{nolookups}%n"/>
      <Policies>
        <TimeBasedTriggeringPolicy/>
        <OnStartupTriggeringPolicy/>
      </Policies>
    </RollingRandomAccessFile>
  </Appenders>
  <Loggers>
    <Root level="info">
      <AppenderRef ref="SysOut"/>
      <AppenderRef ref="File"/>
    </Root>
  </Loggers>
</Configuration>
`;

/** Arguments Java à ajouter au lancement d'un serveur Vanilla touché par la faille (aucun pour les autres). */
export function safetyArgs(server) {
  const mc = server.mcVersion;
  if (server.software?.type !== 'vanilla' || !mc || mcAtLeast(mc, '1.18.1')) return [];
  if (mcAtLeast(mc, '1.17')) return ['-Dlog4j2.formatMsgNoLookups=true'];
  // Réécrit à chaque lancement : le fichier a pu être supprimé depuis l'onglet Fichiers
  fs.writeFileSync(path.join(server.dir, LOG4J_FILE), LOG4J_CONFIG);
  return [`-Dlog4j.configurationFile=${LOG4J_FILE}`];
}

// ---------- Versions de Minecraft proposées, de la plus récente à la plus ancienne ----------
const newestFirst = (a, b) => b.localeCompare(a, undefined, { numeric: true });
const branch = (v) => v.split('.').slice(0, 2).join('.');
const isStable = (build) => ['STABLE', 'RECOMMENDED'].includes(build.channel);

/** Paper n'a corrigé Log4Shell que dans la dernière version de chaque branche (1.16.5, 1.12.2…) : les autres sont écartées. */
export function safePaperVersions(all) {
  const versions = all.filter((v) => isRelease(v) && mcAtLeast(v, '1.8.8')).sort(newestFirst);
  return versions.filter((v, i) => mcAtLeast(v, '1.18.1') || versions.findIndex((o) => branch(o) === branch(v)) === i);
}

const paperBuilds = (mc) => json(`${PAPER}/versions/${encodeURIComponent(mc)}/builds`);

/** Build à installer : le plus récent parmi les stables, sinon le plus récent tout court. */
export function pickPaperBuild(builds) {
  const sorted = [...builds].sort((a, b) => b.id - a.id);
  return sorted.find(isStable) || sorted[0] || null;
}

const SOURCES = {
  vanilla: {
    async versions() {
      const { versions } = await json(MOJANG);
      // Avant 1.12, la protection contre Log4Shell ne s'applique pas
      return versions.filter((v) => v.type === 'release' && mcAtLeast(v.id, '1.12')).map((v) => ({ id: v.id }));
    },
    async install(dir, mc, log) {
      const entry = (await json(MOJANG)).versions.find((v) => v.id === mc);
      const jar = entry && (await json(entry.url)).downloads?.server;
      if (!jar) throw err('software_version_unknown', { mc }, 400);
      log(t('software_downloading', { name: `Minecraft ${mc}` }));
      await downloadJar(jar.url, path.join(dir, JAR), 'sha1', jar.sha1, log);
      return 'vanilla';
    },
  },
  paper: {
    async versions() {
      const list = safePaperVersions(Object.values((await json(PAPER)).versions).flat()).map((id) => ({ id }));
      // Juste après une sortie de Minecraft, Paper n'a que des builds expérimentaux : à ne pas proposer d'office
      for (const v of list.slice(0, 4)) {
        if ((await paperBuilds(v.id)).some(isStable)) break;
        v.experimental = true;
      }
      return list;
    },
    async install(dir, mc, log) {
      const build = pickPaperBuild(await paperBuilds(mc));
      const jar = build?.downloads?.['server:default'];
      if (!jar) throw err('software_version_unknown', { mc }, 400);
      if (!isStable(build)) log(t('paper_experimental', { mc }));
      log(t('software_downloading', { name: `Paper ${mc} (build ${build.id})` }));
      await downloadJar(jar.url, path.join(dir, JAR), 'sha256', jar.checksums?.sha256, log);
      await fsp.mkdir(path.join(dir, 'plugins'), { recursive: true });
      return `paper-${build.id}`;
    },
  },
  fabric: {
    async versions() {
      return (await json(`${FABRIC}/game`)).filter((v) => v.stable && isRelease(v.version)).map((v) => ({ id: v.version }));
    },
    async install(dir, mc, log) {
      const loaders = await json(`${FABRIC}/loader/${encodeURIComponent(mc)}`);
      const loader = (loaders.find((l) => l.loader.stable) || loaders[0])?.loader.version;
      if (!loader) throw err('software_version_unknown', { mc }, 400);
      await installLoader(dir, mc, `fabric-${loader}`, null, log);
      await fsp.mkdir(path.join(dir, 'mods'), { recursive: true });
      return `fabric-${loader}`;
    },
  },
};

const CACHE_MS = 10 * 60_000;
const cache = new Map(); // type -> { at, versions }

/** Versions installables d'un type de serveur : [{ id, experimental? }]. */
export async function listVersions(type) {
  if (!Object.hasOwn(SOURCES, type)) throw err('software_unknown', {}, 400);
  const hit = cache.get(type);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.versions;
  const versions = await SOURCES[type].versions();
  cache.set(type, { at: Date.now(), versions });
  return versions;
}

/** Vérifie le type et la version demandés ; renvoie la valeur à enregistrer dans la fiche du serveur. */
export async function checkSoftware({ type, version } = {}) {
  const versions = await listVersions(String(type));
  if (!versions.some((v) => v.id === version)) throw err('software_version_unknown', { mc: String(version) }, 400);
  return { type, version };
}

/** Installe le serveur dans `server.dir`, sans toucher à sa fiche : le résultat est renvoyé (comme installPack). */
export async function installSoftware(server, log) {
  const { type, version } = server.software;
  const { dir } = server;
  let { javaPath } = server;
  try {
    javaPath = (await ensureJavaFor(version, log)) || javaPath;
    log(t('java_used', { path: javaPath }));
  } catch (e) {
    log(t('java_auto_failed', { error: e.message }));
  }
  const loader = await SOURCES[type].install(dir, version, log);
  fs.writeFileSync(path.join(dir, 'eula.txt'), 'eula=true\n');
  setProperties(path.join(dir, 'server.properties'), {
    'server-port': server.port,
    motd: server.name.replace(/[\r\n]/g, ' '),
  });
  return { mcVersion: version, loader, missingMods: [], missingChecked: true, javaPath };
}
