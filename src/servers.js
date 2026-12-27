'use strict';
// One WebContentsView per Odoo server profile, each in its own persistent
// session (own login, cookies and cache). Views are created lazily the first
// time a server is opened and stay alive so switching is instant.
const path = require('path');
const fs = require('fs');
const { WebContentsView, BrowserWindow, session, shell, Notification, app, dialog, nativeImage, Menu, clipboard } = require('electron');
const config = require('./config');
const cache = require('./cache');
const { fontPrefs } = require('./fonts');

const ASSETS = path.join(__dirname, '..', 'build');
const PRELOAD = path.join(__dirname, 'preload.js');
const ADDRESS_PRELOAD = path.join(__dirname, 'addressbar-preload.js');
// Web tabs (opened from the address bar) for sites that are not one of the
// Odoo servers share this browsing profile.
const WEB_PARTITION = 'persist:hajjaj-web';
const WEB_LINK = /^https?:/i;
const SYSTEM_LINK = /^(mailto|tel):/i;
const ADDRESS_HEIGHT = 64;
let webSeq = 0;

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

function openSystemLink(url) {
  shell.openExternal(url).catch((error) => {
    console.warn('Could not open external link:', error.message);
  });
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

    // Electron hands origins over as URLs with a trailing slash ("https://host/"),
    // so always normalise before comparing with entry.origin ("https://host").
    const sameOrigin = (url) => !!entry.origin && originOf(url) === entry.origin;
    ses.setPermissionRequestHandler((wc, permission, cb, details) => {
      cb(sameOrigin(details.requestingUrl || wc.getURL()) && ALLOWED_PERMISSIONS.has(permission));
    });
    ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
      sameOrigin(requestingOrigin) && (ALLOWED_PERMISSIONS.has(permission) || DEVICE_PERMISSIONS.has(permission)));
    ses.setDevicePermissionHandler((details) => sameOrigin(details.origin));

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
    this.lastServerId = null;
    this.address = null; // address bar overlay view, made on first use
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
  topbarVisible() {
    return this.profiles().length > 1 || !!config.get('frameless') || this.webTabs().length > 0;
  }

  webTabs() { return [...this.tabs.values()].filter((t) => t.web); }

  // Tab order in the bar: servers first, then web tabs in the order opened.
  order() { return [...this.profiles().map((p) => p.id), ...this.webTabs().map((t) => t.id)]; }

  barOffset() {
    if (!this.topbarVisible()) return { x: 0, y: 0, w: 0 };
    const pos = this.barPosition();
    if (pos === 'left') return { x: BAR_SIDE, y: 0, w: BAR_SIDE };
    if (pos === 'right') return { x: 0, y: 0, w: BAR_SIDE };
    return { x: 0, y: BAR_TOP, w: 0 };
  }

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
    if (this.address) this.address.setBounds(this.addressBounds());
  }

  createTab(profile) {
    const partition = partitionFor(profile.id);
    setupSession(partition, originOf(profile.serverUrl));
    const tab = { id: profile.id, profile, view: null, unread: 0, title: profile.name, loaded: false };
    return this.makeView(tab, partition, true);
  }

  // A browser-style tab for any address. Addresses of one of the Odoo servers
  // use that server's session (so you are signed in); others share WEB_PARTITION.
  // background: open without switching to it (middle-click / Ctrl+click).
  openWeb(url, { background = false } = {}) {
    const owner = this.profiles().find((p) => originOf(p.serverUrl) === originOf(url)) || null;
    let partition = WEB_PARTITION;
    if (owner) {
      partition = partitionFor(owner.id);
      setupSession(partition, originOf(owner.serverUrl));
    } else {
      setupSession(WEB_PARTITION, null);
    }
    let host = url;
    try { host = new URL(url).hostname || url; } catch { /* keep url */ }
    const tab = {
      id: `web${++webSeq}`, web: true, profile: owner, view: null,
      unread: 0, title: host, url, favicon: null, loaded: true,
    };
    this.makeView(tab, partition, !!owner);
    tab.view.webContents.loadURL(url);
    if (background) this.hooks.onChange(); else this.activate(tab.id);
    return tab;
  }

  closeTab(id) {
    const tab = this.tabs.get(id);
    if (!tab || !tab.web) return false;
    const ids = this.order();
    const i = ids.indexOf(id);
    this.win.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    this.tabs.delete(id);
    if (this.activeId === id) {
      // Like a browser: go to the tab on the right, else the one on the left.
      const next = ids[i + 1] || ids[i - 1] || this.lastServerId || this.profiles()[0]?.id;
      this.activeId = null;
      if (next) this.activate(next);
    }
    this.layout();
    this.hooks.onChange();
    return true;
  }

  setupPageActions(wc, window) {
    wc.on('will-frame-navigate', (event) => {
      if (!SYSTEM_LINK.test(event.url)) return;
      event.preventDefault();
      openSystemLink(event.url);
    });

    wc.on('context-menu', (_event, { linkURL, isEditable, editFlags }) => {
      const items = [];
      if (WEB_LINK.test(linkURL)) {
        items.push({
          label: 'Open Link in New Tab',
          click: () => this.openWeb(linkURL),
        });
      } else if (SYSTEM_LINK.test(linkURL)) {
        items.push({
          label: /^mailto:/i.test(linkURL) ? 'Open in Email App' : 'Open in Phone App',
          click: () => openSystemLink(linkURL),
        });
      }
      if (linkURL) {
        items.push({ label: 'Copy Link Address', click: () => clipboard.writeText(linkURL) });
        items.push({ type: 'separator' });
      }
      if (isEditable) {
        items.push({ label: 'Cut', enabled: editFlags.canCut, click: () => wc.cut() });
      }
      if (isEditable || editFlags.canCopy) {
        items.push({ label: 'Copy', enabled: editFlags.canCopy, click: () => wc.copy() });
      }
      if (isEditable) {
        items.push({ label: 'Paste', enabled: editFlags.canPaste, click: () => wc.paste() });
        items.push({ label: 'Select All', enabled: editFlags.canSelectAll, click: () => wc.selectAll() });
      }
      if (isEditable || editFlags.canCopy) items.push({ type: 'separator' });
      items.push({ label: 'Reload', click: () => wc.reload() });
      // Anchor the native menu to the window so it also works in offset tab views.
      Menu.buildFromTemplate(items).popup({ window });
    });
  }

  makeView(tab, partition, withPreload) {
    const view = new WebContentsView({
      webPreferences: {
        ...fontPrefs(),
        partition,
        preload: withPreload ? PRELOAD : undefined,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: true,
      },
    });
    view.setBackgroundColor(tab.web ? '#ffffff' : '#f9efe5');
    tab.view = view;
    const wc = view.webContents;
    wc.setZoomFactor(config.get('zoomFactor') || 1);
    this.setupPageActions(wc, this.win);

    wc.on('did-create-window', (window) => {
      this.setupPageActions(window.webContents, window);
    });

    wc.on('page-title-updated', (e, title) => {
      e.preventDefault();
      if (tab.web) {
        tab.title = title || tab.title;
      } else {
        // Unread counter: Odoo prefixes the title with "(N)".
        const m = /^\((\d+)\)/.exec(title);
        tab.unread = m ? parseInt(m[1], 10) : 0;
        tab.title = title.replace(/^\(\d+\)\s*/, '') || tab.profile.name;
      }
      this.hooks.onChange();
    });

    wc.setWindowOpenHandler(({ url, disposition }) => {
      const home = tab.profile ? originOf(tab.profile.serverUrl) : null;
      const sameServer = !!home && originOf(url) === home;
      // Links meant for a tab (middle-click, Ctrl+click, target=_blank) become tabs
      // in the bar: pages of this server stay signed in, and while browsing any
      // site does. Real pop-ups (window.open with a size, about:blank) stay windows.
      const wantsTab = disposition === 'foreground-tab' || disposition === 'background-tab';
      if (wantsTab && /^https?:/.test(url) && (sameServer || tab.web)) {
        setImmediate(() => this.openWeb(url, { background: disposition === 'background-tab' }));
        return { action: 'deny' };
      }
      if (url === 'about:blank' || (!tab.web && sameServer)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            autoHideMenuBar: true,
            icon: path.join(ASSETS, 'icon.png'),
            webPreferences: { ...fontPrefs(), partition, preload: withPreload ? PRELOAD : undefined, contextIsolation: true, sandbox: true },
          },
        };
      }
      // Other sites from Odoo open in the system browser, as before.
      if (tab.web && /^https?:/.test(url)) setImmediate(() => this.openWeb(url));
      else if (WEB_LINK.test(url) || SYSTEM_LINK.test(url)) openSystemLink(url);
      return { action: 'deny' };
    });

    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3 /* aborted */ || url.startsWith('file:')) return;
      const query = { url, error: `${desc} (${code})` };
      if (tab.web) query.web = '1';
      wc.loadFile(path.join(__dirname, 'offline.html'), { query });
    });

    wc.on('did-navigate', (_e, url) => {
      if (tab.web) { tab.url = url; this.hooks.onChange(); }
      else if (this.hooks.onNavigate) this.hooks.onNavigate(tab, url);
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => { if (tab.web && isMainFrame) tab.url = url; });
    wc.on('did-finish-load', () => {
      if (!tab.web && originOf(wc.getURL()) === originOf(tab.profile.serverUrl)) this.fetchLogo(tab);
    });
    if (tab.web) {
      wc.on('page-favicon-updated', (_e, favicons) => this.fetchFavicon(tab, favicons[0]));
    }

    // Tab switching keys are handled before the page sees them.
    wc.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && this.handleKey(input)) e.preventDefault();
    });

    wc.on('zoom-changed', () => setTimeout(() => config.set({ zoomFactor: wc.getZoomFactor() }), 50));

    view.setVisible(false);
    this.win.contentView.addChildView(view);
    this.tabs.set(tab.id, tab);
    this.layout();
    return tab;
  }

  async fetchFavicon(tab, url) {
    if (!url || !/^(https?|data):/.test(url)) return;
    try {
      let img;
      if (url.startsWith('data:')) img = nativeImage.createFromDataURL(url);
      else {
        const res = await tab.view.webContents.session.fetch(url);
        if (!res.ok) return;
        img = nativeImage.createFromBuffer(Buffer.from(await res.arrayBuffer()));
      }
      if (img.isEmpty()) return; // e.g. .ico, which only Windows can decode: keep the letter
      tab.favicon = img.resize({ width: 32, height: 32, quality: 'best' }).toDataURL();
      this.hooks.onChange();
    } catch { /* keep the letter icon */ }
  }

  // ---- Address bar (Ctrl+L) ----------------------------------------------------
  addressBounds() {
    const [width] = this.win.getContentSize();
    const off = this.barOffset();
    const avail = width - off.w;
    const w = Math.max(200, Math.min(720, avail - 32));
    return { x: off.x + Math.round((avail - w) / 2), y: off.y + 6, width: w, height: ADDRESS_HEIGHT };
  }

  showAddressBar() {
    if (this.win.isDestroyed()) return;
    if (!this.address) {
      this.address = new WebContentsView({
        webPreferences: { preload: ADDRESS_PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
      });
      this.address.setBackgroundColor('#00000000');
      const wc = this.address.webContents;
      wc.loadFile(path.join(__dirname, 'addressbar.html'));
      wc.on('blur', () => this.hideAddressBar(false));
    }
    const tab = this.active();
    const url = tab ? (tab.web ? tab.url : tab.view.webContents.getURL()) : '';
    this.address.setBounds(this.addressBounds());
    this.win.contentView.addChildView(this.address); // (re)adding puts it on top
    this.address.setVisible(true);
    const wc = this.address.webContents;
    const send = () => { wc.focus(); wc.send('address:show', { url: /^https?:/.test(url) ? url : '' }); };
    if (wc.isLoading()) wc.once('did-finish-load', send); else send();
  }

  hideAddressBar(refocus = true) {
    if (!this.address || !this.address.getVisible()) return;
    this.address.setVisible(false);
    if (refocus) this.active()?.view.webContents.focus();
  }

  isAddressBar(wc) { return !!this.address && this.address.webContents === wc; }

  // The server the user is working with: the active tab's, else the last one used.
  activeServer() {
    const t = this.active();
    if (t && !t.web) return t;
    if (t && t.profile) return this.tabs.get(t.profile.id) || this.ensureTab(t.profile.id);
    return this.tabs.get(this.lastServerId) || null;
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
    const existing = this.tabs.get(id);
    const tab = existing && existing.web ? existing : this.ensureTab(id);
    if (!tab) return null;
    for (const t of this.tabs.values()) t.view.setVisible(t.id === id);
    this.activeId = id;
    if (!tab.web) {
      this.lastServerId = id;
      if (config.get('activeProfile') !== id) config.set({ activeProfile: id });
    }
    if (url) tab.view.webContents.loadURL(url);
    tab.view.webContents.focus();
    this.hooks.onChange();
    return tab;
  }

  active() { return this.tabs.get(this.activeId) || null; }

  // Next (+1) / previous (-1) tab, wrapping around.
  cycle(dir) {
    const ids = this.order();
    if (ids.length < 2) return;
    const i = ids.indexOf(this.activeId);
    this.activate(ids[(i + dir + ids.length) % ids.length]);
  }

  // Ctrl+Tab / Ctrl+Shift+Tab / Ctrl+1..9 (Cmd on macOS). Returns true when handled.
  handleKey(input) {
    const mod = process.platform === 'darwin' ? input.meta : input.control;
    if (!mod || input.alt) return false;
    if (input.key === 'Tab') { this.cycle(input.shift ? -1 : 1); return true; }
    if (!input.shift && (input.code === 'KeyL' || input.code === 'KeyT')) { this.showAddressBar(); return true; }
    // Ctrl+W closes a web tab; on a server tab it falls through to "Hide to tray".
    if (!input.shift && input.code === 'KeyW' && this.active()?.web) { this.closeTab(this.activeId); return true; }
    if (!input.shift && /^Digit[1-9]$/.test(input.code)) {
      const p = this.profiles()[parseInt(input.code.slice(5), 10) - 1];
      if (p) this.activate(p.id);
      return true;
    }
    return false;
  }

  // The server tab a page belongs to. Web tabs and child windows (reports,
  // previews) belong to the server whose session they use.
  tabForWebContents(wc) {
    for (const tab of this.tabs.values()) if (!tab.web && tab.view.webContents === wc) return tab;
    for (const tab of this.tabs.values()) if (!tab.web && wc.session === tab.view.webContents.session) return tab;
    return null;
  }

  // Apply profile list changes from settings.
  sync() {
    const profiles = this.profiles();
    const ids = new Set(profiles.map((p) => p.id));
    for (const [id, tab] of this.tabs) {
      if (tab.web) {
        // A web tab keeps its session; it just stops counting as that server's.
        if (tab.profile) tab.profile = profiles.find((p) => p.id === tab.profile.id) || null;
        continue;
      }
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
    if (!ids.has(this.activeId) && !this.tabs.get(this.activeId)?.web) this.activeId = null;
    const want = ids.has(config.get('activeProfile')) ? config.get('activeProfile') : profiles[0]?.id;
    if (want && want !== this.activeId && !this.active()?.web) this.activate(want);
    this.layout();
    this.hooks.onChange();
  }

  unreadTotal() {
    let n = 0;
    for (const t of this.tabs.values()) n += t.unread;
    return n;
  }

  state() {
    const servers = this.profiles().map((p) => {
      const t = this.tabs.get(p.id);
      return {
        id: p.id, name: p.name, color: p.color, logo: this.logos.get(p.id) || null,
        unread: t ? t.unread : 0, active: p.id === this.activeId, loaded: !!t,
      };
    });
    const web = this.webTabs().map((t) => ({
      id: t.id, web: true, name: t.title, url: t.url, color: t.profile?.color || '#64748b',
      logo: t.favicon || (t.profile ? this.logos.get(t.profile.id) : null) || null, unread: 0, active: t.id === this.activeId, loaded: true,
    }));
    return [...servers, ...web];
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
    if (this.address && !this.address.webContents.isDestroyed()) this.address.webContents.close();
    this.address = null;
  }

  allSessions() {
    return [...sessions.values()].map((e) => e.ses);
  }
}

module.exports = { ServerManager, partitionFor, originOf, setupSession };
