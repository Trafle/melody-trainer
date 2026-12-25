// The song list, and what must be visible on every size of screen.
import { describe } from "node:test";
import assert from "node:assert/strict";
import { setup, music, answer, progress, text, answered, file } from "./browser.mjs";

const env = setup(), { it } = env;
const SIZES = [["iPhone SE", 375, 667], ["iPhone 14", 390, 844], ["small Android", 360, 640], ["tiny Android", 360, 560], ["Android under an address bar", 412, 740], ["narrow Android", 360, 740], ["phone on its side", 844, 390], ["tablet", 820, 1180], ["laptop", 1366, 768], ["low window", 1280, 620], ["desktop", 1920, 1080]];

describe("lists and layout", { concurrency: 4 }, () => {
  it("the song list draws only what is on screen, finds songs and hides them", { width: 1366, height: 768 }, async (d) => {
    const p = await d.open(env.site.url + "#/songs");
    await p.waitForSelector("#songList .song");
    assert.ok((await p.locator("#songList li").count()) < 30);
    await p.keyboard.press("/");
    await p.keyboard.type("океан");
    assert.match(await text(p, "#songsCount"), /^\d+ піс/);
    assert.match(await text(p, "#trainList"), /Тренувати/);
    await p.keyboard.press("ArrowDown"); await p.keyboard.press("Enter");
    await p.waitForSelector("#song[open]");
    const name = await text(p, "#songBody h3"), names = p.locator("#songList .names b");
    await p.click('#songBody .row:has-text("Не грати")');
    await p.fill("#songSearch", ""); await p.click('#songFilter label:has-text("Приховані")');
    assert.ok((await names.allInnerTexts()).includes(name));
    await p.locator("#songList .song", { hasText: name }).first().click(); await p.click('.row:has-text("Повернути в гру")');
    assert.ok(!(await names.allInnerTexts()).includes(name));
  });

  const most = (list) => list.reduce((a, b) => (b.length > a.length ? b : a));
  const LONGEST = [most(file.songs.map((r) => r.t)), most(file.songs.map((r) => `${r.a}${r.f ? ` і ${r.f}` : ""} · ${r.y}`))];
  const played = progress(...file.songs.slice(0, 60).map((_, i) => answer(i, i % 3 > 0, 1 + i / 9)));
  for (const [name, width, height] of SIZES) it(`everything needed is on screen: ${name}`, { width, height, saved: played }, async (d) => {
    const p = await d.open(env.site.url);
    const seen = async (...sels) => { for (const sel of sels) { const b = await p.locator(sel).boundingBox(); assert.ok(b && b.y >= 0 && b.x >= 0 && b.y + b.height <= height + 1 && b.x + b.width <= width + 1, `${sel} on "${await p.evaluate(() => document.body.dataset.screen)}": ${JSON.stringify(b)}`);
      assert.ok(await p.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), sel + " is covered by something"); } };
    const noSideScroll = async () => assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    const fits = async () => assert.ok(await p.evaluate(() => { const e = document.querySelector("#play"), i = document.querySelector(".info"); return e.scrollHeight <= e.clientHeight + 1 && i.scrollHeight <= i.clientHeight + 1; }), "the game needs no scrolling");
    const longest = () => p.evaluate(([t, a]) => { const h = document.querySelector("#ansTitle"); h.textContent = t; h.classList.add("long"); document.querySelector("#ansArtist").textContent = a; }, LONGEST);
    await seen("#startBtn", '[data-nav="songs"]'); await noSideScroll();
    if (width < 600) assert.ok((await p.locator("#startBtn").boundingBox()).y > height * 0.6, "the main button is where the thumb is");
    await p.click("#startBtn"); await music(p);
    await seen("#noBtn", "#yesBtn", "#pauseBtn", "#moreBtn", "#endBtn", "#video"); await fits();
    const video = await p.locator("#video").boundingBox();
    assert.ok(video.width >= 200 && video.height >= 200, "YouTube's smallest allowed player is 200 × 200");
    await p.click("#noBtn"); await answered(p); await seen("#answer", "#yesBtn", "#otherBtn"); await fits(); await longest(); await fits();
    await p.evaluate(() => { const list = document.querySelector("#history"); for (let i = 0; i < 40; i++) list.append(list.firstElementChild.cloneNode(true)); }); // a long session
    await seen("#answer", "#video", "#noBtn", "#yesBtn", "#otherBtn"); await fits();
    await p.click("#endBtn"); await seen("#againBtn"); await noSideScroll();
    await p.click('[data-nav="songs"]'); await noSideScroll();
    assert.ok((await p.locator("#songList .gauge").first().boundingBox()).width >= 60, "the speed bar is there");
    await p.click('[data-nav="stats"]'); await p.waitForSelector(".tiles3 .tile"); await noSideScroll();
    const tiles = await p.locator(".tiles3 .tile").evaluateAll((all) => all.map((e) => e.getBoundingClientRect().y));
    assert.ok(tiles.length === 3 && new Set(tiles).size === 1, "three numbers side by side");
    await p.click('[data-nav="home"]'); await p.click('.mode:has-text("4 варіанти")'); await p.click("#startBtn"); await music(p);
    await seen("#options button:last-child", "#pauseBtn"); await fits();
    await p.locator("#options button").first().click(); await answered(p); await seen("#answer", "#yesBtn"); await fits(); await longest(); await fits();
    assert.equal(await p.evaluate(() => { const a = document.querySelector("#answer").getBoundingClientRect(), o = document.querySelector("#options").getBoundingClientRect(); return o.height > 0 && a.bottom > o.top + 1 && a.top < o.bottom && a.right > o.left && a.left < o.right; }), false, "the answer covers the options");
  });
});
