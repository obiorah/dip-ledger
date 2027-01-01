import pg from 'pg';

/**
 * A connection pool that outlives its connections. Postgres ends them all when it restarts, and the pool reports each
 * one that was idle as an `error` event; with nobody listening, Node ends the whole process (NFR-10). The pool has
 * already thrown the connection away by then, and opens a new one for the next query.
 */
export function openPool(connectionString: string, max: number): pg.Pool {
  const pool = new pg.Pool({ connectionString, max });
  pool.on('error', (error) => console.error(`Postgres ended an idle connection: ${error.message}`));
  // The pool stops listening while a transaction has the connection. The transaction's next query fails by itself.
  pool.on('connect', (client) => client.on('error', () => undefined));
  return pool;
}
