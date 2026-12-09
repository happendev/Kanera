// Gives each integration-test process in a mutation run its own database and Valkey database.
// Loaded with --import before src/test/setup.integration.ts, whose defaults it pre-empts.
//
// Stryker runs test files concurrently, one Node process each, and every itest truncates all
// tables and flushes Valkey before each test, so processes must not share either. A process
// claims a free slot by taking a Postgres advisory lock on a connection it keeps open: the lock is
// released whenever the process ends, crashes or is killed on a mutant timeout, so slots cannot
// leak. Slot databases are created by scripts/mutation-test.mjs before the run and reused, which
// is safe because each test starts by truncating everything.
import pg from "pg";

const slotCount = Number(process.env.KANERA_MUTATION_SLOTS);
const templateUrl = process.env.KANERA_MUTATION_DATABASE_URL;
if (!slotCount || !templateUrl) {
  throw new Error("Run API integration mutation tests through `pnpm test:mutation api --integration`.");
}

// Arbitrary namespace so these locks cannot collide with any the application takes.
const LOCK_NAMESPACE = 0x4b4d5554;
const adminUrl = new URL(templateUrl);
adminUrl.pathname = "/postgres";
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();

let slot;
// A replaced test runner's old process can still hold its slot for a moment, so wait briefly.
const deadline = Date.now() + 30_000;
while (slot === undefined) {
  for (let candidate = 1; candidate <= slotCount; candidate++) {
    const { rows } = await admin.query("select pg_try_advisory_lock($1, $2) as locked", [LOCK_NAMESPACE, candidate]);
    if (rows[0].locked) {
      slot = candidate;
      break;
    }
  }
  if (slot === undefined) {
    if (Date.now() > deadline) throw new Error(`No free mutation test slot out of ${slotCount}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

// Hold the lock for the process's lifetime without keeping it alive once the tests finish.
admin.connection.stream.unref();

const databaseUrl = new URL(templateUrl);
databaseUrl.pathname = `/${slotDatabaseName(slot)}`;
const redisUrl = new URL(process.env.REDIS_URL ?? "redis://localhost:56379/0");
// Valkey has 16 databases; slot n uses database n, leaving 0 to the ordinary test run.
redisUrl.pathname = `/${slot}`;

process.env.DATABASE_URL = databaseUrl.toString();
process.env.REDIS_URL = redisUrl.toString();
process.env.KANERA_TEST_WORKER_ID = `mutation-${slot}`;
process.env.UPLOADS_DIR = `.tmp/test-uploads-mutation-${slot}`;
// Fifteen processes with the default pool of 10, plus their lock connections, would pass
// Postgres's 100-connection limit, and the "too many clients" failures would count as kills.
process.env.PG_POOL_MAX = "5";

/** Kept in step with scripts/mutation-test.mjs, which creates these databases. */
function slotDatabaseName(n) {
  return `kanera_test_mutation_${n}`;
}
