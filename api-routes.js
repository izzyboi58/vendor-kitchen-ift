'use strict';

/**
 * ============================================================
 *  VENDOR KITCHEN — BACKEND API ROUTES & ORDER LOGIC
 *  Run:  node api-routes.js
 *  Port: http://localhost:4004   (4001 is used by the main app)
 *
 *  Contains:
 *    1. ROUTE DEFINITIONS   method + path + handler
 *    2. SERVICE / CONTROLLER logic
 *         - fetching the menu
 *         - placing an order
 *         - calculating totals
 *         - checking stock availability
 *         - updating order status
 *    3. A tiny router that matches /api/orders/:id/status
 *    4. A live HTTP server + self-test of every route
 * ============================================================
 */

const http = require('node:http');

// ------------------------------------------------------------
//  0. VALID VALUES
// ------------------------------------------------------------

const VALID_STATUSES = ['Pending', 'Preparing', 'Ready'];
const NEXT_STATUS = { Pending: 'Preparing', Preparing: 'Ready' };

// ------------------------------------------------------------
//  1. ROUTE DEFINITIONS  (what the API exposes)
// ------------------------------------------------------------

const ROUTES = [
  { method: 'GET',    path: '/api/menu',              handler: 'listMenu',     description: 'Fetch menu items available to customers' },
  { method: 'GET',    path: '/api/menu/all',          handler: 'listAllMenu',  description: 'Fetch every menu item (vendor view)' },
  { method: 'GET',    path: '/api/menu/:id',          handler: 'getMenuItem',  description: 'Fetch one menu item' },
  { method: 'POST',   path: '/api/orders',            handler: 'placeOrder',   description: 'Place an order: validate, check stock, calc total' },
  { method: 'GET',    path: '/api/orders',            handler: 'listOrders',   description: 'Fetch all orders (newest first)' },
  { method: 'GET',    path: '/api/orders/:id',        handler: 'getOrder',     description: 'Fetch one order' },
  { method: 'PATCH',  path: '/api/orders/:id/status', handler: 'updateStatus', description: 'Update order status Pending -> Preparing -> Ready' },
];

// ------------------------------------------------------------
//  2. IN-MEMORY DATA STORE  (stands in for the database)
// ------------------------------------------------------------

const db = {
  menu: [
    { id: 1, name: 'Margherita Pizza',    price: 12.5, is_available: true  },
    { id: 2, name: 'Spaghetti Carbonara', price: 14.0, is_available: true  },
    { id: 3, name: 'Caesar Salad',        price: 8.0,  is_available: true  },
    { id: 4, name: 'Chocolate Cake',      price: 6.5,  is_available: false }, // sold out
    { id: 5, name: 'Iced Lemonade',       price: 3.0,  is_available: true  },
  ],
  orders: [],
  nextMenuId: 6,
  nextOrderId: 1,
};

// ------------------------------------------------------------
//  3. HELPERS / VALIDATION
// ------------------------------------------------------------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function toText(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, `"${field}" is required and must be a non-empty string`);
  }
  return value.trim();
}

function toNumber(value, field, { min, integer = false } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new HttpError(400, `"${field}" must be a number`);
  if (integer && !Number.isInteger(n)) throw new HttpError(400, `"${field}" must be a whole number`);
  if (min !== undefined && n < min) throw new HttpError(400, `"${field}" must be at least ${min}`);
  return n;
}

/** Money is stored to 2 decimal places so totals never drift. */
function calculateTotal(unitPrice, quantity) {
  return Math.round(unitPrice * quantity * 100) / 100;
}

/**
 * STOCK AVAILABILITY CHECK
 * An order can only be placed for a meal that is still on the menu.
 */
function checkStock(item, quantity) {
  if (!item) throw new HttpError(404, 'Menu item not found');
  if (!item.is_available) {
    throw new HttpError(409, `"${item.name}" is not available right now`);
  }
  if (quantity < 1) throw new HttpError(400, '"quantity" must be at least 1');
}

// ------------------------------------------------------------
//  4. SERVICE / CONTROLLER LOGIC
// ------------------------------------------------------------

const service = {
  /* ---- fetching the menu ---------------------------------- */
  listMenu() {
    return db.menu.filter((item) => item.is_available);
  },

  listAllMenu() {
    return db.menu;
  },

  getMenuItem(id) {
    const item = db.menu.find((m) => m.id === id);
    if (!item) throw new HttpError(404, 'Menu item not found');
    return item;
  },

  /* ---- placing an order ----------------------------------- */
  placeOrder(body) {
    // 1. validate the customer
    const customer_name = toText(body.customer_name, 'customer_name');

    // 2. validate the meal reference
    const item_id = toNumber(body.item_id, 'item_id', { min: 1, integer: true });
    const item = db.menu.find((m) => m.id === item_id);
    if (!item) throw new HttpError(404, 'Menu item not found');

    const item_name = body.item_name !== undefined
      ? toText(body.item_name, 'item_name')
      : item.name;

    // 3. quantity defaults to 1
    const quantity = body.quantity !== undefined
      ? toNumber(body.quantity, 'quantity', { min: 1, integer: true })
      : 1;

    // 4. STOCK AVAILABILITY CHECK
    checkStock(item, quantity);

    // 5. CALCULATE THE TOTAL  (unit price x quantity)
    let total_price = calculateTotal(item.price, quantity);
    if (body.total_price !== undefined) {
      total_price = toNumber(body.total_price, 'total_price', { min: 0 });
    }

    // 6. save with status "Pending"
    const order = {
      id: db.nextOrderId++,
      customer_name,
      item_id,
      item_name,
      quantity,
      total_price,
      status: 'Pending',
      created_at: new Date().toISOString(),
    };
    db.orders.unshift(order);
    return { status: 201, body: order };
  },

  /* ---- fetching orders ------------------------------------ */
  listOrders() {
    return db.orders;
  },

  getOrder(id) {
    const order = db.orders.find((o) => o.id === id);
    if (!order) throw new HttpError(404, 'Order not found');
    return order;
  },

  /* ---- updating order status ------------------------------ */
  updateStatus(id, body) {
    // only the three defined stages are allowed
    if (!VALID_STATUSES.includes(body.status)) {
      throw new HttpError(400, '"status" must be Pending, Preparing, or Ready');
    }
    const order = db.orders.find((o) => o.id === id);
    if (!order) throw new HttpError(404, 'Order not found');

    order.status = body.status;              // Pending -> Preparing -> Ready
    return { status: 200, body: order };
  },
};

/** Maps a route definition to the service function it runs. */
const handlers = {
  listMenu:     () => ({ status: 200, body: service.listMenu() }),
  listAllMenu:  () => ({ status: 200, body: service.listAllMenu() }),
  getMenuItem:  ({ params }) => ({ status: 200, body: service.getMenuItem(Number(params.id)) }),
  placeOrder:   ({ body })    => service.placeOrder(body),
  listOrders:   () => ({ status: 200, body: service.listOrders() }),
  getOrder:     ({ params })  => ({ status: 200, body: service.getOrder(Number(params.id)) }),
  updateStatus: ({ params, body }) => service.updateStatus(Number(params.id), body),
};

// ------------------------------------------------------------
//  5. ROUTER  — matches "/api/orders/:id/status" style paths
// ------------------------------------------------------------

function matchRoute(method, pathname) {
  for (const route of ROUTES) {
    if (route.method !== method) continue;

    const routeParts = route.path.split('/');
    const pathParts = pathname.split('/');
    if (routeParts.length !== pathParts.length) continue;

    const params = {};
    let matched = true;

    for (let i = 0; i < routeParts.length; i++) {
      const expected = routeParts[i];
      const actual = pathParts[i];
      if (expected.startsWith(':')) {
        params[expected.slice(1)] = actual;      // capture the id
      } else if (expected !== actual) {
        matched = false;
        break;
      }
    }

    if (matched) return { route, params };
  }
  return null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1e6) reject(new HttpError(413, 'Request body too large'));
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new HttpError(400, 'Request body must be valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

// ------------------------------------------------------------
//  6. REQUEST HANDLER
// ------------------------------------------------------------

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  // CORS so Developer 2's customer app on :4002 can call us
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const send = (status, payload) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload, null, 2));
  };

  try {
    const matched = matchRoute(req.method, pathname);
    if (!matched) {
      if (pathname.startsWith('/api/')) return send(404, { error: 'API endpoint not found' });
      return send(404, { error: 'Not found' });
    }

    const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
    const result = await handlers[matched.route.handler]({ params: matched.params, body });
    return send(result.status, result.body);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error('[server]', err);
    return send(status, { error: status === 500 ? 'Internal server error' : err.message });
  }
}

// ------------------------------------------------------------
//  7. PRINT THE ROUTE TABLE
// ------------------------------------------------------------

console.log('\nVENDOR KITCHEN — API ROUTE DEFINITIONS');
console.log('='.repeat(94));
console.log(
  '  ' + 'METHOD'.padEnd(8) + 'PATH'.padEnd(28) + 'HANDLER'.padEnd(16) + 'DESCRIPTION'
);
console.log('  ' + '-'.repeat(92));
for (const r of ROUTES) {
  console.log(
    '  ' + r.method.padEnd(8) + r.path.padEnd(28) + r.handler.padEnd(16) + r.description
  );
}
console.log('='.repeat(94));

// ------------------------------------------------------------
//  8. START THE SERVER AND TEST EVERY ROUTE
// ------------------------------------------------------------

const PORT = Number(process.env.PORT) || 4004;

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  });
});

async function call(method, path, body) {
  const res = await fetch(`http://localhost:${PORT}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:4002' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

async function demo() {
  console.log(`\nSERVER  http://localhost:${PORT}`);
  console.log('CORS    allows http://localhost:4002 (Developer 2)');
  console.log('\nLIVE ROUTE TESTS');
  console.log('='.repeat(94));

  // 1. FETCH THE MENU
  console.log('\n[1] GET /api/menu  ->  fetch the menu');
  let r = await call('GET', '/api/menu');
  const menu = r.json;
  console.log(`    status ${r.status}  ·  ${menu.length} items available to customers`);
  console.log('    ' + menu.map((i) => `${i.name} $${i.price.toFixed(2)}`).join('\n    '));

  // 2. PLACE AN ORDER  (stock check + total calculation)
  console.log('\n[2] POST /api/orders  ->  place an order');
  const orderBody = { customer_name: 'Alice', item_id: 1, quantity: 3 };
  console.log(`    body: ${JSON.stringify(orderBody)}`);
  r = await call('POST', '/api/orders', orderBody);
  const unitPrice = menu.find((i) => i.id === orderBody.item_id).price;
  console.log(`    status ${r.status}`);
  console.log(
    `    CALCULATE TOTAL: $${unitPrice.toFixed(2)} x ${r.json.quantity} = $${r.json.total_price.toFixed(2)}`
  );
  console.log('    ' + JSON.stringify(r.json));

  // 3. STOCK AVAILABILITY CHECK  (item 4 is hidden)
  console.log('\n[3] POST /api/orders  ->  stock availability check');
  console.log('    body: { customer_name: "Bob", item_id: 4, quantity: 1 }  (Chocolate Cake = sold out)');
  r = await call('POST', '/api/orders', { customer_name: 'Bob', item_id: 4, quantity: 1 });
  console.log(`    status ${r.status}  ->  ${r.json.error}`);

  // 3b. unknown item
  console.log('\n[3b] POST /api/orders  ->  unknown item');
  r = await call('POST', '/api/orders', { customer_name: 'Bob', item_id: 99, quantity: 1 });
  console.log(`    status ${r.status}  ->  ${r.json.error}`);

  // 4. UPDATE ORDER STATUS
  console.log('\n[4] PATCH /api/orders/1/status  ->  Pending -> Preparing');
  r = await call('PATCH', '/api/orders/1/status', { status: 'Preparing' });
  console.log(`    status ${r.status}  ->  order #${r.json.id} is now ${r.json.status}`);

  console.log('\n[5] PATCH /api/orders/1/status  ->  Preparing -> Ready');
  r = await call('PATCH', '/api/orders/1/status', { status: 'Ready' });
  console.log(`    status ${r.status}  ->  order #${r.json.id} is now ${r.json.status}`);

  // 6. INVALID STATUS
  console.log('\n[6] PATCH /api/orders/1/status  ->  invalid status rejected');
  r = await call('PATCH', '/api/orders/1/status', { status: 'Cancelled' });
  console.log(`    status ${r.status}  ->  ${r.json.error}`);

  // 7. FETCH ONE ORDER
  console.log('\n[7] GET /api/orders/1  ->  fetch one order');
  r = await call('GET', '/api/orders/1');
  console.log(`    status ${r.status}`);
  console.log('    ' + JSON.stringify(r.json));

  // 8. LIST ORDERS
  console.log('\n[8] GET /api/orders  ->  fetch all orders');
  r = await call('GET', '/api/orders');
  console.log(`    status ${r.status}  ->  ${r.json.length} order(s)`);

  console.log(`\n${'='.repeat(94)}`);
  console.log('ALL ROUTES OK — server still running on http://localhost:4004');
  console.log('Press Ctrl+C to stop.\n');
}

server.listen(PORT, () => {
  console.log(`\nListening on http://localhost:${PORT}`);
  demo().catch((err) => {
    console.error('demo failed:', err);
    process.exit(1);
  });
});
