import { chromium } from "playwright";
import fs from "node:fs";

const EXE =
  "/Users/alchemist/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const BASE = "http://127.0.0.1:8787";
const OUT = "/tmp/shots";
const tag = String(Date.now()).slice(-5);
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({
  executablePath: EXE,
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
  ],
});

async function shot(page, name) {
  await page.waitForTimeout(450);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
  console.log("shot:", name);
}

// ---------- desktop ----------
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "networkidle" });
  await shot(page, "01-onboarding-desktop");

  await page.getByRole("button", { name: "Shuru karo" }).click();
  await page.waitForSelector(".shell", { timeout: 15000 });
  await page.waitForTimeout(600);
  await shot(page, "02-home-desktop");

  await page.getByRole("button", { name: "Settings" }).first().click();
  await shot(page, "03-settings-desktop");
  await ctx.close();
}

// ---------- mobile ----------
{
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  await page.goto(BASE, { waitUntil: "networkidle" });
  await shot(page, "04-onboarding-mobile");

  await page.getByRole("button", { name: "Shuru karo" }).click();
  await page.waitForSelector(".shell", { timeout: 15000 });
  await page.waitForTimeout(600);
  await shot(page, "05-home-mobile");
  await ctx.close();
}

// ---------- two peers: chat + call ----------
{
  const ctxA = await browser.newContext({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2, permissions: ["microphone"] });
  const ctxB = await browser.newContext({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2, permissions: ["microphone"] });
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();

  await a.goto(BASE, { waitUntil: "networkidle" });
  await a.getByPlaceholder("khali chhodo to random mil jayega").fill(`aisha${tag}`);
  await a.getByRole("button", { name: "Shuru karo" }).click();
  await a.waitForSelector(".shell", { timeout: 15000 });

  await b.goto(BASE, { waitUntil: "networkidle" });
  await b.getByPlaceholder("khali chhodo to random mil jayega").fill(`ravi${tag}`);
  await b.getByRole("button", { name: "Shuru karo" }).click();
  await b.waitForSelector(".shell", { timeout: 15000 });

  await a.getByPlaceholder("@id — jaise @quiet-otter").fill(`ravi${tag}`);
  await a.getByRole("button", { name: "Message" }).click();
  await a.waitForSelector(".composer", { timeout: 10000 });

  for (const line of ["Hey Ravi 👋", "Call kar sakte hain?", "Main abhi free hoon"]) {
    await a.getByPlaceholder("Message likho…").fill(line);
    await a.getByRole("button", { name: "Send" }).click();
    await a.waitForTimeout(350);
  }
  await a.waitForTimeout(800);
  await shot(a, "06-chat-sender");

  await b.waitForTimeout(700);
  await b.reload({ waitUntil: "networkidle" });
  await b.waitForSelector(".shell", { timeout: 15000 });
  await b.getByPlaceholder("@id — jaise @quiet-otter").fill(`aisha${tag}`);
  await b.getByRole("button", { name: "Message" }).click();
  await b.waitForSelector(".composer", { timeout: 10000 });
  await b.waitForTimeout(700);
  await shot(b, "07-chat-receiver");

  // call alert on B
  await a.getByRole("button", { name: "Call" }).first().click();
  await b.waitForSelector(".calloverlay", { timeout: 10000 });
  await b.waitForTimeout(500);
  await shot(b, "08-incoming-call");
  await a.waitForTimeout(500);
  await shot(a, "09-outgoing-call");

  await ctxA.close();
  await ctxB.close();
}

await browser.close();
console.log("done");
