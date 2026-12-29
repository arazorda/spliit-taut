/**
 * Spliit in Taut — Minimal JS Runtime Host Launcher (`server/server.mjs`)
 *
 * ZERO TypeScript, ZERO npm dependencies, ZERO domain/SQL/UI-bundle logic.
 * Exists solely for the thin host boundary Taut cannot yet express natively
 * (GAP-017 `remote fn` + `Host` Catch-22, GAP-018 `serveHttp`/static-SPA/Prom/OTel binding).
 * Every domain calculation, schema validation, SQL query, UI bundle, CSV/JSON export,
 * and constant-time auth check executes inside compiled `.tt` modules in `dist/`.
 */
import { existsSync, readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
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
import {
  parse_iso_calendar_date,
  ui_create_expense,
  ui_create_group,
  ui_delete_expense,
  ui_get_group_bundle,
  ui_restore_group,
  ui_schedule_delete,
} from "../dist/Spliit.ServerApp.mjs";
import { createHttpHandler, serveHttp } from "../dist/_taut_http_server.mjs";
import { createServerExporter, SPAN_KIND, STATUS_CODE } from "../dist/otel_server.mjs";
import {
  CONTENT_TYPE_OPENMETRICS,
  CONTENT_TYPE_PROMETHEUS,
  renderPrometheusText,
  selectExpositionFormat,
} from "../dist/taut_prom.mjs";

const NONE = { tag: "None" };
const some = (value) => ({ tag: "Some", value });
const optStr = (v) => (typeof v === "string" && v.length > 0 ? some(v) : NONE);
const optInt = (v) => (typeof v === "number" && Number.isSafeInteger(v) ? some(v) : NONE);

const MIME = {
  ".mjs": "application/javascript; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const SPA_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Spliit in Taut</title><style>:root{--bg:#0f172a;--card:#1e293b;--border:#334155;--fg:#f8fafc;--muted:#94a3b8;--accent:#10b981;--danger:#ef4444}*{box-sizing:border-box}body{margin:0;font-family:ui-sans-serif,system-ui,sans-serif;background:var(--bg);color:var(--fg);line-height:1.5}.shell{max-width:860px;margin:2rem auto;padding:0 1rem}.status-bar{display:flex;justify-content:space-between;font-size:.85rem;color:var(--muted);margin-bottom:.75rem}.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:1.5rem}.group-header{display:flex;justify-content:space-between;align-items:flex-start;gap:1rem;flex-wrap:wrap}.subtitle,.muted{color:var(--muted);margin-top:.25rem}.form-grid{display:grid;gap:.65rem;margin-top:1rem}input{background:#0f172a;color:var(--fg);border:1px solid var(--border);border-radius:8px;padding:.55rem .75rem;font-size:.95rem}button,a{cursor:pointer;border-radius:8px;padding:.5rem .85rem;font-size:.9rem;border:1px solid var(--border);background:#0f172a;color:var(--fg);text-decoration:none;display:inline-flex;align-items:center}.btn-primary{background:var(--accent);color:#022c22;border-color:var(--accent);font-weight:600}.btn-danger,.btn-danger-sm{border-color:var(--danger);color:#fecaca}.danger-banner{margin:1rem 0;padding:.75rem 1rem;border-radius:8px;background:rgba(239,68,68,.15);border:1px solid var(--danger);display:flex;justify-content:space-between;align-items:center}.tab-bar{display:flex;gap:.5rem;margin:1rem 0;border-bottom:1px solid var(--border);padding-bottom:.75rem;flex-wrap:wrap}.tab.active,.chip.active{background:var(--accent);color:#022c22;border-color:var(--accent);font-weight:600}.action-row,.preset-row,.search-row{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}.preview-box{background:rgba(16,185,129,.1);border:1px solid rgba(16,185,129,.4);padding:.75rem;border-radius:8px;font-family:ui-monospace,monospace;font-size:.9rem}.item-list{list-style:none;padding:0;margin:.75rem 0 0;display:grid;gap:.5rem}.item-row{display:flex;justify-content:space-between;align-items:center;gap:.75rem;padding:.65rem .85rem;background:#0f172a;border:1px solid var(--border);border-radius:8px}.item-title{font-weight:600}.item-meta{color:var(--muted);font-size:.85rem;flex:1}.item-amount{font-variant-numeric:tabular-nums;font-weight:600}</style></head><body><div id="root"></div><script type="module">import{mountSpa}from"/spa/app.mjs";window.__spliitSpa={mounted:mountSpa(document.getElementById("root"))};</script></body></html>`;

const errStatus = (res) => {
  const s = http_status_for_error_kind(String(res.error?.kind ?? "InternalError"));
  return s.ok ? s.value : 500;
};
const jsonWrap = (res, okStatus = 200) =>
  res.ok ? Response.json({ ok: true, data: res.value }, { status: okStatus }) : Response.json({ ok: false, error: res.error }, { status: errStatus(res) });
const jsonRaw = (res, okStatus = 200) =>
  res.ok ? Response.json(res.value, { status: okStatus }) : Response.json({ error: res.error }, { status: errStatus(res) });

const toGroupForm = (b = {}) => ({
  name: String(b.name ?? ""),
  information: optStr(b.information),
  currency: String(b.currency ?? "$"),
  currency_code: optStr(b.currency_code ?? b.currencyCode),
  participants: Array.isArray(b.participants) ? b.participants.map((p) => ({ id: optStr(p?.id), name: String(p?.name ?? "") })) : [],
});

const toExpenseForm = (b = {}) => {
  const rawDate = b.expense_date ?? b.expenseDate;
  const dateRes = typeof rawDate === "string" ? parse_iso_calendar_date(rawDate) : null;
  const expense_date = dateRes?.ok ? dateRes.value : rawDate && typeof rawDate === "object" ? { year: Number(rawDate.year), month: Number(rawDate.month), day: Number(rawDate.day) } : { year: 2025, month: 1, day: 1 };
  const pf = Array.isArray(b.paid_for ?? b.paidFor) ? (b.paid_for ?? b.paidFor) : [];
  return {
    expense_date,
    title: String(b.title ?? ""),
    category_id: Number(b.category_id ?? b.categoryId ?? 0),
    amount: Number(b.amount ?? 0),
    original_amount: optInt(b.original_amount ?? b.originalAmount),
    original_currency: optStr(b.original_currency ?? b.originalCurrency),
    conversion_rate_micros: optInt(b.conversion_rate_micros ?? b.conversionRateMicros),
    paid_by: String(b.paid_by ?? b.paidBy ?? ""),
    paid_for: pf.map((x) => ({ participant_id: String(x.participant_id ?? x.participantId ?? ""), shares: Number(x.shares ?? 1) })),
    split_mode: String(b.split_mode ?? b.splitMode ?? "Evenly"),
    is_reimbursement: Boolean(b.is_reimbursement ?? b.isReimbursement ?? false),
    save_default_splitting_options: Boolean(b.save_default_splitting_options ?? b.saveDefaultSplittingOptions ?? false),
    notes: optStr(b.notes),
    recurrence_rule: String(b.recurrence_rule ?? b.recurrenceRule ?? "NoneRule"),
  };
};

export function createSpliitApp(opts) {
  const live = Boolean(opts.useLivePg);
  const db = opts.dbKeyOrAdapter;
  const cronSecret = opts.cronSecret ?? "";
  const metricsMode = opts.metricsAccessMode ?? "disabled";
  const metricsBearer = opts.metricsBearerToken ?? "";
  const metricsPort = opts.metricsScrapePort ?? 9091;
  const spaRoot = opts.spaDistDir ? resolve(opts.spaDistDir) : null;

  let totalRequests = 0;
  const recordedSpans = [];
  const otel = createServerExporter({ serviceName: "spliit-taut", endpoint: opts.otelEndpoint ?? undefined, fetch: opts.otelFetch, flushIntervalMs: 0 });

  const tr = (name, fn) => async (ctx) => {
    const startMs = Date.now();
    totalRequests++;
    const res = await fn(ctx);
    recordedSpans.push({ name, status: res.status, route: ctx.url.pathname });
    otel.recordSpan({ name, kind: SPAN_KIND.SERVER, startTimeMs: startMs, endTimeMs: Date.now(), status: res.status >= 500 ? STATUS_CODE.ERROR : STATUS_CODE.OK, attributes: { "http.route": name, "http.method": ctx.req.method, "http.status_code": res.status, "taut.trace_id": ctx.traceId } });
    return res;
  };

  const cronGate = (req) => {
    const r = authorize_cron_bearer(optStr(req.headers.get("authorization")), cronSecret);
    return r.ok ? r.value : 401;
  };

  const handler = createHttpHandler({
    allowedOrigin: opts.allowedOrigin ?? null,
    routes: [
      // Pure-Taut `/api/ui/*` bundle routes (100% delegated to `Spliit.ServerApp`)
      { method: "POST", path: "/api/ui/groups", handler: tr("ui.groups.create", async (c) => jsonRaw(await ui_create_group(live, db, c.body ?? {}))) },
      { method: "GET", path: "/api/ui/groups/{groupId}", handler: tr("ui.groups.get", async (c) => jsonRaw(await ui_get_group_bundle(live, db, c.params.groupId, optStr(c.url.searchParams.get("search"))))) },
      { method: "POST", path: "/api/ui/groups/{groupId}/expenses", handler: tr("ui.expenses.create", async (c) => jsonRaw(await ui_create_expense(live, db, c.params.groupId, c.body ?? {}))) },
      { method: "POST", path: "/api/ui/groups/{groupId}/expenses/{expenseId}/delete", handler: tr("ui.expenses.delete", async (c) => jsonRaw(await ui_delete_expense(live, db, c.params.groupId, c.params.expenseId))) },
      { method: "POST", path: "/api/ui/groups/{groupId}/delete", handler: tr("ui.groups.delete", async (c) => jsonRaw(await ui_schedule_delete(live, db, c.params.groupId, c.body ?? {}))) },
      { method: "POST", path: "/api/ui/groups/{groupId}/restore", handler: tr("ui.groups.restore", async (c) => jsonRaw(await ui_restore_group(live, db, c.params.groupId))) },

      // Health, Metrics (L3 `TautProm.Policy`), and Cron (constant-time `Std.Crypto`)
      { method: "GET", path: "/api/health", handler: tr("health.root", async () => Response.json({ status: "ok", service: "spliit-taut" })) },
      { method: "GET", path: "/api/health/liveness", handler: tr("health.liveness", async () => Response.json({ status: "alive" })) },
      { method: "GET", path: "/api/health/readiness", handler: tr("health.readiness", async () => { const r = await api_readiness_check(live, db); return r.ok && r.value.ok ? Response.json({ status: "ready", db: true, service: r.value.service_name }) : Response.json({ status: "not_ready" }, { status: 503 }); }) },
      { method: "GET", path: "/metrics", handler: tr("metrics.scrape", async (c) => { const p = c.url.port ? Number(c.url.port) : c.url.protocol === "https:" ? 443 : 80; const g = authorize_metrics_scrape(metricsMode, c.req.method, c.url.pathname, optStr(c.req.headers.get("authorization")), metricsBearer, p, metricsPort); const st = g.ok ? g.value : 404; if (st !== 200) return new Response(null, { status: st }); const fmt = selectExpositionFormat(c.req.headers.get("accept") ?? ""); return new Response(renderPrometheusText({ counters: { spliit_http_requests_total: totalRequests }, gauges: { spliit_server_up: 1 }, histograms: {} }, { format: fmt }), { headers: { "content-type": fmt === "openmetrics" ? CONTENT_TYPE_OPENMETRICS : CONTENT_TYPE_PROMETHEUS, "cache-control": "no-store" } }); }) },
      { method: "GET", path: "/api/cron/purge-deleted-groups", handler: tr("cron.purge", async (c) => { const st = cronGate(c.req); return st !== 200 ? new Response(null, { status: st }) : jsonWrap(await api_purge_due_deleted_groups(live, db)); }) },
      { method: "POST", path: "/api/cron/purge-deleted-groups", handler: tr("cron.purge.post", async (c) => { const st = cronGate(c.req); return st !== 200 ? new Response(null, { status: st }) : jsonWrap(await api_purge_due_deleted_groups(live, db)); }) },
      { method: "POST", path: "/api/cron/materialize-recurring", handler: tr("cron.materialize", async (c) => { const st = cronGate(c.req); if (st !== 200) return new Response(null, { status: st }); const d = parse_iso_calendar_date(String(c.body?.today ?? new Date().toISOString().slice(0, 10))); return jsonWrap(await api_materialize_due_recurring(live, db, d.ok ? d.value : { year: 2025, month: 1, day: 1 })); }) },

      // Core 19 Spliit REST/RPC procedures + CSV/JSON Exports
      { method: "GET", path: "/api/categories", handler: tr("categories.list", async () => jsonWrap(await db_list_categories(live, db))) },
      { method: "GET", path: "/api/groups", handler: tr("groups.list", async (c) => jsonWrap(await api_list_groups(live, db, (c.url.searchParams.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean)))) },
      { method: "POST", path: "/api/groups", handler: tr("groups.create", async (c) => jsonWrap(await db_create_group(live, db, toGroupForm(c.body)), 201)) },
      { method: "GET", path: "/api/groups/{groupId}", handler: tr("groups.get", async (c) => { const r = await db_get_group(live, db, c.params.groupId); return !r.ok ? jsonWrap(r) : r.value.tag === "None" ? Response.json({ ok: false, error: { kind: "Spliit.Store.StoreError.GroupNotFound" } }, { status: 404 }) : Response.json({ ok: true, data: r.value.value }); }) },
      { method: "PUT", path: "/api/groups/{groupId}", handler: tr("groups.update", async (c) => jsonWrap(await db_update_group(live, db, c.params.groupId, toGroupForm(c.body), optStr(c.body?.actor_id ?? c.body?.actorId)))) },
      { method: "POST", path: "/api/groups/{groupId}/delete", handler: tr("groups.delete", async (c) => jsonWrap(await db_schedule_group_deletion(live, db, c.params.groupId, String(c.body?.group_name ?? c.body?.groupName ?? c.body?.name ?? ""), optStr(c.body?.actor_id ?? c.body?.actorId)))) },
      { method: "POST", path: "/api/groups/{groupId}/restore", handler: tr("groups.restore", async (c) => jsonWrap(await db_restore_group(live, db, c.params.groupId, optStr(c.body?.actor_id ?? c.body?.actorId)))) },
      { method: "GET", path: "/api/groups/{groupId}/expenses", handler: tr("groups.expenses.list", async (c) => jsonWrap(await db_list_expenses(live, db, c.params.groupId, optStr(c.url.searchParams.get("search"))))) },
      { method: "POST", path: "/api/groups/{groupId}/expenses", handler: tr("groups.expenses.create", async (c) => jsonWrap(await db_create_expense(live, db, c.params.groupId, toExpenseForm(c.body), optStr(c.body?.actor_id ?? c.body?.actorId), NONE), 201)) },
      { method: "GET", path: "/api/groups/{groupId}/expenses/{expenseId}", handler: tr("groups.expenses.get", async (c) => { const r = await api_get_expense(live, db, c.params.groupId, c.params.expenseId); return !r.ok ? jsonWrap(r) : r.value.tag === "None" ? Response.json({ ok: false, error: { kind: "Spliit.Store.StoreError.ExpenseNotFound" } }, { status: 404 }) : Response.json({ ok: true, data: r.value.value }); }) },
      { method: "PUT", path: "/api/groups/{groupId}/expenses/{expenseId}", handler: tr("groups.expenses.update", async (c) => jsonWrap(await db_update_expense(live, db, c.params.groupId, c.params.expenseId, toExpenseForm(c.body), optStr(c.body?.actor_id ?? c.body?.actorId)))) },
      { method: "DELETE", path: "/api/groups/{groupId}/expenses/{expenseId}", handler: tr("groups.expenses.delete", async (c) => jsonWrap(await db_delete_expense(live, db, c.params.groupId, c.params.expenseId, optStr(c.url.searchParams.get("actorId"))))) },
      { method: "GET", path: "/api/groups/{groupId}/balances", handler: tr("groups.balances.list", async (c) => jsonWrap(await db_get_group_balances(live, db, c.params.groupId))) },
      { method: "GET", path: "/api/groups/{groupId}/balances/{participantId}", handler: tr("groups.balances.forUser", async (c) => jsonWrap(await api_get_balances_for_user(live, db, c.params.groupId, c.params.participantId))) },
      { method: "GET", path: "/api/groups/{groupId}/activities", handler: tr("groups.activities.list", async (c) => jsonWrap(await db_list_activities(live, db, c.params.groupId))) },
      { method: "GET", path: "/api/groups/{groupId}/stats", handler: tr("groups.stats.overview", async (c) => { const f = c.url.searchParams.get("from"); const t = c.url.searchParams.get("to"); const fd = f ? parse_iso_calendar_date(f) : null; const td = t ? parse_iso_calendar_date(t) : null; return jsonWrap(await db_get_group_stats_overview(live, db, c.params.groupId, optStr(c.url.searchParams.get("participantId")), fd?.ok ? some(fd.value) : NONE, td?.ok ? some(td.value) : NONE)); }) },
      { method: "GET", path: "/api/groups/{groupId}/stats/months/{month}", handler: tr("groups.stats.monthExpenses", async (c) => jsonWrap(await api_get_month_expenses(live, db, c.params.groupId, c.params.month))) },
      { method: "GET", path: "/api/groups/{groupId}/stats/categories/{categoryId}", handler: tr("groups.stats.categoryExpenses", async (c) => { const cid = Number(c.params.categoryId); return Number.isSafeInteger(cid) ? jsonWrap(await api_get_category_expenses(live, db, c.params.groupId, cid)) : Response.json({ ok: false, error: { kind: "InvalidCategoryId" } }, { status: 400 }); }) },
      { method: "GET", path: "/groups/{groupId}/expenses/export/csv", handler: tr("groups.export.csv", async (c) => { const d = Number(c.url.searchParams.get("digits") ?? "2"); const r = await api_export_group_csv(live, db, c.params.groupId, Number.isSafeInteger(d) ? d : 2); return r.ok ? new Response(r.value.content, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${r.value.filename}"`, "cache-control": "no-store" } }) : jsonWrap(r); }) },
      { method: "GET", path: "/groups/{groupId}/expenses/export/json", handler: tr("groups.export.json", async (c) => { const r = await api_export_group_json(live, db, c.params.groupId); return r.ok ? new Response(JSON.stringify(r.value, null, 2), { headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="Spliit Export - ${c.params.groupId}.json"`, "cache-control": "no-store" } }) : jsonWrap(r); }) },
    ],
  });

  const fetch = async (req) => {
    const url = new URL(req.url);
    if (spaRoot && req.method === "GET") {
      if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
      if (url.pathname === "/" || url.pathname === "/index.html") return new Response(SPA_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      if (url.pathname.startsWith("/spa/")) {
        const abs = resolve(spaRoot, url.pathname.slice(5));
        if (abs.startsWith(spaRoot) && existsSync(abs)) return new Response(readFileSync(abs), { headers: { "content-type": MIME[extname(abs)] ?? "application/octet-stream", "cache-control": "no-cache" } });
        return new Response("Not Found", { status: 404 });
      }
    }
    return handler(req);
  };

  return { fetch, migrate: () => db_migrate(live, db), recordedSpans, otel, serve: (port = 0, hostname = "127.0.0.1") => serveHttp(fetch, { port, hostname }) };
}
