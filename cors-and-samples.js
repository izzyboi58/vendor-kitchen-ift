'use strict';

/**
 * ============================================================================
 *  CORS SETUP + SAMPLE REQUESTS / JSON PAYLOADS
 *  Run:  node cors-and-samples.js
 *  Port: http://localhost:4006      (no npm install needed)
 *
 *  PART A ... CORS SETUP  (the exact code from server.js)
 *  PART B ... JSON PAYLOAD SAMPLES used for testing
 *  PART C ... RUNS EVERY SAMPLE and prints the request, the response
 *             and the CORS headers that came back
 * ============================================================================
 */

const http = require('node:http');

const PORT = Number(process.env.PORT) || 4006;

/* ===========================================================================
   PART A — CORS SETUP   (copied verbatim from server.js)
   =========================================================================== */

// Origins allowed to call the API from a browser. Extra ones can be supplied
// via a comma-separated ALLOWED_ORIGINS environment variable.
const allowedOrigins = new Set([
  'http://localhost:4002',     // Developer 2's customer app
  'http://127.0.0.1:4002',
  'http://localhost:4001',     // this app itself
  'http://127.0.0.1:4001',
]);
for (const origin of (process.env.ALLOWED_ORIGINS || '').split(',')) {
  const trimmed = origin.trim();
  if (trimmed) allowedOrigins.add(trimmed);
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins.has(origin)) return;   // unknown origin -> no headers
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function showCors() {
  console.log('\nPART A — CORS SETUP');
  console.log('='.repeat(94));
  console.log(`
  const allowedOrigins = new Set([
    'http://localhost:4002',     // Developer 2's customer app
    'http://127.0.0.1:4002',
    'http://localhost:4001',     // this app itself
    'http://127.0.0.1:4001',
  ]);
  for (const origin of (process.env.ALLOWED_ORIGINS || '').split(',')) {
    const trimmed = origin.trim();
    if (trimmed) allowedOrigins.add(trimmed);
  }

  function applyCors(req, res) {
    const origin = req.headers.origin;
    if (!origin || !allowedOrigins.has(origin)) return;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }`);
  console.log('\n  Allowed origins:');
  for (const o of allowedOrigins) console.log('    • ' + o);
  console.log('='.repeat(94));
}

/* ===========================================================================
   PART B — JSON PAYLOAD SAMPLES
   =========================================================================== */

const CUSTOMER_ORIGIN = 'http://localhost:4002';   // Developer 2
const VENDOR_ORIGIN = 'http://localhost:4001';     // Developer 1

const SAMPLES = [
  /* ---- reads ---- */
  {
    name: 'Fetch the menu (customer app)',
    method: 'GET', path: '/api/menu', origin: CUSTOMER_ORIGIN, expect: 200,
    why: 'Available meals only — what Developer 2 renders.',
  },
  {
    name: 'Fetch all meals (vendor app)',
    method: 'GET', path: '/api/menu/all', origin: VENDOR_ORIGIN, expect: 200,
    why: 'Includes hidden meals — what the Menu Manager shows.',
  },

  /* ---- menu writes ---- */
  {
    name: 'Add a meal',
    method: 'POST', path: '/api/menu', origin: VENDOR_ORIGIN, expect: 201,
    body: { name: 'Chicken Curry', price: 11.5, is_available: true },
    why: 'price >= 0, is_available defaults to true when omitted.',
  },
  {
    name: 'Hide a meal (stock availability)',
    method: 'PATCH', path: '/api/menu/4/available', origin: VENDOR_ORIGIN, expect: 200,
    body: { is_available: false },
    why: 'Chocolate Cake is now sold out — the next order for it must fail.',
  },

  /* ---- placing orders ---- */
  {
    name: 'Place an order — quantity defaults to 1',
    method: 'POST', path: '/api/orders', origin: CUSTOMER_ORIGIN, expect: 201,
    body: { customer_name: 'Alice', item_id: 1, item_name: 'Margherita Pizza' },
    why: 'No quantity -> 1. No total_price -> calculated: 12.50 x 1 = 12.50',
  },
  {
    name: 'Place an order — total calculated from the menu',
    method: 'POST', path: '/api/orders', origin: CUSTOMER_ORIGIN, expect: 201,
    body: { customer_name: 'Bob', item_id: 2, quantity: 3 },
    why: 'item_name taken from the menu, total = 14.00 x 3 = 42.00',
  },
  {
    name: 'Place an order — explicit total',
    method: 'POST', path: '/api/orders', origin: CUSTOMER_ORIGIN, expect: 201,
    body: { customer_name: 'Carol', item_id: 3, item_name: 'Caesar Salad', quantity: 2, total_price: 16 },
    why: 'Client-sent total_price wins when provided.',
  },
  {
    name: 'Place an order — sold-out meal (rejected)',
    method: 'POST', path: '/api/orders', origin: CUSTOMER_ORIGIN, expect: 409,
    body: { customer_name: 'Dan', item_id: 4, item_name: 'Chocolate Cake', quantity: 1 },
    why: 'STOCK AVAILABILITY CHECK — meal 4 was hidden above.',
  },
  {
    name: 'Place an order — missing customer_name (rejected)',
    method: 'POST', path: '/api/orders', origin: CUSTOMER_ORIGIN, expect: 400,
    body: { item_id: 1, item_name: 'Margherita Pizza' },
    why: 'Validation: customer_name must be a non-empty string.',
  },
  {
    name: 'Place an order — unknown meal (rejected)',
    method: 'POST', path: '/api/orders', origin: CUSTOMER_ORIGIN, expect: 404,
    body: { customer_name: 'Eve', item_id: 999, item_name: 'Ghost Meal' },
    why: 'item_id must exist in menu_items.',
  },
  {
    name: 'Place an order — bad quantity (rejected)',
    method: 'POST', path: '/api/orders', origin: CUSTOMER_ORIGIN, expect: 400,
    body: { customer_name: 'Frank', item_id: 1, item_name: 'Margherita Pizza', quantity: 0 },
    why: 'quantity must be a whole number >= 1.',
  },

  /* ---- reading orders ---- */
  {
    name: 'Fetch one order',
    method: 'GET', path: '/api/orders/1', origin: CUSTOMER_ORIGIN, expect: 200,
    why: 'What the customer polls for status updates.',
  },
  {
    name: 'Fetch all orders',
    method: 'GET', path: '/api/orders', origin: VENDOR_ORIGIN, expect: 200,
    why: 'The kitchen queue, newest first.',
  },

  /* ---- status transitions ---- */
  {
    name: 'Update status — Pending -> Preparing',
    method: 'PATCH', path: '/api/orders/1/status', origin: VENDOR_ORIGIN, expect: 200,
    body: { status: 'Preparing' },
    why: 'Kitchen starts cooking.',
  },
  {
    name: 'Update status — Preparing -> Ready',
    method: 'PATCH', path: '/api/orders/1/status', origin: VENDOR_ORIGIN, expect: 200,
    body: { status: 'Ready' },
    why: 'Kitchen hands over.',
  },
  {
    name: 'Update status — invalid value (rejected)',
    method: 'PATCH', path: '/api/orders/1/status', origin: VENDOR_ORIGIN, expect: 400,
    body: { status: 'Cancelled' },
    why: 'Only Pending | Preparing | Ready are allowed.',
  },
  {
    name: 'Update status — unknown order (rejected)',
    method: 'PATCH', path: '/api/orders/9999/status', origin: VENDOR_ORIGIN, expect: 404,
    body: { status: 'Ready' },
    why: 'Order must exist first.',
  },
];

/* ===========================================================================
   PART C — MINI SERVER (same handlers, in-memory data) + TEST RUNNER
   =========================================================================== */

const VALID_STATUSES = ['Pending', 'Preparing', 'Ready'];
const store = {
  menu: [
    { id: 1, name: 'Margherita Pizza',    price: 12.5, is_available: true },
    { id: 2, name: 'Spaghetti Carbonara', price: 14.0, is_available: true },
    { id: 3, name: 'Caesar Salad',        price: 8.0,  is_available: true },
    { id: 4, name: 'Chocolate Cake',      price: 6.5,  is_available: true },
    { id: 5, name: 'Iced Lemonade',       price: 3.0,  is_available: true },
  ],
  orders: [],
  nextMenu: 6,
  nextOrder: 1,
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const calcTotal = (unit, qty) => Math.round(unit * qty * 100) / 100;

function handlers(method, pathname, body) {
  const ok = (status, data) => ({ status, body: data });

  if (method === 'GET' && pathname === '/api/health') return ok(200, { ok: true });
  if (method === 'GET' && pathname === '/api/menu') {
    return ok(200, store.menu.filter((m) => m.is_available));
  }
  if (method === 'GET' && pathname === '/api/menu/all') return ok(200, store.menu);

  const menuId = pathname.match(/^\/api\/menu\/(\d+)$/);
  if (menuId) {
    const item = store.menu.find((m) => m.id === Number(menuId[1]));
    if (!item) throw new HttpError(404, 'Menu item not found');
    if (method === 'GET') return ok(200, item);
    if (method === 'DELETE') {
      store.menu = store.menu.filter((m) => m.id !== item.id);
      return ok(200, { deleted: true, id: item.id });
    }
    if (method === 'PATCH') {
      if (typeof body.name === 'string') item.name = body.name.trim();
      if (body.price !== undefined) item.price = Number(body.price);
      if (body.is_available !== undefined) item.is_available = Boolean(body.is_available);
      return ok(200, item);
    }
  }

  const avail = pathname.match(/^\/api\/menu\/(\d+)\/available$/);
  if (avail && method === 'PATCH') {
    const item = store.menu.find((m) => m.id === Number(avail[1]));
    if (!item) throw new HttpError(404, 'Menu item not found');
    if (body.is_available === undefined) throw new HttpError(400, '"is_available" is required (boolean)');
    item.is_available = Boolean(body.is_available);
    return ok(200, item);
  }

  if (pathname === '/api/menu' && method === 'POST') {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      throw new HttpError(400, '"name" is required and must be a non-empty string');
    }
    const price = Number(body.price);
    if (!Number.isFinite(price) || price < 0) throw new HttpError(400, '"price" must be a number >= 0');
    const item = {
      id: store.nextMenu++, name: body.name.trim(), price,
      is_available: body.is_available === undefined ? true : Boolean(body.is_available),
    };
    store.menu.push(item);
    return ok(201, item);
  }

  if (pathname === '/api/orders' && method === 'POST') {
    if (typeof body.customer_name !== 'string' || !body.customer_name.trim()) {
      throw new HttpError(400, '"customer_name" is required and must be a non-empty string');
    }
    const item_id = Number(body.item_id);
    if (!Number.isInteger(item_id) || item_id < 1) {
      throw new HttpError(400, '"item_id" must be a whole number >= 1');
    }
    const item = store.menu.find((m) => m.id === item_id);
    if (!item) throw new HttpError(404, 'Menu item not found');

    const quantity = body.quantity === undefined ? 1 : Number(body.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new HttpError(400, '"quantity" must be a whole number >= 1');
    }

    // STOCK AVAILABILITY CHECK
    if (!item.is_available) throw new HttpError(409, `"${item.name}" is not available right now`);

    // CALCULATE THE TOTAL
    let total_price = calcTotal(item.price, quantity);
    if (body.total_price !== undefined) {
      const t = Number(body.total_price);
      if (!Number.isFinite(t) || t < 0) throw new HttpError(400, '"total_price" must be a number >= 0');
      total_price = t;
    }

    const order = {
      id: store.nextOrder++,
      customer_name: body.customer_name.trim(),
      item_id,
      item_name: typeof body.item_name === 'string' && body.item_name.trim() ? body.item_name.trim() : item.name,
      quantity,
      total_price,
      status: 'Pending',
      created_at: new Date().toISOString(),
    };
    store.orders.unshift(order);
    return ok(201, order);
  }

  if (pathname === '/api/orders' && method === 'GET') return ok(200, store.orders);

  const orderId = pathname.match(/^\/api\/orders\/(\d+)$/);
  if (orderId && method === 'GET') {
    const found = store.orders.find((o) => o.id === Number(orderId[1]));
    if (!found) throw new HttpError(404, 'Order not found');
    return ok(200, found);
  }

  const statusRoute = pathname.match(/^\/api\/orders\/(\d+)\/status$/);
  if (statusRoute && method === 'PATCH') {
    if (!VALID_STATUSES.includes(body.status)) {
      throw new HttpError(400, '"status" must be Pending, Preparing, or Ready');
    }
    const found = store.orders.find((o) => o.id === Number(statusRoute[1]));
    if (!found) throw new HttpError(404, 'Order not found');
    found.status = body.status;
    return ok(200, found);
  }

  throw new HttpError(404, 'API endpoint not found');
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) reject(new HttpError(413, 'too large')); });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); }
      catch { reject(new HttpError(400, 'Request body must be valid JSON')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  applyCors(req, res);                                  // <-- the CORS hook

  if (req.method === 'OPTIONS') {                       // preflight
    res.writeHead(204);
    res.end();
    return;
  }

  const send = (status, payload) => {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
  };

  try {
    const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
    const result = handlers(req.method, pathname, body);
    send(result.status, result.body);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    send(status, { error: status === 500 ? 'Internal server error' : err.message });
  }
});

/* ---- the runner ------------------------------------------------------- */

async function send(method, path, { origin, body } = {}) {
  const res = await fetch(`http://localhost:${PORT}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(origin ? { Origin: origin } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  const cors = {};
  for (const h of ['access-control-allow-origin', 'access-control-allow-methods',
                   'access-control-allow-headers', 'access-control-max-age', 'vary']) {
    const v = res.headers.get(h);
    if (v) cors[h] = v;
  }
  return { status: res.status, json, cors };
}

async function runSamples() {
  console.log('\n\nPART B — JSON PAYLOAD SAMPLES');
  console.log('='.repeat(94));

  let pass = 0;
  let fail = 0;

  for (const s of SAMPLES) {
    const res = await send(s.method, s.path, { origin: s.origin, body: s.body });
    const good = res.status === s.expect;
    good ? pass++ : fail++;

    console.log(`\n  ${good ? '✔' : '✘'} ${s.name}`);
    console.log(`    → ${s.method.padEnd(6)} ${s.path}   Origin: ${s.origin}`);
    if (s.body) {
      console.log(`      body    : ${JSON.stringify(s.body)}`);
    } else {
      console.log(`      body    : (none)`);
    }
    console.log(`      expect  : ${s.expect}   got ${res.status}   ${good ? 'PASS' : 'FAIL'}`);
    console.log(`      response: ${JSON.stringify(res.json)}`);
    const acao = res.cors['access-control-allow-origin'];
    console.log(`      CORS    : ${acao ? 'Access-Control-Allow-Origin: ' + acao : '(no CORS headers)'}`);
    if (s.why) console.log(`      why     : ${s.why}`);
  }

  /* ---- preflight tests ---- */
  console.log(`\n\nPART C — PREFLIGHT (OPTIONS) TESTS`);
  console.log('='.repeat(94));

  const preflights = [
    { name: 'Allowed origin (Developer 2)', origin: CUSTOMER_ORIGIN, method: 'POST', expectHeaders: true },
    { name: 'Allowed origin (Developer 1)', origin: VENDOR_ORIGIN, method: 'PATCH', expectHeaders: true },
    { name: 'Unknown origin (evil.example)', origin: 'https://evil.example', method: 'POST', expectHeaders: false },
  ];

  for (const p of preflights) {
    const res = await fetch(`http://localhost:${PORT}/api/orders`, {
      method: 'OPTIONS',
      headers: { Origin: p.origin, 'Access-Control-Request-Method': p.method, 'Access-Control-Request-Headers': 'Content-Type' },
    });
    const acao = res.headers.get('access-control-allow-origin');
    const methods = res.headers.get('access-control-allow-methods');
    const headers = res.headers.get('access-control-allow-headers');
    const okStatus = res.status === 204;
    const okCors = p.expectHeaders ? Boolean(acao) : !acao;
    const good = okStatus && okCors;
    good ? pass++ : fail++;

    console.log(`\n  ${good ? '✔' : '✘'} ${p.name}`);
    console.log(`    → OPTIONS /api/orders   Origin: ${p.origin}   Access-Control-Request-Method: ${p.method}`);
    console.log(`      status  : ${res.status}   (expect 204)`);
    console.log(`      CORS    : ${acao ? 'Allow-Origin: ' + acao : '(none — browser will block)'}`);
    if (methods) console.log(`              : Allow-Methods: ${methods}`);
    if (headers) console.log(`              : Allow-Headers: ${headers}`);
    console.log(`      max-age : ${res.headers.get('access-control-max-age') || '—'}`);
  }

  console.log(`\n${'='.repeat(94)}`);
  console.log(`  RESULT: ${pass} passed, ${fail} failed`);
  console.log('='.repeat(94));
  return fail;
}

showCors();

server.listen(PORT, async () => {
  console.log(`\n  Sample server running on http://localhost:${PORT}`);
  console.log('  (same CORS code and same payloads as the real app on :4001)');

  try {
    const failed = await runSamples();
    console.log('\nDone.\n');
    server.close(() => process.exit(failed ? 1 : 0));
  } catch (err) {
    console.error('\nFAILED:', err.message);
    server.close(() => process.exit(1));
  }
});
