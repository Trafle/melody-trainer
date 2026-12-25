// What can go wrong: dead videos, no YouTube, no internet, no sound without a tap, no song list.
import { describe } from "node:test";
import assert from "node:assert/strict";
import { setup, saved, heard, music, sound, silence, text, answered, file } from "./browser.mjs";

const env = setup(), { it, start } = env;
const trouble = (p) => p.waitForSelector("#veil.trouble");

describe("trouble", { concurrency: 4 }, () => {
  const song = file.songs.find((r) => r.k && r.o && r.v >= 8000); // it has a backing track and an intro
  it("a removed video gives way to another recording and is remembered", { yt: { dead: [song.k[0]] } }, async (d) => {
    const p = await d.open(env.site.url + "#/songs");
    await p.fill("#songSearch", `${song.t} ${song.a}`);
    await p.click("#trainList");
    await music(p);
    assert.equal(await p.evaluate(() => window.__yt.log.filter((x) => x.state === 1 && !x.muted).pop().vid), song.o);
    assert.deepEqual(Object.keys(await p.evaluate(() => JSON.parse(localStorage.getItem("gm-dead")))), [song.k[0]]);
  });

  it("when nothing plays, it says so instead of skipping songs forever", { yt: { dead: "all" } }, async (d) => {
    const p = await start(d);
    await trouble(p);
    assert.match(await text(p, "#veilText"), /не відтворює/);
    const n = await p.evaluate(() => window.__yt.log.length);
    await p.waitForTimeout(500);
    assert.equal(await p.evaluate(() => window.__yt.log.length), n);
    assert.equal((await saved(p)).log.length, 0);
  });

  it("YouTube can't be reached: a message, and one tap to try again", { youtube: false }, async (d) => {
    const p = await start(d);
    await trouble(p);
    assert.match(await text(p, "#veilText"), /YouTube/);
    d.youtube = true;
    await p.click("#veilBtn");
    await music(p);
  });

  it("the internet goes away and comes back", {}, async (d) => {
    const p = await start(d);
    await music(p);
    await p.waitForFunction(() => window.__yt.players[1]?.state === 2); // one more song is already buffered
    await p.evaluate(() => { window.__yt.dead = "all"; });
    await d.ctx.setOffline(true);
    await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn"); await music(p); // it still plays
    await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn");
    await trouble(p);
    assert.match(await text(p, "#veilText"), /Немає інтернету/);
    await p.evaluate(() => { window.__yt.dead = []; });
    await d.ctx.setOffline(false);
    await music(p); // no tap needed
    assert.deepEqual(await p.evaluate(() => localStorage.getItem("gm-dead")), null); // the videos aren't to blame
  });

  it("a song that is still loading can be left without counting as missed", { yt: { think: 1500 } }, async (d) => {
    const p = await start(d);
    await p.waitForFunction(() => /Пропустити/.test(document.querySelector("#noBtn").textContent));
    await p.evaluate(() => { window.__yt.think = 0; });
    await p.click("#noBtn"); await music(p);
    assert.equal(await text(p, "#noBtn"), "Не знаю");
    assert.equal((await saved(p)).log.length, 0);
  });

  it("the browser wants a tap before it allows sound", { yt: { blocked: true } }, async (d) => {
    const p = await start(d);
    await p.waitForSelector("#veil.tap");
    assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector("#veil")).pointerEvents), "none"); // the tap reaches the player
    await p.evaluate(() => window.__yt.players.find((x) => x.vid).tap());
    await music(p);
    await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn"); await music(p);
  });

  it("a video that the browser lets play only without sound waits for a tap as well", { yt: { quiet: true } }, async (d) => {
    const p = await start(d);
    await p.waitForSelector("#veil.tap");
    assert.equal(await text(p, "#timer"), "0,0");
    await p.evaluate(() => window.__yt.players.find((x) => x.vid).tap());
    await music(p);
    assert.equal(await text(p, "#pauseBtn"), "Пауза");
  });

  it("the app's own play button gives that tap too", { yt: { blocked: true } }, async (d) => {
    const p = await start(d);
    await p.waitForSelector("#veil.tap");
    assert.equal(await text(p, "#pauseBtn"), "Грати");
    await p.evaluate(() => { window.__yt.blocked = false; });
    await p.click("#pauseBtn");
    await music(p);
    assert.equal(await text(p, "#pauseBtn"), "Пауза");
  });

  it("a part that was left before it sounded isn't remembered as a bad one", { yt: { think: 1500 } }, async (d) => {
    const p = await start(d), press = (key) => p.keyboard.press(key), other = () => p.evaluate(() => !document.querySelector("#otherBtn").disabled);
    while (!await other()) await press("KeyS"); // a song that has another part
    await press("KeyO");
    await p.evaluate(() => { window.__yt.think = 0; });
    await music(p);
    await p.click("#yesBtn"); await answered(p);
    const { log, songs } = await saved(p);
    assert.equal(log[0].replays, undefined);
    assert.deepEqual(songs, {});
  });

  it("with data saving on, when nothing starts muted, the next song still comes at once", { yt: { mutedBlocked: true } }, async (d) => {
    const p = await start(d);
    for (let i = 0; i < 3; i++) {
      await music(p);
      await p.waitForFunction(() => window.__yt.players.filter((x) => x.vid && !x.loading).length === 2);
      await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn");
      const t = Date.now(); await music(p); assert.ok(Date.now() - t < 1500);
    }
  });

  it("a player that goes on by itself after the jump back still starts the next song from its beginning", { yt: { seekPlays: true } }, async (d) => {
    const p = await start(d);
    await music(p);
    await p.waitForFunction(() => window.__yt.log.filter((x) => x.player === 1 && x.state === 2).length === 2); // paused, went on, paused again
    const begin = await p.evaluate(() => window.__yt.log.find((x) => x.player === 1 && x.state === 1).at);
    await p.waitForTimeout(1000);
    await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn"); await heard(p);
    assert.ok(Math.abs(await p.evaluate(() => window.__yt.players[1].now()) - begin) < 0.8);
  });

  it("going on while the second player is just being stopped doesn't leave the next song paused", { yt: { lag: 150, load: 1200 } }, async (d) => {
    const p = await start(d);
    await music(p);
    await p.click("#yesBtn"); await answered(p);
    assert.ok(await p.evaluate(() => !window.__yt.log.some((x) => x.player === 1 && x.state === 1)), "still loading");
    await p.waitForFunction(() => window.__yt.log.some((x) => x.player === 1 && x.state === 1)); // the page learns of it 150 ms later and stops it, which takes 150 ms again
    await p.waitForTimeout(200);
    await p.click("#yesBtn");
    await p.waitForTimeout(700);
    await sound(p); await music(p);
    assert.equal(await text(p, "#pauseBtn"), "Пауза");
  });

  it("on a slow phone the clock doesn't run before the next song is really heard", { yt: { lag: 600 } }, async (d) => {
    const p = await start(d);
    await p.evaluate(() => {
      const veil = document.querySelector("#veil"), early = window.__early = [];
      new MutationObserver(() => {
        const shown = window.__yt.players[document.querySelector("#yt1").classList.contains("on") ? 1 : 0];
        if (veil.classList.contains("on") && (shown.state !== 1 || shown.muted)) early.push([shown.state, shown.muted, shown.at]);
      }).observe(veil, { attributes: true });
    });
    for (let i = 0; i < 6; i++) { await music(p); await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn"); }
    await music(p); await sound(p);
    assert.deepEqual(await p.evaluate(() => window.__early), []);
  });

  it("the pause button follows quick taps and YouTube's own controls", { yt: { lag: 100 } }, async (d) => {
    const p = await start(d), tap = (n) => p.evaluate((n) => { while (n--) document.querySelector("#pauseBtn").click(); }, n);
    await music(p);
    await tap(2); await p.waitForTimeout(700);
    await sound(p); assert.equal(await text(p, "#pauseBtn"), "Пауза");
    await tap(3); await p.waitForTimeout(700);
    await silence(p); assert.equal(await text(p, "#pauseBtn"), "Грати"); assert.equal(await text(p, "#veilText"), "Пауза");
    await tap(1); await music(p); await p.click("#yesBtn"); await answered(p); await p.waitForTimeout(700);
    await p.evaluate(() => window.__yt.players[0].pauseVideo()); // the person stops the video itself
    await p.waitForFunction(() => document.querySelector("#pauseBtn").textContent.trim() === "Грати");
    await tap(1); await sound(p);
  });

  it("a slow network isn't taken for a refusal: both players stay in use", {}, async (d) => {
    const p = await start(d);
    await music(p);
    await p.waitForFunction(() => window.__yt.players[1]?.vid);
    await p.evaluate(() => { window.__yt.think = 4500; });
    await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn"); await music(p); // this one was buffered before
    await p.click("#yesBtn"); await answered(p); await p.click("#yesBtn"); // this one wasn't
    await p.evaluate(() => { window.__yt.think = 0; });
    await music(p);
    await p.waitForFunction(() => window.__yt.players.every((x) => x.vid)); // the next one is being buffered again
    assert.equal(await p.evaluate(() => document.querySelector("#veil").classList.contains("tap")), false);
  });

  it("the song list can't be loaded", {}, async (d) => {
    await d.ctx.route("**/songs.min.json", (r) => r.abort());
    const p = await d.open(env.site.url);
    assert.match(await text(p, "#poolInfo"), /не завантажився/i);
    await d.ctx.unroute("**/songs.min.json");
    await p.click("#startBtn");
    await p.waitForFunction(() => /\d+ пісень/.test(document.querySelector("#poolInfo").textContent));
  });
});
