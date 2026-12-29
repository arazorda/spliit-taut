#!/usr/bin/env node
/**
 * Adapts `tautc check --emit-sql-manifest` + `Spliit.SchemaMigrations.migrations()`
 * into `taut-sql-check` and verifies every `Spliit.*` query + `SqlAsync.when`
 * branch against the real DDL on both `bun:sqlite` and `node:sqlite`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { migrations } from "../dist/Spliit.SchemaMigrations.mjs";

const root = resolve(import.meta.dirname, "..");
const tautc = process.env.TAUTC || "/tmp/tautc-spliit";
const stdDir = process.env.TAUT_STD || resolve(root, "../taut/std");
const sqlCheckBin = resolve(root, "../taut/packages/taut-sql-check/bin/taut_sql_check.mjs");
const rawManifestPath = join(tmpdir(), `spliit-sql-manifest-${process.pid}.json`);

execFileSync(tautc, ["--std-dir", stdDir, "check", "--emit-sql-manifest", rawManifestPath, root], {
  stdio: "inherit",
});

const raw = JSON.parse(readFileSync(rawManifestPath, "utf8"));
unlinkSync(rawManifestPath);

const migRes = migrations();
if (!migRes.ok) {
  throw new Error(`Failed to read Spliit.SchemaMigrations.migrations(): ${JSON.stringify(migRes)}`);
}

const spliitQueries = [];
for (const q of raw.queries) {
  if (!String(q.module || "").startsWith("Spliit.")) continue;
  const rowSchema = Array.isArray(q.row_columns)
    ? Object.fromEntries(
        q.row_columns.map((c) => [c.name, { type: c.type, nullable: Boolean(c.nullable) }]),
      )
    : undefined;
  // Emit each enumerated `SqlAsync.when` variant directly so taut-sql-check PREPAREs every branch.
  const variants = Array.isArray(q.variants) && q.variants.length > 0 ? q.variants : [{ sql: q.sql, param_count: q.param_count, branch_bits: "" }];
  for (let i = 0; i < variants.length; i++) {
    const v = variants[i];
    spliitQueries.push({
      id: variants.length > 1 ? `${q.module}.${q.fn}@line${q.line}[branch=${v.branch_bits || i}]` : `${q.module}.${q.fn}@line${q.line}`,
      mode: q.mode === "query" ? "read" : "write",
      sql: v.sql,
      params: Array.from({ length: v.param_count }, () => "Text"),
      ...(rowSchema ? { row_schema: rowSchema } : {}),
    });
  }
}

const manifest = {
  migrations: migRes.value.map((m) => ({
    version: m.version,
    name: m.name,
    sql: m.sql,
  })),
  queries: spliitQueries,
};

const out = execFileSync(process.execPath, [sqlCheckBin, "-", "--json"], {
  input: JSON.stringify(manifest),
  encoding: "utf8",
});
const report = JSON.parse(out);
if (!report.ok) {
  console.error(JSON.stringify(report, null, 2));
  process.exit(1);
}
const verified = report.queries.filter((q) => q.status === "Verified").length;
const partial = report.queries.filter((q) => q.status === "PartialNullability").length;
console.log(
  `taut-sql-check PASS (${report.engine}): ${report.migrations_applied} migrations applied, ${report.queries.length} Spliit SQL query variants checked (${verified} Verified, ${partial} PartialNullability, 0 Errors).`,
);
