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
          ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS image_url TEXT;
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

async function createMenuItem({ name, price, is_available, image_url }) {
  await ensureInit();
  const { rows } = await pool.query(
    'INSERT INTO menu_items (name, price, is_available, image_url) VALUES ($1, $2, $3, $4) RETURNING *',
    [name, price, Boolean(is_available), image_url || null]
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

async function updateMenuItem(id, { name, price, image_url }) {
  await ensureInit();
  const { rows } = await pool.query(
    'UPDATE menu_items SET name = $1, price = $2, image_url = $3 WHERE id = $4 RETURNING *',
    [name, price, image_url || null, id]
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
