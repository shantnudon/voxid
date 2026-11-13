import { chromium } from "playwright";
const EXE = "/Users/alchemist/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const BASE = process.env.VOXID_BASE ?? "http://127.0.0.1:8787";
const OUT = "/tmp/shots";
const b = await chromium.launch({ executablePath: EXE });
{
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.goto(BASE, { waitUntil: "networkidle" });
  await p.screenshot({ path: `${OUT}/live-onboarding.png` });
  await p.getByRole("button", { name: "Shuru karo" }).click();
  await p.waitForSelector(".shell", { timeout: 20000 });
  await p.waitForTimeout(700);
  await p.screenshot({ path: `${OUT}/live-home.png` });
  console.log("id:", await p.locator(".idvalue").innerText());
  await ctx.close();
}
{
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.goto(BASE, { waitUntil: "networkidle" });
  await p.getByRole("button", { name: "Shuru karo" }).click();
  await p.waitForSelector(".shell", { timeout: 20000 });
  await p.waitForTimeout(700);
  await p.screenshot({ path: `${OUT}/live-home-mobile.png` });
  await ctx.close();
}
await b.close();
console.log("done");
