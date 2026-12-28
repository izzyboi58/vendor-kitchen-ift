'use strict';

/**
 * ============================================================
 *  FRONTEND API CALLS — CUSTOMER APP + KITCHEN APP
 *  Run:  node frontend-api-calls.js
 *
 *  Just the JS helper functions that talk to the backend:
 *    - the shared fetch wrapper used by both apps
 *    - Customer App calls  (Developer 2, http://localhost:4002)
 *    - Kitchen App calls   (Developer 1, http://localhost:4001)
 *    - how each app refreshes / polls for order updates
 *
 *  No dependencies — uses the built-in fetch (Node 18+).
 * ============================================================
 */

const API_BASE = process.env.API_BASE || 'http://localhost:4001';

/* ============================================================
   1. SHARED FETCH WRAPPER
   Identical to public/common.js — every call in both apps
   goes through this one function.
   ============================================================ */

async function api(path, options = {}) {
  const res = await fetch(API_BASE + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });

  let data = null;
  try { data = await res.json(); } catch { /* empty response */ }

  if (!res.ok) {
    // the backend sends { error: "..." } — surface that message
    throw new Error((data && data.error) || `Request failed (${res.status})`);
  }
  return data;
}

/* ============================================================
   2. CUSTOMER APP API CALLS   (Developer 2)
   ============================================================ */

const customerApi = {

  /** Fetch the menu — available meals only. */
  async fetchMenu() {
    return api('/api/menu');                       // GET /api/menu
  },

  /** Place an order; the total is calculated before sending. */
  async placeOrder({ customerName, itemId, itemName, quantity = 1, unitPrice }) {
    const total = Math.round(unitPrice * quantity * 100) / 100;   // calculate total

    return api('/api/orders', {                   // POST /api/orders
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

  /** Fetch one order — used to show the customer their status. */
  async fetchOrder(orderId) {
    return api('/api/orders/' + orderId);         // GET /api/orders/:id
  },

  /** Fetch several orders at once (the customer's saved order ids). */
  async fetchMyOrders(orderIds) {
    return Promise.all(orderIds.map((id) =>
      this.fetchOrder(id).catch((err) => ({ id, error: err.message }))
    ));
  },
};

/* ============================================================
   3. KITCHEN APP API CALLS   (Developer 1)
   ============================================================ */

const kitchenApi = {

  /** Fetch the order queue (newest first). */
  async fetchOrders() {
    return api('/api/orders');                    // GET /api/orders
  },

  /** Fetch every menu item, including hidden ones. */
  async fetchMenu() {
    return api('/api/menu/all');                  // GET /api/menu/all
  },

  /** Fetch dashboard numbers. */
  async fetchStats() {
    return api('/api/stats');                     // GET /api/stats
  },

  /** Update an order status: Pending -> Preparing -> Ready. */
  async setStatus(orderId, status) {
    return api(`/api/orders/${orderId}/status`, { // PATCH /api/orders/:id/status
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  /** Add a meal to the menu. */
  async addMeal(name, price) {
    return api('/api/menu', {                     // POST /api/menu
      method: 'POST',
      body: JSON.stringify({ name, price, is_available: true }),
    });
  },

  /** Show or hide a meal from customers. */
  async setAvailability(itemId, isAvailable) {
    return api(`/api/menu/${itemId}/available`, { // PATCH /api/menu/:id/available
      method: 'PATCH',
      body: JSON.stringify({ is_available: isAvailable }),
    });
  },

  /** Delete a meal. */
  async removeMeal(itemId) {
    return api('/api/menu/' + itemId, { method: 'DELETE' });   // DELETE /api/menu/:id
  },
};

/* ============================================================
   4. REFRESH / POLLING
   These are the functions setInterval() calls in the browser.

   Customer app:  orders every 5s, menu every 15s
   Kitchen app:   queue every 15s

   Both stop when the tab is hidden (document.visibilityState).
   ============================================================ */

const POLL = {
  CUSTOMER_ORDERS_MS: 5000,
  CUSTOMER_MENU_MS: 15000,
  KITCHEN_QUEUE_MS: 15000,
};

// In the browser this is document.visibilityState; here we fake it
// so you can see the pause behaviour.
let visibility = 'visible';
const isVisible = () => visibility === 'visible';

/** Customer: refresh my order status. Returns null while paused. */
async function pollCustomerOrders(savedOrderIds) {
  if (!isVisible()) return null;                  // paused while tab is hidden
  return customerApi.fetchMyOrders(savedOrderIds);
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

/** Start the two apps polling (returns a handle with .stop()).
 *  Pass overrides to speed it up in a demo; the real apps use POLL. */
function startPolling(savedOrderIds, overrides = {}) {
  const customerMs = overrides.customerOrdersMs || POLL.CUSTOMER_ORDERS_MS;
  const kitchenMs = overrides.kitchenQueueMs || POLL.KITCHEN_QUEUE_MS;

  const timers = [
    setInterval(() => pollCustomerOrders(savedOrderIds)
      .then((rows) => log('POLL', `customer orders  → ${describeOrders(rows)}`))
      .catch((err) => log('POLL', `customer orders failed: ${err.message}`, true)),
    customerMs),

    setInterval(() => pollKitchenQueue()
      .then((rows) => log('POLL', `kitchen queue   → ${describeOrders(rows)}`))
      .catch((err) => log('POLL', `kitchen queue failed: ${err.message}`, true)),
    kitchenMs),
  ];

  return { stop: () => timers.forEach(clearInterval) };
}

/** In the browser you also listen for the tab being hidden. */
function visibilityChange(state) {
  visibility = state;
  log('VISIBILITY', state === 'visible' ? 'resumed polling' : 'paused polling (tab hidden)');
}

/* ============================================================
   5. LOGGING + DEMO
   ============================================================ */

function log(scope, message, isError) {
  console.log(`  [${scope.padEnd(10)}] ${isError ? '✗ ' : ''}${message}`);
}

function describeOrders(rows) {
  if (rows === null || rows === undefined) return 'paused (tab hidden)';
  if (!Array.isArray(rows) || !rows.length) return '0 orders';
  return rows.map((o) => o.error
    ? `#${o.id} error`
    : `#${o.id} ${o.status}`).join(', ');
}

function money(n) { return '$' + Number(n || 0).toFixed(2); }

async function call(label, fn) {
  try {
    const result = await fn();
    log(label, 'OK');
    return result;
  } catch (err) {
    log(label, err.message, true);
    throw err;
  }
}

async function main() {
  console.log('\nFRONTEND API CALLS — CUSTOMER APP + KITCHEN APP');
  console.log('='.repeat(78));
  console.log(`  Backend: ${API_BASE}`);
  console.log(`  Customer app origin: http://localhost:4002  (allowed by CORS)`);
  console.log('='.repeat(78));

  /* ---- connection check ---- */
  await api('/api/health');
  log('HEALTH', 'backend reachable');

  /* ---- CUSTOMER: fetch the menu ---- */
  console.log('\nCUSTOMER APP');
  console.log('-'.repeat(78));
  const menu = await call('GET /api/menu', () => customerApi.fetchMenu());
  log('GET /api/menu', `${menu.length} available meals: ` +
      menu.map((m) => `${m.name} ${money(m.price)}`).join(', '));

  /* ---- CUSTOMER: place an order (total calculated) ---- */
  const meal = menu[0];
  const quantity = 2;
  const order = await call('POST /api/orders', () => customerApi.placeOrder({
    customerName: 'API Demo',
    itemId: meal.id,
    itemName: meal.name,
    quantity,
    unitPrice: meal.price,
  }));
  log('POST /api/orders',
      `total = ${money(meal.price)} x ${quantity} = ${money(order.total_price)}` +
      ` → #${order.id} status ${order.status}`);

  const myIds = [order.id];

  /* ---- KITCHEN: fetch the queue ---- */
  console.log('\nKITCHEN APP');
  console.log('-'.repeat(78));
  const queue = await call('GET /api/orders', () => kitchenApi.fetchOrders());
  log('GET /api/orders', `${queue.length} order(s): ${describeOrders(queue)}`);

  const stats = await call('GET /api/stats', () => kitchenApi.fetchStats());
  log('GET /api/stats',
      `pending ${stats.orders.pending} · preparing ${stats.orders.preparing}` +
      ` · ready ${stats.orders.ready} · revenue ${money(stats.revenue.total)}`);

  /* ---- KITCHEN: update the status ---- */
  await call('PATCH status → Preparing', () => kitchenApi.setStatus(order.id, 'Preparing'));
  log('PATCH /api/orders/:id/status', `#${order.id} → Preparing`);

  /* ---- POLLING: customer sees the change within 5s ---- */
  console.log('\nPOLLING — customer checks for updates');
  console.log('-'.repeat(78));
  const seen1 = await call('poll customer orders', () => pollCustomerOrders(myIds));
  log('POLL', `after kitchen set Preparing → customer sees ${describeOrders(seen1)}`);

  /* ---- kitchen finishes it ---- */
  console.log('\nKITCHEN APP');
  console.log('-'.repeat(78));
  await call('PATCH status → Ready', () => kitchenApi.setStatus(order.id, 'Ready'));
  log('PATCH /api/orders/:id/status', `#${order.id} → Ready`);

  const seen2 = await call('poll customer orders', () => pollCustomerOrders(myIds));
  log('POLL', `after kitchen set Ready → customer sees ${describeOrders(seen2)}`);

  /* ---- error handling examples ---- */
  console.log('\nERROR HANDLING');
  console.log('-'.repeat(78));
  try { await kitchenApi.setStatus(order.id, 'Cancelled'); }
  catch (err) { log('invalid status', err.message, true); }
  try { await customerApi.fetchOrder(99999); }
  catch (err) { log('missing order', err.message, true); }

  /* ---- live polling for a few cycles ---- */
  console.log('\nLIVE POLLING (3 cycles, intervals compressed for the demo)');
  console.log('-'.repeat(78));
  const poller = startPolling(myIds, { customerOrdersMs: 350, kitchenQueueMs: 350 });
  await new Promise((r) => setTimeout(r, 800));   // a couple of ticks

  visibility = 'hidden';                          // tab goes to background
  visibilityChange('hidden');
  await new Promise((r) => setTimeout(r, 800));   // ticks are skipped while hidden
  visibilityChange('visible');                    // tab comes back
  await new Promise((r) => setTimeout(r, 800));   // ticks resume
  poller.stop();

  console.log('\n' + '='.repeat(78));
  console.log('DONE — the demo order above stays in the queue.');
  console.log('Intervals in the real apps: ' +
    `customer orders ${POLL.CUSTOMER_ORDERS_MS}ms · ` +
    `customer menu ${POLL.CUSTOMER_MENU_MS}ms · ` +
    `kitchen queue ${POLL.KITCHEN_QUEUE_MS}ms`);
  console.log('='.repeat(78) + '\n');
}

main().catch((err) => {
  console.error('\nFAILED:', err.message);
  console.error('Is the backend running?  node server.js  →  http://localhost:4001');
  process.exit(1);
});
