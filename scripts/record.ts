// Records a real, silent run of the app (headless Chrome against the local stack) with English captions.
import { mkdirSync, renameSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import { startStack } from "../stack/stack.ts";

const out = new URL("../demo/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const stack = await startStack(Number(process.env.PORT ?? 8793));
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", args: ["--mute-audio"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: out, size: { width: 1280, height: 720 } } });
const page: Page = await ctx.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const t0 = Date.now();

const caption = async (text: string, hold = 3500) => {
  await page.evaluate((t) => {
    let c = document.getElementById("cap");
    if (!c) {
      c = document.body.appendChild(Object.assign(document.createElement("div"), { id: "cap" }));
      c.style.cssText = "position:fixed;left:50%;bottom:14px;transform:translateX(-50%);width:max-content;max-width:92%;background:#000e;color:#fff;font:600 19px/1.4 system-ui;padding:10px 18px;border-radius:10px;z-index:99;text-align:center;border:1px solid #f0b90b";
    }
    c.textContent = t;
  }, text);
  console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${text}`);
  await page.waitForTimeout(hold);
};
const until = (sel: string, text: string | RegExp) => page.locator(sel).filter({ hasText: text }).waitFor({ timeout: 180_000 });
const shot = (name: string) => page.screenshot({ path: `${out}${name}.png` });
const tab = (name: string) => page.click(`nav button[data-tab="${name}"]`);

let ok = false;
try {
  await page.goto(stack.cfg.base);
  await page.waitForSelector("body[data-ready]");
  await caption("Doorstub: pay privately, your payment receipt is your ticket.", 4000);
  await caption("Everything here is a test: local fork of BSC testnet, self-deployed Privacy Pools v2, mock ASP, no real money.", 5000);
  await caption("The host issues three seats. Each seat is a private v2 payment request.", 2500);
  await page.click("#ev-create");
  await until("#ev-status", "seats issued");
  await caption("Invites are sent one person at a time. The host needs no gas and no registration.", 4000);
  await page.click('#ev-list button[data-seat="2"]');
  const invite = await page.evaluate(() => document.body.dataset.invite!);
  await tab("guest");
  await page.fill("#g-invite", invite);
  await caption("The guest opens the invite for seat 2, and tops up a shielded balance first.", 2500);
  await page.click("#g-topup");
  await until("#g-status", /Shielded balance ready|Failed/);
  await caption("Deposit done and screened (mock ASP). Now pay 0.01 out of 0.05: the change stays shielded.", 3500);
  await page.click("#g-pay");
  await until("#g-status", /Paid privately|Failed/);
  await caption("A zero-knowledge proof was built in the browser and a relayer submitted it. This receipt is the ticket.", 4500);
  await shot("ticket");
  const ticket = await page.inputValue("#g-ticket");
  await page.click("#g-chain");
  await until("#g-public", "sender");
  await page.locator("#g-public").scrollIntoViewIfNeeded();
  await caption("What the public sees: the relayer as sender. No guest, no host, no amount.", 5500);
  await shot("public-view");
  await tab("door");
  await page.fill("#d-ticket", JSON.stringify({ ...JSON.parse(ticket), value: "20000000000000000" }));
  await caption("At the door. First a doctored receipt: someone edited the amount.", 2500);
  await page.click("#d-check");
  await until("#d-verdict", "REJECT");
  await caption("Rejected. Screenshots can be edited; on-chain commitments cannot.", 3500);
  const fake = { ...JSON.parse(ticket), label: "12345" };
  await page.fill("#d-ticket", JSON.stringify(fake));
  await page.click("#d-check");
  await caption("A rewritten receipt with a made-up label is rejected too.", 3500);
  await page.fill("#d-ticket", ticket);
  await page.click("#d-check");
  await until("#d-verdict", "ADMIT");
  await caption("The real receipt passes six checks, read-only: no key, no wallet, no gas.", 4500);
  await shot("admit");
  await page.click("#d-check");
  await until("#d-verdict", "REJECT");
  await caption("Scan the same ticket again: already used.", 3500);
  await tab("host");
  await page.click("#ev-refresh");
  await until("#ev-status", /seats paid|Failed/);
  await caption("The host's books reconcile by themselves: the v2 request tag finds the payment for seat 2.", 4500);
  await shot("host-paid");
  await page.click("#ev-cash");
  await until("#ev-status", /Withdrew|Failed/);
  await caption("The host withdraws. That step is public, but it does not point to the guest.", 4500);
  await caption("Limits: tickets are bearer copies (first scan wins), and a demo pool gives no real anonymity.", 5000);
  await caption("Doorstub. Built on the Privacy Pools v2 SDK. AI-assisted hackathon build.", 4000);
  ok = !(await page.locator(".status").allTextContents()).some((t) => t.startsWith("Failed"));
} finally {
  await shot("last");
  const video = page.video();
  await ctx.close();
  if (video) renameSync(await video.path(), `${out}doorstub-demo.webm`);
  // Static sample mode: serve the built page without a backend.
  await browser.close();
  await stack.stop();
  console.log(errors.length ? `browser errors:\n${errors.join("\n").slice(0, 3000)}` : "no browser errors");
  console.log(`record ${ok ? "ok" : "FAILED"}, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
process.exit(ok ? 0 : 1);
