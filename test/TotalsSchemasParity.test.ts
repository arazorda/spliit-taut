// Dual-runtime (Bun & Node) differential parity test suite for Milestone 1.5:
// `Spliit.Totals`, `Spliit.TotalsMath`, and `Spliit.Schemas`
// matching upstream `src/lib/totals.test.ts` and `src/lib/schemas.ts`.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, "../dist");

async function loadMod(rel: string) {
  return import(pathToFileURL(path.join(DIST, rel)).href);
}

const Balances = await loadMod("Spliit.Balances.mjs");
const Totals = await loadMod("Spliit.Totals.mjs");
const TotalsMath = await loadMod("Spliit.TotalsMath.mjs");
const Schemas = await loadMod("Spliit.Schemas.mjs");

const Some = <T>(value: T) => ({ tag: "Some", value });
const None = { tag: "None" };
const Split = {
  EVENLY: "Evenly",
  BY_SHARES: "ByShares",
  BY_PERCENTAGE: "ByPercentage",
  BY_AMOUNT: "ByAmount",
} as const;
const Rule = {
  NONE: "NoneRule",
  DAILY: "Daily",
  WEEKLY: "Weekly",
  MONTHLY: "Monthly",
  YEARLY: "Yearly",
} as const;

function ok<T>(res: any): T {
  assert.equal(res?.ok, true, `Expected { ok: true }, got: ${JSON.stringify(res)}`);
  return res.value as T;
}

function failKind(res: any): string {
  assert.equal(res?.ok, false, `Expected { ok: false }, got: ${JSON.stringify(res)}`);
  return String(res.error?.kind ?? "");
}

function calDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return { year: y, month: m, day: d };
}

function makeStatsExpense(partial: Partial<{
  id: string | null;
  title: string;
  expenseDate: string;
  amount: number;
  category: { id: number; grouping: string; name: string } | null;
  paidBy: string;
  paidFor: { participant_id: string; shares: number }[];
  splitMode: keyof typeof Split;
  isReimbursement: boolean;
  recurrenceRule: keyof typeof Rule;
}> = {}) {
  return {
    id: partial.id === null ? None : Some(partial.id ?? "expense"),
    title: partial.title ?? "Expense",
    expense_date: calDate(partial.expenseDate ?? "2024-01-01"),
    amount: partial.amount ?? 0,
    category: partial.category ? Some(partial.category) : None,
    paid_by: partial.paidBy ?? "alice",
    paid_for: partial.paidFor ?? [],
    split_mode: Split[partial.splitMode ?? "EVENLY"],
    is_reimbursement: partial.isReimbursement ?? false,
    recurrence_rule: Rule[partial.recurrenceRule ?? "NONE"],
  };
}

function splitStatsExpense(
  id: string,
  amount: number,
  paidFor: [string, number][],
  splitMode: keyof typeof Split = "EVENLY",
) {
  return makeStatsExpense({
    id,
    amount,
    splitMode,
    paidBy: paidFor[0][0],
    paidFor: paidFor.map(([participant_id, shares]) => ({ participant_id, shares })),
  });
}

function makeRandom(seed: number) {
  let state = seed >>> 0;
  return (bound: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % bound;
  };
}

const groceries = { id: 1, grouping: "Food and Drink", name: "Groceries" };
const transport = { id: 2, grouping: "Transportation", name: "Car" };

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
}

// ---------------------------------------------------------------------------
// 1. Spliit.Totals — Exact Parity with upstream `totals.test.ts`
// ---------------------------------------------------------------------------
test("Totals.calculate_share matches Balances across all split modes & 500 LCG runs (seed=20260811)", () => {
  const e95 = splitStatsExpense("e1", 9500, [
    ["alice", 1],
    ["bob", 1],
    ["carol", 1],
  ]);
  const shares = ["alice", "bob", "carol"].map((id) => ok<number>(Totals.calculate_share(Some(id), e95)));
  assert.equal(shares.reduce((s, x) => s + x, 0), 9500);
  assert.deepEqual([...shares].sort((a, b) => a - b), [3166, 3167, 3167]);

  // Reimbursements count as 0 in Totals, while Balances counts them
  const settlement = makeStatsExpense({
    amount: 500,
    isReimbursement: true,
    paidFor: [{ participant_id: "bob", shares: 1 }],
  });
  assert.equal(ok(Totals.calculate_share(Some("bob"), settlement)), 0);
  const settlementBals = ok<any[]>(
    Balances.get_balances([
      {
        id: settlement.id,
        paid_by: settlement.paid_by,
        amount: settlement.amount,
        split_mode: settlement.split_mode,
        is_reimbursement: settlement.is_reimbursement,
        paid_for: settlement.paid_for,
      },
    ]),
  );
  assert.equal(settlementBals.find((b) => b.participant_id === "bob")?.paid_for, 500);

  // Uninvolved participant gets 0
  assert.equal(ok(Totals.calculate_share(Some("carol"), splitStatsExpense("e1", 100, [["alice", 1]]))), 0);

  // Deliberately unnormalized shares match Balances identically
  const modes: (keyof typeof Split)[] = ["EVENLY", "BY_SHARES", "BY_PERCENTAGE", "BY_AMOUNT"];
  for (const mode of modes) {
    const pf: [string, number][] =
      mode === "BY_PERCENTAGE"
        ? [["alice", 6000], ["bob", 3000]]
        : mode === "BY_AMOUNT"
          ? [["alice", 60], ["bob", 30]]
          : [["alice", 2], ["bob", 1]];
    const exp = splitStatsExpense("e1", 100, pf, mode);
    const bals = ok<any[]>(
      Balances.get_balances([
        {
          id: exp.id,
          paid_by: exp.paid_by,
          amount: exp.amount,
          split_mode: exp.split_mode,
          is_reimbursement: false,
          paid_for: exp.paid_for,
        },
      ]),
    );
    for (const id of ["alice", "bob"]) {
      assert.equal(
        ok(Totals.calculate_share(Some(id), exp)),
        bals.find((b) => b.participant_id === id)?.paid_for,
      );
    }
  }

  // 500 seeded LCG runs (`seed=20260811`)
  const random = makeRandom(20260811);
  for (let run = 0; run < 500; run++) {
    const participants = Array.from({ length: 2 + random(6) }, (_, i) => `participant-${i}`);
    const pf: [string, number][] = participants
      .filter(() => random(2) === 0)
      .map((id) => [id, 1 + random(5000)]);
    if (pf.length === 0) pf.push([participants[0], 1 + random(5000)]);
    const mode = modes[random(modes.length)];
    const exp = splitStatsExpense(`run-${run}`, 1 + random(100000), pf, mode);
    const bals = ok<any[]>(
      Balances.get_balances([
        {
          id: exp.id,
          paid_by: exp.paid_by,
          amount: exp.amount,
          split_mode: exp.split_mode,
          is_reimbursement: false,
          paid_for: exp.paid_for,
        },
      ]),
    );
    const balMap = new Map(bals.map((b) => [b.participant_id, b.paid_for]));
    for (const id of participants) {
      assert.equal(ok(Totals.calculate_share(Some(id), exp)), balMap.get(id) ?? 0);
    }
  }
});

test("Totals.get_total_group_spending, active user paid/share, and participant shares conservation", () => {
  const expenses = [
    splitStatsExpense("e1", 9500, [["alice", 1], ["bob", 1], ["carol", 1]]),
    splitStatsExpense("e2", 10000, [["alice", 1], ["bob", 2]], "BY_SHARES"),
  ];
  const groupTotal = ok<number>(Totals.get_total_group_spending(expenses));
  assert.equal(groupTotal, 19500);
  const sumShares = ["alice", "bob", "carol"].reduce(
    (s, id) => s + ok<number>(Totals.get_total_active_user_share(Some(id), expenses)),
    0,
  );
  assert.equal(sumShares, groupTotal);
  assert.equal(ok(Totals.get_total_active_user_share(Some("dave"), expenses)), 0);
  assert.equal(ok(Totals.get_total_active_user_paid_for(Some("alice"), expenses)), 19500);
  assert.equal(ok(Totals.get_total_active_user_paid_for(None, expenses)), 0);
});

test("Totals.get_spending_by_category & get_expenses_by_category match upstream", () => {
  const byCat = ok<any[]>(
    Totals.get_spending_by_category([
      makeStatsExpense({ amount: 1000, category: groceries }),
      makeStatsExpense({ amount: 500, category: groceries }),
      makeStatsExpense({ amount: 3000, category: transport }),
      makeStatsExpense({ amount: 9999, category: transport, isReimbursement: true }),
    ]),
  );
  assert.deepEqual(
    byCat.map((x) => ({ ...x })),
    [
      { category_id: 2, grouping: "Transportation", name: "Car", total: 3000 },
      { category_id: 1, grouping: "Food and Drink", name: "Groceries", total: 1500 },
    ],
  );

  const uncat = ok<any[]>(Totals.get_spending_by_category([makeStatsExpense({ amount: 200, category: null })]));
  assert.deepEqual(
    uncat.map((x) => ({ ...x })),
    [{ category_id: 0, grouping: "Uncategorized", name: "General", total: 200 }],
  );

  const drill = ok<any[]>(
    Totals.get_expenses_by_category(
      [
        makeStatsExpense({ id: "a", amount: 1000, category: groceries, expenseDate: "2024-01-10" }),
        makeStatsExpense({ id: "b", amount: 500, category: groceries, expenseDate: "2024-02-20" }),
        makeStatsExpense({ id: "c", amount: 3000, category: transport, expenseDate: "2024-03-01" }),
        makeStatsExpense({ id: "d", amount: 9999, category: groceries, isReimbursement: true, expenseDate: "2024-04-01" }),
      ],
      1,
    ),
  );
  assert.deepEqual(drill.map((e) => e.id.value), ["b", "a"]);

  const drillUncat = ok<any[]>(
    Totals.get_expenses_by_category(
      [
        makeStatsExpense({ id: "a", amount: 200, category: null }),
        makeStatsExpense({ id: "b", amount: 300, category: groceries }),
      ],
      0,
    ),
  );
  assert.deepEqual(drillUncat.map((e) => e.id.value), ["a"]);
});

test("Totals.get_expenses_by_month, filter_expenses_by_date_range, get_spending_over_time, get_spending_summary", () => {
  const byMonth = ok<any[]>(
    Totals.get_expenses_by_month(
      [
        makeStatsExpense({ id: "a", expenseDate: "2024-03-05" }),
        makeStatsExpense({ id: "b", expenseDate: "2024-03-25" }),
        makeStatsExpense({ id: "c", expenseDate: "2024-04-01" }),
        makeStatsExpense({ id: "d", isReimbursement: true, expenseDate: "2024-03-15" }),
      ],
      2024,
      3,
    ),
  );
  assert.deepEqual(byMonth.map((e) => e.id.value), ["b", "a"]);

  const rangeExps = [
    makeStatsExpense({ id: "1", expenseDate: "2026-01-15" }),
    makeStatsExpense({ id: "2", expenseDate: "2026-02-10" }),
    makeStatsExpense({ id: "3", expenseDate: "2026-03-20" }),
  ];
  assert.equal(ok<any[]>(Totals.filter_expenses_by_date_range(rangeExps, None, None)).length, 3);
  const febOnly = ok<any[]>(
    Totals.filter_expenses_by_date_range(rangeExps, Some(calDate("2026-02-01")), Some(calDate("2026-02-28"))),
  );
  assert.deepEqual(febOnly.map((e) => e.id.value), ["2"]);
  assert.equal(ok<any[]>(Totals.filter_expenses_by_date_range(rangeExps, Some(calDate("2026-02-10")), None)).length, 2);

  const overTime = ok<any[]>(
    Totals.get_spending_over_time([
      makeStatsExpense({ amount: 1000, expenseDate: "2026-01-15" }),
      makeStatsExpense({ amount: 500, expenseDate: "2026-01-20" }),
      makeStatsExpense({ amount: 9999, expenseDate: "2026-01-05", isReimbursement: true }),
      makeStatsExpense({ amount: 300, expenseDate: "2026-03-01" }),
    ]),
  );
  assert.deepEqual(
    overTime.map((x) => ({ ...x })),
    [
      { year: 2026, month: 1, total: 1500 },
      { year: 2026, month: 2, total: 0 },
      { year: 2026, month: 3, total: 300 },
    ],
  );
  assert.deepEqual(ok(Totals.get_spending_over_time([])), []);

  const summary = ok<any>(
    Totals.get_spending_summary([
      makeStatsExpense({ amount: 1000, title: "Hotel", expenseDate: "2026-01-15" }),
      makeStatsExpense({ amount: 500, title: "Lunch", expenseDate: "2026-01-10" }),
      makeStatsExpense({ amount: 99999, title: "Refund", expenseDate: "2026-01-20", isReimbursement: true }),
    ]),
  );
  assert.equal(summary.expense_count, 2);
  assert.equal(summary.total_spending, 1500);
  assert.equal(summary.average_expense, 750);
  assert.deepEqual({ ...summary.largest_expense.value }, { title: "Hotel", amount: 1000 });
  assert.deepEqual({ ...summary.first_date.value }, { year: 2026, month: 1, day: 10 });
  assert.deepEqual({ ...summary.last_date.value }, { year: 2026, month: 1, day: 15 });

  const emptySummary = ok<any>(Totals.get_spending_summary([]));
  assert.equal(emptySummary.expense_count, 0);
  assert.equal(emptySummary.total_spending, 0);
  assert.equal(emptySummary.average_expense, 0);
  assert.equal(emptySummary.largest_expense.tag, "None");
  assert.equal(emptySummary.first_date.tag, "None");
  assert.equal(emptySummary.last_date.tag, "None");
});

test("Totals.get_spending_by_participant & get_recurring_spending match upstream exactly (zero floats!)", () => {
  const byPart = ok<any[]>(
    Totals.get_spending_by_participant(
      [
        { id: "alice", name: "Alice" },
        { id: "bob", name: "Bob" },
      ],
      [
        makeStatsExpense({
          amount: 1000,
          paidBy: "alice",
          paidFor: [
            { participant_id: "alice", shares: 1 },
            { participant_id: "bob", shares: 1 },
          ],
        }),
      ],
    ),
  );
  assert.deepEqual(
    byPart.map((x) => ({ ...x })),
    [
      { participant_id: "alice", name: "Alice", paid: 1000, paid_count: 1, share: 500 },
      { participant_id: "bob", name: "Bob", paid: 0, paid_count: 0, share: 500 },
    ],
  );

  // Conservation across uneven & percentage splits
  const threeExps = [
    splitStatsExpense("e1", 9500, [["alice", 1], ["bob", 1], ["carol", 1]]),
    splitStatsExpense("e2", 3300, [["alice", 3333], ["bob", 3333], ["carol", 3334]], "BY_PERCENTAGE"),
  ];
  const threePart = ok<any[]>(
    Totals.get_spending_by_participant(
      [
        { id: "alice", name: "alice" },
        { id: "bob", name: "bob" },
        { id: "carol", name: "carol" },
      ],
      threeExps,
    ),
  );
  assert.equal(
    threePart.reduce((s, x) => s + x.share, 0),
    ok(Totals.get_total_group_spending(threeExps)),
  );

  // Recurring spending exact rational parity vs upstream JS float math
  const rec = ok<any>(
    Totals.get_recurring_spending([
      makeStatsExpense({ amount: 1000, recurrenceRule: "MONTHLY" }),
      makeStatsExpense({ amount: 500, recurrenceRule: "MONTHLY" }),
      makeStatsExpense({ amount: 700, recurrenceRule: "WEEKLY" }),
      makeStatsExpense({ amount: 100, recurrenceRule: "DAILY" }),
      makeStatsExpense({ amount: 12000, recurrenceRule: "YEARLY" }),
      makeStatsExpense({ amount: 999, recurrenceRule: "NONE" }),
      makeStatsExpense({ amount: 999, recurrenceRule: "MONTHLY", isReimbursement: true }),
    ]),
  );
  assert.equal(rec.count, 5);
  assert.deepEqual(
    rec.by_period.map((x: any) => ({ ...x })),
    [
      { period: "Daily", count: 1, total: 100 },
      { period: "Weekly", count: 1, total: 700 },
      { period: "Monthly", count: 2, total: 1500 },
      { period: "Yearly", count: 1, total: 12000 },
    ],
  );
  const expectedMonthly = Math.round(100 * (365.25 / 12) + 700 * (365.25 / 12 / 7) + 1500 + 12000 / 12);
  const expectedYearly = Math.round(100 * 365.25 + 700 * (365.25 / 7) + 1500 * 12 + 12000);
  assert.equal(rec.estimated_monthly, expectedMonthly);
  assert.equal(rec.estimated_yearly, expectedYearly);

  const recEmpty = ok<any>(Totals.get_recurring_spending([makeStatsExpense({ amount: 1000, recurrenceRule: "NONE" })]));
  assert.equal(recEmpty.count, 0);
  assert.deepEqual(recEmpty.by_period, []);
  assert.equal(recEmpty.estimated_monthly, 0);
  assert.equal(recEmpty.estimated_yearly, 0);

  // Direct TotalsMath round_half_up_div sanity (including negative half toward +Inf matching JS Math.round)
  assert.equal(ok(TotalsMath.round_half_up_div(5, 2)), Math.round(5 / 2));
  assert.equal(ok(TotalsMath.round_half_up_div(-5, 2)), Math.round(-5 / 2));
  assert.equal(ok(TotalsMath.round_half_up_div(-3, 2)), Math.round(-3 / 2));
});

// ---------------------------------------------------------------------------
// 2. Spliit.Schemas — L3 Proved Form Validation Parity (`schemas.ts`)
// ---------------------------------------------------------------------------
test("Schemas.validate_group_form enforces bounds, ISO-4217 code, and duplicate participant names", () => {
  const validGroup = {
    name: "Ski Trip",
    information: Some("Alps 2026"),
    currency: "€",
    currency_code: Some("EUR"),
    participants: [
      { id: Some("p1"), name: "Alice" },
      { id: None, name: "Bob" },
    ],
  };
  const g = ok<any>(Schemas.validate_group_form(validGroup));
  assert.equal(g.name, "Ski Trip");
  assert.equal(g.participants.length, 2);

  assert.equal(failKind(Schemas.validate_group_form({ ...validGroup, name: "A" })), "Spliit.Schemas.SchemaError.GroupNameTooShort");
  assert.equal(failKind(Schemas.validate_group_form({ ...validGroup, name: "x".repeat(51) })), "Spliit.Schemas.SchemaError.GroupNameTooLong");
  assert.equal(failKind(Schemas.validate_group_form({ ...validGroup, currency: "" })), "Spliit.Schemas.SchemaError.CurrencyTooShort");
  assert.equal(failKind(Schemas.validate_group_form({ ...validGroup, currency_code: Some("US") })), "Spliit.Schemas.SchemaError.InvalidCurrencyCode");
  assert.equal(failKind(Schemas.validate_group_form({ ...validGroup, participants: [] })), "Spliit.Schemas.SchemaError.EmptyParticipants");
  assert.equal(
    failKind(
      Schemas.validate_group_form({
        ...validGroup,
        participants: [
          { id: None, name: "Alice" },
          { id: None, name: "Alice" },
        ],
      }),
    ),
    "Spliit.Schemas.SchemaError.DuplicateParticipantName",
  );
  // Empty string currency_code is allowed just like upstream `z.literal('')`
  assert.equal(Schemas.validate_group_form({ ...validGroup, currency_code: Some("") }).ok, true);
});

test("Schemas.validate_expense_form enforces amount bounds, positive shares, BY_AMOUNT & BY_PERCENTAGE sums", () => {
  const baseExpense = {
    expense_date: { year: 2026, month: 2, day: 15 },
    title: "Lift Passes",
    category_id: 2,
    amount: 10000,
    original_amount: None,
    original_currency: None,
    conversion_rate_micros: None,
    paid_by: "p1",
    paid_for: [
      { participant_id: "p1", shares: 1 },
      { participant_id: "p2", shares: 1 },
    ],
    split_mode: Split.EVENLY,
    save_default_splitting_options: false,
    is_reimbursement: false,
    notes: Some("2-day pass"),
    recurrence_rule: Rule.NONE,
  };

  const v = ok<any>(Schemas.validate_expense_form(baseExpense));
  assert.equal(v.amount, 10000);
  assert.equal(v.paid_for.length, 2);

  assert.equal(failKind(Schemas.validate_expense_form({ ...baseExpense, title: "X" })), "Spliit.Schemas.SchemaError.ExpenseTitleTooShort");
  assert.equal(failKind(Schemas.validate_expense_form({ ...baseExpense, amount: 0 })), "Spliit.Schemas.SchemaError.AmountZero");
  assert.equal(failKind(Schemas.validate_expense_form({ ...baseExpense, amount: 1_000_000_001 })), "Spliit.Schemas.SchemaError.AmountOutOfRange");
  assert.equal(
    failKind(Schemas.validate_expense_form({ ...baseExpense, conversion_rate_micros: Some(0) })),
    "Spliit.Schemas.SchemaError.ConversionRateNotPositive",
  );
  assert.equal(
    failKind(Schemas.validate_expense_form({ ...baseExpense, paid_for: [{ participant_id: "p1", shares: 0 }] })),
    "Spliit.Schemas.SchemaError.ZeroOrNegativeShares",
  );

  // BY_PERCENTAGE must sum to 10_000
  assert.equal(
    failKind(
      Schemas.validate_expense_form({
        ...baseExpense,
        split_mode: Split.BY_PERCENTAGE,
        paid_for: [
          { participant_id: "p1", shares: 6000 },
          { participant_id: "p2", shares: 3000 },
        ],
      }),
    ),
    "Spliit.Schemas.SchemaError.PercentageSumMismatch",
  );
  assert.equal(
    Schemas.validate_expense_form({
      ...baseExpense,
      split_mode: Split.BY_PERCENTAGE,
      paid_for: [
        { participant_id: "p1", shares: 6000 },
        { participant_id: "p2", shares: 4000 },
      ],
    }).ok,
    true,
  );

  // BY_AMOUNT must sum to amount
  assert.equal(
    failKind(
      Schemas.validate_expense_form({
        ...baseExpense,
        split_mode: Split.BY_AMOUNT,
        paid_for: [
          { participant_id: "p1", shares: 6000 },
          { participant_id: "p2", shares: 3000 },
        ],
      }),
    ),
    "Spliit.Schemas.SchemaError.AmountSumMismatch",
  );
  assert.equal(
    Schemas.validate_expense_form({
      ...baseExpense,
      split_mode: Split.BY_AMOUNT,
      paid_for: [
        { participant_id: "p1", shares: 6000 },
        { participant_id: "p2", shares: 4000 },
      ],
    }).ok,
    true,
  );
});

const rt = typeof (globalThis as any).Bun !== "undefined" ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;
console.log(`PASS (${rt}): ${passed}/${passed} Milestone 1.5 Spliit-Taut Totals & Schemas parity checks passed.`);
