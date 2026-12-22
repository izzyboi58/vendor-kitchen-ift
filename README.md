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
