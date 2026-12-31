'use strict';
// Serial devices: scales (read on demand), barcode scanners (stream),
// and serial receipt printers (write).
let SerialPort;
function lib() {
  if (!SerialPort) ({ SerialPort } = require('serialport'));
  return SerialPort;
}

async function list() {
  try {
    const ports = await lib().list();
    return ports.map((p) => ({
      path: p.path,
      label: [p.path, p.manufacturer, p.serialNumber].filter(Boolean).join(' — '),
    }));
  } catch (e) {
    return [];
  }
}

function open(path, baudRate) {
  return new Promise((resolve, reject) => {
    const port = new (lib())({ path, baudRate: Number(baudRate) || 9600, autoOpen: false });
    port.open((err) => (err ? reject(friendly(err, path)) : resolve(port)));
  });
}

function friendly(err, path) {
  if (/permission denied/i.test(err.message)) {
    return new Error(`No permission for ${path}. Add your user to the "dialout" group and log in again.`);
  }
  if (/access denied/i.test(err.message)) {
    return new Error(`${path} is in use by another program, or Windows denied access to it.`);
  }
  return err;
}

async function write(path, baud, data) {
  if (!path) throw new Error('No serial port configured');
  const port = await open(path, baud);
  await new Promise((resolve, reject) => port.write(data, (e) => (e ? reject(e) : port.drain(resolve))));
  await new Promise((r) => port.close(() => r()));
  return true;
}

/**
 * Read a weight.
 *  - toledo:     send "W", reply is STX + weight + CR (Mettler Toledo 8217 style)
 *  - continuous: scale streams readings; take the last complete line
 */
async function readScale({ path, baud, protocol }) {
  if (!path) throw new Error('No scale configured in Hajjaj-Odoo-Desktop settings');
  const port = await open(path, baud);
  try {
    const text = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => (buf ? resolve(buf) : reject(new Error('Scale did not answer'))), 1500);
      port.on('data', (d) => {
        buf += d.toString('latin1');
        if (protocol === 'toledo' && /\r/.test(buf)) { clearTimeout(timer); resolve(buf); }
      });
      port.on('error', (e) => { clearTimeout(timer); reject(e); });
      if (protocol === 'toledo') port.write('W');
    });
    const lines = text.split(/[\r\n]+/).filter((l) => /\d/.test(l));
    const m = /[-+]?\d+(?:[.,]\d+)?/.exec(lines[lines.length - 1] || '');
    if (!m) throw new Error(`Unrecognised scale reply: ${JSON.stringify(text)}`);
    return parseFloat(m[0].replace(',', '.'));
  } finally {
    await new Promise((r) => port.close(() => r()));
  }
}

/** Keep a scanner port open and call onCode(code) for each scanned line. */
function watchScanner({ path, baud }, onCode, onError) {
  let port = null;
  let stopped = false;
  let retry = null;
  let buf = '';

  const start = async () => {
    try {
      port = await open(path, baud);
      port.on('data', (d) => {
        buf += d.toString('utf8');
        let i;
        while ((i = buf.search(/[\r\n]/)) >= 0) {
          const code = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (code) onCode(code);
        }
      });
      port.on('close', () => { if (!stopped) retry = setTimeout(start, 5000); });
    } catch (e) {
      onError && onError(e);
      if (!stopped) retry = setTimeout(start, 10000);
    }
  };
  start();

  return () => {
    stopped = true;
    clearTimeout(retry);
    if (port && port.isOpen) port.close(() => {});
  };
}

module.exports = { list, write, readScale, watchScanner };
