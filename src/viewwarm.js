'use strict';
// Background view preloading. After you sign in, the Odoo page (preload.js)
// sends the default action of every app in the menu. A hidden window that
// shares the server's session opens those actions one by one through Odoo's
// own web client, so Odoo makes exactly the get_views calls it makes when you
// open the app, and the view cache (viewcache.js) stores them. The first
// visit to each app is then as fast as a repeat visit.
//
// Runs at most once a day per server, and again when the server's modules
// change (new asset version). Only window actions (lists, kanbans, forms) are
// opened, never client actions such as Discuss, which could mark messages read.
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');
const config = require('./config');
const { fontPrefs } = require('./fonts');

const PRELOAD = path.join(__dirname, 'preload.js');
const EVERY = 24 * 3600 * 1000;
const MAX_ACTIONS = 40;
const ACTION_TIMEOUT = 20000;
const PAUSE = 1500; // between actions, to stay light on the server

const running = new Set();      // profile ids being warmed
const warmContents = new Set(); // webContents of hidden warm windows

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stampFile() {
  return path.join(app.getPath('userData'), 'view-cache', 'warm.json');
}
function readStamps() {
  try { return JSON.parse(fs.readFileSync(stampFile(), 'utf8')); } catch { return {}; }
}
function writeStamp(profileId, version) {
  const all = readStamps();
  all[profileId] = { version, t: Date.now() };
  try {
    fs.mkdirSync(path.dirname(stampFile()), { recursive: true });
    fs.writeFileSync(stampFile(), JSON.stringify(all));
  } catch { /* try again next time */ }
}

function enabled() {
  return config.get('viewCache') && config.get('preloadViews');
}

function isWarmWindow(wc) {
  return warmContents.has(wc);
}

async function waitFor(wc, expr, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (wc.isDestroyed()) return false;
    try { if (await wc.executeJavaScript(expr)) return true; } catch { /* page still loading */ }
    await sleep(500);
  }
  return false;
}

/**
 * @param tab   the server tab that asked (gives profile + session)
 * @param info  { version, actions: [actionId], modern: bool }
 */
async function warm(tab, info) {
  if (!enabled() || !tab || tab.web || running.has(tab.id)) return;
  const version = String(info && info.version || '');
  const actions = [...new Set((info && info.actions || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    .slice(0, MAX_ACTIONS);
  if (!version || !actions.length) return;
  const stamp = readStamps()[tab.id];
  if (stamp && stamp.version === version && Date.now() - stamp.t < EVERY) return;

  running.add(tab.id);
  let win = null;
  const ses = tab.view.webContents.session;
  const noDownloads = (e, _item, src) => { if (src && warmContents.has(src)) e.preventDefault(); };
  ses.on('will-download', noDownloads);
  try {
    win = new BrowserWindow({
      show: false,
      skipTaskbar: true,
      width: 1366,
      height: 860,
      webPreferences: {
        ...fontPrefs(),
        session: ses,
        preload: PRELOAD,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const wc = win.webContents;
    warmContents.add(wc);
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    const start = new URL(info.modern ? '/odoo' : '/web', tab.profile.serverUrl).toString();
    await wc.loadURL(start);
    // Signed out, or not Odoo 16+: nothing to do.
    if (!(await waitFor(wc, '!!(window.odoo && odoo.__WOWL_DEBUG__ && odoo.__WOWL_DEBUG__.root && odoo.__WOWL_DEBUG__.root.env)', 30000))) return;

    let done = 0;
    for (const id of actions) {
      if (!enabled() || win.isDestroyed()) return;
      const ok = await Promise.race([
        wc.executeJavaScript(
          `odoo.__WOWL_DEBUG__.root.env.services.action.doAction(${id}, { clearBreadcrumbs: true }).then(() => true, () => false)`,
        ).catch(() => false),
        sleep(ACTION_TIMEOUT).then(() => false),
      ]);
      if (ok) done += 1;
      await sleep(PAUSE);
    }
    if (done) writeStamp(tab.id, version);
    console.log(`[viewwarm] ${tab.profile.name}: preloaded ${done}/${actions.length} apps`);
  } catch (e) {
    console.error('[viewwarm]', e.message);
  } finally {
    ses.removeListener('will-download', noDownloads);
    if (win && !win.isDestroyed()) {
      warmContents.delete(win.webContents);
      win.destroy();
    }
    running.delete(tab.id);
  }
}

// Forget the stamps (after clearing the cache) so the next sign-in preloads again.
function reset(profileId) {
  if (!profileId) { fs.rmSync(stampFile(), { force: true }); return; }
  const all = readStamps();
  delete all[profileId];
  try { fs.writeFileSync(stampFile(), JSON.stringify(all)); } catch { /* ignore */ }
}

module.exports = { warm, reset, isWarmWindow };
