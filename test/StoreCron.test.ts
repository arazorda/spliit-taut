import assert from "node:assert/strict";
import {
  db_create_expense,
  db_create_group,
  db_delete_expense,
  db_get_group,
  db_get_group_balances,
  db_get_group_stats_overview,
  db_list_activities,
  db_list_categories,
  db_list_expenses,
  db_migrate,
  db_restore_group,
  db_run_two_node_cron_race,
  db_schedule_group_deletion,
  db_update_expense,
  db_update_group,
  sim_inject_commit_drop,
  sim_inject_statement_crash,
  sim_query_log,
  sim_reset_db,
} from "../dist/Spliit.CronJobs.mjs";
import {
  check_fenced_cron_race,
  check_simpg_deletion_and_csv,
  check_simpg_store_crud,
} from "../dist/Spliit.ServerTests.mjs";
import { setSimClock } from "../dist/_taut_services.mjs";

const runtimeName =
  typeof (globalThis as { Bun?: { version: string } }).Bun !== "undefined"
    ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
    : `Node ${process.version}`;

const NONE = { tag: "None" as const };
const some = <T>(v: T) => ({ tag: "Some" as const, value: v });

const DB_KEY = `spliit-sim-${process.pid}`;
const GRACE_MS = 30 * 24 * 60 * 60 * 1000;

function unwrapOk<T>(res: { ok: boolean; value?: T; error?: unknown }, label: string): T {
  assert.equal(res.ok, true, `${label} failed: ${JSON.stringify(res)}`);
  return res.value as T;
}

async function runSuite() {
  let passed = 0;

  // 1. Reset + idempotent migrations + 44 seeded categories
  {
    unwrapOk(sim_reset_db(DB_KEY), "sim_reset_db");
    unwrapOk(await db_migrate(false, DB_KEY), "db_migrate #1");
    unwrapOk(await db_migrate(false, DB_KEY), "db_migrate #2 (idempotent)");
    const cats = unwrapOk(await db_list_categories(false, DB_KEY), "db_list_categories");
    assert.equal(cats.length, 44, "expected 44 upstream categories");
    assert.equal(cats[0].id, 0);
    assert.equal(cats[0].name, "General");
    assert.equal(cats[43].id, 43);
    assert.equal(cats[43].name, "Donation");
    passed++;
  }

  // 2. Group CRUD + L3 Schemas validation rejection before SQL + in-use participant guard
  let groupId = "";
  let aliceId = "";
  let bobId = "";
  let carolId = "";
  {
    // Invalid 1-char group name rejected by L3 Schemas before SQL
    const bad = await db_create_group(false, DB_KEY, {
      name: "A",
      information: NONE,
      currency: "$",
      currency_code: some("USD"),
      participants: [{ id: NONE, name: "Alice" }],
    });
    assert.equal(bad.ok, false);
    assert.equal((bad as { error: { kind: string } }).error.kind, "Spliit.Store.StoreError.Validation");

    // Duplicate participant names rejected by L3 Schemas
    const dup = await db_create_group(false, DB_KEY, {
      name: "Paris Trip",
      information: NONE,
      currency: "€",
      currency_code: some("EUR"),
      participants: [
        { id: NONE, name: "Alice" },
        { id: NONE, name: "Alice" },
      ],
    });
    assert.equal(dup.ok, false);
    assert.equal((dup as { error: { kind: string } }).error.kind, "Spliit.Store.StoreError.Validation");

    // Valid group creation
    const gwp = unwrapOk(
      await db_create_group(false, DB_KEY, {
        name: "Paris Trip",
        information: some("Summer 2025"),
        currency: "€",
        currency_code: some("EUR"),
        participants: [
          { id: NONE, name: "Alice" },
          { id: NONE, name: "Bob" },
          { id: NONE, name: "Carol" },
        ],
      }),
      "db_create_group",
    );
    groupId = gwp.group.id;
    assert.equal(gwp.group.name, "Paris Trip");
    assert.equal(gwp.participants.length, 3);
    aliceId = gwp.participants.find((p) => p.name === "Alice")!.id;
    bobId = gwp.participants.find((p) => p.name === "Bob")!.id;
    carolId = gwp.participants.find((p) => p.name === "Carol")!.id;

    // Update group: rename + add Dave, then remove unused Dave
    const updated1 = unwrapOk(
      await db_update_group(
        false,
        DB_KEY,
        groupId,
        {
          name: "Paris Trip 2025",
          information: some("Updated notes"),
          currency: "€",
          currency_code: some("EUR"),
          participants: [
            { id: some(aliceId), name: "Alice" },
            { id: some(bobId), name: "Bob" },
            { id: some(carolId), name: "Carol" },
            { id: NONE, name: "Dave" },
          ],
        },
        some(aliceId),
      ),
      "db_update_group add Dave",
    );
    assert.equal(updated1.participants.length, 4);

    const updated2 = unwrapOk(
      await db_update_group(
        false,
        DB_KEY,
        groupId,
        {
          name: "Paris Trip 2025",
          information: some("Updated notes"),
          currency: "€",
          currency_code: some("EUR"),
          participants: [
            { id: some(aliceId), name: "Alice" },
            { id: some(bobId), name: "Bob" },
            { id: some(carolId), name: "Carol" },
          ],
        },
        some(aliceId),
      ),
      "db_update_group remove unused Dave",
    );
    assert.equal(updated2.participants.length, 3);
    passed++;
  }

  // 3. Expense CRUD across split modes + search (SqlAsync.when) + balances + stats + participant-in-use rejection
  let dinnerId = "";
  let rentId = "";
  {
    const e1 = unwrapOk(
      await db_create_expense(
        false,
        DB_KEY,
        groupId,
        {
          expense_date: { year: 2025, month: 1, day: 15 },
          title: "Bistro Dinner",
          category_id: 8,
          amount: 10_000,
          original_amount: NONE,
          original_currency: NONE,
          conversion_rate_micros: NONE,
          paid_by: aliceId,
          paid_for: [
            { participant_id: aliceId, shares: 1 },
            { participant_id: bobId, shares: 1 },
            { participant_id: carolId, shares: 1 },
          ],
          split_mode: "Evenly",
          is_reimbursement: false,
          save_default_splitting_options: false,
          notes: some("Montmartre corner table"),
          recurrence_rule: "NoneRule",
        },
        some(aliceId),
        NONE,
      ),
      "create Bistro Dinner",
    );
    dinnerId = e1.expense.id;
    assert.equal(e1.paid_for.length, 3);
    assert.equal(e1.recurring_link.tag, "None");

    // Monthly recurring expense anchored on Jan 31 (tests Feb 28 clamping!)
    const e2 = unwrapOk(
      await db_create_expense(
        false,
        DB_KEY,
        groupId,
        {
          expense_date: { year: 2025, month: 1, day: 31 },
          title: "Shared Studio Rent",
          category_id: 18,
          amount: 90_000,
          original_amount: NONE,
          original_currency: NONE,
          conversion_rate_micros: NONE,
          paid_by: bobId,
          paid_for: [
            { participant_id: aliceId, shares: 5000 },
            { participant_id: bobId, shares: 3000 },
            { participant_id: carolId, shares: 2000 },
          ],
          split_mode: "ByPercentage",
          is_reimbursement: false,
          save_default_splitting_options: false,
          notes: some("Monthly lease"),
          recurrence_rule: "Monthly",
        },
        some(bobId),
        NONE,
      ),
      "create Shared Studio Rent",
    );
    rentId = e2.expense.id;
    assert.equal(e2.recurring_link.tag, "Some");
    if (e2.recurring_link.tag === "Some") {
      assert.equal(e2.recurring_link.value.next_expense_year, 2025);
      assert.equal(e2.recurring_link.value.next_expense_month, 2);
      assert.equal(e2.recurring_link.value.next_expense_day, 28);
      assert.equal(e2.recurring_link.value.anchor_day.tag, "Some");
      if (e2.recurring_link.value.anchor_day.tag === "Some") {
        assert.equal(e2.recurring_link.value.anchor_day.value, 31);
      }
    }

    // Cannot remove Bob now because he is referenced in expenses
    const rmBob = await db_update_group(
      false,
      DB_KEY,
      groupId,
      {
        name: "Paris Trip 2025",
        information: NONE,
        currency: "€",
        currency_code: some("EUR"),
        participants: [
          { id: some(aliceId), name: "Alice" },
          { id: some(carolId), name: "Carol" },
        ],
      },
      some(aliceId),
    );
    assert.equal(rmBob.ok, false);
    assert.equal((rmBob as { error: { kind: string } }).error.kind, "Spliit.Store.StoreError.ParticipantInUse");

    // Search filter (`SqlAsync.when` dynamic predicate)
    const allExps = unwrapOk(await db_list_expenses(false, DB_KEY, groupId, NONE), "list all expenses");
    assert.equal(allExps.length, 2);
    const filtered = unwrapOk(await db_list_expenses(false, DB_KEY, groupId, some("montmartre")), "search notes");
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].expense.id, dinnerId);

    // Update Bistro Dinner amount from 10_000 to 12_000
    const updDinner = unwrapOk(
      await db_update_expense(
        false,
        DB_KEY,
        groupId,
        dinnerId,
        {
          expense_date: { year: 2025, month: 1, day: 15 },
          title: "Bistro Dinner (Updated)",
          category_id: 8,
          amount: 12_000,
          original_amount: NONE,
          original_currency: NONE,
          conversion_rate_micros: NONE,
          paid_by: aliceId,
          paid_for: [
            { participant_id: aliceId, shares: 1 },
            { participant_id: bobId, shares: 1 },
            { participant_id: carolId, shares: 1 },
          ],
          split_mode: "Evenly",
          is_reimbursement: false,
          save_default_splitting_options: false,
          notes: some("Montmartre corner table"),
          recurrence_rule: "NoneRule",
        },
        some(aliceId),
      ),
      "update Bistro Dinner",
    );
    assert.equal(updDinner.expense.amount, 12_000);

    // Verify zero-sum balances & reimbursements
    const balView = unwrapOk(await db_get_group_balances(false, DB_KEY, groupId), "get balances");
    const totalSum = balView.balances.reduce((acc, b) => acc + b.total, 0);
    assert.equal(totalSum, 0, "group balances must always be zero-sum");
    const bobBal = balView.balances.find((b) => b.participant_id === bobId)!;
    // Bob paid 90_000, owes 4_000 (1/3 of 12_000) + 27_000 (30% of 90_000) = 31_000 -> +59_000
    assert.equal(bobBal.total, 59_000);

    // Verify stats overview
    const stats = unwrapOk(
      await db_get_group_stats_overview(false, DB_KEY, groupId, some(aliceId), NONE, NONE),
      "get stats overview",
    );
    assert.equal(stats.total_group_spending, 102_000);
    assert.equal(stats.active_user_paid_for, 12_000);
    assert.equal(stats.active_user_share, 49_000); // 4_000 + 45_000
    assert.equal(stats.recurring.estimated_monthly, 90_000);
    assert.equal(stats.recurring.estimated_yearly, 1_080_000);
    passed++;
  }

  // 4. Fault Injection #1: Mid-transaction statement crash -> ZERO orphaned rows or activities!
  {
    const beforeExps = unwrapOk(await db_list_expenses(false, DB_KEY, groupId, NONE), "before crash exps");
    const beforeActs = unwrapOk(await db_list_activities(false, DB_KEY, groupId), "before crash acts");

    // Crash after 3rd statement inside `create_expense` tx (after INSERT spliit_expense + paid_for, before activity log)
    unwrapOk(sim_inject_statement_crash(DB_KEY, 3), "inject crash");
    const crashed = await db_create_expense(
      false,
      DB_KEY,
      groupId,
      {
        expense_date: { year: 2025, month: 1, day: 20 },
        title: "Should Roll Back Completely",
        category_id: 9,
        amount: 5_000,
        original_amount: NONE,
        original_currency: NONE,
        conversion_rate_micros: NONE,
        paid_by: aliceId,
        paid_for: [{ participant_id: bobId, shares: 1 }],
        split_mode: "Evenly",
        is_reimbursement: false,
          save_default_splitting_options: false,
        notes: NONE,
        recurrence_rule: "NoneRule",
      },
      some(aliceId),
      NONE,
    );
    assert.equal(crashed.ok, false, "crashed tx must fail");
    assert.equal((crashed as { error: { kind: string } }).error.kind, "Spliit.Store.StoreError.SqlFailure");

    const afterExps = unwrapOk(await db_list_expenses(false, DB_KEY, groupId, NONE), "after crash exps");
    const afterActs = unwrapOk(await db_list_activities(false, DB_KEY, groupId), "after crash acts");
    assert.equal(afterExps.length, beforeExps.length, "atomic rollback: zero orphaned expenses");
    assert.equal(afterActs.length, beforeActs.length, "atomic rollback: zero orphaned activities");
    passed++;
  }

  // 5. Fault Injection #2: COMMIT socket drop -> explicit `CommitUncertain` (3-way CommitOutcome!)
  {
    unwrapOk(sim_inject_commit_drop(DB_KEY, true), "inject commit drop");
    const dropRes = await db_delete_expense(false, DB_KEY, groupId, dinnerId, some(aliceId));
    assert.equal(dropRes.ok, false, "commit drop must NOT pretend success");
    assert.equal(
      (dropRes as { error: { kind: string } }).error.kind,
      "Spliit.Store.StoreError.CommitUncertain",
      "must surface explicit StoreError.CommitUncertain",
    );
    passed++;
  }

  // 6. Wire SQL parameterization check (`$1, $2, ...` Postgres wire rewriting)
  {
    const log = unwrapOk(sim_query_log(DB_KEY), "sim_query_log");
    assert.ok(log.length > 0, "expected logged SQL statements");
    assert.ok(
      log.some((q) => q.includes("$1") && q.includes("spliit_expense")),
      "expected Postgres $1 parameterized queries in wire log",
    );
    assert.ok(
      !log.some((q) => q.includes("Montmartre corner table")),
      "user data must NEVER be interpolated into SQL text",
    );
    passed++;
  }

  // 7. Scheduled 30-day group deletion + restore + 2-node fenced `taut-cron` race
  {
    // Create a second disposable group to test scheduled deletion + restore + purge
    const doomed = unwrapOk(
      await db_create_group(false, DB_KEY, {
        name: "Doomed Group",
        information: NONE,
        currency: "$",
        currency_code: some("USD"),
        participants: [{ id: NONE, name: "Zoe" }],
      }),
      "create Doomed Group",
    );
    const doomedId = doomed.group.id;

    // Wrong confirmation name rejected by L3 `Spliit.Deletion`
    const wrongName = await db_schedule_group_deletion(false, DB_KEY, doomedId, "Wrong Name", NONE);
    assert.equal(wrongName.ok, false);
    assert.equal((wrongName as { error: { kind: string } }).error.kind, "Spliit.Store.StoreError.Deletion");

    // Exact confirmation name schedules deletion (+30 days)
    const delAt1 = unwrapOk(
      await db_schedule_group_deletion(false, DB_KEY, doomedId, "Doomed Group", NONE),
      "schedule deletion #1",
    );
    assert.ok(delAt1 > Date.now() + GRACE_MS - 60_000);

    // Restore before grace period
    unwrapOk(await db_restore_group(false, DB_KEY, doomedId, NONE), "restore group");
    const restoredG = unwrapOk(await db_get_group(false, DB_KEY, doomedId), "get restored group");
    assert.equal(restoredG.tag, "Some");
    if (restoredG.tag === "Some") {
      assert.equal(restoredG.value.group.delete_at_ms.tag, "None");
    }

    // Re-schedule deletion so we can test fenced purge before vs. after 30 days
    const delAt2 = unwrapOk(
      await db_schedule_group_deletion(false, DB_KEY, doomedId, "Doomed Group", NONE),
      "schedule deletion #2",
    );

    // Day +15 (BEFORE 30-day grace period): recurring rent on Feb 28 IS due, purge is NOT due yet
    const day15Ms = delAt2 - 15 * 24 * 60 * 60 * 1000;
    setSimClock(day15Ms, day15Ms);
    const race1 = unwrapOk(
      await db_run_two_node_cron_race(false, DB_KEY, day15Ms, { year: 2025, month: 2, day: 28 }),
      "2-node cron race #1",
    );
    assert.equal(race1.length, 4);
    // Recurring tick: replica-a wins CAS lease (fired=true, affected=1), replica-b fenced out (fired=false, affected=0)
    assert.equal(race1[0].node_id, "replica-a");
    assert.equal(race1[0].fired, true);
    assert.equal(race1[0].fencing_token, 1);
    assert.equal(race1[0].affected_count, 1, "Feb 28 rent materialized exactly once");
    assert.equal(race1[1].node_id, "replica-b");
    assert.equal(race1[1].fired, false);
    assert.equal(race1[1].affected_count, 0, "replica-b fenced out");
    // Purge tick on day +15: replica-a wins lease, 0 groups purged (grace period not elapsed)
    assert.equal(race1[2].fired, true);
    assert.equal(race1[2].affected_count, 0);
    assert.equal(race1[3].fired, false);

    // Verify materialized Feb 28 expense has next link anchored back to Mar 31!
    const parisExps = unwrapOk(await db_list_expenses(false, DB_KEY, groupId, NONE), "list paris exps after cron");
    const febRent = parisExps.find(
      (e) => e.expense.title === "Shared Studio Rent" && e.expense.expense_month === 2 && e.expense.expense_day === 28,
    );
    assert.ok(febRent, "expected materialized Feb 28 recurring expense");
    assert.equal(febRent.recurring_link.tag, "Some");
    if (febRent.recurring_link.tag === "Some") {
      assert.equal(febRent.recurring_link.value.next_expense_year, 2025);
      assert.equal(febRent.recurring_link.value.next_expense_month, 3);
      assert.equal(febRent.recurring_link.value.next_expense_day, 31, "anchor_day=31 preserved across Feb 28 -> Mar 31!");
    }
    assert.ok(rentId.length > 0);

    // Day +31 (AFTER 30-day grace period): 2-node purge race deletes `Doomed Group` strictly once
    const day31Ms = delAt2 + 24 * 60 * 60 * 1000;
    setSimClock(day31Ms, day31Ms);
    const race2 = unwrapOk(
      await db_run_two_node_cron_race(false, DB_KEY, day31Ms, { year: 2025, month: 2, day: 28 }),
      "2-node cron race #2",
    );
    assert.equal(race2[0].affected_count, 0, "Feb 28 rent already materialized — idempotent");
    assert.equal(race2[2].fired, true);
    assert.equal(race2[2].affected_count, 1, "Doomed Group purged strictly once");
    assert.equal(race2[3].fired, false);
    assert.equal(race2[3].affected_count, 0);

    const afterPurge = unwrapOk(await db_get_group(false, DB_KEY, doomedId), "get purged group");
    assert.equal(afterPurge.tag, "None", "Doomed Group permanently purged");
    passed++;
  }

  // 8. Pure-Taut Server Integration Tests (`Spliit.ServerTests.tt`)
  {
    assert.equal(unwrapOk(await check_simpg_store_crud(), "Spliit.ServerTests.check_simpg_store_crud"), true);
    assert.equal(unwrapOk(await check_simpg_deletion_and_csv(), "Spliit.ServerTests.check_simpg_deletion_and_csv"), true);
    assert.equal(unwrapOk(await check_fenced_cron_race(), "Spliit.ServerTests.check_fenced_cron_race"), true);
    passed++;
  }

  console.log(`M2 Store & Cron Suite (${runtimeName}): ${passed}/8 suites PASS`);
}

await runSuite();
