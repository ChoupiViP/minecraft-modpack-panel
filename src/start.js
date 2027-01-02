// Lance le panel en arrière-plan, sans fenêtre (utilisé par start-panel.cmd, donc par le raccourci Windows).
// S'il tourne déjà, ouvre seulement la page. S'il ne démarre pas, ouvre son journal (data/panel.log).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, DATA_DIR } from './store.js';
import { openBrowser } from './util.js';

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST && process.env.HOST !== '0.0.0.0' ? process.env.HOST : '127.0.0.1';
const LOG_FILE = path.join(DATA_DIR, 'panel.log');
const PID_FILE = path.join(DATA_DIR, 'panel.pid');
const TIMEOUT_MS = 60_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const open = (target) => process.env.PANEL_OPEN_BROWSER === '1' && openBrowser(target);

/** Le panel (et pas un autre programme) répond-il sur ce port ? */
function answers() {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: PORT, path: '/api/auth/status', agent: false, timeout: 5000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('error', () => resolve(false));
      res.on('end', () => resolve(body.includes('"setupAllowed"')));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.on('close', () => resolve(false));
  });
}

/** Panel lancé il y a un instant (double-clic répété) ou en plein redémarrage après une mise à jour. */
function alreadyStarted() {
  try {
    const bootedAt = Date.now() - os.uptime() * 1000;
    if (fs.statSync(PID_FILE).mtimeMs < bootedAt) return false; // numéro d'avant le redémarrage du PC
    process.kill(Number(fs.readFileSync(PID_FILE, 'utf8')) || -1, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitWhile(alive) {
  const end = Date.now() + TIMEOUT_MS;
  while (Date.now() < end) {
    if (await answers()) return true;
    if (!alive()) return false;
    await sleep(300);
  }
  return false;
}

async function start() {
  if ((await answers()) || (alreadyStarted() && (await waitWhile(alreadyStarted)))) return true;
  const log = fs.openSync(LOG_FILE, 'w');
  let running = true;
  const panel = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PANEL_BACKGROUND: '1', PANEL_OPEN_BROWSER: '' },
    detached: true, // continue après la fin de ce script
    windowsHide: true,
    stdio: ['ignore', log, log],
  });
  panel.on('error', (e) => {
    running = false;
    fs.writeSync(log, `${e.message}\n`);
  });
  panel.on('exit', () => (running = false));
  panel.unref();
  if (panel.pid) fs.writeFileSync(PID_FILE, String(panel.pid));
  return waitWhile(() => running);
}

// Pas de process.exit() : le script se termine de lui-même, le panel est détaché
if (await start()) open(`http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`);
else {
  console.error(fs.readFileSync(LOG_FILE, 'utf8'));
  open(LOG_FILE);
  process.exitCode = 1;
}
