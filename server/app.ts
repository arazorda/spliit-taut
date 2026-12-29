/**
 * Spliit in Taut — Production Fetch HTTP Server (Milestone 3)
 *
 * Zero npm dependencies. Runs identically on Bun and Node 22+.
 * Built on Taut's `_taut_http_server.mjs`, `taut_prom.mjs` (gated by L3-proved
 * `TautProm.Policy`), `otel_server.mjs` (OTLP/HTTP JSON v1 spans), and our
 * compiled `Spliit.Api` + `Spliit.CronJobs` server modules.
 */
import { existsSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import {
  api_export_group_csv,
  api_export_group_json,
  api_get_balances_for_user,
  api_get_category_expenses,
  api_get_expense,
  api_get_month_expenses,
  api_list_groups,
  api_materialize_due_recurring,
  api_purge_due_deleted_groups,
  api_readiness_check,
  authorize_cron_bearer,
  authorize_metrics_scrape,
  http_status_for_error_kind,
} from "../dist/Spliit.Api.mjs";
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
  db_schedule_group_deletion,
  db_update_expense,
  db_update_group,
} from "../dist/Spliit.CronJobs.mjs";
import { createHttpHandler, serveHttp } from "../dist/_taut_http_server.mjs";
import { createServerExporter, SPAN_KIND, STATUS_CODE } from "../dist/otel_server.mjs";
import {
  CONTENT_TYPE_OPENMETRICS,
  CONTENT_TYPE_PROMETHEUS,
  renderPrometheusText,
  selectExpositionFormat,
} from "../dist/taut_prom.mjs";

const NONE = { tag: "None" as const };
const some = <T>(value: T) => ({ tag: "Some" as const, value });
const optStr = (v: unknown) =>
  typeof v === "string" && v.length > 0 ? some(v) : NONE;
const optInt = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) ? some(v) : NONE;

export interface SpliitServerOptions {
  readonly useLivePg?: boolean;
  readonly dbKeyOrAdapter: string;
  readonly cronSecret?: string;
  readonly metricsAccessMode?: "disabled" | "bearer" | "separate_port" | "public";
  readonly metricsBearerToken?: string;
  readonly metricsScrapePort?: number;
  readonly allowedOrigin?: string | null;
  readonly otelEndpoint?: string | null;
  readonly otelFetch?: typeof fetch;
  readonly spaDistDir?: string | null;
  readonly staticAssetHandler?: ((req: Request) => Promise<Response | null>) | null;
}

const MIME_BY_EXT: Record<string, string> = {
  ".mjs": "application/javascript; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

const SPLIIT_HTML_SHELL = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Spliit in Taut — Verified Expense Sharing</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --border: #334155; --fg: #f8fafc; --muted: #94a3b8; --accent: #10b981; --danger: #ef4444; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); line-height: 1.5; }
    .shell { max-width: 860px; margin: 2rem auto; padding: 0 1rem; }
    .status-bar { display: flex; justify-content: space-between; font-size: 0.85rem; color: var(--muted); margin-bottom: 0.75rem; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 1.5rem; }
    .group-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; }
    .subtitle, .muted { color: var(--muted); margin-top: 0.25rem; }
    .form-grid { display: grid; gap: 0.65rem; margin-top: 1rem; }
    input { background: #0f172a; color: var(--fg); border: 1px solid var(--border); border-radius: 8px; padding: 0.55rem 0.75rem; font-size: 0.95rem; }
    button, a { cursor: pointer; border-radius: 8px; padding: 0.5rem 0.85rem; font-size: 0.9rem; border: 1px solid var(--border); background: #0f172a; color: var(--fg); text-decoration: none; display: inline-flex; align-items: center; }
    .btn-primary { background: var(--accent); color: #022c22; border-color: var(--accent); font-weight: 600; }
    .btn-danger, .btn-danger-sm { border-color: var(--danger); color: #fecaca; }
    .danger-banner { margin: 1rem 0; padding: 0.75rem 1rem; border-radius: 8px; background: rgba(239,68,68,0.15); border: 1px solid var(--danger); display: flex; justify-content: space-between; align-items: center; }
    .tab-bar { display: flex; gap: 0.5rem; margin: 1rem 0; border-bottom: 1px solid var(--border); padding-bottom: 0.75rem; flex-wrap: wrap; }
    .tab.active, .chip.active { background: var(--accent); color: #022c22; border-color: var(--accent); font-weight: 600; }
    .action-row, .preset-row, .search-row { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
    .preview-box { background: rgba(16,185,129,0.1); border: 1px solid rgba(16,185,129,0.4); padding: 0.75rem; border-radius: 8px; font-family: ui-monospace, monospace; font-size: 0.9rem; }
    .item-list { list-style: none; padding: 0; margin: 0.75rem 0 0; display: grid; gap: 0.5rem; }
    .item-row { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.65rem 0.85rem; background: #0f172a; border: 1px solid var(--border); border-radius: 8px; }
    .item-title { font-weight: 600; }
    .item-meta { color: var(--muted); font-size: 0.85rem; flex: 1; }
    .item-amount { font-variant-numeric: tabular-nums; font-weight: 600; }
  </style>
</head>
<body>
  <div id="root"></div>
  <script type="module">
    import { mountSpa } from "/spa/app.mjs";
    const mounted = mountSpa(document.getElementById("root"));
    window.__spliitSpa = { mounted };
  </script>
</body>
</html>`;

function parseIsoDate(raw: string | undefined): { year: number; month: number; day: number } | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split("-").map(Number);
  return { year: y, month: m, day: d };
}

function normalizeGroupForm(body: Record<string, unknown>) {
  const parts = Array.isArray(body.participants)
    ? body.participants.map((p: Record<string, unknown>) => ({
        id: optStr(p?.id),
        name: typeof p?.name === "string" ? p.name : "",
      }))
    : [];
  return {
    name: typeof body.name === "string" ? body.name : "",
    information: optStr(body.information),
    currency: typeof body.currency === "string" ? body.currency : "$",
    currency_code: optStr(body.currency_code ?? body.currencyCode),
    participants: parts,
  };
}

function normalizeExpenseForm(body: Record<string, unknown>) {
  const rawDate = body.expense_date ?? body.expenseDate;
  const parsedDate =
    typeof rawDate === "string"
      ? parseIsoDate(rawDate) ?? { year: 2025, month: 1, day: 1 }
      : rawDate && typeof rawDate === "object"
        ? {
            year: Number((rawDate as Record<string, unknown>).year),
            month: Number((rawDate as Record<string, unknown>).month),
            day: Number((rawDate as Record<string, unknown>).day),
          }
        : { year: 2025, month: 1, day: 1 };

  const rawPaidFor = Array.isArray(body.paid_for ?? body.paidFor)
    ? ((body.paid_for ?? body.paidFor) as Record<string, unknown>[])
    : [];

  return {
    expense_date: parsedDate,
    title: typeof body.title === "string" ? body.title : "",
    category_id: Number(body.category_id ?? body.categoryId ?? 0),
    amount: Number(body.amount ?? 0),
    original_amount: optInt(body.original_amount ?? body.originalAmount),
    original_currency: optStr(body.original_currency ?? body.originalCurrency),
    conversion_rate_micros: optInt(body.conversion_rate_micros ?? body.conversionRateMicros),
    paid_by: String(body.paid_by ?? body.paidBy ?? ""),
    paid_for: rawPaidFor.map((pf) => ({
      participant_id: String(pf.participant_id ?? pf.participantId ?? ""),
      shares: Number(pf.shares ?? 1),
    })),
    split_mode: String(body.split_mode ?? body.splitMode ?? "Evenly"),
    is_reimbursement: Boolean(body.is_reimbursement ?? body.isReimbursement ?? false),
    save_default_splitting_options: Boolean(
      body.save_default_splitting_options ?? body.saveDefaultSplittingOptions ?? false,
    ),
    notes: optStr(body.notes),
    recurrence_rule: String(body.recurrence_rule ?? body.recurrenceRule ?? "NoneRule"),
  };
}

function jsonOutcome(res: { ok: boolean; value?: unknown; error?: { kind?: string } }, okStatus = 200): Response {
  if (res.ok) {
    return Response.json({ ok: true, data: res.value }, { status: okStatus });
  }
  const kind = String(res.error?.kind ?? "InternalError");
  const statusRes = http_status_for_error_kind(kind);
  const status = statusRes.ok ? statusRes.value : 500;
  return Response.json({ ok: false, error: res.error }, { status });
}

export function createSpliitApp(opts: SpliitServerOptions) {
  const useLive = Boolean(opts.useLivePg);
  const dbKey = opts.dbKeyOrAdapter;
  const cronSecret = opts.cronSecret ?? "";
  const metricsAccessMode = opts.metricsAccessMode ?? "disabled";
  const metricsBearer = opts.metricsBearerToken ?? "";
  const metricsScrapePort = opts.metricsScrapePort ?? 9091;

  // In-memory Prometheus counters (rendered via `taut-prom`)
  const counters = new Map<string, number>();
  const incCounter = (name: string, routeLabel: string, status: number) => {
    const key = `${name}|method=HTTP,route=${routeLabel},status=${status}`;
    counters.set(key, (counters.get(key) ?? 0) + 1);
  };
  let totalRequests = 0;

  // Server OTLP JSON v1 exporter (`taut-otel`)
  const recordedSpans: Array<{ name: string; status: number; route: string }> = [];
  const otel = createServerExporter({
    serviceName: "spliit-taut",
    endpoint: opts.otelEndpoint ?? undefined,
    fetch: opts.otelFetch,
    flushIntervalMs: 0,
  });

  const instrument = <T extends (...args: any[]) => Promise<Response>>(routeName: string, fn: T) => {
    return async (ctx: any): Promise<Response> => {
      const startMs = Date.now();
      totalRequests++;
      const res = await fn(ctx);
      incCounter("spliit_http_requests_total", routeName, res.status);
      recordedSpans.push({ name: routeName, status: res.status, route: ctx.url.pathname });
      otel.recordSpan({
        name: routeName,
        kind: SPAN_KIND.SERVER,
        startTimeMs: startMs,
        endTimeMs: Date.now(),
        status: res.status >= 500 ? STATUS_CODE.ERROR : STATUS_CODE.OK,
        attributes: {
          "http.route": routeName,
          "http.method": ctx.req.method,
          "http.status_code": res.status,
          "taut.trace_id": ctx.traceId,
        },
      });
      return res;
    };
  };

  const getPort = (url: URL) => {
    if (url.port) return Number(url.port);
    return url.protocol === "https:" ? 443 : 80;
  };

  const buildUiGroupBundle = async (groupId: string, search = ""): Promise<Response> => {
    const gRes = await db_get_group(useLive, dbKey, groupId);
    if (!gRes.ok) return jsonOutcome(gRes);
    if (gRes.value.tag === "None") {
      return Response.json({ error: "GroupNotFound" }, { status: 404 });
    }
    const gwp = gRes.value.value;
    const [catsRes, expsRes, balRes, statsRes, actsRes] = await Promise.all([
      db_list_categories(useLive, dbKey),
      db_list_expenses(useLive, dbKey, groupId, optStr(search)),
      db_get_group_balances(useLive, dbKey, groupId),
      db_get_group_stats_overview(useLive, dbKey, groupId, NONE, NONE, NONE),
      db_list_activities(useLive, dbKey, groupId),
    ]);
    if (!catsRes.ok || !expsRes.ok || !balRes.ok || !statsRes.ok || !actsRes.ok) {
      return Response.json({ error: "BundleLoadFailed" }, { status: 500 });
    }
    const partName = new Map(gwp.participants.map((p: any) => [p.id, p.name]));
    const catName = new Map(catsRes.value.map((c: any) => [c.id, c.name]));
    const pad2 = (n: number) => String(n).padStart(2, "0");

    const bundle = {
      group_id: gwp.group.id,
      name: gwp.group.name,
      information: gwp.group.information.tag === "Some" ? gwp.group.information.value : "",
      currency: gwp.group.currency,
      delete_at_ms: gwp.group.delete_at_ms.tag === "Some" ? gwp.group.delete_at_ms.value : 0,
      participants: gwp.participants.map((p: any) => ({ id: p.id, name: p.name })),
      expenses: expsRes.value.map((d: any) => ({
        id: d.expense.id,
        title: d.expense.title,
        amount: d.expense.amount,
        date_iso: `${d.expense.expense_year}-${pad2(d.expense.expense_month)}-${pad2(d.expense.expense_day)}`,
        paid_by_id: d.expense.paid_by_id,
        paid_by_name: partName.get(d.expense.paid_by_id) ?? "Unknown",
        category_name: catName.get(d.expense.category_id) ?? "General",
        split_mode: d.expense.split_mode,
        is_reimbursement: d.expense.is_reimbursement !== 0,
        recurrence_rule: d.expense.recurrence_rule,
      })),
      balances: balRes.value.balances.map((b: any) => ({
        participant_id: b.participant_id,
        participant_name: partName.get(b.participant_id) ?? b.participant_id,
        paid: b.paid,
        paid_for: b.paid_for,
        total: b.total,
      })),
      reimbursements: balRes.value.reimbursements.map((r: any) => ({
        from_id: r.from,
        from_name: partName.get(r.from) ?? r.from,
        to_id: r.to,
        to_name: partName.get(r.to) ?? r.to,
        amount: r.amount,
      })),
      total_spending: statsRes.value.total_group_spending,
      estimated_monthly_recurring: statsRes.value.recurring.estimated_monthly,
      estimated_yearly_recurring: statsRes.value.recurring.estimated_yearly,
      by_category: statsRes.value.by_category.map((c: any) => ({
        category_id: c.category_id,
        name: c.name,
        total: c.total,
        count: expsRes.value.filter(
          (d: any) => d.expense.is_reimbursement === 0 && d.expense.category_id === c.category_id,
        ).length,
      })),
      activities: actsRes.value.map((a: any) => ({
        id: a.id,
        activity_type: a.activity_type,
        summary: a.data.tag === "Some" ? a.data.value : a.activity_type,
        time_ms: a.time_ms,
      })),
    };
    return Response.json(bundle, { status: 200 });
  };

  const handler = createHttpHandler({
    allowedOrigin: opts.allowedOrigin ?? null,
    routes: [
      // --- Native Taut UI SPA Bundle Endpoints (`/api/ui/*`, wire-decoded via `<Type>.schema`) ---
      {
        method: "POST",
        path: "/api/ui/groups",
        handler: instrument("ui.groups.create", async (ctx) => {
          const body = (ctx.body ?? {}) as { name?: string; currency?: string; participant_names?: string[] };
          const input = normalizeGroupForm({
            name: body.name ?? "",
            currency: body.currency ?? "$",
            participants: (body.participant_names ?? []).map((name) => ({ name })),
          });
          const res = await db_create_group(useLive, dbKey, input);
          if (!res.ok) return jsonOutcome(res);
          return buildUiGroupBundle(res.value.group.id);
        }),
      },
      {
        method: "GET",
        path: "/api/ui/groups/{groupId}",
        handler: instrument("ui.groups.get", async (ctx) =>
          buildUiGroupBundle(ctx.params.groupId, ctx.url.searchParams.get("search") ?? ""),
        ),
      },
      {
        method: "POST",
        path: "/api/ui/groups/{groupId}/expenses",
        handler: instrument("ui.expenses.create", async (ctx) => {
          const body = (ctx.body ?? {}) as {
            title?: string;
            amount?: number;
            paid_by?: string;
            date_iso?: string;
            category_id?: number;
            split_mode?: string;
            is_reimbursement?: boolean;
            recurrence_rule?: string;
            paid_for_ids?: string[];
          };
          const input = normalizeExpenseForm({
            title: body.title ?? "",
            amount: body.amount ?? 0,
            paid_by: body.paid_by ?? "",
            expense_date: body.date_iso ?? "2025-03-15",
            category_id: body.category_id ?? 9,
            split_mode: body.split_mode ?? "Evenly",
            is_reimbursement: Boolean(body.is_reimbursement),
            recurrence_rule: body.recurrence_rule ?? "NoneRule",
            paid_for: (body.paid_for_ids ?? []).map((pid) => ({ participant_id: pid, shares: 1 })),
          });
          const res = await db_create_expense(useLive, dbKey, ctx.params.groupId, input, optStr(body.paid_by), NONE);
          if (!res.ok) return jsonOutcome(res);
          return buildUiGroupBundle(ctx.params.groupId);
        }),
      },
      {
        method: "POST",
        path: "/api/ui/groups/{groupId}/expenses/{expenseId}/delete",
        handler: instrument("ui.expenses.delete", async (ctx) => {
          const res = await db_delete_expense(useLive, dbKey, ctx.params.groupId, ctx.params.expenseId, NONE);
          if (!res.ok) return jsonOutcome(res);
          return buildUiGroupBundle(ctx.params.groupId);
        }),
      },
      {
        method: "POST",
        path: "/api/ui/groups/{groupId}/delete",
        handler: instrument("ui.groups.delete", async (ctx) => {
          const body = (ctx.body ?? {}) as { group_name?: string };
          const res = await db_schedule_group_deletion(
            useLive,
            dbKey,
            ctx.params.groupId,
            String(body.group_name ?? ""),
            NONE,
          );
          if (!res.ok) return jsonOutcome(res);
          return buildUiGroupBundle(ctx.params.groupId);
        }),
      },
      {
        method: "POST",
        path: "/api/ui/groups/{groupId}/restore",
        handler: instrument("ui.groups.restore", async (ctx) => {
          const res = await db_restore_group(useLive, dbKey, ctx.params.groupId, NONE);
          if (!res.ok) return jsonOutcome(res);
          return buildUiGroupBundle(ctx.params.groupId);
        }),
      },

      // --- Health & Liveness / Readiness Probes ---
      {
        method: "GET",
        path: "/api/health",
        handler: instrument("health.root", async () =>
          Response.json({ status: "ok", service: "spliit-taut" }, { status: 200 }),
        ),
      },
      {
        method: "GET",
        path: "/api/health/liveness",
        handler: instrument("health.liveness", async () =>
          Response.json({ status: "alive" }, { status: 200 }),
        ),
      },
      {
        method: "GET",
        path: "/api/health/readiness",
        handler: instrument("health.readiness", async () => {
          const r = await api_readiness_check(useLive, dbKey);
          if (!r.ok || !r.value.ok) {
            return Response.json({ status: "not_ready", error: r.ok ? null : r.error }, { status: 503 });
          }
          return Response.json({ status: "ready", db: true, service: r.value.service_name }, { status: 200 });
        }),
      },

      // --- Fail-Closed Prometheus `/metrics` (L3 `TautProm.Policy`) ---
      {
        method: "GET",
        path: "/metrics",
        handler: instrument("metrics.scrape", async (ctx) => {
          const authHdr = ctx.req.headers.get("authorization");
          const gateRes = authorize_metrics_scrape(
            metricsAccessMode,
            ctx.req.method,
            ctx.url.pathname,
            optStr(authHdr),
            metricsBearer,
            getPort(ctx.url),
            metricsScrapePort,
          );
          const status = gateRes.ok ? gateRes.value : 404;
          if (status !== 200) {
            return new Response(null, { status });
          }
          const fmt = selectExpositionFormat(ctx.req.headers.get("accept") ?? "");
          const snapshot = {
            counters: {
              spliit_http_requests_total: totalRequests,
            },
            gauges: {
              spliit_server_up: 1,
            },
            histograms: {},
          };
          const body = renderPrometheusText(snapshot, { format: fmt });
          const ct = fmt === "openmetrics" ? CONTENT_TYPE_OPENMETRICS : CONTENT_TYPE_PROMETHEUS;
          return new Response(body, {
            status: 200,
            headers: { "content-type": ct, "cache-control": "no-store" },
          });
        }),
      },

      // --- Cron Endpoints (Constant-Time Bearer Auth via `Std.Crypto`) ---
      {
        method: "GET",
        path: "/api/cron/purge-deleted-groups",
        handler: instrument("cron.purge", async (ctx) => {
          const authRes = authorize_cron_bearer(optStr(ctx.req.headers.get("authorization")), cronSecret);
          const code = authRes.ok ? authRes.value : 401;
          if (code !== 200) return new Response(null, { status: code });
          const res = await api_purge_due_deleted_groups(useLive, dbKey);
          const resp = jsonOutcome(res, 200);
          resp.headers.set("cache-control", "no-store");
          return resp;
        }),
      },
      {
        method: "POST",
        path: "/api/cron/purge-deleted-groups",
        handler: instrument("cron.purge.post", async (ctx) => {
          const authRes = authorize_cron_bearer(optStr(ctx.req.headers.get("authorization")), cronSecret);
          const code = authRes.ok ? authRes.value : 401;
          if (code !== 200) return new Response(null, { status: code });
          const res = await api_purge_due_deleted_groups(useLive, dbKey);
          const resp = jsonOutcome(res, 200);
          resp.headers.set("cache-control", "no-store");
          return resp;
        }),
      },
      {
        method: "POST",
        path: "/api/cron/materialize-recurring",
        handler: instrument("cron.materialize", async (ctx) => {
          const authRes = authorize_cron_bearer(optStr(ctx.req.headers.get("authorization")), cronSecret);
          const code = authRes.ok ? authRes.value : 401;
          if (code !== 200) return new Response(null, { status: code });
          const body = (ctx.body ?? {}) as Record<string, unknown>;
          const now = new Date();
          const today =
            typeof body.today === "string"
              ? parseIsoDate(body.today) ?? {
                  year: now.getUTCFullYear(),
                  month: now.getUTCMonth() + 1,
                  day: now.getUTCDate(),
                }
              : {
                  year: now.getUTCFullYear(),
                  month: now.getUTCMonth() + 1,
                  day: now.getUTCDate(),
                };
          const res = await api_materialize_due_recurring(useLive, dbKey, today);
          return jsonOutcome(res, 200);
        }),
      },

      // --- Procedure #1: `categories.list` ---
      {
        method: "GET",
        path: "/api/categories",
        handler: instrument("categories.list", async () =>
          jsonOutcome(await db_list_categories(useLive, dbKey)),
        ),
      },

      // --- Procedure #2: `groups.list` (`?ids=id1,id2`) ---
      {
        method: "GET",
        path: "/api/groups",
        handler: instrument("groups.list", async (ctx) => {
          const rawIds = ctx.url.searchParams.get("ids") ?? "";
          const ids = rawIds
            .split(",")
            .map((s: string) => s.trim())
            .filter(Boolean);
          return jsonOutcome(await api_list_groups(useLive, dbKey, ids));
        }),
      },

      // --- Procedure #5: `groups.create` ---
      {
        method: "POST",
        path: "/api/groups",
        handler: instrument("groups.create", async (ctx) => {
          const input = normalizeGroupForm((ctx.body ?? {}) as Record<string, unknown>);
          return jsonOutcome(await db_create_group(useLive, dbKey, input), 201);
        }),
      },

      // --- Procedures #3 & #4: `groups.get` / `groups.getDetails` ---
      {
        method: "GET",
        path: "/api/groups/{groupId}",
        handler: instrument("groups.get", async (ctx) => {
          const res = await db_get_group(useLive, dbKey, ctx.params.groupId);
          if (!res.ok) return jsonOutcome(res);
          if (res.value.tag === "None") {
            return Response.json({ ok: false, error: { kind: "Spliit.Store.StoreError.GroupNotFound" } }, { status: 404 });
          }
          return Response.json({ ok: true, data: res.value.value }, { status: 200 });
        }),
      },

      // --- Procedure #6: `groups.update` ---
      {
        method: "PUT",
        path: "/api/groups/{groupId}",
        handler: instrument("groups.update", async (ctx) => {
          const body = (ctx.body ?? {}) as Record<string, unknown>;
          const input = normalizeGroupForm(body);
          const actorId = optStr(body.actor_id ?? body.actorId);
          return jsonOutcome(await db_update_group(useLive, dbKey, ctx.params.groupId, input, actorId));
        }),
      },

      // --- Procedure #7: `groups.delete` (30-day scheduled deletion) ---
      {
        method: "POST",
        path: "/api/groups/{groupId}/delete",
        handler: instrument("groups.delete", async (ctx) => {
          const body = (ctx.body ?? {}) as Record<string, unknown>;
          const providedName = String(body.group_name ?? body.groupName ?? body.name ?? "");
          const actorId = optStr(body.actor_id ?? body.actorId);
          return jsonOutcome(
            await db_schedule_group_deletion(useLive, dbKey, ctx.params.groupId, providedName, actorId),
          );
        }),
      },

      // --- Procedure #8: `groups.restore` ---
      {
        method: "POST",
        path: "/api/groups/{groupId}/restore",
        handler: instrument("groups.restore", async (ctx) => {
          const body = (ctx.body ?? {}) as Record<string, unknown>;
          const actorId = optStr(body.actor_id ?? body.actorId);
          return jsonOutcome(await db_restore_group(useLive, dbKey, ctx.params.groupId, actorId));
        }),
      },

      // --- Procedure #9: `groups.expenses.list` ---
      {
        method: "GET",
        path: "/api/groups/{groupId}/expenses",
        handler: instrument("groups.expenses.list", async (ctx) => {
          const search = optStr(ctx.url.searchParams.get("search"));
          return jsonOutcome(await db_list_expenses(useLive, dbKey, ctx.params.groupId, search));
        }),
      },

      // --- Procedure #11: `groups.expenses.create` ---
      {
        method: "POST",
        path: "/api/groups/{groupId}/expenses",
        handler: instrument("groups.expenses.create", async (ctx) => {
          const body = (ctx.body ?? {}) as Record<string, unknown>;
          const input = normalizeExpenseForm(body);
          const actorId = optStr(body.actor_id ?? body.actorId);
          return jsonOutcome(
            await db_create_expense(useLive, dbKey, ctx.params.groupId, input, actorId, NONE),
            201,
          );
        }),
      },

      // --- Procedure #10: `groups.expenses.get` ---
      {
        method: "GET",
        path: "/api/groups/{groupId}/expenses/{expenseId}",
        handler: instrument("groups.expenses.get", async (ctx) => {
          const res = await api_get_expense(useLive, dbKey, ctx.params.groupId, ctx.params.expenseId);
          if (!res.ok) return jsonOutcome(res);
          if (res.value.tag === "None") {
            return Response.json({ ok: false, error: { kind: "Spliit.Store.StoreError.ExpenseNotFound" } }, { status: 404 });
          }
          return Response.json({ ok: true, data: res.value.value }, { status: 200 });
        }),
      },

      // --- Procedure #12: `groups.expenses.update` ---
      {
        method: "PUT",
        path: "/api/groups/{groupId}/expenses/{expenseId}",
        handler: instrument("groups.expenses.update", async (ctx) => {
          const body = (ctx.body ?? {}) as Record<string, unknown>;
          const input = normalizeExpenseForm(body);
          const actorId = optStr(body.actor_id ?? body.actorId);
          return jsonOutcome(
            await db_update_expense(useLive, dbKey, ctx.params.groupId, ctx.params.expenseId, input, actorId),
          );
        }),
      },

      // --- Procedure #13: `groups.expenses.delete` ---
      {
        method: "DELETE",
        path: "/api/groups/{groupId}/expenses/{expenseId}",
        handler: instrument("groups.expenses.delete", async (ctx) => {
          const actorId = optStr(ctx.url.searchParams.get("actorId"));
          return jsonOutcome(
            await db_delete_expense(useLive, dbKey, ctx.params.groupId, ctx.params.expenseId, actorId),
          );
        }),
      },

      // --- Procedure #14: `groups.balances.list` ---
      {
        method: "GET",
        path: "/api/groups/{groupId}/balances",
        handler: instrument("groups.balances.list", async (ctx) =>
          jsonOutcome(await db_get_group_balances(useLive, dbKey, ctx.params.groupId)),
        ),
      },

      // --- Procedure #15: `groups.balances.forUser` ---
      {
        method: "GET",
        path: "/api/groups/{groupId}/balances/{participantId}",
        handler: instrument("groups.balances.forUser", async (ctx) =>
          jsonOutcome(
            await api_get_balances_for_user(useLive, dbKey, ctx.params.groupId, ctx.params.participantId),
          ),
        ),
      },

      // --- Procedure #16: `groups.activities.list` ---
      {
        method: "GET",
        path: "/api/groups/{groupId}/activities",
        handler: instrument("groups.activities.list", async (ctx) =>
          jsonOutcome(await db_list_activities(useLive, dbKey, ctx.params.groupId)),
        ),
      },

      // --- Procedure #17: `groups.stats.overview` ---
      {
        method: "GET",
        path: "/api/groups/{groupId}/stats",
        handler: instrument("groups.stats.overview", async (ctx) => {
          const activeUser = optStr(ctx.url.searchParams.get("participantId"));
          const fromParsed = parseIsoDate(ctx.url.searchParams.get("from") ?? undefined);
          const toParsed = parseIsoDate(ctx.url.searchParams.get("to") ?? undefined);
          return jsonOutcome(
            await db_get_group_stats_overview(
              useLive,
              dbKey,
              ctx.params.groupId,
              activeUser,
              fromParsed ? some(fromParsed) : NONE,
              toParsed ? some(toParsed) : NONE,
            ),
          );
        }),
      },

      // --- Procedure #18: `groups.stats.monthExpenses` ---
      {
        method: "GET",
        path: "/api/groups/{groupId}/stats/months/{month}",
        handler: instrument("groups.stats.monthExpenses", async (ctx) =>
          jsonOutcome(await api_get_month_expenses(useLive, dbKey, ctx.params.groupId, ctx.params.month)),
        ),
      },

      // --- Procedure #19: `groups.stats.categoryExpenses` ---
      {
        method: "GET",
        path: "/api/groups/{groupId}/stats/categories/{categoryId}",
        handler: instrument("groups.stats.categoryExpenses", async (ctx) => {
          const cid = Number(ctx.params.categoryId);
          if (!Number.isSafeInteger(cid)) {
            return Response.json({ ok: false, error: { kind: "InvalidCategoryId" } }, { status: 400 });
          }
          return jsonOutcome(await api_get_category_expenses(useLive, dbKey, ctx.params.groupId, cid));
        }),
      },

      // --- CSV Export (`/groups/{groupId}/expenses/export/csv`) ---
      {
        method: "GET",
        path: "/groups/{groupId}/expenses/export/csv",
        handler: instrument("groups.export.csv", async (ctx) => {
          const digits = Number(ctx.url.searchParams.get("digits") ?? "2");
          const res = await api_export_group_csv(
            useLive,
            dbKey,
            ctx.params.groupId,
            Number.isSafeInteger(digits) ? digits : 2,
          );
          if (!res.ok) return jsonOutcome(res);
          return new Response(res.value.content, {
            status: 200,
            headers: {
              "content-type": "text/csv; charset=utf-8",
              "content-disposition": `attachment; filename="${res.value.filename}"`,
              "cache-control": "no-store",
            },
          });
        }),
      },

      // --- JSON Export (`/groups/{groupId}/expenses/export/json`) ---
      {
        method: "GET",
        path: "/groups/{groupId}/expenses/export/json",
        handler: instrument("groups.export.json", async (ctx) => {
          const res = await api_export_group_json(useLive, dbKey, ctx.params.groupId);
          if (!res.ok) return jsonOutcome(res);
          return new Response(JSON.stringify(res.value, null, 2), {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "content-disposition": `attachment; filename="Spliit Export - ${ctx.params.groupId}.json"`,
              "cache-control": "no-store",
            },
          });
        }),
      },
    ],
  });

  const spaRoot = opts.spaDistDir ? resolve(opts.spaDistDir) : null;

  const fetchHandler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (spaRoot && req.method === "GET") {
      if (url.pathname === "/favicon.ico") {
        return new Response(null, { status: 204 });
      }
      if (url.pathname === "/" || url.pathname === "/index.html") {
        return new Response(SPLIIT_HTML_SHELL, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
        });
      }
      if (url.pathname.startsWith("/spa/")) {
        const rel = url.pathname.slice("/spa/".length);
        const abs = resolve(spaRoot, rel);
        if (abs.startsWith(spaRoot) && existsSync(abs)) {
          const mime = MIME_BY_EXT[extname(abs)] ?? "application/octet-stream";
          return new Response(readFileSync(abs), {
            status: 200,
            headers: { "content-type": mime, "cache-control": "no-cache" },
          });
        }
        return new Response("Not Found", { status: 404 });
      }
    }
    if (
      opts.staticAssetHandler &&
      !url.pathname.startsWith("/api/") &&
      !url.pathname.startsWith("/metrics") &&
      !url.pathname.includes("/export/")
    ) {
      const staticRes = await opts.staticAssetHandler(req);
      if (staticRes) return staticRes;
    }
    return handler(req);
  };

  return {
    fetch: fetchHandler,
    migrate: () => db_migrate(useLive, dbKey),
    recordedSpans,
    otel,
    serve: (port = 0, hostname = "127.0.0.1") => serveHttp(fetchHandler, { port, hostname }),
  };
}
