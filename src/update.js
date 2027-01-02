// Mise à jour du panel depuis l'interface. La nouvelle version est téléchargée, installée et essayée dans .update/new
// pendant que le panel et les serveurs tournent ; ils ne sont arrêtés que pour remplacer les fichiers.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, DATA_DIR } from './store.js';
import { download, extractZip, runProcess } from './util.js';
import { swapIn, updatePaths, readResult, writeResult } from './swap.js';
import { t, err } from './i18n.js';

const REPO = 'ChoupiViP/minecraft-modpack-panel';
const BRANCH = 'main';
const CHECK_EVERY_MS = 3_600_000;
const CHECK_TIMEOUT_MS = 60_000;
const RESUME_FILE = path.join(DATA_DIR, 'resume.json');

const state = { stage: null, error: '', latest: null, checkedAt: 0, checkError: '' };
let checking = null;

/** Version inscrite par GitHub dans version.txt (« sha date »), ou null si elle est inconnue. */
export function parseVersion(text) {
  const m = String(text).trim().match(/^([0-9a-f]{40}) (\S+)$/);
  return m ? { sha: m[1], date: m[2] } : null;
}

function versionOf(dir) {
  try {
    return parseVersion(fs.readFileSync(path.join(dir, 'version.txt'), 'utf8'));
  } catch {
    return null;
  }
}

// Lue une seule fois : c'est la version qui tourne, même pendant le remplacement des fichiers
const installed = versionOf(ROOT);
const isGitClone = fs.existsSync(path.join(ROOT, '.git'));

/** Cherche la dernière version sur GitHub (au plus une fois par heure, sauf `force`). */
export async function checkForUpdate({ force = false } = {}) {
  if (isGitClone || (!force && Date.now() - state.checkedAt < CHECK_EVERY_MS)) return;
  checking ||= (async () => {
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/commits/${BRANCH}`, {
        headers: { 'User-Agent': 'modpack-panel', Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const c = await res.json();
      state.latest = { sha: c.sha, date: c.commit.committer.date };
      state.checkError = '';
    } catch (e) {
      state.checkError = t('update_check_failed', { error: e.cause?.message || e.message });
    }
    state.checkedAt = Date.now();
  })().finally(() => (checking = null));
  await checking;
}

export function updateStatus() {
  const { stage, latest, checkedAt, checkError } = state;
  const last = readResult(ROOT);
  const error = state.error || (last && !last.ok ? t(last.code, { error: last.error || '' }) : '');
  return {
    supported: !isGitClone,
    installed,
    latest,
    available: !isGitClone && Boolean(latest) && latest.sha !== installed?.sha,
    changesUrl: installed && latest ? `https://github.com/${REPO}/compare/${installed.sha}...${latest.sha}` : `https://github.com/${REPO}/commits/${BRANCH}`,
    checkedAt,
    checkError,
    stage,
    error: stage ? '' : error,
  };
}

/** npm est fourni avec Node : on lance son script directement (les .cmd ne se lancent pas sans shell sous Windows). */
function npmCli() {
  const bin = path.dirname(fs.realpathSync(process.execPath));
  const found = [
    path.join(bin, 'node_modules/npm/bin/npm-cli.js'),
    path.join(bin, '../lib/node_modules/npm/bin/npm-cli.js'),
    '/usr/share/nodejs/npm/bin/npm-cli.js',
    process.env.npm_execpath,
  ].find((p) => p && fs.existsSync(p));
  if (!found) throw err('update_no_npm');
  return found;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** Essaie de démarrer la version préparée, avec des données vides et un port libre. */
async function tryStart(dir, dataDir) {
  const port = await freePort();
  const env = { ...process.env, PANEL_CHILD: '1', HOST: '127.0.0.1', PORT: String(port), PANEL_DATA_DIR: dataDir, PANEL_OPEN_BROWSER: '' };
  const child = spawn(process.execPath, [path.join(dir, 'src', 'server.js')], { cwd: dir, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let output = '';
  child.stderr.on('data', (d) => (output = (output + d).slice(-2000)));
  const exited = new Promise((resolve) => child.on('close', resolve));
  let timer;
  const ready = await Promise.race([
    new Promise((resolve) => child.on('message', (m) => m?.type === 'ready' && resolve(true))),
    new Promise((resolve) => child.on('error', () => resolve(false))),
    exited.then(() => false),
    new Promise((resolve) => (timer = setTimeout(() => resolve(false), CHECK_TIMEOUT_MS))),
  ]);
  clearTimeout(timer);
  if (child.pid) {
    child.kill('SIGKILL');
    await exited; // Windows : le dossier reste verrouillé tant que le processus existe
  }
  if (!ready) {
    console.error(output);
    throw err('update_broken');
  }
}

async function prepare(sha) {
  const { dir, staged } = updatePaths(ROOT);
  const zip = path.join(dir, 'panel.zip');
  const dataDir = path.join(dir, 'check');
  const clean = (p) => fsp.rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  try {
    state.stage = 'download';
    await clean(staged);
    await download(`https://github.com/${REPO}/archive/${sha}.zip`, zip);
    await extractZip(zip, staged, { stripSingleRoot: true, tmpDir: dir });
    if (versionOf(staged)?.sha !== sha) throw err('update_bad_archive');
    state.stage = 'dependencies';
    await runProcess(process.execPath, [npmCli(), 'ci', '--omit=dev', '--no-audit', '--no-fund'], { cwd: staged, log: (l) => console.log(`[npm] ${l}`) });
    state.stage = 'check';
    await tryStart(staged, dataDir);
  } finally {
    await clean(zip).catch(() => {});
    await clean(dataDir).catch(() => {});
  }
}

/**
 * Lance la mise à jour en arrière-plan ; l'avancement se lit avec updateStatus().
 * - `assertIdle` lève une erreur si une opération en cours interdit d'arrêter le panel ;
 * - `stopEverything` arrête serveurs et interface web ;
 * - `restart` quitte le processus pour que launcher.js relance le panel.
 */
export async function startUpdate({ assertIdle, stopEverything, restart }) {
  if (isGitClone) throw err('update_git', {}, 400);
  if (state.stage) throw err('update_running', {}, 409);
  assertIdle();
  state.stage = 'download';
  state.error = '';
  try {
    await checkForUpdate({ force: true });
    if (state.checkError) throw new Error(state.checkError);
    if (state.latest.sha === installed?.sha) throw err('update_none', {}, 409);
  } catch (e) {
    state.stage = null;
    throw e;
  }
  run(state.latest.sha, { assertIdle, stopEverything, restart });
}

async function run(sha, { assertIdle, stopEverything, restart }) {
  try {
    await prepare(sha);
    assertIdle();
  } catch (e) {
    console.error(`[Panel] ${e.message}`);
    state.error = t('update_failed', { error: e.message });
    state.stage = null;
    return;
  }
  // À partir d'ici, le panel redémarre dans tous les cas (avec l'ancienne version si le remplacement échoue)
  state.stage = 'stopping';
  try {
    await stopEverything();
    await swapIn(ROOT);
    writeResult(ROOT, { ok: true, sha });
  } catch (e) {
    console.error(`[Panel] ${e.message}`);
    writeResult(ROOT, { ok: false, code: 'update_failed', error: e.message });
  }
  restart();
}

// ---------- Serveurs à relancer après la mise à jour ----------
export function saveResume(ids) {
  fs.writeFileSync(RESUME_FILE, JSON.stringify(ids));
}

export function readResume() {
  try {
    return new Set(JSON.parse(fs.readFileSync(RESUME_FILE, 'utf8')));
  } catch {
    return new Set();
  }
}

export function clearResume() {
  fs.rmSync(RESUME_FILE, { force: true });
}
