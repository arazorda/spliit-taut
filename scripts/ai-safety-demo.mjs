#!/usr/bin/env node
/**
 * AI-Agent Safety Demo (`scripts/ai-safety-demo.mjs`)
 *
 * Clones the project into an ephemeral `/tmp` sandbox and injects 4 realistic
 * mistakes an AI coding agent (or hurried human) commonly makes when editing
 * an expense-splitting app, proving `tautc` catches ALL 4 statically BEFORE
 * any test runs:
 *   1. Penny-conservation leak in `Spliit.SharesMath` -> Z3 Refuted
 *   2. Premature 30-day group purge in `Spliit.Deletion` -> Z3 Refuted
 *   3. CWE-1236 CSV formula-injection bypass in `Spliit.ExportMath` -> Z3 Refuted
 *   4. Raw `Text` passed to `<a href>` (XSS) in `Spliit.UiApp` -> `tautc check` ViewXssForbidden
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const tautc = process.env.TAUTC || "/tmp/tautc-spliit";
const stdDir = process.env.TAUT_STD || resolve(root, "../taut/std");

const cases = [
  {
    name: "1. Penny-conservation leak (drops remainder in distribute_loop)",
    file: "src/Spliit/SharesMath.tt",
    find: "  let share = if acc.count < acc.rem {\n    acc.base + 1\n  } else {\n    acc.base\n  }",
    replace: "  let share = acc.base",
    cmd: ["verify", "--ci"],
    expectPattern: /Refuted distribute_loop|FAILED Spliit\.SharesMath/,
  },
  {
    name: "2. Premature 30-day group purge (allows purging before grace period)",
    file: "src/Spliit/Deletion.tt",
    find: "  Scheduled { delete_at_ms } => now_ms >= delete_at_ms,",
    replace: "  Scheduled { delete_at_ms } => now_ms >= delete_at_ms - 1000,",
    cmd: ["verify", "--ci"],
    expectPattern: /Refuted is_eligible_for_purge|FAILED Spliit\.Deletion/,
  },
  {
    name: "3. CWE-1236 CSV formula-injection bypass (forgets `=` trigger)",
    file: "src/Spliit/ExportMath.tt",
    find: "code == 61 || code == 43",
    replace: "code == 43",
    cmd: ["verify", "--ci"],
    expectPattern: /Refuted is_csv_formula_trigger|FAILED Spliit\.ExportMath/,
  },
  {
    name: "4. DOM XSS (`Text` passed directly to `<a href>` without `Url.parse`)",
    file: "src/Spliit/UiApp.tt",
    find: 'href: Url.parse("/groups/" ++ b.group_id ++ "/expenses/export/csv")',
    replace: 'href: "/groups/" ++ b.group_id ++ "/expenses/export/csv"',
    cmd: ["check"],
    expectPattern: /ViewXssForbidden/,
  },
];

let caught = 0;
for (const c of cases) {
  const sandbox = mkdtempSync(join(tmpdir(), "spliit-safety-"));
  try {
    cpSync(join(root, "src"), join(sandbox, "src"), { recursive: true });
    // Rewrite relative path dependencies to absolute paths for sandbox
    const toml = readFileSync(join(root, "taut.toml"), "utf8").replaceAll(
      "../taut/",
      `${resolve(root, "../taut")}/`,
    );
    writeFileSync(join(sandbox, "taut.toml"), toml, "utf8");

    const targetPath = join(sandbox, c.file);
    const orig = readFileSync(targetPath, "utf8");
    if (!orig.includes(c.find)) {
      throw new Error(`Pattern not found in ${c.file} for case: ${c.name}`);
    }
    writeFileSync(targetPath, orig.replace(c.find, c.replace), "utf8");

    const t0 = performance.now();
    const res = spawnSync(tautc, ["--std-dir", stdDir, ...c.cmd, sandbox], {
      encoding: "utf8",
      timeout: 60_000,
    });
    const elapsedMs = Math.round(performance.now() - t0);
    const combined = `${res.stdout}\n${res.stderr}`;
    const ok = res.status !== 0 && c.expectPattern.test(combined);
    if (!ok) {
      console.error(`FAILED to catch mutation: ${c.name}\n${combined}`);
      process.exit(1);
    }
    caught++;
    const matchLine = combined.split("\n").find((l) => c.expectPattern.test(l))?.trim() ?? "caught";
    console.log(`[CAUGHT in ${elapsedMs}ms] ${c.name}\n   -> ${matchLine}`);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

console.log(`\nAI-Agent Safety Demo: ${caught}/${cases.length} injected bugs statically rejected by tautc before any test ran.`);
