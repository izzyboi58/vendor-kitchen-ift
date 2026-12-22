'use strict';

/**
 * Database selector.
 * - Locally (no DATABASE_URL): built-in SQLite at data/vendor.db.
 * - On Vercel (Neon DATABASE_URL): hosted Postgres.
 * Both adapters expose the same async interface.
 */

const hasHostedDb = Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL);
module.exports = hasHostedDb ? require('./db-postgres') : require('./db-sqlite');
