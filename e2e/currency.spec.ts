import { expect, test, type Page } from "@playwright/test";
import { group, sql } from "./group";

type Rate = { date?: string; rate: number } | "none" | "broken";

// What the service of the rates answers, by the currency that is asked for.
const answer = async (page: Page, rates: Record<string, Rate>, asked: string[] = []) => {
  await page.route("https://api.frankfurter.dev/**", (route) => {
    const at = new URL(route.request().url()).searchParams;
    const base = at.get("base")!, rate = rates[base] ?? "broken";
    asked.push(base);
    if (rate === "broken") return route.abort();
    const rows = rate === "none" ? [] : [{ date: rate.date ?? at.get("date"), base, quote: at.get("quotes"), rate: rate.rate, added: { later: true } }];
    return route.fulfill({ json: rows });
  });
  return asked;
};
const open = async (page: Page, path = "/expenses/create") => {
  const made = group(1);
  await page.addInitScript(([key, who]) => localStorage.setItem(key!, who!), [`${made.id}-activeUser`, made.alice]);
  await page.goto(`/groups/${made.id}${path}`);
  return made;
};
const choose = async (page: Page, code: string) => {
  await page.getByLabel("Currency of expense").click();
  await page.getByRole("option", { name: `(${code})` }).click();
};
const amount = (page: Page) => page.locator('input[name="amount"]');
const paid = (page: Page) => page.locator('input[name="originalAmount"]');

test("without a rate, one can be typed", async ({ page }) => {
  await answer(page, {});
  const { id } = await open(page);
  await choose(page, "EUR");
  await expect(page.getByText("Oops, we could not get the most recent rates. Enter a custom rate below.")).toBeVisible();
  await paid(page).fill("10");
  await expect(amount(page)).toHaveValue("0");
  await page.getByRole("button", { name: "Use custom rate" }).click();
  await page.getByLabel("Exchange rate").fill("0");
  await page.getByLabel("Expense title").fill("Train");
  await amount(page).fill("12");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("alert")).toHaveText("The rate must be strictly greater than zero.");
  await page.getByLabel("Exchange rate").fill("1.005");
  // Exactly half a cent goes up.
  await paid(page).fill("1");
  await expect(amount(page)).toHaveValue("1.01");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByTestId("expense-card").first()).toContainText("$1.01€1.00");
  expect(sql(`SELECT "originalAmount", "originalCurrency", trim_scale("conversionRate") FROM "Expense" WHERE "groupId" = '${id}' AND title = 'Train'`)).toEqual(["100|EUR|1.005"]);
});

test("another currency brings its own rate and decimals", async ({ page }) => {
  const asked = await answer(page, { EUR: { rate: 1.25 }, JPY: { date: "2026-01-02", rate: 0.0064 }, GBP: "none" });
  await open(page);
  await choose(page, "EUR");
  await paid(page).fill("80.50");
  await expect(amount(page)).toHaveValue("100.63");
  await choose(page, "JPY");
  await expect(page.getByText("Rates from date: 2026-01-02 Using rate: JPY")).toBeVisible();
  await expect(paid(page)).toHaveValue("80");
  await expect(amount(page)).toHaveValue("0.51");
  await choose(page, "GBP");
  await expect(page.getByText("Frankfurter does not have the rate for this currency at this day")).toBeVisible();
  // The rate of euros is asked for again, and no answer for another currency is mixed in.
  await choose(page, "EUR");
  await expect(amount(page)).toHaveValue("100");
  expect(asked).toEqual(["EUR", "JPY", "GBP", "EUR"]);
  await choose(page, "USD");
  await expect(paid(page)).toHaveCount(0);
  await expect(amount(page)).toHaveValue("100");
});

test("an expense that is there keeps its amounts until they are changed", async ({ page }) => {
  const asked = await answer(page, { EUR: { rate: 2 } });
  const { id } = await open(page, "/expenses");
  sql(`UPDATE "Expense" SET "originalAmount" = 777, "originalCurrency" = 'EUR', "conversionRate" = 1.3 WHERE "groupId" = '${id}'`);
  await page.goto(`/groups/${id}/expenses/${id}-1/edit`);
  await expect(paid(page)).toHaveValue("7.77");
  await expect(amount(page)).toHaveValue("10");
  await page.getByLabel("Expense title").fill("Other name");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("expense-card")).toContainText("Other name");
  expect(sql(`SELECT amount, "originalAmount", "originalCurrency", trim_scale("conversionRate") FROM "Expense" WHERE "groupId" = '${id}'`)).toEqual(["1000|777|EUR|1.3"]);
  expect(asked).toEqual([]);
  await page.getByRole("link", { name: "Other name" }).click();
  await page.getByRole("button", { name: "Use rates from Frankfurter" }).click();
  await expect(amount(page)).toHaveValue("15.54");
  // Back in the currency of the group, nothing is left of the other.
  await choose(page, "USD");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("expense-card")).toContainText("$15.54");
  expect(sql(`SELECT amount, "originalAmount", "originalCurrency", "conversionRate" FROM "Expense" WHERE "groupId" = '${id}'`)).toEqual(["1554|||"]);
});
