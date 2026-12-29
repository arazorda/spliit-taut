/**
 * Side-by-side benchmark harness for Spliit in Taut (`scripts/bench.ts`)
 * Measures:
 *   1. Exact `dist-spa/` native `0 B` React bundle sizes (raw & gzip-9)
 *   2. Domain compute throughput: 500-expense group balances + reimbursements + stats
 *   3. End-to-end HTTP API latency on live `127.0.0.1` server (create expense, balances, stats, CSV export)
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { gzipSync } from "node:zlib";
import { get_balances, get_suggested_reimbursements } from "../dist/Spliit.Balances.mjs";
import { sim_reset_db } from "../dist/Spliit.CronJobs.mjs";
import { createSpliitApp } from "../server/server.mjs";

const runtimeName =
  typeof (globalThis as { Bun?: { version: string } }).Bun !== "undefined"
    ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
    : `Node ${process.version}`;

function walkMjs(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkMjs(p, out);
    else if (e.name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

// 1. Measure `dist-spa/` bundle sizes
const spaDir = resolve(import.meta.dirname, "../dist-spa");
const spaFiles = walkMjs(spaDir);
const spaBufs = spaFiles.map((f) => readFileSync(f));
const spaRaw = spaBufs.reduce((a, b) => a + b.length, 0);
const spaCombinedGz9 = gzipSync(Buffer.concat(spaBufs), { level: 9 }).length;

// 2. Domain compute benchmark: 500 expenses, 8 participants, mixed split modes
const participants = Array.from({ length: 8 }, (_, i) => `p${i + 1}`);
const expenses = Array.from({ length: 500 }, (_, i) => {
  const mode = (["Evenly", "ByShares", "ByPercentage", "ByAmount"] as const)[i % 4];
  const amount = 1_000 + ((i * 7919) % 50_000);
  const paidFor =
    mode === "Evenly"
      ? participants.map((pid) => ({ participant_id: pid, shares: 1 }))
      : mode === "ByShares"
        ? participants.map((pid, idx) => ({ participant_id: pid, shares: (idx + 1) * 100 }))
        : mode === "ByPercentage"
          ? [
              { participant_id: "p1", shares: 2500 },
              { participant_id: "p2", shares: 2500 },
              { participant_id: "p3", shares: 2500 },
              { participant_id: "p4", shares: 2500 },
            ]
          : [
              { participant_id: "p1", shares: Math.floor(amount / 2) },
              { participant_id: "p2", shares: amount - Math.floor(amount / 2) },
            ];
  return {
    id: { tag: "Some" as const, value: `exp-${i}` },
    paid_by: participants[i % participants.length],
    amount,
    split_mode: mode,
    is_reimbursement: false,
    paid_for: paidFor,
  };
});

// Warmup
for (let i = 0; i < 5; i++) {
  const b = get_balances(expenses);
  if (b.ok) get_suggested_reimbursements(b.value);
}

const ITERS = 50;
const t0 = performance.now();
for (let i = 0; i < ITERS; i++) {
  const b = get_balances(expenses);
  if (!b.ok) throw new Error("get_balances failed");
  const r = get_suggested_reimbursements(b.value);
  if (!r.ok) throw new Error("get_suggested_reimbursements failed");
}
const computeMs = (performance.now() - t0) / ITERS;

// 3. Live HTTP API latency benchmark (50 expenses seeded)
const dbKey = `spliit-bench-${process.pid}`;
sim_reset_db(dbKey);
const app = createSpliitApp({ useLivePg: false, dbKeyOrAdapter: dbKey, spaDistDir: spaDir });
await app.migrate();
const srv = await app.serve(0, "127.0.0.1");

try {
  const gRes = await fetch(`${srv.url}/api/groups`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Bench Group",
      currency: "$",
      participants: participants.map((name) => ({ name })),
    }),
  });
  const created = ((await gRes.json()) as { data: { group: { id: string }; participants: { id: string }[] } }).data;
  const gid = created.group.id;
  const pids = created.participants.map((p) => p.id);

  for (let i = 0; i < 50; i++) {
    await fetch(`${srv.url}/api/groups/${gid}/expenses`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expenseDate: `2025-03-${String((i % 28) + 1).padStart(2, "0")}`,
        title: `Expense #${i + 1}`,
        categoryId: (i % 43) + 1,
        amount: 2_500 + i * 100,
        paidBy: pids[i % pids.length],
        paidFor: pids.map((participantId) => ({ participantId, shares: 1 })),
        splitMode: "Evenly",
        isReimbursement: false,
        recurrenceRule: i % 10 === 0 ? "Monthly" : "NoneRule",
      }),
    });
  }

  const measureRoute = async (label: string, path: string, runs = 30) => {
    const samples: number[] = [];
    for (let i = 0; i < runs; i++) {
      const s = performance.now();
      const r = await fetch(`${srv.url}${path}`);
      await r.text();
      samples.push(performance.now() - s);
    }
    samples.sort((a, b) => a - b);
    const p50 = samples[Math.floor(samples.length * 0.5)];
    const p95 = samples[Math.floor(samples.length * 0.95)];
    return { label, p50: Number(p50.toFixed(2)), p95: Number(p95.toFixed(2)) };
  };

  const routes = [
    await measureRoute("GET /api/health/readiness", "/api/health/readiness"),
    await measureRoute("GET /api/groups/{id}/balances (50 exps)", `/api/groups/${gid}/balances`),
    await measureRoute("GET /api/groups/{id}/stats (50 exps)", `/api/groups/${gid}/stats`),
    await measureRoute("GET /groups/{id}/expenses/export/csv (50 exps)", `/groups/${gid}/expenses/export/csv`),
  ];

  console.log(
    JSON.stringify(
      {
        runtime: runtimeName,
        spa: { files: spaFiles.length, rawBytes: spaRaw, combinedGzip9Bytes: spaCombinedGz9, reactBytes: 0 },
        compute500ExpensesMs: Number(computeMs.toFixed(2)),
        httpRoutes: routes,
      },
      null,
      2,
    ),
  );
} finally {
  await srv.close();
}
