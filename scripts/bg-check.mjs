import { chromium } from "playwright";
const EXE = "/Users/alchemist/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const BASE = "http://127.0.0.1:8787";
const tag = String(Date.now()).slice(-5);
const br = await chromium.launch({
  executablePath: EXE,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const ctxA = await br.newContext({ viewport: { width: 430, height: 900 }, permissions: ["microphone"] });
const ctxB = await br.newContext({ viewport: { width: 430, height: 900 }, permissions: ["microphone"] });
const a = await ctxA.newPage();
const b = await ctxB.newPage();
a.on("pageerror", e => console.log("A PAGEERROR", e.message));
b.on("pageerror", e => console.log("B PAGEERROR", e.message));

for (const [p, id] of [[a, "bg" + tag + "a"], [b, "bg" + tag + "b"]]) {
  await p.goto(BASE, { waitUntil: "networkidle" });
  await p.getByPlaceholder("khali chhodo to random mil jayega").fill(id);
  await p.getByRole("button", { name: "Shuru karo" }).click();
  await p.waitForSelector(".shell", { timeout: 20000 });
}

// A calls B, B accepts
await a.getByPlaceholder("@id — jaise @quiet-otter").fill("bg" + tag + "b");
await a.getByRole("button", { name: "Call" }).click();
await b.waitForSelector(".calloverlay", { timeout: 15000 });
await b.getByRole("button", { name: "Accept" }).click();
await a.waitForSelector(".calltimer", { timeout: 20000 });
console.log("✅ call connected, timer running");

// simulate background blip: force a disconnected-looking state is not possible;
// instead verify wake lock + media session wiring did not throw and audio is live.
const info = await a.evaluate(() => ({
  wake: "wakeLock" in navigator,
  media: "mediaSession" in navigator,
  audioEl: !!document.querySelector("audio")?.srcObject,
  hidden: document.visibilityState,
}));
console.log("capabilities:", info);

// --- realistic background test: hide A behind another tab for 25s ---
const other = await ctxA.newPage();
await other.goto("about:blank");
await other.bringToFront();
await other.waitForTimeout(500);
console.log("A visibility while backgrounded:", await a.evaluate(() => document.visibilityState));

await other.waitForTimeout(25_000);
await a.bringToFront();
await a.waitForTimeout(800);
const survived = await a.locator(".calloverlay").count();
const timerText = survived ? await a.locator(".calltimer").innerText() : "-";
console.log(survived ? `✅ call survived 25s in background at ${timerText}` : "❌ call dropped in background");
await a.screenshot({ path: "/tmp/shots/after-background.png" });

// hang up before touching settings
if (survived) {
  await a.getByRole("button", { name: "End call" }).click();
  await a.waitForTimeout(600);
}

// battery saver toggle
await a.getByLabel("Settings").click();
await a.waitForTimeout(400);
await a.getByRole("switch", { name: "Battery saver" }).click();
const cls = await a.evaluate(() => document.body.className);
console.log("body classes after toggle:", cls);
await a.screenshot({ path: "/tmp/shots/settings-perf.png" });
console.log("localStorage:", await a.evaluate(() => localStorage.getItem("voxid:battery-saver")));

await a.reload({ waitUntil: "networkidle" });
await a.waitForSelector(".shell", { timeout: 20000 });
console.log("after reload body classes:", await a.evaluate(() => document.body.className));

await br.close();
