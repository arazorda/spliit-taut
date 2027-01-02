import { expect, test, type Page } from "@playwright/test";
import { group } from "./group";

// A service worker hides requests from `page.route`.
test.use({ serviceWorkers: "block" });

// More expenses than one part of the list holds, so the figures come from the server.
const open = async (page: Page, count: number) => {
  const { id, alice } = group(count);
  await page.addInitScript(([key, who]) => localStorage.setItem(key!, who!), [`${id}-activeUser`, alice]);
  await page.goto(`/groups/${id}/stats`);
  return id;
};
const pick = async (page: Page, name: string) => {
  await page.getByRole("combobox", { name: "Period" }).click();
  await page.getByRole("option", { name }).click();
};
const card = (page: Page, title: string) => page.getByRole("heading", { name: title, exact: true }).locator("../..");

test("the figures of a long group, and of a part of it", async ({ page }) => {
  await open(page, 50);
  await expect(card(page, "Totals")).toContainText("Total group spendings$500.00Your total spendings$500.00Your total share$250.00");
  await pick(page, "Last 30 days");
  // "Expense 1" is of yesterday, so today and 29 days back hold 29 of them.
  await expect(card(page, "Summary")).toContainText("Expenses29");
  await expect(card(page, "Totals")).toContainText("$290.00");
});

test("the answer for a period that is no longer chosen is dropped", async ({ page }) => {
  await open(page, 50);
  let first = true;
  await page.route("**/*", async (route) => {
    if (route.request().method() === "POST" && first) {
      first = false;
      await new Promise((done) => setTimeout(done, 600));
    }
    await route.continue();
  });
  await pick(page, "Last 30 days");
  await pick(page, "All time");
  await page.waitForTimeout(900);
  await expect(card(page, "Summary")).toContainText("Expenses50");
});

test("a failed request can be tried again", async ({ page }) => {
  await open(page, 50);
  await page.route("**/*", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await pick(page, "Last 30 days");
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: /Show expenses for General/ }).click();
  const dialog = page.getByRole("dialog");
  await page.unroute("**/*");
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect(dialog.getByRole("link")).toHaveCount(29);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(card(page, "Summary")).toContainText("Expenses29");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a short group needs no server for another period", async ({ page }) => {
  const posts: string[] = [];
  await open(page, 5);
  await expect(card(page, "Summary")).toContainText("Expenses5");
  page.on("request", (r) => r.method() === "POST" && posts.push(r.url()));
  await pick(page, "Last 30 days");
  await page.getByRole("button", { name: /Show expenses for General/ }).click();
  await expect(page.getByRole("dialog").getByRole("link")).toHaveCount(5);
  expect(posts).toEqual([]);
});

test("an expense of the dialog opens", async ({ page }) => {
  const id = await open(page, 50);
  await page.getByRole("button", { name: /Show expenses for General/ }).click();
  await page.getByRole("dialog").getByRole("link", { name: /Expense 50/ }).click();
  await expect(page).toHaveURL(`/groups/${id}/expenses/${id}-50/edit`);
  await expect(page.getByLabel("Expense title")).toHaveValue("Expense 50");
});
