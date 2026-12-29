import assert from "node:assert/strict";
import { sim_reset_db } from "../dist/Spliit.CronJobs.mjs";
import { createSpliitApp } from "../server/server.mjs";

const runtimeName =
  typeof (globalThis as { Bun?: { version: string } }).Bun !== "undefined"
    ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
    : `Node ${process.version}`;

const DB_KEY = `spliit-http-${process.pid}`;
const CRON_SECRET = "spliit-super-secret-cron-token-2025";
const METRICS_TOKEN = "prom-scrape-secret-9091";

async function runSuite() {
  let passed = 0;

  // Reset & migrate SimPg
  sim_reset_db(DB_KEY);
  const app = createSpliitApp({
    useLivePg: false,
    dbKeyOrAdapter: DB_KEY,
    cronSecret: CRON_SECRET,
    metricsAccessMode: "bearer",
    metricsBearerToken: METRICS_TOKEN,
  });
  const mig = await app.migrate();
  assert.equal(mig.ok, true, "migrations should succeed");

  const srv = await app.serve(0, "127.0.0.1");
  const base = srv.url;

  try {
    // 1. Health probes (root, liveness, readiness with real SELECT 1)
    {
      const r1 = await fetch(`${base}/api/health`);
      assert.equal(r1.status, 200);
      const r2 = await fetch(`${base}/api/health/liveness`);
      assert.equal(r2.status, 200);
      const r3 = await fetch(`${base}/api/health/readiness`);
      assert.equal(r3.status, 200);
      const j3 = (await r3.json()) as { status: string; db: boolean; service: string };
      assert.equal(j3.status, "ready");
      assert.equal(j3.db, true);
      assert.equal(j3.service, "spliit-taut");
      passed++;
    }

    // 2. Fail-closed `/metrics` gated by L3 Z3-proved `TautProm.Policy`
    {
      // Missing bearer -> 401
      const noAuth = await fetch(`${base}/metrics`);
      assert.equal(noAuth.status, 401);
      // Wrong bearer -> 401
      const badAuth = await fetch(`${base}/metrics`, {
        headers: { authorization: "Bearer wrong-token" },
      });
      assert.equal(badAuth.status, 401);
      // Valid bearer -> 200 OpenMetrics exposition
      const okMetrics = await fetch(`${base}/metrics`, {
        headers: {
          authorization: `Bearer ${METRICS_TOKEN}`,
          accept: "application/openmetrics-text; version=1.0.0",
        },
      });
      assert.equal(okMetrics.status, 200);
      assert.ok(okMetrics.headers.get("content-type")?.includes("openmetrics"));
      const txt = await okMetrics.text();
      assert.ok(txt.includes("spliit_http_requests_total"), "expected Prometheus request counter");
      assert.ok(txt.includes("# EOF"), "expected OpenMetrics EOF marker");

      // Disabled mode (default) -> 404 fail-closed!
      const disabledApp = createSpliitApp({
        useLivePg: false,
        dbKeyOrAdapter: DB_KEY,
      });
      const disabledRes = await disabledApp.fetch(new Request("http://127.0.0.1/metrics"));
      assert.equal(disabledRes.status, 404, "default metrics mode must be fail-closed 404");
      passed++;
    }

    // 3. Categories + Group CRUD + `groups.list` + L3 validation 422
    let groupId = "";
    let aliceId = "";
    let bobId = "";
    {
      const catsRes = await fetch(`${base}/api/categories`);
      assert.equal(catsRes.status, 200);
      const cats = ((await catsRes.json()) as { data: unknown[] }).data;
      assert.equal(cats.length, 44);

      // Invalid group name -> 422 Validation
      const badG = await fetch(`${base}/api/groups`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "X", currency: "$", participants: [{ name: "Alice" }] }),
      });
      assert.equal(badG.status, 422);

      // Create valid group (note CWE-1236 malicious participant name `=HYPERLINK("evil")`!)
      const createRes = await fetch(`${base}/api/groups`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Tokyo 2025",
          information: "Shibuya & Kyoto",
          currency: "$",
          currencyCode: "USD",
          participants: [{ name: "Alice" }, { name: "=Bob" }],
        }),
      });
      assert.equal(createRes.status, 201);
      const created = ((await createRes.json()) as {
        data: { group: { id: string }; participants: { id: string; name: string }[] };
      }).data;
      groupId = created.group.id;
      aliceId = created.participants.find((p) => p.name === "Alice")!.id;
      bobId = created.participants.find((p) => p.name === "=Bob")!.id;

      // Batch `groups.list`
      const batchRes = await fetch(`${base}/api/groups?ids=${groupId},nonexistent-id`);
      assert.equal(batchRes.status, 200);
      const batch = ((await batchRes.json()) as { data: { group: { id: string } }[] }).data;
      assert.equal(batch.length, 1);
      assert.equal(batch[0].group.id, groupId);

      // `groups.get`
      const getRes = await fetch(`${base}/api/groups/${groupId}`);
      assert.equal(getRes.status, 200);
      passed++;
    }

    // 4. Expenses CRUD + Balances (`list` & `forUser`) + Stats (`overview`, `monthExpenses`, `categoryExpenses`) + Activities
    let expenseId = "";
    {
      // Create expense with CWE-1236 formula-injection title `=CMD|' /C calc'!A0` and comma!
      const eRes = await fetch(`${base}/api/groups/${groupId}/expenses`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          expenseDate: "2025-03-14",
          title: "=CMD|' /C calc'!A0, Ramen",
          categoryId: 8,
          amount: 4_500,
          paidBy: aliceId,
          paidFor: [
            { participantId: aliceId, shares: 1 },
            { participantId: bobId, shares: 1 },
          ],
          splitMode: "Evenly",
          isReimbursement: false,
          notes: "Ichiran Shibuya",
          recurrenceRule: "NoneRule",
          actorId: aliceId,
        }),
      });
      assert.equal(eRes.status, 201);
      const createdExp = ((await eRes.json()) as { data: { expense: { id: string } } }).data;
      expenseId = createdExp.expense.id;

      // `groups.expenses.get`
      const getExp = await fetch(`${base}/api/groups/${groupId}/expenses/${expenseId}`);
      assert.equal(getExp.status, 200);

      // `groups.expenses.list` + search
      const searchExp = await fetch(`${base}/api/groups/${groupId}/expenses?search=shibuya`);
      assert.equal(searchExp.status, 200);
      assert.equal(((await searchExp.json()) as { data: unknown[] }).data.length, 1);

      // `groups.balances.list` & `groups.balances.forUser`
      const balRes = await fetch(`${base}/api/groups/${groupId}/balances`);
      assert.equal(balRes.status, 200);
      const userBalRes = await fetch(`${base}/api/groups/${groupId}/balances/${bobId}`);
      assert.equal(userBalRes.status, 200);
      const userBal = ((await userBalRes.json()) as {
        data: { balance: { tag: string; value: { total: number } }; reimbursements: { amount: number }[] };
      }).data;
      assert.equal(userBal.balance.tag, "Some");
      assert.equal(userBal.balance.value.total, -2_250);
      assert.equal(userBal.reimbursements.length, 1);
      assert.equal(userBal.reimbursements[0].amount, 2_250);

      // `groups.stats.overview`, `monthExpenses`, `categoryExpenses`
      const statsRes = await fetch(`${base}/api/groups/${groupId}/stats?participantId=${aliceId}`);
      assert.equal(statsRes.status, 200);
      const monthRes = await fetch(`${base}/api/groups/${groupId}/stats/months/2025-03`);
      assert.equal(monthRes.status, 200);
      const monthData = ((await monthRes.json()) as { data: { count: number; total_amount: number } }).data;
      assert.equal(monthData.count, 1);
      assert.equal(monthData.total_amount, 4_500);

      const catRes = await fetch(`${base}/api/groups/${groupId}/stats/categories/8`);
      assert.equal(catRes.status, 200);
      const catData = ((await catRes.json()) as { data: { count: number; total_amount: number } }).data;
      assert.equal(catData.count, 1);
      assert.equal(catData.total_amount, 4_500);

      // `groups.activities.list`
      const actRes = await fetch(`${base}/api/groups/${groupId}/activities`);
      assert.equal(actRes.status, 200);
      assert.equal(((await actRes.json()) as { data: unknown[] }).data.length, 1);
      passed++;
    }

    // 5. CSV Export (L3 Z3-proved CWE-1236 neutralization + RFC-4180 quoting) & JSON Export
    {
      const csvRes = await fetch(`${base}/groups/${groupId}/expenses/export/csv`);
      assert.equal(csvRes.status, 200);
      assert.ok(csvRes.headers.get("content-type")?.includes("text/csv"));
      const csv = await csvRes.text();
      const lines = csv.split("\n");
      assert.equal(lines.length, 2, "header + 1 expense row");
      // Participant header `=Bob` neutralized to `'=Bob`
      assert.ok(lines[0].includes("'=Bob"), `expected '=Bob in header, got: ${lines[0]}`);
      // Expense title `=CMD|' /C calc'!A0, Ramen` neutralized AND RFC-4180 quoted!
      assert.ok(
        lines[1].includes(`"'=CMD|' /C calc'!A0, Ramen"`),
        `expected neutralized quoted formula in row, got: ${lines[1]}`,
      );
      assert.ok(lines[1].includes("45.00"), "exact minor-to-decimal 45.00");
      assert.ok(lines[1].includes("22.50"), "exact per-participant share 22.50");

      const jsonRes = await fetch(`${base}/groups/${groupId}/expenses/export/json`);
      assert.equal(jsonRes.status, 200);
      const exported = (await jsonRes.json()) as {
        group: { id: string };
        participants: unknown[];
        expenses: unknown[];
        activities: unknown[];
      };
      assert.equal(exported.group.id, groupId);
      assert.equal(exported.participants.length, 2);
      assert.equal(exported.expenses.length, 1);
      assert.equal(exported.activities.length, 1);
      passed++;
    }

    // 6. Constant-time `/api/cron/purge-deleted-groups` + Group Delete/Restore + OTel span capture
    {
      // Wrong bearer -> 401
      const cronBad = await fetch(`${base}/api/cron/purge-deleted-groups`, {
        headers: { authorization: "Bearer wrong" },
      });
      assert.equal(cronBad.status, 401);

      // Valid bearer -> 200
      const cronOk = await fetch(`${base}/api/cron/purge-deleted-groups`, {
        headers: { authorization: `Bearer ${CRON_SECRET}` },
      });
      assert.equal(cronOk.status, 200);

      // Disabled when CRON_SECRET unset -> 404
      const noCronApp = createSpliitApp({ useLivePg: false, dbKeyOrAdapter: DB_KEY });
      const cronDisabled = await noCronApp.fetch(
        new Request("http://127.0.0.1/api/cron/purge-deleted-groups"),
      );
      assert.equal(cronDisabled.status, 404);

      // Schedule deletion + restore via HTTP
      const delBad = await fetch(`${base}/api/groups/${groupId}/delete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ groupName: "Wrong Name" }),
      });
      assert.equal(delBad.status, 409);

      const delOk = await fetch(`${base}/api/groups/${groupId}/delete`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ groupName: "Tokyo 2025" }),
      });
      assert.equal(delOk.status, 200);

      const restOk = await fetch(`${base}/api/groups/${groupId}/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(restOk.status, 200);

      // Delete expense
      const rmExp = await fetch(`${base}/api/groups/${groupId}/expenses/${expenseId}`, {
        method: "DELETE",
      });
      assert.equal(rmExp.status, 200);

      // Verify OTel spans were recorded for all routes
      assert.ok(app.recordedSpans.length >= 15, `expected >=15 recorded OTel spans, got ${app.recordedSpans.length}`);
      passed++;
    }

    console.log(`M3 HTTP API & Observability Suite (${runtimeName}): ${passed}/6 suites PASS`);
  } finally {
    await srv.close();
  }
}

await runSuite();
