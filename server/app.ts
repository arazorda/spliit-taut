/**
 * Spliit in Taut — Production Fetch HTTP Server (Milestone 3)
 *
 * Zero npm dependencies. Runs identically on Bun and Node 22+.
 * Built on Taut's `_taut_http_server.mjs`, `taut_prom.mjs` (gated by L3-proved
 * `TautProm.Policy`), `otel_server.mjs` (OTLP/HTTP JSON v1 spans), and our
 * compiled `Spliit.Api` + `Spliit.CronJobs` server modules.
 */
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
  readonly staticAssetHandler?: ((req: Request) => Promise<Response | null>) | null;
}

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

  const handler = createHttpHandler({
    allowedOrigin: opts.allowedOrigin ?? null,
    routes: [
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

  const fetchHandler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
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
