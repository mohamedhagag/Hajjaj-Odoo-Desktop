'use strict';
// Local HTTP service that answers the classic Odoo POS "IoT Box / PosBox"
// hardware proxy calls (/hw_proxy/*), so the POS can use the printer, cash
// drawer and scale configured in Hajjaj-Odoo-Desktop. In Odoo, set the POS IoT Box address
// to 127.0.0.1:<port>. Only listens on the loopback interface and only answers
// browser requests from the configured Odoo servers.
const http = require('http');

function createBridge({ port, allowedOrigins, handlers }) {
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const allowed = !origin || allowedOrigins().includes(origin);
    if (origin && allowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    if (!allowed) { res.writeHead(403).end(); return; }
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }

    const url = new URL(req.url, 'http://127.0.0.1');
    const route = url.pathname.replace(/^\/hw_proxy\//, '');
    if (!url.pathname.startsWith('/hw_proxy/')) { res.writeHead(404).end(); return; }

    if (route === 'hello') { res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ping'); return; }

    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 20 * 1024 * 1024) { res.writeHead(413).end(); return; }
    }
    let rpc = {};
    try { rpc = body ? JSON.parse(body) : {}; } catch { /* plain request */ }
    const params = rpc.params || {};

    let result;
    let error;
    try {
      result = await dispatch(route, params, handlers);
    } catch (e) {
      error = { code: 200, message: e.message, data: { message: e.message } };
      console.error('[bridge]', route, e.message);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(error ? { jsonrpc: '2.0', id: rpc.id ?? null, error } : { jsonrpc: '2.0', id: rpc.id ?? null, result }));
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

async function dispatch(route, params, h) {
  switch (route) {
    case 'handshake':
      return true;
    case 'status_json': {
      const s = await h.status();
      const st = (ok) => ({ status: ok ? 'connected' : 'disconnected', messages: [] });
      return {
        status: 'connected',
        drivers: { escpos: st(s.printer), scale: st(s.scale), scanner: st(s.scanner) },
        printer: st(s.printer), scale: st(s.scale), scanner: st(s.scanner),
      };
    }
    case 'default_printer_action': {
      const data = params.data || {};
      if (data.action === 'print_receipt' && data.receipt) return h.printReceipt(Buffer.from(data.receipt, 'base64'));
      if (data.action === 'cashbox') return h.openCashbox();
      return true;
    }
    case 'print_receipt':
      if (params.receipt) return h.printReceipt(Buffer.from(params.receipt, 'base64'));
      return true;
    case 'open_cashbox':
      return h.openCashbox();
    case 'scale_read': {
      const weight = await h.readScale();
      return { weight, unit: 'kg', info: 'ok' };
    }
    case 'scale_zero':
    case 'scale_tare':
    case 'scale_clear_tare':
    case 'log':
    case 'customer_facing_display':
    case 'take_control':
    case 'test_ownership':
      return true;
    default:
      return true;
  }
}

module.exports = { createBridge };
