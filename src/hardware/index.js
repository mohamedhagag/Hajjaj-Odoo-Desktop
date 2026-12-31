'use strict';
// Hardware service: wires printers, cash drawer, scale and scanner to
// (1) window.hajjaj.hw in Odoo pages, (2) the IoT-Box compatible bridge,
// (3) the settings window.
const { ipcMain } = require('electron');
const config = require('../config');
const printer = require('./printer');
const serial = require('./serial');
const { createBridge } = require('./bridge');

let servers = null;     // ServerManager
let bridgeServer = null;
let bridgeError = null;
let stopScanner = null;
let scannerError = null;

const hw = () => config.get('hardware');

const actions = {
  async status() {
    const h = hw();
    return {
      printer: h.printer.type !== 'none',
      drawer: h.printer.type !== 'none' && h.printer.type !== 'system' && h.drawer.enabled,
      scale: !!h.scale.path,
      scanner: !!h.scanner.path && !scannerError,
      bridge: bridgeServer ? { port: h.bridge.port } : null,
      bridgeError: bridgeError && bridgeError.message,
      scannerError: scannerError && scannerError.message,
    };
  },
  printReceipt: (imageBytes) => printer.printReceipt(hw().printer, imageBytes),
  printRaw: (bytes) => printer.sendRaw(hw().printer, bytes),
  openCashbox: () => {
    if (!hw().drawer.enabled) throw new Error('Cash drawer is turned off in Hajjaj-Odoo-Desktop settings');
    return printer.openCashbox(hw().printer, hw().drawer);
  },
  readScale: () => serial.readScale(hw().scale),
};

// Type a scanned code into the active Odoo page, followed by Enter, the way a
// USB keyboard-wedge scanner would. Odoo's barcode service picks it up.
function typeIntoActivePage(code) {
  const tab = servers && servers.active();
  if (!tab) return;
  const wc = tab.view.webContents;
  for (const ch of code) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: ch });
    wc.sendInputEvent({ type: 'char', keyCode: ch });
    wc.sendInputEvent({ type: 'keyUp', keyCode: ch });
  }
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
  wc.sendInputEvent({ type: 'char', keyCode: '\r' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
}

async function apply() {
  const h = hw();

  // Scanner
  if (stopScanner) { stopScanner(); stopScanner = null; }
  scannerError = null;
  if (h.scanner.path) {
    stopScanner = serial.watchScanner(h.scanner, typeIntoActivePage, (e) => { scannerError = e; });
  }

  // IoT-compatible bridge
  if (bridgeServer) { await new Promise((r) => bridgeServer.close(() => r())); bridgeServer = null; }
  bridgeError = null;
  if (h.bridge.enabled) {
    try {
      bridgeServer = await createBridge({
        port: h.bridge.port,
        allowedOrigins: () => (servers ? servers.origins() : []),
        handlers: actions,
      });
    } catch (e) {
      bridgeError = e.code === 'EADDRINUSE' ? new Error(`Port ${h.bridge.port} is already in use`) : e;
    }
  }
  return actions.status();
}

// Only Odoo pages of configured servers may use hardware from the page bridge.
function fromOdooPage(event) {
  if (!servers) return false;
  try {
    return servers.origins().includes(new URL(event.senderFrame.url).origin);
  } catch { return false; }
}

function guard(fn) {
  return async (event, ...args) => {
    if (!fromOdooPage(event)) throw new Error('Hardware access is only available to your Odoo servers');
    return fn(...args);
  };
}

let ipcReady = false;
function init(serverManager) {
  servers = serverManager;
  if (ipcReady) return apply();
  ipcReady = true;

  ipcMain.handle('hw:status', guard(() => actions.status()));
  ipcMain.handle('hw:print-receipt', guard((b64) => actions.printReceipt(Buffer.from(String(b64), 'base64'))));
  ipcMain.handle('hw:print-raw', guard((b64) => actions.printRaw(Buffer.from(String(b64), 'base64'))));
  ipcMain.handle('hw:open-cashbox', guard(() => actions.openCashbox()));
  ipcMain.handle('hw:read-scale', guard(() => actions.readScale()));

  return apply();
}

module.exports = { init, apply, actions, listSerial: serial.list, listPrinters: printer.listSystemPrinters };
