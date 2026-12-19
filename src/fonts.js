'use strict';
// Fixed-width font for pages. On Linux Chromium sends the generic `monospace`
// family through fontconfig, and some desktop setups map it to a proportional
// font (e.g. a rule that assigns "Noto Mono" — not installed — then "Inter").
// Code, logs and other monospace text in Odoo then lose their alignment.
// So pick an installed font that fontconfig itself reports as fixed-width and
// hand it to Chromium as its monospace default.
const { execFileSync } = require('child_process');

const PREFERRED = [
  'Hack', 'JetBrains Mono', 'DejaVu Sans Mono', 'Noto Sans Mono', 'Liberation Mono',
  'Ubuntu Mono', 'Source Code Pro', 'Fira Mono', 'Cousine', 'Adwaita Mono', 'Courier New',
];
const MONO = 100; // fontconfig FC_MONO

function fc(cmd, args) {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 2000 }); } catch { return ''; }
}

let cached;
function monospaceFamily() {
  if (cached !== undefined) return cached;
  cached = null;
  if (process.platform !== 'linux') return cached;

  // The desktop's own choice, if it really is fixed-width.
  const [family, spacing] = fc('fc-match', ['-f', '%{family[0]}|%{spacing}', 'monospace']).split('|');
  if (family && Number(spacing) >= MONO) return (cached = family.trim());

  const installed = new Set(fc('fc-list', [':spacing=mono', 'family'])
    .split('\n')
    .flatMap((line) => line.split(','))
    .map((s) => s.trim())
    .filter((s) => s && !/emoji|symbol/i.test(s)));
  cached = PREFERRED.find((f) => installed.has(f)) || [...installed].sort()[0] || null;
  return cached;
}

/** webPreferences to spread into every window/view that shows web content. */
function fontPrefs() {
  const monospace = monospaceFamily();
  return monospace ? { defaultFontFamily: { monospace } } : {};
}

module.exports = { fontPrefs, monospaceFamily };
