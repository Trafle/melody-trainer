// node --test tests/core.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as c from "../public/js/core.js";

const NOW = Date.UTC(2026, 11, 24, 18), DAY = c.DAY;
const ans = (id, ok, ms, daysAgo, more = {}) => ({ id, ok, ms, t: NOW - Math.round(daysAgo * DAY), ...more });
const rng = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const song = (id, more = {}) => ({ id, artist: "A" + id, title: "T" + id, year: 2000 + (id % 20), pop: id % 10, world: false, orig: "o" + id, vocalMs: 12000, breaks: [], hook: null, inst: { vid: "k" + id, starts: [40, 90] }, ...more });

test("normalize rejects foreign files and drops broken answers", () => {
  assert.equal(c.normalize(null), null);
  assert.equal(c.normalize({ songs: [], log: [] }), null);
  assert.equal(c.normalize({ songs: {}, log: "x" }), null);
  const d = c.normalize({ songs: { 1: { clip: "c" }, x: {} }, log: [ans(1, true, 900, 1), { id: "1", t: 5 }, null], settings: null });
  assert.equal(d.log.length, 1);
  assert.deepEqual(d.songs, { 1: { clip: "c" } });
  assert.deepEqual(d.settings, {});
});

test("merge is a union: nothing is lost, order doesn't matter, repeating changes nothing", () => {
  const a = { ...c.emptyData(), log: [ans(1, true, 900, 3), ans(2, false, 0, 1)], songs: { 1: { clip: "c", ft: 5 } }, settings: { goal: 20, at: 1 } };
  const b = { ...c.emptyData(), log: [ans(2, false, 0, 1), ans(3, true, 1500, 2)], songs: { 1: { fav: true, ft: 9 }, 7: { unknown: true } }, settings: { goal: 50, at: 2 } };
  const ab = c.merge(a, b, NOW), ba = c.merge(b, a, NOW);
  assert.deepEqual(ab, ba);
  assert.equal(ab.log.length, 3);
  assert.deepEqual(ab.log.map((l) => l.id), [1, 3, 2]);
  assert.deepEqual(ab.songs[1], { clip: "c", fav: true, ft: 9 });
  assert.equal(ab.songs[7].unknown, true);
  assert.equal(ab.settings.goal, 50);
  assert.deepEqual(c.merge(ab, b, NOW), ab);
  assert.ok(c.same(ab, ba) && c.same(c.merge(ab, a, NOW), ab) && !c.same(ab, a) && !c.same(ab, b));
});

test("recordings marked as bad on two devices are both remembered", () => {
  const a = { ...c.emptyData(), songs: { 1: { rep: { x: "words" }, ft: 1 } } }, b = { ...c.emptyData(), songs: { 1: { rep: { y: "wrong" }, ft: 2 } } };
  assert.deepEqual(c.merge(a, b, NOW).songs[1].rep, { x: "words", y: "wrong" });
});

test("an undone answer and cleared statistics don't come back from another device", () => {
  const l = ans(1, true, 900, 1), old = ans(2, true, 900, 9);
  const server = { ...c.emptyData(), log: [old, l] };
  const undone = { ...c.emptyData(), log: [old], del: { [c.answerKey(l)]: 1 } };
  assert.deepEqual(c.merge(undone, server, NOW).log, [old]);
  const reset = { ...c.emptyData(), resetAt: NOW - 5 * DAY };
  assert.deepEqual(c.merge(reset, server, NOW).log, [l]);
});

test("a restored song stays restored although the other device still has it hidden", () => {
  const hidden = { ...c.emptyData(), songs: { 1: { unknown: true, ft: 10 } } };
  const restored = { ...c.emptyData(), songs: { 1: { unknown: false, ft: 20 } } };
  assert.equal(c.merge(hidden, restored, NOW).songs[1].unknown, false);
  assert.equal(c.merge(restored, hidden, NOW).songs[1].unknown, false);
});

test("only what the server lacks is sent, and it is enough for the server to catch up", () => {
  const server = { ...c.emptyData(), log: [ans(1, true, 900, 3), ans(2, true, 900, 2)], songs: { 1: { fav: true, ft: 5 } }, settings: { goal: 30, at: 1 } };
  assert.equal(c.news(server, c.snapshot(server)), null);
  const gone = server.log[1];
  const mine = { ...server, log: [server.log[0], ans(3, false, 0, 1)], del: { [c.answerKey(gone)]: 1 }, songs: { 1: { fav: true, ft: 5 }, 2: { unknown: true, ft: 7 } } };
  const part = c.news(mine, c.snapshot(server));
  assert.deepEqual(part.log.map((l) => l.id), [3]);
  assert.deepEqual(Object.keys(part.songs), ["2"]);
  assert.deepEqual(part.settings, {});
  assert.ok(c.same(c.merge(server, part, NOW), c.merge(server, mine, NOW)));
  assert.equal(c.merge(server, part, NOW).settings.goal, 30);
});

test("trimming the log keeps the last answers of every song", () => {
  const log = [];
  for (let i = 0; i < 8; i++) log.push(ans(1, true, 900, 1000 - i));
  for (let i = 0; i < 100; i++) log.push(ans(2 + (i % 3), true, 900, 100 - i));
  const t = c.trimLog(log, 50);
  assert.equal(t.filter((l) => l.id === 1).length, 5);
  assert.ok(t.length <= 55 && t.length >= 50);
  assert.deepEqual([...t].sort((x, y) => x.t - y.t), t);
});

test("knowledge: faster is better, misses hurt, the scale is the same for every song", () => {
  const k = (log) => c.knowledge(log, NOW).get(1);
  const fast = k([ans(1, true, 1200, 0)]), slow = k([ans(1, true, 9000, 0)]), miss = k([ans(1, false, 0, 0)]);
  assert.ok(fast.score > slow.score && slow.score > miss.score);
  assert.ok(miss.weak && !fast.weak);
  assert.equal(c.bandOf(fast.score)[1], "Добре"); // one quick answer isn't "by heart" yet
  assert.equal(c.bandOf(miss.score)[1], "Слабо");
});

test("knowledge: cramming in one evening isn't knowledge, recalling after pauses is", () => {
  const minute = 1 / 1440;
  const crammed = c.knowledge([5, 4, 3, 2, 1, 0].map((i) => ans(1, i < 5, 1200, i * minute)), NOW).get(1); // missed, then named five times in a row
  const spaced = c.knowledge([30, 26, 14, 0].map((d) => ans(1, true, 1200, d)), NOW).get(1);
  assert.ok(crammed.S < 5, "stability after cramming " + crammed.S);
  assert.ok(spaced.S > 20, "stability after spacing " + spaced.S);
  assert.ok(spaced.score > 0.8 && crammed.score < 0.8);
  assert.ok(crammed.due - NOW < 5 * DAY && spaced.due - NOW > 20 * DAY);
});

test("knowledge fades with time and an answer after a miss is due the next day", () => {
  const now = c.knowledge([ans(1, true, 1200, 0)], NOW).get(1), later = c.knowledge([ans(1, true, 1200, 200)], NOW).get(1);
  assert.ok(later.score < now.score * 0.5);
  const re = c.knowledge([ans(1, false, 0, 0.01), ans(1, true, 1500, 0)], NOW).get(1);
  assert.ok(re.due - NOW > 0.4 * DAY && re.due - NOW < 1.5 * DAY);
});

test("a song named at once at the first hearing waits two weeks, one that took long returns in a day or two", () => {
  const due = (ms, more) => (c.knowledge([ans(1, true, ms, 0, more)], NOW).get(1).due - NOW) / DAY;
  assert.ok(due(1000) > 13 && due(1000) < 15);
  assert.ok(due(3000) > 5 && due(3000) < 10);
  assert.ok(due(12000) > 1 && due(12000) < 3);
  assert.ok(due(1000, { mode: "quiz" }) < 7); // picking one of four proves less
});

test("readiness: songs not played yet count as much as first hearings of similar ones went, carefully at first", () => {
  const songs = Array.from({ length: 400 }, (_, i) => song(i + 1, { world: i % 2 === 0 }));
  const first = (n, ok) => c.readiness(songs, c.knowledge(songs.filter((s) => !s.world).slice(0, n).map((s) => ans(s.id, ok(s), 1200, 0)), NOW));
  assert.equal(c.readiness(songs, new Map()), 0);
  const all = first(100, () => true), few = first(5, () => true), half = first(100, (s) => s.pop % 4 < 2);
  assert.ok(few > 0 && few < 0.25 && few < half && half < all, [few, half, all].join());
  assert.ok(all > 0.35 && all < 0.5, "says nothing about foreign songs, which were never played: " + all);
  assert.equal(first(100, () => false) < 0.05, true);

  const same = songs.map((s) => ({ ...s, pop: 3 })), know = c.knowledge(same.slice(0, 30).map((s) => ans(s.id, true, 1200, 0)), NOW);
  const parts = [0, 1, 2, 3].map((n) => c.readiness(same.slice(n * 100, n * 100 + 100), know, same));
  assert.ok(Math.abs(parts.reduce((a, b) => a + b) / 4 - c.readiness(same, know)) < 1e-9, "the parts of a list add up to the whole");
});

test("duplicates of one song share their history", () => {
  const k = c.knowledge([ans(1, true, 1200, 1), ans(9, false, 0, 0)], NOW, { 9: 1 });
  assert.equal(k.size, 1);
  assert.equal(k.get(1).n, 2);
});

test("a song with a backing track is playable whatever its intro is", () => {
  const s = song(1, { vocalMs: 900, breaks: [] });
  assert.ok(c.isPlayable(s));
  const clip = c.chooseClip(s);
  assert.deepEqual([clip.kind, clip.vid, clip.start, clip.end], ["chorus", "k1", 40, null]);
  assert.equal(c.isPlayable(song(2, { vocalMs: 900, inst: null })), false);
});

test("the original recording always stops before the singing, the backing track may play on", () => {
  const s = song(1, { inst: null, vocalMs: 30000, breaks: [[60000, 72000]], hook: 0 });
  for (const cap of [-1, 5, 10, 15, 30]) for (const x of c.clipsOf(s, { cap })) {
    const limit = x.kind === "mid" ? 71 : 29;
    assert.ok(x.end !== null && x.end <= limit, `${x.key} cap ${cap} ends at ${x.end}`);
    assert.ok(x.end - x.start >= 4.9);
  }
  assert.equal(c.clipsOf(song(1), { cap: 10 })[0].end, 50);
});

test("nudges, saved parts and dead videos", () => {
  const s = song(1);
  assert.equal(c.chooseClip(s, { off: { c: -5 } }).start, 35);
  assert.equal(c.chooseClip(s, { pref: "i-end" }).key, "i-end");
  assert.equal(c.chooseClip(s, { dead: new Set(["k1"]) }).vid, "o1");
  assert.equal(c.isPlayable(s, new Set(["k1", "o1"])), false);
  assert.equal(c.chooseClip(s, { part: "intro" }).kind, "intro");
});

const run = (songs, know, n, opt = {}, answer = () => true) => {
  const p = new c.Picker(songs, know, { now: NOW, rnd: rng(7), ...opt }), out = [];
  for (let i = 0; i < n; i++) { const it = p.next(); if (!it) break; out.push(it); p.answered(it.song, answer(it), it); }
  return out;
};

test("two Ukrainian songs for every foreign one", () => {
  const songs = Array.from({ length: 300 }, (_, i) => song(i + 1, { world: i % 2 === 0 }));
  const got = run(songs, new Map(), 150);
  for (let i = 0; i + 3 <= 150; i += 3) assert.equal(got.slice(i, i + 3).filter((x) => x.song.world).length, 1);
  assert.equal(new Set(got.map((x) => x.song.id)).size, 150);
});

test("a missed song returns in the session after a few others, then once more", () => {
  const songs = Array.from({ length: 200 }, (_, i) => song(i + 1, { world: i % 3 === 0 }));
  let first = null, asked = 0;
  const got = run(songs, new Map(), 40, {}, (it) => { first ??= it.song.id; return it.song.id !== first || asked++ > 0; });
  const at = got.map((x, i) => (x.song.id === first ? i : -1)).filter((i) => i >= 0);
  assert.equal(at.length, 3);
  assert.ok(at[1] - at[0] >= 5 && at[1] - at[0] <= 9, "came back after " + (at[1] - at[0]));
  assert.ok(at[2] - at[1] >= 13);
});

test("songs whose time has come are mixed with new ones; fresh knowledge isn't re-asked", () => {
  const songs = Array.from({ length: 300 }, (_, i) => song(i + 1));
  const log = [];
  for (let i = 1; i <= 60; i++) log.push(ans(i, true, 1500, 20));   // long overdue
  for (let i = 61; i <= 120; i++) log.push(ans(i, true, 1500, 0.1)); // answered today
  const know = c.knowledge(log, NOW), got = run(songs, know, 60);
  const due = got.filter((x) => x.why === "due").length;
  assert.ok(due > 20 && due < 50, "due " + due);
  assert.equal(got.filter((x) => x.song.id > 60 && x.song.id <= 120).length, 0);
  assert.ok(run(songs, know, 30, { focus: "new" }).every((x) => x.why === "new"));
  assert.ok(run(songs, know, 30, { focus: "review" }).every((x) => x.song.id <= 120));
});

test("a small selection is played to the end and never sticks to the same few songs", () => {
  const songs = [1, 2, 3, 4].map((i) => song(i));
  const got = run(songs, new Map(), 50, {}, (it) => it.why === "again" || it.song.id !== 2);
  assert.deepEqual([...new Set(got.map((x) => x.song.id))].sort(), [1, 2, 3, 4]);
  assert.ok(got.length <= 6);
});

test("taking an answer back also cancels the repeat", () => {
  const p = new c.Picker([1, 2, 3].map((i) => song(i)), new Map(), { rnd: rng(3) });
  const it = p.next(), back = p.answered(it.song, false, it);
  assert.equal(p.again.length, 1);
  back();
  assert.equal(p.again.length, 0);
});

test("quiz options never give the answer away by side, era or artist", () => {
  const songs = Array.from({ length: 200 }, (_, i) => song(i + 1, { world: i % 2 === 0, artist: "Artist " + (i % 40) }));
  for (const s of songs.slice(0, 50)) {
    const d = c.distractors(s, songs, rng(s.id));
    assert.equal(d.length, 3);
    assert.ok(d.every((x) => x.world === s.world && x.artist !== s.artist));
    assert.equal(new Set(d.map((x) => x.artist)).size, 3);
  }
});

test("daily totals and streak", () => {
  const log = [ans(1, true, 1000, 3), ans(1, true, 1000, 2), ans(1, false, 0, 1), ans(1, true, 3000, 1)];
  assert.equal(c.streak(log, NOW), 3);
  assert.equal(c.streak([...log, ans(2, true, 1, 0)], NOW), 4);
  assert.equal(c.streak([ans(1, true, 1, 5)], NOW), 0);
  const d = c.daily(log, 7, NOW);
  assert.deepEqual(d.map((x) => x.n), [0, 0, 0, 1, 1, 2, 0]);
  assert.deepEqual(c.totals(log), { n: 4, ok: 3, ms: 1000 });
});

test("search understands both alphabets, other spellings and a forgotten keyboard layout", () => {
  const songs = c.unpack(JSON.parse(fs.readFileSync(new URL("../public/songs.min.json", import.meta.url), "utf8")));
  const artists = (q) => new Set(c.search(songs, q).map((s) => s.artist));
  for (const [q, artist] of [["джамала", "Jamala"], ["okean elzy", "Океан Ельзи"], ["океан ельзи", "Океан Ельзи"], ["велбой", "Wellboy"], ["дзідзьо", "DZIDZIO"], ["beyonce", "Beyoncé"], ["maneskin", "Måneskin"],
    ["pink", "P!nk"], ["мотор'ролла", "Мотор’ролла"], ["нірвана", "Nirvana"], ["ВВ", "Воплі Відоплясова"], ["циферблат", "Ziferblat"], ["jrtfy tkmpb", "Океан Ельзи"], ["crhz,sy", "Скрябін"]])
    assert.ok(artists(q).has(artist), q);
  assert.deepEqual(c.search(songs, "без бою океан").map((s) => s.title), ["Без бою"]);
  assert.deepEqual(c.search(songs, "stefania").map((s) => s.title), ["Стефанія"]);
  assert.equal(c.search(songs, "  "), songs);
  assert.equal(c.search(songs, "якогось такого гурту немає").length, 0);
  assert.equal(c.search(songs, "...").length, 0);
});

test("words", () => {
  assert.deepEqual([1, 2, 5, 11, 21, 22, 112].map((n) => c.plural(n, "пісня", "пісні", "пісень")), ["пісня", "пісні", "пісень", "пісень", "пісня", "пісні", "пісень"]);
  assert.deepEqual([1980, 1990, 2000, 2010].map(c.decadeLabel), ["80-ті", "90-ті", "2000-ні", "2010-ті"]);
});
