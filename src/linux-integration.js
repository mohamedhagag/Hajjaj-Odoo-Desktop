'use strict';
// Linux desktop integration for the AppImage: install a menu entry
// (~/.local/share/applications/hajjaj.desktop) and icons, so the desktop shows
// the Hajjaj icon for its windows, the taskbar badge works, and hajjaj:// links
// open the app. Without this, KDE matches the window by name and may pick
// another "Hajjaj" entry (for example a browser web app with the Odoo icon).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { nativeImage } = require('electron');

const DESKTOP_ID = 'hajjaj';
const ICON_SIZES = [16, 24, 32, 48, 64, 128, 256, 512];

function writeIfChanged(file, content) {
  try {
    const old = fs.readFileSync(file);
    if (Buffer.isBuffer(content) ? old.equals(content) : old.toString('utf8') === content) return false;
  } catch { /* new file */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return true;
}

function run(cmd, args) {
  try {
    const p = spawn(cmd, args, { stdio: 'ignore', detached: true });
    p.on('error', () => {});
    p.unref();
  } catch { /* tool not installed */ }
}

function integrate({ appName, iconPath, protocol }) {
  if (process.platform !== 'linux' || !process.env.APPIMAGE) return;
  try {
    const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
    const exec = process.env.APPIMAGE;
    let changed = false;

    const icon = nativeImage.createFromPath(iconPath);
    for (const size of ICON_SIZES) {
      const file = path.join(data, 'icons', 'hicolor', `${size}x${size}`, 'apps', `${DESKTOP_ID}.png`);
      changed = writeIfChanged(file, icon.resize({ width: size, height: size, quality: 'best' }).toPNG()) || changed;
    }

    const quoted = `"${exec.replace(/(["\\`$])/g, '\\$1')}"`;
    const desktop = [
      '[Desktop Entry]',
      'Type=Application',
      `Name=${appName}`,
      'GenericName=Odoo desktop client',
      'Comment=Desktop client for Odoo',
      `Exec=${quoted} %U`,
      `TryExec=${exec}`,
      `Icon=${DESKTOP_ID}`,
      `StartupWMClass=${DESKTOP_ID}`,
      'StartupNotify=true',
      'Terminal=false',
      'Categories=Office;Finance;',
      `MimeType=x-scheme-handler/${protocol};`,
      'Actions=Hidden;',
      '',
      '[Desktop Action Hidden]',
      'Name=Start in the tray',
      `Exec=${quoted} --hidden`,
      '',
    ].join('\n');
    const desktopFile = path.join(data, 'applications', `${DESKTOP_ID}.desktop`);
    changed = writeIfChanged(desktopFile, desktop) || changed;

    if (changed) {
      run('update-desktop-database', [path.join(data, 'applications')]);
      run('gtk-update-icon-cache', ['-f', '-t', path.join(data, 'icons', 'hicolor')]);
      run('kbuildsycoca6', ['--noincremental']);
      run('xdg-mime', ['default', `${DESKTOP_ID}.desktop`, `x-scheme-handler/${protocol}`]);
    }
  } catch (e) {
    console.error('[linux-integration]', e.message);
  }
}

module.exports = { integrate };
