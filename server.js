'use strict';

/**
 * Vendor Kitchen REST API + website.
 * Exported as a Vercel serverless function; also runs locally on port 4001.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const db = require('./db');

const PORT = Number(process.env.PORT) || 4001;
const PUBLIC_DIR = path.join(__dirname, 'public');
const VALID_STATUSES = ['Pending', 'Preparing', 'Ready'];
const BASE_URL = process.env.VERCEL_URL
  ? `https://${process.env.VERCEL_URL}`
  : `http://localhost:${PORT}`;

// Origins allowed to call the API from a browser. Extra ones can be supplied
// via a comma-separated ALLOWED_ORIGINS environment variable.
const allowedOrigins = new Set([
  'http://localhost:4002',
  'http://127.0.0.1:4002',
  'http://localhost:4001',
  'http://127.0.0.1:4001',
  // Developer 2's customer website (GitHub Pages)
  'https://ooluwajubelo-hub.github.io',
]);
for (const origin of (process.env.ALLOWED_ORIGINS || '').split(',')) {
  const trimmed = origin.trim();
  if (trimmed) allowedOrigins.add(trimmed);
}

// --- Supabase Auth (email/password + Google) -------------------------------
// Keys come from the environment: .env.local for local runs, Vercel project
// env vars in production. Only SUPABASE_* and VENDOR_* values are picked up
// from .env.local so the database choice (SQLite vs Postgres) is unchanged.
(function loadAuthEnv() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, '.env.local'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const key = match[1];
      if (!/^(SUPABASE_|VENDOR_)/.test(key) || process.env[key]) continue;
      let value = match[2].trim();
      if ((value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  } catch {
    // No .env.local — on Vercel the values are injected directly.
  }
})();

const SUPABASE_URL = process.env.SUPABASE_URL || '';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || '';
const VENDOR_EMAIL = (process.env.VENDOR_EMAIL || 'israelsimiloluwa70@gmail.com').toLowerCase();
const AUTH_CONFIGURED = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

// Validates a bearer token against Supabase's /auth/v1/user endpoint.
// Results are cached for 60s so polling pages don't hammer Supabase.
const tokenCache = new Map();

async function verifySupabaseToken(token) {
  const cached = tokenCache.get(token);
  if (cached && cached.expires > Date.now()) return cached.user;

  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY },
    });
  } catch {
    throw new HttpError(503, 'Could not verify your session right now');
  }

  if (res.status === 401 || res.status === 403) {
    tokenCache.delete(token);
    return null;
  }
  if (!res.ok) throw new HttpError(503, 'Could not verify your session right now');

  const user = await res.json();
  tokenCache.set(token, { user, expires: Date.now() + 60_000 });
  if (tokenCache.size > 500) tokenCache.clear();
  return user;
}

// Gate for the endpoints this website calls. When Supabase keys are absent
// the API stays open (development mode); once configured it fails closed.
async function requireVendorAuth(req) {
  if (!AUTH_CONFIGURED) return;

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new HttpError(401, 'Sign in required');

  const user = await verifySupabaseToken(token);
  if (!user) throw new HttpError(401, 'Session expired — sign in again');
  if (String(user.email || '').toLowerCase() !== VENDOR_EMAIL) {
    throw new HttpError(403, 'This account is not authorized for Vendor Kitchen');
  }
}

// Which external OAuth providers are enabled in Supabase (cached 5 min).
let googleProbe = { value: false, expires: 0 };
async function googleEnabled() {
  if (!AUTH_CONFIGURED) return false;
  if (googleProbe.expires > Date.now()) return googleProbe.value;
  let value = false;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/settings`, {
      headers: { apikey: SUPABASE_ANON_KEY },
    });
    if (res.ok) {
      const settings = await res.json();
      value = Boolean(settings.external && settings.external.google);
    }
  } catch {
    value = false;
  }
  googleProbe = { value, expires: Date.now() + 5 * 60_000 };
  return value;
}

// --- Helpers ---------------------------------------------------------------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins.has(origin)) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new HttpError(413, 'Request body is too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        reject(new HttpError(400, 'A JSON request body is required'));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Invalid JSON in request body'));
      }
    });
    req.on('error', reject);
  });
}

function toNumber(value, field, { min = -Infinity, integer = false } = {}) {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num)) {
    throw new HttpError(400, `"${field}" must be a number`);
  }
  if (integer && !Number.isInteger(num)) {
    throw new HttpError(400, `"${field}" must be a whole number`);
  }
  if (num < min) {
    throw new HttpError(400, `"${field}" must be at least ${min}`);
  }
  return num;
}

function toText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpError(400, `"${field}" is required and must be a non-empty string`);
  }
  return value.trim();
}

function toBool(value, fallback = true) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 'true') return true;
  if (value === 0 || value === 'false') return false;
  return fallback;
}

// Optional meal image: an http(s) URL, an absolute site path, or a data:image URI.
// Empty / missing values clear the image (stored as NULL).
function toImageUrl(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new HttpError(400, '"image_url" must be a string');
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > 2000) {
    throw new HttpError(400, '"image_url" must be 2000 characters or fewer');
  }
  if (!/^(https?:\/\/|\/|data:image\/)/i.test(trimmed)) {
    throw new HttpError(400, '"image_url" must be an http(s) URL, a site path, or a data:image URI');
  }
  return trimmed;
}

function parseId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) {
    throw new HttpError(400, 'Invalid order/item id');
  }
  return id;
}

// --- Static files (local development only) --------------------------------

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(pathname, res) {
  const routeFile = {
    '/': 'dashboard.html',
    '/menu': 'menu.html',
    '/orders': 'orders.html',
    '/analytics': 'analytics.html',
    '/settings': 'settings.html',
    '/login': 'login.html',
    '/reset-password': 'reset-password.html',
    // Customer ordering site (integrated from Developer 2)
    '/order': 'order/index.html',
    '/order/': 'order/index.html',
  }[pathname];
  const relative = routeFile || pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, relative);

  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    throw new HttpError(403, 'Forbidden');
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (err.code === 'ENOENT' || err.code === 'EISDIR') {
        sendJson(res, 404, { error: 'Page not found' });
      } else {
        sendJson(res, 500, { error: 'Could not read file' });
      }
      return;
    }
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream',
    });
    res.end(data);
  });
}

// --- API documentation -----------------------------------------------------

const API_DOCS = {
  service: 'Vendor Kitchen REST API',
  baseUrl: BASE_URL,
  database: process.env.DATABASE_URL ? 'hosted Postgres' : 'local SQLite',
  allowedCorsOrigin: 'http://localhost:4002',
  auth: AUTH_CONFIGURED
    ? 'Endpoints marked "session required" need Authorization: Bearer <supabase access token> from the vendor sign-in.'
    : 'Auth is not configured yet (SUPABASE_URL / SUPABASE_ANON_KEY missing) — all endpoints are open.',
  endpoints: [
    { method: 'GET', path: '/api', description: 'This documentation.' },
    { method: 'GET', path: '/api/health', description: 'Health check.' },
    { method: 'GET', path: '/api/auth/config', description: 'Supabase Auth settings for the browser (public).' },
    { method: 'GET', path: '/api/stats', auth: 'session required', description: 'Orders, revenue, menu counts, top items and 7-day trend.' },
    { method: 'GET', path: '/api/menu', description: 'List AVAILABLE menu items with images (for the customer app).' },
    { method: 'GET', path: '/api/menu/all', auth: 'session required', description: 'List ALL menu items (for the vendor manager).' },
    { method: 'GET', path: '/api/menu/:id', description: 'Get one menu item.' },
    { method: 'POST', path: '/api/menu', auth: 'session required', body: '{ name, price, is_available?, image_url? }', description: 'Add a new meal (image_url optional).' },
    { method: 'PATCH', path: '/api/menu/:id', auth: 'session required', body: '{ name?, price?, is_available?, image_url? }', description: 'Edit a meal (empty image_url clears it).' },
    { method: 'DELETE', path: '/api/menu/:id', auth: 'session required', description: 'Remove a meal.' },
    { method: 'PATCH', path: '/api/menu/:id/available', auth: 'session required', body: '{ is_available: boolean }', description: 'Toggle a meal availability.' },
    { method: 'POST', path: '/api/orders', body: '{ customer_name, item_id, quantity? }', description: 'Create an order for an available meal; returns it with its id and status "Pending". 404 for unknown item_id, 400 for an unavailable meal.' },
    { method: 'GET', path: '/api/orders', auth: 'session required', description: 'List all orders (newest first).' },
    { method: 'GET', path: '/api/orders/:id', description: 'Get a single order.' },
    { method: 'PATCH', path: '/api/orders/:id/status', auth: 'session required', body: '{ status: "Pending" | "Preparing" | "Ready" }', description: 'Update an order status.' },
  ],
};

// --- Request handler -------------------------------------------------------

async function handler(req, res) {
  applyCors(req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method;

  try {
    // -------- API --------
    if (p === '/api' && method === 'GET') {
      sendJson(res, 200, API_DOCS);
      return;
    }

    if (p === '/api/health' && method === 'GET') {
      sendJson(res, 200, { ok: true, service: 'vendor-kitchen-api' });
      return;
    }

    // Public: tells the browser how to reach Supabase Auth. The anon key is
    // designed to be shipped to browsers; the vendor email is not a secret.
    if (p === '/api/auth/config' && method === 'GET') {
      sendJson(res, 200, {
        configured: AUTH_CONFIGURED,
        supabaseUrl: SUPABASE_URL || null,
        anonKey: SUPABASE_ANON_KEY || null,
        vendorEmail: VENDOR_EMAIL,
        googleEnabled: await googleEnabled(),
      });
      return;
    }

    if (p === '/api/stats' && method === 'GET') {
      await requireVendorAuth(req);
      sendJson(res, 200, await db.getStats());
      return;
    }

    // Menu ------------------------------------------------------------------
    if (p === '/api/menu' && method === 'GET') {
      sendJson(res, 200, await db.listAvailableMenu());
      return;
    }

    if (p === '/api/menu/all' && method === 'GET') {
      await requireVendorAuth(req);
      sendJson(res, 200, await db.listAllMenu());
      return;
    }

    if (p === '/api/menu' && method === 'POST') {
      await requireVendorAuth(req);
      const body = await readJson(req);
      const name = toText(body.name, 'name');
      const price = toNumber(body.price, 'price', { min: 0 });
      const is_available = toBool(body.is_available, true);
      const image_url = toImageUrl(body.image_url);
      sendJson(res, 201, await db.createMenuItem({ name, price, is_available, image_url }));
      return;
    }

    const availabilityMatch = p.match(/^\/api\/menu\/(\d+)\/available$/);
    if (availabilityMatch && method === 'PATCH') {
      await requireVendorAuth(req);
      const id = parseId(availabilityMatch[1]);
      if (!await db.getMenuItem(id)) throw new HttpError(404, 'Menu item not found');
      const body = await readJson(req);
      if (body.is_available === undefined) {
        throw new HttpError(400, '"is_available" is required (boolean)');
      }
      sendJson(res, 200, await db.setMenuAvailability(id, Boolean(body.is_available)));
      return;
    }

    const menuIdMatch = p.match(/^\/api\/menu\/(\d+)$/);
    if (menuIdMatch && method === 'GET') {
      const item = await db.getMenuItem(parseId(menuIdMatch[1]));
      if (!item) throw new HttpError(404, 'Menu item not found');
      sendJson(res, 200, item);
      return;
    }

    if (menuIdMatch && method === 'PATCH') {
      await requireVendorAuth(req);
      const id = parseId(menuIdMatch[1]);
      const current = await db.getMenuItem(id);
      if (!current) throw new HttpError(404, 'Menu item not found');
      const body = await readJson(req);
      const name = body.name !== undefined ? toText(body.name, 'name') : current.name;
      const price = body.price !== undefined ? toNumber(body.price, 'price', { min: 0 }) : current.price;
      const image_url = body.image_url !== undefined
        ? toImageUrl(body.image_url)
        : current.image_url;
      let updated = await db.updateMenuItem(id, { name, price, image_url });
      if (body.is_available !== undefined) {
        updated = await db.setMenuAvailability(id, toBool(body.is_available));
      }
      sendJson(res, 200, updated);
      return;
    }

    if (menuIdMatch && method === 'DELETE') {
      await requireVendorAuth(req);
      const id = parseId(menuIdMatch[1]);
      if (!await db.deleteMenuItem(id)) throw new HttpError(404, 'Menu item not found');
      sendJson(res, 200, { deleted: true, id });
      return;
    }

    // Orders ----------------------------------------------------------------
    if (p === '/api/orders' && method === 'POST') {
      const body = await readJson(req);
      const customer_name = toText(body.customer_name, 'customer_name');
      const item_id = toNumber(body.item_id, 'item_id', { min: 1, integer: true });
      const item = await db.getMenuItem(item_id);
      if (!item) {
        throw new HttpError(404, 'Menu item not found — choose a meal from the current menu');
      }
      if (item.is_available === false) {
        throw new HttpError(400, `"${item.name}" is not available for ordering`);
      }
      const item_name = body.item_name !== undefined
        ? toText(body.item_name, 'item_name')
        : item.name;
      if (!item_name) throw new HttpError(400, '"item_name" is required');

      let quantity = 1;
      if (body.quantity !== undefined) {
        quantity = toNumber(body.quantity, 'quantity', { min: 1, integer: true });
      }

      let total_price = item ? item.price * quantity : 0;
      if (body.total_price !== undefined) {
        total_price = toNumber(body.total_price, 'total_price', { min: 0 });
      }

      sendJson(res, 201, await db.createOrder({
        customer_name, item_id, item_name, quantity, total_price,
      }));
      return;
    }

    if (p === '/api/orders' && method === 'GET') {
      await requireVendorAuth(req);
      sendJson(res, 200, await db.listOrders());
      return;
    }

    const statusMatch = p.match(/^\/api\/orders\/(\d+)\/status$/);
    if (statusMatch && method === 'PATCH') {
      await requireVendorAuth(req);
      const id = parseId(statusMatch[1]);
      const body = await readJson(req);
      if (!VALID_STATUSES.includes(body.status)) {
        throw new HttpError(400, '"status" must be Pending, Preparing, or Ready');
      }
      const updated = await db.setOrderStatus(id, body.status);
      if (!updated) throw new HttpError(404, 'Order not found');
      sendJson(res, 200, updated);
      return;
    }

    const orderMatch = p.match(/^\/api\/orders\/(\d+)$/);
    if (orderMatch && method === 'GET') {
      const order = await db.getOrder(parseId(orderMatch[1]));
      if (!order) throw new HttpError(404, 'Order not found');
      sendJson(res, 200, order);
      return;
    }

    if (p.startsWith('/api/')) {
      sendJson(res, 404, { error: 'API endpoint not found' });
      return;
    }

    // -------- Vendor website (local only) --------
    if (method === 'GET' || method === 'HEAD') {
      serveStatic(p, res);
      return;
    }

    throw new HttpError(405, 'Method not allowed');
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error('[server]', err);
    if (!res.headersSent) {
      sendJson(res, status, {
        error: status === 500 ? 'Internal server error' : err.message,
      });
    }
  }
}

module.exports = handler;
module.exports.handler = handler;

// Run a normal HTTP server only when invoked directly (local development).
if (require.main === module) {
  const server = http.createServer(handler);
  server.listen(PORT, () => {
    console.log(`Vendor Kitchen running at http://localhost:${PORT}`);
    console.log('  Overview         -> http://localhost:4001/');
    console.log('  Menu Manager     -> http://localhost:4001/menu');
    console.log('  Kitchen Orders   -> http://localhost:4001/orders');
    console.log('  API docs         -> http://localhost:4001/api');
  });
}
