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

// Auto-migration: meal images were added after the first release.
const menuColumns = db.prepare('PRAGMA table_info(menu_items)').all();
if (!menuColumns.some((col) => col.name === 'image_url')) {
  db.exec('ALTER TABLE menu_items ADD COLUMN image_url TEXT');
}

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
    image_url: row.image_url || null,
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
    'INSERT INTO menu_items (name, price, is_available, image_url) VALUES (?, ?, ?, ?)'
  ),
  setAvailability: db.prepare(
    'UPDATE menu_items SET is_available = ? WHERE id = ?'
  ),
  updateMenu: db.prepare(
    'UPDATE menu_items SET name = ?, price = ?, image_url = ? WHERE id = ?'
  ),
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

function createMenuItem({ name, price, is_available, image_url }) {
  const result = statements.insertMenu.run(name, price, is_available ? 1 : 0, image_url || null);
  return getMenuItem(Number(result.lastInsertRowid));
}

function setMenuAvailability(id, isAvailable) {
  const result = statements.setAvailability.run(isAvailable ? 1 : 0, id);
  return result.changes > 0 ? getMenuItem(id) : null;
}

function updateMenuItem(id, { name, price, image_url }) {
  const result = statements.updateMenu.run(name, price, image_url || null, id);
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
