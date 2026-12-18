'use strict';
// Disk cache for Odoo view definitions (get_views / load_views results),
// one folder per server profile. The page side (preload.js) decides what is
// cacheable and builds the key; this module only stores and expires entries.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const MAX_AGE = 7 * 24 * 3600 * 1000;      // hard expiry
const MAX_ENTRIES = 2000;                   // per profile

function root() {
  return path.join(app.getPath('userData'), 'view-cache');
}

function dirFor(profileId) {
  return path.join(root(), String(profileId).replace(/[^\w-]/g, '_'));
}

function fileFor(profileId, key) {
  const h = crypto.createHash('sha256').update(key).digest('hex');
  return path.join(dirFor(profileId), `${h}.json`);
}

async function get(profileId, key) {
  try {
    const f = fileFor(profileId, key);
    const entry = JSON.parse(await fs.promises.readFile(f, 'utf8'));
    const age = Date.now() - entry.t;
    if (age > MAX_AGE) { fs.promises.rm(f, { force: true }); return null; }
    return { result: entry.result, age };
  } catch {
    return null;
  }
}

let pruneTimer = null;
async function put(profileId, key, result) {
  const dir = dirFor(profileId);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(fileFor(profileId, key), JSON.stringify({ t: Date.now(), result }));
  clearTimeout(pruneTimer);
  pruneTimer = setTimeout(() => prune(dir), 5000);
}

async function prune(dir) {
  try {
    const names = await fs.promises.readdir(dir);
    if (names.length <= MAX_ENTRIES) return;
    const stats = await Promise.all(names.map(async (n) => ({ n, t: (await fs.promises.stat(path.join(dir, n))).mtimeMs })));
    stats.sort((a, b) => a.t - b.t);
    await Promise.all(stats.slice(0, names.length - MAX_ENTRIES).map((s) => fs.promises.rm(path.join(dir, s.n), { force: true })));
  } catch { /* ignore */ }
}

async function clear(profileId) {
  await fs.promises.rm(profileId ? dirFor(profileId) : root(), { recursive: true, force: true });
}

async function size() {
  let bytes = 0; let entries = 0;
  try {
    for (const d of await fs.promises.readdir(root())) {
      for (const n of await fs.promises.readdir(path.join(root(), d))) {
        bytes += (await fs.promises.stat(path.join(root(), d, n))).size;
        entries += 1;
      }
    }
  } catch { /* empty */ }
  return { bytes, entries };
}

module.exports = { get, put, clear, size };
