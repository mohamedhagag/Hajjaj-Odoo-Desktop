'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const {
  app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, globalShortcut, dialog,
} = require('electron');
const config = require('./config');
const { ServerManager, originOf } = require('./servers');
const viewcache = require('./viewcache');
const viewwarm = require('./viewwarm');
const hardware = require('./hardware');
const passwords = require('./passwords');
const updater = require('./updater');
const linuxIntegration = require('./linux-integration');

const APP_NAME = 'Hajjaj-Odoo-Desktop';
// Names the data folder and the keyring entry. It keeps the app's first name so
// settings and saved passwords survive the rename.
const DATA_NAME = 'Hajjaj';
const PROTOCOL = 'hajjaj';
const ASSETS = path.join(__dirname, '..', 'build');

app.setName(DATA_NAME);
// Windows needs this for notifications and to group the taskbar button.
if (process.platform === 'win32') app.setAppUserModelId('com.hajjaj.desktop');
config.load();

// ---- Chromium tuning (must run before 'ready') ------------------------------
app.commandLine.appendSwitch('disk-cache-size', String(config.get('cacheSizeMB') * 1024 * 1024));
// Global shortcuts on Wayland go through the desktop portal.
app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal');

// ---- Single instance + deep links ------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
if (process.defaultApp) {
  app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient(PROTOCOL);
}

let mainWindow = null;
let servers = null;
let settingsWindow = null;
let tray = null;
let lastUnread = -1;
let pendingDeepLink = findDeepLink(process.argv);
const startHidden = process.argv.includes('--hidden');

// ---- Helpers ---------------------------------------------------------------
function findDeepLink(argv) {
  return argv.find((a) => a.startsWith(`${PROTOCOL}://`)) || null;
}

// hajjaj://odoo/action-123  ->  <active server>/odoo/action-123
function deepLinkToUrl(link) {
  const tab = servers && servers.activeServer();
  if (!tab) return null;
  const rest = link.slice(`${PROTOCOL}://`.length).replace(/^\/+/, '');
  return new URL('/' + rest, tab.profile.serverUrl).toString();
}

function hasProfiles() {
  return config.get('profiles').length > 0;
}

function showWindow() {
  if (!mainWindow) { if (hasProfiles()) createMainWindow(); else openSettings(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  servers.active()?.view.webContents.focus();
}

function toggleWindow() {
  if (mainWindow && mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide();
  else showWindow();
}

function activeWebContents() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && focused !== mainWindow) return focused.webContents;
  return servers?.active()?.view.webContents;
}

// ---- Main window ------------------------------------------------------------
function createMainWindow() {
  const bounds = config.get('bounds') || { width: 1366, height: 860 };
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 480,
    minHeight: 360,
    title: APP_NAME,
    icon: path.join(ASSETS, 'icon.png'),
    show: false,
    autoHideMenuBar: true,
    frame: !config.get('frameless'),
    backgroundColor: '#f9efe5',
    webPreferences: {
      preload: path.join(__dirname, 'topbar-preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  const win = mainWindow;
  if (config.get('maximized')) mainWindow.maximize();
  mainWindow.loadFile(path.join(__dirname, 'topbar.html'));

  servers = new ServerManager(mainWindow, { onChange: refreshUi, onNavigate: onTabNavigate });
  mainWindow.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && servers && servers.handleKey(input)) e.preventDefault();
  });
  hardware.init(servers).catch((e) => console.error('[hardware]', e));

  mainWindow.once('ready-to-show', () => {
    if (!(startHidden || config.get('startMinimized'))) mainWindow.show();
  });

  const saveBounds = () => { if (mainWindow === win) saveBoundsNow(win); };
  mainWindow.on('resize', saveBounds);
  mainWindow.on('move', saveBounds);
  mainWindow.on('focus', () => servers?.active()?.view.webContents.focus());
  // The frameless bar swaps its maximize / restore button.
  mainWindow.on('maximize', refreshUi);
  mainWindow.on('unmaximize', refreshUi);

  mainWindow.on('close', (e) => {
    saveBounds();
    if (!app.isQuitting && config.get('closeToTray') && tray) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => { if (mainWindow === win) { mainWindow = null; servers = null; } });

  const first = config.get('activeProfile') || config.get('profiles')[0]?.id;
  servers.activate(first);
  if (pendingDeepLink) {
    const url = deepLinkToUrl(pendingDeepLink);
    if (url) servers.activate(servers.activeServer().id, url);
    pendingDeepLink = null;
  }
  return mainWindow;
}

// The title bar (frame) can only be chosen when a window is created, so
// switching it rebuilds the main window. Server tabs load again.
function recreateMainWindow() {
  if (!mainWindow) return;
  const old = mainWindow;
  const wasVisible = old.isVisible();
  saveBoundsNow(old);
  servers?.destroy();
  mainWindow = null;
  servers = null;
  old.destroy();
  createMainWindow();
  if (wasVisible) mainWindow.once('ready-to-show', () => showWindow());
}

function saveBoundsNow(win) {
  if (!win || win.isDestroyed()) return;
  const maximized = win.isMaximized();
  config.set(maximized ? { maximized } : { maximized, bounds: win.getNormalBounds() });
}

// Window title, top bar, tray and menu follow the server tabs.
function refreshUi() {
  if (!mainWindow || !servers) return;
  const tab = servers.active();
  const multi = config.get('profiles').length > 1;
  if (tab) {
    const parts = tab.web
      ? [tab.title, APP_NAME]
      : [tab.title !== tab.profile.name ? tab.title : null, multi ? tab.profile.name : null, APP_NAME].filter(Boolean);
    mainWindow.setTitle(parts.join(' — '));
  }
  mainWindow.webContents.send('topbar:state', servers.barState());
  servers.layout();

  const unread = servers.unreadTotal();
  if (unread !== lastUnread) {
    lastUnread = unread;
    setTaskbarBadge(unread);
  }
  updateTray();
  buildAppMenu();
}

// ---- Tray -------------------------------------------------------------------
function trayImage(unread) {
  const file = unread > 0 ? 'tray-unread.png' : 'tray.png';
  // Windows tray icons are 16 px (scaled up by Windows on HiDPI screens).
  const size = process.platform === 'win32' ? 16 : 22;
  const img = nativeImage.createFromPath(path.join(ASSETS, file));
  if (process.platform === 'win32') {
    const out = nativeImage.createEmpty();
    out.addRepresentation({ scaleFactor: 1, width: 16, height: 16, buffer: img.resize({ width: 16, height: 16 }).toPNG() });
    out.addRepresentation({ scaleFactor: 2, width: 32, height: 32, buffer: img.resize({ width: 32, height: 32 }).toPNG() });
    return out;
  }
  return img.resize({ width: size, height: size });
}

// Unread count on the taskbar / dock icon.
//  - Linux (Unity launcher API, KDE/GNOME docks) and macOS: numeric badge
//  - Windows: red overlay on the taskbar button, and a flash when the window is in the background
let lastBadge = 0;
function setTaskbarBadge(unread) {
  if (process.platform === 'win32') {
    if (!mainWindow) return;
    mainWindow.setOverlayIcon(
      unread ? nativeImage.createFromPath(path.join(ASSETS, 'overlay.png')) : null,
      unread ? `${unread} unread` : '',
    );
    if (unread > lastBadge && !mainWindow.isFocused()) mainWindow.flashFrame(true);
  } else {
    app.setBadgeCount(unread);
  }
  lastBadge = unread;
}

function serverMenuItems(withAccelerators) {
  const state = servers ? servers.state() : config.get('profiles').map((p) => ({ ...p, unread: 0, active: p.id === config.get('activeProfile') }));
  return state.map((s, i) => ({
    label: s.unread ? `${s.name} (${s.unread})` : s.name,
    type: 'radio',
    checked: s.active,
    accelerator: withAccelerators && i < 9 ? `CmdOrCtrl+${i + 1}` : undefined,
    registerAccelerator: false, // handled in ServerManager.handleKey
    click: () => switchServer(s.id),
  }));
}

function switchServer(id) {
  if (!mainWindow) createMainWindow();
  servers.activate(id);
  showWindow();
}

function updateTray() {
  if (!tray) return;
  const unread = servers ? servers.unreadTotal() : 0;
  tray.setImage(trayImage(unread));
  tray.setToolTip(unread ? `${APP_NAME} — ${unread} unread` : APP_NAME);
  const multi = config.get('profiles').length > 1;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: unread ? `Show ${APP_NAME} (${unread} unread)` : `Show ${APP_NAME}`, click: showWindow },
    { label: 'Hide', click: () => mainWindow && mainWindow.hide() },
    { type: 'separator' },
    ...(multi ? [{ label: 'Servers', submenu: serverMenuItems(false) }, { type: 'separator' }] : []),
    { label: 'Discuss', click: () => openPath('/odoo/discuss', '/web#action=mail.action_discuss') },
    { label: 'Reload', click: () => servers?.active()?.view.webContents.reload() },
    { type: 'separator' },
    { label: 'Settings…', click: openSettings },
    { label: 'Clear cache', click: clearCacheInteractive },
    updater.readyVersion()
      ? { label: `Restart to update to ${updater.readyVersion()}`, click: updater.install }
      : { label: 'Check for updates…', click: updater.checkNow },
    { type: 'separator' },
    { label: 'Quit', click: quit },
  ]));
}

function createTray() {
  tray = new Tray(trayImage(0));
  tray.on('click', toggleWindow);
  updateTray();
}

// Odoo 17.2+ uses /odoo/... routes, older versions use /web#...
function openPath(modern, legacy) {
  showWindow();
  let tab = servers?.activeServer();
  if (!tab) return;
  if (servers.activeId !== tab.id) tab = servers.activate(tab.id);
  const usesModern = tab.view.webContents.getURL().includes('/odoo');
  tab.view.webContents.loadURL(new URL(usesModern ? modern : legacy, tab.profile.serverUrl).toString());
}

// ---- Application menu (hidden; Alt shows it) ---------------------------------
function buildAppMenu() {
  const wc = activeWebContents;
  const template = [
    {
      label: APP_NAME,
      submenu: [
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: openSettings },
        { label: 'Clear cache…', click: clearCacheInteractive },
        { label: 'Check for updates…', click: updater.checkNow },
        { type: 'separator' },
        { label: 'Hide to tray', accelerator: 'CmdOrCtrl+W', click: () => BrowserWindow.getFocusedWindow()?.close() },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: quit },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Servers',
      submenu: [
        ...serverMenuItems(true),
        { type: 'separator' },
        { label: 'Next server', accelerator: 'Ctrl+Tab', registerAccelerator: false, click: () => servers?.cycle(1) },
        { label: 'Previous server', accelerator: 'Ctrl+Shift+Tab', registerAccelerator: false, click: () => servers?.cycle(-1) },
      ],
    },
    {
      label: 'Navigate',
      submenu: [
        { label: 'Back', accelerator: 'Alt+Left', click: () => wc()?.navigationHistory.goBack() },
        { label: 'Forward', accelerator: 'Alt+Right', click: () => wc()?.navigationHistory.goForward() },
        { label: 'Home', accelerator: 'Alt+Home', click: () => { const t = servers?.activeServer(); if (t) servers.activate(t.id, servers.startUrl(t.profile)); } },
        { label: 'Open address…', accelerator: 'CmdOrCtrl+L', registerAccelerator: false, click: () => { showWindow(); servers?.showAddressBar(); } },
        { label: 'Close tab', accelerator: 'CmdOrCtrl+W', registerAccelerator: false, enabled: !!servers?.active()?.web, click: () => servers?.closeTab(servers.activeId) },
        { type: 'separator' },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => wc()?.reload() },
        { label: 'Reload', accelerator: 'F5', visible: false, acceleratorWorksWhenHidden: true, click: () => wc()?.reload() },
        { label: 'Hard reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => wc()?.reloadIgnoringCache() },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Zoom in', accelerator: 'CmdOrCtrl+Plus', click: () => zoom(0.1) },
        { label: 'Zoom in', accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true, click: () => zoom(0.1) },
        { label: 'Zoom out', accelerator: 'CmdOrCtrl+-', click: () => zoom(-0.1) },
        { label: 'Actual size', accelerator: 'CmdOrCtrl+0', click: () => zoom(0) },
        { type: 'separator' },
        { label: 'Toggle Odoo debug mode', accelerator: 'CmdOrCtrl+.', click: toggleDebug },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { label: 'Developer tools', accelerator: 'CmdOrCtrl+Shift+I', click: () => wc()?.toggleDevTools() },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Odoo keeps the debug mode in the session, so turning it off needs an
// explicit debug=0 (dropping the parameter would leave it on).
function toggleDebug() {
  const wc = activeWebContents();
  if (!wc) return;
  let u;
  try { u = new URL(wc.getURL()); } catch { return; }
  if (!/^https?:$/.test(u.protocol)) return;
  const current = u.searchParams.get('debug');
  const on = current !== null && current !== '' && current !== '0';
  u.searchParams.set('debug', on ? '0' : '1');
  wc.loadURL(u.toString());
}

function zoom(delta) {
  const wc = activeWebContents();
  if (!wc) return;
  const next = delta === 0 ? 1 : Math.min(3, Math.max(0.3, wc.getZoomFactor() + delta));
  wc.setZoomFactor(next);
  config.set({ zoomFactor: next });
}

// ---- Settings window ----------------------------------------------------------
function openSettings() {
  if (settingsWindow) { settingsWindow.show(); settingsWindow.focus(); return; }
  settingsWindow = new BrowserWindow({
    width: 640,
    height: 760,
    title: `${APP_NAME} Settings`,
    icon: path.join(ASSETS, 'icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#f9efe5',
    parent: mainWindow && mainWindow.isVisible() ? mainWindow : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'settings-preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  settingsWindow.setMenu(null);
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
  settingsWindow.on('closed', () => {
    settingsWindow = null;
    if (!hasProfiles() && !mainWindow) quit(); // first run closed without a server
  });
}

async function cacheInfo() {
  let bytes = 0;
  for (const ses of servers ? servers.allSessions() : []) bytes += await ses.getCacheSize();
  const views = await viewcache.size();
  return { bytes, viewBytes: views.bytes, viewEntries: views.entries };
}

async function clearCache() {
  for (const ses of servers ? servers.allSessions() : []) {
    await ses.clearCache();
    await ses.clearCodeCaches({});
  }
  await viewcache.clear();
  viewwarm.reset();
}

async function clearCacheInteractive() {
  const { response } = await dialog.showMessageBox(mainWindow || undefined, {
    type: 'question',
    buttons: ['Clear and reload', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: 'Clear the cached Odoo files and views?',
    detail: 'You stay signed in. Assets, images and views will be downloaded again.',
  });
  if (response !== 0) return;
  await clearCache();
  servers?.active()?.view.webContents.reloadIgnoringCache();
}

// A small receipt rendered offscreen, used by "Test print".
async function testReceiptImage(width) {
  const win = new BrowserWindow({ show: false, width, height: 400, webPreferences: { sandbox: true, javascript: false, offscreen: true } });
  try {
    const now = new Date().toLocaleString();
    const html = `<!doctype html><html><body style="margin:0;width:${width}px;font:28px monospace;color:#000;background:#fff;text-align:center">
      <div style="font-size:44px;font-weight:bold;padding-top:16px">HAJJAJ</div><div>Printer test</div><hr>
      <div style="text-align:left;padding:0 16px">Paper width: ${width} dots<br>${now}</div><hr><div>✓ Printing works</div></body></html>`;
    await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
    const img = await win.webContents.capturePage({ x: 0, y: 0, width, height: 330 });
    return img.toJPEG(95);
  } finally {
    win.destroy();
  }
}

// ---- Autostart (Linux XDG autostart entry) --------------------------------------
function setAutostart(enabled) {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    app.setLoginItemSettings({ openAtLogin: !!enabled, args: ['--hidden'] });
    return;
  }
  const file = path.join(os.homedir(), '.config', 'autostart', 'hajjaj.desktop');
  if (!enabled) { fs.rmSync(file, { force: true }); return; }
  const exec = process.env.APPIMAGE || process.execPath;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [
    '[Desktop Entry]', 'Type=Application', `Name=${APP_NAME}`, `Exec="${exec}" --hidden`,
    'Icon=hajjaj', 'X-GNOME-Autostart-enabled=true', '',
  ].join('\n'));
}

// ---- Global hotkey -------------------------------------------------------------
function registerHotkey() {
  globalShortcut.unregisterAll();
  const key = config.get('globalHotkey');
  if (!key) return true;
  try { return globalShortcut.register(key, toggleWindow); } catch { return false; }
}

// ---- IPC: Odoo pages ------------------------------------------------------------
function tabOf(event) {
  return servers ? servers.tabForWebContents(event.sender) : null;
}

ipcMain.on('hajjaj:focus', (event) => {
  const tab = tabOf(event);
  if (tab && servers.activeId !== tab.id) servers.activate(tab.id);
  showWindow();
});
ipcMain.handle('hajjaj:version', () => app.getVersion());

ipcMain.handle('viewcache:get', (event, key) => {
  const tab = tabOf(event);
  if (!tab || !config.get('viewCache') || typeof key !== 'string') return null;
  return viewcache.get(tab.id, key);
});
ipcMain.handle('viewcache:put', (event, key, result) => {
  const tab = tabOf(event);
  if (!tab || !config.get('viewCache') || typeof key !== 'string') return false;
  return viewcache.put(tab.id, key, result).then(() => true, () => false);
});
ipcMain.handle('viewcache:clear', (event) => {
  const tab = tabOf(event);
  if (tab) viewwarm.reset(tab.id);
  return tab ? viewcache.clear(tab.id).then(() => true) : false;
});
ipcMain.on('viewcache:warm', (event, info) => {
  // Only the visible server tab asks, not the hidden preloading window itself.
  if (viewwarm.isWarmWindow(event.sender) || !servers) return;
  const tab = servers.tabs.get(servers.tabForWebContents(event.sender)?.id);
  if (!tab || tab.view.webContents !== event.sender || !info || typeof info !== 'object') return;
  viewwarm.warm(tab, info);
});

// ---- Saved passwords ------------------------------------------------------------
// Only the login page of the server a tab belongs to gets its saved logins.
function loginTabOf(event) {
  const tab = tabOf(event);
  if (!tab || !config.get('savePasswords')) return null;
  try {
    const u = new URL(event.senderFrame.url);
    if (u.origin !== originOf(tab.profile.serverUrl)) return null;
  } catch { return null; }
  return tab;
}

const pendingLogins = new Map(); // tabId -> { login, password, t }

ipcMain.handle('creds:list', (event) => {
  const tab = loginTabOf(event);
  return tab && passwords.available() ? passwords.list(tab.id) : [];
});
ipcMain.handle('creds:get', (event, login) => {
  const tab = loginTabOf(event);
  return tab && typeof login === 'string' ? passwords.get(tab.id, login) : null;
});
ipcMain.on('creds:submitted', (event, login, password) => {
  const tab = loginTabOf(event);
  if (!tab || typeof login !== 'string' || typeof password !== 'string') return;
  pendingLogins.set(tab.id, { login, password, t: Date.now() });
});

// Called for every top-level navigation of a server tab. Leaving the login
// page right after a submit means the password was accepted.
async function onTabNavigate(tab, url) {
  const pending = pendingLogins.get(tab.id);
  if (!pending) return;
  let p = '';
  try { p = new URL(url).pathname; } catch { /* ignore */ }
  if (/^\/web\/(login|database)\/?$/.test(p)) {
    if (Date.now() - pending.t > 2000) pendingLogins.delete(tab.id); // rejected login page
    return;
  }
  pendingLogins.delete(tab.id);
  if (Date.now() - pending.t > 120000) return;

  const state = passwords.check(tab.id, pending.login, pending.password);
  if (state !== 'new' && state !== 'changed') return;
  const isNew = state === 'new';
  const { response } = await dialog.showMessageBox(mainWindow || undefined, {
    type: 'question',
    title: APP_NAME,
    message: isNew ? `Save password for ${pending.login}?` : `Update the saved password for ${pending.login}?`,
    detail: `Server: ${tab.profile.name}\nIt is stored encrypted in your system keyring.`,
    buttons: isNew ? ['Save', 'Never for this server', 'Not now'] : ['Update', 'Not now'],
    defaultId: 0,
    cancelId: isNew ? 2 : 1,
  });
  if (response === 0) passwords.store(tab.id, pending.login, pending.password);
  else if (isNew && response === 1) passwords.setNever(tab.id, true);
}

// ---- IPC: top bar -------------------------------------------------------------------
ipcMain.on('topbar:ready', () => refreshUi());
ipcMain.on('topbar:switch', (_e, id) => switchServer(id));
ipcMain.on('topbar:settings', openSettings);
ipcMain.on('topbar:close', (event, id) => {
  if (mainWindow && event.sender === mainWindow.webContents) servers?.closeTab(String(id));
});

// ---- Address bar (Ctrl+L) -------------------------------------------------------------
// What was typed -> a URL: "/odoo/sales" is a path on the current server, things
// that look like an address open as one, anything else is a web search.
function addressToUrl(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  if (s.startsWith('/')) {
    const tab = servers?.activeServer();
    return tab ? new URL(s, tab.profile.serverUrl).toString() : null;
  }
  if (/^https?:\/\//i.test(s)) { try { return new URL(s).toString(); } catch { return null; } }
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^\s/:]+:\d+(\/|$)/.test(s)) return null; // other schemes (file:, javascript:...) are not opened
  if (!/\s/.test(s)) {
    const host = s.split(/[/?#]/)[0];
    const local = /^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?$/i.test(host);
    if (local || /^[^.]+(\.[^.]+)+$/.test(host.replace(/:\d+$/, ''))) {
      try { return new URL(`${local ? 'http' : 'https'}://${s}`).toString(); } catch { /* search */ }
    }
  }
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

ipcMain.on('address:go', (event, text, where) => {
  if (!servers || !servers.isAddressBar(event.sender)) return;
  const url = addressToUrl(text);
  servers.hideAddressBar(false);
  if (!url) { servers.active()?.view.webContents.focus(); return; }
  const tab = servers.active();
  if (where === 'current' && tab) tab.view.webContents.loadURL(url);
  else servers.openWeb(url);
  servers.active()?.view.webContents.focus();
});
ipcMain.on('address:hide', (event) => {
  if (servers && servers.isAddressBar(event.sender)) servers.hideAddressBar();
});
ipcMain.on('topbar:window', (event, action) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  if (action === 'minimize') mainWindow.minimize();
  else if (action === 'maximize') { if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize(); }
  else if (action === 'close') mainWindow.close();
});

// ---- IPC: settings window ----------------------------------------------------------
function fromSettings(event) {
  return settingsWindow && event.sender === settingsWindow.webContents;
}
function settingsHandler(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!fromSettings(event)) throw new Error('Not allowed');
    return fn(...args);
  });
}

settingsHandler('settings:get', () => ({ ...config.get(), appVersion: app.getVersion(), colors: config.PROFILE_COLORS, platform: process.platform }));
settingsHandler('settings:cache-info', cacheInfo);
settingsHandler('settings:passwords', () => ({
  available: passwords.available(),
  backend: passwords.backend(),
  servers: passwords.summary(),
}));
settingsHandler('settings:password-remove', (profileId, login) => { passwords.remove(String(profileId), String(login)); return true; });
settingsHandler('settings:password-never', (profileId, never) => { passwords.setNever(String(profileId), !!never); return true; });
settingsHandler('settings:clear-cache', async () => { await clearCache(); return cacheInfo(); });
ipcMain.on('settings:close', (event) => { if (fromSettings(event)) settingsWindow.close(); });

settingsHandler('settings:list', async () => ({
  serial: await hardware.listSerial(),
  printers: await hardware.listPrinters(settingsWindow.webContents).catch(() => []),
}));
settingsHandler('settings:status', () => hardware.actions.status());
settingsHandler('settings:test', async (what) => {
  try {
    if (what === 'print') await hardware.actions.printReceipt(await testReceiptImage(config.get('hardware').printer.width || 576));
    else if (what === 'drawer') await hardware.actions.openCashbox();
    else if (what === 'scale') return { ok: true, message: `Weight: ${await hardware.actions.readScale()} kg` };
    return { ok: true, message: what === 'print' ? 'Test receipt sent.' : 'Drawer opened.' };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

// Accepts "erp.example.com", "https://erp.example.com/odoo/action-1" and common
// typos ("https//host", "https:/host", "https:host"); returns just the origin,
// since Odoo is always served from the root of its address.
function normaliseServerUrl(raw) {
  let s = String(raw || '').trim();
  const scheme = /^(https?)\s*:?\s*\/*\s*/i.exec(s);
  const proto = scheme && /^(https?)(:|\/)/i.test(s) ? scheme[1].toLowerCase() : 'https';
  if (scheme && /^(https?)(:|\/)/i.test(s)) s = s.slice(scheme[0].length);
  s = s.replace(/^\/+/, '');
  if (!s) throw new Error();
  let u = new URL(`${proto}://${s}`);
  const host = u.hostname;
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith('[');
  if (!isIp && host !== 'localhost' && !host.includes('.')) throw new Error();
  // No scheme typed and a local address: local Odoo servers are usually plain http.
  if (!scheme && (isIp || host === 'localhost')) u = new URL(`http://${s}`);
  return u.origin;
}

settingsHandler('settings:save', async (patch) => {
  const before = config.get();

  // Servers
  let profiles = [];
  for (const [i, p] of (patch.profiles || []).entries()) {
    let serverUrl;
    try { serverUrl = normaliseServerUrl(p.serverUrl); } catch {
      return { ok: false, error: `Server ${i + 1}: enter a valid address, e.g. https://erp.example.com` };
    }
    const id = p.id && before.profiles.some((b) => b.id === p.id) ? p.id : config.newId();
    profiles.push({
      id,
      name: String(p.name || '').trim() || originOf(serverUrl).replace(/^https?:\/\//, ''),
      serverUrl,
      database: String(p.database || '').trim(),
      color: p.color || config.PROFILE_COLORS[i % config.PROFILE_COLORS.length],
    });
  }
  profiles = config.enforcePreset(profiles); // locked preset servers cannot change
  if (!profiles.length) return { ok: false, error: 'Add at least one Odoo server.' };

  // Hardware
  const h = config.deepMerge(config.HARDWARE_DEFAULTS, patch.hardware || {});
  h.printer.port = parseInt(h.printer.port, 10) || 9100;
  h.printer.width = parseInt(h.printer.width, 10) || 576;
  h.printer.baud = parseInt(h.printer.baud, 10) || 9600;
  h.scale.baud = parseInt(h.scale.baud, 10) || 9600;
  h.scanner.baud = parseInt(h.scanner.baud, 10) || 9600;
  h.bridge.port = Math.max(1024, Math.min(65535, parseInt(h.bridge.port, 10) || 8070));
  h.drawer.pin = parseInt(h.drawer.pin, 10) ? 1 : 0;

  const next = config.set({
    profiles,
    activeProfile: profiles.some((p) => p.id === before.activeProfile) ? before.activeProfile : profiles[0].id,
    closeToTray: !!patch.closeToTray,
    startMinimized: !!patch.startMinimized,
    autostart: !!patch.autostart,
    autoUpdate: !!patch.autoUpdate,
    aggressiveCache: !!patch.aggressiveCache,
    viewCache: !!patch.viewCache,
    preloadViews: !!patch.preloadViews,
    savePasswords: !!patch.savePasswords,
    tabPosition: ['left', 'right'].includes(patch.tabPosition) ? patch.tabPosition : 'top',
    frameless: !!patch.frameless,
    cacheSizeMB: Math.max(100, Math.min(10240, parseInt(patch.cacheSizeMB, 10) || 1024)),
    globalHotkey: String(patch.globalHotkey || '').trim(),
    hardware: h,
  });
  config.flush();

  // Drop cached views of removed servers.
  for (const p of before.profiles) {
    if (!profiles.some((q) => q.id === p.id)) { viewcache.clear(p.id); passwords.dropProfile(p.id); }
  }
  if (!next.viewCache) viewcache.clear();

  try { setAutostart(next.autostart); } catch (e) { console.error('[autostart]', e); }
  const hotkeyOk = registerHotkey();

  if (!mainWindow) createMainWindow();
  else if (before.frameless !== next.frameless) recreateMainWindow();
  else servers.sync();
  const hwStatus = await hardware.apply();

  const warnings = [];
  if (!hotkeyOk && next.globalHotkey) warnings.push(`Could not register the hotkey ${next.globalHotkey}.`);
  if (before.cacheSizeMB !== next.cacheSizeMB) warnings.push('The new cache size applies after restarting the app.');
  if (hwStatus.bridgeError) warnings.push(`IoT service: ${hwStatus.bridgeError}.`);
  return { ok: true, warnings };
});

// ---- Lifecycle --------------------------------------------------------------------
function quit() {
  app.isQuitting = true;
  config.flush();
  app.quit();
}

app.on('second-instance', (_e, argv) => {
  const link = findDeepLink(argv);
  if (link && servers) {
    const url = deepLinkToUrl(link);
    if (url) servers.activate(servers.activeServer().id, url);
  }
  showWindow();
});

app.whenReady().then(() => {
  linuxIntegration.integrate({ appName: APP_NAME, iconPath: path.join(ASSETS, 'icon.png'), protocol: PROTOCOL });
  buildAppMenu();
  createTray();
  registerHotkey();
  updater.start(updateTray);
  if (hasProfiles()) createMainWindow();
  else openSettings();
});

app.on('before-quit', () => { app.isQuitting = true; config.flush(); });
app.on('will-quit', () => globalShortcut.unregisterAll());
// Keep running in the tray when all windows are closed.
app.on('window-all-closed', () => { if (!tray) quit(); });
