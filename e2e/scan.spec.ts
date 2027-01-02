import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { group as rows } from "./group";

// What Chrome shows as the camera. It opens the file when the camera starts. `ffmpeg` makes it.
const folder = join(tmpdir(), `spliit-camera-${process.pid}`);
mkdirSync(folder, { recursive: true });
const film = join(folder, "camera.mjpeg");

test.use({
  viewport: { width: 390, height: 844 },
  permissions: ["camera"],
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${film}`] },
});

test("a group is added with the camera", async ({ page }) => {
  const { id, alice } = rows(1);
  await page.addInitScript(([key, who]) => localStorage.setItem(key!, who!), [`${id}-activeUser`, alice]);
  await page.goto(`/groups/${id}/expenses`);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("button", { name: "Share via QR Code" }).click();
  const saving = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download QR Code" }).click();
  const code = join(folder, "code.png");
  await (await saving).saveAs(code);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-loop", "1", "-i", code, "-t", "1", "-r", "10", "-vf", "scale=400:400,pad=640:480:120:40:gray,rotate=0.1:c=gray", "-q:v", "3", "-pix_fmt", "yuvj420p", film], { input: "" });
  expect(existsSync(film)).toBe(true);

  await page.evaluate(() => localStorage.clear());
  await page.goto("/groups");
  await page.getByRole("button", { name: "Add by URL" }).click();
  await page.getByRole("button", { name: "Scan QR" }).click();
  await page.getByRole("button", { name: "Start Camera" }).click();
  await expect(page.getByRole("link", { name: "Long list" })).toBeVisible();
  await expect(page.locator("video")).toHaveCount(0);
});

test("the camera stops with the window", async ({ page }) => {
  await page.goto("/groups");
  await page.evaluate(() => {
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (what) => ((globalThis as any).given = await ask(what));
  });
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=gray:s=640x480:d=1:r=10", "-pix_fmt", "yuvj420p", film], { input: "" });
  const state = () => page.evaluate(() => (globalThis as any).given?.getTracks()[0].readyState);
  await page.getByRole("button", { name: "Add by URL" }).click();
  await page.getByRole("button", { name: "Scan QR" }).click();
  await page.getByRole("button", { name: "Start Camera" }).click();
  await expect(page.getByRole("button", { name: "Stop Scanning" })).toBeVisible();
  expect(await state()).toBe("live");
  await page.keyboard.press("Escape");
  await expect.poll(state).toBe("ended");
});

test("no permission for the camera", async ({ page }) => {
  await page.goto("/groups");
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", "NotAllowedError"));
  });
  await page.getByRole("button", { name: "Add by URL" }).click();
  await page.getByRole("button", { name: "Scan QR" }).click();
  await page.getByRole("button", { name: "Start Camera" }).click();
  await expect(page.getByText("Camera permission denied. Please allow camera access to scan QR codes.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Camera" })).toBeVisible();
});
