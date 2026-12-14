import { pool } from "../db.js";

/**
 * Holds a workspace's dependency-graph lock (lockWorkspaceRelations) from a separate connection so a
 * test can line concurrent requests up behind it: every card mover takes it first, so anything a
 * request does before waiting here has already happened, and everything after is serialised.
 */
export async function holdWorkspaceGraphLock(workspaceId: string) {
  const client = await pool.connect();
  await client.query("begin");
  await client.query("select pg_advisory_xact_lock(hashtext($1))", [`card_relation:${workspaceId}`]);
  return {
    /** Resolves once `count` other sessions are blocked on an advisory lock. */
    async waitForWaiters(count: number): Promise<void> {
      for (let attempt = 0; attempt < 400; attempt += 1) {
        const { rows } = await pool.query<{ waiting: number }>(
          // Integration workers share one Postgres cluster, so only count this database's waiters.
          "select count(*)::int as waiting from pg_locks where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())",
        );
        if ((rows[0]?.waiting ?? 0) >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`timed out waiting for ${count} graph-lock waiter(s)`);
    },
    async release(): Promise<void> {
      try {
        await client.query("commit");
      } finally {
        client.release();
      }
    },
  };
}
