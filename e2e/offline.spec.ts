import { expect, test, type Page } from "@playwright/test";
import { group as rows } from "./group";

const group = async (page: Page, count: number) => {
  const { id, alice } = rows(count);
  await page.addInitScript(([key, who]) => localStorage.setItem(key!, who!), [`${id}-activeUser`, alice]);
  return id;
};

// The worker takes the page over while it loads, so it sees all files on the second visit.
const visit = async (page: Page, path: string) => {
  await page.goto(path);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await page.reload();
  await page.waitForLoadState("networkidle");
};
const kept = (page: Page) =>
  page.evaluate(async () => {
    const all: Record<string, string[]> = {};
    for (const name of await caches.keys()) all[name] = (await (await caches.open(name)).keys()).map(({ url }) => new URL(url).pathname);
    return all;
  });
const isBuild = (name: string) => /^spliit-[0-9a-f]{16}$/.test(name);

test("a group that was opened before can be read without a network", async ({ page, context }) => {
  const id = await group(page, 3);
  await visit(page, `/groups/${id}/expenses`);
  await context.setOffline(true);
  await page.goto(`/groups/${id}/expenses`);
  await expect(page.getByText("Expense 2")).toBeVisible();
  // The styles are there, and the app is live.
  await expect(page.locator("header").first()).toHaveCSS("position", "fixed");
  await page.getByRole("link", { name: "Expense 2" }).first().click();
  await expect(page.getByRole("heading", { name: "Edit expense" })).toBeVisible();
  await page.goto("/groups/never-opened/expenses");
  await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
});

test("the files of the build are kept, and no answers of the server", async ({ page }) => {
  const id = await group(page, 3);
  await visit(page, `/groups/${id}/expenses`);
  await page.getByRole("tab", { name: "Balances" }).click();
  await expect(page.getByText("Suggested reimbursements")).toBeVisible();
  const all = await kept(page);
  const builds = Object.keys(all).filter(isBuild);
  expect(builds).toHaveLength(1);
  const files = all[builds[0]!]!;
  for (const name of ["app.css", "app.mjs"]) expect(files).toContain(`/_taut/build/${builds[0]!.slice(7)}/${name}`);
  expect(files).toContain(`/groups/${id}/expenses`);
  expect(Object.values(all).flat().filter((path) => path.startsWith("/_taut/rpc/") || path.includes("/export/"))).toEqual([]);
});

test("a page of a new build replaces what an older one left", async ({ page }) => {
  await visit(page, "/groups");
  await page.evaluate(async () => {
    const older = await caches.open("spliit-0123456789abcdef");
    await older.put("/_taut/build/0123456789abcdef/app.css", new Response("old"));
  });
  await page.reload();
  await expect.poll(async () => Object.keys(await kept(page)).filter(isBuild)).toHaveLength(1);
  expect(Object.keys(await kept(page))).not.toContain("spliit-0123456789abcdef");
});

test("the app can be installed", async ({ page, request }) => {
  await page.goto("/");
  const link = await page.locator('link[rel="manifest"]').getAttribute("href");
  const answer = await request.get(link!);
  expect(answer.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = await answer.json();
  expect(manifest).toMatchObject({ name: "Spliit", start_url: "/groups", display: "standalone" });
  for (const { src } of manifest.icons) expect((await request.get(src)).status(), src).toBe(200);
  const client = await page.context().newCDPSession(page);
  const { installabilityErrors } = await client.send("Page.getInstallabilityErrors");
  expect(installabilityErrors.filter(({ errorId }) => errorId !== "in-incognito")).toEqual([]);
});
