import { expect, test, type Page } from "@playwright/test";
import { group, sql } from "./group";

// The balances and the statistics are kept in the database. Whoever changes an expense there, the next page must show it.
const kept = (id: string) => sql(`SELECT version, balances_of = version, figures_of = version FROM taut_kept WHERE "groupId" = '${id}'`)[0];

const owed = async (page: Page, id: string) => {
  await page.goto(`/groups/${id}/balances`);
  await expect(page.getByText(/ owes /).first()).toBeVisible();
  return /owes[^$]*(\$[\d,.]+)/.exec(await page.locator("body").innerText())?.[1];
};

test("the balances follow every change to the expenses", async ({ page }) => {
  const { id, alice, bob } = group(3);
  expect(await owed(page, id)).toBe("$15.00");
  expect(kept(id)).toMatch(/\|t\|/);
  const steps: [string, string][] = [
    [`UPDATE "Expense" SET amount = 3000 WHERE id = '${id}-1'`, "$25.00"],
    [`UPDATE "Expense" SET "splitMode" = 'BY_SHARES' WHERE id = '${id}-1'; UPDATE "ExpensePaidFor" SET shares = 200 WHERE "expenseId" = '${id}-1' AND "participantId" = '${bob}'`, "$30.00"],
    [`DELETE FROM "ExpensePaidFor" WHERE "expenseId" = '${id}-1' AND "participantId" = '${alice}'`, "$40.00"],
    [`INSERT INTO "ExpensePaidFor" ("expenseId", "participantId", shares) VALUES ('${id}-1', '${alice}', 200)`, "$25.00"],
    [`DELETE FROM "Expense" WHERE id = '${id}-1'`, "$10.00"],
    [`INSERT INTO "Expense" (id, "groupId", "paidById", title, "categoryId", amount, "expenseDate") VALUES ('${id}-9', '${id}', '${bob}', 'Nine', 0, 500, CURRENT_DATE); INSERT INTO "ExpensePaidFor" ("expenseId", "participantId", shares) VALUES ('${id}-9', '${alice}', 100)`, "$5.00"],
  ];
  for (const [change, amount] of steps) {
    sql(change);
    expect(kept(id)).toMatch(/\|f\|/);
    expect(await owed(page, id)).toBe(amount);
    expect(kept(id)).toMatch(/\|t\|/);
  }
});

test("an expense that moves to another group changes both", async ({ page }) => {
  const one = group(2), two = group(1);
  await owed(page, one.id);
  await owed(page, two.id);
  sql(`UPDATE "Expense" SET "groupId" = '${two.id}' WHERE id = '${one.id}-2'`);
  expect(kept(one.id)).toMatch(/\|f\|/);
  expect(kept(two.id)).toMatch(/\|f\|/);
  expect(await owed(page, one.id)).toBe("$5.00");
});

test("a large group keeps its statistics, and the list of groups its balance", async ({ page }) => {
  const { id, alice } = group(25);
  await page.addInitScript(
    ([group, who]) => {
      localStorage.setItem("recentGroups", JSON.stringify([{ id: group, name: "Long list" }]));
      localStorage.setItem(`${group}-activeUser`, who!);
    },
    [id, alice],
  );
  const total = async (text: string) => {
    await page.goto(`/groups/${id}/stats`);
    await expect(page.getByText(text).first()).toBeVisible();
    expect(kept(id)).toMatch(/\|t\|t$/);
    await page.reload();
    await expect(page.getByText(text).first()).toBeVisible();
  };
  await total("$250.00");
  await page.goto("/groups");
  await expect(page.getByText("$125.00")).toBeVisible();
  sql(`UPDATE "Expense" SET amount = 2000 WHERE id = '${id}-25'`);
  await page.reload();
  await expect(page.getByText("$130.00")).toBeVisible();
  await total("$260.00");
  // What another version of the app kept, and this one cannot read, is made again.
  sql(`UPDATE taut_kept SET balances = '[{"who":1}]', figures = 'nonsense' WHERE "groupId" = '${id}'`);
  await total("$260.00");
  await page.goto("/groups");
  await expect(page.getByText("$130.00")).toBeVisible();
  sql(`DELETE FROM "Group" WHERE id = '${id}'`);
  expect(kept(id)).toBe("");
});
