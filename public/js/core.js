// The trainer's logic: saved data, knowledge of each song, what to play next, which part of a song to play.
// No DOM and no network here, so all of it is covered by tests/core.test.mjs.

export const DAY = 864e5;
export const LOG_LIMIT = 20000;
const KEEP_PER_SONG = 5; // when the log is trimmed, the last answers of every song stay

// ---------- saved data ----------
// { songs: {id: {clip, off, unknown, badIntro, fav, ft}}, log: [answer], settings: {…, at}, del: {"id:t": 1}, resetAt }
// `log` is the source of truth: scores, statistics and schedules are all derived from it.
// `ft` is when the per-song marks last changed, `del` holds answers taken back with "Скасувати",
// `resetAt` the moment statistics were cleared: a merge must not bring any of those back.
export const emptyData = () => ({ songs: {}, log: [], settings: {}, del: {}, resetAt: 0 });
export const answerKey = (l) => l.id + ":" + l.t;

const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const validAnswer = (l) => isObj(l) && Number.isFinite(l.id) && Number.isFinite(l.t) && l.t > 1e12;

/** A safe copy of loaded, imported or downloaded data; null when it isn't trainer data at all. */
export function normalize(d) {
  if (!isObj(d) || !isObj(d.songs) || !Array.isArray(d.log)) return null;
  const songs = {};
  for (const [id, r] of Object.entries(d.songs)) if (Number.isFinite(+id) && isObj(r)) songs[id] = r;
  const out = {
    songs, log: d.log.filter(validAnswer),
    settings: isObj(d.settings) ? d.settings : {},
    del: isObj(d.del) ? d.del : {},
    resetAt: Number.isFinite(d.resetAt) ? d.resetAt : 0,
  };
  if (d.owner) out.owner = String(d.owner);
  return out;
}

// A mark is cleared by writing false, never by deleting it, so a device that hasn't heard of a mark can't erase it.
function mergeMarks(a, b) {
  if (!a || !b) return a || b;
  const [old, fresh] = ((a.ft || 0) - (b.ft || 0) || (a.last || 0) - (b.last || 0)) >= 0 ? [b, a] : [a, b];
  const m = { ...old, ...fresh };
  if (old.rep && fresh.rep) m.rep = { ...old.rep, ...fresh.rep };
  return m;
}

/** Union of two copies of the same person's data. Order doesn't matter and merging twice changes nothing. */
export function merge(a, b, now = Date.now()) {
  if (!b) return a;
  if (!a) return b;
  const resetAt = Math.max(a.resetAt || 0, b.resetAt || 0);
  const del = {};
  for (const src of [a.del, b.del]) for (const k of Object.keys(src || {})) if (+k.split(":")[1] > Math.max(resetAt, now - 365 * DAY)) del[k] = 1;
  const seen = new Set(), log = [];
  for (const src of [a.log, b.log]) for (const l of src) {
    const k = answerKey(l);
    if (l.t <= resetAt || del[k] || seen.has(k)) continue;
    seen.add(k); log.push(l);
  }
  log.sort((x, y) => x.t - y.t || x.id - y.id);
  const songs = {};
  for (const id of new Set([...Object.keys(a.songs), ...Object.keys(b.songs)])) songs[id] = mergeMarks(a.songs[id], b.songs[id]);
  const settings = (b.settings.at || 0) > (a.settings.at || 0) ? b.settings : a.settings;
  const out = { songs, log: trimLog(log), settings, del, resetAt };
  if (a.owner || b.owner) out.owner = a.owner || b.owner;
  return out;
}

/** Whether two copies hold the same progress. */
export function same(a, b) {
  const ends = (d) => (d.log.length ? answerKey(d.log[0]) + "/" + answerKey(d.log[d.log.length - 1]) : "");
  const ids = Object.keys(a.songs);
  return a.log.length === b.log.length && ends(a) === ends(b) && (a.resetAt || 0) === (b.resetAt || 0)
    && (a.settings.at || 0) === (b.settings.at || 0) && (a.owner || "") === (b.owner || "")
    && Object.keys(a.del || {}).length === Object.keys(b.del || {}).length
    && ids.length === Object.keys(b.songs).length && ids.every((id) => b.songs[id] && (a.songs[id].ft || 0) === (b.songs[id].ft || 0));
}

/** What the server is known to have; `news` finds everything it hasn't seen yet. */
export const snapshot = (d) => ({
  log: new Set(d.log.map(answerKey)), del: new Set(Object.keys(d.del || {})), resetAt: d.resetAt || 0, settingsAt: d.settings.at || 0,
  songs: Object.fromEntries(Object.entries(d.songs).map(([id, r]) => [id, r.ft || 0])),
});
/** The part of `d` missing in the snapshot, in the same shape as the data itself, or null when there is nothing to send. */
export function news(d, had) {
  const out = { songs: {}, log: d.log.filter((l) => !had.log.has(answerKey(l))), settings: (d.settings.at || 0) > had.settingsAt ? d.settings : {}, del: {}, resetAt: d.resetAt || 0 };
  for (const [id, r] of Object.entries(d.songs)) if (!(id in had.songs) || (r.ft || 0) > had.songs[id]) out.songs[id] = r;
  for (const k of Object.keys(d.del || {})) if (!had.del.has(k)) out.del[k] = 1;
  const any = out.log.length || Object.keys(out.songs).length || Object.keys(out.del).length || out.settings.at || out.resetAt > had.resetAt;
  return any ? out : null;
}

/** Keeps the newest answers, but never forgets a song: its last few answers stay whatever their age. */
export function trimLog(log, limit = LOG_LIMIT) {
  if (log.length <= limit) return log;
  const count = new Map(), keep = [];
  for (let i = log.length - 1; i >= 0; i--) {
    const n = (count.get(log[i].id) || 0) + 1;
    count.set(log[i].id, n);
    if (log.length - i <= limit || n <= KEEP_PER_SONG) keep.push(log[i]);
  }
  return keep.reverse();
}

// ---------- knowledge of a song ----------
// Answers are blended into one number 0..1: "how surely and how fast will I name this song right now".
//   performance: quality of recent answers, the newest count most; a miss is 0, a right answer 0.45–1
//                depending on how many seconds of music it took (the show rewards seconds, so the scale is
//                the same for every song);
//   memory:      stability S in days (after S days the chance to remember is 90 %). It grows when a song is
//                recalled after a pause and barely moves when it is repeated a minute later, so cramming
//                doesn't look like knowledge; a miss cuts it down;
//   due:         when that chance drops to 90 %, i.e. S days after the last answer.
export const SPEED_SCALE = 5; // seconds: the speed bar is full at 0 s and empty at 5 s (a miss counts as 5 s)
const PRIOR = 0.25, PRIOR_WEIGHT = 0.5, RECENCY = 0.7, MAX_S = 365, MATURE_S = 21;

export function quality(l) {
  if (!l.ok) return 0;
  const sec = l.ms > 0 ? l.ms / 1000 : 4;
  let q = 0.45 + 0.55 * Math.exp(-Math.max(0, sec - 1.5) / 6);
  q *= Math.pow(0.9, Math.min(4, l.replays || 0));
  return l.mode === "quiz" ? q * 0.8 : q;
}
export const recall = (days, S) => 1 / (1 + Math.max(0, days) / (9 * S));

export function nextStability(S, days, l) {
  const q = quality(l);
  if (!S) return l.ok ? 0.5 + 13 * q ** 4 : 0.2; // named at once at the first hearing: it was known long before the game, so it can wait two weeks
  if (!l.ok) return Math.max(0.2, Math.min(3, S * 0.25));
  const spacing = Math.min(1.5, (1 - recall(days, S)) * 10); // 1 when the song was due, near 0 right after an answer
  return Math.min(MAX_S, Math.max(0.5 + 0.5 * q, S * (1 + (0.6 + 2.4 * q) * spacing)));
}

/** Map: song id -> {score, first, n, ok, S, R, last, due, avgSec, bestMs, lastOk, weak}. `alias` maps ids of merged duplicates. */
export function knowledge(log, now = Date.now(), alias = {}) {
  const per = new Map();
  for (const l of log) {
    const id = alias[l.id] || l.id, arr = per.get(id);
    if (arr) arr.push(l); else per.set(id, [l]);
  }
  const out = new Map();
  for (const [id, arr] of per) {
    arr.sort((x, y) => x.t - y.t);
    let S = 0, prev = 0, sw = PRIOR_WEIGHT, sq = PRIOR * PRIOR_WEIGHT, ok = 0, bestMs = 0;
    arr.forEach((l, i) => {
      S = nextStability(S, (l.t - prev) / DAY, l);
      prev = l.t;
      const w = Math.pow(RECENCY, arr.length - 1 - i);
      sw += w; sq += w * quality(l);
      if (l.ok) { ok++; if (l.ms > 0 && (!bestMs || l.ms < bestMs)) bestMs = l.ms; }
    });
    const R = recall((now - prev) / DAY, S);
    const settled = 0.7 + 0.3 * Math.min(1, Math.log1p(S) / Math.log1p(MATURE_S));
    const score = (sq / sw) * R * settled;
    const recent = arr.slice(-10);
    const avgSec = recent.reduce((a, l) => a + (l.ok && l.ms > 0 ? Math.min(SPEED_SCALE, l.ms / 1000) : SPEED_SCALE), 0) / recent.length;
    const lastOk = arr[arr.length - 1].ok;
    out.set(id, { score, first: quality(arr[0]), n: arr.length, ok, S, R, last: prev, due: prev + S * DAY, avgSec, bestMs, lastOk, weak: !lastOk || score < BANDS[2][0] });
  }
  return out;
}

export const BANDS = [[0.8, "Напам’ять", "k4"], [0.6, "Добре", "k3"], [0.35, "Так собі", "k2"], [0, "Слабо", "k1"]];
export const bandOf = (score) => BANDS.find(([t]) => score >= t);
export const speedClass = (sec) => (sec <= 1.5 ? "k4" : sec <= 2.5 ? "k3" : sec <= 3.5 ? "k2" : "k1");

/**
 * Share of the songs the person would name right now; well-known ones count more, since the show plays those.
 * Many hits are known long before they come up here, so a song that hasn't been played yet isn't taken for unknown: it counts
 * as much as the first hearings of similar songs (same side, close in popularity) were worth. Little evidence counts as little.
 * `among` are the songs that evidence comes from: for a part of a list it is the whole list, so that the parts add up to it.
 */
const CAUTION = 5; // the estimate starts as if five similar songs had been missed
export function readiness(songs, know, among = songs) {
  const kind = (s) => (s.world ? 10 : 0) + s.pop, heard = Array(20).fill(0), worth = Array(20).fill(0);
  for (const s of among) { const k = know.get(s.id); if (k) { heard[kind(s)]++; worth[kind(s)] += k.first; } }
  const guess = heard.map((_, i) => {
    let sum = 0, all = CAUTION;
    for (let from = i < 10 ? 0 : 10, j = from; j < from + 10; j++) { const near = 1 / (1 + Math.abs(i - j)); sum += near * worth[j]; all += near * heard[j]; }
    return sum / all;
  });
  let sum = 0, all = 0;
  for (const s of songs) { const w = 1 + s.pop / 3, k = know.get(s.id); all += w; sum += w * (k ? k.score : guess[kind(s)]); }
  return all ? sum / all : 0;
}

// ---------- which part of a song to play ----------
export const CLIP_MIN = 5; // seconds of music without vocals that are enough to guess from
const MARGIN = 1;          // stop this long before the first sung line: breaths and pick-up notes start early
const introLen = (s) => (s.orig && s.vocalMs ? s.vocalMs / 1000 - MARGIN : 0);
const goodBreaks = (s) => (s.orig ? s.breaks || [] : []).filter(([a, b]) => (b - a) / 1000 - MARGIN >= CLIP_MIN);

/**
 * Every playable part, best first: {kind, key, vid, start, end}. `end` is null when nothing has to be cut:
 * a backing track has no vocals, so it may play to its end. The original recording always stops before the
 * singing starts, otherwise the words give the answer away.
 * opts: cap (seconds, -1 = to the end), off ({key: seconds} nudges), dead (Set of video ids that don't play).
 */
export function clipsOf(s, { cap = -1, off = {}, dead } = {}) {
  const win = cap > 0 ? cap : 0, list = [];
  const add = (kind, key, vid, start, stop) => {
    if (dead && dead.has(vid)) return;
    start = Math.max(0, start + (off[key] || 0));
    let end = stop == null ? null : Math.max(stop, start + 2);
    if (win) end = Math.min(end == null ? Infinity : end, start + win);
    list.push({ kind, key, vid, start, end });
  };
  if (s.inst) s.inst.starts.forEach((t, i) => add("chorus", i ? "c" + (i + 1) : "c", s.inst.vid, t, null));
  const intro = introLen(s), span = win || 15;
  if (intro >= CLIP_MIN) {
    add("intro", "i-end", s.orig, Math.max(0, intro - span), intro);
    if (intro > span + 3) add("intro", "i-start", s.orig, 0, span);
  }
  const hook = s.breaks && s.hook != null ? s.breaks[s.hook] : null;
  const mids = goodBreaks(s);
  for (const b of mids.includes(hook) ? [hook, ...mids.filter((x) => x !== hook)] : mids)
    add("mid", "m-" + b[0], s.orig, b[0] / 1000, b[1] / 1000 - MARGIN);
  if (s.inst) add("start", "b0", s.inst.vid, 0, null);
  return list;
}
export const isPlayable = (s, dead) => clipsOf(s, { dead }).length > 0;

/** The part to start with: the one that worked for this song before, else what the player chose in the settings. */
export function chooseClip(s, { part = "chorus", pref, rnd = Math.random, ...opts } = {}) {
  const all = clipsOf(s, opts), of = (kind) => all.find((x) => x.kind === kind);
  const saved = pref && all.find((x) => x.key === pref);
  if (saved) return saved;
  const chorus = of("chorus"), intro = of("intro"), mid = of("mid");
  if (part === "intro") return intro || of("start") || all[0];
  if (part === "middle") return mid || all.find((x) => x.key === "c2") || all[0];
  if (part === "mix") { const opt = [chorus, intro, mid].filter(Boolean); return opt[(rnd() * opt.length) | 0] || all[0]; }
  return chorus || intro || mid || all[0];
}

// ---------- what to play next ----------
const AGAIN_AFTER = 5, CONFIRM_AFTER = 14; // a missed song returns after 5 others, then once more after 14
const REST = 3 * 36e5;                     // a weak song isn't asked again by a new session for 3 hours

export function shuffle(a, rnd = Math.random) {
  for (let i = a.length - 1; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * Chooses songs for one session.
 *  - Two Ukrainian songs for every foreign one, in every three songs, while both kinds are left.
 *  - A missed song comes back in the same session, and once more after it was named.
 *  - Songs whose time to repeat has come are mixed with new ones (3 : 2); better-known new songs come first.
 *  - When neither is left, the songs closest to being forgotten.
 * focus: "mix" | "new" | "review".
 */
export class Picker {
  constructor(songs, know, { now = Date.now(), focus = "mix", repeat = true, rnd = Math.random } = {}) {
    Object.assign(this, { rnd, focus, repeat, turn: 0, bag: [], again: [] });
    const left = { ua: { due: [], fresh: [], early: [] }, world: { due: [], fresh: [], early: [] } };
    for (const s of songs) {
      const k = know.get(s.id), side = left[s.world ? "world" : "ua"];
      if (!k) { if (focus !== "review") side.fresh.push([s.pop / 9 + rnd() * 1.3, s]); }
      else if (focus === "new") continue;
      else if (k.due <= now || (k.weak && now - k.last > REST)) side.due.push([(k.weak ? 0.6 : 0) + (1 - k.R) * 2 + rnd() * 0.5, s]);
      else side.early.push([1 - k.R + rnd() * 0.02, s]);
    }
    for (const side of Object.values(left)) for (const q of Object.values(side)) { q.sort((a, b) => a[0] - b[0]); q.forEach((x, i) => { q[i] = x[1]; }); }
    this.left = left; // every queue is taken from its end
  }

  get size() { let n = this.again.length; for (const side of Object.values(this.left)) for (const q of Object.values(side)) n += q.length; return n; }

  _slot() {
    const has = (r) => Object.values(this.left[r]).some((q) => q.length);
    if (!this.bag.length) this.bag = shuffle(["ua", "ua", "world"], this.rnd);
    const r = this.bag.pop(), other = r === "ua" ? "world" : "ua";
    return has(r) || this.again.some((a) => a.region === r && a.at <= this.turn) || !has(other) ? r : other;
  }

  /** {song, why: "again" | "due" | "new" | "early"} or null when everything has been played. */
  next() {
    this.turn++;
    const region = this._slot();
    const ready = this.again.filter((a) => a.at <= this.turn);
    const due = ready.find((a) => a.region === region) || ready.find((a) => a.at <= this.turn - 3);
    if (due) return this._take(due);
    const side = this.left[region];
    const wantDue = side.due.length && (!side.fresh.length || this.rnd() < 0.6);
    const [q, why] = wantDue ? [side.due, "due"] : side.fresh.length ? [side.fresh, "new"] : [side.early, "early"];
    if (q.length) return { song: q.pop(), why };
    return this.again.length ? this._take(this.again.reduce((a, b) => (a.at <= b.at ? a : b))) : null;
  }

  _take(a) { this.again.splice(this.again.indexOf(a), 1); return { song: a.song, why: "again", step: a.step }; }

  /** Tell the picker how a song went; returns a function that takes the answer back. */
  answered(song, ok, item = {}) {
    const before = this.again.slice();
    this.again = this.again.filter((a) => a.song !== song);
    if (this.repeat) {
      const region = song.world ? "world" : "ua";
      if (!ok) this.again.push({ song, region, at: this.turn + AGAIN_AFTER, step: 1 });
      else if (item.why === "again" && item.step === 1) this.again.push({ song, region, at: this.turn + CONFIRM_AFTER, step: 2 });
    }
    return () => { this.again = before; };
  }

  /** A song that can't be played now: leave it for another session. */
  drop(song) { this.again = this.again.filter((a) => a.song !== song); }
}

/** Three wrong answers for "4 варіанти" that don't give the right one away: same side, close in years, other artists. */
export function distractors(song, songs, rnd = Math.random) {
  const lead = (a) => a.toLowerCase().split(/ feat\. | & |, /)[0];
  const fits = songs.filter((x) => x.id !== song.id && x.world === song.world && lead(x.artist) !== lead(song.artist) && x.title.toLowerCase() !== song.title.toLowerCase());
  const out = [];
  for (const span of [4, 9, 100]) {
    for (const x of shuffle(fits.filter((x) => Math.abs(x.year - song.year) <= span), rnd)) {
      if (out.length === 3) return out;
      if (!out.some((o) => o.id === x.id || lead(o.artist) === lead(x.artist))) out.push(x);
    }
  }
  return out;
}

// ---------- statistics ----------
const dayStart = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const median = (a) => { if (!a.length) return 0; const b = [...a].sort((x, y) => x - y); return b[b.length >> 1]; };

/** Totals of a stretch of the log: {n, ok, ms} with the median time of right answers. */
export function totals(log, from = 0, to = Infinity) {
  let n = 0, ok = 0; const ms = [];
  for (const l of log) if (l.t >= from && l.t < to) { n++; if (l.ok) { ok++; if (l.ms > 0) ms.push(l.ms); } }
  return { n, ok, ms: median(ms) };
}

/** One entry per day, oldest first, today last: {day, n, ok}. */
export function daily(log, days, now = Date.now()) {
  const out = [], idx = new Map();
  const d = new Date(dayStart(now)); d.setDate(d.getDate() - days + 1);
  for (let i = 0; i < days; i++) { const day = d.getTime(); idx.set(day, i); out.push({ day, n: 0, ok: 0 }); d.setDate(d.getDate() + 1); }
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i].t < out[0].day) break; // the log is in time order
    const e = out[idx.get(dayStart(log[i].t))];
    if (e) { e.n++; if (log[i].ok) e.ok++; }
  }
  return out;
}

/** Days in a row with at least one answer, counting today or, before today's first answer, up to yesterday. */
export function streak(log, now = Date.now()) {
  const days = new Set(log.map((l) => dayStart(l.t)));
  const d = new Date(dayStart(now));
  if (!days.has(d.getTime())) d.setDate(d.getDate() - 1);
  let n = 0;
  while (days.has(d.getTime())) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

// ---------- song list file ----------
/** songs.min.json rows -> song objects. See pipeline/finalize.py for the row layout. */
export function unpack(file) {
  return file.songs.map((r) => ({
    id: r.i, artist: r.a, title: r.t, feat: r.f || "", year: r.y, cover: r.c, pop: r.p || 0, world: !!r.w,
    orig: r.o || null, vocalMs: r.v || 0, breaks: r.b || [], hook: r.h ?? null, chorusAt: r.s ?? null,
    inst: r.k ? { vid: r.k[0], starts: r.k[1] } : null,
    names: [r.a, r.t, r.f, r.q, (r.a + " " + r.t).replace(/[^\p{L}\p{N}\s]/gu, "")].filter(Boolean).join(" "), // also without punctuation: "ACDC"
  }));
}
export const coverUrl = (hash, size) => `https://cdn-images.dzcdn.net/images/cover/${hash}/${size}x${size}-000000-80-0-0.jpg`;

// ---------- search ----------
const LETTERS = Object.fromEntries("а a,б b,в v,г h,ґ g,д d,е e,є e,ё e,ж zh,з z,и y,і i,ї i,й i,к k,л l,м m,н n,о o,п p,р r,с s,т t,у u,ф f,х h,ц ts,ч ch,ш sh,щ shch,ь ,ъ ,ы y,э e,ю iu,я ia"
  .split(",").map((x) => x.split(" ")));
/** One loose Latin spelling for both alphabets: "Океан Ельзи" = "Okean Elzy", "Джамала" = "Jamala", "Beyoncé" = "beyonce". */
export function spell(text) {
  return text.toLowerCase().replace(/дж/g, "j").replace(/ьо/g, "io").replace(/[а-яёєіїґ]/g, (c) => LETTERS[c] ?? c)
    .normalize("NFKD").replace(/[\u0300-\u036f'’ʼ`ʹ]/g, "").replace(/\$/g, "s").replace(/!(?=\w)/g, "i").replace(/[^a-z0-9]+/g, " ")
    .replace(/ch/g, "4").replace(/ph/g, "f").replace(/[cq]/g, "k").replace(/x/g, "ks").replace(/kh/g, "h").replace(/w/g, "v").replace(/[yj]/g, "i")
    .replace(/(.)\1+/g, "$1").trim();
}
const KEYS = Object.fromEntries([..."qwertyuiop[]asdfghjkl;'zxcvbnm,."].map((c, i) => [c, [..."йцукенгшщзхїфівапролджєячсмитьбю"][i]]));
/** The songs that hold every word of the query, in either alphabet, also when it was typed with the wrong keyboard layout. */
export function search(songs, query) {
  const find = (q) => { const words = spell(q).split(" ").filter(Boolean); return words.length ? songs.filter((s) => { s.key ??= spell(s.names); return words.every((w) => s.key.includes(w)); }) : []; };
  if (!query.trim()) return songs;
  const found = find(query);
  return found.length || /[^\x20-\x7e]/.test(query) ? found : find([...query.toLowerCase()].map((c) => KEYS[c] ?? c).join(""));
}

// ---------- words ----------
export const decadeOf = (y) => Math.floor(y / 10) * 10;
export const decadeLabel = (d) => (d < 2000 ? `${d % 100}-ті` : d === 2000 ? "2000-ні" : `${d}-ті`);
export function plural(n, one, few, many) {
  const a = n % 10, b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
}
export const seconds = (ms) => (ms / 1000).toFixed(1).replace(".", ",") + " с";
