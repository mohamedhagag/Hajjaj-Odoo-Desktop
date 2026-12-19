'use strict';
// Preload for Odoo pages.
//  - window.hajjaj bridge (focus, view cache, hardware)
//  - web notifications bring the window back from the tray when clicked
//  - view definitions (get_views / load_views) are served from a local cache
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hajjaj', {
  focus: () => ipcRenderer.send('hajjaj:focus'),
  version: () => ipcRenderer.invoke('hajjaj:version'),
  viewCache: {
    get: (key) => ipcRenderer.invoke('viewcache:get', key),
    put: (key, result) => ipcRenderer.invoke('viewcache:put', key, result),
    clear: () => ipcRenderer.invoke('viewcache:clear'),
    warm: (info) => ipcRenderer.send('viewcache:warm', info),
  },
  hw: {
    status: () => ipcRenderer.invoke('hw:status'),
    printReceipt: (base64Image) => ipcRenderer.invoke('hw:print-receipt', base64Image),
    printRaw: (base64Data) => ipcRenderer.invoke('hw:print-raw', base64Data),
    openCashbox: () => ipcRenderer.invoke('hw:open-cashbox'),
    readScale: () => ipcRenderer.invoke('hw:read-scale'),
  },
});

// ---- Saved passwords on the Odoo login page --------------------------------
// Runs in the isolated world: it shares the DOM with the page, but page
// scripts never see the bridge or the saved passwords.
function setupLogin() {
  const pwEl = document.querySelector('form input[name="password"]');
  const form = pwEl && pwEl.form;
  const loginEl = form && form.querySelector('input[name="login"]');
  if (!loginEl || !/\/web\/login\/?$/.test(location.pathname)) return;

  const setValue = (el, v) => {
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  ipcRenderer.invoke('creds:list').then((logins) => {
    if (!logins || !logins.length) return;
    const dl = document.createElement('datalist');
    dl.id = 'hajjaj-saved-logins';
    for (const l of logins) { const o = document.createElement('option'); o.value = l; dl.append(o); }
    document.body.append(dl);
    loginEl.setAttribute('list', dl.id);

    const fill = async (login) => {
      const pw = await ipcRenderer.invoke('creds:get', login);
      if (pw == null) return;
      if (loginEl.value !== login) setValue(loginEl, login);
      setValue(pwEl, pw);
    };
    // After a failed attempt Odoo keeps the typed login: only fill if it is a saved one.
    const current = loginEl.value.trim();
    if (!current) fill(logins[0]);
    else if (logins.includes(current) && !pwEl.value) fill(current);
    loginEl.addEventListener('change', () => { if (logins.includes(loginEl.value)) fill(loginEl.value); });
  });

  form.addEventListener('submit', () => {
    const login = loginEl.value.trim();
    if (login && pwEl.value) ipcRenderer.send('creds:submitted', login, pwEl.value);
  });
}
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', setupLogin);
else setupLogin();

contextBridge.executeInMainWorld({
  func: () => {
    // ---- Notifications -> focus window on click --------------------------------
    const Native = window.Notification;
    if (Native && !Native.__hajjaj) {
      class HajjajNotification extends Native {
        constructor(title, options) {
          super(title, options);
          this.addEventListener('click', () => window.hajjaj && window.hajjaj.focus());
        }
      }
      HajjajNotification.__hajjaj = true;
      window.Notification = HajjajNotification;
    }

    // ---- No Web Push -------------------------------------------------------------
    // Electron has no push service, so pushManager.subscribe() always fails and
    // Odoo shows "Failed to enable push notifications". Without a pushManager
    // Odoo skips push and sends notifications from the page (above) instead.
    const SWR = window.ServiceWorkerRegistration;
    if (SWR && 'pushManager' in SWR.prototype) {
      Object.defineProperty(SWR.prototype, 'pushManager', { get: () => undefined, configurable: true });
    }

    // ---- View definition cache -------------------------------------------------
    const bridge = window.hajjaj && window.hajjaj.viewCache;
    if (!bridge || window.__hajjajViewCache) return;
    window.__hajjajViewCache = true;

    const CACHEABLE = /\/web\/dataset\/call_kw\/[^/]+\/(get_views|load_views)$/;
    // Calls that change views: drop the whole cache for this server.
    const INVALIDATES = [
      /\/web\/dataset\/call_kw\/(ir\.ui\.view|ir\.ui\.menu|ir\.model\.fields|ir\.model|ir\.actions\.[\w.]+)\/(write|create|unlink|copy)$/,
      /\/web\/dataset\/call_kw\/ir\.module\.module\/button_(immediate_)?(install|upgrade|uninstall)$/,
      /\/web\/dataset\/call_button\/ir\.module\.module\//,
      /^\/web_studio\//,
    ];
    const REVALIDATE_AFTER = 60 * 1000; // refresh in background when older than this

    // Version of the server code: the hashed asset bundle URL changes whenever
    // modules are installed or upgraded. No hash (debug=assets) -> no caching.
    let assetsVersion = null;
    function version() {
      if (assetsVersion) return assetsVersion;
      for (const el of document.querySelectorAll('script[src*="/web/assets/"], link[href*="/web/assets/"]')) {
        const m = /\/web\/assets\/([^/]+)\//.exec(el.getAttribute('src') || el.getAttribute('href'));
        if (m && /[0-9a-f]{7,}/i.test(m[1]) && m[1] !== 'debug') {
          assetsVersion = m[1];
          return assetsVersion;
        }
      }
      return null;
    }

    function pathOf(url) {
      try { return new URL(url, location.href).pathname; } catch { return ''; }
    }

    function cacheKey(url, body) {
      const v = version();
      if (!v || typeof body !== 'string') return null;
      try {
        const req = JSON.parse(body);
        return { key: JSON.stringify([v, pathOf(url), req.params]), id: req.id };
      } catch { return null; }
    }

    function checkInvalidation(url) {
      const p = pathOf(url);
      if (INVALIDATES.some((re) => re.test(p))) bridge.clear();
    }

    function storeResponse(key, text) {
      try {
        const res = JSON.parse(text);
        if (res && !res.error && res.result !== undefined) bridge.put(key, res.result);
      } catch { /* not JSON */ }
    }

    const responseText = (id, result) => JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result });

    // -- XMLHttpRequest (Odoo's rpc uses XHR) --
    const XHR = window.XMLHttpRequest;
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;
    const origSetHeader = XHR.prototype.setRequestHeader;

    function revalidate(url, body, headers, key) {
      const xhr = new XHR();
      origOpen.call(xhr, 'POST', url);
      for (const [k, v] of headers) origSetHeader.call(xhr, k, v);
      xhr.addEventListener('load', () => { if (xhr.status === 200) storeResponse(key, xhr.responseText); });
      origSend.call(xhr, body);
    }

    function fulfill(xhr, text, url) {
      const define = (name, value) => Object.defineProperty(xhr, name, { configurable: true, get: () => value });
      define('readyState', 4);
      define('status', 200);
      define('statusText', 'OK');
      define('responseURL', new URL(url, location.href).toString());
      define('responseText', text);
      define('response', xhr.responseType === 'json' ? JSON.parse(text) : text);
      xhr.getResponseHeader = (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : null);
      xhr.getAllResponseHeaders = () => 'content-type: application/json\r\n';
      for (const type of ['readystatechange', 'load', 'loadend']) {
        xhr.dispatchEvent(type === 'readystatechange' ? new Event(type) : new ProgressEvent(type, { loaded: text.length, total: text.length }));
      }
    }

    XHR.prototype.open = function (method, url, ...rest) {
      this.__hj = { method: String(method).toUpperCase(), url: String(url), headers: [] };
      return origOpen.call(this, method, url, ...rest);
    };
    XHR.prototype.setRequestHeader = function (k, v) {
      if (this.__hj) this.__hj.headers.push([k, v]);
      return origSetHeader.call(this, k, v);
    };
    XHR.prototype.send = function (body) {
      const info = this.__hj;
      if (!info || info.method !== 'POST') return origSend.call(this, body);
      checkInvalidation(info.url);
      if (!CACHEABLE.test(pathOf(info.url))) return origSend.call(this, body);
      const k = cacheKey(info.url, body);
      if (!k) return origSend.call(this, body);

      const xhr = this;
      bridge.get(k.key).then((hit) => {
        if (hit) {
          fulfill(xhr, responseText(k.id, hit.result), info.url);
          if (hit.age > REVALIDATE_AFTER) revalidate(info.url, body, info.headers, k.key);
        } else {
          xhr.addEventListener('load', () => { if (xhr.status === 200) storeResponse(k.key, xhr.responseText); });
          origSend.call(xhr, body);
        }
      }, () => origSend.call(xhr, body));
    };

    // -- fetch (in case a version or module uses it for these calls) --
    const origFetch = window.fetch;
    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      const body = init && init.body;
      if (method !== 'POST') return origFetch.call(this, input, init);
      checkInvalidation(url);
      const k = CACHEABLE.test(pathOf(url)) ? cacheKey(url, body) : null;
      if (!k) return origFetch.call(this, input, init);
      const hit = await bridge.get(k.key).catch(() => null);
      if (hit) {
        if (hit.age > REVALIDATE_AFTER) {
          origFetch(url, init).then((r) => r.ok && r.text().then((t) => storeResponse(k.key, t))).catch(() => {});
        }
        return new Response(responseText(k.id, hit.result), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      const res = await origFetch.call(this, input, init);
      if (res.ok) res.clone().text().then((t) => storeResponse(k.key, t)).catch(() => {});
      return res;
    };

    // ---- Background view preloading (see viewwarm.js) --------------------------
    // Once the web client is up and the page is idle, send the default window
    // action of every app in the menu. The main process decides whether to run.
    function sendApps() {
      const root = window.odoo && window.odoo.__WOWL_DEBUG__ && window.odoo.__WOWL_DEBUG__.root;
      const menu = root && root.env && root.env.services && root.env.services.menu;
      const v = version();
      if (!menu || !v || typeof menu.getApps !== 'function') return;
      const ids = [];
      for (const app of menu.getApps()) {
        if (app && app.actionModel === 'ir.actions.act_window' && app.actionID && !ids.includes(app.actionID)) ids.push(app.actionID);
      }
      if (ids.length) bridge.warm({ version: v, actions: ids, modern: location.pathname.startsWith('/odoo') });
    }
    if (window.top === window) {
      const later = () => setTimeout(() => (window.requestIdleCallback || setTimeout)(sendApps, { timeout: 10000 }), 15000);
      if (document.readyState === 'complete') later(); else window.addEventListener('load', later);
    }
  },
});
