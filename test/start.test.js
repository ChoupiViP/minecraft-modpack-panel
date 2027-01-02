// Lancement en arrière-plan (start.js), comme le fait start-panel.cmd, puis arrêt depuis l'interface.
import { tempDir } from './setup.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requiredPermission } from '../src/users.js';

const START = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'start.js');
const dataDir = tempDir('start-');
const pidFile = path.join(dataDir, 'panel.pid');
const readPid = () => Number(fs.readFileSync(pidFile, 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port;

const listen = (p) => new Promise((resolve) => { const s = net.createServer((c) => c.destroy()).listen(p, '127.0.0.1', () => resolve(s)); });
const alive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Lance start.js et attend sa fin ; renvoie son code de sortie et ses messages. */
function start() {
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', PANEL_DATA_DIR: dataDir, PANEL_OPEN_BROWSER: '' };
  delete env.NODE_TEST_CONTEXT;
  return new Promise((resolve) => {
    let output = '';
    const p = spawn(process.execPath, [START], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (output += d));
    p.on('close', (code) => resolve({ code, output }));
  });
}

after(() => {
  if (fs.existsSync(pidFile) && alive(readPid())) process.kill(readPid());
});

test('arrêt du panel réservé au propriétaire', () => {
  assert.equal(requiredPermission('POST', '/api/shutdown').perm, 'owner');
});

test('port pris par un autre programme : échec signalé, avec la raison', async () => {
  const other = await listen(0);
  port = other.address().port;
  const { code, output } = await start();
  assert.equal(code, 1);
  assert.match(output, new RegExp(String(port)));
  assert.doesNotMatch(output, /EADDRINUSE/);
  await new Promise((r) => other.close(r));
});

test('le panel continue en arrière-plan, et un seul tourne même après deux doubles-clics', async () => {
  const first = start();
  while (!fs.existsSync(pidFile) || !alive(readPid())) await sleep(20);
  const pid = readPid();
  const second = await start();
  assert.deepEqual([(await first).code, second.code], [0, 0], second.output);
  assert.equal(readPid(), pid);
  assert.ok(alive(pid));
  assert.match(fs.readFileSync(path.join(dataDir, 'panel.log'), 'utf8'), new RegExp(`:${port}`));
});

/** Windows : le processus (ou un de ses enfants directs) a-t-il une fenêtre de console visible ? */
function hasVisibleConsole(pid) {
  const script = `
    Add-Type -Namespace W -Name C -MemberDefinition '
      [DllImport("kernel32.dll")] public static extern bool FreeConsole();
      [DllImport("kernel32.dll")] public static extern bool AttachConsole(uint pid);
      [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
      [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);'
    $ids = @(${pid}) + @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid} AND Name="node.exe"' | ForEach-Object { $_.ProcessId })
    $visible = $false
    foreach ($id in $ids) {
      [void][W.C]::FreeConsole()
      if ([W.C]::AttachConsole($id) -and [W.C]::IsWindowVisible([W.C]::GetConsoleWindow())) { $visible = $true }
    }
    [IO.File]::WriteAllText($env:RESULT_FILE, "$($ids.Count) $visible")`;
  const file = path.join(dataDir, 'console.txt');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, RESULT_FILE: file }, windowsHide: true });
  const [count, visible] = fs.readFileSync(file, 'utf8').trim().split(' ');
  return { count: Number(count), visible: visible === 'True' };
}

test('Windows : aucune fenêtre visible', { skip: process.platform !== 'win32' }, async (t) => {
  // Témoin : un processus détaché sans windowsHide ouvre bien une fenêtre sur cette machine
  const parent = spawn(process.execPath, ['-e', "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'inherit' })"], { detached: true, stdio: 'ignore' });
  await sleep(2000);
  const control = hasVisibleConsole(parent.pid);
  parent.kill();
  assert.deepEqual(hasVisibleConsole(readPid()), { count: 2, visible: false });
  t.diagnostic(`témoin : ${JSON.stringify(control)}`);
});

test("arrêt depuis l'interface : refusé sans compte, puis le panel se ferme", async () => {
  const url = `http://127.0.0.1:${port}/api`;
  const post = (p, body, cookie = '') =>
    fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) });
  assert.equal((await post('/shutdown', {})).status, 401);
  const setup = await post('/auth/setup', { username: 'Choupi', password: 'motdepasse-solide' });
  assert.equal((await post('/shutdown', {}, setup.headers.get('set-cookie').split(';')[0])).status, 202);
  const pid = readPid();
  for (let i = 0; i < 100 && alive(pid); i++) await sleep(100);
  assert.equal(alive(pid), false);
  await assert.rejects(fetch(url + '/auth/status'));
});
