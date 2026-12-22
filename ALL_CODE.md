
===== package.json =====

{
  "name": "vendor-kitchen-api",
  "version": "1.0.0",
  "private": true,
  "description": "Vendor Kitchen website, SQLite database and REST API on port 4001",
  "main": "server.js",
  "scripts": {
    "start": "node --disable-warning=ExperimentalWarning server.js",
    "dev": "node --disable-warning=ExperimentalWarning --watch server.js"
  },
  "engines": {
    "node": ">=22.5.0"
  },
  "dependencies": {
    "pg": "^8.13.3"
  }
}


===== vercel.json =====

{
  "framework": null,
  "rewrites": [
    { "source": "/", "destination": "/dashboard.html" },
    { "source": "/api", "destination": "/api/index.js" },
    { "source": "/api/(.*)", "destination": "/api/index.js" },
    { "source": "/menu", "destination": "/menu.html" },
    { "source": "/orders", "destination": "/orders.html" },
    { "source": "/analytics", "destination": "/analytics.html" },
    { "source": "/settings", "destination": "/settings.html" }
  ]
}


===== server.js =====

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
]);
for (const origin of (process.env.ALLOWED_ORIGINS || '').split(',')) {
  const trimmed = origin.trim();
  if (trimmed) allowedOrigins.add(trimmed);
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
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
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
  endpoints: [
    { method: 'GET', path: '/api', description: 'This documentation.' },
    { method: 'GET', path: '/api/health', description: 'Health check.' },
    { method: 'GET', path: '/api/stats', description: 'Orders, revenue, menu counts, top items and 7-day trend.' },
    { method: 'GET', path: '/api/menu', description: 'List AVAILABLE menu items (for the customer app).' },
    { method: 'GET', path: '/api/menu/all', description: 'List ALL menu items (for the vendor manager).' },
    { method: 'GET', path: '/api/menu/:id', description: 'Get one menu item.' },
    { method: 'POST', path: '/api/menu', body: '{ name, price, is_available? }', description: 'Add a new meal.' },
    { method: 'PATCH', path: '/api/menu/:id', body: '{ name?, price?, is_available? }', description: 'Edit a meal.' },
    { method: 'DELETE', path: '/api/menu/:id', description: 'Remove a meal.' },
    { method: 'PATCH', path: '/api/menu/:id/available', body: '{ is_available: boolean }', description: 'Toggle a meal availability.' },
    { method: 'POST', path: '/api/orders', body: '{ customer_name, item_id, item_name, quantity?, total_price? }', description: 'Create an order; returns it with its id and status "Pending".' },
    { method: 'GET', path: '/api/orders', description: 'List all orders (newest first).' },
    { method: 'GET', path: '/api/orders/:id', description: 'Get a single order.' },
    { method: 'PATCH', path: '/api/orders/:id/status', body: '{ status: "Pending" | "Preparing" | "Ready" }', description: 'Update an order status.' },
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

    if (p === '/api/stats' && method === 'GET') {
      sendJson(res, 200, await db.getStats());
      return;
    }

    // Menu ------------------------------------------------------------------
    if (p === '/api/menu' && method === 'GET') {
      sendJson(res, 200, await db.listAvailableMenu());
      return;
    }

    if (p === '/api/menu/all' && method === 'GET') {
      sendJson(res, 200, await db.listAllMenu());
      return;
    }

    if (p === '/api/menu' && method === 'POST') {
      const body = await readJson(req);
      const name = toText(body.name, 'name');
      const price = toNumber(body.price, 'price', { min: 0 });
      const is_available = toBool(body.is_available, true);
      sendJson(res, 201, await db.createMenuItem({ name, price, is_available }));
      return;
    }

    const availabilityMatch = p.match(/^\/api\/menu\/(\d+)\/available$/);
    if (availabilityMatch && method === 'PATCH') {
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
      const id = parseId(menuIdMatch[1]);
      const current = await db.getMenuItem(id);
      if (!current) throw new HttpError(404, 'Menu item not found');
      const body = await readJson(req);
      const name = body.name !== undefined ? toText(body.name, 'name') : current.name;
      const price = body.price !== undefined ? toNumber(body.price, 'price', { min: 0 }) : current.price;
      let updated = await db.updateMenuItem(id, { name, price });
      if (body.is_available !== undefined) {
        updated = await db.setMenuAvailability(id, toBool(body.is_available));
      }
      sendJson(res, 200, updated);
      return;
    }

    if (menuIdMatch && method === 'DELETE') {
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
      const item_name = body.item_name !== undefined
        ? toText(body.item_name, 'item_name')
        : item?.name;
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
      sendJson(res, 200, await db.listOrders());
      return;
    }

    const statusMatch = p.match(/^\/api\/orders\/(\d+)\/status$/);
    if (statusMatch && method === 'PATCH') {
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


===== db.js =====

'use strict';

/**
 * Database selector.
 * - Locally (no DATABASE_URL): built-in SQLite at data/vendor.db.
 * - On Vercel (Neon DATABASE_URL): hosted Postgres.
 * Both adapters expose the same async interface.
 */

const hasHostedDb = Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL);
module.exports = hasHostedDb ? require('./db-postgres') : require('./db-sqlite');


===== db-sqlite.js =====

'use strict';

/**
 * Database layer for the Vendor Kitchen app.
 * Uses the built-in `node:sqlite` module (Node 22.5+), so there are no
 * third-party dependencies to install. The SQLite file lives in ./data.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'vendor.db'));
db.exec('PRAGMA journal_mode = WAL;');

db.exec(`
  CREATE TABLE IF NOT EXISTS menu_items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT    NOT NULL,
    price        REAL    NOT NULL CHECK (price >= 0),
    is_available INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1))
  );

  CREATE TABLE IF NOT EXISTS orders (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_name TEXT    NOT NULL,
    item_id       INTEGER NOT NULL,
    item_name     TEXT    NOT NULL,
    quantity      INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
    total_price   REAL    NOT NULL DEFAULT 0 CHECK (total_price >= 0),
    status        TEXT    NOT NULL DEFAULT 'Pending'
                    CHECK (status IN ('Pending', 'Preparing', 'Ready')),
    created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
`);

// Give Developer 2 something to show in the customer app on first run.
const menuCount = db.prepare('SELECT COUNT(*) AS n FROM menu_items').get().n;
if (menuCount === 0) {
  const insert = db.prepare(
    'INSERT INTO menu_items (name, price, is_available) VALUES (?, ?, 1)'
  );
  for (const [name, price] of [
    ['Margherita Pizza', 12.5],
    ['Spaghetti Carbonara', 14],
    ['Caesar Salad', 8],
    ['Chocolate Cake', 6.5],
    ['Iced Lemonade', 3],
  ]) {
    insert.run(name, price);
  }
}

// --- Row mappers -----------------------------------------------------------

function menuRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    price: Number(row.price),
    is_available: Boolean(row.is_available),
  };
}

function orderRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    customer_name: row.customer_name,
    item_id: Number(row.item_id),
    item_name: row.item_name,
    quantity: Number(row.quantity),
    total_price: Number(row.total_price),
    status: row.status,
    created_at: row.created_at,
  };
}

// --- Prepared statements ---------------------------------------------------

const statements = {
  allAvailable: db.prepare(
    'SELECT * FROM menu_items WHERE is_available = 1 ORDER BY id ASC'
  ),
  allMenu: db.prepare('SELECT * FROM menu_items ORDER BY id ASC'),
  menuById: db.prepare('SELECT * FROM menu_items WHERE id = ?'),
  insertMenu: db.prepare(
    'INSERT INTO menu_items (name, price, is_available) VALUES (?, ?, ?)'
  ),
  setAvailability: db.prepare(
    'UPDATE menu_items SET is_available = ? WHERE id = ?'
  ),
  updateMenu: db.prepare('UPDATE menu_items SET name = ?, price = ? WHERE id = ?'),
  deleteMenu: db.prepare('DELETE FROM menu_items WHERE id = ?'),

  allOrders: db.prepare('SELECT * FROM orders ORDER BY id DESC'),
  orderById: db.prepare('SELECT * FROM orders WHERE id = ?'),
  insertOrder: db.prepare(`
    INSERT INTO orders (customer_name, item_id, item_name, quantity, total_price, status)
    VALUES (?, ?, ?, ?, ?, 'Pending')
  `),
  setStatus: db.prepare('UPDATE orders SET status = ? WHERE id = ?'),

  statsTotals: db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'Pending'   THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'Preparing' THEN 1 ELSE 0 END) AS preparing,
      SUM(CASE WHEN status = 'Ready'     THEN 1 ELSE 0 END) AS ready
    FROM orders
  `),
  statsRevenue: db.prepare('SELECT COALESCE(SUM(total_price), 0) AS value FROM orders'),
  statsToday: db.prepare(`
    SELECT COUNT(*) AS orders, COALESCE(SUM(total_price), 0) AS revenue
    FROM orders WHERE date(created_at) = date('now')
  `),
  statsMenu: db.prepare(`
    SELECT COUNT(*) AS total, COALESCE(SUM(is_available), 0) AS available
    FROM menu_items
  `),
  topItems: db.prepare(`
    SELECT item_id, item_name, COUNT(*) AS orders, SUM(total_price) AS revenue
    FROM orders GROUP BY item_id, item_name ORDER BY revenue DESC LIMIT 5
  `),
  dailyOrders: db.prepare(`
    SELECT date(created_at) AS day, COUNT(*) AS orders,
      COALESCE(SUM(total_price), 0) AS revenue
    FROM orders GROUP BY day ORDER BY day DESC LIMIT 7
  `),
};

// --- Menu operations -------------------------------------------------------

function listAvailableMenu() {
  return statements.allAvailable.all().map(menuRow);
}

function listAllMenu() {
  return statements.allMenu.all().map(menuRow);
}

function getMenuItem(id) {
  return menuRow(statements.menuById.get(id));
}

function createMenuItem({ name, price, is_available }) {
  const result = statements.insertMenu.run(name, price, is_available ? 1 : 0);
  return getMenuItem(Number(result.lastInsertRowid));
}

function setMenuAvailability(id, isAvailable) {
  const result = statements.setAvailability.run(isAvailable ? 1 : 0, id);
  return result.changes > 0 ? getMenuItem(id) : null;
}

function updateMenuItem(id, { name, price }) {
  const result = statements.updateMenu.run(name, price, id);
  return result.changes > 0 ? getMenuItem(id) : null;
}

function deleteMenuItem(id) {
  return statements.deleteMenu.run(id).changes > 0;
}

// --- Order operations ------------------------------------------------------

function listOrders() {
  return statements.allOrders.all().map(orderRow);
}

function getOrder(id) {
  return orderRow(statements.orderById.get(id));
}

function createOrder({ customer_name, item_id, item_name, quantity, total_price }) {
  const result = statements.insertOrder.run(
    customer_name,
    item_id,
    item_name,
    quantity,
    total_price
  );
  return getOrder(Number(result.lastInsertRowid));
}

function setOrderStatus(id, status) {
  const result = statements.setStatus.run(status, id);
  return result.changes > 0 ? getOrder(id) : null;
}

function getStats() {
  const totals = statements.statsTotals.get();
  const today = statements.statsToday.get();
  const menu = statements.statsMenu.get();
  const revenue = Number(statements.statsRevenue.get().value || 0);
  const total = Number(totals.total || 0);
  const round = (n) => Math.round(Number(n || 0) * 100) / 100;

  return {
    orders: {
      total,
      pending: Number(totals.pending || 0),
      preparing: Number(totals.preparing || 0),
      ready: Number(totals.ready || 0),
      today: Number(today.orders || 0),
    },
    revenue: {
      total: round(revenue),
      today: round(today.revenue),
      average: total ? round(revenue / total) : 0,
    },
    menu: {
      total: Number(menu.total || 0),
      available: Number(menu.available || 0),
      hidden: Number(menu.total || 0) - Number(menu.available || 0),
    },
    topItems: statements.topItems.all().map((row) => ({
      item_id: Number(row.item_id),
      item_name: row.item_name,
      orders: Number(row.orders),
      revenue: round(row.revenue),
    })),
    daily: statements.dailyOrders.all().map((row) => ({
      day: row.day,
      orders: Number(row.orders),
      revenue: round(row.revenue),
    })),
  };
}

// Async interface so local SQLite and hosted Postgres are interchangeable.
const operations = {
  listAvailableMenu,
  listAllMenu,
  getMenuItem,
  createMenuItem,
  setMenuAvailability,
  updateMenuItem,
  deleteMenuItem,
  listOrders,
  getOrder,
  createOrder,
  setOrderStatus,
  getStats,
};

module.exports = Object.fromEntries(
  Object.entries(operations).map(([name, fn]) => [name, async (...args) => fn(...args)])
);


===== db-postgres.js =====

'use strict';

/**
 * Hosted database adapter for Vercel (Neon Postgres).
 * Same async interface as db-sqlite.js. Tables and sample menu are created
 * automatically on the first invocation of a warm function instance.
 */

const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is required for the Postgres adapter');
}

const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  max: 5,
});

let initPromise = null;

function toSqlTime(value) {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 19).replace('T', ' ');
  return new Date(value).toISOString().slice(0, 19).replace('T', ' ');
}

function menuRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    price: Number(row.price),
    is_available: Boolean(row.is_available),
  };
}

function orderRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    customer_name: row.customer_name,
    item_id: Number(row.item_id),
    item_name: row.item_name,
    quantity: Number(row.quantity),
    total_price: Number(row.total_price),
    status: row.status,
    created_at: toSqlTime(row.created_at),
  };
}

const SEED = [
  ['Margherita Pizza', 12.5],
  ['Spaghetti Carbonara', 14],
  ['Caesar Salad', 8],
  ['Chocolate Cake', 6.5],
  ['Iced Lemonade', 3],
];

function ensureInit() {
  if (!initPromise) {
    initPromise = (async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Serialize first-run setup across simultaneous function instances.
        await client.query('SELECT pg_advisory_xact_lock(987654321)');
        await client.query(`
          CREATE TABLE IF NOT EXISTS menu_items (
            id           SERIAL PRIMARY KEY,
            name         TEXT NOT NULL,
            price        NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
            is_available BOOLEAN NOT NULL DEFAULT TRUE
          );
          CREATE TABLE IF NOT EXISTS orders (
            id            SERIAL PRIMARY KEY,
            customer_name TEXT NOT NULL,
            item_id       INTEGER NOT NULL,
            item_name     TEXT NOT NULL,
            quantity      INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
            total_price   NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (total_price >= 0),
            status        TEXT NOT NULL DEFAULT 'Pending'
                            CHECK (status IN ('Pending', 'Preparing', 'Ready')),
            created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
        `);
        const { rows } = await client.query('SELECT COUNT(*)::int AS n FROM menu_items');
        if (rows[0].n === 0) {
          for (const [name, price] of SEED) {
            await client.query(
              'INSERT INTO menu_items (name, price, is_available) VALUES ($1, $2, TRUE)',
              [name, price]
            );
          }
        }
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

// --- Menu -------------------------------------------------------------------

async function listAvailableMenu() {
  await ensureInit();
  const { rows } = await pool.query(
    'SELECT * FROM menu_items WHERE is_available = TRUE ORDER BY id ASC'
  );
  return rows.map(menuRow);
}

async function listAllMenu() {
  await ensureInit();
  const { rows } = await pool.query('SELECT * FROM menu_items ORDER BY id ASC');
  return rows.map(menuRow);
}

async function getMenuItem(id) {
  await ensureInit();
  const { rows } = await pool.query('SELECT * FROM menu_items WHERE id = $1', [id]);
  return menuRow(rows[0]);
}

async function createMenuItem({ name, price, is_available }) {
  await ensureInit();
  const { rows } = await pool.query(
    'INSERT INTO menu_items (name, price, is_available) VALUES ($1, $2, $3) RETURNING *',
    [name, price, Boolean(is_available)]
  );
  return menuRow(rows[0]);
}

async function setMenuAvailability(id, isAvailable) {
  await ensureInit();
  const { rows } = await pool.query(
    'UPDATE menu_items SET is_available = $1 WHERE id = $2 RETURNING *',
    [Boolean(isAvailable), id]
  );
  return menuRow(rows[0]);
}

async function updateMenuItem(id, { name, price }) {
  await ensureInit();
  const { rows } = await pool.query(
    'UPDATE menu_items SET name = $1, price = $2 WHERE id = $3 RETURNING *',
    [name, price, id]
  );
  return menuRow(rows[0]);
}

async function deleteMenuItem(id) {
  await ensureInit();
  const result = await pool.query('DELETE FROM menu_items WHERE id = $1', [id]);
  return result.rowCount > 0;
}

// --- Orders -----------------------------------------------------------------

async function listOrders() {
  await ensureInit();
  const { rows } = await pool.query('SELECT * FROM orders ORDER BY id DESC');
  return rows.map(orderRow);
}

async function getOrder(id) {
  await ensureInit();
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [id]);
  return orderRow(rows[0]);
}

async function createOrder({ customer_name, item_id, item_name, quantity, total_price }) {
  await ensureInit();
  const { rows } = await pool.query(`
    INSERT INTO orders (customer_name, item_id, item_name, quantity, total_price, status)
    VALUES ($1, $2, $3, $4, $5, 'Pending') RETURNING *
  `, [customer_name, item_id, item_name, quantity, total_price]);
  return orderRow(rows[0]);
}

async function setOrderStatus(id, status) {
  await ensureInit();
  const { rows } = await pool.query(
    'UPDATE orders SET status = $1 WHERE id = $2 RETURNING *',
    [status, id]
  );
  return orderRow(rows[0]);
}

// --- Stats ------------------------------------------------------------------

async function getStats() {
  await ensureInit();
  const [totals, today, menu, revenue, topItems, daily] = await Promise.all([
    pool.query(`
      SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE status = 'Pending')::int AS pending,
        COUNT(*) FILTER (WHERE status = 'Preparing')::int AS preparing,
        COUNT(*) FILTER (WHERE status = 'Ready')::int AS ready
      FROM orders
    `),
    pool.query(`
      SELECT COUNT(*)::int AS orders, COALESCE(SUM(total_price), 0) AS revenue
      FROM orders WHERE date(created_at) = CURRENT_DATE
    `),
    pool.query(`
      SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE is_available)::int AS available
      FROM menu_items
    `),
    pool.query('SELECT COALESCE(SUM(total_price), 0) AS value FROM orders'),
    pool.query(`
      SELECT item_id::int AS item_id, item_name, COUNT(*)::int AS orders,
        SUM(total_price) AS revenue
      FROM orders GROUP BY item_id, item_name ORDER BY revenue DESC LIMIT 5
    `),
    pool.query(`
      SELECT to_char(date(created_at), 'YYYY-MM-DD') AS day,
        COUNT(*)::int AS orders, COALESCE(SUM(total_price), 0) AS revenue
      FROM orders GROUP BY day ORDER BY day DESC LIMIT 7
    `),
  ]);

  const round = (n) => Math.round(Number(n || 0) * 100) / 100;
  const t = totals.rows[0];
  const td = today.rows[0];
  const m = menu.rows[0];
  const total = Number(t.total || 0);
  const rev = Number(revenue.rows[0].value || 0);

  return {
    orders: {
      total,
      pending: Number(t.pending || 0),
      preparing: Number(t.preparing || 0),
      ready: Number(t.ready || 0),
      today: Number(td.orders || 0),
    },
    revenue: {
      total: round(rev),
      today: round(td.revenue),
      average: total ? round(rev / total) : 0,
    },
    menu: {
      total: Number(m.total || 0),
      available: Number(m.available || 0),
      hidden: Number(m.total || 0) - Number(m.available || 0),
    },
    topItems: topItems.rows.map((row) => ({
      item_id: Number(row.item_id),
      item_name: row.item_name,
      orders: Number(row.orders),
      revenue: round(row.revenue),
    })),
    daily: daily.rows.map((row) => ({
      day: row.day,
      orders: Number(row.orders),
      revenue: round(row.revenue),
    })),
  };
}

module.exports = {
  listAvailableMenu,
  listAllMenu,
  getMenuItem,
  createMenuItem,
  setMenuAvailability,
  updateMenuItem,
  deleteMenuItem,
  listOrders,
  getOrder,
  createOrder,
  setOrderStatus,
  getStats,
};


===== api/index.js =====

'use strict';

/** Vercel serverless entry point for all /api requests. */
module.exports = require('../server');


===== public/styles.css =====

/* ============================================================
   Vendor Kitchen — professional UI system (v3)
   ============================================================ */

:root {
  color-scheme: light;
  --bg: #f6f2ec;
  --surface: #ffffff;
  --surface-2: #fbf8f4;
  --surface-3: #f2ece5;
  --ink: #2b2521;
  --ink-2: #5b514a;
  --muted: #938980;
  --line: #eae2d9;
  --line-strong: #d8cec3;
  --accent: #c4501a;
  --accent-dark: #a83f13;
  --accent-soft: #fdf0e8;
  --green: #2f7d5d;
  --green-soft: #e7f4ed;
  --blue: #3b6ea5;
  --blue-soft: #e8f0f8;
  --amber: #b7781f;
  --amber-soft: #fbf1df;
  --red: #b93b2b;
  --red-soft: #fbeceb;
  --sidebar: #2b2521;
  --sidebar-ink: #ffffff;
  --sidebar-muted: #a89e95;
  --shadow-sm: 0 1px 3px rgba(43, 37, 33, .06);
  --shadow: 0 6px 24px rgba(43, 37, 33, .07);
  --shadow-lg: 0 22px 50px rgba(43, 37, 33, .16);
  --radius: 16px;
  --radius-sm: 10px;
}

[data-theme="dark"] {
  color-scheme: dark;
  --bg: #171412;
  --surface: #211d1a;
  --surface-2: #28231f;
  --surface-3: #322c27;
  --ink: #f5efe8;
  --ink-2: #c9bfb5;
  --muted: #9a8f85;
  --line: #3a332d;
  --line-strong: #4d443a;
  --accent: #f0783d;
  --accent-dark: #d85f27;
  --accent-soft: #3a2418;
  --green: #5fd0a0;
  --green-soft: #1d3328;
  --blue: #7db2ea;
  --blue-soft: #1c2b3b;
  --amber: #f0bd69;
  --amber-soft: #3a2e19;
  --red: #f08b7d;
  --red-soft: #3b201d;
  --sidebar: #12100e;
  --shadow-sm: 0 1px 3px rgba(0, 0, 0, .3);
  --shadow: 0 6px 24px rgba(0, 0, 0, .28);
  --shadow-lg: 0 22px 50px rgba(0, 0, 0, .45);
}

/* Keep contrast strong on the brighter dark-mode accent */
[data-theme="dark"] .btn-primary,
[data-theme="dark"] .nav a.active { color: #1a1008; }

* { box-sizing: border-box; }
[hidden] { display: none !important; }

body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 14px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
body.modal-open { overflow: hidden; }
a { color: inherit; }
h1, h2, h3, h4, p { margin-top: 0; }

/* ---------- Shell & sidebar ---------- */
.app-shell { display: flex; min-height: 100vh; }

.sidebar {
  width: 252px; flex: 0 0 252px;
  background: var(--sidebar); color: var(--sidebar-ink);
  padding: 26px 17px 20px;
  display: flex; flex-direction: column;
  position: sticky; top: 0; height: 100vh;
  z-index: 70;
}
.brand { display: flex; align-items: center; gap: 12px; padding: 2px 8px 30px; }
.brand-mark {
  width: 44px; height: 44px; flex: 0 0 44px;
  border-radius: 13px; background: linear-gradient(145deg, #f4a261, #c4501a);
  display: grid; place-items: center; font-size: 23px;
  box-shadow: 0 8px 20px rgba(196, 80, 26, .32);
}
.brand-name { font-size: 16px; font-weight: 760; letter-spacing: -.4px; line-height: 1.2; }
.brand-sub { font-size: 10px; color: var(--sidebar-muted); text-transform: uppercase; letter-spacing: .12em; margin-top: 3px; }
.nav-label { font-size: 10px; text-transform: uppercase; letter-spacing: .14em; color: var(--sidebar-muted); font-weight: 800; margin: 0 12px 10px; }
.nav { display: flex; flex-direction: column; gap: 4px; }
.nav a {
  display: flex; align-items: center; gap: 11px;
  padding: 11px 12px; border-radius: 11px;
  color: #cfc6bd; text-decoration: none;
  font-size: 13.5px; font-weight: 650;
  transition: background .16s, color .16s, transform .16s;
}
.nav a .icon { font-size: 17px; width: 21px; text-align: center; }
.nav a:hover { background: rgba(255, 255, 255, .07); color: #fff; transform: translateX(2px); }
.nav a.active { background: var(--accent); color: #fff; box-shadow: 0 8px 18px rgba(196, 80, 26, .28); }
.nav a.active:hover { transform: none; }

.sidebar-foot {
  margin-top: auto; padding: 14px;
  border-radius: 13px; background: rgba(255, 255, 255, .055);
  border: 1px solid rgba(255, 255, 255, .06);
}
.status-line { display: flex; align-items: center; gap: 9px; font-size: 12px; font-weight: 650; }
.pulse {
  width: 8px; height: 8px; border-radius: 50%; background: #5dd39e;
  box-shadow: 0 0 0 4px rgba(93, 211, 158, .14);
  animation: pulse 2.4s infinite; flex: 0 0 auto;
}
.pulse.paused { background: #7c736b; box-shadow: none; animation: none; }
.clock { font-size: 22px; font-weight: 760; letter-spacing: -.6px; margin-top: 8px; font-variant-numeric: tabular-nums; }
.foot-note { font-size: 10px; color: var(--sidebar-muted); margin-top: 2px; }

.main { flex: 1; min-width: 0; }
.content { max-width: 1180px; margin: 0 auto; padding: 36px 40px 76px; }
.topbar-mobile, .sidebar-backdrop, .mobile-toggle { display: none; }

/* ---------- Page heading ---------- */
.page-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; margin-bottom: 26px; flex-wrap: wrap; }
.eyebrow { font-size: 10.5px; font-weight: 800; text-transform: uppercase; letter-spacing: .16em; color: var(--accent); margin-bottom: 7px; }
.page-head h1 { margin: 0; font-size: 31px; font-weight: 760; letter-spacing: -1.1px; line-height: 1.15; }
.subtitle { margin: 9px 0 0; color: var(--muted); font-size: 13.5px; }
.chip {
  display: inline-flex; align-items: center; gap: 9px;
  background: var(--surface); border: 1px solid var(--line);
  border-radius: 999px; padding: 9px 15px;
  font-size: 12px; font-weight: 700; color: var(--ink-2);
  box-shadow: var(--shadow-sm); white-space: nowrap;
}
.head-actions { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }

/* ---------- Cards & grids ---------- */
.card {
  background: var(--surface); border: 1px solid var(--line);
  border-radius: var(--radius); box-shadow: var(--shadow);
  padding: 24px 26px; margin-bottom: 22px;
  animation: rise .38s ease both;
}
.card:nth-of-type(2) { animation-delay: .06s; }
.card:nth-of-type(3) { animation-delay: .12s; }
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 18px; flex-wrap: wrap; }
.card h2, .card h3 { margin: 0 0 4px; font-size: 16.5px; font-weight: 730; letter-spacing: -.35px; }
.card h3 { font-size: 14.5px; }
.hint { margin: 0; color: var(--muted); font-size: 12.5px; }
.section-title { font-size: 11px; text-transform: uppercase; letter-spacing: .13em; color: var(--muted); font-weight: 800; margin: 0 0 12px; }
.grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px; }
.grid-3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 22px; }
.grid-2 .card, .grid-3 .card { margin-bottom: 0; }
.link-arrow { color: var(--accent); font-size: 12px; font-weight: 700; text-decoration: none; }
.link-arrow:hover { text-decoration: underline; }

/* ---------- Stats ---------- */
.stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; margin-bottom: 22px; }
.stat {
  position: relative; overflow: hidden;
  background: var(--surface); border: 1px solid var(--line);
  border-radius: var(--radius); box-shadow: var(--shadow);
  padding: 18px 20px; animation: rise .38s ease both;
}
.stat:nth-child(2) { animation-delay: .05s; }
.stat:nth-child(3) { animation-delay: .1s; }
.stat:nth-child(4) { animation-delay: .15s; }
.stat::after {
  content: ""; position: absolute; right: -26px; top: -30px;
  width: 104px; height: 104px; border-radius: 50%;
  background: var(--tint, var(--surface-3)); opacity: .55;
}
.stat .icon {
  width: 34px; height: 34px; border-radius: 10px;
  display: grid; place-items: center; background: var(--tint, var(--surface-3));
  font-size: 17px; margin-bottom: 12px; position: relative; z-index: 1;
}
.stat .value { font-size: 28px; font-weight: 800; letter-spacing: -1.2px; line-height: 1; font-variant-numeric: tabular-nums; }
.stat .label { margin-top: 6px; font-size: 12px; color: var(--muted); font-weight: 650; }
.stat .delta { margin-top: 8px; font-size: 11px; font-weight: 700; color: var(--ink-2); }
.stat.pending { --tint: var(--amber-soft); }
.stat.preparing { --tint: var(--blue-soft); }
.stat.ready { --tint: var(--green-soft); }
.stat.revenue { --tint: var(--accent-soft); }
.stat.total { --tint: var(--surface-3); }

/* Hero KPI */
.hero-card {
  background: linear-gradient(135deg, var(--accent), #8e3610);
  color: #fff; border-radius: 20px; padding: 26px 28px;
  box-shadow: 0 16px 38px rgba(142, 54, 16, .28);
  position: relative; overflow: hidden; margin-bottom: 22px;
}
.hero-card::after {
  content: "✦"; position: absolute; right: 28px; top: -38px;
  font-size: 190px; opacity: .07; line-height: 1;
}
.hero-eyebrow { font-size: 11px; text-transform: uppercase; letter-spacing: .15em; font-weight: 800; opacity: .8; }
.hero-value { font-size: 42px; font-weight: 820; letter-spacing: -2px; line-height: 1.1; margin: 8px 0 4px; font-variant-numeric: tabular-nums; }
.hero-sub { font-size: 12.5px; opacity: .85; }
.hero-split { display: flex; gap: 32px; flex-wrap: wrap; margin-top: 20px; }
.hero-split div span { display: block; font-size: 11px; opacity: .78; text-transform: uppercase; letter-spacing: .08em; font-weight: 700; }
.hero-split div strong { font-size: 18px; font-weight: 780; }

/* ---------- Forms ---------- */
.form-row { display: flex; gap: 16px; align-items: flex-end; flex-wrap: wrap; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.field { flex: 1 1 220px; }
.field.full { grid-column: 1 / -1; }
.field label { display: block; font-size: 12px; font-weight: 700; color: var(--ink-2); margin-bottom: 7px; }
input[type="text"], input[type="number"], input[type="search"], select, textarea {
  width: 100%; padding: 11px 13px;
  border: 1px solid var(--line); border-radius: var(--radius-sm);
  background: var(--surface-2); color: var(--ink);
  font: inherit; font-size: 13.5px; outline: none;
  transition: border-color .15s, box-shadow .15s, background .15s;
}
textarea { resize: vertical; min-height: 76px; }
input:hover, select:hover, textarea:hover { border-color: var(--line-strong); }
input:focus, select:focus, textarea:focus { border-color: var(--accent); background: var(--surface); box-shadow: 0 0 0 4px var(--accent-soft); }
.money-input { position: relative; }
.money-input span { position: absolute; left: 13px; top: 50%; transform: translateY(-50%); color: var(--muted); font-weight: 750; }
.money-input input { padding-left: 28px; }
.field-note { font-size: 11px; color: var(--muted); margin-top: 7px; }
.search-box { position: relative; flex: 1 1 260px; max-width: 340px; }
.search-box input { padding-left: 36px; }
.search-box::before { content: "⌕"; position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: var(--muted); font-size: 18px; pointer-events: none; }

/* ---------- Buttons ---------- */
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  border: 1px solid transparent; border-radius: var(--radius-sm);
  padding: 10px 15px; font: inherit; font-size: 12.5px; font-weight: 700;
  cursor: pointer; box-shadow: var(--shadow-sm);
  transition: transform .14s, background .14s, box-shadow .14s, opacity .14s;
  white-space: nowrap; text-decoration: none;
}
.btn:hover:not(:disabled) { transform: translateY(-1px); }
.btn:active:not(:disabled) { transform: translateY(0); }
.btn:disabled { cursor: default; opacity: .55; }
.btn-primary { background: var(--accent); color: #fff; box-shadow: 0 7px 16px rgba(196, 80, 26, .22); }
.btn-primary:hover:not(:disabled) { background: var(--accent-dark); }
.btn-secondary { background: var(--surface); color: var(--ink); border-color: var(--line); }
.btn-secondary:hover:not(:disabled) { background: var(--surface-2); }
.btn-ghost { background: transparent; color: var(--ink-2); box-shadow: none; }
.btn-ghost:hover:not(:disabled) { background: var(--surface-3); }
.btn-blue { background: var(--blue); color: #fff; }
.btn-blue:hover:not(:disabled) { filter: brightness(.94); }
.btn-green { background: var(--green); color: #fff; }
.btn-green:hover:not(:disabled) { filter: brightness(.94); }
.btn-danger { background: var(--red-soft); color: var(--red); }
.btn-danger:hover:not(:disabled) { background: var(--red); color: #fff; }
.btn-done { background: var(--green-soft); color: var(--green); box-shadow: none; }
.btn-small { padding: 6px 11px; font-size: 11.5px; border-radius: 8px; }
.icon-btn {
  width: 30px; height: 30px; display: inline-grid; place-items: center;
  border: 1px solid var(--line); border-radius: 8px;
  background: var(--surface); color: var(--ink-2);
  cursor: pointer; font-size: 14px; transition: background .14s, color .14s;
}
.icon-btn:hover { background: var(--surface-3); color: var(--ink); }
.icon-btn.danger:hover { background: var(--red-soft); color: var(--red); }

/* Filter chips */
.filter-group { display: flex; gap: 6px; flex-wrap: wrap; }
.filter-btn {
  border: 1px solid var(--line); background: var(--surface); color: var(--ink-2);
  border-radius: 999px; padding: 6px 13px; font: inherit; font-size: 11.5px;
  font-weight: 700; cursor: pointer; transition: .14s;
}
.filter-btn:hover { border-color: var(--line-strong); }
.filter-btn.active { background: var(--ink); border-color: var(--ink); color: var(--surface); }
.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 16px; flex-wrap: wrap; }
.live-line { display: inline-flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--muted); font-weight: 600; }

/* ---------- Tables ---------- */
.table-wrap { overflow-x: auto; margin: 0 -6px; }
table { width: 100%; border-collapse: collapse; }
th {
  text-align: left; font-size: 10px; text-transform: uppercase; letter-spacing: .12em;
  color: var(--muted); font-weight: 800; padding: 0 12px 12px;
  border-bottom: 1px solid var(--line); white-space: nowrap;
}
td { padding: 14px 12px; border-bottom: 1px solid var(--surface-3); font-size: 13px; vertical-align: middle; }
tbody tr { transition: background .15s; }
tbody tr:hover { background: var(--surface-2); }
tbody tr:last-child td { border-bottom: none; }
tr.clickable { cursor: pointer; }
.num { font-variant-numeric: tabular-nums; }
.price { font-weight: 760; }
.muted { color: var(--muted); }
.nowrap { white-space: nowrap; }
.id-text { font-size: 11px; font-weight: 650; color: var(--muted); }
.meal { display: flex; align-items: center; gap: 12px; }
.meal-avatar {
  width: 38px; height: 38px; flex: 0 0 38px; border-radius: 11px;
  background: linear-gradient(145deg, #f6b26b, #d9672a); color: #fff;
  display: grid; place-items: center; font-weight: 800; font-size: 16px;
  box-shadow: 0 5px 12px rgba(217, 103, 42, .22);
}
.meal-name { font-weight: 680; }
.row-actions { display: flex; gap: 6px; justify-content: flex-end; }

/* Availability + status */
.availability { display: flex; align-items: center; gap: 11px; }
.avail-pill {
  display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px;
  font-weight: 700; padding: 4px 9px; border-radius: 999px;
}
.avail-pill.on { background: var(--green-soft); color: var(--green); }
.avail-pill.off { background: var(--surface-3); color: var(--muted); }
.avail-pill::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.switch { position: relative; display: inline-block; width: 44px; height: 25px; flex: 0 0 auto; }
.switch input { opacity: 0; width: 0; height: 0; }
.slider { position: absolute; inset: 0; background: var(--line-strong); border-radius: 99px; cursor: pointer; transition: .2s; }
.slider::before {
  content: ""; position: absolute; height: 19px; width: 19px; left: 3px; top: 3px;
  background: #fff; border-radius: 50%; transition: transform .2s;
  box-shadow: 0 2px 5px rgba(0, 0, 0, .16);
}
.switch input:checked + .slider { background: var(--green); }
.switch input:checked + .slider::before { transform: translateX(19px); }
.switch input:focus-visible + .slider { outline: 2px solid var(--accent); outline-offset: 3px; }
.status-badge {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 5px 11px; border-radius: 999px; font-size: 11.5px; font-weight: 750; white-space: nowrap;
}
.status-badge::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.status-badge.pending { background: var(--amber-soft); color: var(--amber); }
.status-badge.preparing { background: var(--blue-soft); color: var(--blue); }
.status-badge.ready { background: var(--green-soft); color: var(--green); }
.progress-dots { display: flex; gap: 5px; margin-top: 8px; }
.progress-dots i { width: 22px; height: 4px; border-radius: 99px; background: var(--surface-3); display: block; }
.progress-dots i.done { background: var(--green); }
.progress-dots i.current { background: var(--accent); animation: soft-pulse 2s infinite; }

/* Explicit status controls */
.row-status-actions { display: flex; flex-direction: column; align-items: flex-end; gap: 7px; }
.status-control { display: inline-flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; background: var(--surface); }
.status-option {
  border: 0; border-right: 1px solid var(--line); background: var(--surface);
  color: var(--muted); padding: 5px 8px; font: inherit;
  font-size: 10px; font-weight: 750; cursor: pointer; transition: background .14s, color .14s;
}
.status-option:last-child { border-right: 0; }
.status-option:hover:not(:disabled) { background: var(--accent-soft); color: var(--accent); }
.status-option.active { background: var(--ink); color: var(--surface); cursor: default; }
.status-option:disabled { opacity: 1; }

/* ---------- Charts & visualizations ---------- */
.bar-list { display: flex; flex-direction: column; gap: 14px; }
.bar-item { display: grid; grid-template-columns: 1fr auto; gap: 6px 12px; align-items: center; }
.bar-item .bar-name { font-size: 12.5px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-item .bar-value { font-size: 12px; font-weight: 750; font-variant-numeric: tabular-nums; }
.bar-track { grid-column: 1 / -1; height: 7px; border-radius: 99px; background: var(--surface-3); overflow: hidden; }
.bar-fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, var(--accent), #f0a066); transition: width .5s ease; }
.bar-fill.green { background: linear-gradient(90deg, var(--green), #6fcfa8); }
.bar-fill.blue { background: linear-gradient(90deg, var(--blue), #7db2ea); }

.donut-wrap { display: flex; align-items: center; gap: 26px; flex-wrap: wrap; }
.donut {
  width: 148px; height: 148px; flex: 0 0 148px; border-radius: 50%;
  background: conic-gradient(var(--amber) 0 var(--p1), var(--blue) var(--p1) var(--p2), var(--green) var(--p2) 100%);
  display: grid; place-items: center; position: relative;
}
.donut::before { content: ""; position: absolute; width: 104px; height: 104px; border-radius: 50%; background: var(--surface); }
.donut-center { position: relative; z-index: 1; text-align: center; }
.donut-center strong { display: block; font-size: 26px; font-weight: 800; letter-spacing: -1px; }
.donut-center span { font-size: 10.5px; color: var(--muted); font-weight: 700; text-transform: uppercase; letter-spacing: .1em; }
.legend { display: flex; flex-direction: column; gap: 10px; }
.legend-item { display: flex; align-items: center; gap: 9px; font-size: 12.5px; }
.legend-item i { width: 10px; height: 10px; border-radius: 3px; display: block; }
.legend-item span { color: var(--muted); }
.legend-item strong { margin-left: auto; font-variant-numeric: tabular-nums; }

.trend { display: flex; align-items: flex-end; gap: 10px; height: 150px; padding-top: 10px; }
.trend-col { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 7px; height: 100%; justify-content: flex-end; }
.trend-bar { width: 100%; max-width: 42px; border-radius: 7px 7px 3px 3px; background: linear-gradient(180deg, var(--accent), #f0a066); min-height: 4px; transition: height .5s ease; }
.trend-bar.zero { background: var(--surface-3); }
.trend-label { font-size: 10px; color: var(--muted); font-weight: 650; }
.trend-value { font-size: 10.5px; font-weight: 750; font-variant-numeric: tabular-nums; }

.timeline { display: flex; flex-direction: column; gap: 0; }
.timeline-step { display: flex; gap: 14px; position: relative; padding-bottom: 20px; }
.timeline-step:not(:last-child)::before {
  content: ""; position: absolute; left: 11px; top: 24px; bottom: 0;
  width: 2px; background: var(--surface-3);
}
.timeline-step.done:not(:last-child)::before { background: var(--green); }
.timeline-step .dot {
  width: 24px; height: 24px; flex: 0 0 24px; border-radius: 50%;
  border: 2px solid var(--line-strong); background: var(--surface);
  display: grid; place-items: center; font-size: 11px; color: var(--muted); z-index: 1;
}
.timeline-step.done .dot { background: var(--green); border-color: var(--green); color: #fff; }
.timeline-step.current .dot { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }
.timeline-step .step-label { font-size: 12.5px; font-weight: 700; }
.timeline-step .step-time { font-size: 11px; color: var(--muted); }
.timeline-step.future .step-label { color: var(--muted); }

.pipeline { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
.pipeline-step {
  border: 1px solid var(--line); border-radius: 13px; padding: 16px;
  background: var(--surface-2); position: relative; overflow: hidden;
}
.pipeline-step .step-count { font-size: 30px; font-weight: 800; letter-spacing: -1.3px; }
.pipeline-step .step-name { font-size: 12px; font-weight: 700; color: var(--ink-2); margin-top: 4px; }
.pipeline-step .step-bar { height: 5px; border-radius: 99px; background: var(--surface-3); margin-top: 12px; overflow: hidden; }
.pipeline-step .step-bar i { display: block; height: 100%; border-radius: 99px; }
.pipeline-step.pending .step-count { color: var(--amber); }
.pipeline-step.pending .step-bar i { background: var(--amber); }
.pipeline-step.preparing .step-count { color: var(--blue); }
.pipeline-step.preparing .step-bar i { background: var(--blue); }
.pipeline-step.ready .step-count { color: var(--green); }
.pipeline-step.ready .step-bar i { background: var(--green); }

/* ---------- States & feedback ---------- */
.error-banner {
  background: var(--red-soft); color: var(--red); border: 1px solid var(--red);
  padding: 12px 16px; border-radius: 11px; margin-bottom: 20px;
  font-size: 13px; font-weight: 600; display: none; opacity: .92;
}
.empty { text-align: center; padding: 44px 20px; color: var(--muted); }
.empty .icon {
  width: 56px; height: 56px; margin: 0 auto 13px;
  border-radius: 16px; background: var(--surface-2); border: 1px solid var(--line);
  display: grid; place-items: center; font-size: 26px;
}
.skeleton { height: 12px; border-radius: 6px; background: linear-gradient(90deg, var(--surface-3) 25%, var(--surface-2) 50%, var(--surface-3) 75%); background-size: 200% 100%; animation: shimmer 1.4s linear infinite; }

#toasts { position: fixed; right: 24px; bottom: 24px; z-index: 100; display: flex; flex-direction: column; gap: 10px; }
.toast {
  background: var(--sidebar); color: var(--sidebar-ink);
  padding: 13px 16px; border-radius: 12px;
  box-shadow: var(--shadow-lg); font-size: 12.5px; font-weight: 650;
  min-width: 210px; display: flex; align-items: center; gap: 9px;
  animation: toast-in .25s ease;
}
.toast::before { width: 21px; height: 21px; flex: 0 0 21px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 800; }
.toast.success::before { content: "✓"; background: var(--green); color: #fff; }
.toast.error::before { content: "!"; background: var(--red); color: #fff; }

/* ---------- Modals ---------- */
.modal-backdrop {
  position: fixed; inset: 0; z-index: 90;
  background: rgba(20, 16, 13, .58); backdrop-filter: blur(3px);
  display: grid; place-items: center; padding: 20px;
}
.modal {
  background: var(--surface); border: 1px solid var(--line);
  border-radius: 18px; box-shadow: var(--shadow-lg);
  width: min(540px, 100%); max-height: calc(100vh - 40px); overflow-y: auto;
  animation: modal-in .2s ease;
}
.modal.wide { width: min(680px, 100%); }
.modal-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 20px 24px 14px; border-bottom: 1px solid var(--line); }
.modal-head h3 { margin: 0; font-size: 17px; font-weight: 750; letter-spacing: -.4px; }
.modal-body { padding: 22px 24px; }
.modal-foot { display: flex; justify-content: flex-end; gap: 10px; padding: 14px 24px 20px; border-top: 1px solid var(--line); flex-wrap: wrap; }
.detail-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 14px; }
.detail-item { background: var(--surface-2); border: 1px solid var(--line); border-radius: 11px; padding: 12px 14px; }
.detail-item span { display: block; font-size: 10.5px; text-transform: uppercase; letter-spacing: .09em; color: var(--muted); font-weight: 750; }
.detail-item strong { display: block; margin-top: 4px; font-size: 14px; font-weight: 720; }

/* ---------- Settings ---------- */
.setting-row { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 18px 0; border-bottom: 1px solid var(--surface-3); }
.setting-row:last-child { border-bottom: none; padding-bottom: 0; }
.setting-row:first-child { padding-top: 0; }
.setting-info strong { display: block; font-size: 13.5px; font-weight: 700; }
.setting-info p { margin: 3px 0 0; font-size: 12px; color: var(--muted); }
.setting-control { flex: 0 0 auto; min-width: 200px; display: flex; justify-content: flex-end; }
.setting-control input { max-width: 230px; }
.theme-switch { display: flex; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
.theme-switch button { border: none; background: var(--surface); color: var(--ink-2); padding: 8px 14px; font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
.theme-switch button.active { background: var(--ink); color: var(--surface); }
.code-block {
  background: var(--surface-2); border: 1px solid var(--line); border-radius: 10px;
  padding: 13px 15px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px; color: var(--ink-2); overflow-x: auto; margin: 0;
}
.endpoint-list { display: flex; flex-direction: column; gap: 8px; }
.endpoint {
  display: flex; align-items: center; gap: 10px; padding: 9px 12px;
  background: var(--surface-2); border: 1px solid var(--line); border-radius: 9px;
  font-size: 12px;
}
.method { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 10px; font-weight: 800; padding: 3px 7px; border-radius: 5px; background: var(--accent-soft); color: var(--accent); min-width: 50px; text-align: center; }
.endpoint code { color: var(--ink); }

/* ---------- Motion ---------- */
@keyframes rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
@keyframes shimmer { to { background-position: -200% 0; } }
@keyframes pulse { 50% { box-shadow: 0 0 0 7px rgba(93, 211, 158, 0); } }
@keyframes soft-pulse { 50% { opacity: .45; } }
@keyframes toast-in { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }
@keyframes modal-in { from { opacity: 0; transform: translateY(10px) scale(.98); } to { opacity: 1; transform: none; } }

/* ---------- Responsive ---------- */
@media (max-width: 1020px) {
  .sidebar { position: fixed; left: 0; top: 0; bottom: 0; transform: translateX(-100%); transition: transform .22s ease; width: 264px; flex-basis: 264px; }
  .sidebar.open { transform: none; }
  .sidebar-backdrop.show { display: block; position: fixed; inset: 0; background: rgba(0, 0, 0, .5); z-index: 60; }
  .topbar-mobile {
    display: flex; align-items: center; gap: 12px;
    padding: 12px 18px; background: var(--surface);
    border-bottom: 1px solid var(--line); position: sticky; top: 0; z-index: 50;
  }
  .mobile-toggle {
    display: inline-grid; place-items: center; width: 36px; height: 36px;
    border: 1px solid var(--line); border-radius: 9px; background: var(--surface);
    color: var(--ink); cursor: pointer; font-size: 17px;
  }
  .mobile-title { font-size: 14px; font-weight: 750; }
  .main { width: 100%; }
  .content { padding: 26px 22px 56px; }
  .grid-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 760px) {
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .grid-2, .grid-3 { grid-template-columns: 1fr; }
  .pipeline { grid-template-columns: 1fr; }
  .form-row { flex-direction: column; align-items: stretch; }
  .form-row .btn { width: 100%; }
  .search-box { max-width: none; }
}

@media (max-width: 560px) {
  .content { padding: 20px 14px 44px; }
  .card { padding: 18px 15px; }
  .page-head h1 { font-size: 26px; }
  .stats { gap: 10px; }
  .stat { padding: 15px; }
  .stat .value { font-size: 25px; }
  .hero-value { font-size: 34px; }
  .form-grid, .detail-grid { grid-template-columns: 1fr; }
  .setting-row { flex-direction: column; align-items: flex-start; }
  .setting-control { width: 100%; justify-content: flex-start; }
  .setting-control input { max-width: none; }
  .modal-foot .btn { flex: 1; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}


===== public/common.js =====

'use strict';

/* ============================================================
   Shared helpers for every Vendor Kitchen screen
   ============================================================ */

const STAGES = ['Pending', 'Preparing', 'Ready'];

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty response */ }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

function formatMoney(value) {
  return '$' + Number(value || 0).toFixed(2);
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(String(value).replace(' ', 'T') + 'Z');
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function cell(text, className) {
  const td = document.createElement('td');
  td.textContent = text == null ? '' : String(text);
  if (className) td.className = className;
  return td;
}

function emptyRow(colspan, icon, message) {
  const tr = document.createElement('tr');
  const td = document.createElement('td');
  td.colSpan = colspan;
  td.className = 'empty';
  const badge = document.createElement('span');
  badge.className = 'icon';
  badge.textContent = icon;
  td.append(badge, document.createTextNode(message));
  tr.appendChild(td);
  return tr;
}

function statusBadge(status) {
  const badge = document.createElement('span');
  badge.className = `status-badge ${String(status).toLowerCase()}`;
  badge.textContent = status;
  return badge;
}

function progressDots(status) {
  const dots = document.createElement('div');
  dots.className = 'progress-dots';
  const index = STAGES.indexOf(status);
  STAGES.forEach((stage, i) => {
    const dot = document.createElement('i');
    dot.className = i < index ? 'done' : i === index ? 'current' : '';
    dot.title = stage;
    dots.appendChild(dot);
  });
  return dots;
}

function statusCell(order) {
  const td = document.createElement('td');
  td.append(statusBadge(order.status), progressDots(order.status));
  return td;
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toasts');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3400);
}

function showError(message) {
  const banner = document.getElementById('errorBanner');
  if (!banner) return;
  if (message) {
    banner.textContent = `⚠️ ${message}`;
    banner.style.display = 'block';
  } else {
    banner.style.display = 'none';
    banner.textContent = '';
  }
}

/* ---------- Modals ---------- */
function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = false;
  document.body.classList.add('modal-open');
  const focusable = modal.querySelector('input, select, textarea, button');
  if (focusable) setTimeout(() => focusable.focus(), 30);
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = true;
  if (!document.querySelector('.modal-backdrop:not([hidden])')) {
    document.body.classList.remove('modal-open');
  }
}

document.addEventListener('click', (event) => {
  if (event.target.classList.contains('modal-backdrop')) {
    closeModal(event.target.id);
    return;
  }
  const closer = event.target.closest('[data-close]');
  if (closer) closeModal(closer.closest('.modal-backdrop')?.id);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    document.querySelectorAll('.modal-backdrop:not([hidden])').forEach((m) => closeModal(m.id));
  }
});

/* ---------- Preferences (theme, branding) ---------- */
(function initPreferences() {
  const theme = localStorage.getItem('vk.theme') === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;

  const name = localStorage.getItem('vk.brand') || 'Vendor Kitchen';
  const tagline = localStorage.getItem('vk.tagline') || 'Control center';
  document.querySelectorAll('[data-brand-name]').forEach((el) => { el.textContent = name; });
  document.querySelectorAll('[data-brand-tagline]').forEach((el) => { el.textContent = tagline; });
  document.querySelectorAll('[data-api-host]').forEach((el) => { el.textContent = `API · ${location.host}`; });
})();

/* ---------- Mobile navigation ---------- */
(function initNavigation() {
  const toggle = document.getElementById('navToggle');
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (!toggle || !sidebar || !backdrop) return;

  const setOpen = (open) => {
    sidebar.classList.toggle('open', open);
    backdrop.classList.toggle('show', open);
  };
  toggle.addEventListener('click', () => setOpen(!sidebar.classList.contains('open')));
  backdrop.addEventListener('click', () => setOpen(false));
  sidebar.querySelectorAll('.nav a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
})();

/* ---------- Sidebar clock ---------- */
(function startClock() {
  const el = document.getElementById('clock');
  if (!el) return;
  const tick = () => {
    el.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
  tick();
  setInterval(tick, 30000);
})();


===== public/dashboard.html =====

<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Overview — Vendor Kitchen</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🍳</text></svg>">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div class="topbar-mobile">
    <button class="mobile-toggle" id="navToggle" aria-label="Open navigation">☰</button>
    <span class="mobile-title">Overview</span>
  </div>
  <div class="sidebar-backdrop" id="sidebarBackdrop"></div>

  <div class="app-shell">
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="brand-mark">🍳</div>
        <div>
          <div class="brand-name" data-brand-name>Vendor Kitchen</div>
          <div class="brand-sub" data-brand-tagline>Control center</div>
        </div>
      </div>
      <div class="nav-label">Workspace</div>
      <nav class="nav">
        <a href="/" class="active"><span class="icon">📊</span>Overview</a>
        <a href="/menu"><span class="icon">🍽️</span>Menu Manager</a>
        <a href="/orders"><span class="icon">🔥</span>Kitchen Orders</a>
        <a href="/analytics"><span class="icon">📈</span>Analytics</a>
        <a href="/settings"><span class="icon">⚙️</span>Settings</a>
      </nav>
      <div class="sidebar-foot">
        <div class="status-line"><span class="pulse"></span><span>System online</span></div>
        <div class="clock" id="clock">--:--</div>
        <div class="foot-note" data-api-host>API · localhost:4001</div>
      </div>
    </aside>

    <main class="main">
      <div class="content">
        <div id="errorBanner" class="error-banner"></div>

        <div class="page-head">
          <div>
            <div class="eyebrow">Overview</div>
            <h1>Kitchen at a glance</h1>
            <p class="subtitle">Today's service, live orders and what's selling.</p>
          </div>
          <div class="head-actions">
            <span class="chip" id="todayChip">📅 Today</span>
            <a class="btn btn-secondary" href="/menu">＋ Add meal</a>
            <a class="btn btn-primary" href="/orders">View orders →</a>
          </div>
        </div>

        <section class="hero-card">
          <div class="hero-eyebrow">Revenue today</div>
          <div class="hero-value" id="heroRevenue">$0.00</div>
          <div class="hero-sub">Across every order placed in your kitchen today</div>
          <div class="hero-split">
            <div><span>Orders today</span><strong id="heroTodayOrders">0</strong></div>
            <div><span>Avg. order value</span><strong id="heroAverage">$0.00</strong></div>
            <div><span>Menu live</span><strong id="heroMenuLive">0 / 0</strong></div>
          </div>
        </section>

        <div class="stats">
          <div class="stat pending"><div class="icon">⏳</div><div class="value" id="dashPending">0</div><div class="label">Pending</div><div class="delta">Awaiting the kitchen</div></div>
          <div class="stat preparing"><div class="icon">🍳</div><div class="value" id="dashPreparing">0</div><div class="label">Preparing</div><div class="delta">On the line</div></div>
          <div class="stat ready"><div class="icon">✅</div><div class="value" id="dashReady">0</div><div class="label">Ready</div><div class="delta">Waiting for pickup</div></div>
          <div class="stat total"><div class="icon">📋</div><div class="value" id="dashTotal">0</div><div class="label">Total orders</div><div class="delta">All time</div></div>
        </div>

        <div class="grid-2">
          <section class="card">
            <div class="card-head">
              <div><h2>Order pipeline</h2><p class="hint">Where every ticket stands right now.</p></div>
              <a class="link-arrow" href="/orders">Open queue →</a>
            </div>
            <div class="pipeline">
              <div class="pipeline-step pending"><div class="step-count" id="pipePending">0</div><div class="step-name">Pending</div><div class="step-bar"><i id="barPending" style="width:0%"></i></div></div>
              <div class="pipeline-step preparing"><div class="step-count" id="pipePreparing">0</div><div class="step-name">Preparing</div><div class="step-bar"><i id="barPreparing" style="width:0%"></i></div></div>
              <div class="pipeline-step ready"><div class="step-count" id="pipeReady">0</div><div class="step-name">Ready</div><div class="step-bar"><i id="barReady" style="width:0%"></i></div></div>
            </div>
          </section>

          <section class="card">
            <div class="card-head">
              <div><h2>Recent orders</h2><p class="hint">The latest tickets from your customers.</p></div>
              <a class="link-arrow" href="/orders">See all →</a>
            </div>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Order</th><th>Customer</th><th>Item</th><th>Status</th><th>Total</th></tr></thead>
                <tbody id="recentBody">
                  <tr><td><div class="skeleton" style="width:70%"></div></td><td><div class="skeleton" style="width:80%"></div></td><td><div class="skeleton" style="width:75%"></div></td><td><div class="skeleton" style="width:70%"></div></td><td><div class="skeleton" style="width:60%"></div></td></tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>

        <section class="card">
          <div class="card-head"><div><h2>Top selling meals</h2><p class="hint">Ranked by revenue.</p></div><a class="link-arrow" href="/analytics">Full report →</a></div>
          <div class="bar-list" id="topItems"><p class="hint">Loading…</p></div>
        </section>
      </div>
    </main>
  </div>

  <div id="toasts"></div>
  <script src="/common.js"></script>
  <script src="/dashboard.js"></script>
</body>
</html>


===== public/dashboard.js =====

'use strict';

const $ = (id) => document.getElementById(id);

async function loadDashboard() {
  try {
    const [stats, orders] = await Promise.all([api('/api/stats'), api('/api/orders')]);
    showError('');

    $('heroRevenue').textContent = formatMoney(stats.revenue.today);
    $('heroTodayOrders').textContent = stats.orders.today;
    $('heroAverage').textContent = formatMoney(stats.revenue.average);
    $('heroMenuLive').textContent = `${stats.menu.available} / ${stats.menu.total}`;

    $('dashPending').textContent = stats.orders.pending;
    $('dashPreparing').textContent = stats.orders.preparing;
    $('dashReady').textContent = stats.orders.ready;
    $('dashTotal').textContent = stats.orders.total;

    $('pipePending').textContent = stats.orders.pending;
    $('pipePreparing').textContent = stats.orders.preparing;
    $('pipeReady').textContent = stats.orders.ready;
    const max = Math.max(1, stats.orders.pending, stats.orders.preparing, stats.orders.ready);
    $('barPending').style.width = `${(stats.orders.pending / max) * 100}%`;
    $('barPreparing').style.width = `${(stats.orders.preparing / max) * 100}%`;
    $('barReady').style.width = `${(stats.orders.ready / max) * 100}%`;

    $('todayChip').textContent = '📅 ' + new Date().toLocaleDateString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric',
    });

    // Recent orders
    const tbody = $('recentBody');
    tbody.replaceChildren();
    if (orders.length === 0) {
      tbody.appendChild(emptyRow(5, '🔔', 'No orders yet — they will appear as soon as a customer checks out.'));
    } else {
      for (const order of orders.slice(0, 5)) {
        const tr = document.createElement('tr');
        tr.className = 'clickable';
        tr.addEventListener('click', () => { window.location.href = '/orders'; });
        tr.appendChild(cell(`#${order.id}`, 'num muted'));
        tr.appendChild(cell(order.customer_name));
        tr.appendChild(cell(order.item_name));
        const statusTd = document.createElement('td');
        statusTd.appendChild(statusBadge(order.status));
        tr.appendChild(statusTd);
        tr.appendChild(cell(formatMoney(order.total_price), 'num price'));
        tbody.appendChild(tr);
      }
    }

    // Top items
    const list = $('topItems');
    list.replaceChildren();
    if (stats.topItems.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'No sales data yet. Once orders arrive, your best sellers show up here.';
      list.appendChild(empty);
    } else {
      const maxRevenue = Math.max(...stats.topItems.map((item) => item.revenue), 1);
      for (const item of stats.topItems) {
        const row = document.createElement('div');
        row.className = 'bar-item';
        const name = document.createElement('span');
        name.className = 'bar-name';
        name.textContent = item.item_name;
        const value = document.createElement('span');
        value.className = 'bar-value';
        value.textContent = formatMoney(item.revenue);
        const track = document.createElement('div');
        track.className = 'bar-track';
        const fill = document.createElement('div');
        fill.className = 'bar-fill';
        fill.style.width = `${(item.revenue / maxRevenue) * 100}%`;
        track.appendChild(fill);
        row.append(name, value, track);
        list.appendChild(row);
      }
    }
  } catch (err) {
    showError(`Could not load the overview: ${err.message}`);
  }
}

loadDashboard();
setInterval(loadDashboard, 30000);


===== public/menu.html =====

<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Menu Manager — Vendor Kitchen</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🍳</text></svg>">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div class="topbar-mobile">
    <button class="mobile-toggle" id="navToggle" aria-label="Open navigation">☰</button>
    <span class="mobile-title">Menu Manager</span>
  </div>
  <div class="sidebar-backdrop" id="sidebarBackdrop"></div>

  <div class="app-shell">
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="brand-mark">🍳</div>
        <div>
          <div class="brand-name" data-brand-name>Vendor Kitchen</div>
          <div class="brand-sub" data-brand-tagline>Control center</div>
        </div>
      </div>
      <div class="nav-label">Workspace</div>
      <nav class="nav">
        <a href="/"><span class="icon">📊</span>Overview</a>
        <a href="/menu" class="active"><span class="icon">🍽️</span>Menu Manager</a>
        <a href="/orders"><span class="icon">🔥</span>Kitchen Orders</a>
        <a href="/analytics"><span class="icon">📈</span>Analytics</a>
        <a href="/settings"><span class="icon">⚙️</span>Settings</a>
      </nav>
      <div class="sidebar-foot">
        <div class="status-line"><span class="pulse"></span><span>System online</span></div>
        <div class="clock" id="clock">--:--</div>
        <div class="foot-note" data-api-host>API · localhost:4001</div>
      </div>
    </aside>

    <main class="main">
      <div class="content">
        <div id="errorBanner" class="error-banner"></div>

        <div class="page-head">
          <div>
            <div class="eyebrow">Menu</div>
            <h1>Menu Manager</h1>
            <p class="subtitle">Craft your menu and decide what customers can order.</p>
          </div>
          <div class="head-actions">
            <span class="chip" id="menuChip">0 meals</span>
            <button class="btn btn-primary" type="button" onclick="document.getElementById('name').focus()">＋ New meal</button>
          </div>
        </div>

        <section class="card">
          <h2>Add a new meal</h2>
          <p class="hint">It appears in the customer app as soon as it's saved.</p>
          <form id="mealForm" class="form-row">
            <div class="field">
              <label for="name">Meal name</label>
              <input id="name" name="name" type="text" placeholder="e.g. Chicken Curry" required maxlength="120" autocomplete="off">
            </div>
            <div class="field" style="flex: 0 1 190px;">
              <label for="price">Price</label>
              <div class="money-input"><span>$</span><input id="price" name="price" type="number" placeholder="0.00" required min="0" step="0.01"></div>
            </div>
            <button class="btn btn-primary" type="submit">＋ Add meal</button>
          </form>
        </section>

        <section class="card">
          <div class="card-head">
            <div><h2>Your menu</h2><p class="hint" id="menuTotals">Loading…</p></div>
            <button class="btn btn-secondary btn-small" id="refreshBtn" type="button">↻ Refresh</button>
          </div>
          <div class="toolbar">
            <div class="search-box"><input id="menuSearch" type="search" placeholder="Search meals…" aria-label="Search meals"></div>
            <div class="filter-group" id="menuFilters">
              <button class="filter-btn active" type="button" data-filter="all">All</button>
              <button class="filter-btn" type="button" data-filter="available">Available</button>
              <button class="filter-btn" type="button" data-filter="hidden">Hidden</button>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Meal</th><th>Price</th><th>Availability</th><th style="text-align:right">Actions</th></tr></thead>
              <tbody id="menuBody">
                <tr><td><div class="skeleton" style="width:70%"></div></td><td><div class="skeleton" style="width:55%"></div></td><td><div class="skeleton" style="width:60%"></div></td><td><div class="skeleton" style="width:50%"></div></td></tr>
                <tr><td><div class="skeleton" style="width:55%"></div></td><td><div class="skeleton" style="width:45%"></div></td><td><div class="skeleton" style="width:65%"></div></td><td><div class="skeleton" style="width:55%"></div></td></tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  </div>

  <!-- Edit meal -->
  <div class="modal-backdrop" id="editModal" hidden>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="editTitle">
      <div class="modal-head"><h3 id="editTitle">Edit meal</h3><button class="icon-btn" type="button" data-close aria-label="Close">×</button></div>
      <form id="editForm">
        <div class="modal-body">
          <input type="hidden" id="editId">
          <div class="form-grid">
            <div class="field full"><label for="editName">Meal name</label><input id="editName" type="text" required maxlength="120"></div>
            <div class="field"><label for="editPrice">Price</label><div class="money-input"><span>$</span><input id="editPrice" type="number" required min="0" step="0.01"></div></div>
            <div class="field">
              <label>Availability</label>
              <div class="availability" style="padding-top:8px">
                <label class="switch"><input id="editAvailable" type="checkbox"><span class="slider"></span></label>
                <span id="editAvailLabel" class="avail-pill on">Available</span>
              </div>
            </div>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn btn-secondary" type="button" data-close>Cancel</button>
          <button class="btn btn-primary" type="submit">Save changes</button>
        </div>
      </form>
    </div>
  </div>

  <!-- Delete meal -->
  <div class="modal-backdrop" id="deleteModal" hidden>
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="deleteTitle">
      <div class="modal-head"><h3 id="deleteTitle">Remove meal?</h3><button class="icon-btn" type="button" data-close aria-label="Close">×</button></div>
      <div class="modal-body">
        <p class="hint" style="font-size:13px">“<strong id="deleteName">this meal</strong>” will be removed from the menu. Past orders keep their original item name.</p>
      </div>
      <div class="modal-foot">
        <button class="btn btn-secondary" type="button" data-close>Cancel</button>
        <button class="btn btn-danger" type="button" id="deleteConfirmBtn">Remove meal</button>
      </div>
    </div>
  </div>

  <div id="toasts"></div>
  <script src="/common.js"></script>
  <script src="/menu.js"></script>
</body>
</html>


===== public/menu.js =====

'use strict';

const $ = (id) => document.getElementById(id);
const tbody = $('menuBody');
const form = $('mealForm');
let menuItems = [];
let activeFilter = 'all';
let searchTerm = '';

function setAvailabilityLabel(checkbox) {
  const pill = checkbox._pill;
  if (!pill) return;
  const available = checkbox.checked;
  pill.textContent = available ? 'Available' : 'Hidden';
  pill.className = `avail-pill ${available ? 'on' : 'off'}`;
}

function rowFor(item) {
  const tr = document.createElement('tr');

  // Meal identity
  const mealTd = document.createElement('td');
  const meal = document.createElement('div');
  meal.className = 'meal';
  const avatar = document.createElement('div');
  avatar.className = 'meal-avatar';
  avatar.textContent = item.name.charAt(0).toUpperCase();
  const info = document.createElement('div');
  const name = document.createElement('div');
  name.className = 'meal-name';
  name.textContent = item.name;
  const id = document.createElement('div');
  id.className = 'id-text';
  id.textContent = `#${item.id}`;
  info.append(name, id);
  meal.append(avatar, info);
  mealTd.appendChild(meal);
  tr.appendChild(mealTd);

  tr.appendChild(cell(formatMoney(item.price), 'num price'));

  // Availability switch
  const td = document.createElement('td');
  const wrap = document.createElement('div');
  wrap.className = 'availability';
  const label = document.createElement('label');
  label.className = 'switch';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = item.is_available;
  checkbox.setAttribute('aria-label', `Available: ${item.name}`);
  checkbox.addEventListener('change', () => toggleAvailability(item, checkbox));
  const slider = document.createElement('span');
  slider.className = 'slider';
  label.append(checkbox, slider);
  const pill = document.createElement('span');
  checkbox._pill = pill;
  setAvailabilityLabel(checkbox);
  wrap.append(label, pill);
  td.appendChild(wrap);
  tr.appendChild(td);

  // Actions
  const actions = document.createElement('td');
  actions.style.textAlign = 'right';
  const group = document.createElement('div');
  group.className = 'row-actions';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'icon-btn';
  edit.title = 'Edit meal';
  edit.textContent = '✎';
  edit.addEventListener('click', () => openEdit(item));
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'icon-btn danger';
  remove.title = 'Remove meal';
  remove.textContent = '🗑';
  remove.addEventListener('click', () => openDelete(item));
  group.append(edit, remove);
  actions.appendChild(group);
  tr.appendChild(actions);
  return tr;
}

function renderMenu() {
  const available = menuItems.filter((item) => item.is_available).length;
  $('menuChip').textContent = `${menuItems.length} ${menuItems.length === 1 ? 'meal' : 'meals'}`;
  $('menuTotals').textContent = `${available} available · ${menuItems.length - available} hidden · click ✎ to edit`;

  const visible = menuItems.filter((item) => {
    const matchesText = item.name.toLowerCase().includes(searchTerm);
    const matchesFilter = activeFilter === 'all'
      || (activeFilter === 'available' && item.is_available)
      || (activeFilter === 'hidden' && !item.is_available);
    return matchesText && matchesFilter;
  });

  tbody.replaceChildren();
  if (visible.length === 0) {
    const message = menuItems.length === 0
      ? 'No meals yet — add your first one above.'
      : 'No meals match your search or filter.';
    tbody.appendChild(emptyRow(4, '🍽️', message));
    return;
  }
  for (const item of visible) tbody.appendChild(rowFor(item));
}

async function loadMenu() {
  try {
    menuItems = await api('/api/menu/all');
    showError('');
    renderMenu();
  } catch (err) {
    tbody.replaceChildren(emptyRow(4, '⚠️', 'Could not load the menu. Is the API running?'));
    showError(`Could not load the menu: ${err.message}`);
  }
}

async function toggleAvailability(item, checkbox) {
  const next = checkbox.checked;
  checkbox.disabled = true;
  try {
    const updated = await api(`/api/menu/${item.id}/available`, {
      method: 'PATCH',
      body: JSON.stringify({ is_available: next }),
    });
    item.is_available = updated.is_available;
    showToast(`${item.name} is now ${next ? 'available' : 'hidden'}`);
    showError('');
    renderMenu();
  } catch (err) {
    checkbox.checked = !next;
    setAvailabilityLabel(checkbox);
    showToast(err.message, 'error');
  } finally {
    checkbox.disabled = false;
  }
}

function openEdit(item) {
  $('editId').value = item.id;
  $('editName').value = item.name;
  $('editPrice').value = item.price;
  $('editAvailable').checked = item.is_available;
  const pill = $('editAvailLabel');
  pill.textContent = item.is_available ? 'Available' : 'Hidden';
  pill.className = `avail-pill ${item.is_available ? 'on' : 'off'}`;
  openModal('editModal');
}

function openDelete(item) {
  $('deleteName').textContent = item.name;
  $('deleteConfirmBtn').dataset.id = item.id;
  openModal('deleteModal');
}

$('editAvailable').addEventListener('change', (event) => {
  const pill = $('editAvailLabel');
  pill.textContent = event.target.checked ? 'Available' : 'Hidden';
  pill.className = `avail-pill ${event.target.checked ? 'on' : 'off'}`;
});

$('editForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = $('editId').value;
  const name = $('editName').value.trim();
  const price = Number($('editPrice').value);
  if (!name || !Number.isFinite(price) || price < 0) {
    showToast('Enter a name and a valid price', 'error');
    return;
  }
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api(`/api/menu/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, price, is_available: $('editAvailable').checked }),
    });
    closeModal('editModal');
    showToast(`${name} updated`);
    await loadMenu();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
});

$('deleteConfirmBtn').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const id = button.dataset.id;
  button.disabled = true;
  try {
    await api(`/api/menu/${id}`, { method: 'DELETE' });
    closeModal('deleteModal');
    showToast('Meal removed from the menu');
    await loadMenu();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  const name = form.name.value.trim();
  const price = Number(form.price.value);
  if (!name || !Number.isFinite(price) || price < 0) {
    showToast('Enter a name and a valid price', 'error');
    return;
  }
  button.disabled = true;
  try {
    await api('/api/menu', {
      method: 'POST',
      body: JSON.stringify({ name, price, is_available: true }),
    });
    form.reset();
    $('name').focus();
    showToast(`${name} added to the menu`);
    await loadMenu();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
});

$('menuSearch').addEventListener('input', (event) => {
  searchTerm = event.target.value.trim().toLowerCase();
  renderMenu();
});

$('menuFilters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  activeFilter = button.dataset.filter;
  $('menuFilters').querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b === button));
  renderMenu();
});

$('refreshBtn').addEventListener('click', loadMenu);
loadMenu();


===== public/orders.html =====

<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Kitchen Orders — Vendor Kitchen</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🍳</text></svg>">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div class="topbar-mobile">
    <button class="mobile-toggle" id="navToggle" aria-label="Open navigation">☰</button>
    <span class="mobile-title">Kitchen Orders</span>
  </div>
  <div class="sidebar-backdrop" id="sidebarBackdrop"></div>

  <div class="app-shell">
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="brand-mark">🍳</div>
        <div>
          <div class="brand-name" data-brand-name>Vendor Kitchen</div>
          <div class="brand-sub" data-brand-tagline>Control center</div>
        </div>
      </div>
      <div class="nav-label">Workspace</div>
      <nav class="nav">
        <a href="/"><span class="icon">📊</span>Overview</a>
        <a href="/menu"><span class="icon">🍽️</span>Menu Manager</a>
        <a href="/orders" class="active"><span class="icon">🔥</span>Kitchen Orders</a>
        <a href="/analytics"><span class="icon">📈</span>Analytics</a>
        <a href="/settings"><span class="icon">⚙️</span>Settings</a>
      </nav>
      <div class="sidebar-foot">
        <div class="status-line"><span class="pulse" id="liveDot"></span><span id="sidebarStatus">System online</span></div>
        <div class="clock" id="clock">--:--</div>
        <div class="foot-note" data-api-host>API · localhost:4001</div>
      </div>
    </aside>

    <main class="main">
      <div class="content">
        <div id="errorBanner" class="error-banner"></div>

        <div class="page-head">
          <div>
            <div class="eyebrow">Kitchen</div>
            <h1>Kitchen Orders</h1>
            <p class="subtitle">Move every ticket from the pass to the customer.</p>
          </div>
          <div class="head-actions">
            <span class="chip"><span class="pulse" id="headerDot"></span><span id="liveText">Live · auto-refresh</span></span>
            <button class="btn btn-secondary" type="button" id="exportBtn">↓ Export CSV</button>
          </div>
        </div>

        <div class="stats">
          <div class="stat pending"><div class="icon">⏳</div><div class="value" id="countPending">0</div><div class="label">Pending</div></div>
          <div class="stat preparing"><div class="icon">🍳</div><div class="value" id="countPreparing">0</div><div class="label">Preparing</div></div>
          <div class="stat ready"><div class="icon">✅</div><div class="value" id="countReady">0</div><div class="label">Ready</div></div>
          <div class="stat total"><div class="icon">📋</div><div class="value" id="countTotal">0</div><div class="label">Total orders</div></div>
        </div>

        <section class="card">
          <div class="card-head">
            <div><h2>Order queue</h2><p class="hint">Newest first · click a row for full order details.</p></div>
            <button class="btn btn-secondary btn-small" id="refreshBtn" type="button">↻ Refresh now</button>
          </div>
          <div class="toolbar">
            <div class="search-box"><input id="orderSearch" type="search" placeholder="Search customer, item or #id…" aria-label="Search orders"></div>
            <div class="filter-group" id="orderFilters">
              <button class="filter-btn active" type="button" data-filter="all">All</button>
              <button class="filter-btn" type="button" data-filter="Pending">Pending</button>
              <button class="filter-btn" type="button" data-filter="Preparing">Preparing</button>
              <button class="filter-btn" type="button" data-filter="Ready">Ready</button>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Order</th><th>Customer</th><th>Item</th><th>Qty</th><th>Total</th><th>Status</th><th>Placed</th><th style="text-align:right">Action</th></tr></thead>
              <tbody id="ordersBody">
                <tr><td><div class="skeleton" style="width:70%"></div></td><td><div class="skeleton" style="width:80%"></div></td><td><div class="skeleton" style="width:75%"></div></td><td><div class="skeleton" style="width:40%"></div></td><td><div class="skeleton" style="width:65%"></div></td><td><div class="skeleton" style="width:80%"></div></td><td><div class="skeleton" style="width:85%"></div></td><td><div class="skeleton" style="width:90%"></div></td></tr>
                <tr><td><div class="skeleton" style="width:60%"></div></td><td><div class="skeleton" style="width:70%"></div></td><td><div class="skeleton" style="width:65%"></div></td><td><div class="skeleton" style="width:45%"></div></td><td><div class="skeleton" style="width:55%"></div></td><td><div class="skeleton" style="width:70%"></div></td><td><div class="skeleton" style="width:75%"></div></td><td><div class="skeleton" style="width:80%"></div></td></tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  </div>

  <!-- Order detail -->
  <div class="modal-backdrop" id="detailModal" hidden>
    <div class="modal wide" role="dialog" aria-modal="true" aria-labelledby="detailTitle">
      <div class="modal-head">
        <div><h3 id="detailTitle">Order details</h3><p class="hint" id="detailSubtitle">—</p></div>
        <button class="icon-btn" type="button" data-close aria-label="Close">×</button>
      </div>
      <div class="modal-body">
        <div class="detail-grid">
          <div class="detail-item"><span>Customer</span><strong id="detailCustomer">—</strong></div>
          <div class="detail-item"><span>Item</span><strong id="detailItem">—</strong></div>
          <div class="detail-item"><span>Quantity</span><strong id="detailQty">—</strong></div>
          <div class="detail-item"><span>Total</span><strong id="detailTotal">—</strong></div>
          <div class="detail-item"><span>Placed</span><strong id="detailPlaced">—</strong></div>
          <div class="detail-item"><span>Status</span><strong id="detailStatus">—</strong></div>
        </div>
        <p class="section-title" style="margin-top:24px">Progress</p>
        <div class="timeline" id="detailTimeline"></div>
        <p class="section-title" style="margin-top:22px">Change status</p>
        <div class="status-control" id="detailStatusControl"></div>
      </div>
      <div class="modal-foot">
        <button class="btn btn-secondary" type="button" data-close>Close</button>
        <button class="btn btn-primary" type="button" id="detailAdvance">Next stage →</button>
      </div>
    </div>
  </div>

  <div id="toasts"></div>
  <script src="/common.js"></script>
  <script src="/orders.js"></script>
</body>
</html>


===== public/orders.js =====

'use strict';

const $ = (id) => document.getElementById(id);
const tbody = $('ordersBody');
const NEXT_STATUS = { Pending: 'Preparing', Preparing: 'Ready' };
const BUTTON_CLASS = { Pending: 'btn-blue', Preparing: 'btn-green' };
let orders = [];
let searchTerm = '';
let activeFilter = 'all';

function updateStats() {
  const count = (status) => orders.filter((o) => o.status === status).length;
  $('countPending').textContent = count('Pending');
  $('countPreparing').textContent = count('Preparing');
  $('countReady').textContent = count('Ready');
  $('countTotal').textContent = orders.length;
}

/** Three explicit status choices; the current one is highlighted. */
function statusOptions(order) {
  const control = document.createElement('div');
  control.className = 'status-control';
  STAGES.forEach((stage) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `status-option ${order.status === stage ? 'active' : ''}`;
    button.textContent = stage;
    button.title = `Set order #${order.id} to ${stage}`;
    button.disabled = order.status === stage;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      setStatus(order, stage, button);
    });
    control.appendChild(button);
  });
  return control;
}

function actionButton(order) {
  const wrap = document.createElement('div');
  wrap.className = 'row-status-actions';

  const next = NEXT_STATUS[order.status];
  if (next) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `btn btn-small ${BUTTON_CLASS[order.status]}`;
    button.textContent = order.status === 'Pending' ? 'Start preparing' : 'Mark ready';
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      advance(order, button);
    });
    wrap.appendChild(button);
  } else {
    const done = document.createElement('span');
    done.className = 'btn btn-small btn-done';
    done.textContent = '✓ Completed';
    wrap.appendChild(done);
  }

  wrap.appendChild(statusOptions(order));
  return wrap;
}

function rowFor(order) {
  const tr = document.createElement('tr');
  tr.className = 'clickable';
  tr.title = 'Click for order details';
  tr.addEventListener('click', () => openDetail(order));
  tr.appendChild(cell(`#${order.id}`, 'num muted'));
  tr.appendChild(cell(order.customer_name));
  tr.appendChild(cell(order.item_name));
  tr.appendChild(cell(order.quantity, 'num'));
  tr.appendChild(cell(formatMoney(order.total_price), 'num price'));
  tr.appendChild(statusCell(order));
  tr.appendChild(cell(formatTime(order.created_at), 'muted nowrap'));

  const actionTd = document.createElement('td');
  actionTd.style.textAlign = 'right';
  actionTd.appendChild(actionButton(order));
  tr.appendChild(actionTd);
  return tr;
}

function renderOrders() {
  updateStats();
  const visible = orders.filter((order) => {
    const haystack = `${order.id} ${order.customer_name} ${order.item_name}`.toLowerCase();
    const matchesText = haystack.includes(searchTerm);
    const matchesFilter = activeFilter === 'all' || order.status === activeFilter;
    return matchesText && matchesFilter;
  });

  tbody.replaceChildren();
  if (visible.length === 0) {
    const message = orders.length === 0
      ? 'No orders yet. New orders from the customer app will land here.'
      : 'No orders match your search or filter.';
    tbody.appendChild(emptyRow(8, '🔔', message));
    return;
  }
  for (const order of visible) tbody.appendChild(rowFor(order));
}

async function loadOrders() {
  try {
    orders = await api('/api/orders');
    showError('');
    renderOrders();
    if (!$('detailModal').hidden) {
      const current = orders.find((o) => o.id === Number($('detailAdvance').dataset.id));
      if (current) fillDetail(current);
    }
  } catch (err) {
    tbody.replaceChildren(emptyRow(8, '⚠️', 'Could not load orders. Is the API running?'));
    showError(`Could not load orders: ${err.message}`);
  }
}

/** Set an order to any status — the core vendor action. */
async function setStatus(order, status, button) {
  if (order.status === status) return;
  if (button) button.disabled = true;
  try {
    await api(`/api/orders/${order.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    showToast(`Order #${order.id} → ${status}`);
    await loadOrders();
  } catch (err) {
    if (button) button.disabled = false;
    showToast(err.message, 'error');
  }
}

async function advance(order, button) {
  const next = NEXT_STATUS[order.status];
  if (next) await setStatus(order, next, button);
}

function fillDetail(order) {
  $('detailTitle').textContent = `Order #${order.id}`;
  $('detailSubtitle').textContent = `Placed ${formatTime(order.created_at)}`;
  $('detailCustomer').textContent = order.customer_name;
  $('detailItem').textContent = order.item_name;
  $('detailQty').textContent = String(order.quantity);
  $('detailTotal').textContent = formatMoney(order.total_price);
  $('detailPlaced').textContent = formatTime(order.created_at);
  $('detailStatus').replaceChildren(statusBadge(order.status));

  const timeline = $('detailTimeline');
  timeline.replaceChildren();
  const index = STAGES.indexOf(order.status);
  STAGES.forEach((stage, i) => {
    const step = document.createElement('div');
    step.className = `timeline-step ${i < index ? 'done' : i === index ? 'current' : 'future'}`;
    const dot = document.createElement('div');
    dot.className = 'dot';
    dot.textContent = i < index ? '✓' : String(i + 1);
    const body = document.createElement('div');
    const label = document.createElement('div');
    label.className = 'step-label';
    label.textContent = stage;
    const time = document.createElement('div');
    time.className = 'step-time';
    time.textContent = i < index ? 'Completed' : i === index ? 'In progress' : 'Upcoming';
    body.append(label, time);
    step.append(dot, body);
    timeline.appendChild(step);
  });

  // Explicit Pending / Preparing / Ready buttons inside the detail view.
  $('detailStatusControl').replaceChildren(statusOptions(order));

  const advanceButton = $('detailAdvance');
  advanceButton.dataset.id = order.id;
  const next = NEXT_STATUS[order.status];
  advanceButton.disabled = !next;
  advanceButton.textContent = next ? `Move to ${next} →` : '✓ Order complete';
}

function openDetail(order) {
  fillDetail(order);
  openModal('detailModal');
}

function exportCsv() {
  if (orders.length === 0) {
    showToast('No orders to export', 'error');
    return;
  }
  const rows = [['id', 'customer_name', 'item_id', 'item_name', 'quantity', 'total_price', 'status', 'created_at']];
  for (const o of orders) {
    rows.push([o.id, o.customer_name, o.item_id, o.item_name, o.quantity, o.total_price, o.status, o.created_at]);
  }
  const csv = rows.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `kitchen-orders-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
  showToast(`Exported ${orders.length} orders`);
}

$('orderSearch').addEventListener('input', (event) => {
  searchTerm = event.target.value.trim().toLowerCase();
  renderOrders();
});

$('orderFilters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  activeFilter = button.dataset.filter;
  $('orderFilters').querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b === button));
  renderOrders();
});

$('detailAdvance').addEventListener('click', (event) => {
  const id = Number(event.currentTarget.dataset.id);
  const order = orders.find((o) => o.id === id);
  if (order) advance(order, event.currentTarget);
});

$('refreshBtn').addEventListener('click', loadOrders);
$('exportBtn').addEventListener('click', exportCsv);

setInterval(() => {
  if (document.visibilityState === 'visible') loadOrders();
}, 15000);

document.addEventListener('visibilitychange', () => {
  const active = document.visibilityState === 'visible';
  $('liveDot').classList.toggle('paused', !active);
  $('headerDot').classList.toggle('paused', !active);
  $('sidebarStatus').textContent = active ? 'System online' : 'Paused';
  $('liveText').textContent = active ? 'Live · auto-refresh' : 'Paused · tab inactive';
});

loadOrders();


===== public/analytics.html =====

<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Analytics — Vendor Kitchen</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🍳</text></svg>">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div class="topbar-mobile">
    <button class="mobile-toggle" id="navToggle" aria-label="Open navigation">☰</button>
    <span class="mobile-title">Analytics</span>
  </div>
  <div class="sidebar-backdrop" id="sidebarBackdrop"></div>

  <div class="app-shell">
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="brand-mark">🍳</div>
        <div>
          <div class="brand-name" data-brand-name>Vendor Kitchen</div>
          <div class="brand-sub" data-brand-tagline>Control center</div>
        </div>
      </div>
      <div class="nav-label">Workspace</div>
      <nav class="nav">
        <a href="/"><span class="icon">📊</span>Overview</a>
        <a href="/menu"><span class="icon">🍽️</span>Menu Manager</a>
        <a href="/orders"><span class="icon">🔥</span>Kitchen Orders</a>
        <a href="/analytics" class="active"><span class="icon">📈</span>Analytics</a>
        <a href="/settings"><span class="icon">⚙️</span>Settings</a>
      </nav>
      <div class="sidebar-foot">
        <div class="status-line"><span class="pulse"></span><span>System online</span></div>
        <div class="clock" id="clock">--:--</div>
        <div class="foot-note" data-api-host>API · localhost:4001</div>
      </div>
    </aside>

    <main class="main">
      <div class="content">
        <div id="errorBanner" class="error-banner"></div>

        <div class="page-head">
          <div>
            <div class="eyebrow">Insights</div>
            <h1>Analytics</h1>
            <p class="subtitle">How your kitchen is performing, all in one place.</p>
          </div>
          <div class="head-actions">
            <span class="chip">📊 All time</span>
            <button class="btn btn-secondary" type="button" id="refreshBtn">↻ Refresh</button>
          </div>
        </div>

        <div class="stats">
          <div class="stat revenue"><div class="icon">💰</div><div class="value" id="anaRevenue">$0.00</div><div class="label">Total revenue</div></div>
          <div class="stat total"><div class="icon">📋</div><div class="value" id="anaOrders">0</div><div class="label">Total orders</div></div>
          <div class="stat preparing"><div class="icon">🧾</div><div class="value" id="anaAverage">$0.00</div><div class="label">Average order</div></div>
          <div class="stat ready"><div class="icon">🎯</div><div class="value" id="anaCompletion">0%</div><div class="label">Completion rate</div></div>
        </div>

        <div class="grid-2">
          <section class="card">
            <h2>Order distribution</h2>
            <p class="hint">Where orders sit in the pipeline.</p>
            <div class="donut-wrap" style="margin-top:18px">
              <div class="donut" id="distributionDonut" style="--p1:0%;--p2:0%">
                <div class="donut-center"><strong id="donutTotal">0</strong><span>orders</span></div>
              </div>
              <div class="legend">
                <div class="legend-item"><i style="background:var(--amber)"></i><span>Pending</span><strong id="legendPending">0</strong></div>
                <div class="legend-item"><i style="background:var(--blue)"></i><span>Preparing</span><strong id="legendPreparing">0</strong></div>
                <div class="legend-item"><i style="background:var(--green)"></i><span>Ready</span><strong id="legendReady">0</strong></div>
              </div>
            </div>
          </section>

          <section class="card">
            <h2>Orders · last 7 days</h2>
            <p class="hint">Daily order volume.</p>
            <div class="trend" id="trendBars" style="margin-top:18px"></div>
          </section>
        </div>

        <div class="grid-2">
          <section class="card">
            <h2>Best sellers</h2>
            <p class="hint">Meals ranked by revenue contributed.</p>
            <div class="bar-list" id="analyticsTopItems" style="margin-top:20px"></div>
          </section>

          <section class="card">
            <h2>Revenue · last 7 days</h2>
            <p class="hint">Daily takings.</p>
            <div class="bar-list" id="revenueBars" style="margin-top:20px"></div>
          </section>
        </div>
      </div>
    </main>
  </div>

  <div id="toasts"></div>
  <script src="/common.js"></script>
  <script src="/analytics.js"></script>
</body>
</html>


===== public/analytics.js =====

'use strict';

const $ = (id) => document.getElementById(id);

function lastSevenDays() {
  const now = new Date();
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

function renderBars(container, items, labelFor, valueFor, colorClass) {
  container.replaceChildren();
  if (items.length === 0) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'No data yet — this fills up as orders come in.';
    container.appendChild(p);
    return;
  }
  const max = Math.max(...items.map(valueFor), 1);
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'bar-item';
    const name = document.createElement('span');
    name.className = 'bar-name';
    name.textContent = labelFor(item);
    const value = document.createElement('span');
    value.className = 'bar-value';
    value.textContent = valueFor(item).toLocaleString();
    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('div');
    fill.className = `bar-fill ${colorClass || ''}`.trim();
    fill.style.width = `${(valueFor(item) / max) * 100}%`;
    track.appendChild(fill);
    row.append(name, value, track);
    container.appendChild(row);
  }
}

async function loadAnalytics() {
  try {
    const stats = await api('/api/stats');
    showError('');

    $('anaRevenue').textContent = formatMoney(stats.revenue.total);
    $('anaOrders').textContent = stats.orders.total;
    $('anaAverage').textContent = formatMoney(stats.revenue.average);
    const rate = stats.orders.total ? Math.round((stats.orders.ready / stats.orders.total) * 100) : 0;
    $('anaCompletion').textContent = `${rate}%`;

    const total = Math.max(1, stats.orders.total);
    const p1 = (stats.orders.pending / total) * 100;
    const p2 = p1 + (stats.orders.preparing / total) * 100;
    $('distributionDonut').style.setProperty('--p1', `${p1}%`);
    $('distributionDonut').style.setProperty('--p2', `${p2}%`);
    $('donutTotal').textContent = stats.orders.total;
    $('legendPending').textContent = stats.orders.pending;
    $('legendPreparing').textContent = stats.orders.preparing;
    $('legendReady').textContent = stats.orders.ready;

    // 7-day volume, including days with no orders
    const byDay = new Map(stats.daily.map((d) => [d.day, d.orders]));
    const revenueByDay = new Map(stats.daily.map((d) => [d.day, d.revenue]));
    const days = lastSevenDays();
    const trend = $('trendBars');
    trend.replaceChildren();
    const maxOrders = Math.max(1, ...days.map((d) => byDay.get(d) || 0));
    for (const day of days) {
      const count = byDay.get(day) || 0;
      const col = document.createElement('div');
      col.className = 'trend-col';
      const value = document.createElement('span');
      value.className = 'trend-value';
      value.textContent = count;
      const bar = document.createElement('div');
      bar.className = `trend-bar ${count === 0 ? 'zero' : ''}`;
      bar.style.height = count ? `${Math.max(8, (count / maxOrders) * 70)}%` : '3px';
      bar.title = `${day}: ${count} order${count === 1 ? '' : 's'}`;
      const label = document.createElement('span');
      label.className = 'trend-label';
      label.textContent = new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
      col.append(value, bar, label);
      trend.appendChild(col);
    }

    renderBars($('analyticsTopItems'), stats.topItems, (i) => i.item_name, (i) => Math.round(i.revenue), '');
    renderBars(
      $('revenueBars'),
      days.map((day) => ({ day, revenue: Math.round(revenueByDay.get(day) || 0) })),
      (i) => new Date(`${i.day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
      (i) => i.revenue,
      'green'
    );
  } catch (err) {
    showError(`Could not load analytics: ${err.message}`);
  }
}

$('refreshBtn').addEventListener('click', loadAnalytics);
loadAnalytics();


===== public/settings.html =====

<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Settings — Vendor Kitchen</title>
  <link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🍳</text></svg>">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div class="topbar-mobile">
    <button class="mobile-toggle" id="navToggle" aria-label="Open navigation">☰</button>
    <span class="mobile-title">Settings</span>
  </div>
  <div class="sidebar-backdrop" id="sidebarBackdrop"></div>

  <div class="app-shell">
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="brand-mark">🍳</div>
        <div>
          <div class="brand-name" data-brand-name>Vendor Kitchen</div>
          <div class="brand-sub" data-brand-tagline>Control center</div>
        </div>
      </div>
      <div class="nav-label">Workspace</div>
      <nav class="nav">
        <a href="/"><span class="icon">📊</span>Overview</a>
        <a href="/menu"><span class="icon">🍽️</span>Menu Manager</a>
        <a href="/orders"><span class="icon">🔥</span>Kitchen Orders</a>
        <a href="/analytics"><span class="icon">📈</span>Analytics</a>
        <a href="/settings" class="active"><span class="icon">⚙️</span>Settings</a>
      </nav>
      <div class="sidebar-foot">
        <div class="status-line"><span class="pulse"></span><span>System online</span></div>
        <div class="clock" id="clock">--:--</div>
        <div class="foot-note" data-api-host>API · localhost:4001</div>
      </div>
    </aside>

    <main class="main">
      <div class="content">
        <div id="errorBanner" class="error-banner"></div>

        <div class="page-head">
          <div>
            <div class="eyebrow">Preferences</div>
            <h1>Settings</h1>
            <p class="subtitle">Personalize your workspace and check the kitchen connection.</p>
          </div>
        </div>

        <div class="grid-2">
          <section class="card">
            <h2>Workspace profile</h2>
            <p class="hint">Shown in the sidebar on every page. Stored in this browser.</p>
            <div class="setting-row">
              <div class="setting-info"><strong>Kitchen name</strong><p>Your brand in the sidebar.</p></div>
              <div class="setting-control"><input id="brandInput" type="text" maxlength="40" placeholder="Vendor Kitchen"><button class="btn btn-small btn-primary" id="brandSave" type="button" style="margin-left:6px">Save</button></div>
            </div>
            <div class="setting-row">
              <div class="setting-info"><strong>Tagline</strong><p>A short line under the name.</p></div>
              <div class="setting-control"><input id="taglineInput" type="text" maxlength="40" placeholder="Control center"><button class="btn btn-small btn-primary" id="taglineSave" type="button" style="margin-left:6px">Save</button></div>
            </div>
          </section>

          <section class="card">
            <h2>Appearance</h2>
            <p class="hint">Choose the look that suits your kitchen.</p>
            <div class="setting-row">
              <div class="setting-info"><strong>Theme</strong><p>Light for bright kitchens, dark for night service.</p></div>
              <div class="setting-control">
                <div class="theme-switch" id="themeSwitch">
                  <button type="button" data-theme="light">☀ Light</button>
                  <button type="button" data-theme="dark">☾ Dark</button>
                </div>
              </div>
            </div>
            <div class="setting-row">
              <div class="setting-info"><strong>Service hours</strong><p>Displayed for your reference (stored locally).</p></div>
              <div class="setting-control"><input id="openTime" type="text" placeholder="11:00" style="max-width:90px"><span class="muted">–</span><input id="closeTime" type="text" placeholder="22:00" style="max-width:90px"><button class="btn btn-small btn-primary" id="hoursSave" type="button" style="margin-left:6px">Save</button></div>
            </div>
          </section>
        </div>

        <div class="grid-2">
          <section class="card">
            <h2>API connection</h2>
            <p class="hint">The vendor service that powers every screen.</p>
            <div class="setting-row">
              <div class="setting-info"><strong>Status</strong><p id="healthStatus">Checking…</p></div>
              <button class="btn btn-small btn-secondary" id="testBtn" type="button">Test connection</button>
            </div>
            <p class="section-title" style="margin-top:22px">Main endpoints</p>
            <div class="endpoint-list">
              <div class="endpoint"><span class="method">GET</span><code>/api/menu</code><span class="muted" style="margin-left:auto">customer app</span></div>
              <div class="endpoint"><span class="method">POST</span><code>/api/orders</code><span class="muted" style="margin-left:auto">new orders</span></div>
              <div class="endpoint"><span class="method">PATCH</span><code>/api/orders/:id/status</code></div>
              <div class="endpoint"><span class="method">GET</span><code>/api/stats</code><span class="muted" style="margin-left:auto">analytics</span></div>
            </div>
            <p style="margin:18px 0 0"><a class="btn btn-small btn-secondary" href="/api" target="_blank">Open full API docs ↗</a></p>
          </section>

          <section class="card">
            <h2>Data &amp; preferences</h2>
            <p class="hint">Local settings are kept in your browser; orders and menu items live in SQLite.</p>
            <div class="setting-row">
              <div class="setting-info"><strong>Local preferences</strong><p>Reset name, tagline, theme and hours to defaults.</p></div>
              <button class="btn btn-small btn-danger" id="resetPrefs" type="button">Reset preferences</button>
            </div>
            <div class="setting-row">
              <div class="setting-info"><strong>Database</strong><p><code>data/vendor.db</code> · created automatically on first run.</p></div>
              <span class="chip" id="dbChip">SQLite</span>
            </div>
            <div class="setting-row">
              <div class="setting-info"><strong>Customer app</strong><p><code>http://localhost:4002</code> is allowed by CORS.</p></div>
              <span class="chip"><span class="pulse"></span>Enabled</span>
            </div>
          </section>
        </div>
      </div>
    </main>
  </div>

  <div id="toasts"></div>
  <script src="/common.js"></script>
  <script src="/settings.js"></script>
</body>
</html>


===== public/settings.js =====

'use strict';

const $ = (id) => document.getElementById(id);
const KEYS = {
  theme: 'vk.theme', name: 'vk.brand', tagline: 'vk.tagline',
  open: 'vk.open', close: 'vk.close',
};

function syncThemeButtons() {
  document.querySelectorAll('#themeSwitch button').forEach((button) => {
    button.classList.toggle('active', button.dataset.theme === document.documentElement.dataset.theme);
  });
}

function loadPreferences() {
  $('brandInput').value = localStorage.getItem(KEYS.name) || 'Vendor Kitchen';
  $('taglineInput').value = localStorage.getItem(KEYS.tagline) || 'Control center';
  $('openTime').value = localStorage.getItem(KEYS.open) || '11:00';
  $('closeTime').value = localStorage.getItem(KEYS.close) || '22:00';
  syncThemeButtons();
}

$('themeSwitch').addEventListener('click', (event) => {
  const button = event.target.closest('[data-theme]');
  if (!button) return;
  const theme = button.dataset.theme;
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(KEYS.theme, theme);
  syncThemeButtons();
  showToast(`${theme === 'dark' ? 'Dark' : 'Light'} theme applied`);
});

$('brandSave').addEventListener('click', () => {
  const name = $('brandInput').value.trim() || 'Vendor Kitchen';
  localStorage.setItem(KEYS.name, name);
  document.querySelectorAll('[data-brand-name]').forEach((el) => { el.textContent = name; });
  showToast(`Kitchen renamed to ${name}`);
});

$('taglineSave').addEventListener('click', () => {
  const tagline = $('taglineInput').value.trim() || 'Control center';
  localStorage.setItem(KEYS.tagline, tagline);
  document.querySelectorAll('[data-brand-tagline]').forEach((el) => { el.textContent = tagline; });
  showToast('Tagline updated');
});

$('hoursSave').addEventListener('click', () => {
  localStorage.setItem(KEYS.open, $('openTime').value.trim() || '11:00');
  localStorage.setItem(KEYS.close, $('closeTime').value.trim() || '22:00');
  showToast('Service hours saved');
});

$('testBtn').addEventListener('click', async () => {
  const button = $('testBtn');
  button.disabled = true;
  $('healthStatus').textContent = 'Testing…';
  try {
    await api('/api/health');
    $('healthStatus').textContent = `Connected · API responding on ${location.host}`;
    showToast('API connection healthy');
  } catch (err) {
    $('healthStatus').textContent = `Offline (${err.message})`;
    showToast('Could not reach the API', 'error');
  } finally {
    button.disabled = false;
  }
});

$('resetPrefs').addEventListener('click', () => {
  Object.values(KEYS).forEach((key) => localStorage.removeItem(key));
  document.documentElement.dataset.theme = 'light';
  document.querySelectorAll('[data-brand-name]').forEach((el) => { el.textContent = 'Vendor Kitchen'; });
  document.querySelectorAll('[data-brand-tagline]').forEach((el) => { el.textContent = 'Control center'; });
  loadPreferences();
  showToast('Preferences reset to defaults');
});

loadPreferences();
$('testBtn').click();

// Show which database is backing this deployment.
api('/api').then((docs) => {
  $('dbChip').textContent = docs.database === 'hosted Postgres' ? 'Postgres' : 'SQLite';
}).catch(() => {});


===== README.md =====

# Vendor Kitchen — Developer 1

Vendor website, SQLite database and REST API for the IFT project.

- **🌐 Live site (Vercel):** https://vendor-kitchen-ift.vercel.app
- **Local vendor API + website:** `http://localhost:4001`
- **Customer app (Developer 2):** `http://localhost:4002` — allowed by CORS

## Run it

No dependencies to install — everything uses Node built-ins (Node 22.5+).

```bash
npm start
# or: node server.js
```

Then open:

| Page | URL | What it does |
| --- | --- | --- |
| Overview | http://localhost:4001/ | Revenue, live pipeline, recent orders, top sellers, system status |
| Menu Manager | http://localhost:4001/menu | Add, search, filter, edit, hide and remove meals |
| Kitchen Orders | http://localhost:4001/orders | Searchable order queue, status filters, detail view, CSV export |
| Analytics | http://localhost:4001/analytics | Revenue, order distribution, 7-day trends, best sellers |
| Settings | http://localhost:4001/settings | Branding, light/dark theme, hours, API connection check |
| API self-documentation | http://localhost:4001/api | Full endpoint list |
| Health check | http://localhost:4001/api/health | Simple `{"ok":true}` |

The database is created automatically at `data/vendor.db` and seeded with a few sample meals on first run. Delete that file to reset everything.

## API contract for Developer 2

All responses are JSON. Base URL: `http://localhost:4001`.

### `GET /api/menu`
List of **available** meals only (this is what the customer app should show).

```json
[{ "id": 1, "name": "Margherita Pizza", "price": 12.5, "is_available": true }]
```

### `POST /api/menu`
Vendor adds a meal. Body: `{ "name": "Chicken Curry", "price": 13.5, "is_available": true }`
(`is_available` is optional, defaults to `true`). Returns `201` and the created item.

### `POST /api/orders` ⭐ customer places an order
Body:

```json
{
  "customer_name": "Alice",
  "item_id": 1,
  "item_name": "Margherita Pizza",
  "quantity": 2,
  "total_price": 25
}
```

`quantity` defaults to `1`. `total_price` defaults to the menu item's price × quantity. Returns `201` with the saved order, including its generated `id` and `status: "Pending"`:

```json
{
  "id": 1,
  "customer_name": "Alice",
  "item_id": 1,
  "item_name": "Margherita Pizza",
  "quantity": 2,
  "total_price": 25,
  "status": "Pending",
  "created_at": "2026-12-03 12:00:00"
}
```

### `GET /api/orders`
All orders, newest first (used by the Kitchen Dashboard).

### `GET /api/orders/:id`
One order by id — useful when a customer checks their order status. Returns `404` if missing.

### `PATCH /api/orders/:id/status`
Body: `{ "status": "Preparing" }` (one of `Pending`, `Preparing`, `Ready`). Returns the updated order.

### Extra endpoints (for the vendor site)
| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/stats` | Aggregated orders, revenue, menu counts, top items and 7-day trend (powers Overview & Analytics) |
| `GET` | `/api/menu/all` | All meals, including hidden ones, for the Menu Manager |
| `GET` | `/api/menu/:id` | A single meal |
| `PATCH` | `/api/menu/:id` | `{ name?, price?, is_available? }` edits a meal |
| `DELETE` | `/api/menu/:id` | Removes a meal |
| `PATCH` | `/api/menu/:id/available` | `{ "is_available": false }` toggles a meal on/off |

### Errors
Errors return a JSON body like `{ "error": "Order not found" }` with an appropriate HTTP status (`400`, `404`, `405`, `413`, `500`). All endpoints handle `OPTIONS` preflight for the allowed origins.

### CORS
`http://localhost:4002` and `http://127.0.0.1:4002` are allowed by default, with methods `GET, POST, PATCH, DELETE, OPTIONS` and header `Content-Type`. Add more origins with an environment variable:

```bash
ALLOWED_ORIGINS=http://localhost:5173,http://192.168.1.5:4002 npm start
```

## Database

`data/vendor.db` (SQLite via built-in `node:sqlite`), initialized by `db.js`:

- **menu_items** — `id`, `name`, `price`, `is_available` (stored as 1/0, returned as JSON booleans)
- **orders** — `id`, `customer_name`, `item_id`, `item_name`, `quantity`, `total_price`, `status` (default `Pending`), plus `created_at` for display

A CHECK constraint restricts statuses to `Pending`, `Preparing`, `Ready`.

## Deployment (Vercel)

Live at **https://vendor-kitchen-ift.vercel.app**.

- `vercel.json` rewrites the five pages and all `/api/*` requests to the serverless function in `api/index.js`.
- On Vercel, `DATABASE_URL` (Neon Postgres) is injected by the connected marketplace integration, so `db.js` selects `db-postgres.js` and data persists.
- Locally, without `DATABASE_URL`, `db.js` selects `db-sqlite.js` and uses `data/vendor.db`.
- Redeploy after changes with `vercel deploy --prod --yes`.

## Files

```
server.js          REST API + static file server
db.js              SQLite schema and queries
public/
  dashboard.html   Overview page
  menu.html        Menu Manager page (alias: /menu)
  orders.html      Kitchen Orders Dashboard
  analytics.html   Analytics page
  settings.html    Settings page
  common.js        shared API, modal, theme and navigation helpers
  dashboard.js     overview logic
  menu.js          menu page logic
  orders.js        order queue logic
  analytics.js     charts and reports logic
  settings.js      preferences logic
  styles.css       shared design system (light + dark)
data/vendor.db     generated on first run
```


===== .gitignore =====

data/*.db
data/*.db-shm
data/*.db-wal
node_modules/

.vercel
.env*

