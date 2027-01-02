import { expect, test } from "@playwright/test";
import { group as rows } from "./group";

test("the next expense starts with the saved way to split", async ({ page }) => {
  const { id, alice, bob } = rows(1);
  await page.addInitScript(([key, who]) => localStorage.setItem(key!, who!), [`${id}-activeUser`, alice]);
  await page.goto(`/groups/${id}/expenses/create`);
  await page.getByLabel("Expense title").fill("Dinner");
  await page.locator('input[name="amount"], #amount').first().fill("10");
  await page.getByRole("button", { name: "Advanced splitting options" }).click();
  await page.getByRole("combobox", { name: "Split mode" }).click();
  await page.getByRole("option", { name: "Unevenly – By percentage" }).click();
  const share = (name: string) => page.getByRole("textbox", { name, exact: true });
  await share("Alice").fill("70");
  await share("Bob").fill("30");
  await page.getByLabel("Save as default splitting options").click();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("Dinner")).toBeVisible();
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), `${id}-defaultSplittingOptions`)).toEqual({
    splitMode: "BY_PERCENTAGE",
    paidFor: [{ participant: alice, shares: 7000 }, { participant: bob, shares: 3000 }],
  });
  for (const again of [() => page.getByRole("link", { name: "Create expense" }).click(), () => page.reload()]) {
    await again();
    await expect(share("Alice")).toHaveValue("70");
    await expect(share("Bob")).toHaveValue("30");
  }
});
