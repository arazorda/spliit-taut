import { expect, test } from "@playwright/test";
import { group as rows, sql } from "./group";

// The app must run with ENABLE_GROUP_DELETION=true and this CRON_SECRET.
const secret = process.env.CRON_SECRET ?? "test-secret";

// The cleanup takes every group that is due, so two tests must not run it at once.
test.describe.configure({ mode: "default" });

test("a group is deleted, restored, deleted again and removed for good", async ({ page, request }) => {
  const { id, alice } = rows(2);
  await page.addInitScript(([key, who]) => localStorage.setItem(key!, who!), [`${id}-activeUser`, alice]);
  const purge = async () => (await request.get("/api/cron/purge-deleted-groups", { headers: { authorization: `Bearer ${secret}` } })).json();
  const plan = async () => {
    await page.goto(`/groups/${id}/edit`);
    await page.getByRole("button", { name: "Delete group" }).click();
    const sure = page.locator("form").filter({ hasText: "Do you really want" });
    await sure.getByPlaceholder("Group name (Long list)").fill("Long lis");
    await expect(sure.getByRole("button", { name: "Delete group" })).toBeDisabled();
    await sure.getByPlaceholder("Group name (Long list)").fill("Long list");
    await sure.getByRole("button", { name: "Delete group" }).click();
    await expect(page).toHaveURL(new RegExp(`/groups/${id}(/expenses)?$`));
    const day = new Date(Date.now() + 30 * 86_400_000).toLocaleString("en-US", { dateStyle: "long" });
    await expect(page.getByText(`permanently deleted on ${day}`)).toBeVisible();
  };
  await plan();
  await page.getByRole("tab", { name: "Settings" }).click();
  await expect(page.getByRole("button", { name: "Save" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete group" })).toHaveCount(0);
  await page.getByRole("button", { name: "Restore group" }).click();
  await expect(page.getByText("Group scheduled for deletion")).toBeHidden();
  await page.getByRole("tab", { name: "Activity" }).click();
  await expect(page.getByText("scheduled for deletion")).toBeVisible();
  await expect(page.getByText("restored")).toBeVisible();

  await plan();
  expect((await purge()).purgedGroupIds).not.toContain(id);
  sql(`UPDATE "Group" SET "deleteAt" = now() AT TIME ZONE 'utc' - interval '1 minute' WHERE id = '${id}'`);
  await page.getByRole("button", { name: "Restore group" }).click();
  await expect(page.getByRole("status")).toContainText("Could not restore the group");
  await page.reload();
  await expect(page.getByText("It can no longer be restored")).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore group" })).toHaveCount(0);
  expect((await purge()).purgedGroupIds).toContain(id);
  expect(sql(`SELECT (SELECT count(*) FROM "Expense" WHERE "groupId" = '${id}') + (SELECT count(*) FROM "Participant" WHERE "groupId" = '${id}')`)).toEqual(["0"]);
  expect((await page.reload())!.status()).toBe(404);
  await expect(page.getByRole("status")).toContainText("This group does not exist");
});

test("a group with files of the original is not removed", async ({ request }) => {
  const { id } = rows(1);
  sql(`INSERT INTO "ExpenseDocument" (id, url, "expenseId", height, width) VALUES ('${id}', 'https://files.example/a.png', '${id}-1', 1, 1);
    UPDATE "Group" SET "deleteAt" = now() AT TIME ZONE 'utc' - interval '1 minute' WHERE id = '${id}'`);
  const answer = await request.get("/api/cron/purge-deleted-groups", { headers: { authorization: `Bearer ${secret}` } });
  expect(answer.status()).toBe(500);
  expect((await answer.json()).failedGroupIds).toContain(id);
  sql(`DELETE FROM "ExpenseDocument" WHERE id = '${id}'; DELETE FROM "Group" WHERE id = '${id}'`);
});

test("only the one who knows the secret can remove groups", async ({ request }) => {
  for (const authorization of ["", "Bearer", `Bearer ${secret}x`, secret]) {
    expect((await request.get("/api/cron/purge-deleted-groups", { headers: { authorization } })).status()).toBe(401);
  }
});

test("a name that changed in the meantime deletes nothing", async ({ page }) => {
  const { id, alice } = rows(1);
  await page.addInitScript(([key, who]) => localStorage.setItem(key!, who!), [`${id}-activeUser`, alice]);
  await page.goto(`/groups/${id}/edit`);
  await page.getByRole("button", { name: "Delete group" }).click();
  await page.getByPlaceholder("Group name (Long list)").fill("Long list");
  sql(`UPDATE "Group" SET name = 'Other' WHERE id = '${id}'`);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText("Could not delete the group");
  expect(sql(`SELECT "deleteAt" IS NULL FROM "Group" WHERE id = '${id}'`)).toEqual(["t"]);
});
