'use strict';
// Auto-update from the GitHub releases of this repo (build.publish in
// package.json). Works for the Linux AppImage and the Windows installer.
// Off for preset builds: a release is generic, so updating would replace the
// preset.json that ships with them.
const fs = require('fs');
const path = require('path');
const { app, dialog, Notification } = require('electron');
const config = require('./config');

const FIRST_CHECK = 30 * 1000;
const EVERY = 6 * 3600 * 1000;
const NAME = 'Hajjaj-Odoo-Desktop';

let autoUpdater = null;
let ready = null; // version that is downloaded and waiting for a restart
let onReady = () => {};

function supported() {
  if (!app.isPackaged || fs.existsSync(path.join(process.resourcesPath, 'preset.json'))) return false;
  if (process.platform === 'linux') return !!process.env.APPIMAGE;
  // Only the installed app has an uninstaller; portable and zip copies do not.
  if (process.platform === 'win32') {
    return fs.existsSync(path.join(path.dirname(process.execPath), `Uninstall ${path.basename(process.execPath)}`));
  }
  return false;
}

function check() {
  // Errors are reported by the 'error' event too.
  return autoUpdater.checkForUpdates().catch(() => null);
}

/** @param {() => void} changed called once an update is ready to install */
function start(changed) {
  if (!supported()) return;
  onReady = changed;
  ({ autoUpdater } = require('electron-updater'));
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', (e) => console.error('[update]', e.message));
  autoUpdater.on('update-downloaded', (info) => {
    ready = info.version;
    onReady();
    if (Notification.isSupported()) {
      const n = new Notification({
        title: `${NAME} ${ready} is ready`,
        body: 'It is installed when you quit. Click to restart now.',
        icon: path.join(__dirname, '..', 'build', 'icon.png'),
      });
      n.on('click', install);
      n.show();
    }
  });
  const auto = () => { if (config.get('autoUpdate') && !ready) check(); };
  setTimeout(auto, FIRST_CHECK);
  setInterval(auto, EVERY);
}

function install() {
  if (!ready) return;
  app.isQuitting = true; // let the window close instead of hiding to the tray
  config.flush();
  autoUpdater.quitAndInstall();
}

/** "Check for updates" from the menu: always says what happened. */
async function checkNow() {
  const say = (message, detail) => dialog.showMessageBox({ type: 'info', message, detail });
  if (!autoUpdater) {
    return say('Automatic updates are not available for this copy.',
      'They work in the Linux AppImage and the Windows installer, without a preset.');
  }
  if (!ready) {
    const result = await check();
    if (!result) return say('Could not check for updates.', 'Check your internet connection and try again.');
    if (!result.isUpdateAvailable) return say(`${NAME} ${app.getVersion()} is up to date.`);
    if (!ready) return say(`Downloading version ${result.updateInfo.version}…`, 'You will be told when it is ready.');
  }
  const { response } = await dialog.showMessageBox({
    type: 'question', buttons: ['Restart now', 'Later'], cancelId: 1,
    message: `Restart to update to version ${ready}?`,
  });
  if (response === 0) install();
  return null;
}

module.exports = { start, install, checkNow, readyVersion: () => ready };
