// Saved progress: nothing may get lost, on one device or on several.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { setup, device, saved, music, sound, answer, progress, text, answered, file } from "./browser.mjs";

const env = setup({ withApi: true }), { it, start } = env;
const id = (i) => file.songs[i].i;

describe("progress on one device", { concurrency: 4 }, () => {
  const old = { songs: { [id(0)]: { box: 3, clip: "chorus", last: 5 }, [id(1)]: { unknown: true } }, log: [answer(0, true, 3), answer(1, false, 2, { mode: "quiz" })], settings: { mode: "quiz", cap: 0, region: "ua" } };
  it("progress of the first version goes on untouched", { saved: old }, async (d) => {
    const p = await d.open(env.site.url);
    assert.equal(await p.locator('input[value="quiz"]').isChecked(), true);
    await p.click("#startBtn"); await sound(p);
    await p.locator("#options button").first().click(); await answered(p);
    const s = await saved(p);
    assert.equal(s.log.length, 3);
    assert.deepEqual(s.log.slice(0, 2), old.log);
    assert.deepEqual(s.songs[id(0)], old.songs[id(0)]);
    assert.deepEqual(await p.evaluate(() => JSON.parse(localStorage.getItem("gm-trainer-backup")).log.length), 2); // the state before today's first answer
  });

  it("the mistakes drill isn't still on at the next visit", { saved: { ...progress(answer(0, false, 1)), settings: { mode: "mistakes" } } }, async (d) => {
    const p = await d.open(env.site.url);
    assert.equal(await p.locator('input[value="free"]').isChecked(), true);
    assert.match(await text(p, "#poolInfo"), /\d{3} піс/);
  });

  it("unreadable data is put aside, never overwritten", {}, async (d) => {
    const broken = '{"songs":{},"log":[{"id":1';
    await d.ctx.addInitScript((t) => { if (location.protocol === "http:" && !localStorage.getItem("gm-trainer-broken")) localStorage.setItem("gm-trainer-v1", t); }, broken);
    const p = await d.open(env.site.url);
    assert.equal(await p.evaluate(() => localStorage.getItem("gm-trainer-broken")), broken);
    await p.click("#startBtn"); await music(p);
  });

  it("two tabs keep each other's answers", {}, async (d) => {
    const a = await start(d);
    await music(a); await a.click("#yesBtn"); await answered(a); await a.click("#pauseBtn");
    const b = await start(d);
    await music(b); await b.click("#yesBtn"); await answered(b);
    await a.bringToFront(); await a.click("#yesBtn"); await music(a); await a.click("#noBtn"); await answered(a);
    assert.equal((await saved(a)).log.length, 3);
    assert.equal((await saved(b)).log.length, 3);
  });

  it("a copy can be saved, added back and the statistics cleared", { saved: progress(answer(0, true, 2), answer(1, false, 1)) }, async (d) => {
    const p = await d.open(env.site.url), said = (re) => p.waitForFunction((re) => new RegExp(re).test(document.querySelector("#toast").textContent), re);
    const load = (name, buffer) => p.locator("#importInput").setInputFiles({ name, mimeType: "application/json", buffer });
    await p.click(".head [data-open=settings]");
    const [download] = await Promise.all([p.waitForEvent("download"), p.click("#exportBtn")]);
    const copy = fs.readFileSync(await download.path());
    await load("x.json", Buffer.from('{"a":1}')); await said("не схоже");
    await load("copy.json", copy); await said("вже є");
    await p.click("#resetBtn"); await p.click("#askNo");
    assert.equal((await saved(p)).log.length, 2);
    await p.click("#resetBtn"); await p.click("#askYes");
    assert.equal((await saved(p)).log.length, 0);
  });

  it("a copy from another device is added to what is here", { saved: progress(answer(0, true, 2)) }, async (d) => {
    const p = await d.open(env.site.url);
    await p.click(".head [data-open=settings]");
    await p.locator("#importInput").setInputFiles({ name: "copy.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ ...progress(answer(0, true, 2), answer(2, false, 5)), songs: { [id(2)]: { fav: true, ft: 5 } }, settings: { goal: 100, at: Date.now() + 1e6 } })) });
    await p.waitForFunction(() => /Додав 1 відповідь/.test(document.querySelector("#toast").textContent));
    const s = await saved(p);
    assert.deepEqual([s.log.map((l) => l.id), s.songs[id(2)].fav, s.settings.goal], [[id(2), id(0)], true, 30]);
  });
});

describe("account", { concurrency: 3 }, () => {
  const signIn = async (p) => { await p.click(".head [data-open=settings]"); await p.click(".google button"); await p.waitForFunction(() => /Збережено/.test(document.querySelector("#syncText").textContent)); await p.keyboard.press("Escape"); };
  const play = async (p, right = true) => { await p.click("#startBtn"); await music(p); await p.click(right ? "#yesBtn" : "#noBtn"); await answered(p); await p.click("#endBtn"); await p.click('[data-nav="home"]'); };
  const synced = (p) => p.waitForFunction(() => !localStorage.getItem("gm-unsent"), null, { timeout: 15000 });
  const mine = (person, more) => device(env.browser, { person, api: env.api.url, ...more });
  const done = async (...devices) => { for (const d of devices) { assert.deepEqual(d.errors, []); await d.close(); } };

  test("two devices share progress, also after one was offline", async () => {
    const person = { sub: "100", name: "Марічка" }, phone = await mine(person), laptop = await mine(person);
    const a = await phone.open(env.site.url); await play(a); await signIn(a);
    const b = await laptop.open(env.site.url); await signIn(b);
    assert.equal((await saved(b)).log.length, 1);
    laptop.api = false;
    await play(b, false);
    await b.waitForFunction(() => document.body.classList.contains("unsynced"), null, { timeout: 15000 });
    await play(a); await synced(a);
    laptop.api = true;
    await b.reload(); await synced(b);
    assert.equal((await saved(b)).log.length, 3);
    await a.evaluate(() => localStorage.setItem("gm-unsent", "1")); await a.reload(); await synced(a);
    assert.deepEqual((await saved(a)).log, (await saved(b)).log);
    assert.ok((await a.evaluate(() => JSON.parse(localStorage.getItem("gm-session")).token)).startsWith("s1."), "a long session instead of Google's hour");
    await done(phone, laptop);
  });

  test("another person on the same device gets their own progress", async () => {
    const d = await mine({ sub: "200", name: "Перша" }), p = await d.open(env.site.url);
    await play(p); await signIn(p);
    await p.click(".head [data-open=settings]"); await p.click(".who-row .link"); await p.click("#askYes");
    await p.waitForFunction(() => /Увійди через Google/.test(document.querySelector("#syncText").textContent));
    assert.equal((await saved(p)).log.length, 0);
    await p.keyboard.press("Escape");
    await p.evaluate(() => { window.__person = { sub: "201", name: "Друга" }; });
    await play(p, false); await signIn(p);
    assert.deepEqual((await saved(p)).log.map((l) => l.ok), [false]);
    await done(d);
  });

  test("clearing statistics on one device clears them on the other", async () => {
    const person = { sub: "300", name: "Т" }, one = await mine(person, { saved: progress(answer(0, true, 2)) }), two = await mine(person);
    const a = await one.open(env.site.url); await signIn(a);
    const b = await two.open(env.site.url); await signIn(b);
    assert.equal((await saved(b)).log.length, 1);
    await a.click(".head [data-open=settings]"); await a.click("#resetBtn"); await a.click("#askYes"); await a.keyboard.press("Escape"); await synced(a);
    await b.evaluate(() => localStorage.setItem("gm-unsent", "1")); await b.reload(); await synced(b);
    assert.equal((await saved(b)).log.length, 0);
    await done(one, two);
  });
});
