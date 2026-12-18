'use strict';
// Aggressive HTTP caching for Odoo, done by rewriting response headers so
// Chromium's own disk cache (and V8 code cache) keeps static content.
// Business data (JSON-RPC /web/dataset/*, /json/*, /mail/*, /bus/*) is never touched.

const YEAR = 'public, max-age=31536000, immutable';
const STATIC = 'public, max-age=86400, stale-while-revalidate=2592000';
const IMAGE = 'private, max-age=3600, stale-while-revalidate=604800';

// A path segment that looks like a content hash (Odoo uses sha-like hex ids).
// Matches "<hash>", "<hash>-<hash>" and Odoo 14-15 "<attachment_id>-<hash>".
const HASH_SEGMENT = /\/(?:\d+-)?[0-9a-f]{7,64}(?:-[0-9a-f]+)?(?:\/|$)/i;

function policyFor(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const p = u.pathname;

  // JS/CSS bundles: /web/assets/<hash>/web.assets_web.min.js (Odoo 16+),
  // /web/assets/<id>-<hash>/... (Odoo 14-15). Hashed => immutable.
  if (p.startsWith('/web/assets/')) return HASH_SEGMENT.test(p) ? YEAR : STATIC;

  // Hashed web client resources (menus, translations, bundle helpers).
  if (/^\/web\/webclient\/(load_menus|translations|qweb|bundle)\//.test(p) && HASH_SEGMENT.test(p)) return YEAR;

  // Module static files: /<module>/static/... (icons, fonts, images, libs).
  if (/^\/[a-z0-9_]+\/static\//i.test(p)) return STATIC;

  // Record images / avatars. With ?unique=<write_date> the URL changes when
  // the record image changes, so it can be cached for a long time.
  if (p.startsWith('/web/image') || /^\/(web\/partner_image|mail\/avatar|discuss\/channel\/\d+\/avatar_128)/.test(p)) {
    return u.searchParams.has('unique') ? YEAR : IMAGE;
  }

  // Web fonts served from elsewhere on the server.
  if (/\.(woff2?|ttf|otf|eot)$/i.test(p)) return YEAR;

  return null;
}

function deleteHeader(headers, name) {
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === name) delete headers[k];
  }
}

function hasHeader(headers, name) {
  return Object.keys(headers).some((k) => k.toLowerCase() === name);
}

/**
 * Install header rewriting on a session for one Odoo origin.
 * Returns a function that removes the hook.
 */
function install(ses, origin, isEnabled) {
  const filter = { urls: [`${origin}/*`] };
  ses.webRequest.onHeadersReceived(filter, (details, callback) => {
    if (!isEnabled() || details.method !== 'GET' || details.statusCode !== 200) {
      return callback({});
    }
    const policy = policyFor(details.url);
    const headers = details.responseHeaders || {};
    // Never cache anything that sets a cookie (could be session related).
    if (!policy || hasHeader(headers, 'set-cookie')) return callback({});

    deleteHeader(headers, 'cache-control');
    deleteHeader(headers, 'pragma');
    deleteHeader(headers, 'expires');
    headers['Cache-Control'] = [policy];
    callback({ responseHeaders: headers });
  });
  return () => ses.webRequest.onHeadersReceived(filter, null);
}

module.exports = { install, policyFor };
