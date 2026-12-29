# Spliit in Taut (`spliit-taut`)

> A clean-room, Z3-verified full-stack port of [Spliit](https://github.com/spliit-app/spliit) (the MIT-licensed open-source Splitwise alternative) written in **Taut** — compiling to boundary-safe modern JavaScript with `0 B` React and PostgreSQL persistence.

Pinned upstream behavioral oracle: `spliit-app/spliit` @ `f293974bb3f0da063c1ced76a4abeb48eddee1e3`.

## Why Spliit?

Shared-expense applications have real mathematical and state-machine invariants that TypeScript can only check with comments and example tests:

- **Conservation of Money (`L3` Z3-proved):** Every expense split (`EVENLY`, `BY_SHARES`, `BY_PERCENTAGE`, `BY_AMOUNT`) apportions exact whole minor units summing to `expense.amount`, including negative amounts (income), with deterministic FNV-1a Hamilton largest-remainder tie-breaking and zero `-0` or float drift.
- **Zero-Sum Books & Settlement (`L3` Z3-proved):** Group net balances always sum to `0`, and suggested reimbursements settle every participant's net balance back to `0`.
- **Exact Multi-Currency Conversion (`L3`):** Fixed-scale `Decimal53` arithmetic with explicit `round: HalfEven` (no IEEE-754 float drift).
- **Calendar Recurrence (`L3` Z3-proved):** `DAILY | WEEKLY | MONTHLY | YEARLY` anchor-day clamping (e.g., Jan 31 → Feb 28/29 → Mar 31) with leap-year preservation.
- **Group Deletion Lifecycle (`L3` Z3-proved):** `Active → ScheduledForDeletion → Restored | Purged` state machine preventing premature purges or post-purge resurrections.
- **Full-Stack Postgres + Fenced Cron + Zero-React UI:** PostgreSQL via `taut-sql-pg` + `taut-sql-check`, at-most-once recurring expense generation via `taut-cron` fencing leases, and Native Direct Block-DOM UI (`0 B` React) via `Taut UI` + `taut-ui-kit`.

## Milestones

- [x] **Milestone 0:** Upstream oracle audit ([`INVENTORY.md`](INVENTORY.md)), gap ledger ([`PORTING_GAPS.md`](PORTING_GAPS.md)), standalone sibling repo bootstrap.
- [x] **Milestone 1:** `L3` Verified Financial & Domain Core (**40/40 `L3` functions, 856/856 Z3 VCs — 100% bare `Proved`, 0 `ProvedModulo`**) across `Spliit.{Deletion,Recurrence,Currency,SharesMath}` + `L1` DTO facades `Spliit.{Shares,Balances}` + dual-runtime Bun & Node differential parity (`13/13` suites incl. 500 randomized multi-mode trials).
- [ ] **Milestone 2:** PostgreSQL persistence (`taut-sql-pg` + `taut-sql-check`), migrations, transactional mutations, DPOR concurrency simulation, and `taut-cron` recurring/purge runners.
- [ ] **Milestone 3:** HTTP API (`Std.Server`), hostile-JS-safe `<Type>.schema` wire boundaries, CSV/JSON export, health endpoints, and OTel/Prometheus telemetry.
- [ ] **Milestone 4:** Native `0 B` React `Taut UI` (`Spliit.UiMachine` `L3` + `taut-ui-kit`), Chromium E2E parity.
- [ ] **Milestone 5:** Side-by-side TS vs. Taut benchmarks, `COMPARE.md`, live demo, and public launch package.

## Measured Milestone 1 Verification & Parity

| Module | Level | Functions | Z3 VCs | Status |
|---|---|---:|---:|---|
| `Spliit.Deletion` | `L3` | 5 | 12 | **100% bare `Proved`** |
| `Spliit.Recurrence` | `L3` | 7 | 286 | **100% bare `Proved`** |
| `Spliit.Currency` | `L3` | 6 | 85 | **100% bare `Proved`** |
| `Spliit.SharesMath` | `L3` | 22 | 473 | **100% bare `Proved`** |
| `Spliit.Shares` / `Spliit.Balances` | `L1` | 18 | — | Audited DTO facades (`13/13` Bun & Node parity PASS) |
| **Total `L3` Verified** | **`L3`** | **40** | **856** | **0 `ProvedModulo`, 0 unproven** |

## Quick Verification

```bash
bun run ci
```
