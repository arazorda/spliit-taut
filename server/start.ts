/**
 * Spliit in Taut — Local Server Launcher (`bun run dev`)
 * Starts Spliit with the compiled `0 B` React Taut UI SPA (`dist-spa/`)
 * backed by either real PostgreSQL (`DATABASE_URL`) or deterministic `SimPg`.
 */
import { resolve } from "node:path";
import { createSpliitApp } from "./app.ts";

const port = Number(process.env.PORT ?? "3000");
const host = process.env.HOST ?? "127.0.0.1";
const dbUrl = process.env.DATABASE_URL ?? "";
const spaDistDir = resolve(import.meta.dirname, "../dist-spa");

let useLivePg = false;
let dbKeyOrAdapter = "spliit-dev";

if (dbUrl && typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
  const { SQL } = await import("bun");
  const { registerPgAdapter, wrapBunSql } = await import("../dist/taut_pg.mjs");
  const sql = new SQL(dbUrl);
  registerPgAdapter("spliit-live", wrapBunSql(sql));
  useLivePg = true;
  dbKeyOrAdapter = "spliit-live";
}

const app = createSpliitApp({
  useLivePg,
  dbKeyOrAdapter,
  cronSecret: process.env.CRON_SECRET ?? "",
  metricsAccessMode: process.env.METRICS_BEARER_TOKEN ? "bearer" : "disabled",
  metricsBearerToken: process.env.METRICS_BEARER_TOKEN ?? "",
  spaDistDir,
});

const mig = await app.migrate();
if (!mig.ok) {
  console.error("Failed to migrate Spliit DB:", mig.error);
  process.exit(1);
}

const srv = await app.serve(port, host);
console.log(
  `Spliit in Taut listening at ${srv.url} (db=${useLivePg ? "LivePg" : "SimPg"}, ui=0B-React Taut UI)`,
);
