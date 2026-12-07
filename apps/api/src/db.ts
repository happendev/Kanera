import { createHash } from "node:crypto";
import * as schema from "@kanera/shared/schema";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "./env.js";
import { dbQueryDuration, registerPoolStatsProvider } from "./lib/metrics.js";

function assertSafeTestDatabase(databaseUrl: string): void {
  if (env.NODE_ENV !== "test") return;

  const parsed = new URL(databaseUrl);
  const databaseName = parsed.pathname.replace(/^\//, "");
  if (parsed.username !== "kanera_test" || !/^kanera_test(?:_[a-z0-9_]+)?$/.test(databaseName)) {
    throw new Error(`Refusing to connect test process to non-test database: ${parsed.username}@${parsed.host}/${databaseName}`);
  }
}

assertSafeTestDatabase(env.DATABASE_URL);

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: env.PG_POOL_MAX,
  idleTimeoutMillis: env.PG_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: env.PG_CONNECTION_TIMEOUT_MS,
  statement_timeout: env.PG_STATEMENT_TIMEOUT_MS,
  ssl: env.DATABASE_SSL ? { rejectUnauthorized: true } : false,
});

// An idle connection can fail before this process receives SIGTERM during a host reboot.
// pg removes that client itself, but an unhandled pool error would crash the whole process.
pool.on("error", (error) => {
  console.error(JSON.stringify({ level: "error", msg: "idle PostgreSQL client failed", error: error.message, stack: error.stack }));
});

// Expose live pool saturation to the metrics registry. node-postgres updates these counters
// synchronously, so reading them at scrape time reflects the pool's current state.
registerPoolStatsProvider(() => ({
  total: pool.totalCount,
  idle: pool.idleCount,
  waiting: pool.waitingCount,
}));

type PgQuery = (...args: unknown[]) => unknown;

function isUnknownFunction(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === "function";
}

function errorMessage(error: unknown): string {
  if (Error.isError(error)) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return "Unknown error";
  }
}

function slowQueryLogPayload(args: unknown[], durationMs: number, error?: unknown) {
  const firstArg = args[0];
  const sqlText = typeof firstArg === "string"
    ? firstArg
    : firstArg && typeof firstArg === "object" && "text" in firstArg && typeof firstArg.text === "string"
      ? firstArg.text
      : undefined;

  return {
    level: "warn",
    msg: error ? "slow database query failed" : "slow database query",
    durationMs: Math.round(durationMs),
    ...(sqlText ? { sql: sqlText.replace(/\s+/g, " ").trim().slice(0, 500) } : {}),
    ...(error ? { error: errorMessage(error) } : {}),
  };
}

function instrumentQuery(target: { query: PgQuery }): void {
  const rawQuery = target.query.bind(target) as PgQuery;
  // Skip the timing wrapper entirely only when nothing consumes the duration. The callback form is
  // always passed through untouched because its result is not a promise we can time via .then.
  const timingDisabled = !env.METRICS_ENABLED && env.SLOW_QUERY_LOG_MS === 0;
  target.query = (...args: unknown[]) => {
    if (timingDisabled || isUnknownFunction(args.at(-1))) return rawQuery(...args);
    const startedAt = performance.now();
    const result = rawQuery(...args) as Promise<unknown>;
    return result.then(
      (value) => {
        const durationMs = performance.now() - startedAt;
        if (env.METRICS_ENABLED) dbQueryDuration.observe(durationMs / 1000);
        if (env.SLOW_QUERY_LOG_MS > 0 && durationMs >= env.SLOW_QUERY_LOG_MS) {
          console.warn(JSON.stringify(slowQueryLogPayload(args, durationMs)));
        }
        return value;
      },
      (error) => {
        const durationMs = performance.now() - startedAt;
        // Failed queries still consumed DB time; record them so latency spikes from errors are visible.
        if (env.METRICS_ENABLED) dbQueryDuration.observe(durationMs / 1000);
        if (env.SLOW_QUERY_LOG_MS > 0 && durationMs >= env.SLOW_QUERY_LOG_MS) {
          console.warn(JSON.stringify(slowQueryLogPayload(args, durationMs, error)));
        }
        throw error;
      },
    );
  };
}

instrumentQuery(pool as unknown as { query: PgQuery });

const instrumentedClients = new WeakSet<object>();
const connectTarget = pool as unknown as { connect: (...args: unknown[]) => unknown };
const rawConnect = connectTarget.connect.bind(pool);
connectTarget.connect = (...args: unknown[]) => {
  const callback = args[0];
  if (isUnknownFunction(callback)) {
    const connectCallback = callback;
    return rawConnect((error: unknown, client: unknown, done: unknown) => {
      if (client && typeof client === "object" && !instrumentedClients.has(client)) {
        instrumentQuery(client as { query: PgQuery });
        instrumentedClients.add(client);
      }
      connectCallback(error, client, done);
    });
  }

  return (rawConnect() as Promise<unknown>).then((client) => {
    if (client && typeof client === "object" && !instrumentedClients.has(client)) {
      instrumentQuery(client as { query: PgQuery });
      instrumentedClients.add(client);
    }
    return client;
  });
};

export const db = drizzle(pool, { schema });
export type Db = typeof db;

// Distinct statement shapes `planCachedDb` will name before it stops naming new ones. Real call
// sites produce a few dozen; a cap keeps a caller with unstable SQL text (an inline id list) from
// growing every pooled connection's server-side prepared-statement cache without bound.
const MAX_NAMED_STATEMENTS = 500;
const namedStatements = new Set<string>();

/**
 * The same pool and schema as `db`, but every query it runs is a named prepared statement keyed by
 * a hash of its SQL text. Drizzle otherwise sends unnamed statements, which PostgreSQL re-plans on
 * every call; on the heavy read paths that planning cost more than executing the query. Named, each
 * pooled connection plans a given shape a few times and then reuses one generic plan, unless
 * PostgreSQL judges that plan worse for the values, in which case it keeps planning as before.
 *
 * Use it only for reads whose SQL text has a bounded number of shapes: bind id lists as one array
 * (`lib/sql-arrays.ts`), never `inArray` or an inline `sql.join`, or each list length is a new
 * statement. Transactions opened from it are ordinary unnamed sessions.
 */
export const planCachedDb = drizzle(pool, { schema });
{
  const session = planCachedDb._.session;
  const prepareQuery = session.prepareQuery.bind(session);
  session.prepareQuery = (query, fields, name, ...rest) => {
    if (name === undefined) {
      const hashed = `pc_${createHash("sha256").update(query.sql).digest("base64url").slice(0, 32)}`;
      if (namedStatements.has(hashed) || namedStatements.size < MAX_NAMED_STATEMENTS) {
        namedStatements.add(hashed);
        name = hashed;
      }
    }
    return prepareQuery(query, fields, name, ...rest);
  };
}
/** A database handle or the transaction handle Drizzle passes to `db.transaction` callbacks. */
export type Tx = Db | TxOnly;
/** Only the transaction handle: for helpers that must run inside an open transaction. */
export type TxOnly = Parameters<Parameters<Db["transaction"]>[0]>[0];
