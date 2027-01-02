// Interface du panel (vanilla JS, sans build).
import { t, setLang, getLang, locale, browserLang, LANGS } from './i18n.js';

const $ = (sel, root = document) => root.querySelector(sel);
const main = $('#main');

const state = {
  servers: new Map(),
  view: null, // { name: 'server'|'new'|'settings'|'users'|'audit'|'home', id?, tab? }
  me: null, // compte connecté
};

// ---------- Droits du compte connecté ----------
const can = (perm) => Boolean(state.me && (state.me.role === 'owner' || state.me.permissions.includes(perm)));
const isOwner = () => state.me?.role === 'owner';

// ---------- Utilitaires ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtSize = (b) =>
  b >= 1073741824 ? `${(b / 1073741824).toFixed(2)} ${t('units.gb')}` : b >= 1048576 ? `${(b / 1048576).toFixed(1)} ${t('units.mb')}` : `${Math.max(1, Math.round(b / 1024))} ${t('units.kb')}`;
const fmtRam = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} ${t('units.gb')}` : `${Math.round(mb)} ${t('units.mb')}`);
const fmtDate = (d) => new Date(d).toLocaleString(locale());
const fmtTime = (d, opts) => new Date(d).toLocaleTimeString(locale(), opts);
const fmtNum = (n) => Intl.NumberFormat(locale(), { notation: 'compact' }).format(n);
const statusLabel = (st) => t(`status.${st}`);
const link = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;

async function api(path, { method = 'GET', body, text } = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': text ? 'text/plain' : 'application/json' } : {},
    body: body === undefined ? undefined : text ? body : JSON.stringify(body),
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (res.status === 401 && data?.code === 'auth_required' && state.me) {
    // Session expirée ou compte supprimé : retour à l'écran de connexion
    state.me = null;
    renderAuth('login');
  }
  if (!res.ok) throw Object.assign(new Error(data?.error || data || `HTTP ${res.status}`), { code: data?.code });
  return data;
}

let toastTimer;
function toast(msg, error = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast' + (error ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), error ? 6000 : 3000);
}

async function act(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    return r;
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------- Langue ----------
async function changeLang(l) {
  setLang(l);
  try {
    localStorage.setItem('lang', l);
  } catch {
    /* stockage indisponible */
  }
  // La langue du panel s'applique aussi aux messages du serveur (logs, erreurs)
  if (can('panel')) api('/settings', { method: 'PUT', body: { language: l } }).catch(() => {});
  if (!state.me) return renderAuth(authMode);
  renderChrome();
  renderSidebar();
  render();
}

// ---------- Navigation ----------
function navigate(view) {
  state.view = view;
  const hash = view.name === 'server' ? `#/server/${view.id}/${view.tab || 'console'}` : `#/${view.name}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
  renderSidebar();
  render();
}

function viewFromHash() {
  const [, name, id, tab] = location.hash.split('/');
  if (name === 'server' && id) return { name, id, tab: tab || 'console' };
  if (['new', 'settings', 'users', 'audit'].includes(name)) return { name };
  return { name: 'home' };
}

document.addEventListener('click', (e) => {
  const nav = e.target.closest('[data-nav]');
  if (nav) navigate({ name: nav.dataset.nav });
});

// ---------- Barre latérale ----------
function renderChrome() {
  $('#nav-new').textContent = t('nav.new');
  $('#nav-new').classList.toggle('hidden', !can('create'));
  $('#nav-settings').textContent = t('nav.settings');
  $('#nav-settings').classList.toggle('hidden', !can('panel'));
  renderUpdateBadge();
  $('#sidebar-user').innerHTML = state.me
    ? `<button class="btn ghost" data-nav="users" title="${esc(isOwner() ? t('nav.users') : t('nav.account'))}">${isOwner() ? '👥' : '👤'} ${esc(state.me.username)}</button>
       ${isOwner() ? `<button class="btn ghost" data-nav="audit" title="${esc(t('audit.title'))}" aria-label="${esc(t('audit.title'))}">📜</button>` : ''}
       <button class="btn ghost" id="logout" title="${esc(t('auth.logout'))}">⏻</button>`
    : '';
  $('#logout')?.addEventListener('click', logout);
  $('#lang-switch').innerHTML = Object.keys(LANGS)
    .map((l) => `<button class="lang-btn ${l === getLang() ? 'active' : ''}" data-lang="${l}" title="${esc(LANGS[l])}">${l.toUpperCase()}</button>`)
    .join('');
  $('#lang-switch').querySelectorAll('[data-lang]').forEach((b) =>
    b.addEventListener('click', () => b.dataset.lang !== getLang() && changeLang(b.dataset.lang)),
  );
}

function renderSidebar() {
  const list = $('#server-list');
  list.innerHTML = [...state.servers.values()]
    .map((s) => {
      const st = s.runtime.status;
      const active = state.view?.name === 'server' && state.view.id === s.id ? ' active' : '';
      const players = st === 'running' ? `<span class="muted small">${s.runtime.players.length}👤</span>` : '';
      return `<a class="server-item${active}" data-id="${esc(s.id)}" title="${esc(statusLabel(st))}">
        <span class="dot st-${esc(st)}"></span><span class="name">${esc(s.name)}</span>${players}</a>`;
    })
    .join('') || `<div class="muted small" style="padding:8px">${t('nav.noServers')}</div>`;
  list.querySelectorAll('.server-item').forEach((el) =>
    el.addEventListener('click', () => navigate({ name: 'server', id: el.dataset.id, tab: 'console' })),
  );
}

async function refreshServers() {
  const list = await api('/servers');
  state.servers = new Map(list.map((s) => [s.id, s]));
  renderSidebar();
}

// ---------- Rendu principal ----------
function render() {
  const v = state.view;
  if (v.name === 'settings' && can('panel')) return renderSettings();
  if (v.name === 'new' && can('create')) return renderNew();
  if (v.name === 'users') return renderUsers();
  if (v.name === 'audit' && isOwner()) return renderAudit();
  if (v.name === 'server' && state.servers.has(v.id)) return renderServer();
  main.innerHTML = `
    <h1>${t('home.title')}</h1>
    <p class="muted">${t('home.text')}</p>
    <div class="row" style="margin-top:20px">
      ${can('create') ? `<button class="btn primary" data-nav="new">${t('nav.new')}</button>` : ''}
      ${can('panel') ? `<button class="btn" data-nav="settings">${t('nav.settings')}</button>` : ''}
      ${isOwner() ? `<button class="btn" data-nav="users">${t('nav.users')}</button>` : ''}
    </div>
    ${!can('create') && !state.servers.size ? `<p class="muted small" style="margin-top:20px">${t('home.noAccess')}</p>` : ''}`;
}

// ---------- Paramètres ----------
async function renderSettings() {
  main.innerHTML = `<h1>${t('settings.title')}</h1><p class="muted">${t('common.loading')}</p>`;
  const [settings, javas] = await Promise.all([api('/settings'), getJavas()]);
  if (state.view.name !== 'settings') return;
  const javaRow = (v) => {
    const have = javas.find((j) => j.version === v);
    return `<tr><td><b>Java ${v}</b></td><td class="muted small">${t('java.for' + v)}</td>
      <td style="text-align:right">${have ? `<span class="small">${t('java.installed')}${have.managed ? t('java.byPanel') : ''}</span>` : javaDownloadButton(v)}</td></tr>`;
  };
  main.innerHTML = `
    <h1>${t('settings.title')}</h1>
    ${isOwner() ? `<h2>${t('update.title')}</h2><div class="card form" id="update-card"><p class="muted">${t('common.loading')}</p></div>` : ''}
    <form class="form" id="settings-form" style="margin-top:20px">
      <label class="field"><span>${t('settings.language')}</span>
        <select name="language">${Object.entries(LANGS)
          .map(([k, label]) => `<option value="${k}" ${k === getLang() ? 'selected' : ''}>${esc(label)}</option>`)
          .join('')}</select>
      </label>
      <label class="field"><span>${t('settings.apiKey')}</span>
        <input name="curseforgeApiKey" value="${esc(settings.curseforgeApiKey)}" placeholder="$2a$10$..." autocomplete="off">
        <span class="small muted">${t('settings.apiKeyHelp', { link: link('https://console.curseforge.com/', 'console.curseforge.com') })}</span>
      </label>
      <label class="field"><span>${t('settings.defaultJava')}</span>
        ${javaSelect('defaultJavaPath', settings.defaultJavaPath, javas)}
      </label>
      <label class="field"><span>${t('settings.defaultRam')}</span>
        <input name="defaultRamMB" type="number" min="1024" step="512" value="${esc(settings.defaultRamMB)}">
      </label>
      <h2>${t('settings.discord')}</h2>
      <p class="muted small">${t('settings.discordHelp')}</p>
      <label class="field"><span>${t('settings.webhook')}</span>
        <input name="discordWebhook" value="${esc(settings.discordWebhook)}" placeholder="https://discord.com/api/webhooks/…" autocomplete="off">
      </label>
      <div class="field"><span class="small muted">${t('settings.events')}</span>
        ${Object.keys(settings.discordEvents)
          .map((k) => `<label class="check" style="margin:4px 0"><input type="checkbox" data-ev="${k}" ${settings.discordEvents[k] ? 'checked' : ''}> ${t('ev.' + k)}</label>`)
          .join('')}
      </div>
      <div class="row">
        <button class="btn primary">${t('common.save')}</button>
        <button type="button" class="btn" id="discord-test" ${settings.discordWebhook ? '' : 'disabled'}>${t('settings.test')}</button>
      </div>
    </form>
    ${state.servers.size ? `<h2>${t('dc.perServer')}</h2>
    <p class="muted small">${t('dc.perServerHelp')}</p>
    <div class="card form"><table>${[...state.servers.values()]
      .map((s) => `<tr><td><b>${esc(s.name)}</b><div class="muted small">${t('dc.mode.' + s.discord.mode)} · ${t(s.discord.bot ? 'dc.botYes' : 'dc.botNo')}</div></td>
        <td style="text-align:right">${can('config') ? `<button class="btn" data-discord="${esc(s.id)}">${t('dc.edit')}</button>` : ''}</td></tr>`)
      .join('')}</table></div>` : ''}
    <h2>${t('settings.autostart')}</h2>
    <div class="card form">
      <p class="muted small" style="margin-top:0">${settings.autostart.supported ? t('settings.autostartHelp') : t('settings.autostartUnsupported')}</p>
      ${settings.autostart.supported
        ? `<div class="row"><span>${settings.autostart.enabled ? t('settings.autostartOn') : t('settings.autostartOff')}</span><span class="spacer"></span>
          <button class="btn ${settings.autostart.enabled ? '' : 'primary'}" id="autostart-toggle">${settings.autostart.enabled ? t('settings.autostartDisable') : t('settings.autostartEnable')}</button></div>`
        : ''}
    </div>
    ${isOwner()
      ? `<h2>${t('stop.title')}</h2><div class="card form"><p class="muted small" style="margin-top:0">${t('stop.help')}</p>
        <button class="btn danger" id="panel-stop">${t('stop.title')}</button></div>`
      : ''}
    <h2>${t('bot.title')}</h2>
    <div class="card form" id="bot-card"><p class="muted">${t('common.loading')}</p></div>
    <h2>${t('java.title')}</h2>
    <p class="muted small">${t('java.help')}</p>
    <div class="card form"><table>${[25, 21, 17, 8].map(javaRow).join('')}</table></div>`;
  renderBotCard();
  renderUpdateCard();
  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    body.discordEvents = Object.fromEntries([...e.target.querySelectorAll('[data-ev]')].map((c) => [c.dataset.ev, c.checked]));
    const ok = await act(() => api('/settings', { method: 'PUT', body }), t('settings.saved'));
    if (ok && body.language !== getLang()) changeLang(body.language);
    else if (ok) renderSettings();
  });
  $('#discord-test').addEventListener('click', () => act(() => api('/notify/test', { method: 'POST' }), t('settings.testSent')));
  main.querySelectorAll('[data-discord]').forEach((b) =>
    b.addEventListener('click', () => navigate({ name: 'server', id: b.dataset.discord, tab: 'discord' })),
  );
  $('#autostart-toggle')?.addEventListener('click', async () => {
    const ok = await act(() => api('/autostart', { method: 'POST', body: { enabled: !settings.autostart.enabled } }));
    if (ok) renderSettings();
  });
  $('#panel-stop')?.addEventListener('click', stopPanel);
  bindJavaButtons(main);
}

// ---------- Arrêt du panel ----------
/** Serveurs allumés et nombre de joueurs, pour les demandes de confirmation. */
function runningServers() {
  const on = [...state.servers.values()].filter((s) => ['starting', 'running'].includes(s.runtime.status));
  return { n: on.length, players: on.reduce((n, s) => n + s.runtime.players.length, 0) };
}

async function stopPanel() {
  const on = runningServers();
  if (!confirm(on.n ? t('stop.confirmServers', on) : t('stop.confirm'))) return;
  if (!(await act(() => api('/shutdown', { method: 'POST' })))) return;
  document.body.classList.add('auth'); // plus rien à utiliser : barre latérale masquée
  const show = (title, help) => (main.innerHTML = `<div class="auth-box"><h1>${title}</h1><p class="muted">${help}</p></div>`);
  show(t('stop.title'), t('stop.stopping'));
  for (let stopped = false; ; ) {
    await new Promise((r) => setTimeout(r, 1500));
    const up = await fetch('/api/auth/status').then((r) => r.ok, () => false);
    if (up && stopped) return location.reload(); // panel relancé
    if (!up && !stopped) {
      stopped = true;
      show(t('stop.done'), t('stop.doneHelp'));
    }
  }
}

// ---------- Mise à jour du panel ----------
let panelUpdate = null; // dernier état connu
const UPDATED_FLAG = 'panel-updated';

function renderUpdateBadge() {
  $('#nav-update').textContent = t('update.nav');
  $('#nav-update').classList.toggle('hidden', !isOwner() || !panelUpdate?.available);
}

async function loadUpdate(fresh = false) {
  panelUpdate = await api(`/update${fresh ? '?fresh=1' : ''}`);
  renderUpdateBadge();
  return panelUpdate;
}

async function renderUpdateCard(fresh = false) {
  if (!$('#update-card')) return;
  const u = await act(() => loadUpdate(fresh));
  const card = $('#update-card');
  if (!u || !card) return;
  if (u.stage) return followUpdate();
  const date = u.installed ? fmtDate(u.installed.date) : t('update.unknown');
  const line = !u.supported ? t('update.git') : u.available ? t('update.available', { date: fmtDate(u.latest.date) }) : u.latest ? t('update.upToDate') : '';
  card.innerHTML = `
    <p style="margin-top:0">${line}<br><span class="muted small">${u.supported ? t('update.installed', { date }) : ''}</span></p>
    ${u.error ? `<p class="err">${esc(u.error)}</p>` : ''}
    ${u.checkError ? `<p class="err">${esc(u.checkError)}</p>` : ''}
    ${u.supported && u.available ? `<p class="muted small">${t('update.help')} ${link(u.changesUrl, t('update.changes'))}</p>` : ''}
    ${u.supported
      ? `<div class="row">${u.available ? `<button class="btn primary" id="update-install">${t('update.install')}</button>` : ''}
        <button class="btn" id="update-check">${t('update.check')}</button></div>`
      : ''}`;
  $('#update-check')?.addEventListener('click', (e) => {
    e.target.disabled = true;
    renderUpdateCard(true);
  });
  $('#update-install')?.addEventListener('click', async (e) => {
    const on = runningServers();
    if (!confirm(on.n ? t('update.confirmServers', on) : t('update.confirm'))) return;
    e.target.disabled = true;
    if (await act(() => api('/update', { method: 'POST' }))) followUpdate();
    else renderUpdateCard();
  });
}

let following = false;
/** Suit la mise à jour jusqu'au retour du panel, puis recharge la page (l'interface a changé aussi). */
async function followUpdate() {
  if (following) return;
  following = true;
  let downSince = 0;
  for (;;) {
    let stage = 'restarting';
    try {
      const u = await loadUpdate();
      downSince = 0;
      if (!u.stage) {
        if (u.error) break;
        try {
          sessionStorage.setItem(UPDATED_FLAG, '1');
        } catch {
          /* stockage indisponible */
        }
        return location.reload();
      }
      stage = u.stage;
    } catch {
      if (!state.me) break; // session expirée
      downSince ||= Date.now(); // panel en cours de redémarrage
    }
    const card = $('#update-card');
    const slow = downSince && Date.now() - downSince > 90_000;
    if (card) card.innerHTML = `<p style="margin:0">⏳ ${t('update.stage.' + stage)}</p>${slow ? `<p class="small muted">${t('update.slow')}</p>` : ''}`;
    await new Promise((r) => setTimeout(r, 1500));
  }
  following = false;
  renderUpdateCard();
}

function watchUpdates() {
  try {
    if (sessionStorage.getItem(UPDATED_FLAG)) {
      sessionStorage.removeItem(UPDATED_FLAG);
      toast(t('update.done'));
    }
  } catch {
    /* stockage indisponible */
  }
  const check = () => isOwner() && !following && loadUpdate().catch(() => {});
  check();
  setInterval(check, 6 * 3_600_000);
}

// ---------- Bot Discord ----------
const BOT_REPO = 'https://github.com/ChoupiViP/minecraft-modpack-panel-bot';

async function renderBotCard(data) {
  const card = $('#bot-card');
  if (!card) return;
  const b = data || (await api('/bot').catch(() => null));
  if (!b || !$('#bot-card')) return;
  const ago = (ts) => (ts ? new Date(ts).toLocaleTimeString() : '');
  const tunnelLine = {
    off: t('bot.tunnelOff'),
    downloading: t('bot.tunnelDownloading'),
    starting: t('bot.tunnelStarting'),
    on: t('bot.tunnelOn', { url: link(b.tunnelState.url, b.tunnelState.url) }),
    error: `<span class="err">${t('bot.tunnelError', { error: esc(b.tunnelState.error) })}</span>`,
  }[b.tunnelState.status];
  let linkLine = b.url ? t('bot.linkPending') : t('bot.linkNone');
  if (b.link.ok === true) linkLine = `✔ ${t('bot.linkOk', { bot: esc(b.link.bot || '?'), time: ago(b.link.at) })}`;
  else if (b.link.ok === false) linkLine = `<span class="err">✖ ${t('bot.linkFailed', { error: esc(b.link.error), time: ago(b.link.at) })}</span>`;
  const warn = b.link.ok === true && b.link.error ? `<br><span class="err">${esc(b.link.error)}</span>` : '';
  card.innerHTML = `
    <p class="muted small" style="margin-top:0">${t('bot.help', { link: link(BOT_REPO, 'minecraft-modpack-panel-bot') })}</p>
    <form id="bot-form" class="form">
      <label class="field"><span>${t('bot.url')}</span>
        <input name="url" value="${esc(b.url)}" placeholder="https://mon-bot.onrender.com" autocomplete="off">
      </label>
      <div class="field"><span>${t('bot.secret')}</span>
        <div class="row"><input id="bot-secret" value="${esc(b.secret)}" readonly style="flex:1;font-family:monospace">
          <button type="button" class="btn" id="bot-copy">${t('bot.copy')}</button>
          <button type="button" class="btn" id="bot-regen">${t('bot.regenerate')}</button></div>
        <span class="small muted">${t('bot.secretHelp')}</span>
      </div>
      <label class="check"><input type="checkbox" name="tunnel" ${b.tunnel ? 'checked' : ''} ${b.hasAccounts ? '' : 'disabled'}> ${t('bot.tunnel')}</label>
      <span class="small muted" style="display:block;margin-bottom:14px">${b.hasAccounts ? t('bot.tunnelHelp') : `<span class="err">${t('bot.needPassword')}</span>`}</span>
      <label class="field"><span>${t('bot.publicUrl')}</span>
        <input name="publicUrl" value="${esc(b.publicUrl)}" placeholder="https://panel.mondomaine.fr" autocomplete="off">
        <span class="small muted">${t('bot.publicUrlHelp')}</span>
      </label>
      <label class="field"><span>${t('bot.tunnelToken')}</span>
        <input name="tunnelToken" value="${esc(b.tunnelToken)}" placeholder="eyJhIjoi…" autocomplete="off">
        <span class="small muted">${t('bot.tunnelTokenHelp')}</span>
      </label>
      <p class="small" style="margin:0">🌐 ${tunnelLine}<br>🤖 ${linkLine}${warn}</p>
      <div class="row">
        <button class="btn primary">${t('common.save')}</button>
        <button type="button" class="btn" id="bot-ping" ${b.url ? '' : 'disabled'}>${t('bot.ping')}</button>
        ${b.url ? `<a class="btn" href="${esc(`${b.link.configUrl || b.url}/#key=${encodeURIComponent(b.secret)}`)}" target="_blank" rel="noopener noreferrer">${t('bot.openConfig')}</a>` : ''}
        <button type="button" class="btn ghost" id="bot-refresh">↻</button>
      </div>
    </form>`;
  $('#bot-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = { url: f.url.value, publicUrl: f.publicUrl.value, tunnelToken: f.tunnelToken.value };
    if (b.hasAccounts) body.tunnel = f.tunnel.checked;
    let res;
    const ok = await act(async () => (res = await api('/bot', { method: 'PUT', body })), t('settings.saved'));
    if (ok) renderBotCard(res);
  });
  $('#bot-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(b.secret);
      toast(t('bot.copied'));
    } catch {
      $('#bot-secret').select();
    }
  });
  $('#bot-regen').addEventListener('click', async () => {
    if (!confirm(t('bot.regenerateConfirm'))) return;
    let res;
    if (await act(async () => (res = await api('/bot/secret', { method: 'POST' })))) renderBotCard(res);
  });
  $('#bot-ping').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = t('bot.pinging');
    const res = await api('/bot/ping', { method: 'POST' }).catch(() => null);
    renderBotCard(res || undefined);
  });
  $('#bot-refresh').addEventListener('click', () => renderBotCard());
}

// ---------- Java ----------
// Les chemins Windows ne sont pas sensibles à la casse (d: == D:)
const normPath = (p) => String(p).replace(/\//g, '\\').toLowerCase();
const samePath = (a, b) => normPath(a) === normPath(b);
const javaProgress = {}; // version -> { status, pct, error }

async function getJavas(fresh = false) {
  try {
    const r = await api('/java' + (fresh ? '?fresh=1' : ''));
    for (const v of r.downloading) javaProgress[v] ??= { status: 'downloading', pct: 0 };
    return r.installs;
  } catch {
    return [];
  }
}

function javaBusyText(v) {
  const p = javaProgress[v];
  if (p?.status === 'downloading') return t('java.downloading', { pct: p.pct ?? 0 });
  if (p?.status === 'extracting') return t('java.extracting');
  return null;
}

function javaDownloadButton(v, serverId = '') {
  const busy = javaBusyText(v);
  return `<button class="btn sm primary" data-java-install="${v}" data-server="${esc(serverId)}" ${busy ? 'disabled' : ''}>
    ${esc(busy || t('java.install', { v }))}</button>`;
}

function bindJavaButtons(root) {
  root.querySelectorAll('[data-java-install]').forEach((b) =>
    b.addEventListener('click', () => {
      const version = Number(b.dataset.javaInstall);
      javaProgress[version] = { status: 'downloading', pct: 0 };
      b.disabled = true;
      b.textContent = javaBusyText(version);
      act(() => api('/java/install', { method: 'POST', body: { version, serverId: b.dataset.server || undefined } }));
    }),
  );
}

function onJavaProgress(msg) {
  javaProgress[msg.version] = msg;
  document.querySelectorAll(`[data-java-install="${msg.version}"]`).forEach((b) => {
    const busy = javaBusyText(msg.version);
    b.textContent = busy || t('java.install', { v: msg.version });
    b.disabled = Boolean(busy);
  });
  if (msg.status === 'error') {
    delete javaProgress[msg.version];
    toast(t('java.failed', { error: msg.error }), true);
  }
  if (msg.status === 'done') {
    delete javaProgress[msg.version];
    toast(t('java.installedToast', { v: msg.version }));
    refreshServers().then(() => (state.view.name === 'server' && state.view.tab === 'perf' ? renderStatus() : render()));
  }
}

/** Avertit (avec bouton d'installation) si le Java du serveur ne correspond pas à sa version de Minecraft. */
async function checkJavaAlert(s) {
  const rec = s.recommendedJava;
  if (!rec || !$('#java-alert')) return;
  const javas = await getJavas();
  const box = $('#java-alert');
  const current = javas.find((j) => samePath(j.path, s.javaPath));
  if (!box || current?.version === rec) return;
  const available = javas.find((j) => j.version === rec);
  const currentHtml = current ? `Java ${current.version}` : `<code>${esc(s.javaPath)}</code> ${t('java.notFound')}`;
  box.innerHTML = `<div class="warn-box">${t('java.mismatch', { mc: esc(s.mcVersion), rec, current: currentHtml })}
    ${available ? `<button class="btn sm primary" id="use-java">${t('java.use', { v: rec })}</button>` : javaDownloadButton(rec, s.id)}</div>`;
  bindJavaButtons(box);
  $('#use-java')?.addEventListener('click', async () => {
    const updated = await act(() => api(`/servers/${s.id}`, { method: 'PATCH', body: { javaPath: available.path } }), t('java.selected', { v: rec }));
    if (updated) {
      state.servers.set(s.id, updated);
      box.innerHTML = '';
    }
  });
}

function javaSelect(name, current, javas) {
  const opts = javas.map((j) => ({ value: j.path, label: `Java ${j.version}${j.managed ? t('java.panelTag') : ''} — ${j.path}` }));
  const match = opts.find((o) => samePath(o.value, current || ''));
  if (match) current = match.value;
  else if (current) opts.unshift({ value: current, label: current });
  return `<select name="${name}">${opts
    .map((o) => `<option value="${esc(o.value)}" ${o.value === current ? 'selected' : ''}>${esc(o.label)}</option>`)
    .join('')}</select>`;
}

// ---------- Nouveau serveur ----------
function nextFreePort() {
  const used = new Set([...state.servers.values()].map((s) => Number(s.port)));
  let p = 25565;
  while (used.has(p)) p++;
  return p;
}

const SERVER_TYPES = ['pack', 'vanilla', 'paper', 'fabric'];
let newType = 'pack';

function renderNew() {
  main.innerHTML = `
    <h1>${t('new.title')}</h1>
    <p class="muted">${t('new.subtitle')}</p>
    <div class="types">${SERVER_TYPES.map(
      (k) => `<button class="type" data-type="${k}"><b>${t(`new.type.${k}`)}</b><span class="small muted">${t(`new.type.${k}Help`)}</span></button>`,
    ).join('')}</div>
    <div id="new-body"></div>`;
  const show = (type) => {
    newType = type;
    main.querySelectorAll('.type').forEach((b) => {
      b.classList.toggle('active', b.dataset.type === type);
      b.setAttribute('aria-pressed', b.dataset.type === type);
    });
    if (type === 'pack') renderPackSearch();
    else renderSoftwareSetup(type);
  };
  main.querySelectorAll('.type').forEach((b) => b.addEventListener('click', () => show(b.dataset.type)));
  show(newType);
}

/** Champs communs à tous les nouveaux serveurs, puis envoi. `extra(form)` : ce qui est propre au type de serveur. */
function createForm(box, { title, name, ramMB, before, java = '', after = '' }, extra) {
  box.innerHTML = `
    <div class="card form" style="margin-top:24px">
      <h2 style="margin-top:0">${esc(title)}</h2>
      <form id="create-form">
        ${before}
        <div class="grid2">
          <label class="field"><span>${t('new.name')}</span><input name="name" value="${esc(name)}" required></label>
          <label class="field"><span>${t('new.port')}</span><input name="port" type="number" value="${nextFreePort()}" min="1024" max="65535"></label>
          <label class="field"><span>${t('new.ram')}</span><input name="ramMB" type="number" min="1024" step="512" value="${esc(ramMB)}"></label>
          ${java}
        </div>
        ${after}
        <label class="check"><input type="checkbox" name="acceptEula" required>
          ${t('new.eula', { link: link('https://aka.ms/MinecraftEULA', t('new.eulaLink')) })}</label>
        <button class="btn primary">${t('new.create')}</button>
      </form>
    </div>`;
  $('#create-form', box).addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const button = $('button', form);
    button.disabled = true; // un double clic créerait deux serveurs
    const f = Object.fromEntries(new FormData(form));
    const server = await act(() => api('/servers', { method: 'POST', body: { ...f, acceptEula: !!f.acceptEula, ...extra(form) } }));
    button.disabled = false;
    if (server) {
      state.servers.set(server.id, server);
      navigate({ name: 'server', id: server.id, tab: 'console' });
    }
  });
}

/** Serveur sans modpack : choix de la version de Minecraft. */
async function renderSoftwareSetup(type) {
  const box = $('#new-body');
  box.innerHTML = `<p class="muted" style="margin-top:16px">${t('new.loadingVersions')}</p>`;
  const here = () => newType === type && box.isConnected;
  let versions, settings;
  try {
    [versions, settings] = await Promise.all([api(`/software/${type}/versions`), api('/settings')]);
  } catch (e) {
    if (!here()) return;
    box.innerHTML = `<div class="err-box">${esc(e.message)} <button class="btn sm" id="retry-versions">${t('alerts.retry')}</button></div>`;
    $('#retry-versions').addEventListener('click', () => renderSoftwareSetup(type));
    return;
  }
  if (!here()) return;
  const first = versions.find((v) => !v.experimental) || versions[0];
  const title = t(`new.type.${type}`);
  createForm(
    box,
    {
      title,
      name: title,
      ramMB: settings.defaultRamMB,
      before: `<label class="field"><span>${t('new.mcVersion')}</span>
        <select name="version">${versions
          .map((v) => `<option value="${esc(v.id)}" ${v === first ? 'selected' : ''}>${esc(v.id)}${v.experimental ? ' ' + t('new.experimental') : ''}</option>`)
          .join('')}</select>
        <span class="small muted">${t('new.javaAuto')}</span></label>
        <div class="warn-box hidden" id="experimental-hint">${t('new.experimentalHint')}</div>`,
      after: `<p class="small muted" style="margin-top:0">${t(`new.${type}Note`)}</p>`,
    },
    (form) => ({ version: undefined, software: { type, version: form.version.value } }),
  );
  $('#create-form', box).version.addEventListener('change', (e) =>
    $('#experimental-hint', box).classList.toggle('hidden', !versions.find((v) => v.id === e.target.value)?.experimental),
  );
}

function renderPackSearch() {
  $('#new-body').innerHTML = `
    <form id="search-form" class="row" style="margin-top:16px">
      <input name="q" placeholder="${esc(t('new.searchPh'))}" style="flex:1;min-width:220px" autofocus>
      <input name="version" placeholder="${esc(t('new.versionPh'))}" style="width:170px">
      <button class="btn primary">${t('new.search')}</button>
    </form>
    <div id="pack-results" class="packs"></div>
    <div id="pack-setup"></div>`;
  const results = $('#pack-results');
  const search = async (q = '', version = '') => {
    results.innerHTML = `<p class="muted">${t('new.searching')}</p>`;
    try {
      const { results: packs, restricted } = await api(`/curseforge/search?q=${encodeURIComponent(q)}&version=${encodeURIComponent(version)}`);
      results.innerHTML = (restricted ? `<div class="warn-box" style="grid-column:1/-1">${t('new.restricted')}</div>` : '') + (packs.length
        ? packs
            .map(
              (p) => `<div class="pack" data-id="${p.id}" data-name="${esc(p.name)}">
                <img src="${esc(p.logo || '')}" alt="" loading="lazy">
                <div style="min-width:0"><div class="title">${esc(p.name)}</div>
                <div class="small muted">${t('new.downloads', { n: fmtNum(p.downloads) })} · ${esc(p.gameVersions.join(', '))}</div>
                <div class="sum">${esc(p.summary)}</div></div></div>`,
            )
            .join('')
        : `<p class="muted">${t('new.noResults')}</p>`);
      results.querySelectorAll('.pack').forEach((el) =>
        el.addEventListener('click', () => {
          results.querySelectorAll('.pack').forEach((x) => x.classList.toggle('active', x === el));
          renderPackSetup(Number(el.dataset.id), el.dataset.name);
        }),
      );
    } catch (e) {
      const keyIssue = e.code === 'NO_API_KEY' || e.code === 'API_KEY_REFUSED';
      results.innerHTML = `<div class="err-box">${esc(e.message)} ${
        keyIssue ? `<br><a href="#/settings" data-nav="settings">${t('new.goSettings')}</a>` : ''
      }</div>`;
    }
  };
  $('#search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    search(f.get('q'), f.get('version'));
  });
  search();
}

async function renderPackSetup(modId, packName) {
  const box = $('#pack-setup');
  box.innerHTML = `<p class="muted">${t('new.loadingVersions')}</p>`;
  box.scrollIntoView({ behavior: 'smooth' });
  const [files, javas, settings] = await Promise.all([
    api(`/curseforge/modpacks/${modId}/files`),
    getJavas(),
    api('/settings'),
  ]).catch((e) => {
    box.innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
    return [];
  });
  if (!files) return;
  const releaseLabel = { 1: '', 2: ' [beta]', 3: ' [alpha]' };
  createForm(
    box,
    {
      title: packName,
      name: packName,
      ramMB: settings.defaultRamMB,
      before: `<label class="field"><span>${t('new.packVersion')}</span>
          <select name="fileId">${files
            .map(
              (f) => `<option value="${f.id}">${esc(f.name)}${releaseLabel[f.releaseType] || ''} — MC ${esc(
                f.gameVersions.filter((v) => /^\d/.test(v)).join(', '),
              )}${f.hasServerPack ? ' ✓ server pack' : ''}</option>`,
            )
            .join('')}</select>
          <span class="small muted">${t('new.serverPackHint')}</span>
        </label>`,
      java: `<label class="field"><span>Java</span>${javaSelect('javaPath', settings.defaultJavaPath, javas)}</label>`,
    },
    (form) => ({ modId, packName, versionName: form.fileId.options[form.fileId.selectedIndex].text.split(' — ')[0] }),
  );
}

// ---------- Vue serveur ----------
/** Paper a des plugins, pas des mods : texte adapté quand il existe. */
const PLUGIN_TEXTS = ['updBackup', 'find', 'findPh', 'findNone', 'installed', 'mustStop', 'filterPh', 'count', 'uploaded', 'none', 'noMatch', 'deleted', 'restartHint'];
const hasPlugins = (s) => s?.software?.type === 'paper';
function tm(s, key, params) {
  if (!hasPlugins(s)) return t(key, params);
  if (key === 'tabs.mods') return t('tabs.plugins');
  const k = key.replace('mods.', '');
  return t(PLUGIN_TEXTS.includes(k) ? `plugins.${k}` : key, params);
}

function renderServer() {
  const s = state.servers.get(state.view.id);
  const tab = state.view.tab || 'console';
  const tabs = ['console', 'players', 'perf', 'mods', 'files', 'schedules', 'settings', 'discord', 'backups'].filter(
    (k) => (k !== 'mods' || s.software?.type !== 'vanilla') && (k !== 'files' || can('files')) && (k !== 'discord' || can('config')) && (k !== 'settings' || can('config') || can('delete')),
  );
  main.innerHTML = `
    <div class="server-head">
      <div style="flex:1;min-width:260px">
        <h1>${esc(s.name)}</h1>
        <div class="muted small">${[
          s.pack && `${s.pack.name || ''} ${s.pack.version || ''}`.trim(),
          s.loader || s.software?.type,
          (s.mcVersion || s.software?.version) && `MC ${s.mcVersion || s.software.version}`,
          `port ${s.port}`,
        ].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="row" style="margin-top:10px" id="status-line"></div>
      </div>
      <div class="row" id="controls"></div>
    </div>
    <div id="alerts"></div>
    <div class="tabs">${tabs
      .map((k) => `<button class="tab ${k === tab ? 'active' : ''}" data-tab="${k}">${k === 'mods' ? tm(s, 'tabs.mods') : t('tabs.' + k)}</button>`)
      .join('')}${can('files') ? `<button class="tab ${tab === 'properties' ? 'active' : ''}" data-tab="properties">server.properties</button>` : ''}</div>
    <div id="tab-content"></div>`;
  main.querySelectorAll('.tab').forEach((b) =>
    b.addEventListener('click', () => navigate({ name: 'server', id: s.id, tab: b.dataset.tab })),
  );
  renderStatus();
  renderAlerts(s);
  const tabFn = {
    console: tabConsole,
    players: tabPlayers,
    perf: tabPerf,
    mods: tabMods,
    files: tabFiles,
    schedules: tabSchedules,
    settings: tabSettings,
    discord: tabDiscord,
    backups: tabBackups,
    properties: tabProperties,
  };
  (tabs.includes(tab) || (tab === 'properties' && can('files')) ? tabFn[tab] : tabConsole)(s);
}

function renderStatus() {
  const s = state.servers.get(state.view?.id);
  if (!s || !$('#status-line')) return;
  const st = s.runtime.status;
  const players = s.runtime.players;
  const uptime = st === 'running' && s.runtime.startedAt ? t('status.since', { time: fmtTime(s.runtime.startedAt) }) : '';
  $('#status-line').innerHTML = `
    <span class="badge"><span class="dot st-${esc(st)}"></span>${esc(statusLabel(st))}${uptime}</span>
    ${st === 'running' ? `<span class="badge" title="${esc(players.join(', '))}">${t('status.players', { n: players.length })}${players.length ? ' : ' + esc(players.join(', ')) : ''}</span>` : ''}
    ${perfBadges(s)}`;

  const on = ['starting', 'running'].includes(st);
  const busy = ['installing', 'stopping', 'restoring'].includes(st);
  const ctrl = $('#controls');
  if (!can('control')) {
    ctrl.innerHTML = '';
    return;
  }
  ctrl.innerHTML = `
    <button class="btn primary" data-a="start" ${on || busy || !s.installed ? 'disabled' : ''}>${t('ctrl.start')}</button>
    <button class="btn" data-a="restart" ${!on ? 'disabled' : ''}>${t('ctrl.restart')}</button>
    <button class="btn" data-a="stop" ${!on ? 'disabled' : ''}>${t('ctrl.stop')}</button>
    <button class="btn danger" data-a="kill" ${!(on || st === 'stopping') ? 'disabled' : ''} title="${esc(t('ctrl.killTitle'))}">${t('ctrl.kill')}</button>`;
  ctrl.querySelectorAll('[data-a]').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.a === 'kill' && !confirm(t('ctrl.killConfirm'))) return;
      if (b.dataset.a === 'start') s.updateError = null;
      act(() => api(`/servers/${s.id}/${b.dataset.a}`, { method: 'POST' }));
    }),
  );
}

function renderAlerts(s) {
  const box = $('#alerts');
  if (!box) return;
  let html = '';
  if (s.missingMods?.length) {
    html += `<div class="warn-box">${t('alerts.missingMods', { n: s.missingMods.length, dir: `<code>${esc(s.dir)}\\mods</code>` })}
      <ul>${s.missingMods
        .map((m) => `<li>${m.url ? link(m.url, m.name) : esc(m.name)} ${m.fileName ? `<span class="muted">(${esc(m.fileName)})</span>` : ''}</li>`)
        .join('')}</ul></div>`;
  }
  if (s.runtime.status === 'install-failed') {
    html += `<div class="err-box">${t('alerts.installFailed')} <button class="btn sm" id="reinstall">${t('alerts.retry')}</button></div>`;
  }
  if (s.updateError) html += `<div class="err-box">${t('up.failed')}<div class="small" style="margin-top:6px">${esc(s.updateError)}</div></div>`;
  box.innerHTML = html + '<div id="crash-alert"></div><div id="java-alert"></div><div id="update-alert"></div>';
  $('#reinstall')?.addEventListener('click', () => act(() => api(`/servers/${s.id}/reinstall`, { method: 'POST', body: {} })));
  if (s.installed) checkJavaAlert(s);
  showUpdateAlert(s);
  if (s.runtime.status === 'crashed') showCrashAlert(s);
}

// --- Mise à jour du modpack ---
const updatable = (s) => can('config') && s.installed && s.pack;
const packVersion = (s) => s.pack?.version || String(s.pack?.fileId || '');
const packMc = (f) => f.gameVersions.filter((v) => /^\d/.test(v));

/** Bandeau « nouvelle version », sur tous les onglets sauf Mods (qui a sa propre carte). */
async function showUpdateAlert(s) {
  if (!updatable(s) || state.view.tab === 'mods' || s.runtime.status === 'installing') return;
  const info = await api(`/servers/${s.id}/update`).catch(() => null); // CurseForge injoignable : rien à signaler ici
  const box = $('#update-alert');
  if (!box || !info?.latest || state.view.id !== s.id) return;
  box.innerHTML = `<div class="info-box row"><span style="flex:1">${t('up.available', { version: esc(info.latest.name), current: esc(packVersion(s)) })}</span>
    <button class="btn primary sm" id="update-now">${t('up.button')}</button></div>`;
  $('#update-now').addEventListener('click', () => startPackUpdate(s, info.latest));
}

async function startPackUpdate(s, file) {
  const lines = [t('up.confirm', { from: packVersion(s), to: file.name })];
  const mc = packMc(file);
  if (s.mcVersion && mc.length && !mc.includes(s.mcVersion)) lines.push(t('up.confirmMc', { from: s.mcVersion, to: mc.join(', ') }));
  if (file.id < s.pack.fileId) lines.push(t('up.confirmOlder'));
  if (s.runtime.status === 'running') lines.push(t('up.confirmRunning', { n: s.runtime.players.length }));
  if (!confirm(lines.join('\n\n'))) return;
  const ok = await act(() => api(`/servers/${s.id}/update`, { method: 'POST', body: { fileId: file.id } }));
  if (ok) navigate({ name: 'server', id: s.id, tab: 'console' }); // suivi en direct
}

async function rollbackPack(s) {
  const u = s.lastUpdate;
  if (!confirm(t('up.rollbackConfirm', { version: u.from, date: fmtDate(u.date), folder: 'world.before-restore' }))) return;
  const ok = await act(() => api(`/servers/${s.id}/backups/${encodeURIComponent(u.backup)}/restore`, { method: 'POST' }), t('up.rolledBack'));
  if (ok) {
    await refreshServers();
    render();
  }
}

/** Carte du modpack en haut de l'onglet Mods : version, mise à jour, retour en arrière. */
async function renderPackCard(s, fresh = false) {
  const box = $('#pack-card');
  if (!box || !s.pack || !s.installed) return;
  const u = s.lastUpdate;
  const busy = !['running', 'stopped', 'crashed'].includes(s.runtime.status);
  const stopped = ['stopped', 'crashed'].includes(s.runtime.status);
  box.innerHTML = `<div class="card" style="margin-bottom:16px">
    <div class="row"><div style="flex:1;min-width:200px"><b>${esc(s.pack.name || t('up.card'))}</b>
      <div class="small muted">${t('up.installed', { version: esc(packVersion(s)) })}</div></div>
      <div class="row" id="pack-actions">${can('config') ? `<span class="small muted">${t('up.checking')}</span>` : ''}</div></div>
    <div id="pack-versions"></div>
    ${u ? `<div class="small muted" style="margin-top:10px">${t('up.last', { date: fmtDate(u.date), from: esc(u.from), to: esc(u.to) })}
      ${can('backups') ? `<button class="btn sm" id="pack-rollback" ${stopped ? '' : 'disabled'}>${t('up.rollback', { version: esc(u.from) })}</button>` : ''}
      ${u.keptMods.length ? `<div style="margin-top:6px">${t('up.keptMods', { names: esc(u.keptMods.join(', ')) })}</div>` : ''}
      ${u.keptConfigs.length ? `<details style="margin-top:6px"><summary>${t('up.keptConfigs', { n: u.keptConfigs.length, folder: '<code>modpack-new-configs</code>' })}</summary>
        <div class="mono">${u.keptConfigs.map(esc).join('<br>')}</div></details>` : ''}</div>` : ''}
  </div>`;
  $('#pack-rollback')?.addEventListener('click', () => rollbackPack(s));
  if (!can('config')) return;

  const here = () => state.view.id === s.id && $('#pack-actions') && box.isConnected;
  let info;
  try {
    info = await api(`/servers/${s.id}/update${fresh ? '?fresh=1' : ''}`);
  } catch (e) {
    if (here()) $('#pack-actions').innerHTML = `<span class="small err">${esc(e.message)}</span>`;
    return;
  }
  if (!here()) return;
  const dis = busy ? 'disabled' : '';
  $('#pack-actions').innerHTML = info.latest
    ? `<span class="small">${esc(info.latest.name)}</span><button class="btn primary" id="pack-update" ${dis}>${t('up.button')}</button>`
    : `<span class="small">${t('up.upToDate')}</span><button class="btn sm" id="pack-check">${t('up.check')}</button>`;
  $('#pack-update')?.addEventListener('click', () => startPackUpdate(s, info.latest));
  $('#pack-check')?.addEventListener('click', () => renderPackCard(s, true));
  const others = info.files.filter((f) => f.id !== s.pack.fileId);
  if (!others.length) return;
  $('#pack-versions').innerHTML = `<details class="small" style="margin-top:10px"><summary>${t('up.other')}</summary>
    <div class="row" style="margin-top:8px"><select id="pack-other" style="flex:1;min-width:0">${others
      .map((f) => `<option value="${f.id}">${esc(f.name)}${{ 2: ' [beta]', 3: ' [alpha]' }[f.releaseType] || ''} — MC ${esc(packMc(f).join(', '))}</option>`)
      .join('')}</select><button class="btn sm" id="pack-install" ${dis}>${t('up.otherButton')}</button></div></details>`;
  $('#pack-install').addEventListener('click', () => startPackUpdate(s, others.find((f) => f.id === Number($('#pack-other').value))));
}

/** Met à jour le bandeau des mods manquants après un changement dans le dossier du serveur. */
async function refreshMissing(id) {
  const fresh = await api(`/servers/${id}`).catch(() => null);
  const s = state.servers.get(id);
  if (!fresh || !s || JSON.stringify(fresh.missingMods) === JSON.stringify(s.missingMods)) return;
  s.missingMods = fresh.missingMods;
  if (state.view.name === 'server' && state.view.id === id) renderAlerts(s);
}

/** Résumé du dernier crash report (description, mods suspects) avec lien vers le rapport complet. */
async function showCrashAlert(s) {
  const crash = await api(`/servers/${s.id}/crashes/latest`).catch(() => null);
  const box = $('#crash-alert');
  if (!box || state.view.id !== s.id) return;
  // Crash dans les 2 jours suivant une mise à jour : proposer l'ancienne version
  const u = s.lastUpdate && Date.now() - new Date(s.lastUpdate.date) < 2 * 86400_000 ? s.lastUpdate : null;
  const lines = [];
  if (crash?.description) lines.push(`<b>${esc(crash.description)}</b>`);
  if (crash?.exception) lines.push(`<code class="small">${esc(crash.exception)}</code>`);
  if (crash?.suspects?.length) lines.push(t('crash.suspects', { mods: `<b>${esc(crash.suspects.join(', '))}</b>` }));
  if (crash?.missingDeps?.length) lines.push(t('crash.missing', { deps: `<b>${esc(crash.missingDeps.join(', '))}</b>` }));
  box.innerHTML = `<div class="err-box"><div style="font-weight:600;margin-bottom:6px">${t('crash.title')}</div>
    ${crash ? lines.map((l) => `<div>${l}</div>`).join('') : `<div class="small">${t('crash.noReport')}</div>`}
    ${crash ? `<button class="btn sm" id="open-crash" style="margin-top:8px">${t('crash.open')}</button>` : ''}
    ${u ? `<div style="margin-top:8px">${t('up.crashHint', { from: esc(u.from), to: esc(u.to) })}
      ${can('backups') ? `<button class="btn sm" id="crash-rollback">${t('up.rollback', { version: esc(u.from) })}</button>` : ''}</div>` : ''}</div>`;
  $('#crash-rollback')?.addEventListener('click', () => rollbackPack(s));
  $('#open-crash')?.addEventListener('click', () => {
    filesView.openFile = crash.path;
    filesView.path = 'crash-reports';
    filesView.id = s.id;
    navigate({ name: 'server', id: s.id, tab: 'files' });
  });
}

// --- Onglet console ---
function lineClass(line) {
  if (/^\[(Panel|Gestionnaire)\]/.test(line) || /^[✔✖ℹ⚠]/.test(line)) return 'l-mgr';
  if (line.startsWith('> ')) return 'l-cmd';
  if (/\b(ERROR|FATAL|Exception)\b/.test(line)) return 'l-err';
  if (/\bWARN\b/.test(line)) return 'l-warn';
  return '';
}

function appendLine(el, line) {
  const div = document.createElement('div');
  div.textContent = line;
  const c = lineClass(line);
  if (c) div.className = c;
  el.appendChild(div);
  while (el.childElementCount > 2000) el.firstChild.remove();
}

async function tabConsole(s) {
  $('#tab-content').innerHTML = `
    <div class="console" id="console"></div>
    <form class="console-input ${can('console') ? '' : 'hidden'}" id="cmd-form">
      <input name="command" placeholder="${esc(t('console.placeholder'))}" autocomplete="off">
      <button class="btn">${t('console.send')}</button>
    </form>`;
  const el = $('#console');
  const logs = await api(`/servers/${s.id}/logs`);
  if (state.view.id !== s.id) return;
  logs.forEach((l) => appendLine(el, l));
  el.scrollTop = el.scrollHeight;

  const history = [];
  let hIdx = 0;
  const input = $('#cmd-form').command;
  $('#cmd-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const command = input.value.trim();
    if (!command) return;
    history.push(command);
    hIdx = history.length;
    input.value = '';
    act(() => api(`/servers/${s.id}/command`, { method: 'POST', body: { command } }));
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' && hIdx > 0) input.value = history[--hIdx];
    else if (e.key === 'ArrowDown') input.value = history[++hIdx] ?? ((hIdx = history.length), '');
    else return;
    e.preventDefault();
  });
}

// --- Onglet joueurs ---
const avatar = (name) => `<img class="avatar" src="https://mc-heads.net/avatar/${encodeURIComponent(name)}/32" alt="" loading="lazy">`;

function tabPlayers(s) {
  $('#tab-content').innerHTML = `<div id="players-box"><p class="muted">${t('common.loading')}</p></div>`;
  loadPlayers(s.id);
}

async function loadPlayers(id) {
  const box = $('#players-box');
  if (!box) return;
  let p;
  try {
    p = await api(`/servers/${id}/players`);
  } catch (e) {
    box.innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
    return;
  }
  if (state.view.id !== id || state.view.tab !== 'players') return;
  const dis = p.running ? '' : 'disabled';
  const isOp = new Set(p.ops.map((o) => o.name.toLowerCase()));
  const btn = (action, player, label, cls = '') =>
    `<button class="btn sm ${cls}" data-pa="${action}" data-player="${esc(player)}" ${dis}>${label}</button>`;
  const section = (title, items, renderItem, empty) => `
    <div class="card"><h2 style="margin-top:0">${title} <span class="muted small">(${items.length})</span></h2>
    ${items.length ? `<div class="plist">${items.map(renderItem).join('')}</div>` : `<p class="muted small">${empty}</p>`}</div>`;

  box.innerHTML = `
    ${p.running ? '' : `<div class="warn-box">${t('players.mustRun')}</div>`}
    ${p.onlineMode ? '' : `<p class="small muted">${t('players.offlineMode')}</p>`}
    <form class="row" id="add-player" style="margin-bottom:16px">
      <input name="player" placeholder="${esc(t('players.namePh'))}" maxlength="16" autocomplete="off" style="flex:1;min-width:160px" ${dis}>
      <button class="btn" value="whitelist-add" ${dis}>${t('players.wlAdd')}</button>
      <button class="btn" value="op" ${dis}>${t('players.op')}</button>
      <button class="btn danger" value="ban" ${dis}>${t('players.ban')}</button>
    </form>
    <div class="players-grid">
      ${section(t('players.online', { n: p.online.length, max: p.maxPlayers }), p.online, (n) => `
        <div class="prow">${avatar(n)}<span class="pname">${esc(n)}${isOp.has(n.toLowerCase()) ? ' <span class="tag">op</span>' : ''}</span>
          <select class="gm" data-player="${esc(n)}" ${dis} title="${esc(t('players.gamemode'))}">
            <option value="">${t('players.gmPick')}</option><option value="gamemode-survival">${t('players.gmSurvival')}</option>
            <option value="gamemode-creative">${t('players.gmCreative')}</option><option value="gamemode-spectator">${t('players.gmSpectator')}</option></select>
          ${isOp.has(n.toLowerCase()) ? btn('deop', n, t('players.deop')) : btn('op', n, t('players.op'))}
          ${btn('kick', n, t('players.kick'))}${btn('ban', n, t('players.banShort'), 'danger')}</div>`, t('players.nobody'))}
      <div class="card"><div class="row" style="margin-bottom:10px"><h2 style="margin:0">${t('players.whitelist')} <span class="muted small">(${p.whitelist.length})</span></h2><span class="spacer"></span>
        <label class="check" style="margin:0"><input type="checkbox" id="wl-toggle" ${p.whitelistEnabled ? 'checked' : ''} ${dis}> ${t('players.enabled')}</label></div>
        ${p.whitelistEnabled ? '' : `<p class="small muted">${t('players.wlOff')}</p>`}
        ${p.whitelist.length ? `<div class="plist">${p.whitelist.map((w) => `<div class="prow">${avatar(w.name)}<span class="pname">${esc(w.name)}</span>${btn('whitelist-remove', w.name, t('players.remove'))}</div>`).join('')}</div>` : `<p class="muted small">${t('players.empty')}</p>`}
      </div>
      ${section(t('players.ops'), p.ops, (o) => `<div class="prow">${avatar(o.name)}<span class="pname">${esc(o.name)} <span class="muted small">${t('players.level', { n: esc(o.level) })}</span></span>${btn('deop', o.name, t('players.deop'))}</div>`, t('players.noOps'))}
      ${section(t('players.banned'), p.banned, (b) => `<div class="prow">${avatar(b.name)}<span class="pname">${esc(b.name)}<br><span class="muted small">${esc(b.reason || '')}</span></span>${btn('pardon', b.name, t('players.pardon'))}</div>`, t('players.noBanned'))}
      ${section(t('players.known'), p.known.slice(0, 50), (k) => `<div class="prow">${avatar(k.name)}<span class="pname">${esc(k.name)}</span>
          ${p.online.includes(k.name) ? `<span class="tag on">${t('players.onlineTag')}</span>` : ''}
          ${p.whitelistEnabled && !p.whitelist.some((w) => w.name === k.name) ? btn('whitelist-add', k.name, t('players.wlAdd')) : ''}</div>`, t('players.noKnown'))}
    </div>`;

  const run = async (action, player) => {
    let reason;
    if (action === 'ban' || action === 'kick') {
      reason = prompt(t(action === 'ban' ? 'players.reasonBan' : 'players.reasonKick', { p: player }), '');
      if (reason === null) return;
    }
    const ok = await act(() => api(`/servers/${id}/players`, { method: 'POST', body: { action, player, reason } }), t('players.sent'));
    if (ok) setTimeout(() => loadPlayers(id), 900);
  };
  box.querySelectorAll('[data-pa]').forEach((b) => b.addEventListener('click', () => run(b.dataset.pa, b.dataset.player)));
  box.querySelectorAll('select.gm').forEach((sel) =>
    sel.addEventListener('change', () => sel.value && run(sel.value, sel.dataset.player).then(() => (sel.value = ''))),
  );
  $('#wl-toggle')?.addEventListener('change', (e) => run(e.target.checked ? 'whitelist-on' : 'whitelist-off'));
  $('#add-player').addEventListener('submit', (e) => {
    e.preventDefault();
    const player = e.target.player.value.trim();
    if (!player) return toast(t('players.enterName'), true);
    run(e.submitter.value, player).then(() => (e.target.player.value = ''));
  });
}

// --- Onglet performances ---
const perf = { id: null, samples: [], ramMax: 0, tpsAvailable: false, system: null, lagEvents: [] };

function tpsLevel(tps) {
  if (tps == null) return null;
  if (tps >= 19) return { cls: 'good', icon: '✓', label: t('perf.good') };
  if (tps >= 15) return { cls: 'warn', icon: '⚠', label: t('perf.warn') };
  return { cls: 'crit', icon: '✕', label: t('perf.crit') };
}

/** Charge du thread principal (100 % = les 50 ms du tick sont toutes utilisées). */
function mainLevel(load) {
  if (load == null) return '';
  return load >= 100 ? 'st-crit' : load >= 80 ? 'st-warn' : 'st-good';
}

function perfBadges(s) {
  const st = s.runtime.stats;
  if (!st || !['running', 'starting'].includes(s.runtime.status)) return '';
  const lvl = tpsLevel(st.tps);
  return `<span class="badge" title="${esc(t('perf.cpuTitle'))}">CPU ${st.cpu}%</span>
    <span class="badge" title="${esc(t('perf.ramTitle'))}">RAM ${fmtRam(st.ram)}</span>
    ${lvl ? `<span class="badge st-${lvl.cls}" title="${esc(lvl.label)}">${lvl.icon} TPS ${st.tps}</span>` : ''}`;
}

async function tabPerf(s) {
  const box = $('#tab-content');
  box.innerHTML = `<p class="muted">${t('common.loading')}</p>`;
  const data = await api(`/servers/${s.id}/stats`).catch((e) => ((box.innerHTML = `<div class="err-box">${esc(e.message)}</div>`), null));
  if (!data || state.view.id !== s.id || state.view.tab !== 'perf') return;
  Object.assign(perf, data, { id: s.id });
  box.innerHTML = `
    <div class="tiles" id="perf-tiles"></div>
    <div class="charts">
      <div class="card"><div class="chart-title">CPU <span class="muted small">${t('perf.cpuChart', { n: data.system.cores })}</span></div><div class="chart" id="ch-cpu"></div></div>
      <div class="card"><div class="chart-title">${t('perf.main')} <span class="muted small">${t('perf.mainChart')}</span></div><div class="chart" id="ch-main"></div></div>
      <div class="card"><div class="chart-title">${t('perf.ram')} <span class="muted small">${t('perf.ramChart')}</span></div><div class="chart" id="ch-ram"></div></div>
      <div class="card"><div class="chart-title">TPS <span class="muted small">${t('perf.tpsChart')}</span></div><div class="chart" id="ch-tps"></div></div>
    </div>
    <p class="small muted" id="perf-note"></p>`;
  renderPerf();
}

function perfAddSample(sample) {
  if (!$('#perf-tiles')) return;
  perf.samples.push(sample);
  if (perf.samples.length > 720) perf.samples.shift();
  renderPerf();
}

function renderPerf() {
  const s = state.servers.get(perf.id);
  const last = perf.samples.at(-1);
  const running = ['running', 'starting'].includes(s?.runtime.status);
  const lvl = tpsLevel(last?.tps);
  const tile = (label, value, sub, cls = '') =>
    `<div class="tile ${cls}"><div class="tile-label">${label}</div><div class="tile-value">${value}</div><div class="tile-sub">${sub}</div></div>`;
  const lags = perf.lagEvents.filter((e) => Date.now() - e.t < 3_600_000).length;
  const tpsSub = lvl
    ? `${lvl.icon} ${lvl.label}${last.mspt != null ? ` · ${last.mspt} ms/tick` : ''}`
    : perf.tpsAvailable ? t('perf.measuring') : t('perf.tpsNA');
  const mainSub = last?.main != null
    ? t('perf.mainSub', { ms: last.mspt })
    : perf.tpsAvailable ? t('perf.measuring') : t('perf.tpsNA');
  $('#perf-tiles').innerHTML = running && last
    ? tile('CPU', `${last.cpu}%`, t('perf.cores', { n: perf.system.cores })) +
      tile(t('perf.main'), last.main != null ? `${last.main}%` : '—', mainSub, mainLevel(last.main)) +
      tile(t('perf.ram'), fmtRam(last.ram), t('perf.ramSub', { max: fmtRam(perf.ramMax), free: fmtRam(last.sysFree) })) +
      tile('TPS', last.tps ?? '—', tpsSub, lvl ? 'st-' + lvl.cls : '') +
      tile(t('perf.players'), last.players, t('perf.lags', { n: lags }))
    : `<div class="muted">${running ? t('perf.firstSample') : t('perf.startToSee')}</div>`;

  lineChart($('#ch-cpu'), { samples: perf.samples, key: 'cpu', max: 100, fmt: (v) => `${Math.round(v)}%` });
  lineChart($('#ch-ram'), { samples: perf.samples, key: 'ram', ref: perf.ramMax, fmt: fmtRam });
  if (perf.tpsAvailable) {
    const mainPeak = Math.max(...perf.samples.map((p) => p.main ?? 0), 0);
    lineChart($('#ch-main'), { samples: perf.samples, key: 'main', max: mainPeak > 100 ? niceCeil(mainPeak) : 100, ref: 100, label: t('perf.main'), fmt: (v) => `${Math.round(v)}%` });
    lineChart($('#ch-tps'), { samples: perf.samples, key: 'tps', max: 20, fmt: (v) => (Math.round(v * 10) / 10).toString() });
  } else {
    for (const id of ['#ch-main', '#ch-tps']) $(id).innerHTML = `<div class="chart-empty">${esc(t('perf.tpsUnsupported'))}</div>`;
  }
  $('#perf-note').textContent = t('perf.note');
}

/** Graphique en ligne SVG minimal avec infobulle au survol / toucher. */
function lineChart(el, { samples, key, max, ref, fmt, label = key.toUpperCase() }) {
  if (!el) return;
  const pts = samples.filter((p) => p[key] != null);
  if (pts.length < 2) {
    el.innerHTML = `<div class="chart-empty">${t('perf.notEnough')}</div>`;
    return;
  }
  const W = Math.max(280, el.clientWidth || 600);
  const H = 170;
  const pad = { l: 52, r: 12, t: 12, b: 24 };
  const t0 = pts[0].t;
  const t1 = pts.at(-1).t;
  const peak = Math.max(...pts.map((p) => p[key]), ref || 0);
  const yMax = max ?? niceCeil(peak * 1.1 || 1);
  const x = (tm) => pad.l + ((tm - t0) / Math.max(1, t1 - t0)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + (1 - Math.min(v, yMax) / yMax) * (H - pad.t - pad.b);
  let d = '';
  let prevT = null;
  for (const p of pts) {
    d += `${prevT && p.t - prevT < 40_000 ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p[key]).toFixed(1)}`;
    prevT = p.t;
  }
  const grid = [0, 0.5, 1]
    .map((f) => {
      const v = yMax * f;
      return `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end" class="axis">${esc(fmt(v))}</text>`;
    })
    .join('');
  const hhmm = (tm) => fmtTime(tm, { hour: '2-digit', minute: '2-digit' });
  const refLine = ref ? `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(ref)}" y2="${y(ref)}" class="ref"/>` : '';
  el.innerHTML = `
    <svg width="${W}" height="${H}" role="img" aria-label="${esc(t('perf.chartLabel', { k: label }))}">
      ${grid}${refLine}
      <text x="${pad.l}" y="${H - 6}" class="axis">${hhmm(t0)}</text>
      <text x="${W - pad.r}" y="${H - 6}" text-anchor="end" class="axis">${hhmm(t1)}</text>
      <path d="${d}" class="line"/>
      <line class="cross hidden" y1="${pad.t}" y2="${H - pad.b}"/>
      <circle class="hover-dot hidden" r="4.5"/>
      <rect x="${pad.l}" y="0" width="${W - pad.l - pad.r}" height="${H}" fill="transparent" class="hit"/>
    </svg>
    <div class="chart-tip hidden"></div>`;
  const svg = el.querySelector('svg');
  const cross = svg.querySelector('.cross');
  const dot = svg.querySelector('.hover-dot');
  const tip = el.querySelector('.chart-tip');
  const show = (clientX) => {
    const mx = clientX - svg.getBoundingClientRect().left;
    let best = pts[0];
    for (const p of pts) if (Math.abs(x(p.t) - mx) < Math.abs(x(best.t) - mx)) best = p;
    const px = x(best.t);
    const py = y(best[key]);
    cross.setAttribute('x1', px);
    cross.setAttribute('x2', px);
    dot.setAttribute('cx', px);
    dot.setAttribute('cy', py);
    [cross, dot, tip].forEach((n) => n.classList.remove('hidden'));
    tip.innerHTML = `<b>${esc(fmt(best[key]))}</b><br><span class="muted">${fmtTime(best.t)}</span>`;
    tip.style.left = `${Math.min(px + 12, W - 110)}px`;
    tip.style.top = `${Math.max(0, py - 44)}px`;
  };
  const hide = () => [cross, dot, tip].forEach((n) => n.classList.add('hidden'));
  const hit = svg.querySelector('.hit');
  hit.addEventListener('pointermove', (e) => show(e.clientX));
  hit.addEventListener('pointerdown', (e) => show(e.clientX));
  hit.addEventListener('pointerleave', hide);
}

function niceCeil(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((n) => n >= v);
}

// --- Onglet mods ---
const modsView = { id: null, mods: [], running: false, query: '', filter: 'all' };

async function tabMods(s) {
  const box = $('#tab-content');
  box.innerHTML = `<p class="muted">${t('common.loading')}</p>`;
  await loadMods(s.id);
}

async function loadMods(id) {
  const srv = state.servers.get(id);
  refreshMissing(id);
  const box = $('#tab-content');
  let data;
  try {
    data = await api(`/servers/${id}/mods`);
  } catch (e) {
    box.innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
    return;
  }
  if (state.view.id !== id || state.view.tab !== 'mods' || !box.isConnected) return;
  const keep = modsView.id === id ? { query: modsView.query, filter: modsView.filter } : { query: '', filter: 'all' };
  Object.assign(modsView, { id, ...data, ...keep });
  const dis = data.running ? 'disabled' : '';
  box.innerHTML = `
    <div id="pack-card"></div>
    <div id="mod-updates"></div>
    <div id="catalog"></div>
    ${data.running ? `<div class="warn-box">${tm(srv, 'mods.mustStop')}</div>` : ''}
    <div class="row" style="margin-bottom:12px">
      <input id="mod-q" placeholder="${esc(tm(srv, 'mods.filterPh'))}" value="${esc(modsView.query)}" style="flex:1;min-width:180px">
      <select id="mod-filter">${['all', 'enabled', 'disabled', ...(hasPlugins(srv) ? [] : ['client'])]
        .map((f) => `<option value="${f}" ${f === modsView.filter ? 'selected' : ''}>${t('mods.filter' + f[0].toUpperCase() + f.slice(1))}</option>`)
        .join('')}</select>
      ${hasPlugins(srv) ? '' : `<button class="btn" id="mod-disable-client" title="${esc(t('mods.disableClientTitle'))}" ${dis}>${t('mods.disableClient')}</button>`}
      ${can('mods') ? `<button class="btn primary" id="mod-find">${tm(srv, 'mods.find')}</button>` : ''}
      <label class="btn ${dis}" id="mod-upload-label">${t('mods.upload')}
        <input type="file" id="mod-upload" accept=".jar" multiple hidden ${dis}></label>
    </div>
    <p class="small muted" id="mod-count"></p>
    <div id="mod-list" class="mod-list ${data.running ? '' : 'droppable'}"></div>
    <p class="small muted" style="margin-top:12px">${tm(srv, 'mods.restartHint')}${data.running ? '' : ' · ' + t('mods.dropHint')}</p>`;

  renderPackCard(state.servers.get(id));
  if (catalog.id !== id) Object.assign(catalog, CATALOG_EMPTY, { id });
  renderCatalog();
  if (can('mods')) renderModUpdates(id);

  $('#mod-find')?.addEventListener('click', () => {
    catalog.open = !catalog.open;
    renderCatalog();
    if (catalog.open && !catalog.results.length) searchCatalog();
  });
  $('#mod-q').addEventListener('input', (e) => {
    modsView.query = e.target.value;
    renderModList();
  });
  $('#mod-filter').addEventListener('change', (e) => {
    modsView.filter = e.target.value;
    renderModList();
  });
  $('#mod-disable-client')?.addEventListener('click', async (e) => {
    e.target.disabled = true; // plusieurs secondes sur un gros modpack
    const r = await act(() => api(`/servers/${id}/mods/disable-client`, { method: 'POST' }));
    if (r) {
      toast(r.disabled.length ? t('mods.clientDisabled', { n: r.disabled.length, names: r.disabled.join(', ') }) : t('mods.clientNone'));
      await loadMods(id);
    } else e.target.disabled = false;
  });
  $('#mod-upload').addEventListener('change', (e) => uploadMods(id, [...e.target.files]));
  const list = $('#mod-list');
  if (!data.running) {
    list.addEventListener('dragover', (e) => {
      e.preventDefault();
      list.classList.add('drag');
    });
    list.addEventListener('dragleave', () => list.classList.remove('drag'));
    list.addEventListener('drop', (e) => {
      e.preventDefault();
      list.classList.remove('drag');
      uploadMods(id, [...e.dataTransfer.files].filter((f) => f.name.toLowerCase().endsWith('.jar')));
    });
  }
  renderModList();
}

function renderModList() {
  const list = $('#mod-list');
  if (!list) return;
  const srv = state.servers.get(modsView.id);
  const { mods, running, query, filter } = modsView;
  const q = query.trim().toLowerCase();
  const shown = mods.filter((m) => {
    if (filter === 'enabled' && !m.enabled) return false;
    if (filter === 'disabled' && m.enabled) return false;
    if (filter === 'client' && !m.clientOnly) return false;
    return !q || [m.name, m.modId, m.fileName, m.description].some((v) => String(v || '').toLowerCase().includes(q));
  });
  $('#mod-count').textContent = tm(srv, 'mods.count', { n: mods.length, enabled: mods.filter((m) => m.enabled).length });
  const dis = running ? 'disabled' : '';
  list.innerHTML = shown.length
    ? shown
        .map(
          (m) => `<div class="mod-row ${m.enabled ? '' : 'off'}">
        <div class="mod-main">
          <div><b>${esc(m.name || m.fileName)}</b> <span class="muted small">${esc(m.version || '')}</span>
            ${m.enabled ? '' : `<span class="tag">${t('mods.disabledTag')}</span>`}
            ${m.clientOnly ? `<span class="tag warn" title="${esc(t('mods.clientOnlyTitle'))}">⚠ ${t('mods.clientOnly')}</span>` : ''}</div>
          ${m.description ? `<div class="small muted mod-desc">${esc(m.description)}</div>` : ''}
          <div class="small muted mono">${esc(m.fileName)} · ${fmtSize(m.size)}</div>
        </div>
        <div class="row">
          <button class="btn sm" data-toggle="${esc(m.fileName)}" data-enabled="${m.enabled ? 0 : 1}" ${dis}>${m.enabled ? t('mods.disable') : t('mods.enable')}</button>
          <button class="btn sm danger" data-delmod="${esc(m.fileName)}" data-name="${esc(m.name || m.fileName)}" ${dis}>${t('common.delete')}</button>
        </div></div>`,
        )
        .join('')
    : `<p class="muted">${mods.length ? tm(srv, 'mods.noMatch') : tm(srv, 'mods.none')}</p>`;

  const id = modsView.id;
  list.querySelectorAll('[data-toggle]').forEach((b) =>
    b.addEventListener('click', async () => {
      const ok = await act(() =>
        api(`/servers/${id}/mods/${encodeURIComponent(b.dataset.toggle)}/toggle`, { method: 'POST', body: { enabled: b.dataset.enabled === '1' } }),
      );
      if (ok) loadMods(id);
    }),
  );
  list.querySelectorAll('[data-delmod]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(t('mods.deleteConfirm', { name: b.dataset.name }))) return;
      const ok = await act(() => api(`/servers/${id}/mods/${encodeURIComponent(b.dataset.delmod)}`, { method: 'DELETE' }), tm(srv, 'mods.deleted'));
      if (ok) loadMods(id);
    }),
  );
}

// Recherche de mods et de plugins sur Modrinth et CurseForge
const CATALOG_EMPTY = { open: false, source: 'modrinth', query: '', results: [], more: false, notice: '', loading: false, busy: false };
const catalog = { id: null, ...CATALOG_EMPTY };

function renderCatalog() {
  const box = $('#catalog');
  if (!box) return;
  if (!catalog.open) {
    box.innerHTML = '';
    return;
  }
  const srv = state.servers.get(catalog.id);
  const sources = hasPlugins(srv) ? ['modrinth'] : ['modrinth', 'curseforge'];
  box.innerHTML = `<div class="card" style="margin-bottom:16px">
    <form class="row" id="catalog-form">
      <input name="q" value="${esc(catalog.query)}" placeholder="${esc(tm(srv, 'mods.findPh'))}" aria-label="${esc(tm(srv, 'mods.findPh'))}" style="flex:1;min-width:180px">
      ${sources.length > 1 ? `<select name="source" aria-label="${esc(t('mods.source'))}">${sources
        .map((s) => `<option value="${s}" ${s === catalog.source ? 'selected' : ''}>${{ modrinth: 'Modrinth', curseforge: 'CurseForge' }[s]}</option>`)
        .join('')}</select>` : ''}
      <button class="btn primary">${t('new.search')}</button>
      <button type="button" class="btn" id="catalog-close">${t('common.close')}</button>
    </form>
    ${catalog.notice}
    <div class="catalog-list" id="catalog-list">${catalog.results.map(catalogRow).join('')}</div>
    ${catalog.loading ? `<p class="muted">${t('new.searching')}</p>` : ''}
    ${!catalog.loading && !catalog.notice && !catalog.results.length ? `<p class="muted">${tm(srv, 'mods.findNone')}</p>` : ''}
    ${catalog.more && !catalog.loading ? `<button class="btn sm" id="catalog-more" style="margin-top:10px">${t('mods.findMore')}</button>` : ''}
  </div>`;
  const form = $('#catalog-form');
  const submit = () => {
    catalog.query = form.q.value.trim();
    catalog.source = form.source?.value || 'modrinth';
    searchCatalog();
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  form.q.addEventListener('input', () => (catalog.query = form.q.value)); // gardé si l'onglet se redessine
  form.source?.addEventListener('change', submit);
  $('#catalog-close').addEventListener('click', () => {
    catalog.open = false;
    renderCatalog();
  });
  $('#catalog-more')?.addEventListener('click', () => searchCatalog(true));
  box.querySelectorAll('[data-project]').forEach((b) => b.addEventListener('click', () => showPlan(b.dataset.project)));
}

const catalogRow = (r) => `<div class="mod-row">
    <img class="mod-icon" src="${esc(r.logo || '/logo.svg')}" alt="" loading="lazy">
    <div class="mod-main">
      <div>${r.url ? link(r.url, r.name) : `<b>${esc(r.name)}</b>`} <span class="muted small">${esc(r.authors || '')} · ${t('new.downloads', { n: fmtNum(r.downloads) })}</span></div>
      <div class="small muted mod-desc">${esc(r.summary || '')}</div>
    </div>
    ${r.installed ? `<span class="tag on">${t('mods.installedTag')}</span>` : `<button class="btn sm" data-project="${esc(r.id)}">${t('mods.install')}</button>`}
    <div class="catalog-plan" data-plan="${esc(r.id)}"></div></div>`;

let catalogSearch = 0; // seule la dernière recherche lancée s'affiche
async function searchCatalog(more = false) {
  const { id, source, query } = catalog;
  const turn = ++catalogSearch;
  const offset = more ? catalog.offset : 0;
  Object.assign(catalog, { loading: true, notice: '', ...(more ? {} : { results: [], more: false }) });
  renderCatalog();
  let patch;
  try {
    const r = await api(`/servers/${id}/mods/search?source=${source}&q=${encodeURIComponent(query)}&offset=${offset}`);
    const known = new Set(catalog.results.map((x) => x.id));
    patch = {
      results: more ? [...catalog.results, ...r.results.filter((x) => !known.has(x.id))] : r.results,
      more: r.more,
      offset: offset + 20,
      notice: r.restricted ? `<div class="warn-box">${t('mods.cfRestricted')}</div>` : '',
    };
  } catch (e) {
    patch = { notice: `<div class="err-box">${esc(e.message)}</div>` };
  }
  if (turn !== catalogSearch || catalog.id !== id) return;
  Object.assign(catalog, patch, { loading: false });
  renderCatalog();
}

/** Contenu d'un plan d'installation ou de mise à jour : fichiers, dépendances et avertissements. */
function planHtml(plan) {
  const updates = plan.files.filter((f) => f.from);
  const [first, ...deps] = updates.length ? [null, ...plan.files.filter((f) => !f.from)] : plan.files;
  const names = (list) => `<b>${list.map(esc).join(', ')}</b>`;
  const players = plan.files.filter((f) => f.forPlayers).map((f) => f.name);
  const item = (f) => `${esc(f.name)} <span class="muted">${f.from ? `${esc(f.from)} → ` : ''}${esc(f.version || '')} · ${fmtSize(f.size)}</span>`;
  const list = (files) => `<ul>${files.map((f) => `<li>${item(f)}</li>`).join('')}</ul>`;
  const lines = [];
  if (updates.length) lines.push(`${t('mods.planUpdates')}${list(updates)}`);
  if (first) lines.push(`${t('mods.planMain')} ${item(first)}`);
  if (deps.length) lines.push(`${t('mods.planDeps')}${list(deps)}`);
  if (plan.enable.length) lines.push(t('mods.planEnable', { names: names(plan.enable) }));
  if (players.length) lines.push(t(updates.length ? 'mods.planPlayersUpdate' : 'mods.planPlayers', { names: names(players) }));
  const warn = [];
  if (plan.missing.length) {
    warn.push(`${t(plan.files.length ? 'mods.planMissing' : 'mods.planManual')}<ul>${plan.missing.map((m) => `<li>${m.url ? link(m.url, m.name) : esc(m.name)}</li>`).join('')}</ul>`);
  }
  if (plan.conflicts.length) warn.push(t('mods.planConflicts', { names: names(plan.conflicts) }));
  return `${lines.map((l) => `<div>${l}</div>`).join('')}
    ${warn.length ? `<div class="warn-box">${warn.map((l) => `<div>${l}</div>`).join('')}</div>` : ''}`;
}

/** Nouvelles versions des mods ou plugins installés, et retour à celles d'avant la dernière mise à jour. */
async function renderModUpdates(id, fresh = false) {
  const box = $('#mod-updates');
  const srv = state.servers.get(id);
  if (!box || !modsView.mods.length) return;
  const here = () => box.isConnected && state.view.id === id;
  const card = (html) => (box.innerHTML = `<div class="card" style="margin-bottom:16px">${html}</div>`);
  const checkButton = `<button class="btn sm" id="upd-check">${t('up.check')}</button>`;
  const bindCheck = () => $('#upd-check', box)?.addEventListener('click', () => renderModUpdates(id, true));
  card(`<span class="small muted">${t('up.checking')}</span>`);
  let info;
  try {
    info = await api(`/servers/${id}/mods/updates${fresh ? '?fresh=1' : ''}`);
  } catch (e) {
    if (!here()) return;
    card(`<div class="row"><span class="small err" style="flex:1">${esc(e.message)}</span>${checkButton}</div>`);
    return bindCheck();
  }
  if (!here()) return;
  const { updates, unknown, tracked, last } = info;
  if (!tracked && !last) {
    box.innerHTML = '';
    return;
  }
  const dis = modsView.running ? 'disabled' : '';
  card(`<div class="row"><b style="flex:1;min-width:180px">${updates.length ? t('mods.updCount', { n: updates.length }) : t('mods.updNone')}</b>
      ${updates.length ? `<button class="btn primary" data-update="">${t('mods.updAll')}</button>` : checkButton}</div>
    ${updates.map((u) => `<div class="row upd-row"><span style="flex:1;min-width:180px">${esc(u.name)} <span class="small muted">${esc(u.from)} → ${esc(u.to)}</span></span>
      ${updates.length > 1 ? `<button class="btn sm" data-update="${esc(u.fileName)}">${t('up.button')}</button>` : ''}</div>`).join('')}
    <div class="catalog-plan" id="upd-plan"></div>
    ${unknown.length ? `<details class="small muted" style="margin-top:10px"><summary>${t('mods.updUnknown', { n: unknown.length })}</summary>${unknown.map(esc).join(', ')}</details>` : ''}
    ${last ? `<div class="small muted" style="margin-top:10px">${t('mods.updLast', { date: fmtDate(last.date), names: last.items.map((i) => esc(i.name)).join(', ') })}
      <button class="btn sm" id="upd-rollback" ${dis}>${t('mods.updRollback')}</button></div>` : ''}`);
  bindCheck();
  box.querySelectorAll('[data-update]').forEach((b) => b.addEventListener('click', () => showUpdatePlan(id, b.dataset.update)));
  $('#upd-rollback', box)?.addEventListener('click', async (e) => {
    const list = last.items.map((i) => `${i.name} ${i.to} → ${i.from}`).join('\n');
    if (!confirm(t('mods.updRollbackConfirm', { list }))) return;
    e.target.disabled = true;
    const r = await act(() => api(`/servers/${id}/mods/rollback`, { method: 'POST' }), t('mods.updRolledBack'));
    if (!r) e.target.disabled = false;
    else if (here()) loadMods(id);
  });

  async function showUpdatePlan(server, file) {
    const plan = $('#upd-plan', box);
    const body = file ? { file } : {};
    plan.innerHTML = `<p class="small muted">${t('mods.planLoading')}</p>`;
    let p;
    try {
      p = await api(`/servers/${server}/mods/update-plan${file ? `?file=${encodeURIComponent(file)}` : ''}`);
    } catch (e) {
      plan.innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
      return;
    }
    plan.innerHTML = `${planHtml(p)}<div class="small muted">${tm(srv, 'mods.updBackup')}</div>
      ${modsView.running ? `<div class="warn-box">${tm(srv, 'mods.mustStop')}</div>` : ''}
      <button class="btn primary sm" id="upd-confirm" ${dis}>${t('mods.planConfirm')}</button>`;
    $('#upd-confirm', plan).addEventListener('click', async (e) => {
      e.target.disabled = true;
      e.target.textContent = t('mods.updRunning');
      const r = await act(() => api(`/servers/${server}/mods/update`, { method: 'POST', body }));
      if (r) {
        toast(t('mods.updDone', { names: r.updated.join(', ') }) + (r.java ? ' ' + t('mods.newJava', { v: r.java }) : ''));
        if (r.java) srv.recommendedJava = r.java;
      }
      if (state.view.name === 'server' && state.view.id === server && state.view.tab === 'mods') loadMods(server);
    });
  }
}

/** Ce qui sera installé (le mod, ses dépendances, les avertissements), avec le bouton pour confirmer. */
async function showPlan(project) {
  const { id, source } = catalog;
  const box = () => catalog.id === id && catalog.source === source && $(`[data-plan="${CSS.escape(project)}"]`);
  const show = (html) => {
    if (box()) box().innerHTML = html;
  };
  show(`<p class="small muted">${t('mods.planLoading')}</p>`);
  let plan;
  try {
    plan = await api(`/servers/${id}/mods/plan?source=${source}&project=${encodeURIComponent(project)}`);
  } catch (e) {
    return show(`<div class="err-box">${esc(e.message)}</div>`);
  }
  if (!box()) return;
  const first = plan.files[0];
  const srv = state.servers.get(id);
  show(`${planHtml(plan)}
    ${first && modsView.running ? `<div class="warn-box">${tm(srv, 'mods.mustStop')}</div>` : ''}
    ${first ? `<button class="btn primary sm" data-confirm ${modsView.running || catalog.busy ? 'disabled' : ''}>${t('mods.planConfirm')}</button>` : ''}`);
  $('[data-confirm]', box())?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = t('mods.installing');
    catalog.busy = true;
    const r = await act(() => api(`/servers/${id}/mods/install`, { method: 'POST', body: { source, project } }));
    catalog.busy = false;
    if (!r) {
      if (e.target.isConnected) {
        e.target.disabled = false;
        e.target.textContent = t('mods.planConfirm');
      }
      return;
    }
    toast(tm(srv, 'mods.installed', { names: r.added.join(', ') }) + (r.java ? ' ' + t('mods.newJava', { v: r.java }) : ''));
    if (r.java) srv.recommendedJava = r.java;
    if (catalog.id === id) {
      const added = new Set(r.added);
      for (const x of catalog.results) if (String(x.id) === project || added.has(x.name)) x.installed = true;
    }
    if (state.view.name === 'server' && state.view.id === id && state.view.tab === 'mods') loadMods(id);
  });
}

async function uploadMods(id, files) {
  if (!files.length) return;
  const srv = state.servers.get(id);
  let added = 0;
  for (const file of files) {
    toast(t('mods.uploading', { name: file.name }));
    try {
      const res = await fetch(`/api/servers/${id}/mods?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/java-archive' },
        body: file,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      added++;
    } catch (e) {
      toast(`${file.name} : ${e.message}`, true);
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (added) toast(tm(srv, 'mods.uploaded', { n: added }));
  loadMods(id);
}

// --- Onglet fichiers ---
const filesView = { id: null, path: '', openFile: null, editor: null };

async function tabFiles(s) {
  if (filesView.id !== s.id) Object.assign(filesView, { id: s.id, path: '', openFile: null, editor: null });
  if (filesView.openFile) {
    const file = filesView.openFile;
    filesView.openFile = null;
    return openEditor(file);
  }
  if (filesView.editor) return renderEditor();
  return loadDir(filesView.path);
}

const fileUrl = (sub, p) => `/servers/${filesView.id}/files${sub}?path=${encodeURIComponent(p)}`;

function breadcrumb(p, { linkLast = false } = {}) {
  const parts = p ? p.split('/') : [];
  const crumbs = [`<a href="#" data-dir="">${t('files.root')}</a>`];
  parts.forEach((part, i) => {
    const sub = parts.slice(0, i + 1).join('/');
    crumbs.push(i === parts.length - 1 && !linkLast ? `<b>${esc(part)}</b>` : `<a href="#" data-dir="${esc(sub)}">${esc(part)}</a>`);
  });
  return `<div class="crumbs">${crumbs.join('<span class="muted">/</span>')}</div>`;
}

function bindCrumbs(root) {
  root.querySelectorAll('[data-dir]').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      if (filesView.editor?.dirty && !confirm(t('files.unsaved'))) return;
      filesView.editor = null;
      loadDir(a.dataset.dir);
    }),
  );
}

async function loadDir(p) {
  refreshMissing(filesView.id);
  const box = $('#tab-content');
  let data;
  try {
    data = await api(fileUrl('', p));
  } catch (e) {
    if (p) return loadDir(''); // dossier supprimé entre-temps : retour à la racine
    box.innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
    return;
  }
  if (state.view.tab !== 'files' || state.view.id !== filesView.id) return;
  filesView.path = data.path;
  const join = (name) => (data.path ? `${data.path}/${name}` : name);
  box.innerHTML = `
    <div class="row" style="margin-bottom:12px">
      ${breadcrumb(data.path)}
      <span class="spacer"></span>
      <button class="btn sm" id="mkdir">${t('files.newFolder')}</button>
      <label class="btn sm primary">${t('files.upload')}<input type="file" id="file-upload" multiple hidden></label>
    </div>
    <div class="card file-table">${
      data.items.length
        ? `<table><thead><tr><th>${t('files.name')}</th><th class="hide-sm">${t('files.size')}</th><th class="hide-sm">${t('files.modified')}</th><th></th></tr></thead><tbody>
          ${data.items
            .map(
              (it) => `<tr>
              <td><a href="#" class="file-link" data-name="${esc(it.name)}" data-isdir="${it.dir ? 1 : 0}">${it.dir ? '📁' : '📄'} ${esc(it.name)}</a></td>
              <td class="hide-sm muted small">${it.dir ? '' : fmtSize(it.size)}</td>
              <td class="hide-sm muted small">${it.mtime ? fmtDate(it.mtime) : ''}</td>
              <td class="row" style="justify-content:flex-end;flex-wrap:nowrap">
                ${it.dir ? '' : `<a class="btn sm" href="/api${fileUrl('/download', join(it.name))}" download>${t('bk.download')}</a>`}
                <button class="btn sm danger" data-del="${esc(it.name)}">${t('common.delete')}</button></td></tr>`,
            )
            .join('')}</tbody></table>`
        : `<p class="muted" style="margin:0">${t('files.empty')}</p>`
    }</div>`;
  bindCrumbs(box);
  box.querySelectorAll('.file-link').forEach((a) =>
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const target = join(a.dataset.name);
      if (a.dataset.isdir === '1') loadDir(target);
      else openEditor(target);
    }),
  );
  box.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(t('files.deleteConfirm', { name: b.dataset.del }))) return;
      const ok = await act(() => api(fileUrl('', join(b.dataset.del)), { method: 'DELETE' }), t('files.deleted'));
      if (ok) loadDir(data.path);
    }),
  );
  $('#mkdir').addEventListener('click', async () => {
    const name = prompt(t('files.folderPrompt'), '');
    if (!name) return;
    const ok = await act(() => api(`/servers/${filesView.id}/files/mkdir`, { method: 'POST', body: { path: join(name.trim()) } }));
    if (ok) loadDir(data.path);
  });
  $('#file-upload').addEventListener('change', async (e) => {
    let n = 0;
    for (const file of e.target.files) {
      try {
        const res = await fetch(`/api/servers/${filesView.id}/files/upload?path=${encodeURIComponent(data.path)}&name=${encodeURIComponent(file.name)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
        n++;
      } catch (err) {
        toast(`${file.name} : ${err.message}`, true);
      }
    }
    if (n) toast(t('files.uploaded', { n }));
    loadDir(data.path);
  });
}

async function openEditor(p) {
  try {
    const file = await api(fileUrl('/content', p));
    filesView.editor = { path: file.path, content: file.content, original: file.content, dirty: false };
    renderEditor();
  } catch (e) {
    toast(e.message, true);
    if (!$('.file-table')) loadDir(p.split('/').slice(0, -1).join('/'));
  }
}

function renderEditor() {
  const ed = filesView.editor;
  const box = $('#tab-content');
  const parent = ed.path.split('/').slice(0, -1).join('/');
  box.innerHTML = `
    <div class="row" style="margin-bottom:10px">
      ${breadcrumb(ed.path)}
      <span class="spacer"></span>
      <span class="small muted" id="ed-state"></span>
      <a class="btn sm" href="/api${fileUrl('/download', ed.path)}" download>${t('bk.download')}</a>
      <button class="btn sm" id="ed-close">${t('files.close')}</button>
      <button class="btn sm primary" id="ed-save" disabled>${t('common.save')}</button>
    </div>
    <textarea id="editor" class="editor" spellcheck="false">${esc(ed.content)}</textarea>
    <p class="small muted">${t('files.hint')}</p>`;
  bindCrumbs(box);
  const area = $('#editor');
  const sync = () => {
    ed.content = area.value;
    ed.dirty = ed.content !== ed.original;
    $('#ed-save').disabled = !ed.dirty;
    $('#ed-state').textContent = ed.dirty ? t('sched.unsaved') : '';
  };
  const save = async () => {
    if (!ed.dirty) return;
    const ok = await act(() => api(fileUrl('/content', ed.path), { method: 'PUT', body: ed.content, text: true }), t('files.saved'));
    if (ok) {
      ed.original = ed.content;
      sync();
    }
  };
  area.addEventListener('input', sync);
  area.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      save();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end');
      sync();
    }
  });
  $('#ed-save').addEventListener('click', save);
  $('#ed-close').addEventListener('click', () => {
    if (ed.dirty && !confirm(t('files.unsaved'))) return;
    filesView.editor = null;
    loadDir(parent);
  });
  sync();
}

// --- Onglet tâches planifiées ---
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // lundi → dimanche
const dayName = (d) => new Intl.DateTimeFormat(locale(), { weekday: 'short' }).format(new Date(2024, 0, 7 + d)); // 07/01/2024 = dimanche
const schedView = { id: null, list: [], dirty: false };

async function tabSchedules(s) {
  const box = $('#tab-content');
  box.innerHTML = `<p class="muted">${t('common.loading')}</p>`;
  try {
    schedView.list = await api(`/servers/${s.id}/schedules`);
  } catch (e) {
    box.innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
    return;
  }
  if (state.view.id !== s.id || state.view.tab !== 'schedules') return;
  schedView.id = s.id;
  schedView.dirty = false;
  renderSchedules();
}

function renderSchedules() {
  const box = $('#tab-content');
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const types = ['restart', 'start', 'stop', 'backup', 'command'];
  box.innerHTML = `
    <p class="small muted">${t('sched.help', { tz: esc(tz) })}</p>
    <div id="sched-list" class="sched-list">${
      schedView.list.length
        ? schedView.list
            .map(
              (sc, i) => `<div class="sched-row card ${sc.enabled ? '' : 'off'}" data-i="${i}">
          <div class="row">
            <label class="check" style="margin:0" title="${esc(t('sched.enabled'))}"><input type="checkbox" data-f="enabled" ${sc.enabled ? 'checked' : ''}></label>
            <select data-f="type">${types.map((ty) => `<option value="${ty}" ${ty === sc.type ? 'selected' : ''}>${t('sched.type.' + ty)}</option>`).join('')}</select>
            <span class="muted">${t('sched.at')}</span>
            <input type="time" data-f="time" value="${esc(sc.time)}" required>
            ${sc.type === 'command' ? `<input data-f="command" value="${esc(sc.command)}" placeholder="${esc(t('sched.commandPh'))}" style="flex:1;min-width:160px">` : ''}
            <span class="spacer"></span>
            <button class="btn sm danger" data-remove="${i}">${t('sched.remove')}</button>
          </div>
          <div class="row" style="margin-top:10px">
            <div class="days">${DAY_ORDER.map((d) => `<button type="button" class="day-btn ${sc.days.includes(d) ? 'on' : ''}" data-day="${d}">${esc(dayName(d))}</button>`).join('')}</div>
            <span class="small muted">${sc.days.length ? '' : t('sched.everyday')}</span>
            ${sc.type === 'restart' || sc.type === 'stop' ? `<label class="check small" style="margin:0"><input type="checkbox" data-f="warn" ${sc.warn ? 'checked' : ''}> ${t('sched.warn')}</label>` : ''}
          </div>
          <div class="small muted" style="margin-top:8px">${
            !sc.enabled ? t('sched.disabled') : sc.nextRun && !schedView.dirty ? t('sched.next', { date: fmtDate(sc.nextRun) }) : ''
          }</div>
        </div>`,
            )
            .join('')
        : `<p class="muted">${t('sched.none')}</p>`
    }</div>
    <div class="row" style="margin-top:14px">
      <button class="btn" id="sched-add">${t('sched.add')}</button>
      <span class="spacer"></span>
      <span class="small muted">${schedView.dirty ? t('sched.unsaved') : ''}</span>
      <button class="btn primary" id="sched-save" ${schedView.dirty ? '' : 'disabled'}>${t('common.save')}</button>
    </div>`;

  const changed = () => {
    schedView.dirty = true;
    renderSchedules();
  };
  box.querySelectorAll('.sched-row').forEach((row) => {
    const sc = schedView.list[Number(row.dataset.i)];
    row.querySelectorAll('[data-f]').forEach((input) =>
      input.addEventListener('change', () => {
        const f = input.dataset.f;
        sc[f] = input.type === 'checkbox' ? input.checked : input.value;
        if (f === 'type' && (sc.type === 'restart' || sc.type === 'stop') && sc.warn === undefined) sc.warn = true;
        changed();
      }),
    );
    row.querySelectorAll('[data-day]').forEach((b) =>
      b.addEventListener('click', () => {
        const d = Number(b.dataset.day);
        sc.days = sc.days.includes(d) ? sc.days.filter((x) => x !== d) : [...sc.days, d];
        changed();
      }),
    );
  });
  box.querySelectorAll('[data-remove]').forEach((b) =>
    b.addEventListener('click', () => {
      schedView.list.splice(Number(b.dataset.remove), 1);
      changed();
    }),
  );
  $('#sched-add').addEventListener('click', () => {
    schedView.list.push({ type: 'restart', time: '04:00', days: [], command: '', warn: true, enabled: true });
    changed();
  });
  $('#sched-save').addEventListener('click', async () => {
    const saved = await act(() => api(`/servers/${schedView.id}/schedules`, { method: 'PUT', body: schedView.list }), t('sched.saved'));
    if (saved) {
      schedView.list = saved;
      schedView.dirty = false;
      renderSchedules();
    }
  });
}

// --- Onglet réglages ---
async function tabSettings(s) {
  const javas = await getJavas();
  const rec = s.recommendedJava;
  $('#tab-content').innerHTML = `
    <form class="form" id="srv-form">
      <div class="grid2">
        <label class="field"><span>${t('srv.name')}</span><input name="name" value="${esc(s.name)}"></label>
        <label class="field"><span>Port</span><input name="port" type="number" value="${esc(s.port)}"></label>
        <label class="field"><span>${t('srv.ramMax')}</span><input name="ramMB" type="number" step="512" min="512" value="${esc(s.ramMB)}"></label>
        <label class="field"><span>Java${rec ? t('srv.javaRec', { v: rec }) : ''}</span>${javaSelect('javaPath', s.javaPath, javas)}</label>
      </div>
      <label class="field"><span>${t('srv.jvmArgs')}</span>
        <input name="jvmArgs" value="${esc(s.jvmArgs)}" placeholder="-XX:+UseG1GC -XX:MaxGCPauseMillis=200"></label>
      <label class="check"><input type="checkbox" name="autoRestart" ${s.autoRestart ? 'checked' : ''}> ${t('srv.autoRestart')}</label>
      <label class="check"><input type="checkbox" name="autoStart" ${s.autoStart ? 'checked' : ''}> ${t('srv.autoStart')}</label>
      <h2>${t('srv.autoBackups')}</h2>
      <label class="check"><input type="checkbox" name="abEnabled" ${s.autoBackup?.enabled ? 'checked' : ''}> ${t('srv.abEnable')}</label>
      <div class="grid2">
        <label class="field"><span>${t('srv.abInterval')}</span><input name="abInterval" type="number" step="0.25" min="0.25" value="${esc(s.autoBackup?.intervalHours)}"></label>
        <label class="field"><span>${t('srv.abKeep')}</span><input name="abKeep" type="number" min="1" value="${esc(s.autoBackup?.keep)}"></label>
      </div>
      <div class="row">
        ${can('config') ? `<button class="btn primary">${t('common.save')}</button>` : ''}
        <span class="spacer"></span>
        ${can('delete') ? `<button type="button" class="btn danger" id="delete-srv">${t('srv.delete')}</button>` : ''}
      </div>
      <p class="small muted" style="margin-top:20px">${t('srv.folder')} <code>${esc(s.dir)}</code><br>${t('srv.applyNext')}</p>
    </form>`;
  $('#srv-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const updated = await act(
      () =>
        api(`/servers/${s.id}`, {
          method: 'PATCH',
          body: {
            name: f.name.value,
            port: f.port.value,
            ramMB: f.ramMB.value,
            javaPath: f.javaPath.value,
            jvmArgs: f.jvmArgs.value,
            autoRestart: f.autoRestart.checked,
            autoStart: f.autoStart.checked,
            autoBackup: { enabled: f.abEnabled.checked, intervalHours: f.abInterval.value, keep: f.abKeep.value },
          },
        }),
      t('srv.saved'),
    );
    if (updated) {
      state.servers.set(s.id, updated);
      navigate({ name: 'server', id: s.id, tab: 'settings' });
    }
  });
  $('#delete-srv')?.addEventListener('click', async () => {
    if (!confirm(t('srv.deleteConfirm', { name: s.name }))) return;
    const withBackups = confirm(t('srv.deleteBackups'));
    const ok = await act(() => api(`/servers/${s.id}?backups=${withBackups ? 1 : 0}`, { method: 'DELETE' }), t('srv.deleted'));
    if (ok) {
      state.servers.delete(s.id);
      navigate({ name: 'home' });
    }
  });
}

// --- Onglet Discord : notifications et bot, pour ce serveur seulement ---
async function tabDiscord(s) {
  const box = $('#tab-content');
  box.innerHTML = `<p class="muted">${t('common.loading')}</p>`;
  let d;
  try {
    d = await api(`/servers/${s.id}/discord`);
  } catch (e) {
    return toast(e.message, true);
  }
  if (state.view.id !== s.id || state.view.tab !== 'discord' || !box.isConnected) return;
  box.innerHTML = `
    <form class="form" id="dc-form">
      <h2 style="margin-top:0">${t('settings.discord')}</h2>
      ${['panel', 'own', 'off']
        .map((m) => `<label class="check"><input type="radio" name="mode" value="${m}" ${d.mode === m ? 'checked' : ''}> ${t('dc.mode.' + m)}</label>`)
        .join('')}
      <p class="muted small" data-mode="panel">${t(d.panelWebhook ? 'dc.panelOn' : 'dc.panelOff')}</p>
      <p class="muted small" data-mode="off">${t('dc.offHelp')}</p>
      <div data-mode="own">
        <label class="field"><span>${t('settings.webhook')}</span>
          <input name="webhook" value="${esc(d.webhook)}" placeholder="https://discord.com/api/webhooks/…" autocomplete="off">
          <span class="small muted">${t(d.panelWebhook ? 'dc.webhookHelp' : 'dc.webhookNone')}</span>
        </label>
        <div class="field"><span class="small muted">${t('settings.events')}</span>
          ${Object.keys(d.events)
            .map((k) => `<label class="check" style="margin:4px 0"><input type="checkbox" data-ev="${k}" ${d.events[k] ? 'checked' : ''}> ${t('dc.ev.' + k)}</label>`)
            .join('')}
        </div>
      </div>
      <h2>${t('bot.title')}</h2>
      <label class="check" style="margin-bottom:4px"><input type="checkbox" name="bot" ${d.bot ? 'checked' : ''} ${can('panel') ? '' : 'disabled'}> ${t('dc.bot')}</label>
      <p class="muted small" style="margin-top:0">${t('dc.botHelp')}${can('panel') ? '' : ` ${t('dc.botPerm')}`}</p>
      <div class="row">
        <button class="btn primary">${t('common.save')}</button>
        <button type="button" class="btn" id="dc-test" ${d.canTest ? '' : 'disabled'}>${t('settings.test')}</button>
      </div>
    </form>`;
  const form = $('#dc-form');
  const showMode = () => form.querySelectorAll('[data-mode]').forEach((el) => el.classList.toggle('hidden', el.dataset.mode !== form.mode.value));
  showMode();
  form.addEventListener('input', () => {
    showMode();
    $('#dc-test').disabled = true; // le test utilise le réglage enregistré
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { mode: form.mode.value, webhook: form.webhook.value };
    body.events = Object.fromEntries([...form.querySelectorAll('[data-ev]')].map((c) => [c.dataset.ev, c.checked]));
    if (can('panel')) body.bot = form.bot.checked;
    let saved;
    if (!(await act(async () => (saved = await api(`/servers/${s.id}/discord`, { method: 'PUT', body })), t('dc.saved')))) return;
    const current = state.servers.get(s.id);
    if (current) current.discord = { mode: saved.mode, bot: saved.bot };
    if (state.view.id === s.id && state.view.tab === 'discord') tabDiscord(s);
  });
  $('#dc-test').addEventListener('click', () => act(() => api(`/servers/${s.id}/discord/test`, { method: 'POST' }), t('settings.testSent')));
}

// --- Onglet sauvegardes ---
async function tabBackups(s) {
  const box = $('#tab-content');
  const load = async () => {
    const list = await api(`/servers/${s.id}/backups`);
    if (state.view.id !== s.id || state.view.tab !== 'backups') return;
    box.innerHTML = `
      <div class="row" style="margin-bottom:14px">
        <button class="btn primary" id="new-backup">${t('bk.now')}</button>
        <span class="muted small">${t(hasPlugins(s) ? 'bk.hintPlugins' : 'bk.hint', { folder: '<code>world.before-restore</code>', plugins: '<code>plugins.before-restore</code>' })}</span>
      </div>
      ${list.length ? `<table><thead><tr><th>${t('bk.name')}</th><th>${t('bk.date')}</th><th>${t('bk.size')}</th><th></th></tr></thead><tbody>${list
        .map(
          (b) => `<tr><td>${b.auto ? '⏱' : b.full || b.beforeMods ? '⬆' : '👤'} ${esc(b.name)}${b.full ? ` <span class="tag" title="${esc(t('bk.fullTitle'))}">${t('bk.full')}</span>` : ''}${b.beforeMods ? ` <span class="tag">${t('bk.beforeMods')}</span>` : ''}${b.plugins ? ` <span class="tag">${t('bk.withPlugins')}</span>` : ''}</td><td>${fmtDate(b.date)}</td><td>${fmtSize(b.size)}</td>
          <td class="row" style="justify-content:flex-end">
            <a class="btn sm" href="/api/servers/${esc(s.id)}/backups/${encodeURIComponent(b.name)}/download">${t('bk.download')}</a>
            <button class="btn sm" data-restore="${esc(b.name)}" data-plugins="${b.plugins}">${t('bk.restore')}</button>
            <button class="btn sm danger" data-del="${esc(b.name)}">${t('common.delete')}</button></td></tr>`,
        )
        .join('')}</tbody></table>` : `<p class="muted">${t('bk.none')}</p>`}`;
    $('#new-backup').addEventListener('click', async (e) => {
      e.target.disabled = true;
      e.target.textContent = t('bk.running');
      await act(() => api(`/servers/${s.id}/backups`, { method: 'POST' }), t('bk.created'));
      load();
    });
    box.querySelectorAll('[data-restore]').forEach((b) =>
      b.addEventListener('click', async () => {
        if (!confirm(t('bk.restoreConfirm', { name: b.dataset.restore }))) return;
        const plugins = b.dataset.plugins === 'true' && confirm(t('bk.restorePlugins'));
        await act(() => api(`/servers/${s.id}/backups/${encodeURIComponent(b.dataset.restore)}/restore`, { method: 'POST', body: { plugins } }), t('bk.restored'));
        if (b.dataset.restore.startsWith('update-')) refreshServers().then(render); // version du modpack changée
        else load();
      }),
    );
    box.querySelectorAll('[data-del]').forEach((b) =>
      b.addEventListener('click', async () => {
        if (!confirm(t('bk.deleteConfirm', { name: b.dataset.del }))) return;
        await act(() => api(`/servers/${s.id}/backups/${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' }));
        load();
      }),
    );
  };
  box.innerHTML = `<p class="muted">${t('common.loading')}</p>`;
  await load().catch((e) => (box.innerHTML = `<div class="err-box">${esc(e.message)}</div>`));
}

// --- Onglet server.properties ---
async function tabProperties(s) {
  const text = await api(`/servers/${s.id}/properties`);
  $('#tab-content').innerHTML = `
    <p class="muted small">${t('props.hint')}</p>
    <textarea id="props" spellcheck="false" style="width:100%;height:calc(100vh - 360px);min-height:300px;font-family:ui-monospace,Consolas,monospace;font-size:12.5px">${esc(text)}</textarea>
    <div class="row" style="margin-top:10px"><button class="btn primary" id="save-props">${t('common.save')}</button></div>`;
  $('#save-props').addEventListener('click', async () => {
    const ok = await act(() => api(`/servers/${s.id}/properties`, { method: 'PUT', body: $('#props').value, text: true }), t('props.saved'));
    if (ok) refreshServers();
  });
}

// ---------- WebSocket temps réel ----------
let ws = null;
function connectWs() {
  if (ws && ws.readyState <= 1) return;
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    const viewing = state.view?.name === 'server' && state.view.id === msg.id;
    if (msg.type === 'log' && viewing) {
      const el = $('#console');
      if (el) {
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        appendLine(el, msg.line);
        if (atBottom) el.scrollTop = el.scrollHeight;
      }
    } else if (msg.type === 'status') {
      const s = state.servers.get(msg.id);
      if (!s) return;
      const prev = s.runtime.status;
      s.runtime = { ...s.runtime, ...msg };
      renderSidebar();
      if (viewing) {
        // Fin d'installation : recharger les infos (version MC, loader, mods manquants)
        if (prev === 'installing' && msg.status !== 'installing') {
          refreshServers().then(() => state.view.id === msg.id && render());
        } else {
          renderStatus();
          if (prev !== msg.status) renderAlerts(s);
          if (state.view.tab === 'players') loadPlayers(s.id);
          if (state.view.tab === 'mods' && Boolean(prev === 'stopped' || prev === 'crashed') !== Boolean(msg.status === 'stopped' || msg.status === 'crashed')) loadMods(s.id);
        }
      }
    } else if (msg.type === 'stats') {
      const s = state.servers.get(msg.id);
      if (!s) return;
      s.runtime.stats = msg.sample;
      if (viewing) {
        renderStatus();
        if (state.view.tab === 'perf') perfAddSample(msg.sample);
      }
    } else if (msg.type === 'java') {
      onJavaProgress(msg);
    }
  };
  ws.onclose = () =>
    setTimeout(() => {
      if (!state.me) return; // déconnecté : pas de reconnexion
      refreshServers().catch(() => {});
      connectWs();
    }, 2000);
}

// ---------- Connexion, premier lancement, invitation ----------
let authMode = 'login';
let authStatus = null;

function inviteToken() {
  const [, name, token] = location.hash.split('/');
  return name === 'invite' && token ? token : null;
}

async function renderAuth(mode) {
  authMode = mode;
  document.body.classList.add('auth');
  const token = inviteToken();
  let invite = null;
  if (mode === 'invite') {
    invite = await api(`/auth/invite/${encodeURIComponent(token)}`).catch((e) => ({ error: e.message }));
  }
  const langs = `<div class="lang-switch" style="display:inline-flex">${Object.keys(LANGS)
    .map((l) => `<button type="button" class="lang-btn ${l === getLang() ? 'active' : ''}" data-lang="${l}">${l.toUpperCase()}</button>`)
    .join('')}</div>`;
  const field = (name, label, type = 'text', extra = '') =>
    `<label class="field"><span>${label}</span><input name="${name}" type="${type}" required ${extra}></label>`;
  const title = { setup: t('auth.setupTitle'), login: t('auth.loginTitle'), invite: t('auth.inviteTitle') }[mode];
  const help = { setup: t('auth.setupHelp'), login: '', invite: t('auth.inviteHelp') }[mode];
  let body;
  if (mode === 'setup' && !authStatus.setupAllowed) {
    body = `<div class="warn-box">${t('auth.setupLocalOnly')}</div>`;
  } else if (mode === 'invite' && invite.error) {
    body = `<div class="err-box">${esc(invite.error)}</div><button type="button" class="btn" id="to-login">${t('auth.toLogin')}</button>`;
  } else {
    body = `<form class="form" id="auth-form">
      ${field('username', t('auth.username'), 'text', 'autocomplete="username" minlength="3" maxlength="32" autofocus')}
      ${field('password', t('auth.password'), 'password', `autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" ${mode === 'login' ? '' : 'minlength="8"'}`)}
      ${mode !== 'login' ? field('password2', t('auth.passwordConfirm'), 'password', 'autocomplete="new-password" minlength="8"') : ''}
      ${mode === 'setup' && authStatus.setupNeedsCode ? field('code', t('auth.setupCode'), 'password', 'autocomplete="off"') + `<p class="small muted" style="margin-top:-6px">${t('auth.setupCodeHelp')}</p>` : ''}
      <button class="btn primary">${{ setup: t('auth.setupSubmit'), login: t('auth.loginSubmit'), invite: t('auth.inviteSubmit') }[mode]}</button>
    </form>`;
  }
  main.innerHTML = `<div class="auth-box">
    <div class="row"><div class="brand"><img src="logo.svg" alt="" width="26" height="26"> <span>Modpack Panel</span></div><span class="spacer"></span>${langs}</div>
    <h1>${title}</h1>${help ? `<p class="muted">${help}</p>` : ''}${body}</div>`;
  main.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', () => b.dataset.lang !== getLang() && changeLang(b.dataset.lang)));
  $('#to-login')?.addEventListener('click', () => {
    history.replaceState(null, '', '#/');
    renderAuth('login');
  });
  $('#auth-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (mode !== 'login' && f.password !== f.password2) return toast(t('auth.passwordMismatch'), true);
    if (mode === 'login') return signIn(f);
    const path = { setup: '/auth/setup', invite: '/auth/register' }[mode];
    const res = await act(() => api(path, { method: 'POST', body: { ...f, token } }));
    if (!res) return;
    if (mode === 'invite') history.replaceState(null, '', '#/');
    await enterPanel(res.user);
  });
}

/** Connexion ; si le compte a la double authentification, demande ensuite le code. */
async function signIn(credentials) {
  try {
    const res = await api('/auth/login', { method: 'POST', body: credentials });
    await enterPanel(res.user);
    if (res.method === 'rescue') toast(t('tfa.rescued'));
    else if (res.method === 'recovery') toast(t('tfa.recoveryUsed', { n: res.recoveryLeft }));
  } catch (e) {
    if (e.code === 'totp_required') return renderCodeStep(credentials);
    toast(e.message, true);
    const input = $('#code-form input');
    if (input) input.value = '';
    input?.focus();
  }
}

function renderCodeStep({ username, password }) {
  $('.auth-box').innerHTML = `<div class="brand"><img src="logo.svg" alt="" width="26" height="26"> <span>Modpack Panel</span></div>
    <h1>${t('tfa.codeTitle')}</h1><p class="muted">${t('tfa.codeHelp')}</p>
    <form class="form" id="code-form">
      <label class="field"><span>${t('tfa.code')}</span><input name="code" class="code-input" required autocomplete="one-time-code" autocapitalize="characters" maxlength="20" autofocus></label>
      <div class="row"><button class="btn primary">${t('auth.loginSubmit')}</button><button type="button" class="btn" id="code-back">${t('users.cancel')}</button></div>
    </form>
    <details class="small" style="margin-top:20px"><summary>${t('tfa.lost')}</summary>
      <p class="muted">${t('tfa.lostHelp')}</p><button type="button" class="btn sm" id="code-rescue">${t('tfa.rescue')}</button><div id="rescue-info"></div></details>`;
  $('#code-form input').focus();
  $('#code-form').addEventListener('submit', (e) => {
    e.preventDefault();
    signIn({ username, password, code: e.target.code.value });
  });
  $('#code-back').addEventListener('click', () => renderAuth('login'));
  $('#code-rescue').addEventListener('click', async () => {
    const res = await act(() => api('/auth/rescue', { method: 'POST', body: { username, password } }));
    if (res) $('#rescue-info').innerHTML = `<div class="info-box">${t('tfa.rescueFile', { file: `<b class="mono" style="word-break:break-all">${esc(res.file)}</b>` })}</div>`;
  });
}

async function logout() {
  await api('/auth/logout', { method: 'POST' }).catch(() => {});
  state.me = null;
  ws?.close();
  renderAuth('login');
}

let started = false;
async function enterPanel(user) {
  state.me = user;
  document.body.classList.remove('auth');
  // Premier lancement : le backend adopte la langue choisie
  if (can('panel') && !authStatus?.language) api('/settings', { method: 'PUT', body: { language: getLang() } }).catch(() => {});
  renderChrome();
  await refreshServers().catch((e) => toast(e.message, true));
  navigate(viewFromHash());
  connectWs();
  if (!started) {
    started = true;
    watchUpdates();
    window.addEventListener('hashchange', () => {
      if (!state.me) return;
      const v = viewFromHash();
      if (JSON.stringify(v) !== JSON.stringify(state.view)) navigate(v);
    });
  }
}

// ---------- Utilisateurs ----------
const permLabel = (p) => t('perm.' + p);

function permCheckboxes(perms, prefix) {
  return `<div class="perm-grid">${usersView.permissions
    .map((p) => `<label class="check" title="${esc(t('permHelp.' + p))}"><input type="checkbox" data-${prefix}-perm="${p}" ${perms.includes(p) ? 'checked' : ''}> ${permLabel(p)}</label>`)
    .join('')}</div>`;
}

function serverCheckboxes(servers, prefix) {
  const all = servers === '*';
  return `<label class="check"><input type="checkbox" data-${prefix}-all ${all ? 'checked' : ''}> ${t('users.allServers')}</label>
    <div class="perm-grid ${all ? 'hidden' : ''}" data-${prefix}-list>${[...state.servers.values()]
      .map((s) => `<label class="check"><input type="checkbox" data-${prefix}-srv="${esc(s.id)}" ${!all && servers.includes(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`)
      .join('') || `<span class="small muted">${t('nav.noServers')}</span>`}</div>`;
}

function readAccess(root, prefix) {
  const permissions = [...root.querySelectorAll(`[data-${prefix}-perm]`)].filter((c) => c.checked).map((c) => c.getAttribute(`data-${prefix}-perm`));
  const all = root.querySelector(`[data-${prefix}-all]`).checked;
  const servers = all ? '*' : [...root.querySelectorAll(`[data-${prefix}-srv]`)].filter((c) => c.checked).map((c) => c.getAttribute(`data-${prefix}-srv`));
  return { permissions, servers };
}

function bindAccess(root, prefix) {
  const allBox = root.querySelector(`[data-${prefix}-all]`);
  allBox.addEventListener('change', () => root.querySelector(`[data-${prefix}-list]`).classList.toggle('hidden', allBox.checked));
  root.querySelectorAll('[data-preset]').forEach((b) =>
    b.addEventListener('click', () => {
      const perms = usersView.presets[b.dataset.preset];
      root.querySelectorAll(`[data-${prefix}-perm]`).forEach((c) => (c.checked = perms.includes(c.getAttribute(`data-${prefix}-perm`))));
    }),
  );
}

const presetButtons = () =>
  `<div class="row small" style="margin-top:6px"><span class="muted">${t('users.presets')}</span>${Object.keys(usersView.presets)
    .map((k) => `<button type="button" class="btn ghost small" data-preset="${k}">${t('preset.' + k)}</button>`)
    .join('')}</div>`;

const usersView = { permissions: [], presets: {}, editing: null, lastInvite: null };
const inviteUrl = (token) => `${location.origin}${location.pathname}#/invite/${token}`;

function accessSummary(u) {
  const perms = u.permissions.length ? u.permissions.map(permLabel).join(', ') : t('users.viewOnly');
  const servers = u.servers === '*' ? t('users.allServers') : u.servers.map((id) => state.servers.get(id)?.name || id).join(', ') || t('users.noServer');
  return `<div class="small muted">${t('users.rights')} ${esc(perms)}</div><div class="small muted">${t('users.servers')} ${esc(servers)}</div>`;
}

async function renderUsers() {
  const accountCard = `<h2>${t('users.myAccount')}</h2>
    <form class="card form" id="pw-form">
      <p class="muted small" style="margin-top:0">${t('users.signedInAs', { name: esc(state.me.username) })} · ${isOwner() ? t('users.owner') : t('users.member')}</p>
      ${isOwner() ? '' : accessSummary(state.me)}
      <label class="field"><span>${t('users.currentPassword')}</span><input name="current" type="password" required autocomplete="current-password"></label>
      <label class="field"><span>${t('users.newPassword')}</span><input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
      <div class="row"><button class="btn primary">${t('users.changePassword')}</button><span class="spacer"></span><button type="button" class="btn" id="logout2">${t('auth.logout')}</button></div>
    </form>
    <h2>${t('tfa.title')}</h2><div class="card form" id="tfa-card"></div>`;
  if (!isOwner()) {
    main.innerHTML = `<h1>${t('nav.account')}</h1>${accountCard}`;
    return bindAccountCard();
  }
  main.innerHTML = `<h1>${t('nav.users')}</h1><p class="muted">${t('common.loading')}</p>`;
  const data = await api('/users');
  if (state.view.name !== 'users') return;
  Object.assign(usersView, { permissions: data.permissions, presets: data.presets });
  const members = data.users.filter((u) => u.role !== 'owner');
  main.innerHTML = `<h1>${t('nav.users')}</h1>
    <p class="muted">${t('users.help')}</p>
    <h2>${t('users.invite')}</h2>
    <div class="card form" id="invite-card" style="max-width:720px">
      <p class="muted small" style="margin-top:0">${t('users.inviteHelp')}</p>
      <b>${t('users.rights')}</b>${presetButtons()}${permCheckboxes(data.presets.moderator, 'inv')}
      <b>${t('users.servers')}</b>${serverCheckboxes('*', 'inv')}
      <div class="row" style="margin-top:12px"><button class="btn primary" id="inv-create">${t('users.createInvite')}</button></div>
      ${usersView.lastInvite ? `<div style="margin-top:12px"><label class="field"><span>${t('users.inviteLink')}</span>
        <input class="invite-link" readonly value="${esc(inviteUrl(usersView.lastInvite))}"></label>
        <div class="row"><button class="btn" id="inv-copy">${t('bot.copy')}</button><span class="small muted">${t('users.inviteLinkHelp')}</span></div></div>` : ''}
    </div>
    ${data.invites.length ? `<h2>${t('users.pendingInvites')}</h2><div class="user-list" style="max-width:720px">${data.invites
      .map((i) => `<div class="user-row row"><div style="flex:1;min-width:200px">${accessSummary(i)}
        <div class="small muted">${t('users.expires', { date: fmtDate(i.expiresAt) })}</div></div>
        <button class="btn" data-copy-inv="${esc(i.token)}">${t('bot.copy')}</button>
        <button class="btn danger" data-revoke="${esc(i.token)}">${t('users.revoke')}</button></div>`)
      .join('')}</div>` : ''}
    <h2>${t('users.members')}</h2>
    <div class="user-list" style="max-width:720px">${members
      .map((u) =>
        usersView.editing === u.id
          ? `<div class="user-row" id="edit-user"><b>${esc(u.username)}</b>
              <div style="margin-top:8px"><b class="small">${t('users.rights')}</b>${presetButtons()}${permCheckboxes(u.permissions, 'ed')}
              <b class="small">${t('users.servers')}</b>${serverCheckboxes(u.servers, 'ed')}</div>
              <div class="row" style="margin-top:10px"><button class="btn primary" id="ed-save">${t('common.save')}</button><button class="btn" id="ed-cancel">${t('users.cancel')}</button></div></div>`
          : `<div class="user-row row"><div style="flex:1;min-width:200px"><b>${esc(u.username)}</b> <span class="tag ${u.twoFactor ? 'on' : ''}">${u.twoFactor ? t('tfa.tagOn') : t('tfa.tagOff')}</span>${accessSummary(u)}</div>
              <button class="btn" data-edit="${esc(u.id)}">${t('users.edit')}</button>
              <button class="btn" data-reset="${esc(u.id)}">${t('users.resetPassword')}</button>
              ${u.twoFactor ? `<button class="btn" data-tfa-reset="${esc(u.id)}" data-name="${esc(u.username)}">${t('tfa.reset')}</button>` : ''}
              <button class="btn danger" data-del="${esc(u.id)}" data-name="${esc(u.username)}">${t('common.delete')}</button></div>`,
      )
      .join('') || `<p class="muted small">${t('users.noMembers')}</p>`}</div>
    ${accountCard}`;
  bindAccountCard();

  const inv = $('#invite-card');
  bindAccess(inv, 'inv');
  $('#inv-create').addEventListener('click', async () => {
    const res = await act(() => api('/invites', { method: 'POST', body: readAccess(inv, 'inv') }));
    if (!res) return;
    usersView.lastInvite = res.token;
    await renderUsers();
    $('.invite-link')?.select();
  });
  const copy = async (token) => {
    await navigator.clipboard?.writeText(inviteUrl(token)).catch(() => {});
    toast(t('users.linkCopied'));
  };
  $('#inv-copy')?.addEventListener('click', () => copy(usersView.lastInvite));
  main.querySelectorAll('[data-copy-inv]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.copyInv)));
  main.querySelectorAll('[data-revoke]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (usersView.lastInvite === b.dataset.revoke) usersView.lastInvite = null;
      if (await act(() => api(`/invites/${encodeURIComponent(b.dataset.revoke)}`, { method: 'DELETE' }))) renderUsers();
    }),
  );
  main.querySelectorAll('[data-edit]').forEach((b) =>
    b.addEventListener('click', () => {
      usersView.editing = b.dataset.edit;
      renderUsers();
    }),
  );
  const ed = $('#edit-user');
  if (ed) {
    bindAccess(ed, 'ed');
    $('#ed-cancel').addEventListener('click', () => {
      usersView.editing = null;
      renderUsers();
    });
    $('#ed-save').addEventListener('click', async () => {
      const ok = await act(() => api(`/users/${usersView.editing}`, { method: 'PATCH', body: readAccess(ed, 'ed') }), t('users.saved'));
      if (ok) {
        usersView.editing = null;
        renderUsers();
      }
    });
  }
  main.querySelectorAll('[data-reset]').forEach((b) =>
    b.addEventListener('click', async () => {
      const password = prompt(t('users.resetPrompt'));
      if (password) await act(() => api(`/users/${b.dataset.reset}/password`, { method: 'PUT', body: { password } }), t('users.passwordChanged'));
    }),
  );
  main.querySelectorAll('[data-tfa-reset]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(t('tfa.resetConfirm', { name: b.dataset.name }))) return;
      if (await act(() => api(`/users/${b.dataset.tfaReset}/2fa`, { method: 'DELETE' }), t('tfa.resetDone'))) renderUsers();
    }),
  );
  main.querySelectorAll('[data-del]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(t('users.deleteConfirm', { name: b.dataset.name }))) return;
      if (await act(() => api(`/users/${b.dataset.del}`, { method: 'DELETE' }), t('users.deleted'))) renderUsers();
    }),
  );
}

function bindAccountCard() {
  renderTwoFactor();
  $('#logout2').addEventListener('click', logout);
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    if (await act(() => api('/auth/password', { method: 'PUT', body }), t('users.passwordChanged'))) e.target.reset();
  });
}

// --- Double authentification du compte connecté ---
async function renderTwoFactor() {
  const status = await api('/auth/2fa').catch((e) => ({ error: e.message }));
  const card = $('#tfa-card');
  if (!card) return;
  if (status.error) return (card.innerHTML = `<p class="err" style="margin:0">${esc(status.error)}</p>`);
  const password = `<label class="field"><span>${t('users.currentPassword')}</span><input name="password" type="password" required autocomplete="current-password"></label>`;
  if (status.enabled) {
    card.innerHTML = `<p style="margin-top:0">✔ ${t('tfa.on')} <span class="muted small">${t('tfa.recoveryLeft', { n: status.recoveryLeft })}</span></p>
      <details><summary>${t('tfa.disable')}</summary><form id="tfa-off" style="margin-top:12px"><p class="muted small">${t('tfa.disableHelp')}</p>${password}
        <label class="field"><span>${t('tfa.code')}</span><input name="code" class="code-input" required autocomplete="one-time-code" maxlength="20"></label>
        <button class="btn danger">${t('tfa.disable')}</button></form></details>`;
    $('#tfa-off').addEventListener('submit', async (e) => {
      e.preventDefault();
      const res = await act(() => api('/auth/2fa/disable', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }), t('tfa.disabled'));
      if (res) renderTwoFactor();
    });
    return;
  }
  card.innerHTML = `<p class="muted small" style="margin-top:0">${t('tfa.help')}</p>
    <form id="tfa-start">${password}<button class="btn primary">${t('tfa.enable')}</button></form>`;
  $('#tfa-start').addEventListener('submit', async (e) => {
    e.preventDefault();
    const setup = await act(() => api('/auth/2fa/setup', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }));
    if (setup) renderTwoFactorSetup(card, setup);
  });
}

function renderTwoFactorSetup(card, { secret, qr }) {
  card.innerHTML = `<p style="margin-top:0">${t('tfa.step1')}</p>
    <div class="qr">${qr}</div>
    <p class="small muted">${t('tfa.manual')} <span class="mono">${esc(secret.match(/.{1,4}/g).join(' '))}</span></p>
    <form id="tfa-confirm"><label class="field"><span>${t('tfa.step2')}</span><input name="code" class="code-input" required inputmode="numeric" autocomplete="one-time-code" maxlength="7"></label>
      <div class="row"><button class="btn primary">${t('tfa.confirm')}</button><button type="button" class="btn" id="tfa-cancel">${t('users.cancel')}</button></div></form>`;
  $('#tfa-cancel').addEventListener('click', renderTwoFactor);
  $('#tfa-confirm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await act(() => api('/auth/2fa/confirm', { method: 'POST', body: { code: e.target.code.value } }));
    if (!res) return;
    state.me = res.user;
    const text = res.recoveryCodes.join('\n');
    card.innerHTML = `<p style="margin-top:0">✔ <b>${t('tfa.on')}</b></p><div class="warn-box">${t('tfa.recoveryHelp')}</div>
      <pre class="recovery-codes">${esc(text)}</pre>
      <div class="row"><button class="btn" id="tfa-copy">${t('bot.copy')}</button><button class="btn" id="tfa-save">${t('tfa.download')}</button><span class="spacer"></span><button class="btn primary" id="tfa-done">${t('tfa.saved')}</button></div>`;
    $('#tfa-copy').addEventListener('click', () => act(() => navigator.clipboard.writeText(text), t('tfa.copied')));
    $('#tfa-save').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([`Modpack Panel - ${state.me.username}\n\n${text}\n`], { type: 'text/plain' }));
      a.download = 'modpack-panel-codes.txt';
      a.click();
      URL.revokeObjectURL(a.href);
    });
    $('#tfa-done').addEventListener('click', renderTwoFactor);
  });
}

// ---------- Journal d'activité ----------
const auditFilter = { user: '', server: '', failed: '' };

async function renderAudit() {
  main.innerHTML = `<h1>${t('audit.title')}</h1><p class="muted">${t('audit.help')}</p><div id="audit-filters" class="row"></div><div id="audit-list" class="audit-list"></div>
    <button class="btn hidden" id="audit-more">${t('audit.more')}</button>`;
  let last = 0;
  const load = async () => {
    const data = await act(() => api(`/audit?${new URLSearchParams({ ...auditFilter, before: last || '' })}`));
    if (!data || !$('#audit-list')) return;
    if (!last) {
      const select = (key, label, items) => `<select data-audit="${key}" aria-label="${esc(label)}"><option value="">${label}</option>${items
        .map((i) => `<option value="${esc(i.id)}" ${i.id === auditFilter[key] ? 'selected' : ''}>${esc(i.name)}</option>`)
        .join('')}</select>`;
      $('#audit-filters').innerHTML = `${select('user', t('audit.allUsers'), data.users)}${select('server', t('audit.allServers'), data.servers)}
        <label class="check" style="margin:0"><input type="checkbox" data-audit="failed" ${auditFilter.failed ? 'checked' : ''}> ${t('audit.failedOnly')}</label>`;
      $('#audit-filters').querySelectorAll('[data-audit]').forEach((el) =>
        el.addEventListener('change', () => {
          auditFilter[el.dataset.audit] = el.type === 'checkbox' ? (el.checked ? '1' : '') : el.value;
          renderAudit();
        }),
      );
      if (!data.entries.length) $('#audit-list').innerHTML = `<p class="muted">${t('audit.none')}</p>`;
    }
    $('#audit-list').insertAdjacentHTML('beforeend', data.entries.map(auditRow).join(''));
    last = data.entries.at(-1)?.id || last;
    $('#audit-more').classList.toggle('hidden', !data.more);
  };
  $('#audit-more').addEventListener('click', load);
  await load();
}

function auditRow(e) {
  const detail = [e.detail, e.perms && (e.perms.map(permLabel).join(', ') || t('users.viewOnly'))].filter(Boolean).join(' · ');
  return `<div class="audit-row ${e.ok ? '' : 'failed'}">
    <span class="muted small">${esc(fmtDate(e.at))}</span>
    <span><b>${esc(e.user || t('audit.unknown'))}</b> <span class="muted small">${esc(e.ip)}</span></span>
    <span class="audit-what">${esc(t('act.' + e.action))}${e.server ? ` · <b>${esc(e.server)}</b>` : ''}${e.ok || e.action.startsWith('auth.') ? '' : ` <span class="tag warn">${t('audit.refused')}</span>`}
      ${detail ? `<span class="mono small muted">${esc(detail)}</span>` : ''}</span></div>`;
}

// ---------- Initialisation ----------
async function boot() {
  let saved = null;
  try {
    saved = localStorage.getItem('lang');
  } catch {
    /* stockage indisponible */
  }
  authStatus = await api('/auth/status');
  setLang(saved || authStatus.language || browserLang());
  if (authStatus.user) return enterPanel(authStatus.user);
  renderAuth(authStatus.setup ? 'setup' : inviteToken() ? 'invite' : 'login');
}

await boot();
