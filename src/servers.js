'use strict';
// One WebContentsView per Odoo server profile, each in its own persistent
// session (own login, cookies and cache). Views are created lazily the first
// time a server is opened and stay alive so switching is instant.
const path = require('path');
const fs = require('fs');
const { WebContentsView, BrowserWindow, session, shell, Notification, app, dialog, nativeImage } = require('electron');
const config = require('./config');
const cache = require('./cache');

const ASSETS = path.join(__dirname, '..', 'build');
const PRELOAD = path.join(__dirname, 'preload.js');

// Size of the tab bar: height when on top, width when on the left/right.
const BAR_TOP = 38;
const BAR_SIDE = 44;
const LOGO_REFRESH = 30 * 60 * 1000;

function logoFile(id) {
  return path.join(app.getPath('userData'), 'logos', `${String(id).replace(/[^\w-]/g, '_')}.png`);
}

function partitionFor(id) {
  return id === 'default' ? 'persist:hajjaj' : `persist:hajjaj-${id}`;
}

function originOf(url) {
  try { return new URL(url).origin; } catch { return null; }
}

function cleanUserAgent(ua) {
  // Some sign-in providers (e.g. Google) refuse embedded browsers that say "Electron".
  return ua.replace(/\s(Electron|hajjaj|Hajjaj)\/\S+/g, '');
}

const ALLOWED_PERMISSIONS = new Set([
  'notifications', 'media', 'fullscreen', 'clipboard-sanitized-write',
  'clipboard-read', 'pointerLock', 'display-capture', 'geolocation',
]);
const DEVICE_PERMISSIONS = new Set(['serial', 'hid', 'usb']);

// ---- Per-session setup -------------------------------------------------------
const sessions = new Map(); // partition -> { ses, origin, removeHook }

async function pickDevice(wc, kind, list, label) {
  if (!list.length) return '';
  const win = BrowserWindow.fromWebContents(wc) || undefined;
  const buttons = list.slice(0, 8).map(label).concat('Cancel');
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons, cancelId: buttons.length - 1,
    message: `Allow this Odoo page to use a ${kind}?`,
    detail: 'Choose the device to connect.',
  });
  return response < list.length ? list[response] : null;
}

function setupSession(partition, origin) {
  let entry = sessions.get(partition);
  if (!entry) {
    const ses = session.fromPartition(partition);
    ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
    entry = { ses, origin: null, removeHook: null };
    sessions.set(partition, entry);

    const sameOrigin = (url) => originOf(url) === entry.origin;
    ses.setPermissionRequestHandler((wc, permission, cb, details) => {
      cb(sameOrigin(details.requestingUrl || wc.getURL()) && ALLOWED_PERMISSIONS.has(permission));
    });
    ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
      requestingOrigin === entry.origin && (ALLOWED_PERMISSIONS.has(permission) || DEVICE_PERMISSIONS.has(permission)));
    ses.setDevicePermissionHandler((details) => details.origin === entry.origin);

    // Web Serial / WebHID / WebUSB device pickers.
    ses.on('select-serial-port', async (e, ports, wc, cb) => {
      e.preventDefault();
      const port = await pickDevice(wc, 'serial device', ports, (p) => p.displayName || p.portName);
      cb(port ? port.portId : '');
    });
    ses.on('select-hid-device', async (e, details, cb) => {
      e.preventDefault();
      const dev = await pickDevice(details.frame, 'HID device', details.deviceList, (d) => d.name || d.deviceId);
      cb(dev ? dev.deviceId : undefined);
    });
    ses.on('select-usb-device', async (e, details, cb) => {
      e.preventDefault();
      const dev = await pickDevice(details.frame, 'USB device', details.deviceList, (d) => d.productName || d.deviceId);
      cb(dev ? dev.deviceId : undefined);
    });

    ses.on('will-download', (_e, item) => {
      item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), item.getFilename()) });
      item.once('done', (_ev, state) => {
        if (state !== 'completed' || !Notification.isSupported()) return;
        const file = item.getSavePath();
        const n = new Notification({ title: 'Download complete', body: path.basename(file), icon: path.join(ASSETS, 'icon.png') });
        n.on('click', () => shell.openPath(file));
        n.show();
      });
    });
  }

  if (entry.origin !== origin) {
    if (entry.removeHook) entry.removeHook();
    entry.origin = origin;
    entry.removeHook = origin ? cache.install(entry.ses, origin, () => config.get('aggressiveCache')) : null;
    if (origin) entry.ses.preconnect({ url: origin, numSockets: 4 });
  }
  return entry.ses;
}

// ---- Server tabs -------------------------------------------------------------
class ServerManager {
  /**
   * @param {BrowserWindow} win  main window (its own webContents shows the top bar)
   * @param {object} hooks       { onChange(), onNavigate(tab, url) }
   */
  constructor(win, hooks) {
    this.win = win;
    this.hooks = hooks;
    this.tabs = new Map(); // profileId -> tab
    this.activeId = null;
    this.logos = new Map(); // profileId -> data: URL of the company logo
    this.logoFetched = new Map(); // profileId -> time of last fetch
    for (const p of this.profiles()) {
      try {
        const img = nativeImage.createFromBuffer(fs.readFileSync(logoFile(p.id)));
        if (!img.isEmpty()) this.logos.set(p.id, img.toDataURL());
      } catch { /* no cached logo yet */ }
    }
    win.on('resize', () => this.layout());
  }

  // Company logo of a server, shown as its tab icon. Odoo serves it at
  // /web/binary/company_logo (the signed-in user's company, or the database's
  // main company before login). Cached on disk so it shows before the tab loads.
  async fetchLogo(tab, force) {
    const last = this.logoFetched.get(tab.id) || 0;
    if (!force && Date.now() - last < LOGO_REFRESH) return;
    this.logoFetched.set(tab.id, Date.now());
    try {
      const u = new URL('/web/binary/company_logo', tab.profile.serverUrl);
      if (tab.profile.database) u.searchParams.set('dbname', tab.profile.database);
      const res = await tab.view.webContents.session.fetch(u.toString(), { cache: 'no-cache' });
      if (!res.ok || !/^image\//.test(res.headers.get('content-type') || '')) return;
      let img = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()));
      if (img.isEmpty()) return;
      const { width, height } = img.getSize();
      const scale = 128 / Math.max(width, height);
      if (scale < 1) img = img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' });
      const url = img.toDataURL();
      if (this.logos.get(tab.id) === url) return;
      this.logos.set(tab.id, url);
      const file = logoFile(tab.id);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, img.toPNG());
      this.hooks.onChange();
    } catch { /* offline or not an Odoo server: keep the coloured dot */ }
  }

  barPosition() {
    const pos = config.get('tabPosition');
    return pos === 'left' || pos === 'right' ? pos : 'top';
  }

  profiles() { return config.get('profiles'); }

  startUrl(profile) {
    const u = new URL(config.get('startPath') || '/web', profile.serverUrl);
    if (profile.database) u.searchParams.set('db', profile.database);
    return u.toString();
  }

  // Frameless windows always need the bar: it is the drag area and holds the window buttons.
  topbarVisible() { return this.profiles().length > 1 || !!config.get('frameless'); }

  layout() {
    if (this.win.isDestroyed()) return;
    const [width, height] = this.win.getContentSize();
    const b = { x: 0, y: 0, width, height };
    if (this.topbarVisible()) {
      const pos = this.barPosition();
      if (pos === 'left') { b.x = BAR_SIDE; b.width -= BAR_SIDE; }
      else if (pos === 'right') b.width -= BAR_SIDE;
      else { b.y = BAR_TOP; b.height -= BAR_TOP; }
    }
    b.width = Math.max(0, b.width);
    b.height = Math.max(0, b.height);
    for (const tab of this.tabs.values()) tab.view.setBounds(b);
  }

  createTab(profile) {
    const partition = partitionFor(profile.id);
    setupSession(partition, originOf(profile.serverUrl));
    const view = new WebContentsView({
      webPreferences: {
        partition,
        preload: PRELOAD,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: true,
      },
    });
    view.setBackgroundColor('#f9efe5');
    const tab = { id: profile.id, profile, view, unread: 0, title: profile.name, loaded: false };
    const wc = view.webContents;
    wc.setZoomFactor(config.get('zoomFactor') || 1);

    // Unread counter: Odoo prefixes the title with "(N)".
    wc.on('page-title-updated', (e, title) => {
      e.preventDefault();
      const m = /^\((\d+)\)/.exec(title);
      tab.unread = m ? parseInt(m[1], 10) : 0;
      tab.title = title.replace(/^\(\d+\)\s*/, '') || profile.name;
      this.hooks.onChange();
    });

    wc.setWindowOpenHandler(({ url }) => {
      if (url === 'about:blank' || originOf(url) === originOf(tab.profile.serverUrl)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            autoHideMenuBar: true,
            icon: path.join(ASSETS, 'icon.png'),
            webPreferences: { partition, preload: PRELOAD, contextIsolation: true, sandbox: true },
          },
        };
      }
      if (/^(https?|mailto|tel):/.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });

    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3 /* aborted */ || url.startsWith('file:')) return;
      wc.loadFile(path.join(__dirname, 'offline.html'), { query: { url, error: `${desc} (${code})` } });
    });

    wc.on('did-navigate', (_e, url) => this.hooks.onNavigate && this.hooks.onNavigate(tab, url));
    wc.on('did-finish-load', () => {
      if (originOf(wc.getURL()) === originOf(tab.profile.serverUrl)) this.fetchLogo(tab);
    });

    // Tab switching keys are handled before the page sees them.
    wc.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && this.handleKey(input)) e.preventDefault();
    });

    wc.on('zoom-changed', () => setTimeout(() => config.set({ zoomFactor: wc.getZoomFactor() }), 50));

    view.setVisible(false);
    this.win.contentView.addChildView(view);
    this.tabs.set(profile.id, tab);
    this.layout();
    return tab;
  }

  ensureTab(id) {
    const profile = config.profile(id);
    if (!profile) return null;
    let tab = this.tabs.get(id) || this.createTab(profile);
    if (!tab.loaded) {
      tab.loaded = true;
      tab.view.webContents.loadURL(this.startUrl(profile));
    }
    return tab;
  }

  activate(id, url) {
    const tab = this.ensureTab(id);
    if (!tab) return null;
    for (const t of this.tabs.values()) t.view.setVisible(t.id === id);
    this.activeId = id;
    if (config.get('activeProfile') !== id) config.set({ activeProfile: id });
    if (url) tab.view.webContents.loadURL(url);
    tab.view.webContents.focus();
    this.hooks.onChange();
    return tab;
  }

  active() { return this.tabs.get(this.activeId) || null; }

  // Next (+1) / previous (-1) server, wrapping around.
  cycle(dir) {
    const ids = this.profiles().map((p) => p.id);
    if (ids.length < 2) return;
    const i = ids.indexOf(this.activeId);
    this.activate(ids[(i + dir + ids.length) % ids.length]);
  }

  // Ctrl+Tab / Ctrl+Shift+Tab / Ctrl+1..9 (Cmd on macOS). Returns true when handled.
  handleKey(input) {
    const mod = process.platform === 'darwin' ? input.meta : input.control;
    if (!mod || input.alt) return false;
    if (input.key === 'Tab') { this.cycle(input.shift ? -1 : 1); return true; }
    if (!input.shift && /^Digit[1-9]$/.test(input.code)) {
      const p = this.profiles()[parseInt(input.code.slice(5), 10) - 1];
      if (p) this.activate(p.id);
      return true;
    }
    return false;
  }

  tabForWebContents(wc) {
    for (const tab of this.tabs.values()) if (tab.view.webContents === wc) return tab;
    // Child windows (reports, previews) belong to the server whose session they use.
    for (const tab of this.tabs.values()) if (wc.session === tab.view.webContents.session) return tab;
    return null;
  }

  // Apply profile list changes from settings.
  sync() {
    const profiles = this.profiles();
    const ids = new Set(profiles.map((p) => p.id));
    for (const [id, tab] of this.tabs) {
      if (!ids.has(id)) {
        this.logos.delete(id);
        fs.rm(logoFile(id), { force: true }, () => {});
        this.win.contentView.removeChildView(tab.view);
        tab.view.webContents.close();
        this.tabs.delete(id);
        continue;
      }
      const next = profiles.find((p) => p.id === id);
      const changed = next.serverUrl !== tab.profile.serverUrl || next.database !== tab.profile.database;
      tab.profile = next;
      if (changed) {
        this.logos.delete(id);
        this.logoFetched.delete(id);
        fs.rm(logoFile(id), { force: true }, () => {});
        setupSession(partitionFor(id), originOf(next.serverUrl));
        if (tab.loaded) tab.view.webContents.loadURL(this.startUrl(next));
      }
    }
    if (!ids.has(this.activeId)) this.activeId = null;
    const want = ids.has(config.get('activeProfile')) ? config.get('activeProfile') : profiles[0]?.id;
    if (want && want !== this.activeId) this.activate(want);
    this.layout();
    this.hooks.onChange();
  }

  unreadTotal() {
    let n = 0;
    for (const t of this.tabs.values()) n += t.unread;
    return n;
  }

  state() {
    return this.profiles().map((p) => {
      const t = this.tabs.get(p.id);
      return {
        id: p.id, name: p.name, color: p.color, logo: this.logos.get(p.id) || null,
        unread: t ? t.unread : 0, active: p.id === this.activeId, loaded: !!t,
      };
    });
  }

  barState() {
    return {
      position: this.barPosition(),
      servers: this.state(),
      frameless: !!config.get('frameless'),
      maximized: !this.win.isDestroyed() && this.win.isMaximized(),
    };
  }

  origins() {
    return this.profiles().map((p) => originOf(p.serverUrl)).filter(Boolean);
  }

  // Close every tab before its window is destroyed (views are not closed with it).
  destroy() {
    for (const tab of this.tabs.values()) {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    }
    this.tabs.clear();
  }

  allSessions() {
    return [...sessions.values()].map((e) => e.ses);
  }
}

module.exports = { ServerManager, partitionFor, originOf, setupSession };
