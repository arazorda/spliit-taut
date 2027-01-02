import { expect, test } from "@playwright/test";
import { group as rows } from "./group";

test("a message goes by itself, but not under the pointer", async ({ page }) => {
  const { id, alice } = rows(1);
  await page.addInitScript(([key, who]) => localStorage.setItem(key!, who!), [`${id}-activeUser`, alice]);
  await page.goto(`/groups/${id}/expenses`);
  await page.goto("/groups");
  await page.clock.install();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByText("Remove from recent groups").click();
  const message = page.getByRole("status");
  await expect(message).toContainText("Group has been removed");
  await message.hover();
  await page.clock.runFor(20_000);
  await expect(message).toBeVisible();
  await page.mouse.move(5, 300);
  await page.clock.runFor(3_000);
  await expect(message).toBeVisible();
  await page.clock.runFor(3_000);
  await expect(message).toBeHidden();
});
