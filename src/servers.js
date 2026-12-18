'use strict';
// One WebContentsView per Odoo server profile, each in its own persistent
// session (own login, cookies and cache). Views are created lazily the first
// time a server is opened and stay alive so switching is instant.
const path = require('path');
const { WebContentsView, BrowserWindow, session, shell, Notification, app, dialog } = require('electron');
const config = require('./config');
const cache = require('./cache');

const ASSETS = path.join(__dirname, '..', 'build');
const PRELOAD = path.join(__dirname, 'preload.js');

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
   * @param {object} hooks       { onChange(), topbarHeight: number }
   */
  constructor(win, hooks) {
    this.win = win;
    this.hooks = hooks;
    this.tabs = new Map(); // profileId -> tab
    this.activeId = null;
    win.on('resize', () => this.layout());
  }

  profiles() { return config.get('profiles'); }

  startUrl(profile) {
    const u = new URL(config.get('startPath') || '/web', profile.serverUrl);
    if (profile.database) u.searchParams.set('db', profile.database);
    return u.toString();
  }

  topbarVisible() { return this.profiles().length > 1; }

  layout() {
    if (this.win.isDestroyed()) return;
    const [width, height] = this.win.getContentSize();
    const top = this.topbarVisible() ? this.hooks.topbarHeight : 0;
    for (const tab of this.tabs.values()) {
      tab.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    }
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
        this.win.contentView.removeChildView(tab.view);
        tab.view.webContents.close();
        this.tabs.delete(id);
        continue;
      }
      const next = profiles.find((p) => p.id === id);
      const changed = next.serverUrl !== tab.profile.serverUrl || next.database !== tab.profile.database;
      tab.profile = next;
      if (changed) {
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
      return { id: p.id, name: p.name, color: p.color, unread: t ? t.unread : 0, active: p.id === this.activeId, loaded: !!t };
    });
  }

  origins() {
    return this.profiles().map((p) => originOf(p.serverUrl)).filter(Boolean);
  }

  allSessions() {
    return [...sessions.values()].map((e) => e.ses);
  }
}

module.exports = { ServerManager, partitionFor, originOf, setupSession };
