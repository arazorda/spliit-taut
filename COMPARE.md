# Spliit: TypeScript / Next.js vs. Taut — Side-by-Side Comparison

This document compares **upstream [`spliit-app/spliit`](https://github.com/spliit-app/spliit)** (pinned at commit `f293974bb3f0da063c1ced76a4abeb48eddee1e3`) against **`spliit-taut`**, our full-stack native Taut port covering the core product (7 PostgreSQL tables, 19 API procedures, CSV/JSON export, recurring expenses, 30-day scheduled deletion + restore + purge, balances, stats, activity audit log, health/Prometheus/OTel, and an interactive browser SPA).

All numbers below were measured directly on Apple Silicon macOS with **Bun 1.4.5 (JSC)**, **Node v26.15.1 (V8)**, **PostgreSQL 18**, and **Headless Google Chrome**.

---

## 1. Executive Scorecard

| Dimension | Upstream Spliit (TypeScript) | Spliit in Taut |
| --- | --- | --- |
| **Direct npm dependencies** | **77** (`57` runtime + `20` dev: Next 16, React 19, Prisma 7, tRPC 11, Zod 4, 13x Radix, Tailwind, etc.) | **0** runtime, **0** dev (`0 B` `node_modules`) |
| **Browser UI runtime** | React 19 + Next.js App Router + Radix UI + TanStack Query | **Native Direct Block-DOM (`0 B` React)** compiled via `tautc build --spa --opt` |
| **Client JS payload (gzip-9)** | Typical Next.js + React + Radix SPA (~300–500+ KiB gz) | **27.4 KiB gz9** (`116.0 KiB` raw across 20 ES modules — includes Z3-proved `SharesMath` live in browser) |
| **Mathematical proofs (SMT/Z3)** | None (unit tests & runtime assertions only) | **22 `level L3` modules 100% bare Z3 `Proved`** (8 `Spliit.*` domain modules + 14 stdlib/Tier-2 modules) |
| **Penny conservation** | Unit-tested in Jest | **Z3-proved** (`sum(shares) == amount` for every input in `Spliit.SharesMath`) |
| **CWE-1236 CSV formula safety** | Regex in `export/csv/route.ts` | **Z3-proved** (`neutralize_csv_scalars` mathematically cannot return a trigger-prefixed cell) |
| **30-day group deletion safety** | Runtime `if` checks in TS | **Z3-proved state machine** (`Spliit.Deletion`: exact confirmation name, grace-period boundary, restore/purge exclusivity) |
| **DOM XSS (`<a href>`)** | Runtime convention / linting | **Compile-time rejected** (`[ViewXssForbidden]`: raw `Text` forbidden in `href:`, requires `Url.parse` or `Route`) |
| **SQL query checking** | Prisma schema + runtime PG | **`StaticText` + `SqlParam` + `taut-sql-check`**: **49/49 query variants** (including `SqlAsync.when` branches) `PREPARE`-verified on both `bun:sqlite` & `node:sqlite` |
| **Transaction / Activity atomicity** | Separate DB calls in some handlers | Single pinned-connection `Std.SqlAsync.transaction` + explicit **3-way `CommitOutcome`** (`Committed \| RolledBack \| CommitUnknown -> CommitUncertain`) |
| **Multi-replica cron safety** | HTTP endpoint + DB query | **Z3-proved `TautCron.Lease`** fencing tokens (`replica-a` wins CAS strictly once; `replica-b` fenced out) |
| **Server/client code isolation** | `server-only` / `client-only` runtime packages | **Compile-time `realm server` / `realm client` / `realm shared`** (`_taut_sql.mjs` = **0 B** in browser bundle) |
| **Metrics scrape security** | N/A | **Z3-proved fail-closed `TautProm.Policy`** (default `Disabled -> 404`; constant-time bearer auth via `Std.Crypto.equal_constant_time`) |

---

## 2. Measured Performance & Bundle Sizes

Reproduce with `bun run bench` (`scripts/bench.ts`) and `node scripts/bench.ts`:

### Browser SPA Bundle (`tautc build --spa --opt --no-sourcemap --out dist-spa .`)

| Artifact | Raw Bytes | Gzip-9 Bytes |
| --- | ---: | ---: |
| `_taut_dom.mjs` (Direct Block-DOM engine) | 5,089 B | 2,768 B |
| `_taut_http.mjs` (Typed browser Fetch client) | 2,210 B | 1,214 B |
| `_runtime.mjs` (Core value & boundary helpers) | 3,935 B | 1,315 B |
| `Spliit.SharesMath.mjs` (Z3-proved split kernel in browser!) | 2,026 B | 789 B |
| `Spliit.UiMachine.mjs` + `UiKit.Tabs.mjs` | 1,622 B | 730 B |
| `Spliit.UiApp.mjs` + `Spliit.UiApi.mjs` + remaining modules | 101,118 B | ~20.6 KiB |
| **Total Browser SPA (20 `.mjs` files)** | **116,000 B** | **27,435 B (26.8 KiB)** |
| **React / ReactDOM / Next.js runtime** | **0 B** | **0 B** |

### Domain Compute & HTTP Latency

| Benchmark | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) |
| --- | ---: | ---: |
| `get_balances` + `get_suggested_reimbursements` (500 expenses, 8 participants, 4 split modes) | **3.40 ms** | **1.48 ms** |
| `GET /api/health/readiness` (`SELECT 1`) p50 / p95 | **1.75 ms** / 4.20 ms | **1.79 ms** / 4.83 ms |
| `GET /api/groups/{id}/balances` (50 expenses) p50 / p95 | **6.01 ms** / 7.60 ms | **5.65 ms** / 7.43 ms |
| `GET /api/groups/{id}/stats` (50 expenses) p50 / p95 | **9.39 ms** / 10.56 ms | **9.32 ms** / 9.68 ms |
| `GET /groups/{id}/expenses/export/csv` (50 expenses, CWE-1236 safe) p50 / p95 | **9.56 ms** / 10.34 ms | **10.58 ms** / 13.08 ms |

---

## 3. AI-Agent Safety Demo (`bun run demo:safety`)

When an AI coding agent (or hurried engineer) edits a TypeScript app, subtle financial or security regressions often slip past `tsc --noEmit` and only surface if a human remembered to write a targeted unit test.

Running `node scripts/ai-safety-demo.mjs` injects **4 realistic bugs** into isolated sandboxes of `spliit-taut` and verifies `tautc` rejects all 4 statically **before a single test runs**:

| Injected Bug | What `tsc` Does | What `tautc` Does | Measured Time |
| --- | --- | --- | ---: |
| **1. Penny-conservation leak** (drops remainder cent in `Spliit.SharesMath.distribute_loop`) | Passes | **`FAILED Spliit.SharesMath` (Z3 Refuted)** | 33.7 s |
| **2. Premature 30-day group purge** (allows purge 1s before grace period ends in `Spliit.Deletion`) | Passes | **`FAILED Spliit.Deletion` (Z3 Refuted)** | 28.8 s |
| **3. CWE-1236 CSV formula bypass** (forgets `=` trigger in `Spliit.ExportMath`) | Passes | **`FAILED Spliit.ExportMath` (Z3 Refuted)** | 21.9 s |
| **4. DOM XSS** (passes raw `Text` to `<a href>` in `Spliit.UiApp`) | Passes | **`[ViewXssForbidden]` compile error** | **63 ms** |

---

## 4. Honest Trade-Offs & Real Compiler Gaps Found

Porting a real full-stack application also battle-tested Taut `0.0.22+` and surfaced **16 concrete compiler/stdlib/ergonomics gaps** tracked transparently in [`PORTING_GAPS.md`](PORTING_GAPS.md):

- **10 gaps fixed upstream** during this port (`GAP-001`–`GAP-010`): sequential struct invariants, `Core.Time.lemma_days_from_civil_monotone`, `Core.WrapInt32` SMT model, `Core.Text.scalars`, inductive recursive `ensures`, `tautc verify --ci` skipping `L1` modules, and frozen Taut-egressed structs round-tripping seamlessly across the JS boundary!
- **6 remaining gaps logged for upstream** (`GAP-011`–`GAP-016`):
  - `GAP-011`: Same-module non-self call to a recursive function with `ensures` does not emit `summary_ax`.
  - `GAP-012`: `Text.compare_utf16` unmodeled in `taut_verify` (keeps string-sorting `Spliit.Shares` at `L1`).
  - `GAP-013`: Binding `let n = Text.utf16_len(s)` in `L3` lacks upper-bound Int53 axiom.
  - `GAP-014`: `tautc build --js` does not copy Tier-2 `runtime/*.mjs` shims into `dist/`.
  - `GAP-015`: `tautc check --emit-sql-manifest` omits `Std.Sql.Migration` literals and mixes dependency `TautPg.Outbox` queries into the manifest.
  - `GAP-016`: `taut_js` Direct Block-DOM codegen for a sub-`view` or nested `match` directly inside a `match` arm inserts before an unattached comment anchor on `_root` instead of `_p` (caught immediately by our real Headless Chrome CDP test!).
- **Scope deferred to v1.1:** S3 receipt uploads (`@aws-sdk/client-s3`), OpenAI Vision receipt OCR, i18n locale bundles (`next-intl`).
