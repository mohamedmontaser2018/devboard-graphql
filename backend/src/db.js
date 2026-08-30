const { Pool } = require('pg');

function createPool(connectionString) {
  return new Pool({ connectionString });
}

/**
 * Runs `fn` inside a single client checked out from the pool with an open
 * transaction (BEGIN ... COMMIT/ROLLBACK). `fn` receives the client so it can
 * issue further queries -- including `SELECT ... FOR UPDATE` row locks --
 * within the same transaction/session.
 */
async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      // ignore rollback failure, original error is what matters
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { createPool, withTransaction };
