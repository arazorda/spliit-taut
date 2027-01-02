import { expect, test, type Page } from "@playwright/test";
import { group, sql } from "./group";

const cards = (page: Page) => page.getByTestId("expense-card");
const open = async (page: Page, id: string, path = "expenses") => {
  await page.addInitScript((key) => localStorage.setItem(key, "None"), `${id}-activeUser`);
  await page.goto(`/groups/${id}/${path}`);
};

test("the list loads more at its end, without gaps", async ({ page }) => {
  const { id } = group(65);
  await open(page, id);
  await expect(cards(page)).toHaveCount(20);
  await expect(async () => {
    await page.mouse.wheel(0, 20_000);
    expect(await cards(page).count()).toBe(65);
  }).toPass();
  const ids = await cards(page).evaluateAll((all) => all.map((c) => c.getAttribute("data-expense-id")));
  expect(ids).toEqual(Array.from({ length: 65 }, (_, n) => `${id}-${n + 1}`));
});

test("a search finds expenses that are not loaded", async ({ page }) => {
  const { id } = group(65);
  sql(`UPDATE "Expense" SET title = 'Čaj a KÁVA' WHERE id = '${id}-60'; UPDATE "Expense" SET notes = 'with káva' WHERE id = '${id}-61'`);
  await open(page, id);
  const search = page.getByPlaceholder(/Search/);
  await search.fill("káva");
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).first()).toContainText("Čaj a KÁVA");
  await search.fill("nothing like this");
  await expect(cards(page)).toHaveCount(0);
  await search.fill("expense");
  await expect(cards(page)).toHaveCount(20);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(search).toHaveValue("");
});

test("a short list is searched without the server", async ({ page }) => {
  const { id } = group(3);
  await open(page, id);
  await expect(cards(page)).toHaveCount(3);
  await page.waitForLoadState("networkidle");
  const asked: string[] = [];
  page.on("request", (r) => asked.push(r.url()));
  await page.getByPlaceholder(/Search/).fill("expense 2");
  await expect(cards(page)).toHaveCount(1);
  expect(asked).toEqual([]);
});

test("an expense that is found by a search opens with its values", async ({ page }) => {
  const { id } = group(65);
  await open(page, id);
  await page.getByPlaceholder(/Search/).fill("expense 64");
  await expect(cards(page)).toHaveCount(1);
  await cards(page).click();
  await expect(page.locator('input[name="title"]')).toHaveValue("Expense 64");
  await expect(page.locator('input[name="amount"]')).toHaveValue("10");
  await page.reload();
  await expect(page.locator('input[name="title"]')).toHaveValue("Expense 64");
});

test("an expense whose answer got lost is there once", async ({ page }) => {
  const { id } = group(0);
  await open(page, id, "expenses/create");
  await page.locator('input[name="title"]').fill("Ferry");
  await page.locator('input[name="amount"]').fill("12");
  await page.getByTestId("paid-by").click();
  await page.getByRole("option", { name: "Alice" }).click();
  let isLost = false;
  await page.route("**/create_expense", async (route) => {
    await route.fetch();
    isLost = true;
    await route.abort();
  }, { times: 1 });
  const create = page.getByRole("button", { name: "Create", exact: true });
  await create.click();
  await expect.poll(() => isLost).toBe(true);
  await expect(create).toBeEnabled();
  await create.click();
  await expect(cards(page)).toHaveCount(1);
  expect(sql(`SELECT COUNT(*) FROM "Expense" WHERE "groupId" = '${id}'`)).toEqual(["1"]);
});
