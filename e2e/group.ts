import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const url = process.env.DATABASE_URL ?? "postgresql://spliit:spliit@127.0.0.1:5432/spliit_taut";

/** Runs SQL in the database of the app and gives the lines of the answer. */
export const sql = (text: string): string[] => execFileSync("psql", [url, "-qAtc", text], { input: "" }).toString().trim().split("\n");

/** A group of Alice and Bob with `count` expenses, one a day back from today: "Expense 1" is the newest. */
export function group(count: number): { id: string; alice: string; bob: string } {
  const id = randomUUID(), alice = `${id}-a`, bob = `${id}-b`;
  sql(`INSERT INTO "Group" (id, name, currency, "currencyCode") VALUES ('${id}', 'Long list', '$', 'USD');
    INSERT INTO "Participant" (id, name, "groupId") VALUES ('${alice}', 'Alice', '${id}'), ('${bob}', 'Bob', '${id}');
    INSERT INTO "Expense" (id, "groupId", "paidById", title, "categoryId", amount, "expenseDate", "createdAt")
      SELECT '${id}-' || n, '${id}', '${alice}', 'Expense ' || n, 0, 1000, CURRENT_DATE - n, now() - n * interval '1 day' FROM generate_series(1, ${count}) n;
    INSERT INTO "ExpensePaidFor" ("expenseId", "participantId", shares) SELECT '${id}-' || n, p, 100 FROM generate_series(1, ${count}) n, unnest(ARRAY['${alice}', '${bob}']) p;`);
  return { id, alice, bob };
}
