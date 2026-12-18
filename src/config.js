'use strict';
// Small JSON settings store kept in the app's userData folder.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const PROFILE_COLORS = ['#1f3f8f', '#c4643f', '#2f7d5b', '#7a3fa0', '#b8860b', '#0e7490', '#be123c'];

const HARDWARE_DEFAULTS = {
  printer: {
    type: 'none',        // none | network | cups | serial | system
    host: '',            // network: printer IP
    port: 9100,          // network: raw port
    name: '',            // cups/system: printer name
    path: '',            // serial: /dev/ttyUSB0
    baud: 9600,
    width: 576,          // dots: 576 = 80 mm, 384 = 58 mm
    cut: true,
  },
  drawer: { enabled: true, pin: 0 },
  scale: { path: '', baud: 9600, protocol: 'toledo' }, // toledo | continuous
  scanner: { path: '', baud: 9600 },
  bridge: { enabled: false, port: 8070 },              // IoT Box compatible HTTP service
};

const DEFAULTS = {
  profiles: [],           // [{ id, name, serverUrl, database, color }]
  activeProfile: null,
  startPath: '/web',      // Odoo 18+ redirects /web -> /odoo
  closeToTray: true,
  startMinimized: false,
  autostart: false,
  cacheSizeMB: 1024,      // Chromium HTTP disk cache size
  aggressiveCache: true,  // rewrite cache headers for static content
  viewCache: true,        // cache get_views responses
  savePasswords: true,    // offer to save and fill Odoo logins
  tabPosition: 'top',     // server tab bar: top | left | right (left/right: icons only)
  frameless: false,       // hide the system title bar; the tab bar holds the window buttons
  globalHotkey: 'CommandOrControl+Alt+H',
  zoomFactor: 1,
  bounds: null,
  maximized: false,
  hardware: HARDWARE_DEFAULTS,
};

let file;
let data = null;

function newId() {
  return crypto.randomBytes(4).toString('hex');
}

function deepMerge(base, extra) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object'
      ? deepMerge(base[k], v) : v;
  }
  return out;
}

function migrate(d) {
  // v0.1 had a single serverUrl/database. Keep its id "default" so the
  // existing login (partition persist:hajjaj) is reused.
  if (d.serverUrl && (!d.profiles || !d.profiles.length)) {
    let name = d.serverUrl;
    try { name = new URL(d.serverUrl).hostname; } catch { /* keep url */ }
    d.profiles = [{ id: 'default', name, serverUrl: d.serverUrl, database: d.database || '', color: PROFILE_COLORS[0] }];
    d.activeProfile = 'default';
  }
  delete d.serverUrl;
  delete d.database;
  if (!d.profiles.find((p) => p.id === d.activeProfile)) d.activeProfile = d.profiles[0]?.id || null;
  return d;
}

function load() {
  file = path.join(app.getPath('userData'), 'config.json');
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  data = migrate(deepMerge(DEFAULTS, raw));
  return data;
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}

function flush() {
  clearTimeout(saveTimer);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('[config] save failed', e);
  }
}

function get(key) {
  if (!data) load();
  return key ? data[key] : JSON.parse(JSON.stringify(data));
}

function set(patch) {
  if (!data) load();
  Object.assign(data, patch);
  save();
  return get();
}

function profile(id) {
  return get('profiles').find((p) => p.id === id) || null;
}

module.exports = { load, get, set, flush, profile, newId, DEFAULTS, HARDWARE_DEFAULTS, PROFILE_COLORS, deepMerge };
