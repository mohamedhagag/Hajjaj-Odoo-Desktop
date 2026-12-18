'use strict';
// Saved Odoo logins, one list per server profile. Passwords are encrypted with
// Electron safeStorage, which uses the system keyring (KWallet / GNOME Keyring).
// If no keyring is available nothing is stored (no plain-text fallback).
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

let file;
let data = null; // { [profileId]: { never: bool, logins: [{ login, enc, used }] } }

function load() {
  if (data) return data;
  file = path.join(app.getPath('userData'), 'credentials.json');
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { data = {}; }
  return data;
}

function save() {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

function backend() {
  try { return safeStorage.getSelectedStorageBackend(); } catch { return 'unknown'; }
}

/** True when passwords can be stored safely (a real keyring is in use). */
function available() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return process.platform !== 'linux' || !['basic_text', 'unknown'].includes(backend());
}

function bucket(profileId) {
  load();
  if (!data[profileId]) data[profileId] = { never: false, logins: [] };
  return data[profileId];
}

function list(profileId) {
  const b = load()[profileId];
  if (!b) return [];
  return [...b.logins].sort((a, c) => (c.used || 0) - (a.used || 0)).map((l) => l.login);
}

function get(profileId, login) {
  const entry = bucket(profileId).logins.find((l) => l.login === login);
  if (!entry || !available()) return null;
  try {
    entry.used = Date.now();
    save();
    return safeStorage.decryptString(Buffer.from(entry.enc, 'base64'));
  } catch {
    return null;
  }
}

/** 'new' | 'changed' | 'same' | 'never' | 'unavailable' */
function check(profileId, login, password) {
  if (!available()) return 'unavailable';
  const b = bucket(profileId);
  if (b.never) return 'never';
  const entry = b.logins.find((l) => l.login === login);
  if (!entry) return 'new';
  try {
    return safeStorage.decryptString(Buffer.from(entry.enc, 'base64')) === password ? 'same' : 'changed';
  } catch {
    return 'changed';
  }
}

function store(profileId, login, password) {
  if (!available()) throw new Error('No system keyring available');
  const b = bucket(profileId);
  const enc = safeStorage.encryptString(password).toString('base64');
  const entry = b.logins.find((l) => l.login === login);
  if (entry) { entry.enc = enc; entry.used = Date.now(); } else b.logins.push({ login, enc, used: Date.now() });
  save();
}

function remove(profileId, login) {
  const b = bucket(profileId);
  b.logins = b.logins.filter((l) => l.login !== login);
  save();
}

function setNever(profileId, never) {
  bucket(profileId).never = !!never;
  save();
}

function dropProfile(profileId) {
  load();
  delete data[profileId];
  save();
}

function summary() {
  load();
  return Object.entries(data).map(([profileId, b]) => ({ profileId, never: b.never, logins: b.logins.map((l) => l.login) }));
}

module.exports = { available, backend, list, get, check, store, remove, setNever, dropProfile, summary };
