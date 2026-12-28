'use strict';

/**
 * ============================================================================
 *  VENDOR KITCHEN — COMPLETE SOURCE (copy this ONE file)
 *  Run:  node vendor-kitchen-complete.js
 *  Port: http://localhost:4005      (no npm install needed)
 *
 *  PART 1 ... DATABASE SCHEMA / MODELS
 *              SQL tables for menu_items, orders, order_items + relationships
 *
 *  PART 2 ... BACKEND API ROUTES & ORDER LOGIC
 *              route definitions, controllers, totals, stock check, status
 *
 *  PART 3 ... FRONTEND API CALLS (BOTH APPS) + REFRESH/POLLING
 *              Customer App fetch helpers, Kitchen App fetch helpers, polling
 * ============================================================================
 */

const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 4005;
const API_BASE = `http://localhost:${PORT}`;

/* ===========================================================================
   PART 1 — DATABASE SCHEMA / MODELS
   =========================================================================== */

const SCHEMA_SQL = `
-- The vendor's meals --------------------------------------
CREATE TABLE IF NOT EXISTS menu_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  price        REAL    NOT NULL CHECK (price >= 0),
  is_available INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1))
);

-- One order placed by one customer ------------------------
CREATE TABLE IF NOT EXISTS orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_name TEXT    NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'Pending'
                    CHECK (status IN ('Pending', 'Preparing', 'Ready')),
  total_price   REAL    NOT NULL DEFAULT 0 CHECK (total_price >= 0),
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- The meals inside that order (line items) ----------------
CREATE TABLE IF NOT EXISTS order_items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   INTEGER NOT NULL,
  item_id    INTEGER NOT NULL,
  item_name  TEXT    NOT NULL,
  quantity   INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  unit_price REAL    NOT NULL DEFAULT 0 CHECK (unit_price >= 0),

  CONSTRAINT fk_order_items_order
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_order_items_item
    FOREIGN KEY (item_id)  REFERENCES menu_items(id)
);

CREATE INDEX IF NOT EXISTS idx_orders_status   ON orders(status);
CREATE INDEX IF NOT EXISTS idx_order_items_ord ON order_items(order_id);
`;

// CHECK rules live in the DDL, not in PRAGMA output, so list them here.
const CHECKS = {
  'menu_items.price': 'CHECK (price >= 0)',
  'menu_items.is_available': 'CHECK (is_available IN (0, 1))',
  'orders.status': "CHECK (status IN ('Pending', 'Preparing', 'Ready'))",
  'orders.total_price': 'CHECK (total_price >= 0)',
  'order_items.quantity': 'CHECK (quantity >= 1)',
  'order_items.unit_price': 'CHECK (unit_price >= 0)',
};

const db = new DatabaseSync(':memory:');
db.exec(SCHEMA_SQL);

function describeTable(name) {
  const columns = db.prepare(`PRAGMA table_info(${name})`).all();
  const fks = db.prepare(`PRAGMA foreign_key_list(${name})`).all();

  console.log(`\n${'='.repeat(74)}`);
  console.log(`TABLE: ${name}   (${columns.length} fields)`);
  console.log('='.repeat(74));
  console.log('  ' + 'FIELD'.padEnd(16) + 'TYPE'.padEnd(22) + 'NULL'.padEnd(7) +
              'DEFAULT'.padEnd(17) + 'CONSTRAINT');
  console.log('  ' + '-'.repeat(72));

  for (const col of columns) {
    const c = [];
    if (col.pk) c.push('PRIMARY KEY');
    if (col.notnull) c.push('NOT NULL');
    console.log('  ' + col.name.padEnd(16) + (col.type || '—').padEnd(22) +
                (col.notnull ? 'NO' : 'YES').padEnd(7) +
                String(col.dflt_value ?? '—').padEnd(17) + (c.join(', ') || '—'));

    const check = CHECKS[`${name}.${col.name}`];
    if (check) console.log(`      └─ ${check}`);
    for (const fk of fks) {
      if (fk.from === col.name) {
        console.log(`      └─ FOREIGN KEY -> ${fk.table}(${fk.to})  [ON DELETE ${fk.on_delete}]`);
      }
    }
  }
}

function showSchema() {
  console.log('\nPART 1 — DATABASE SCHEMA / MODELS');
  for (const t of ['menu_items', 'orders', 'order_items']) describeTable(t);

  console.log(`\n${'='.repeat(74)}`);
  console.log('RELATIONSHIPS');
  console.log('='.repeat(74));
  const rows = [
    ['menu_items', '1',          'order_items', 'menu_items.id = order_items.item_id'],
    ['orders',     '1',          'order_items', 'orders.id     = order_items.order_id'],
    ['menu_items', 'many',       'orders',      'menu_items.id = orders.item_id (snapshot)'],
  ];
  const head = '  ' + 'PARENT'.padEnd(15) + '  ' + 'SIDE'.padEnd(12) +
               ' ' + 'CHILD'.padEnd(15) + ' ' + 'JOIN ON';
  console.log('\n' + head);
  console.log('  ' + '-'.repeat(head.length - 2));
  for (const [a, b, c, d] of rows) {
    console.log(`  ${a.padEnd(15)}  ${b.padEnd(12)} ${c.padEnd(15)} ${d}`);
  }
  console.log('\n  • One menu_item can appear in many order_items.');
  console.log('  • One order can contain many order_items.');
  console.log('  • Deleting an order CASCADES and removes its order_items.');
}

/** Model object — the shape returned by the API. */
function orderModel(row) {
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

function menuModel(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    price: Number(row.price),
    is_available: Boolean(row.is_available),
  };
}

// Seed the meals the kitchen starts with.
const SEED_MEALS = [
  ['Margherita Pizza', 12.5],
  ['Spaghetti Carbonara', 14.0],
  ['Caesar Salad', 8.0],
  ['Chocolate Cake', 6.5],
  ['Iced Lemonade', 3.0],
];
{
  const insert = db.prepare('INSERT INTO menu_items (name, price) VALUES (?, ?)');
  for (const [name, price] of SEED_MEALS) insert.run(name, price);
}

/* ===========================================================================
   PART 2 — BACKEND API ROUTES & ORDER LOGIC
   =========================================================================== */

const VALID_STATUSES = ['Pending', 'Preparing', 'Ready'];

const ROUTES = [
  { method: 'GET',   path: '/api/health',           handler: 'health',        description: 'Liveness check' },
  { method: 'GET',   path: '/api/menu',             handler: 'listMenu',      description: 'Fetch menu items available to customers' },
  { method: 'GET',   path: '/api/menu/all',         handler: 'listAllMenu',   description: 'Fetch every menu item (vendor view)' },
  { method: 'GET',   path: '/api/menu/:id',         handler: 'getMenuItem',   description: 'Fetch one menu item' },
  { method: 'POST',  path: '/api/menu',             handler: 'addMeal',       description: 'Add a meal' },
  { method: 'PATCH', path: '/api/menu/:id/available', handler: 'setAvailable', description: 'Show or hide a meal (stock availability)' },
  { method: 'DELETE',path: '/api/menu/:id',         handler: 'removeMeal',    description: 'Delete a meal' },
  { method: 'POST',  path: '/api/orders',           handler: 'placeOrder',    description: 'Place an order: validate, stock check, calc total' },
  { method: 'GET',   path: '/api/orders',           handler: 'listOrders',    description: 'Fetch all orders (newest first)' },
  { method: 'GET',   path: '/api/orders/:id',       handler: 'getOrder',      description: 'Fetch one order' },
  { method: 'PATCH', path: '/api/orders/:id/status', handler: 'updateStatus', description: 'Update status Pending -> Preparing -> Ready' },
];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function toText(v, f) {
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `"${f}" is required and must be a non-empty string`);
  return v.trim();
}
function toNumber(v, f, { min, integer = false } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, `"${f}" must be a number`);
  if (integer && !Number.isInteger(n)) throw new HttpError(400, `"${f}" must be a whole number`);
  if (min !== undefined && n < min) throw new HttpError(400, `"${f}" must be at least ${min}`);
  return n;
}
/** Money is rounded to 2dp so totals never drift. */
function calculateTotal(unitPrice, quantity) {
  return Math.round(unitPrice * quantity * 100) / 100;
}

/* ---- controllers / service -------------------------------------------- */

const service = {

  /* ---- fetching the menu ---- */
  listMenu() {
    return db.prepare('SELECT * FROM menu_items WHERE is_available = 1 ORDER BY id')
             .all().map(menuModel);
  },
  listAllMenu() {
    return db.prepare('SELECT * FROM menu_items ORDER BY id').all().map(menuModel);
  },
  getMenuItem(id) {
    const row = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(id);
    if (!row) throw new HttpError(404, 'Menu item not found');
    return menuModel(row);
  },

  /* ---- menu writes ---- */
  addMeal(body) {
    const name = toText(body.name, 'name');
    const price = toNumber(body.price, 'price', { min: 0 });
    const available = body.is_available === undefined ? true : Boolean(body.is_available);
    const info = db.prepare('INSERT INTO menu_items (name, price, is_available) VALUES (?, ?, ?)')
                   .run(name, price, available ? 1 : 0);
    return { status: 201, body: this.getMenuItem(Number(info.lastInsertRowid)) };
  },
  setAvailable(id, body) {
    this.getMenuItem(id);
    if (body.is_available === undefined) throw new HttpError(400, '"is_available" is required (boolean)');
    db.prepare('UPDATE menu_items SET is_available = ? WHERE id = ?')
      .run(body.is_available ? 1 : 0, id);
    return { status: 200, body: this.getMenuItem(id) };
  },
  removeMeal(id) {
    this.getMenuItem(id);
    db.prepare('DELETE FROM menu_items WHERE id = ?').run(id);
    return { status: 200, body: { deleted: true, id } };
  },

  /* ---- placing an order: validate -> stock check -> total ---- */
  placeOrder(body) {
    const customer_name = toText(body.customer_name, 'customer_name');
    const item_id = toNumber(body.item_id, 'item_id', { min: 1, integer: true });
    const item = db.prepare('SELECT * FROM menu_items WHERE id = ?').get(item_id);
    if (!item) throw new HttpError(404, 'Menu item not found');

    const item_name = body.item_name !== undefined ? toText(body.item_name, 'item_name') : item.name;
    const quantity = body.quantity !== undefined
      ? toNumber(body.quantity, 'quantity', { min: 1, integer: true }) : 1;

    // STOCK AVAILABILITY CHECK — can't order a hidden/sold-out meal
    if (!item.is_available) throw new HttpError(409, `"${item.name}" is not available right now`);

    // CALCULATE THE TOTAL
    let total_price = calculateTotal(item.price, quantity);
    if (body.total_price !== undefined) total_price = toNumber(body.total_price, 'total_price', { min: 0 });

    const orderInfo = db.prepare(
      'INSERT INTO orders (customer_name, status, total_price) VALUES (?, \'Pending\', ?)'
    ).run(customer_name, total_price);
    const order_id = Number(orderInfo.lastInsertRowid);

    db.prepare(
      'INSERT INTO order_items (order_id, item_id, item_name, quantity, unit_price) VALUES (?, ?, ?, ?, ?)'
    ).run(order_id, item_id, item_name, quantity, item.price);

    return { status: 201, body: this.getOrder(order_id) };
  },

  /* ---- fetching orders (orders joined with their line items) ---- */
  _orderRows(where = '', params = []) {
    return db.prepare(
      `SELECT o.id, o.customer_name, o.status, o.total_price, o.created_at,
              oi.item_id, oi.item_name, oi.quantity, oi.unit_price
       FROM orders o
       JOIN order_items oi ON oi.order_id = o.id
       ${where}
       ORDER BY o.id DESC`
    ).all(...params).map(orderModel);
  },
  listOrders() { return this._orderRows(); },
  getOrder(id) {
    const rows = this._orderRows('WHERE o.id = ?', [id]);
    if (!rows.length) throw new HttpError(404, 'Order not found');
    return rows[0];
  },

  /* ---- updating order status ---- */
  updateStatus(id, body) {
    if (!VALID_STATUSES.includes(body.status)) {
      throw new HttpError(400, '"status" must be Pending, Preparing, or Ready');
    }
    const found = db.prepare('SELECT id FROM orders WHERE id = ?').get(id);
    if (!found) throw new HttpError(404, 'Order not found');
    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(body.status, id);
    return { status: 200, body: this.getOrder(id) };
  },
};

const handlers = {
  health:       () => ({ status: 200, body: { ok: true, service: 'vendor-kitchen-api' } }),
  listMenu:     () => ({ status: 200, body: service.listMenu() }),
  listAllMenu:  () => ({ status: 200, body: service.listAllMenu() }),
  getMenuItem:  ({ params }) => ({ status: 200, body: service.getMenuItem(Number(params.id)) }),
  addMeal:      ({ body })    => service.addMeal(body),
  setAvailable: ({ params, body }) => service.setAvailable(Number(params.id), body),
  removeMeal:   ({ params })  => service.removeMeal(Number(params.id)),
  placeOrder:   ({ body })    => service.placeOrder(body),
  listOrders:   () => ({ status: 200, body: service.listOrders() }),
  getOrder:     ({ params })  => ({ status: 200, body: service.getOrder(Number(params.id)) }),
  updateStatus: ({ params, body }) => service.updateStatus(Number(params.id), body),
};

/* ---- router: matches /api/orders/:id/status style paths ---------------- */

function matchRoute(method, pathname) {
  for (const route of ROUTES) {
    if (route.method !== method) continue;
    const a = route.path.split('/');
    const b = pathname.split('/');
    if (a.length !== b.length) continue;

    const params = {};
    let ok = true;
    for (let i = 0; i < a.length; i++) {
      if (a[i].startsWith(':')) params[a[i].slice(1)] = b[i];
      else if (a[i] !== b[i]) { ok = false; break; }
    }
    if (ok) return { route, params };
  }
  return null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) reject(new HttpError(413, 'Request body too large'));
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); }
      catch { reject(new HttpError(400, 'Request body must be valid JSON')); }
    });
    req.on('error', reject);
  });
}

async function handleRequest(req, res) {
  const url = new URL(req.url, API_BASE);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  // CORS — Developer 2's customer app on :4002
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const send = (status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload, null, 2));
  };

  try {
    const matched = matchRoute(req.method, pathname);
    if (!matched) return send(404, { error: 'API endpoint not found' });
    const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
    const result = await handlers[matched.route.handler]({ params: matched.params, body });
    return send(result.status, result.body);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error('[server]', err);
    return send(status, { error: status === 500 ? 'Internal server error' : err.message });
  }
}

function showRoutes() {
  console.log(`\n\nPART 2 — BACKEND API ROUTES & ORDER LOGIC`);
  console.log('='.repeat(94));
  console.log('  ' + 'METHOD'.padEnd(8) + 'PATH'.padEnd(30) + 'HANDLER'.padEnd(15) + 'DESCRIPTION');
  console.log('  ' + '-'.repeat(92));
  for (const r of ROUTES) {
    console.log('  ' + r.method.padEnd(8) + r.path.padEnd(30) + r.handler.padEnd(15) + r.description);
  }
  console.log('='.repeat(94));
}

/* ===========================================================================
   PART 3 — FRONTEND API CALLS (BOTH APPS) + REFRESH / POLLING
   =========================================================================== */

/** Shared fetch wrapper — identical to public/common.js. */
async function api(path, options = {}) {
  const res = await fetch(API_BASE + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty response */ }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

/* ---- 🛒 CUSTOMER APP (Developer 2) ---------------------------------- */

const customerApi = {
  /** Fetch the menu — available meals only. */
  fetchMenu: () => api('/api/menu'),

  /** Place an order; total is calculated before sending. */
  async placeOrder({ customerName, itemId, itemName, quantity = 1, unitPrice }) {
    const total = calculateTotal(unitPrice, quantity);           // calculate total
    return api('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        customer_name: customerName,
        item_id: itemId,
        item_name: itemName,
        quantity,
        total_price: total,
      }),
    });
  },

  /** Fetch one order — shows the customer their status. */
  fetchOrder: (id) => api('/api/orders/' + id),

  /** Fetch several orders at once (the customer's saved order ids). */
  async fetchMyOrders(ids) {
    return Promise.all(ids.map((id) =>
      this.fetchOrder(id).catch((err) => ({ id, error: err.message }))));
  },
};

/* ---- 👨‍🍳 KITCHEN APP (Developer 1) ---------------------------------- */

const kitchenApi = {
  fetchOrders: () => api('/api/orders'),
  fetchMenu:   () => api('/api/menu/all'),
  fetchStats:  () => api('/api/stats'),

  /** Update an order status: Pending -> Preparing -> Ready. */
  setStatus(orderId, status) {
    return api(`/api/orders/${orderId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  addMeal: (name, price) => api('/api/menu', {
    method: 'POST',
    body: JSON.stringify({ name, price, is_available: true }),
  }),

  setAvailability: (id, on) => api(`/api/menu/${id}/available`, {
    method: 'PATCH',
    body: JSON.stringify({ is_available: on }),
  }),

  removeMeal: (id) => api('/api/menu/' + id, { method: 'DELETE' }),
};

/* ---- REFRESH / POLLING ------------------------------------------------ */

const POLL = {
  CUSTOMER_ORDERS_MS: 5000,    // customer checks my orders every 5s
  CUSTOMER_MENU_MS: 15000,     // customer refreshes the menu every 15s
  KITCHEN_QUEUE_MS: 15000,     // kitchen refreshes the queue every 15s
};

// In the browser this is document.visibilityState; faked here so you can
// watch the pause behaviour.
let visibility = 'visible';
const isVisible = () => visibility === 'visible';
function visibilityChange(state) {
  visibility = state;
  log('VISIBILITY', state === 'visible' ? 'resumed polling' : 'paused polling (tab hidden)');
}

/** Customer: refresh my order status. Returns null while paused. */
async function pollCustomerOrders(ids) {
  if (!isVisible()) return null;
  return customerApi.fetchMyOrders(ids);
}
/** Customer: refresh the menu. Returns null while paused. */
async function pollCustomerMenu() {
  if (!isVisible()) return null;
  return customerApi.fetchMenu();
}
/** Kitchen: refresh the order queue. Returns null while paused. */
async function pollKitchenQueue() {
  if (!isVisible()) return null;
  return kitchenApi.fetchOrders();
}

/** Start both apps polling. Returns { stop() }. */
function startPolling(ids, overrides = {}) {
  const cMs = overrides.customerOrdersMs || POLL.CUSTOMER_ORDERS_MS;
  const kMs = overrides.kitchenQueueMs || POLL.KITCHEN_QUEUE_MS;

  const timers = [
    setInterval(() => pollCustomerOrders(ids)
      .then((rows) => log('POLL', `customer orders  → ${describeOrders(rows)}`))
      .catch((err) => log('POLL', `customer orders failed: ${err.message}`, true)),
    cMs),

    setInterval(() => pollKitchenQueue()
      .then((rows) => log('POLL', `kitchen queue   → ${describeOrders(rows)}`))
      .catch((err) => log('POLL', `kitchen queue failed: ${err.message}`, true)),
    kMs),
  ];
  return { stop: () => timers.forEach(clearInterval) };
}

/* ---- logging helpers -------------------------------------------------- */

function log(scope, message, isError) {
  console.log(`  [${String(scope).padEnd(10)}] ${isError ? '✗ ' : ''}${message}`);
}
function describeOrders(rows) {
  if (rows === null || rows === undefined) return 'paused (tab hidden)';
  if (!Array.isArray(rows) || !rows.length) return '0 orders';
  return rows.map((o) => o.error ? `#${o.id} error` : `#${o.id} ${o.status}`).join(', ');
}
const money = (n) => '$' + Number(n || 0).toFixed(2);

/* ===========================================================================
   DEMO — runs all three parts end to end
   =========================================================================== */

function showJoin() {
  console.log(`\n${'='.repeat(74)}`);
  console.log('LIVE JOIN: orders → order_items → menu_items');
  console.log('='.repeat(74));
  const rows = db.prepare(`
    SELECT o.id AS order_id, o.customer_name, o.status, oi.item_name,
           oi.quantity, oi.unit_price, m.id AS menu_id
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    JOIN menu_items  m  ON m.id        = oi.item_id
    ORDER BY o.id, oi.id
  `).all();

  const head = '  ' + 'ORDER'.padEnd(7) + 'CUSTOMER'.padEnd(15) + 'STATUS'.padEnd(10) +
               'MEAL'.padEnd(21) + 'QTY'.padEnd(6) + 'PRICE'.padEnd(7) + 'MENU#';
  console.log('\n' + head);
  console.log('  ' + '-'.repeat(head.length - 2));
  for (const r of rows) {
    console.log('  ' + String(r.order_id).padEnd(7) + String(r.customer_name).padEnd(15) +
                String(r.status).padEnd(10) + String(r.item_name).padEnd(21) +
                String(r.quantity).padEnd(6) + ('$' + Number(r.unit_price).toFixed(2)).padEnd(7) +
                r.menu_id);
  }

  const orphans = db.prepare(`
    SELECT COUNT(*) AS n FROM order_items oi
    LEFT JOIN orders o ON o.id = oi.order_id
    LEFT JOIN menu_items m ON m.id = oi.item_id
    WHERE o.id IS NULL OR m.id IS NULL
  `).get();
  console.log(`\n  Integrity: ${orphans.n} orphan row(s) — ` +
              (orphans.n === 0 ? 'every foreign key resolves.' : 'FAILED.'));
}

async function call(label, fn) {
  try { const r = await fn(); return r; }
  catch (err) { log(label, err.message, true); throw err; }
}

async function demo() {
  /* ---------- PART 1 ---------- */
  console.log('\nVENDOR KITCHEN — COMPLETE SOURCE');
  console.log('='.repeat(94));
  showSchema();

  /* ---------- PART 2 ---------- */
  showRoutes();
  console.log(`\n  Backend listening on ${API_BASE}`);
  console.log('  CORS allows http://localhost:4002 (Developer 2)');

  /* ---------- PART 3 ---------- */
  console.log('\n\nPART 3 — FRONTEND API CALLS (BOTH APPS)');
  console.log('='.repeat(94));

  await api('/api/health');
  log('HEALTH', 'backend reachable');

  console.log('\n  --- 🛒 CUSTOMER APP ---');
  const menu = await call('GET /api/menu', () => customerApi.fetchMenu());
  log('GET /api/menu', `${menu.length} available meals: ` +
      menu.map((m) => `${m.name} ${money(m.price)}`).join(', '));

  const meal = menu[0];
  const qty = 2;
  const order = await call('POST /api/orders', () => customerApi.placeOrder({
    customerName: 'Demo Customer', itemId: meal.id, itemName: meal.name,
    quantity: qty, unitPrice: meal.price,
  }));
  log('POST /api/orders',
      `total = ${money(meal.price)} x ${qty} = ${money(order.total_price)}` +
      ` → #${order.id} status ${order.status}`);
  const myIds = [order.id];

  console.log('\n  --- 👨‍🍳 KITCHEN APP ---');
  const queue = await call('GET /api/orders', () => kitchenApi.fetchOrders());
  log('GET /api/orders', `${queue.length} order(s): ${describeOrders(queue)}`);

  await call('PATCH status', () => kitchenApi.setStatus(order.id, 'Preparing'));
  log('PATCH /api/orders/:id/status', `#${order.id} → Preparing`);

  console.log('\n  --- POLLING: customer sees the change ---');
  const seen1 = await call('poll', () => pollCustomerOrders(myIds));
  log('POLL', `after kitchen set Preparing → customer sees ${describeOrders(seen1)}`);

  console.log('\n  --- 👨‍🍳 KITCHEN APP ---');
  await call('PATCH status', () => kitchenApi.setStatus(order.id, 'Ready'));
  log('PATCH /api/orders/:id/status', `#${order.id} → Ready`);

  const seen2 = await call('poll', () => pollCustomerOrders(myIds));
  log('POLL', `after kitchen set Ready → customer sees ${describeOrders(seen2)}`);

  console.log('\n  --- ERROR HANDLING & STOCK AVAILABILITY ---');
  try { await kitchenApi.setStatus(order.id, 'Cancelled'); }
  catch (e) { log('invalid status', e.message, true); }

  // the kitchen hides a meal from the menu...
  await kitchenApi.setAvailability(4, false);
  log('PATCH /api/menu/:id/available', 'kitchen hides Chocolate Cake');

  // ...so a customer can no longer order it
  try {
    await customerApi.placeOrder({
      customerName: 'X', itemId: 4, itemName: 'Chocolate Cake', quantity: 1, unitPrice: 6.5,
    });
    log('sold out', 'unexpectedly allowed', true);
  } catch (e) { log('sold out', e.message, true); }

  try { await customerApi.fetchOrder(99999); }
  catch (e) { log('missing order', e.message, true); }

  console.log('\n  --- LIVE POLLING (intervals compressed for the demo) ---');
  const poller = startPolling(myIds, { customerOrdersMs: 350, kitchenQueueMs: 350 });
  await new Promise((r) => setTimeout(r, 800));
  visibilityChange('hidden');
  await new Promise((r) => setTimeout(r, 800));     // ticks skipped while hidden
  visibilityChange('visible');
  await new Promise((r) => setTimeout(r, 800));     // ticks resume
  poller.stop();

  showJoin();

  console.log(`\n${'='.repeat(94)}`);
  console.log('Real intervals: customer orders 5000ms · customer menu 15000ms · kitchen queue 15000ms');
  console.log('='.repeat(94) + '\n');
}

/* ===========================================================================
   START
   =========================================================================== */

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  });
});

server.listen(PORT, () => {
  demo()
    .then(() => server.close(() => console.log('Server closed. Done.\n')))
    .catch((err) => {
      console.error('\nFAILED:', err.message);
      server.close(() => process.exit(1));
    });
});
