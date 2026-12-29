# Upstream Spliit Core Inventory & Taut Port Map

- **Upstream Repository:** `https://github.com/spliit-app/spliit`
- **Pinned Commit SHA:** `f293974bb3f0da063c1ced76a4abeb48eddee1e3` (`Feat : add yearly expense (#680)`)
- **Upstream License:** MIT (Copyright (c) 2023 Sebastien Castiel)
- **Port Scope (v1 Core Product):** Full core Spliit experience on PostgreSQL. S3 receipt uploads (`s3-upload`) and OpenAI receipt OCR (`openai.ts`) are explicitly deferred to v1.1.

---

## 1. Domain Core & Formal Invariants (Milestone 1 — `level L3`, `realm shared`)

| Upstream File | Responsibility | Taut Module | Promoted `L3` Guarantees |
|---|---|---|---|
| `src/lib/shares.ts` | `SplitMode` (`EVENLY`, `BY_SHARES`, `BY_PERCENTAGE`, `BY_AMOUNT`), FNV-1a 32-bit rotation hash, Hamilton largest-remainder apportionment, `getExpenseShares`, `getParticipantShare`, `distributeAmount` | `Spliit.Shares` | Exact penny conservation (`sum(shares) == amount`) for both positive expenses & negative income; overflow-free quotient-remainder decomposition; deterministic UTF-16 participant ordering; `0 <= remaining < n`; zero `-0`. |
| `src/lib/balances.ts` | `getBalances`, `getPublicBalances`, `getSuggestedReimbursements` (stable creditor/debtor comparator + greedy settlement) | `Spliit.Balances` | Conservation of total paid vs paid-for (`sum(paid) == sum(paidFor)`, `sum(total) == 0`); strict termination (`decreases`) of greedy settlement in `<= N - 1` transfers; every suggested transfer has `amount > 0` and `from != to`; settlement zeros all balances. |
| `src/lib/totals.ts` | `getTotalGroupSpending`, `getTotalActiveUserPaidFor`, `calculateShare`, `getTotalActiveUserShare`, `getSpendingByCategory`, `getSpendingByParticipant`, `getSpendingOverTime`, `getSpendingSummary`, `getRecurringSpending`, date-range filtering | `Spliit.Totals` | Reimbursements always excluded from spending totals; `sum(participant.share) == total_group_spending` when all paid-for participants are in the group; exact integer/decimal monthly/yearly recurrence normalization. |
| `src/lib/currency-conversion.ts` & `currency.ts` | `convertToGroupCurrency`, `convertToOriginalCurrency` | `Spliit.Currency` | Positive-rate domain (`rate > 0`), exact `Decimal53` conversion with explicit `round: HalfEven`, zero IEEE-754 float precision bugs. |
| `src/lib/recurrence.ts` | `RecurrenceRule` (`NONE`, `DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`), `usesAnchorDay`, `nextRecurringDate` with anchor-day clamping | `Spliit.Recurrence` | Closed ADT (no runtime `throw Unknown recurrence rule`); output is always a valid Gregorian calendar date (`1 <= day <= days_in_month(y, m)`); strict monotonicity (`next > prior`) for all non-`NONE` rules; Feb 29 leap-year preservation. |
| `src/lib/group-deletion.ts` & `api.ts` (`scheduleGroupDeletion`, `restoreGroup`) | 30-day grace period deletion lifecycle (`Active → ScheduledForDeletion → Restored \| Purged`) | `Spliit.Deletion` | Pure `L3` state machine proving: active groups cannot be purged, scheduled groups cannot be purged before `delete_at`, restored groups return to `Active`, and purged groups are terminal. |
| `src/lib/schemas.ts` | `groupFormSchema`, `expenseFormSchema` (bounds, non-zero amount, `<= 10_000_000_00`, duplicate participant names, `BY_PERCENTAGE` sum `== 10000`, `BY_AMOUNT` sum `== amount`) | `Spliit.Schemas` / `Spliit.Domain` | Nominal `domain` types, `opaque` IDs, struct `invariant`s, and `<Type>.schema` codecs enforced identically across UI forms, API ingress, and DB writes. |

---

## 2. PostgreSQL Schema (Milestone 2 — `taut-sql-pg` + `taut-sql-check`)

Core tables matching `prisma/schema.prisma`:
1. **`Group`**: `id`, `name`, `information`, `currency`, `currencyCode`, `createdAt`, `deleteAt`
2. **`Participant`**: `id`, `name`, `groupId` (FK `Group` `ON DELETE CASCADE`)
3. **`Category`**: `id`, `grouping`, `name` (seeded with upstream default categories)
4. **`Expense`**: `id`, `groupId`, `expenseDate`, `title`, `categoryId`, `amount`, `originalAmount`, `originalCurrency`, `conversionRate`, `paidById`, `isReimbursement`, `splitMode`, `createdAt`, `notes`, `recurrenceRule`, `recurringExpenseLinkId`
5. **`ExpensePaidFor`**: `(expenseId, participantId)` PK, `shares`
6. **`RecurringExpenseLink`**: `id`, `groupId`, `currentFrameExpenseId` (UNIQUE), `nextExpenseCreatedAt`, `nextExpenseDate`, `anchorDay`
7. **`Activity`**: `id`, `groupId`, `time`, `activityType`, `participantId`, `expenseId`, `data`

*(Deferred to v1.1: `ExpenseDocument` / S3 uploads.)*

---

## 3. Server Procedures & HTTP Routes (Milestone 3 — `Std.Server` + `taut-otel` + `taut-prom`)

### Core RPC Procedures (19 upstream tRPC procedures)
- **Categories (1):** `categories.list`
- **Groups (7):** `groups.list`, `groups.get`, `groups.getDetails`, `groups.create`, `groups.update`, `groups.delete` (schedule deletion), `groups.restore`
- **Expenses (5):** `groups.expenses.list` (search, date filter, pagination), `groups.expenses.get`, `groups.expenses.create`, `groups.expenses.update`, `groups.expenses.delete`
- **Balances (2):** `groups.balances.list` (balances + suggested reimbursements), `groups.balances.forUser`
- **Stats (3):** `groups.stats.overview`, `groups.stats.categoryExpenses`, `groups.stats.monthExpenses`
- **Activities (1):** `groups.activities.list`

### HTTP Routes & Background Jobs
- `GET /api/health`, `GET /api/health/liveness`, `GET /api/health/readiness`
- `GET /groups/:groupId/expenses/export/csv` & `GET /groups/:groupId/expenses/export/json`
- `POST /api/cron/purge-deleted-groups` (constant-time Bearer secret via `Std.Crypto.equal_constant_time`) + `taut-cron` fenced runners for recurring expense generation & scheduled group purge.

---

## 4. UI Screens (Milestone 4 — `0 B` React `Taut UI` + `taut-ui-kit`)

1. `/` — Landing / quick jump to groups
2. `/groups` — Recent/saved groups list (`Std.Ui.Storage`)
3. `/groups/create` — Create group + participants form
4. `/groups/:groupId/expenses` — Date-grouped expense list, search, active-user selector, deletion banner + restore
5. `/groups/:groupId/expenses/create` — Create expense / reimbursement form with live `L3` split preview
6. `/groups/:groupId/expenses/:expenseId/edit` — Edit / delete expense form
7. `/groups/:groupId/balances` — Participant balances + suggested reimbursements + 1-click "Mark as paid"
8. `/groups/:groupId/stats` — Summary cards, SVG monthly spending bar chart, SVG/table category & participant breakdown, recurring spending tracker, drill-down views
9. `/groups/:groupId/activity` — Activity log feed
10. `/groups/:groupId/information` — Group notes & info
11. `/groups/:groupId/edit` — Edit group, manage participants, schedule deletion
