# Spliit in Taut

A **verified, zero-npm-dependency full-stack port** of [`spliit-app/spliit`](https://github.com/spliit-app/spliit) (open-source Splitwise alternative, MIT-licensed) built in **Taut** — with Z3-proved financial & security invariants, real **PostgreSQL 18** persistence, leader-leased **fenced cron jobs**, **0 B React** native Direct Block-DOM UI (**27.4 KiB gzip-9**), and dual-runtime **Bun + Node** parity.

> See [`COMPARE.md`](COMPARE.md) for side-by-side metrics vs. upstream TypeScript/Next.js and [`PORTING_GAPS.md`](PORTING_GAPS.md) for the full log of real Taut compiler gaps discovered and fixed during this port.

---

## Highlights

- **22 `level L3` modules 100% bare Z3 `Proved`:**
  - [`Spliit.SharesMath`](src/Spliit/SharesMath.tt) — Penny-conserving apportionment (`Evenly`, `ByShares`, `ByPercentage`, `ByAmount`) + FNV-1a deterministic tie-breaking (`Core.WrapInt32` + `Core.Text.scalars`).
  - [`Spliit.Currency`](src/Spliit/Currency.tt) — Fixed-point multi-currency conversion & half-away-from-zero minor-unit rounding (`Decimal53`, zero IEEE-754 float drift).
  - [`Spliit.Recurrence`](src/Spliit/Recurrence.tt) — Civil calendar recurrence (`Daily`, `Weekly`, `Monthly`, `Yearly`) with Jan 31 → Feb 28/29 → Mar 31 anchor-day clamping & monotonicity proofs.
  - [`Spliit.Deletion`](src/Spliit/Deletion.tt) — 30-day scheduled group deletion state machine (`Active → Scheduled → Restored | Purged`) with exact confirmation-name guard.
  - [`Spliit.Schemas`](src/Spliit/Schemas.tt) — Exhaustive group & expense form validation matching upstream Zod schemas.
  - [`Spliit.TotalsMath`](src/Spliit/TotalsMath.tt) — Exact rational recurring spend projections & JS-exact half-up rounding.
  - [`Spliit.ExportMath`](src/Spliit/ExportMath.tt) — Z3-proved **CWE-1236 CSV formula-injection neutralization** (`=`, `+`, `-`, `@`, `\t`, `\r` cells mathematically cannot pass un-prefixed).
  - [`Spliit.UiMachine`](src/Spliit/UiMachine.tt) — Verified 5-tab navigation (`UiKit.Tabs`), 30-day deletion banner math, and browser live split-preview guard.
- **PostgreSQL 18 + ACID Transactions + Fault Injection:**
  - [`Spliit.SchemaMigrations`](src/Spliit/SchemaMigrations.tt) — All 7 core Postgres tables + 44 seeded upstream categories.
  - [`Spliit.Store`](src/Spliit/Store.tt) — Atomic write + activity-log transactions over `Std.SqlAsync` with explicit 3-way `CommitOutcome` (`Committed | RolledBack | CommitUnknown → CommitUncertain`).
  - [`Spliit.CronJobs`](src/Spliit/CronJobs.tt) — Multi-replica leader-leased recurring materialization & 30-day purge via Z3-proved `TautCron.Lease`.
  - **49/49 SQL query variants** statically `PREPARE`-verified by `taut-sql-check` on both `bun:sqlite` and `node:sqlite`.
- **HTTP API, Exports & Observability ([`Spliit.Api`](src/Spliit/Api.tt), [`Spliit.Export`](src/Spliit/Export.tt), [`server/app.ts`](server/app.ts)):**
  - All 19 core Spliit procedures + RFC-4180 CSV & JSON exports.
  - `/api/health/{,liveness,readiness}` (`SELECT 1`), fail-closed `/metrics` (`TautProm.Policy`), OTLP JSON v1 spans (`taut-otel`), and constant-time bearer auth (`Std.Crypto.equal_constant_time`).
- **Native `0 B` React `Taut UI` SPA ([`Spliit.UiApp`](src/Spliit/UiApp.tt)):**
  - **27.4 KiB gzip-9** total client JS (0 B React, 0 B server SQL leaked), running Z3-proved `Spliit.SharesMath` live in the browser and verified end-to-end in **real Headless Google Chrome (CDP)**.

---

## Architecture

```text
src/Spliit/
├── Currency.tt          (L3, shared)  Fixed-point currency conversion & rounding
├── Deletion.tt          (L3, shared)  30-day scheduled deletion state machine
├── Recurrence.tt        (L3, shared)  Anchor-clamped civil recurrence calendar math
├── SharesMath.tt        (L3, shared)  Penny-conserving split & FNV-1a kernel
├── Schemas.tt           (L3, shared)  Group & expense form validation
├── TotalsMath.tt        (L3, shared)  Exact rational analytics & recurring projections
├── ExportMath.tt        (L3, shared)  CWE-1236 CSV formula neutralization & decimal formatting
├── UiMachine.tt         (L3, shared)  Verified UI navigation & split-preview state machine
├── Shares.tt            (L1, shared)  Split facade over SharesMath
├── Balances.tt          (L1, shared)  Zero-sum balances & minimal reimbursement settlement
├── Totals.tt            (L1, shared)  Spending summaries, category/participant/monthly drilldowns
├── SchemaMigrations.tt  (L1, server)  7 Postgres tables + 44 seeded categories
├── Store.tt             (L1, server)  Transactional Postgres repository + atomic activity log
├── CronJobs.tt          (L1, server)  Fenced recurring & purge runners + SimPg/LivePg harness
├── Export.tt            (L1, server)  RFC-4180 CSV & JSON group exports
├── Api.tt               (L1, server)  19 core procedures + constant-time & Prom/OTel gates
├── HttpContract.tt      (L1, shared)  Shared wire DTOs (ready for native `remote fn` once GAP-017 lands)
├── ServerApp.tt         (L1, server)  Pure-Taut UI bundle & route service
├── UiApi.tt             (L1, client)  Typed browser Fetch client (<Type>.schema codecs)
├── UiApp.tt             (L1, client)  Native 0 B React Direct Block-DOM SPA
└── Tests.tt             (L1, shared)  12 native `.tt` tests executed directly via `tautc test`

server/
├── server.mjs           Minimal JS runtime host shim (0 TS, 0 domain logic; see GAP-017 & GAP-018)
└── start.mjs            Local launcher (`bun run dev`, supports `DATABASE_URL` or `SimPg`)

test/
├── CoreParity.test.ts          13/13 M1 parity & hostile-JS checks (Bun + Node)
├── TotalsSchemasParity.test.ts  7/7 M1.5 totals & schemas parity checks (Bun + Node)
├── StoreCron.test.ts            7/7 M2 SimPg ACID, fault-injection & 2-node cron race (Bun + Node)
├── ServerApi.test.ts            6/6 M3 HTTP API, CSV CWE-1236, health, Prom & OTel (Bun + Node)
├── LivePg18.test.ts            Real ephemeral PostgreSQL 18 TCP integration (`LivePg` + `bun:sql`)
└── UiE2E.test.ts               Real Headless Google Chrome CDP full-stack E2E (7 flows, 0 errors)
```

---

## Quick Start

Requires `tautc` (default `/tmp/tautc-spliit` or `TAUTC=/path/to/tautc`), `TAUT_STD=../taut/std`, Bun `1.4+`, Node `22+`, PostgreSQL `18` (`initdb`/`pg_ctl` for `test:pg18`), and Google Chrome (for `test:e2e`).

```bash
# Run the complete verification & test pipeline:
# fmt:check -> check -> Z3 verify -> build:js -> build:spa -> taut-sql-check (Bun+Node)
# -> Bun parity/store/HTTP -> Node parity/store/HTTP -> Live PG18 -> Headless Chrome E2E
bun run ci

# Launch the full-stack app locally (SimPg in-memory by default, or set DATABASE_URL=postgres://...)
bun run dev

# Run the side-by-side compute + HTTP + SPA bundle benchmarks
bun run bench

# Run the AI-agent safety demo (injects 4 real bugs & proves tautc catches all 4 statically)
bun run demo:safety
```

---

## License

MIT (matching upstream [`spliit-app/spliit`](https://github.com/spliit-app/spliit)).
