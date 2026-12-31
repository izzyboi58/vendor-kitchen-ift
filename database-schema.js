'use strict';

/**
 * ============================================================
 *  VENDOR KITCHEN — DATABASE SCHEMA / MODELS
 *  Run:  node database-schema.js
 *  No dependencies — uses Node's built-in `node:sqlite`.
 *
 *  Creates and documents the three tables:
 *     menu_items   — the vendor's meals
 *     orders       — one order from one customer
 *     order_items  — the line items inside an order
 *
 *  Then prints every field name, every type, and every
 *  relationship, and runs a JOIN to prove they are linked.
 * ============================================================
 */

const { DatabaseSync } = require('node:sqlite');

// ------------------------------------------------------------
//  1. THE SQL  (this is exactly what gets executed below)
// ------------------------------------------------------------

const SCHEMA_SQL = `
-- The vendor's meals --------------------------------------
CREATE TABLE IF NOT EXISTS menu_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  price        REAL    NOT NULL CHECK (price >= 0),
  is_available INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1)),
  image_url    TEXT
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

-- Speeds up the "show me all Pending orders" queue ---------
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
`;

// ------------------------------------------------------------
//  2. CREATE THE TABLES
// ------------------------------------------------------------

const db = new DatabaseSync(':memory:');
db.exec(SCHEMA_SQL);

// ------------------------------------------------------------
//  3. PRINT EVERY TABLE AND ITS EXACT FIELD NAMES
// ------------------------------------------------------------

const TABLES = ['menu_items', 'orders', 'order_items'];

// CHECK rules live in the DDL, not in PRAGMA output, so list them here.
const CHECKS = {
  'menu_items.price': 'CHECK (price >= 0)',
  'menu_items.is_available': 'CHECK (is_available IN (0, 1))',
  'orders.status': "CHECK (status IN ('Pending', 'Preparing', 'Ready'))",
  'orders.total_price': 'CHECK (total_price >= 0)',
  'order_items.quantity': 'CHECK (quantity >= 1)',
  'order_items.unit_price': 'CHECK (unit_price >= 0)',
};

function describeTable(name) {
  const columns = db.prepare(`PRAGMA table_info(${name})`).all();
  const fks = db.prepare(`PRAGMA foreign_key_list(${name})`).all();

  console.log(`\n${'='.repeat(74)}`);
  console.log(`TABLE: ${name}   (${columns.length} fields)`);
  console.log('='.repeat(74));
  console.log(
    '  ' +
      'FIELD'.padEnd(16) +
      'TYPE'.padEnd(22) +
      'NULL'.padEnd(7) +
      'DEFAULT'.padEnd(17) +
      'CONSTRAINT'
  );
  console.log('  ' + '-'.repeat(72));

  for (const col of columns) {
    const constraints = [];
    if (col.pk) constraints.push('PRIMARY KEY');
    if (col.notnull) constraints.push('NOT NULL');

    console.log(
      '  ' +
        col.name.padEnd(16) +
        (col.type || '—').padEnd(22) +
        (col.notnull ? 'NO' : 'YES').padEnd(7) +
        String(col.dflt_value ?? '—').padEnd(17) +
        (constraints.join(', ') || '—')
    );

    const check = CHECKS[`${name}.${col.name}`];
    if (check) console.log(`      └─ ${check}`);

    for (const fk of fks) {
      if (fk.from !== col.name) continue;
      console.log(
        `      └─ FOREIGN KEY -> ${fk.table}(${fk.to})  [ON DELETE ${fk.on_delete}]`
      );
    }
  }
}

console.log('\nVENDOR KITCHEN — DATABASE SCHEMA / MODELS');
console.log('Source: github.com/izzyboi58/vendor-kitchen-ift');

for (const table of TABLES) describeTable(table);

// ------------------------------------------------------------
//  4. PRINT THE RELATIONSHIPS
// ------------------------------------------------------------

console.log(`\n${'='.repeat(74)}`);
console.log('RELATIONSHIPS');
console.log('='.repeat(74));

const relationships = [
  ['menu_items', '1', 'many', 'order_items', 'menu_items.id = order_items.item_id'],
  ['orders', '1', 'many', 'order_items', 'orders.id = order_items.order_id'],
  ['menu_items', 'many', '1', 'orders', 'menu_items.id = orders.item_id (snapshot)'],
];

const relHeader =
  '  ' +
  'PARENT'.padEnd(15) +
  '  ' +
  'SIDE'.padEnd(6) +
  ' ' +
  'CHILD'.padEnd(15) +
  ' ' +
  'JOIN ON';
console.log('\n' + relHeader);
console.log('  ' + '-'.repeat(relHeader.length - 2));
for (const [parent, side, , child, join] of relationships) {
  console.log(
    `  ${parent.padEnd(15)}  ${side.padEnd(6)} ${child.padEnd(15)} ${join}`
  );
}

console.log('\n  Reading:');
console.log('    • One menu_item  can appear in many order_items.');
console.log('    • One order      can contain many order_items.');
console.log('    • One order_item belongs to exactly one order and one menu_item.');
console.log('    • Deleting an order CASCADES and removes its order_items.');

// ------------------------------------------------------------
//  5. SEED SAMPLE DATA AND PROVE THE JOIN WORKS
// ------------------------------------------------------------

const insertMenu = db.prepare(
  'INSERT INTO menu_items (name, price, is_available, image_url) VALUES (?, ?, ?, ?)'
);
const meals = [
  ['Margherita Pizza', 12.5, 1],
  ['Spaghetti Carbonara', 14.0, 1],
  ['Caesar Salad', 8.0, 1],
  ['Chocolate Cake', 6.5, 1],
  ['Iced Lemonade', 3.0, 1],
];
for (const meal of meals) insertMenu.run(...meal);

const insertOrder = db.prepare(
  `INSERT INTO orders (customer_name, status, total_price)
   VALUES (?, ?, ?) RETURNING id`
);
const insertItem = db.prepare(
  `INSERT INTO order_items (order_id, item_id, item_name, quantity, unit_price)
   VALUES (?, ?, ?, ?, ?)`
);

const orderA = insertOrder.get('Alice Johnson', 'Ready', 33.0).id;
insertItem.run(orderA, 1, 'Margherita Pizza', 2, 12.5);
insertItem.run(orderA, 4, 'Chocolate Cake', 1, 8.0);

const orderB = insertOrder.get('Bob Smith', 'Preparing', 17.0).id;
insertItem.run(orderB, 2, 'Spaghetti Carbonara', 1, 14.0);
insertItem.run(orderB, 5, 'Iced Lemonade', 1, 3.0);

// ------------------------------------------------------------
//  6. JOIN EVERY TABLE TOGETHER — THIS IS THE RELATIONSHIP
// ------------------------------------------------------------

console.log(`\n${'='.repeat(74)}`);
console.log('LIVE JOIN: orders  ->  order_items  ->  menu_items');
console.log('='.repeat(74));

const joined = db.prepare(`
  SELECT o.id            AS order_id,
         o.customer_name AS customer,
         o.status        AS status,
         oi.item_name    AS meal,
         oi.quantity     AS qty,
         oi.unit_price   AS price,
         m.id            AS menu_id,
         m.is_available  AS on_menu
  FROM orders o
  JOIN order_items oi ON oi.order_id = o.id
  JOIN menu_items  m  ON m.id        = oi.item_id
  ORDER BY o.id, oi.id
`).all();

const header =
  '  ' +
  'ORDER'.padEnd(7) +
  'CUSTOMER'.padEnd(15) +
  'STATUS'.padEnd(10) +
  'MEAL'.padEnd(21) +
  'QTY'.padEnd(6) +
  'PRICE'.padEnd(7) +
  'MENU#';
console.log('\n' + header);
console.log('  ' + '-'.repeat(header.length - 2));
for (const row of joined) {
  console.log(
    '  ' +
      String(row.order_id).padEnd(7) +
      String(row.customer).padEnd(15) +
      String(row.status).padEnd(10) +
      String(row.meal).padEnd(21) +
      String(row.qty).padEnd(6) +
      ('$' + row.price.toFixed(2)).padEnd(7) +
      row.menu_id
  );
}

// ------------------------------------------------------------
//  7. INTEGRITY CHECK — every foreign key resolves
// ------------------------------------------------------------

const orphanItems = db.prepare(`
  SELECT COUNT(*) AS n FROM order_items oi
  LEFT JOIN orders o ON o.id = oi.order_id
  LEFT JOIN menu_items m ON m.id = oi.item_id
  WHERE o.id IS NULL OR m.id IS NULL
`).get();

const totals = db.prepare(`
  SELECT (SELECT COUNT(*) FROM menu_items)   AS meals,
         (SELECT COUNT(*) FROM orders)       AS orders,
         (SELECT COUNT(*) FROM order_items)  AS line_items,
         (SELECT COUNT(*) FROM order_items
            WHERE item_id NOT IN (SELECT id FROM menu_items)) AS broken_links
`).get();

console.log(`\n${'='.repeat(74)}`);
console.log('INTEGRITY CHECK');
console.log('='.repeat(74));
console.log(`  menu_items   : ${totals.meals}`);
console.log(`  orders       : ${totals.orders}`);
console.log(`  order_items  : ${totals.line_items}`);
console.log(`  orphan rows  : ${orphanItems.n}`);
console.log(`  broken links : ${totals.broken_links}`);
console.log(`\n  ${orphanItems.n === 0 && totals.broken_links === 0
  ? 'OK — every foreign key resolves correctly.'
  : 'FAILED — some rows point at missing records.'}`);

console.log(`\n${'='.repeat(74)}`);
console.log('PostgreSQL equivalent types: SERIAL / NUMERIC(10,2) / BOOLEAN / TIMESTAMPTZ');
console.log(`==================== end of schema ====================\n`);
