import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import { group as rows } from "./group";

const open = async (page: Page, tab = "expenses") => {
  const { id, alice } = rows(3);
  await page.addInitScript(([key, who]) => localStorage.setItem(key!, who!), [`${id}-activeUser`, alice]);
  await page.goto(`/groups/${id}/${tab}`);
  return id;
};
const errors = (page: Page) => {
  const all: string[] = [];
  page.on("pageerror", (error) => all.push(error.message));
  return all;
};
const root = (page: Page) => page.locator("html");

test("another language stays for the next visit", async ({ page }) => {
  const wrong = errors(page);
  await open(page);
  await expect(root(page)).toHaveAttribute("lang", "en-US");
  await page.getByPlaceholder("Search for an expense…").fill("Expense");
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("menuitem", { name: "Deutsch" }).click();
  await expect(page.getByRole("tab", { name: "Salden" })).toBeVisible();
  await expect(root(page)).toHaveAttribute("lang", "de-DE");
  await expect(page.locator("main input").first()).toHaveValue("Expense");
  await expect(page.getByText("10,00 $").first()).toBeVisible();
  await page.reload();
  await expect(root(page)).toHaveAttribute("lang", "de-DE");
  await expect(page.getByRole("button", { name: "Deutsch" })).toBeVisible();
  await page.getByRole("button", { name: "Deutsch" }).click();
  await page.getByRole("menuitem", { name: "English" }).click();
  await expect(page.getByRole("tab", { name: "Balances" })).toBeVisible();
  expect(wrong).toEqual([]);
});

for (const [asked, lang, dir, words] of [["de-AT,de;q=0.9", "de-DE", "ltr", "Ausgaben"], ["he", "he", "rtl", "הוצאות"], ["xx", "en-US", "ltr", "Expenses"]] as const) {
  test(`a browser that asks for ${asked}`, async ({ browser }) => {
    const context = await browser.newContext({ locale: asked.split(",")[0], extraHTTPHeaders: { "accept-language": asked } });
    const page = await context.newPage();
    const wrong = errors(page);
    const id = rows(3).id;
    const html = await (await context.request.get(`/groups/${id}/expenses`)).text();
    expect(html).toContain(`<html lang="${lang}" dir="${dir}"`);
    expect(html).toContain(words);
    await page.goto(`/groups/${id}/stats`);
    await expect(root(page)).toHaveAttribute("dir", dir);
    expect(wrong).toEqual([]);
    await context.close();
  });
}

test("every language shows every page", async ({ page, request }) => {
  const wrong = errors(page);
  const id = await open(page);
  await page.getByRole("button", { name: "English" }).click();
  const codes = await page.getByRole("menuitem").evaluateAll((items) => items.map((item) => item.getAttribute("lang")!));
  expect(codes).toHaveLength(28);
  await Promise.all(codes.map(async (code) => {
    for (const path of ["/", "/groups", "/groups/create", ...["expenses", "balances", "stats", "activity", "information", "edit", "expenses/create"].map((tab) => `/groups/${id}/${tab}`)]) {
      const answer = await request.get(path, { headers: { cookie: `NEXT_LOCALE=${code}` } });
      expect(answer.status(), `${code} ${path}`).toBe(200);
      const html = await answer.text();
      expect(html, `${code} ${path}`).toContain(`<html lang="${code}"`);
      // A mark that nothing was put in for.
      expect(html.slice(0, html.indexOf('id="taut-flags"')).match(/\{\w+[},]|, plural|, select/g), `${code} ${path}`).toBeNull();
    }
  }));
  expect(wrong).toEqual([]);
});

test("the theme is there before the page is drawn, and stays", async ({ page }) => {
  await open(page);
  await expect(root(page)).toHaveClass(/light/);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await page.getByRole("menuitem", { name: "Dark" }).click();
  await expect(root(page)).toHaveClass("dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(12, 10, 9)");
  await page.route("**/app.mjs", (route) => route.abort());
  await page.reload();
  await expect(root(page)).toHaveClass("dark");
});

test("a system in the dark is followed", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await open(page);
  await expect(root(page)).toHaveClass("dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root(page)).toHaveClass("light");
});

test("the keys move in a menu and close it", async ({ page }) => {
  await open(page);
  const button = page.getByRole("button", { name: "Toggle theme" });
  await button.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Light" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "System" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(button).toBeFocused();
});

test("the address of a group is copied, and is in the code", async ({ page, context, baseURL }, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const id = await open(page);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const link = `${baseURL}/groups/${id}/expenses?ref=share`;
  await expect(page.getByRole("textbox", { name: "Copy link" })).toHaveValue(link);
  await expect(page.getByRole("textbox", { name: "Copy link" })).toBeFocused();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe(link);
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  await page.getByRole("button", { name: "Share via QR Code" }).click();
  const saving = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download QR Code" }).click();
  const saved = await saving;
  expect(saved.suggestedFilename()).toBe("Long list-qr-code.png");
  const file = info.outputPath("code.png");
  await saved.saveAs(file);
  // `zbarimg` comes with the package "zbar-tools".
  expect(execFileSync("zbarimg", ["-q", "--raw", file]).toString().trim()).toBe(link);
});
