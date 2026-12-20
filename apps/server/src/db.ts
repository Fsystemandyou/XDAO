import pg from 'pg';
import { config } from './config';

/**
 * Nothing here asks the database for longer than a moment: a question that hangs (a lock nobody releases,
 * a database that went away without closing the connection) must end with an error, not hold the
 * dispatcher's round of work or a page of the panel for ever.
 */
const LIMITS = { statement_timeout: 120_000, idle_in_transaction_session_timeout: 120_000, connectionTimeoutMillis: 20_000 };

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10, ...LIMITS });

pool.on('error', (err) => {
  // An idle client failed (database restart, network drop). The pool replaces it.
  console.error('[db] idle client error:', err.message);
});

export type Db = pg.Pool | pg.PoolClient;

/** Runs `fn` inside a transaction and rolls back if it throws. */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  // A connection in use that breaks says so here as well as in the query; unheard, it would end the whole program.
  const broken = (err: Error) => console.error('[db] соединение оборвалось:', err.message);
  client.on('error', broken);
  let lost = false;
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    // The first trouble is the one to tell about, not that a broken connection cannot roll back.
    await client.query('rollback').catch(() => (lost = true));
    throw err;
  } finally {
    client.off('error', broken);
    client.release(lost);
  }
}
