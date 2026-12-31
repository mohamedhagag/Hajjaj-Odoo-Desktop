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
  autoUpdate: true,       // download new releases and install them on quit
  cacheSizeMB: 1024,      // Chromium HTTP disk cache size
  aggressiveCache: true,  // rewrite cache headers for static content
  viewCache: true,        // cache get_views responses
  preloadViews: true,     // fetch each app's views in the background after sign-in
  savePasswords: true,    // offer to save and fill Odoo logins
  tabPosition: 'top',     // server tab bar: top | left | right (left/right: icons only)
  frameless: true,        // hide the system title bar; the tab bar holds the window buttons
  globalHotkey: 'CommandOrControl+Alt+H',
  zoomFactor: 1,
  bounds: null,
  maximized: false,
  hardware: HARDWARE_DEFAULTS,
};

let file;
let data = null;
let preset = null; // { settings, profiles, locked } from preset.json, or null

// A build can ship a preset.json next to the app (see preset.example.json):
// starting settings and servers for a first run. With "locked": true its
// servers are put back on every start and cannot be edited or removed.
function presetFile() {
  if (process.env.HAJJAJ_PRESET) return process.env.HAJJAJ_PRESET;
  return app.isPackaged
    ? path.join(process.resourcesPath, 'preset.json')
    : path.join(__dirname, '..', 'preset.json');
}

function readPreset() {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(presetFile(), 'utf8')); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const { profiles = [], locked = false, ...settings } = raw;
  const list = [];
  (Array.isArray(profiles) ? profiles : []).forEach((p, i) => {
    let serverUrl;
    try { serverUrl = new URL(String(p.serverUrl)).origin; } catch { return; }
    let name = String(p.name || '').trim();
    if (!name) name = new URL(serverUrl).hostname;
    list.push({
      id: String(p.id || `preset${i + 1}`),
      name,
      serverUrl,
      database: String(p.database || '').trim(),
      color: p.color || PROFILE_COLORS[i % PROFILE_COLORS.length],
    });
  });
  delete settings.activeProfile;
  return { settings, profiles: list, locked: !!locked };
}

// Puts the locked preset servers back (in their preset order, at the front)
// with their preset name, address and database. The colour stays the user's.
function enforcePreset(profiles) {
  const out = profiles.map(({ locked, ...p }) => p);
  if (!preset || !preset.locked) return out;
  const fixed = preset.profiles.map((pp) => {
    const own = out.find((p) => p.id === pp.id);
    return { ...pp, color: own?.color || pp.color, locked: true };
  });
  const ids = new Set(fixed.map((p) => p.id));
  return [...fixed, ...out.filter((p) => !ids.has(p.id))];
}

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
  preset = readPreset();
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  if (!raw && preset) raw = { ...preset.settings, profiles: preset.profiles };
  data = migrate(deepMerge(DEFAULTS, raw || {}));
  data.profiles = enforcePreset(data.profiles);
  if (!data.profiles.find((p) => p.id === data.activeProfile)) data.activeProfile = data.profiles[0]?.id || null;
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

module.exports = { load, get, set, flush, profile, newId, enforcePreset, DEFAULTS, HARDWARE_DEFAULTS, PROFILE_COLORS, deepMerge };
