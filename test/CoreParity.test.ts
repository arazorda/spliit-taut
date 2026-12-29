// Dual-runtime (Bun & Node) differential parity & hostile-JS boundary test suite
// for Milestone 1 (`Spliit.{Shares,SharesMath,Balances,Currency,Recurrence,Deletion}`).
//
// Verifies 100% behavioral parity against upstream `spliit-app/spliit`
// (@ f293974bb3f0da063c1ced76a4abeb48eddee1e3) across all Jest unit vectors
// plus 500 randomized multi-mode differential trials.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(__dirname, "../dist");

async function loadMod(rel: string) {
  return import(pathToFileURL(path.join(DIST, rel)).href);
}

const Shares = await loadMod("Spliit.Shares.mjs");
const Balances = await loadMod("Spliit.Balances.mjs");
const Currency = await loadMod("Spliit.Currency.mjs");
const Recurrence = await loadMod("Spliit.Recurrence.mjs");
const Deletion = await loadMod("Spliit.Deletion.mjs");

// Helpers for Taut's frozen public ESM facade types (`dist/*.d.ts`)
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

// ---------------------------------------------------------------------------
// Upstream reference oracle (verbatim algorithms from spliit-app/spliit)
// ---------------------------------------------------------------------------
function upstreamHashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function upstreamApportion(amount: number, shares: number[], totalShares: number, offset: number): number[] {
  const count = shares.length;
  if (count === 0) return [];
  if (totalShares === 0) return shares.map(() => 0);
  const amounts: number[] = [];
  const remainders: { index: number; remainder: number }[] = [];
  let distributed = 0;
  shares.forEach((share, index) => {
    const exact = amount * share;
    const base = Math.floor(exact / totalShares);
    amounts.push(base);
    distributed += base;
    remainders.push({ index, remainder: exact - base * totalShares });
  });
  const remaining = amount - distributed;
  if (remaining === 0) return amounts;
  remainders.sort((a, b) => {
    if (a.remainder !== b.remainder) return b.remainder - a.remainder;
    const rotate = (index: number) => (index - offset + count) % count;
    return rotate(a.index) - rotate(b.index);
  });
  for (let i = 0; i < remaining; i++) amounts[remainders[i].index] += 1;
  return amounts;
}

function upstreamGetExpenseShares(expense: {
  id?: string | null;
  amount: number;
  splitMode: keyof typeof Split;
  paidFor: { participantId: string; shares: number }[];
}): Map<string, number> {
  const paidFors = [...expense.paidFor].sort((a, b) => (a.participantId < b.participantId ? -1 : 1));
  const shares = expense.splitMode === "EVENLY" ? paidFors.map(() => 1) : paidFors.map((x) => x.shares);
  const totalShares = shares.reduce((s, v) => s + v, 0);
  const offset = expense.id && paidFors.length > 0 ? upstreamHashString(expense.id) % paidFors.length : 0;
  const amounts = upstreamApportion(expense.amount, shares, totalShares, offset);
  return new Map(paidFors.map(({ participantId }, i) => [participantId, amounts[i]]));
}

function makeRandom(seed: number) {
  let state = seed >>> 0;
  return (bound: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % bound;
  };
}

function distributePos(total: number, count: number): number[] {
  const base = Math.floor(total / count);
  const out = Array.from({ length: count }, () => base);
  for (let i = 0; i < total - base * count; i++) out[i] += 1;
  return out;
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
}

// ---------------------------------------------------------------------------
// 1. Spliit.Shares — Exact Parity with upstream `shares.test.ts`
// ---------------------------------------------------------------------------
test("Shares.hash_fnv1a_32 matches JS FNV-1a bit-for-bit across ASCII & Unicode", () => {
  for (const s of ["", "e1", "expense-0", "expense-1", "expense-49", "abc", "héllo", "🚀🎉", "group-1234567890"]) {
    assert.equal(ok(Shares.hash_fnv1a_32(s)), upstreamHashString(s), `FNV-1a mismatch on ${JSON.stringify(s)}`);
  }
});

test("Shares.get_expense_shares splits whole amount across all 4 split modes", () => {
  const entries = [
    { participant_id: "alice", shares: 1 },
    { participant_id: "bob", shares: 1 },
    { participant_id: "carol", shares: 1 },
  ];
  for (const mode of Object.values(Split)) {
    const out = ok<any[]>(Shares.get_expense_shares(Some("e1"), 9500, mode, entries));
    const total = out.reduce((s, x) => s + x.amount, 0);
    assert.equal(total, 9500);
    assert.deepEqual(
      out.map((x) => x.amount).sort((a, b) => a - b),
      [3166, 3167, 3167],
    );
  }
});

test("Shares.get_expense_shares ignores stored shares in EVENLY mode", () => {
  const out = ok<any[]>(
    Shares.get_expense_shares(Some("e1"), 100, Split.EVENLY, [
      { participant_id: "alice", shares: 7 },
      { participant_id: "bob", shares: 1 },
    ]),
  );
  const m = new Map(out.map((x) => [x.participant_id, x.amount]));
  assert.equal(m.get("alice"), 50);
  assert.equal(m.get("bob"), 50);
});

test("Shares.get_expense_shares splits BY_SHARES, BY_AMOUNT, unnormalized BY_PERCENTAGE & BY_AMOUNT", () => {
  const byShares = new Map(
    ok<any[]>(
      Shares.get_expense_shares(Some("e1"), 100, Split.BY_SHARES, [
        { participant_id: "alice", shares: 1 },
        { participant_id: "bob", shares: 2 },
      ]),
    ).map((x) => [x.participant_id, x.amount]),
  );
  assert.equal(byShares.get("alice"), 33);
  assert.equal(byShares.get("bob"), 67);

  const byAmt = new Map(
    ok<any[]>(
      Shares.get_expense_shares(Some("e1"), 1000, Split.BY_AMOUNT, [
        { participant_id: "alice", shares: 333 },
        { participant_id: "bob", shares: 333 },
        { participant_id: "carol", shares: 334 },
      ]),
    ).map((x) => [x.participant_id, x.amount]),
  );
  assert.equal(byAmt.get("alice"), 333);
  assert.equal(byAmt.get("bob"), 333);
  assert.equal(byAmt.get("carol"), 334);

  const byPctUnnorm = new Map(
    ok<any[]>(
      Shares.get_expense_shares(Some("e1"), 100, Split.BY_PERCENTAGE, [
        { participant_id: "alice", shares: 6000 },
        { participant_id: "bob", shares: 2000 },
      ]),
    ).map((x) => [x.participant_id, x.amount]),
  );
  assert.equal(byPctUnnorm.get("alice"), 75);
  assert.equal(byPctUnnorm.get("bob"), 25);

  const byAmtUnnorm = ok<any[]>(
    Shares.get_expense_shares(Some("e1"), 100, Split.BY_AMOUNT, [
      { participant_id: "alice", shares: 30 },
      { participant_id: "bob", shares: 30 },
    ]),
  );
  assert.equal(byAmtUnnorm.reduce((s, x) => s + x.amount, 0), 100);
});

test("Shares.get_expense_shares handles negative income, zero weights, empty paidFor, and order independence", () => {
  const neg = ok<any[]>(
    Shares.get_expense_shares(Some("e1"), -9500, Split.EVENLY, [
      { participant_id: "alice", shares: 1 },
      { participant_id: "bob", shares: 1 },
      { participant_id: "carol", shares: 1 },
    ]),
  );
  assert.equal(neg.reduce((s, x) => s + x.amount, 0), -9500);
  assert.deepEqual(
    neg.map((x) => x.amount).sort((a, b) => a - b),
    [-3167, -3167, -3166],
  );

  const zeros = ok<any[]>(
    Shares.get_expense_shares(Some("e1"), 100, Split.BY_SHARES, [
      { participant_id: "alice", shares: 0 },
      { participant_id: "bob", shares: 0 },
    ]),
  );
  assert.deepEqual(zeros.map((x) => x.amount), [0, 0]);

  assert.deepEqual(ok(Shares.get_expense_shares(Some("e1"), 100, Split.EVENLY, [])), []);

  const forward = [
    { participant_id: "alice", shares: 1 },
    { participant_id: "bob", shares: 1 },
    { participant_id: "carol", shares: 1 },
  ];
  assert.deepEqual(
    ok(Shares.get_expense_shares(Some("e1"), 100, Split.EVENLY, [...forward].reverse())),
    ok(Shares.get_expense_shares(Some("e1"), 100, Split.EVENLY, forward)),
  );
});

test("Shares.get_expense_shares rotates leftover unit across 50 expenses identically to upstream", () => {
  const participants = ["alice", "bob", "carol"];
  const receivers = new Set<string>();
  for (let i = 0; i < 50; i++) {
    const id = `expense-${i}`;
    const entries = participants.map((p) => ({ participant_id: p, shares: 1 }));
    const tautOut = ok<any[]>(Shares.get_expense_shares(Some(id), 100, Split.EVENLY, entries));
    const upOut = upstreamGetExpenseShares({
      id,
      amount: 100,
      splitMode: "EVENLY",
      paidFor: participants.map((p) => ({ participantId: p, shares: 1 })),
    });
    for (const item of tautOut) {
      assert.equal(item.amount, upOut.get(item.participant_id), `Mismatch on ${id}/${item.participant_id}`);
      if (item.amount === 34) receivers.add(item.participant_id);
    }
  }
  assert.deepEqual(receivers, new Set(participants));

  const noId = new Map(
    ok<any[]>(
      Shares.get_expense_shares(None, 100, Split.EVENLY, [
        { participant_id: "bob", shares: 1 },
        { participant_id: "alice", shares: 1 },
        { participant_id: "carol", shares: 1 },
      ]),
    ).map((x) => [x.participant_id, x.amount]),
  );
  assert.equal(noId.get("alice"), 34);
});

test("Shares.get_participant_share and Shares.distribute_amount match upstream", () => {
  const entries = [
    { participant_id: "alice", shares: 1 },
    { participant_id: "bob", shares: 1 },
  ];
  assert.equal(ok(Shares.get_participant_share(Some("alice"), Some("e1"), 100, Split.EVENLY, entries)), 50);
  assert.equal(ok(Shares.get_participant_share(Some("carol"), Some("e1"), 100, Split.EVENLY, entries)), 0);
  assert.equal(ok(Shares.get_participant_share(None, Some("e1"), 100, Split.EVENLY, entries)), 0);

  assert.deepEqual(ok(Shares.distribute_amount(9500, 3)), [3167, 3167, 3166]);
  assert.deepEqual(ok(Shares.distribute_amount(900, 3)), [300, 300, 300]);
  assert.deepEqual(ok(Shares.distribute_amount(-9500, 3)), [-3166, -3167, -3167]);
  assert.deepEqual(ok(Shares.distribute_amount(100, 0)), []);
});

// ---------------------------------------------------------------------------
// 2. Spliit.Balances — Exact Parity with upstream `balances.test.ts` (incl. 500 LCG runs)
// ---------------------------------------------------------------------------
function makeExp(
  id: string | null,
  paidBy: string,
  amount: number,
  paidFor: { participant_id: string; shares: number }[],
  splitMode: keyof typeof Split = "EVENLY",
  isReimbursement = false,
) {
  return {
    id: id === null ? None : Some(id),
    paid_by: paidBy,
    amount,
    split_mode: Split[splitMode],
    is_reimbursement: isReimbursement,
    paid_for: paidFor,
  };
}

test("Balances.get_balances & get_suggested_reimbursements settle completely", () => {
  const expenses = [
    makeExp("e1", "alice", 500000, [
      { participant_id: "alice", shares: 1 },
      { participant_id: "bob", shares: 1 },
      { participant_id: "carol", shares: 1 },
    ]),
    makeExp("e2", "bob", 12345, [
      { participant_id: "alice", shares: 1 },
      { participant_id: "bob", shares: 1 },
      { participant_id: "carol", shares: 1 },
    ]),
    makeExp("e3", "carol", 999, [
      { participant_id: "alice", shares: 1 },
      { participant_id: "bob", shares: 1 },
    ]),
  ];

  const bals = ok<any[]>(Balances.get_balances(expenses));
  assert.equal(ok(Balances.sum_balance_totals(bals)), 0);

  const reimbs = ok<any[]>(Balances.get_suggested_reimbursements(bals));
  assert.ok(reimbs.length > 0);
  const pubBals = ok<any[]>(Balances.get_public_balances(reimbs));
  assert.equal(ok(Balances.sum_balance_totals(pubBals)), 0);

  const settled = [
    ...expenses,
    ...reimbs.map((r, idx) =>
      makeExp(`settle-${idx}`, r.from, r.amount, [{ participant_id: r.to, shares: 1 }], "EVENLY", true),
    ),
  ];
  const finalBals = ok<any[]>(Balances.get_balances(settled));
  for (const b of finalBals) {
    assert.equal(b.total, 0);
  }
  assert.deepEqual(ok(Balances.get_suggested_reimbursements(finalBals)), []);
});

test("Balances 500-run seeded LCG differential parity vs upstream (seed=20260804)", () => {
  const MODES: (keyof typeof Split)[] = ["EVENLY", "BY_SHARES", "BY_PERCENTAGE", "BY_AMOUNT"];
  const rand = makeRandom(20260804);

  for (let run = 0; run < 500; run++) {
    const participants = Array.from({ length: 2 + rand(7) }, (_, i) => `participant-${i}`);
    const expCount = 1 + rand(6);
    const tautExpenses: any[] = [];
    const upPaid = new Map<string, number>();
    const upPaidFor = new Map<string, number>();

    for (let eIdx = 0; eIdx < expCount; eIdx++) {
      const id = `run-${run}-expense-${eIdx}`;
      const mode = MODES[rand(MODES.length)];
      const pf = participants.filter(() => rand(2) === 0);
      if (pf.length === 0) pf.push(participants[rand(participants.length)]);
      const amount = pf.length + rand(100000);
      const paidBy = participants[rand(participants.length)];

      let paidForEntries: { participant_id: string; shares: number }[];
      if (mode === "BY_SHARES") {
        paidForEntries = pf.map((p) => ({ participant_id: p, shares: 1 + rand(10) }));
      } else if (mode === "BY_PERCENTAGE" || mode === "BY_AMOUNT") {
        const dist = distributePos(mode === "BY_PERCENTAGE" ? 10000 : amount, pf.length);
        paidForEntries = pf.map((p, idx) => ({ participant_id: p, shares: dist[idx] }));
      } else {
        paidForEntries = pf.map((p) => ({ participant_id: p, shares: 1 }));
      }

      tautExpenses.push(makeExp(id, paidBy, amount, paidForEntries, mode));
      upPaid.set(paidBy, (upPaid.get(paidBy) ?? 0) + amount);
      const upShares = upstreamGetExpenseShares({
        id,
        amount,
        splitMode: mode,
        paidFor: paidForEntries.map((x) => ({ participantId: x.participant_id, shares: x.shares })),
      });
      for (const [pid, sh] of upShares) {
        upPaidFor.set(pid, (upPaidFor.get(pid) ?? 0) + sh);
      }
    }

    const tautBals = ok<any[]>(Balances.get_balances(tautExpenses));
    assert.equal(ok(Balances.sum_balance_totals(tautBals)), 0, `Non-zero sum on run ${run}`);

    const allIds = new Set([...upPaid.keys(), ...upPaidFor.keys()]);
    assert.equal(tautBals.length, allIds.size);
    for (const b of tautBals) {
      const expPaid = upPaid.get(b.participant_id) ?? 0;
      const expPaidFor = upPaidFor.get(b.participant_id) ?? 0;
      assert.equal(b.paid, expPaid, `paid mismatch run=${run} id=${b.participant_id}`);
      assert.equal(b.paid_for, expPaidFor, `paid_for mismatch run=${run} id=${b.participant_id}`);
      assert.equal(b.total, expPaid - expPaidFor);
    }

    if (run % 5 === 0) {
      const reimbs = ok<any[]>(Balances.get_suggested_reimbursements(tautBals));
      const settled = [
        ...tautExpenses,
        ...reimbs.map((r, idx) =>
          makeExp(`s-${run}-${idx}`, r.from, r.amount, [{ participant_id: r.to, shares: 1 }], "EVENLY", true),
        ),
      ];
      for (const fb of ok<any[]>(Balances.get_balances(settled))) {
        assert.equal(fb.total, 0, `Unsettled balance on run ${run}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Spliit.Recurrence — Exact Parity with upstream `recurrence.test.ts`
// ---------------------------------------------------------------------------
test("Recurrence.uses_anchor_day & next_recurring_date match upstream edge cases", () => {
  assert.equal(ok(Recurrence.uses_anchor_day(Rule.MONTHLY)), true);
  assert.equal(ok(Recurrence.uses_anchor_day(Rule.YEARLY)), true);
  assert.equal(ok(Recurrence.uses_anchor_day(Rule.DAILY)), false);
  assert.equal(ok(Recurrence.uses_anchor_day(Rule.WEEKLY)), false);
  assert.equal(ok(Recurrence.uses_anchor_day(Rule.NONE)), false);

  const jan31 = { year: 2025, month: 1, day: 31 };
  const feb28 = ok<any>(Recurrence.next_recurring_date(Rule.MONTHLY, jan31, Some(31)));
  assert.deepEqual({ ...feb28 }, { year: 2025, month: 2, day: 28 });
  const mar31 = ok<any>(Recurrence.next_recurring_date(Rule.MONTHLY, feb28, Some(31)));
  assert.deepEqual({ ...mar31 }, { year: 2025, month: 3, day: 31 });

  assert.deepEqual(
    { ...ok<any>(Recurrence.next_recurring_date(Rule.MONTHLY, { year: 2024, month: 1, day: 31 }, Some(31))) },
    { year: 2024, month: 2, day: 29 },
  );

  assert.deepEqual({ ...ok<any>(Recurrence.next_recurring_date(Rule.DAILY, jan31, None)) }, { year: 2025, month: 2, day: 1 });
  assert.deepEqual({ ...ok<any>(Recurrence.next_recurring_date(Rule.WEEKLY, jan31, None)) }, { year: 2025, month: 2, day: 7 });

  let d: any = { year: 2024, month: 2, day: 29 };
  const seq: string[] = [];
  for (let i = 0; i < 4; i++) {
    d = ok(Recurrence.next_recurring_date(Rule.YEARLY, d, Some(29)));
    seq.push(`${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`);
  }
  assert.deepEqual(seq, ["2025-02-28", "2026-02-28", "2027-02-28", "2028-02-29"]);

  assert.deepEqual(
    { ...ok<any>(Recurrence.next_recurring_date(Rule.MONTHLY, { year: 2025, month: 12, day: 31 }, Some(31))) },
    { year: 2026, month: 1, day: 31 },
  );

  const priorMs = Date.UTC(2025, 0, 31, 13, 45);
  const nextInst = ok<any>(Recurrence.next_recurring_instant(Rule.MONTHLY, { epoch_ms: priorMs }, Some(31)));
  assert.equal(new Date(nextInst.epoch_ms).toISOString(), "2025-02-28T13:45:00.000Z");

  assert.deepEqual({ ...ok<any>(Recurrence.next_recurring_date(Rule.NONE, jan31, None)) }, jan31);
});

// ---------------------------------------------------------------------------
// 4. Spliit.Currency — Exact Parity with upstream `currency-conversion.test.ts`
// ---------------------------------------------------------------------------
test("Currency conversions match upstream test vectors with exact arithmetic", () => {
  assert.equal(ok(Currency.convert_to_group_minor(13021, 2, 2, 38_400_000)), 500006);
  assert.equal(ok(Currency.convert_to_group_minor(1000, 2, 0, 163_456_000)), 1635);
  assert.equal(ok(Currency.convert_to_group_minor(-1000, 2, 2, 38_400_000)), -38400);

  assert.equal(ok(Currency.convert_to_original_minor(500000, 2, 2, 38_400_000)), 13021);
  assert.equal(ok(Currency.convert_to_original_minor(10000, 2, 0, 6_400)), 15625);

  assert.equal(failKind(Currency.convert_to_group_minor(10000, 2, 2, 0)), "Spliit.Currency.CurrencyError.NonPositiveRate");
  assert.equal(failKind(Currency.convert_to_group_minor(10000, 2, 2, -1_000_000)), "Spliit.Currency.CurrencyError.NonPositiveRate");
  assert.equal(failKind(Currency.convert_to_original_minor(10000, 2, 2, 0)), "Spliit.Currency.CurrencyError.NonPositiveRate");

  assert.equal(ok(Currency.convert_to_group_dec2("130.21", "38.400000")), "5000.06");
  assert.equal(ok(Currency.convert_to_original_dec2("5000.00", "38.400000")), "130.21");
});

// ---------------------------------------------------------------------------
// 5. Spliit.Deletion — Lifecycle State Machine & Terminal Purge
// ---------------------------------------------------------------------------
test("Deletion state machine enforces confirmation, 30-day grace period, restore, and terminal purge", () => {
  const now = 1_700_000_000_000;
  const grace = 2_592_000_000;

  assert.equal(
    failKind(Deletion.schedule_deletion({ tag: "Active" }, "Ski Trip", "Wrong Name", now)),
    "Spliit.Deletion.DeletionError.GroupNameMismatch",
  );

  const scheduled = ok<any>(Deletion.schedule_deletion({ tag: "Active" }, "Ski Trip", "Ski Trip", now));
  assert.equal(scheduled.tag, "Scheduled");
  assert.equal(scheduled.delete_at_ms, now + grace);

  assert.equal(
    failKind(Deletion.schedule_deletion(scheduled, "Ski Trip", "Ski Trip", now + 1000)),
    "Spliit.Deletion.DeletionError.AlreadyScheduled",
  );

  assert.equal(ok(Deletion.is_eligible_for_purge(scheduled, now + grace - 1)), false);
  assert.equal(
    failKind(Deletion.purge_group(scheduled, now + grace - 1)),
    "Spliit.Deletion.DeletionError.GracePeriodNotElapsed",
  );

  const restored = ok<any>(Deletion.restore_group(scheduled, now + grace - 1));
  assert.equal(restored.tag, "Active");

  assert.equal(
    failKind(Deletion.restore_group(scheduled, now + grace)),
    "Spliit.Deletion.DeletionError.GracePeriodElapsed",
  );
  assert.equal(ok(Deletion.is_eligible_for_purge(scheduled, now + grace)), true);
  const purged = ok<any>(Deletion.purge_group(scheduled, now + grace));
  assert.equal(purged.tag, "Purged");
  assert.equal(
    failKind(Deletion.restore_group(purged, now + grace)),
    "Spliit.Deletion.DeletionError.GroupAlreadyPurged",
  );
  assert.equal(
    failKind(Deletion.schedule_deletion(purged, "Ski Trip", "Ski Trip", now + grace)),
    "Spliit.Deletion.DeletionError.GroupAlreadyPurged",
  );
});

// ---------------------------------------------------------------------------
// 6. Hostile-JS Boundary Safety Checks (Zero Silent Corruption)
// ---------------------------------------------------------------------------
test("Hostile JS inputs (invalid CalendarDate, NaN, -0, unbalanced BalanceEntry, self-reimbursement) caught at boundary", () => {
  // Invalid calendar date (Feb 29 on non-leap year 2025) rejected by struct invariant!
  assert.equal(
    failKind(Recurrence.next_recurring_date(Rule.DAILY, { year: 2025, month: 2, day: 29 }, None)),
    "Taut.Boundary.InvariantViolation",
  );

  // Unbalanced BalanceEntry (total != paid - paid_for) rejected!
  assert.equal(
    failKind(Balances.get_suggested_reimbursements([{ participant_id: "alice", paid: 100, paid_for: 40, total: 999 }])),
    "Taut.Boundary.InvariantViolation",
  );

  // Self-reimbursement (from == to) and zero-amount reimbursement rejected!
  assert.equal(
    failKind(Balances.get_public_balances([{ from: "alice", to: "alice", amount: 100 }])),
    "Taut.Boundary.InvariantViolation",
  );
  assert.equal(
    failKind(Balances.get_public_balances([{ from: "alice", to: "bob", amount: 0 }])),
    "Taut.Boundary.InvariantViolation",
  );

  // NaN rejected at boundary
  assert.equal(failKind(Shares.distribute_amount(Number.NaN, 3)), "Taut.Boundary.InvalidNumber");

  // -0 canonicalized to +0
  const zeroSplit = ok<number[]>(Shares.distribute_amount(-0, 3));
  assert.ok(zeroSplit.every((x) => Object.is(x, 0)));

  // GAP-010 regression: frozen Taut-egressed structs/ADTs round-trip directly
  // without plain-object copying across both same-module and cross-module facades.
  const rawBal = Balances.get_balances([
    makeExp("rt-1", "alice", 300, [
      { participant_id: "alice", shares: 1 },
      { participant_id: "bob", shares: 1 },
    ]),
  ]);
  assert.equal(rawBal.ok, true);
  assert.equal(Object.isFrozen(rawBal.value[0]), true);
  assert.equal(ok(Balances.sum_balance_totals(rawBal.value)), 0);
  const rawReimb = Balances.get_suggested_reimbursements(rawBal.value);
  assert.equal(rawReimb.ok, true);
  assert.equal(ok(Balances.sum_balance_totals(ok(Balances.get_public_balances(rawReimb.value)))), 0);
});

const rt = typeof (globalThis as any).Bun !== "undefined" ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;
console.log(`PASS (${rt}): ${passed}/${passed} Milestone 1 Spliit-Taut parity & hostile-JS checks passed.`);
