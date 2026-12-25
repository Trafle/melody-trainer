// The game in a real browser: answering, going on, sprint, parts of a song, listening, keyboard.
import { describe } from "node:test";
import assert from "node:assert/strict";
import { setup, saved, heard, music, calm, sound, silence, answer, progress, text, title, answered, playing, file } from "./browser.mjs";

const env = setup(), { it, start } = env;

describe("game", { concurrency: 4 }, () => {
  it("a right answer is saved with its time, and the next song starts by itself without loading", {}, async (d) => {
    const p = await start(d);
    assert.equal(await p.locator("#yesBtn").isDisabled(), true);
    await music(p);
    const [[vid, at]] = await playing(p), row = file.songs.find((r) => r.k?.[0] === vid || r.o === vid);
    if (row.k) assert.ok(vid === row.k[0] && at >= Math.floor(row.k[1][0]) && at <= row.k[1][0] + 2, "plays the backing track from its chorus");
    else assert.ok(at * 1000 < row.v || row.b.some(([from, to]) => at * 1000 >= from - 1000 && at * 1000 < to), "plays a part of the original without singing");
    await p.waitForTimeout(700);
    await p.click("#yesBtn");
    await answered(p);
    assert.equal(await title(p), row.t);
    const { log } = await saved(p);
    assert.equal(log.length, 1);
    assert.ok(log[0].ok && log[0].id === row.i && log[0].ms >= 600 && log[0].ms < 2500, JSON.stringify(log));
    await p.waitForFunction(() => window.__yt.players[1]?.muted && window.__yt.players[1].state === 2); // the next one waits, paused
    await p.click("#yesBtn");
    const t = Date.now();
    await heard(p);
    assert.ok(Date.now() - t < 200, "started from the second player");
    await calm(p); await p.click("#yesBtn"); await answered(p);
    await music(p); // nobody tapped "Далі"
  });

  it("a wrong tap is fixed right away or during the next song, and the total stays right", {}, async (d) => {
    const p = await start(d);
    await music(p);
    await p.click("#noBtn"); await answered(p);
    assert.match(await text(p, "#verdict"), /Не вгадано/);
    await p.click("#noBtn"); // "Таки знаю"
    assert.match(await text(p, "#verdict"), /Вгадано/);
    assert.equal(await text(p, "#tally"), "1 з 1");
    await calm(p); await p.click("#yesBtn"); await music(p);
    await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn"); await music(p);
    await p.click("#last");
    const s = await saved(p);
    assert.deepEqual(s.log.map((l) => l.ok), [true, false]);
    assert.equal(Object.keys(s.del).length, 2);
    assert.equal(await text(p, "#tally"), "1 з 2");
    await calm(p); await p.click("#yesBtn"); await answered(p); // the game goes on
  });

  it("a double tap counts once, also when the next song has already started under it", {}, async (d) => {
    const p = await start(d), twice = (sel) => p.evaluate((sel) => { const b = document.querySelector(sel); b.click(); setTimeout(() => b.click(), 150); }, sel);
    await music(p);
    await p.waitForFunction(() => window.__yt.players[1]?.state === 2);
    await twice("#noBtn"); await answered(p); // the same button says "Таки знаю" now
    assert.match(await text(p, "#verdict"), /Не вгадано/);
    await twice("#yesBtn"); await music(p); // and "Далі" has become "Знаю!"
    assert.deepEqual((await saved(p)).log.map((l) => l.ok), [false]);
  });

  it("four options: a wrong choice shows the right one, keys 1–4 work", { width: 1366, height: 768 }, async (d) => {
    const p = await start(d, "4 варіанти");
    await music(p);
    const vid = (await playing(p))[0][0], id = String(file.songs.find((r) => r.k?.[0] === vid || r.o === vid).i);
    const ids = await p.locator("#options button").evaluateAll((b) => b.map((x) => x.dataset.id));
    assert.equal(ids.length, 4);
    assert.ok(ids.includes(id));
    await p.keyboard.press(String(ids.findIndex((x) => x !== id) + 1));
    await answered(p);
    assert.equal(await p.locator("#options .right").getAttribute("data-id"), id);
    assert.equal(await p.locator("#options .wrong").count(), 1);
    assert.equal((await saved(p)).log[0].ok, false);
  });

  for (const cap of [-1, 3]) it(`sprint stops by itself after 60 seconds of music${cap > 0 ? ", also when a clip is short" : ""}`, { saved: { ...progress(), settings: { cap } } }, async (d) => {
    const p = await d.ctx.newPage();
    await p.clock.install();
    await p.goto(env.site.url);
    await p.waitForFunction(() => /\d/.test(document.querySelector("#poolInfo").textContent));
    await p.click('.mode:has-text("Спринт")'); await p.click("#startBtn");
    await p.clock.runFor(3000);
    await p.click("#yesBtn"); await p.clock.runFor(3000);
    const [{ ms, s }] = (await saved(p)).log;
    assert.ok(ms > 2000 && s > 0);
    await p.clock.runFor(62000);
    assert.equal(await p.evaluate(() => document.body.dataset.screen), "summary");
    assert.equal(await text(p, "#sumTitle"), "1 з 1");
    await p.clock.runFor(10000);
    assert.deepEqual(await playing(p), []);
  });

  it("ending the game while the answer is shown leaves nothing running", {}, async (d) => {
    const p = await start(d);
    await music(p);
    await p.click("#yesBtn"); await answered(p);
    await p.click("#endBtn");
    assert.equal(await text(p, "#sumTitle"), "1 з 1");
    await p.waitForTimeout(4300); // longer than the answer would have stayed
    assert.deepEqual(await playing(p), []);
    assert.equal(await p.evaluate(() => location.hash), "#/summary");
    await p.click("#againBtn"); await music(p);
  });

  it("a missed song comes back in the same session", {}, async (d) => {
    const p = await start(d), seen = [];
    while (seen.length < 13 && seen.indexOf(seen[0], 1) < 0) {
      await music(p);
      await p.click(seen.length ? "#yesBtn" : "#noBtn"); await answered(p);
      seen.push(await title(p));
      await p.click("#yesBtn");
    }
    assert.ok(seen.length > 5 && seen.length < 12 && new Set(seen).size === seen.length - 1, seen.join(", "));
  });

  it("another part of the song, once it helped, is played first next time", {}, async (d) => {
    const p = await start(d);
    await music(p);
    const [[vid, at]] = await playing(p);
    await p.click("#otherBtn");
    await p.waitForFunction(([vid, at]) => window.__yt.players.some((x) => x.state === 1 && !x.muted && (x.vid !== vid || Math.abs(x.now() - at) > 5)), [vid, at]);
    await p.click("#yesBtn"); await answered(p);
    const s = await saved(p), { id, replays } = s.log[0];
    assert.ok(s.songs[id].clip && s.songs[id].clip !== "c", JSON.stringify(s.songs));
    assert.equal(replays, 1);
  });

  it("swipes, pause and the original recording", { saved: progress(answer(file.songs.findIndex((r) => r.k && r.o), false, 1)) }, async (d) => {
    const p = await start(d, "Помилки"), row = file.songs.find((r) => r.k && r.o);
    await music(p);
    await p.click("#pauseBtn");
    await silence(p);
    await p.waitForFunction(() => document.querySelector("#veilText").textContent === "Пауза");
    await p.click("#pauseBtn"); await music(p);
    const swipe = (dx) => p.evaluate((dx) => {
      const el = document.querySelector("#play .deck"), at = (x) => new Touch({ identifier: 1, target: el, clientX: x, clientY: 150 });
      el.dispatchEvent(new TouchEvent("touchstart", { touches: [at(200)], changedTouches: [at(200)] }));
      el.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [at(200 + dx)] }));
    }, dx);
    await swipe(-120); await answered(p);
    assert.match(await text(p, "#verdict"), /Не вгадано/);
    const plays = (vid) => p.waitForFunction((vid) => window.__yt.players.some((x) => x.state === 1 && !x.muted && x.vid === vid), vid);
    await p.click("#otherBtn"); await plays(row.o);
    assert.equal(await text(p, "#otherBtn"), "Без слів");
    await p.click("#otherBtn"); await plays(row.k[0]);
    await swipe(120); await music(p); // the only song: it comes again
  });

  it("listening plays the originals in order and goes back to where it was started", { saved: progress(...[0, 1, 2, 3].map((i) => answer(i, false, 1 + i))) }, async (d) => {
    const p = await d.open(env.site.url + "#/stats");
    await p.click(".listen");
    await sound(p);
    assert.equal(await text(p, "#after"), "1 з 4");
    const first = await title(p), other = (t, same) => p.waitForFunction(([t, same]) => (document.querySelector("#ansTitle").textContent === t) === same, [t, same]);
    await p.click("#yesBtn"); await other(first, false);
    await p.click("#noBtn"); await other(first, true);
    assert.equal((await saved(p)).log.length, 4);
    await p.click("#endBtn");
    assert.equal(await p.evaluate(() => location.hash), "#/stats");
  });

  it("while listening on a computer the next songs are listed at the side, and a click plays one", { width: 1440, height: 900, saved: progress(...Array.from({ length: 30 }, (_, i) => answer(i, false, 1 + i / 30))) }, async (d) => {
    const p = await d.open(env.site.url + "#/stats");
    await p.click(".listen");
    await sound(p);
    const rows = p.locator("#history button"), names = await rows.locator("b").allInnerTexts();
    assert.equal(names.length, 30);
    assert.equal(await text(p, "#history [aria-current] b"), await title(p));
    await rows.nth(2).click();
    await p.waitForFunction(() => document.querySelector("#after").textContent === "3 з 30");
    await sound(p);
    assert.deepEqual([await title(p), await text(p, "#history [aria-current] b")], [names[2], names[2]]);
    await p.click("#noBtn");
    await p.waitForFunction(() => document.querySelector("#after").textContent === "2 з 30");
    assert.equal(await title(p), names[1]);
    // Wherever the list was scrolled to, the song that plays next is in sight.
    await p.evaluate(() => { document.querySelector("#history").scrollTop = 900; });
    await p.click("#yesBtn");
    await p.waitForFunction(() => document.querySelector("#after").textContent === "3 з 30");
    assert.ok(await p.evaluate(() => { const all = document.querySelector("#history").getBoundingClientRect(), now = document.querySelector("#history [aria-current]").getBoundingClientRect(); return now.top >= all.top && now.bottom <= all.bottom; }));
  });

  it("the game waits while another screen or window is in front", {}, async (d) => {
    const p = await start(d);
    await music(p);
    await p.click("#moreBtn");
    await silence(p);
    await p.keyboard.press("Escape"); await sound(p);
    const on = (screen) => p.waitForFunction((s) => document.body.dataset.screen === s, screen);
    await p.goBack(); await on("home");
    await silence(p);
    await p.click("#resumeBtn"); await sound(p);
    await p.click('[data-nav="songs"]'); await on("songs");
    await silence(p);
    await p.click('[data-nav="home"]'); await sound(p);
  });

  it("a game that is left before its first sound stays silent and starts when the player is back", { yt: { think: 700 } }, async (d) => {
    const p = await start(d);
    await p.waitForFunction(() => window.__yt?.players.some((x) => x.vid)); // it is loading
    await p.click('[data-nav="songs"]');
    await p.waitForTimeout(1200);
    assert.deepEqual(await playing(p), []);
    await p.click('[data-nav="home"]'); await music(p);
    await p.click("#yesBtn"); await answered(p);
    assert.equal((await saved(p)).log.length, 1);
  });

  it("a menu goes away together with the game, and nothing sounds behind another screen", {}, async (d) => {
    const p = await start(d), silent = async () => { await p.waitForTimeout(500); assert.deepEqual(await playing(p), []); };
    await music(p);
    await p.click("#moreBtn");
    await p.goBack();
    await p.waitForFunction(() => document.body.dataset.screen === "home" && !document.querySelector("dialog[open]"));
    await silent();
    await p.click("#resumeBtn"); await music(p); // it goes on where it was
    // The same when the internet comes back while the player looks at the list.
    await p.evaluate(() => { window.__yt.dead = "all"; });
    await d.ctx.setOffline(true);
    for (let i = 0; i < 2; i++) { await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn"); if (!i) await music(p); }
    await p.waitForSelector("#veil.trouble");
    await p.click('[data-nav="songs"]');
    await p.evaluate(() => { window.__yt.dead = []; });
    await d.ctx.setOffline(false);
    await silent();
    await p.click('[data-nav="home"]'); await music(p);
  });

  it("the whole game works from the keyboard", { width: 1366, height: 768 }, async (d) => {
    const p = await d.open(env.site.url);
    await p.keyboard.press("Enter"); await music(p);
    await p.keyboard.press("ArrowRight"); await answered(p);
    await p.keyboard.press("ArrowRight"); await music(p);
    await p.keyboard.press("p"); await silence(p);
    await p.keyboard.press("p"); await music(p);
    await p.keyboard.press("ArrowLeft"); await answered(p);
    await p.keyboard.press("z"); // back to "вгадано"
    assert.deepEqual((await saved(p)).log.map((l) => l.ok), [true, true]);
    await p.keyboard.press("l"); assert.equal(await p.locator("#favBtn").getAttribute("aria-pressed"), "true");
    await p.keyboard.press("?"); await p.waitForSelector("#keys[open]"); await p.keyboard.press("Escape");
    await calm(p); await p.keyboard.press("Enter"); await music(p);
    await p.keyboard.press("Escape");
    assert.equal(await text(p, "#sumTitle"), "2 з 2");
  });
});
