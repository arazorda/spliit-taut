/**
 * Milestone 2 Real PostgreSQL 18 Integration Suite (`LivePg` + `bun:sql`)
 * Spins up a clean ephemeral PostgreSQL 18 cluster in `/tmp`, registers it
 * via `registerPgAdapter("spliit-pg18", wrapBunSql(sql))`, and executes our
 * compiled Taut `SchemaMigrations`, `Store`, and `CronJobs` directly against
 * real PostgreSQL 18 over TCP.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import {
  db_create_expense,
  db_create_group,
  db_get_group,
  db_get_group_balances,
  db_get_group_stats_overview,
  db_list_activities,
  db_list_categories,
  db_list_expenses,
  db_migrate,
  db_run_two_node_cron_race,
  db_schedule_group_deletion,
} from "../dist/Spliit.CronJobs.mjs";
import { setSimClock } from "../dist/_taut_services.mjs";
import { registerPgAdapter, unregisterPgAdapter, wrapBunSql } from "../dist/taut_pg.mjs";

const NONE = { tag: "None" as const };
const some = <T>(v: T) => ({ tag: "Some" as const, value: v });

function unwrapOk<T>(res: { ok: boolean; value?: T; error?: unknown }, label: string): T {
  assert.equal(res.ok, true, `${label} failed: ${JSON.stringify(res)}`);
  return res.value as T;
}

const pgDataDir = mkdtempSync(join(tmpdir(), "spliit-pg18-"));
const pgLog = join(pgDataDir, "postgres.log");
const pgPort = 54321 + (process.pid % 1000);
const adapterName = `spliit-pg18-${process.pid}`;

let sql: SQL | null = null;

try {
  execFileSync("initdb", ["-D", pgDataDir, "-U", "postgres", "--auth=trust", "--no-sync"], {
    stdio: "pipe",
  });
  execFileSync(
    "pg_ctl",
    ["-D", pgDataDir, "-l", pgLog, "-o", `-p ${pgPort} -k ${pgDataDir}`, "start"],
    { stdio: "pipe" },
  );

  sql = new SQL(`postgres://postgres@127.0.0.1:${pgPort}/postgres`);
  registerPgAdapter(adapterName, wrapBunSql(sql));

  // 1. Migrations + 44 categories on real PostgreSQL 18
  unwrapOk(await db_migrate(true, adapterName), "LivePg18 migrate #1");
  unwrapOk(await db_migrate(true, adapterName), "LivePg18 migrate #2 idempotent");
  const cats = unwrapOk(await db_list_categories(true, adapterName), "LivePg18 list_categories");
  assert.equal(cats.length, 44);
  assert.equal(cats[18].name, "Rent");

  // 2. Create group + recurring Jan 31 expense on real PostgreSQL 18
  const gwp = unwrapOk(
    await db_create_group(true, adapterName, {
      name: "Live PG18 Flat",
      information: some("Real Postgres 18 test"),
      currency: "$",
      currency_code: some("USD"),
      participants: [
        { id: NONE, name: "Alice" },
        { id: NONE, name: "Bob" },
      ],
    }),
    "LivePg18 create_group",
  );
  const aliceId = gwp.participants.find((p) => p.name === "Alice")!.id;
  const bobId = gwp.participants.find((p) => p.name === "Bob")!.id;

  const exp = unwrapOk(
    await db_create_expense(
      true,
      adapterName,
      gwp.group.id,
      {
        expense_date: { year: 2025, month: 1, day: 31 },
        title: "PG18 Monthly Fiber",
        category_id: 41,
        amount: 6_000,
        original_amount: NONE,
        original_currency: NONE,
        conversion_rate_micros: NONE,
        paid_by: aliceId,
        paid_for: [
          { participant_id: aliceId, shares: 1 },
          { participant_id: bobId, shares: 1 },
        ],
        split_mode: "Evenly",
        is_reimbursement: false,
        save_default_splitting_options: false,
        notes: some("Gigabit fiber"),
        recurrence_rule: "Monthly",
      },
      some(aliceId),
      NONE,
    ),
    "LivePg18 create_expense",
  );
  assert.equal(exp.expense.amount, 6_000);

  // 3. Search, balances, stats, and activities on real PostgreSQL 18
  const searched = unwrapOk(
    await db_list_expenses(true, adapterName, gwp.group.id, some("fiber")),
    "LivePg18 search",
  );
  assert.equal(searched.length, 1);

  const bals = unwrapOk(
    await db_get_group_balances(true, adapterName, gwp.group.id),
    "LivePg18 balances",
  );
  assert.equal(bals.balances.find((b) => b.participant_id === aliceId)!.total, 3_000);
  assert.equal(bals.balances.find((b) => b.participant_id === bobId)!.total, -3_000);

  const stats = unwrapOk(
    await db_get_group_stats_overview(true, adapterName, gwp.group.id, some(aliceId), NONE, NONE),
    "LivePg18 stats",
  );
  assert.equal(stats.total_group_spending, 6_000);
  assert.equal(stats.recurring.estimated_yearly, 72_000);

  const acts = unwrapOk(
    await db_list_activities(true, adapterName, gwp.group.id),
    "LivePg18 activities",
  );
  assert.equal(acts.length, 1);
  assert.equal(acts[0].activity_type, "CREATE_EXPENSE");

  // 4. Schedule deletion + fenced 2-node cron race (materializes Feb 28 AND purges expired group on PG18)
  const delAt = unwrapOk(
    await db_schedule_group_deletion(true, adapterName, gwp.group.id, "Live PG18 Flat", some(aliceId)),
    "LivePg18 schedule_deletion",
  );
  const afterGraceMs = delAt + 60_000;
  setSimClock(afterGraceMs, afterGraceMs);
  const race = unwrapOk(
    await db_run_two_node_cron_race(true, adapterName, afterGraceMs, { year: 2025, month: 2, day: 28 }),
    "LivePg18 2-node cron race",
  );
  assert.equal(race[0].fired, true);
  assert.equal(race[0].affected_count, 1, "materialized Feb 28 recurring expense on PG18");
  assert.equal(race[1].fired, false);
  assert.equal(race[2].fired, true);
  assert.equal(race[2].affected_count, 1, "purged expired group on PG18");
  assert.equal(race[3].fired, false);

  const gone = unwrapOk(await db_get_group(true, adapterName, gwp.group.id), "LivePg18 get purged");
  assert.equal(gone.tag, "None", "cascading DELETE purged group + expenses + links on PG18");

  console.log(`M2 Live PostgreSQL 18 Integration Suite (port ${pgPort}): ALL PASS`);
} finally {
  unregisterPgAdapter(adapterName);
  if (sql) {
    try {
      await sql.close();
    } catch {}
  }
  try {
    execFileSync("pg_ctl", ["-D", pgDataDir, "-m", "immediate", "stop"], { stdio: "pipe" });
  } catch {}
  rmSync(pgDataDir, { recursive: true, force: true });
}
