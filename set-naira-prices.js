/* Update live Neon Postgres menu prices to Naira.
   Run: node --env-file=.env.local set-naira-prices.js  */
const { Pool } = require('pg');

const NEW_PRICES = [
  ['Margherita Pizza', 4500.0],
  ['Spaghetti Carbonara', 5200.0],
  ['Caesar Salad', 3000.0],
  ['Chocolate Cake', 2500.0],
  ['Iced Lemonade', 1200.0],
];

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || process.env.POSTGRES_URL,
  ssl: { rejectUnauthorized: false },
});

(async () => {
  let updated = 0;
  for (const [name, price] of NEW_PRICES) {
    const res = await pool.query(
      'UPDATE menu_items SET price = $1 WHERE name = $2',
      [price, name]
    );
    updated += res.rowCount;
  }

  const { rows } = await pool.query(
    'SELECT id, name, price, is_available FROM menu_items ORDER BY id'
  );
  console.log(`updated ${updated} menu item(s):`);
  for (const r of rows) {
    console.log(`  #${r.id}  ${r.name.padEnd(22)} ${Number(r.price).toLocaleString('en-NG', { minimumFractionDigits: 2 })}  available=${r.is_available}`);
  }

  const o = await pool.query('SELECT COUNT(*)::int AS n FROM orders');
  console.log(`orders in db: ${o.rows[0].n}`);

  await pool.end();
})().catch((err) => {
  console.error('FAILED:', err.message);
  process.exit(1);
});
