// Premier import de server.js. Le panel tourne dans un processus enfant, surveillé par le processus lancé au départ :
// - code de sortie RESTART_CODE : le panel vient de se mettre à jour, on le relance (même fenêtre, même configuration) ;
// - si la nouvelle version ne démarre pas, l'ancienne est remise en place puis relancée.
// Dans le processus parent, l'attente ci-dessous ne se termine jamais : le reste de server.js ne s'y exécute pas
// (les autres modules y sont chargés, ils ne doivent donc rien lancer tout seuls à l'import).
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readResult, restorePrevious, writeResult } from './swap.js';

export const RESTART_CODE = 75;
const READY_TIMEOUT_MS = 60_000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (process.env.PANEL_CHILD) delete process.env.PANEL_CHILD;
else await supervise();

async function supervise() {
  let child = null;
  let stopping = false;
  // Ctrl+C et fermeture de la fenêtre : l'enfant reçoit le même signal et arrête proprement les serveurs
  for (const sig of ['SIGINT', 'SIGHUP']) process.on(sig, () => (stopping = true));
  process.on('SIGTERM', () => {
    stopping = true;
    child?.kill('SIGTERM');
  });

  const run = (env, afterUpdate) =>
    new Promise((resolve) => {
      let ready = false;
      child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
        env: { ...process.env, ...env, PANEL_CHILD: '1' },
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
        // Lancé sans fenêtre par start.js : l'enfant ne doit pas en ouvrir une. Avec une fenêtre, il doit la partager (Ctrl+C).
        windowsHide: Boolean(process.env.PANEL_BACKGROUND),
      });
      const timer = afterUpdate && setTimeout(() => !ready && child.kill('SIGKILL'), READY_TIMEOUT_MS);
      child.on('message', (m) => {
        if (m?.type === 'ready') ready = true;
      });
      child.on('error', (e) => {
        console.error(e.message);
        resolve({ code: 1, ready });
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 1, ready });
      });
    });

  let env = {};
  let afterUpdate = false;
  for (;;) {
    const { code, ready } = await run(env, afterUpdate);
    if (stopping) process.exit(code);
    env = { PANEL_OPEN_BROWSER: '' }; // la page est déjà ouverte
    if (code === RESTART_CODE) {
      afterUpdate = Boolean(readResult(ROOT)?.ok);
      continue;
    }
    if (!afterUpdate || ready) process.exit(code);
    afterUpdate = false;
    console.error('[Panel] La nouvelle version ne démarre pas : retour à la précédente. / The new version does not start: restoring the previous one.');
    await restorePrevious(ROOT);
    writeResult(ROOT, { ok: false, code: 'update_rolled_back' });
  }
}
