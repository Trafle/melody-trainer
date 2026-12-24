// The installed app: opening without internet, moving to a new version, and from the very first version.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setup, serve, device, saved, music, text, answer, progress } from "./browser.mjs";

const env = setup(), { it } = env;
const installed = (p) => p.evaluate(() => navigator.serviceWorker.ready.then(() => new Promise((ok) => { const wait = () => (navigator.serviceWorker.controller ? ok() : setTimeout(wait, 50)); wait(); })));

test("the service worker lists the current files", () => { execFileSync("node", [fileURLToPath(new URL("../tools/stamp.mjs", import.meta.url)), "--check"], { stdio: "pipe" }); });

describe("installed app", { concurrency: 4 }, () => {
  it("opens without internet and says why there is no music", { sw: true, saved: progress(answer(0, true, 1)) }, async (d) => {
    let p = await d.open(env.site.url);
    await installed(p);
    d.youtube = false;
    await d.ctx.setOffline(true);
    await p.close();
    p = await d.open(env.site.url);
    assert.match(await text(p, "#poolInfo"), /\d+ пісень/);
    await p.click('[data-nav="songs"]'); await p.waitForSelector("#songList .song");
    await p.click('[data-nav="home"]'); await p.click("#startBtn"); await p.waitForSelector("#veil.trouble");
    assert.match(await text(p, "#veilText"), /Немає інтернету/);
  });

  // A server that can switch to the next version of the app.
  const twoVersions = async () => {
    const site = await serve(undefined, (name, body) => (site.next && name === "sw.js" ? String(body).replace(/VERSION = "/, 'VERSION = "next-') : site.next && name === "js/app.js" ? body + "\ndocument.documentElement.dataset.version = 'next';" : body));
    return site;
  };
  const isNext = (p) => p.waitForFunction(() => document.documentElement.dataset.version === "next");

  test("a new version starts by itself, but never in the middle of a game", async () => {
    const site = await twoVersions(), d = await device(env.browser, { sw: true });
    try {
      const p = await d.open(site.url);
      await installed(p);
      site.next = true;
      await p.click("#startBtn"); await music(p);
      await p.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
      await p.waitForFunction(() => /нова версія/.test(document.querySelector("#toast").textContent));
      await p.click("#yesBtn");
      await p.click("#toast button"); await isNext(p);
      assert.equal((await saved(p)).log.length, 1);
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); site.close(); }
  });

  test("a copy of the first version moves to the new app and keeps its progress", async () => {
    const OLD = {
      "index.html": `<title>old</title><p id="old">old</p><script>navigator.serviceWorker.register("sw.js")</script>`,
      "sw.js": `const CACHE = "gm-shell-v27";
        self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "index.html"]))); self.skipWaiting(); });
        self.addEventListener("activate", (e) => { self.clients.claim(); });
        self.addEventListener("fetch", (e) => { e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request))); });`,
    };
    let old = true;
    const site = await serve(undefined, (name, body) => (old && OLD[name]) || body), log = [answer(0, true, 2), answer(1, false, 1)];
    const d = await device(env.browser, { sw: true, saved: progress(...log) });
    try {
      const p = await d.ctx.newPage();
      await p.goto(site.url); await installed(p);
      old = false;
      await p.reload();
      await p.waitForSelector("#startBtn:not([disabled])");
      assert.deepEqual((await saved(p)).log, log);
      assert.deepEqual(await p.evaluate(() => caches.keys().then((k) => k.filter((x) => x.startsWith("gm-")))), []);
      assert.deepEqual(d.errors, []);
    } finally { await d.close(); site.close(); }
  });
});
