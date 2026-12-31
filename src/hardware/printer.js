'use strict';
// Receipt printer transports: raw TCP (port 9100), CUPS raw queue,
// serial port, or a normal system printer (image printed silently).
const net = require('net');
const { spawn } = require('child_process');
const { BrowserWindow } = require('electron');
const escpos = require('./escpos');
const serial = require('./serial');

function sendNetwork(host, port, data) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port: port || 9100 });
    sock.setTimeout(8000);
    sock.on('connect', () => sock.end(data));
    sock.on('close', (hadError) => { if (!hadError) resolve(true); });
    sock.on('timeout', () => { sock.destroy(); reject(new Error(`Printer ${host}:${port} timed out`)); });
    sock.on('error', reject);
  });
}

// Windows: send raw bytes to a print queue through winspool (OpenPrinter /
// WritePrinter with the RAW datatype), via PowerShell so no native module is needed.
const WIN_RAW_PRINT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class HajjajRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool OpenPrinter(string name, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", CharSet = CharSet.Unicode, SetLastError = true)] public static extern int StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)] public static extern bool WritePrinter(IntPtr h, byte[] buf, int len, out int written);
  public static void Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("Cannot open printer '" + printer + "' (error " + Marshal.GetLastWin32Error() + ")");
    try {
      var di = new DOCINFO { pDocName = "Hajjaj-Odoo-Desktop receipt", pDataType = "RAW" };
      if (StartDocPrinter(h, 1, di) == 0) throw new Exception("StartDocPrinter failed (error " + Marshal.GetLastWin32Error() + ")");
      try {
        StartPagePrinter(h);
        int written;
        if (!WritePrinter(h, data, data.Length, out written)) throw new Exception("WritePrinter failed (error " + Marshal.GetLastWin32Error() + ")");
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
"@
$name = $env:HAJJAJ_PRINTER
if (-not $name) { $name = (Get-CimInstance Win32_Printer | Where-Object { $_.Default }).Name }
if (-not $name) { throw 'No printer selected and no default printer set' }
[HajjajRawPrinter]::Send($name, [IO.File]::ReadAllBytes($env:HAJJAJ_FILE))
`;

async function sendWindowsQueue(printer, data) {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hajjaj-print-'));
  const script = path.join(dir, 'raw-print.ps1');
  const file = path.join(dir, 'job.bin');
  try {
    await fs.promises.writeFile(script, WIN_RAW_PRINT, 'utf8');
    await fs.promises.writeFile(file, data);
    await new Promise((resolve, reject) => {
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], {
        env: { ...process.env, HAJJAJ_PRINTER: printer || '', HAJJAJ_FILE: file },
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let err = '';
      ps.stderr.on('data', (d) => { err += d; });
      ps.on('error', reject);
      ps.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split(/\r?\n/)[0] || `Printing failed (${code})`))));
    });
    return true;
  } finally {
    fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// Linux/macOS: CUPS raw queue. Windows: winspool raw job.
function sendCups(printer, data) {
  if (process.platform === 'win32') return sendWindowsQueue(printer, data);
  return new Promise((resolve, reject) => {
    const args = ['-o', 'raw'];
    if (printer) args.unshift('-d', printer);
    const lp = spawn('lp', args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    lp.stderr.on('data', (d) => { err += d; });
    lp.on('error', reject);
    lp.on('close', (code) => (code === 0 ? resolve(true) : reject(new Error(err.trim() || `lp exited with ${code}`))));
    lp.stdin.end(data);
  });
}

// Print an image on a normal (non ESC/POS) printer through Chromium's print path.
async function printImageSystem(imageBytes, deviceName) {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try {
    const html = `<!doctype html><html><body style="margin:0"><img style="width:100%" src="data:image/jpeg;base64,${imageBytes.toString('base64')}"></body></html>`;
    await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
    return await new Promise((resolve, reject) => {
      win.webContents.print({ silent: true, deviceName: deviceName || undefined, printBackground: true, margins: { marginType: 'none' } },
        (ok, reason) => (ok ? resolve(true) : reject(new Error(reason || 'Printing failed'))));
    });
  } finally {
    win.destroy();
  }
}

async function sendRaw(cfg, data) {
  switch (cfg.type) {
    case 'network': return sendNetwork(cfg.host, cfg.port, data);
    case 'cups': return sendCups(cfg.name, data);
    case 'serial': return serial.write(cfg.path, cfg.baud, data);
    case 'system': throw new Error('Raw printing needs an ESC/POS printer (network, CUPS or serial)');
    default: throw new Error('No receipt printer is configured in Hajjaj-Odoo-Desktop settings');
  }
}

async function printReceipt(cfg, imageBytes) {
  if (cfg.type === 'system') return printImageSystem(imageBytes, cfg.name);
  return sendRaw(cfg, escpos.receiptJob(imageBytes, { width: cfg.width, cut: cfg.cut }));
}

async function openCashbox(cfg, drawer) {
  return sendRaw(cfg, Buffer.concat([escpos.INIT, escpos.drawerKick(drawer && drawer.pin)]));
}

async function listSystemPrinters(webContents) {
  const printers = await webContents.getPrintersAsync();
  return printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault }));
}

module.exports = { printReceipt, openCashbox, sendRaw, listSystemPrinters };
