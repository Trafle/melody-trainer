// One game: what sounds now, what was answered, what comes next.
import { Picker, distractors, shuffle, totals, bandOf, speedClass, seconds, plural, coverUrl, SPEED_SCALE } from "./core.js";
import { data, marks, mark, set, addAnswer, removeAnswer, saveFailed } from "./store.js";
import { songs, selection, know, knowOne, clipFor, clipsFor, originalClip, markDead } from "./pool.js";
import { Player } from "./player.js";
import { $, $$, h, icon, setIcon, toast, open, close, anyOpen, buzz, setCover, whenNext } from "./ui.js";

const SPRINT_MS = 60000;                 // counts music only: loading and answers don't eat into it
const STAY = { ok: 4000, miss: 8000 };   // how long the answer stays before the next song; longer after a miss, to learn it
const STAY_QUIZ = { ok: 2200, miss: 6000 }, STAY_SPRINT = { ok: 1200, miss: 1500 };
const LISTEN_MS = 20000;                 // how much of each song plays when a list is just listened to
const MAX_FAILS = 4;                     // so many songs in a row that don't play mean the problem isn't the songs
const DOUBLE_TAP = 350, IMPATIENT = 700; // a second tap this soon belongs to the first one; waiting for sound longer than this feels long

let S = null; // the current game
let leave = () => {}, showSong = () => {};
const ui = {};
for (const id of ["tally", "streak", "clock", "veil", "veilText", "veilBtn", "speed", "timer", "hint", "last", "guess", "answer", "cover", "ansTitle", "ansArtist", "verdict", "after", "favBtn", "options", "duo", "noBtn", "yesBtn", "fill", "pauseBtn", "replayBtn", "otherBtn", "moreBtn", "history", "trailH", "menuBody"]) ui[id] = $("#" + id);

const P = new Player(["yt0", "yt1"], {
  change: paintPause,
  started: onStarted,
  finished: () => {
    if (S?.item.phase !== "guess") { if (S?.mode === "listen") advance(); }
    else if (S.mode === "sprint") P.replay(); // a short part goes round, so the minute doesn't stand still
    else veil("still", "Хто це?");
  },
  failed: onFailed,
  spoiled: onSpoiled,
  blocked: () => veil("tap", "Торкнись тут, щоб увімкнути звук"),
  slow: () => { if (S && !P.started && !ui.veil.classList.contains("tap")) veil("load", "Інтернет повільний, ще трохи…"); },
});

export const active = () => S;
export const warmUp = () => P.init().catch(() => {}); // a failure is shown when someone actually starts a game
export const setVolume = (v) => { P.setVolume(v); };

// ---------- start and finish ----------
/** Starts a game. list: songs to choose from (default: the filters). Mode "listen" plays the originals in order with the answers shown. */
export function start({ mode = data.settings.mode, list = selection(), label = "", focus = data.settings.focus } = {}) {
  if (mode === "mistakes") { const k = know(); list = list.filter((s) => k.get(s.id)?.weak); focus = "mix"; }
  if (!list.length) return false;
  if (S) P.stop();
  asleep = false; onReturn = null;
  S = { id: Date.now(), mode, label, again: { mode, list, label, focus }, list, at: 0, item: null, next: null, done: [], left: SPRINT_MS, fails: 0, held: false };
  if (mode !== "listen") S.picker = new Picker(list, know(), { focus, repeat: mode !== "sprint" });
  P.setVolume(data.settings.volume);
  document.body.dataset.mode = mode;
  ui.history.replaceChildren();
  ui.trailH.textContent = mode === "listen" ? "Черга" : "Ця сесія";
  stayAwake(true);
  advance();
  return true;
}

export function finish() {
  if (!S) return leave();
  const game = S;
  stopTimers();
  P.stop();
  stayAwake(false);
  S = null;
  leave(game.done.length ? game : null);
}

/** What to play of a song: listening is for learning it, so there the original comes first. */
const clipOf = (song) => (S.mode === "listen" && originalClip(song)) || clipFor(song);

/** The next song to play, or null when the selection is used up. */
function draw() {
  for (;;) {
    const pick = S.mode === "listen" ? (S.list[S.at] && { song: S.list[S.at], at: S.at++ }) : S.picker.next();
    if (!pick) return null;
    const clip = clipOf(pick.song);
    if (clip) return { ...pick, clip, phase: "guess", ms: 0, replays: 0 };
  }
}

function advance() {
  stopTimers();
  if (S.mode === "sprint" && S.left <= 0) return finish();
  const item = S.next || draw();
  S.next = null; S.held = false;
  if (!item) return finish();
  S.item = item;
  turned();
  item.before = know().get(item.song.id)?.score ?? null;
  paintTally();
  if (S.mode === "listen") { item.phase = "answer"; paintAnswer(); paintQueue(); } else paintGuess();
  play(item.clip);
}

function play(clip) {
  if (S.item.phase === "guess") veil("load", ""); else veil("off"); // a prepared song sounds at once: no words for that moment
  if (asleep) { onReturn = () => play(clip); return; }
  clearTimeout(lateTimer);
  lateTimer = setTimeout(late, IMPATIENT);
  P.play(clip).catch(() => trouble("Не вдалося з’єднатися з YouTube"));
}

/** It takes long enough to notice. */
function late() {
  if (S?.item.phase === "guess" && !P.started && ui.veil.classList.contains("load")) veil("load", "Завантажую…");
  offerSkip();
}
/** Until something is heard, the left button leaves the song without a score. */
function offerSkip() { if (S?.item.phase === "guess" && !heard()) button(ui.noBtn, "Пропустити", ""); }

/** Nothing can be played: say why and offer to try again. */
function trouble(text) {
  stopTimers();
  P.stop();
  offerSkip();
  veil("trouble", navigator.onLine === false ? "Немає інтернету. Музика грає з YouTube, тож без нього ніяк" : text);
}
export function retry() {
  if (!S || !ui.veil.classList.contains("trouble")) return;
  S.fails = 0;
  play(S.item.clip);
}

function onStarted() {
  if (!S) return P.stop();
  if (asleep) return P.pause(); // it was still loading when the player left; back() starts it again
  S.fails = 0;
  if (S.item.phase === "answer") { P.release(); if (S.mode === "listen" && !S.held) hold(false); }
  else {
    if (ui.yesBtn.disabled) { ui.yesBtn.disabled = false; button(ui.noBtn, "Не знаю", ""); turned(); } // the first sound of this song
    if (anyOpen()) { P.pause(); S.paused = S.item; } else { veil("on", partName()); loop(); }
  }
  if (!S.next) prepare();
}

const partName = () => ({ chorus: "Приспів без слів", intro: "Вступ", mid: "Програш", start: "Початок пісні" })[S.item.clip.kind];

/** Chooses the next song early and lets the second player buffer it. */
function prepare(tries = 5) {
  if (!P.canPrime || tries <= 0) return;
  S.next ||= draw();
  if (S.next) P.prime(S.next.clip);
}
function onSpoiled(clip, gone) {
  if (gone && navigator.onLine !== false) markDead(clip.vid);
  if (!S?.next || S.next.clip !== clip) return;
  const other = gone && clipOf(S.next.song);
  if (other) S.next.clip = other; else S.next = null;
  prepare(3);
}
function onFailed(clip, gone) {
  if (!S) return;
  if (navigator.onLine === false) return trouble(); // not the video's fault
  if (gone) markDead(clip.vid);
  const { item } = S;
  if (clip !== item.clip) { toast(clip.kind === "original" ? "Оригінал зараз недоступний" : "Цей запис зараз недоступний"); ui.otherBtn.disabled = true; return; } // it was only an extra
  if (!gone && !item.retried) { item.retried = true; return play(clip); }
  const other = gone && clipOf(item.song);
  if (other) { item.clip = other; return play(other); }
  if (++S.fails >= MAX_FAILS) return trouble("YouTube зараз не відтворює відео");
  if (item.phase === "guess" || S.mode === "listen") advance();
}

// ---------- answering ----------
// The same two buttons mean one thing before the answer and another after it, and the next song starts at once. So a tap
// right after they changed is a double tap, or was meant for the song before: it must not record anything.
let turnedAt = 0, lateTimer = 0;
const turned = () => { turnedAt = performance.now(); };
const tooSoon = () => S.mode !== "listen" && performance.now() - turnedAt < DOUBLE_TAP;

function settle(ok) {
  const { item } = S;
  if (item.phase !== "guess") return;
  cancelAnimationFrame(raf);
  item.phase = "answer";
  turned();
  item.ms += P.heardMs;
  S.left -= item.ms;
  record(item, ok);
  if (totals(data.log, new Date().setHours(0, 0, 0, 0)).n === data.settings.goal) toast("Мету на сьогодні виконано!");
  S.done.push(item);
  P.release();
  buzz(ok ? 15 : [10, 40, 10]);
  paintAnswer(); paintTally(); addTrail(item);
  hold(false);
}
const heard = () => P.started || S.item.ms > 0; // an answer before the first sound would mean nothing

function record(item, ok) {
  item.ok = ok;
  const answer = { id: item.song.id, ok, ms: item.ms, t: Date.now(), mode: S.mode, part: item.clip.kind };
  if (item.replays) answer.replays = item.replays;
  if (S.mode === "sprint") answer.s = S.id; // answers of one sprint belong together
  item.entry = addAnswer(answer);
  item.takeBack = S.picker.answered(item.song, ok, item);
  if (ok && item.switched) mark(item.song.id, { clip: item.clip.key }); // this part works for this song: start with it next time
  if (saveFailed) toast("Браузер не дає зберегти прогрес на цьому пристрої. Звільни місце або увійди через Google");
}
/** Turns a recorded answer into its opposite. */
function flip(item) {
  turned();
  removeAnswer(item.entry);
  item.takeBack();
  record(item, !item.ok);
  paintTally(); addTrail(item);
}
function flipThis() {
  flip(S.item);
  paintAnswer();
  hold(false, S.item.ok ? 2500 : 5000);
}
function flipLast() {
  const item = S.item.phase === "answer" ? S.item : S.done[S.done.length - 1];
  if (S.mode === "listen" || S.mode === "quiz" || !item || tooSoon()) return; // in the quiz there is nothing to argue about
  if (item === S.item) return flipThis();
  flip(item);
  paintLast();
  toast(`${item.song.artist} — ${item.song.title}: ${item.ok ? "вгадано" : "не вгадано"}`);
}

// Left and right mean the same everywhere: buttons, arrows and swipes.
function left() {
  if (S.mode === "listen") return previous();
  if (S.mode === "quiz" || tooSoon()) return;
  if (S.item.phase === "answer") flipThis(); else if (heard()) settle(false); else skip(); // a song that hasn't sounded isn't a miss
}
function right() {
  if (tooSoon()) return;
  if (S.item.phase === "answer") advance(); else if (S.mode !== "quiz" && heard()) settle(true);
}
function previous() { if (S.item.at) jump(S.item.at - 1); }
/** While listening: to any song of the queue. */
function jump(at) { S.at = at; S.next = null; advance(); }
function skip() { S.picker?.drop(S.item.song); advance(); }

function choose(song, button) {
  if (S.item.phase !== "guess" || !heard() || tooSoon()) return;
  const ok = song.id === S.item.song.id;
  for (const b of ui.options.children) { b.classList.toggle("right", +b.dataset.id === S.item.song.id); b.disabled = true; }
  if (!ok) button.classList.add("wrong");
  settle(ok);
}

// ---------- going on by itself ----------
let stayTimer = 0;
/** hold(true) keeps the answer on screen; hold(false) starts the countdown to the next song. */
function hold(on, ms) {
  clearTimeout(stayTimer);
  ui.fill.style.animation = "none";
  if (!S || S.item.phase !== "answer") return;
  S.held = on;
  const own = S.mode === "sprint" ? STAY_SPRINT : S.mode === "quiz" ? STAY_QUIZ : STAY;
  if (on || (S.mode !== "sprint" && data.settings.auto === false) || anyOpen() || asleep) return;
  if (S.mode === "listen") { if (S.list.length < 2 || !P.started) return; ms = LISTEN_MS; }
  ms ||= S.item.ok ? own.ok : own.miss;
  void ui.fill.offsetWidth; // restarts the animation
  ui.fill.style.animation = `fill ${ms}ms linear forwards`;
  stayTimer = setTimeout(advance, ms);
}
function stopTimers() { cancelAnimationFrame(raf); clearTimeout(stayTimer); clearTimeout(lateTimer); ui.fill.style.animation = "none"; }

let raf = 0, shown = "";
function loop() {
  cancelAnimationFrame(raf);
  const frame = () => {
    if (!S || S.item.phase !== "guess" || !P.playing) return;
    P.checkCut();
    paintTime(S.item.ms + P.heardMs);
    if (S.mode === "sprint" && S.left - S.item.ms - P.heardMs <= 0) return finish();
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
}
function paintTime(ms) {
  const text = (ms / 1000).toFixed(1).replace(".", ",");
  if (text === shown) return;
  shown = text;
  ui.timer.textContent = text;
  ui.speed.style.transform = `scaleX(${Math.max(0, 1 - ms / 1000 / SPEED_SCALE)})`;
  ui.speed.className = speedClass(ms / 1000);
  if (S.mode === "sprint") ui.clock.textContent = Math.ceil(Math.max(0, S.left - ms) / 1000) + " с";
  if (ms > 12000 && !ui.hint.textContent && !ui.otherBtn.disabled) ui.hint.textContent = "Не йде? Спробуй «Інший шматок»";
}

// ---------- picture ----------
function veil(state, text) {
  ui.veil.className = "veil " + state;
  if (text != null) ui.veilText.textContent = text;
  ui.veilBtn.hidden = state !== "trouble";
}
function button(el, text, cls) { $("span", el).textContent = text; el.className = "btn " + cls; }

function paintGuess() {
  const { item } = S, quiz = S.mode === "quiz";
  ui.guess.hidden = false; ui.answer.hidden = true;
  ui.options.hidden = !quiz; ui.duo.hidden = quiz;
  ui.noBtn.hidden = false;
  button(ui.noBtn, "Не знаю", ""); button(ui.yesBtn, "Знаю!", "yes");
  ui.noBtn.disabled = false; ui.yesBtn.disabled = true; // until the first sound
  $("span", ui.otherBtn).textContent = "Інший шматок"; setIcon(ui.otherBtn, "swap");
  ui.otherBtn.disabled = clipsFor(item.song).length < 2;
  ui.hint.textContent = data.log.length < 6 ? (quiz ? "Що це за пісня?" : "Назви пісню вголос і тисни «Знаю!»") : "";
  shown = ""; paintTime(0);
  paintLast();
  if (quiz) paintOptions();
}
function paintOptions() {
  const { song } = S.item;
  const all = shuffle([song, ...distractors(song, songs)]);
  ui.options.replaceChildren(...all.map((o, i) => h("button", { type: "button", "data-id": o.id, onclick: (e) => choose(o, e.currentTarget) },
    h("kbd", null, String(i + 1)), h("span", null, h("b", null, o.title), h("small", null, o.artist)))));
}
/** The previous answer stays at hand, so a slip is fixed with one tap. */
function paintLast() {
  const item = S.done[S.done.length - 1];
  ui.last.hidden = !item || S.mode === "quiz";
  if (ui.last.hidden) return;
  ui.last.className = "last " + (item.ok ? "ok" : "miss");
  ui.last.replaceChildren(icon(item.ok ? "check" : "x"), h("span", null, `${item.song.artist} — ${item.song.title}`), h("small", null, "виправити"));
}

function paintAnswer() {
  const { item } = S, { song } = item, listen = S.mode === "listen";
  veil("off");
  ui.guess.hidden = true; ui.answer.hidden = false;
  setCover(ui.cover, song.cover && coverUrl(song.cover, 250));
  ui.ansTitle.textContent = song.title;
  ui.ansTitle.classList.toggle("long", song.title.length > 22);
  ui.ansArtist.textContent = [song.artist + (song.feat ? ` і ${song.feat}` : ""), song.year].filter(Boolean).join(" · ");
  ui.favBtn.setAttribute("aria-pressed", String(!!marks(song.id).fav));
  const k = knowOne(song.id), pct = (x) => Math.round(x * 100) + " %";
  if (listen) {
    ui.verdict.className = "verdict";
    ui.verdict.textContent = k ? `Знання ${pct(k.score)} · вгадано ${k.ok} з ${k.n}` : "Ще не грали";
    ui.after.textContent = `${item.at + 1} з ${S.list.length}`;
  } else {
    ui.verdict.className = "verdict " + (item.ok ? "ok" : "miss");
    ui.verdict.replaceChildren(icon(item.ok ? "check" : "x"), item.ok ? `Вгадано за ${seconds(item.ms)}` : "Не вгадано");
    const level = item.before == null ? `Нова · знання ${pct(k.score)}` : !item.ok && k.score > item.before ? `Знання ${pct(k.score)}` // the answer has just been shown, but a miss must not look like a gain
      : `Знання ${Math.round(item.before * 100)} → ${pct(k.score)}`;
    const back = S.picker.repeat && S.picker.again.some((a) => a.song === song) ? "ще раз за кілька пісень" : `знову ${whenNext(k.due)}`;
    ui.after.textContent = `${level} · ${back}`;
  }
  ui.duo.hidden = false;
  ui.options.hidden = S.mode !== "quiz";
  ui.noBtn.hidden = S.mode === "quiz";
  if (listen) { button(ui.noBtn, "Попередня", ""); ui.noBtn.disabled = !item.at; }
  else { button(ui.noBtn, item.ok ? "Не вгадано" : "Таки знаю", item.ok ? "bad" : "good"); ui.noBtn.disabled = false; }
  button(ui.yesBtn, "Далі", "yes"); ui.yesBtn.disabled = false;
  paintOther(item.clip);
}
/** After the answer this button switches between the backing track and the original with the singer. */
function paintOther(now) {
  const { song } = S.item, sung = now.kind === "original";
  $("span", ui.otherBtn).textContent = sung ? "Без слів" : "Оригінал"; setIcon(ui.otherBtn, sung ? "swap" : "mic");
  ui.otherBtn.disabled = !(sung ? clipFor(song) : originalClip(song));
}
function paintTally() {
  const n = S.done.length, ok = S.done.filter((x) => x.ok).length;
  ui.tally.textContent = S.mode === "listen" ? S.label || "Прослуховування" : n ? `${ok} з ${n}` : S.label || { free: "Тренування", quiz: "4 варіанти", mistakes: "Помилки", sprint: "Спринт" }[S.mode];
  let run = 0;
  for (let i = n - 1; i >= 0 && S.done[i].ok; i--) run++;
  ui.streak.hidden = run < 3;
  $("span", ui.streak).textContent = run;
  ui.clock.textContent = S.mode === "sprint" ? Math.ceil(Math.max(0, S.left) / 1000) + " с" : "";
}
function paintPause() {
  const on = P.going;
  $("span", ui.pauseBtn).textContent = on ? "Пауза" : "Грати";
  setIcon(ui.pauseBtn, on ? "pause" : "play");
  if (!S || S.item.phase !== "guess" || !P.started) return;
  if (P.playing) { if (!ui.veil.classList.contains("on")) veil("on", partName()); loop(); }
  else if (!on && !P.cut) veil("still", "Пауза");
}
// On wide screens there is a column at the side: the answers of this session, or while listening the songs that come next.
const sideRow = (song, cls, mark, right, run) => h("li", null, h("button.row-song", { type: "button", "aria-current": cls === "now" && "true", onclick: run },
  h("span.mark." + cls, null, mark && icon(mark)), h("span.names", null, h("b", null, song.title), h("small", null, song.artist)), h("span.num", null, right)));
function addTrail(item) {
  const row = sideRow(item.song, item.ok ? "ok" : "miss", item.ok ? "check" : "x", item.ok ? seconds(item.ms) : "", () => showSong(item.song));
  if (item.row?.isConnected) item.row.replaceWith(row); else ui.history.prepend(row);
  item.row = row;
}
function paintQueue() {
  const now = S.item.at, from = Math.max(0, now - 2), focused = ui.history.contains(document.activeElement);
  ui.history.replaceChildren(...S.list.slice(from, from + 40).map((s, i) => sideRow(s, from + i === now ? "now" : "then", from + i === now && "play", "", () => jump(from + i))));
  ui.history.scrollTop = 0; // the song that plays is among the first rows
  if (focused) $("[aria-current]", ui.history).focus(); // the row that was pressed is a new element now
}

// ---------- the current song ----------
/** Nothing has sounded yet: the browser is waiting for a tap, and this may be it, or the loading failed. */
function wake() { if (ui.veil.classList.contains("tap")) P.resume(); else retry(); }
function togglePause() {
  if (!P.started) return wake();
  if (P.going) { P.pause(); hold(true); } else P.resume();
}
function replay() {
  if (!P.started) return wake();
  if (S.item.phase === "guess") S.item.replays++; else hold(true);
  if (P.clip === S.item.clip) P.replay(); else play(S.item.clip);
}
function other() {
  const { item } = S;
  if (item.phase === "answer") {
    const o = P.clip?.kind === "original" ? clipFor(item.song) : originalClip(item.song);
    if (o) { hold(true); play(o); paintOther(o); }
    return;
  }
  const all = clipsFor(item.song), i = all.findIndex((c) => c.key === item.clip.key), silent = !heard();
  if (all.length < 2) return;
  switchTo(all[(i + 1) % all.length]);
  if (!silent) { item.switched = true; item.replays++; } // left for loading too long, it says nothing about the song
}
function switchTo(clip) {
  const { item } = S;
  if (item.phase === "guess") item.ms += P.heardMs;
  item.clip = clip;
  play(clip);
}
function nudge(sec) {
  const { item } = S, { key } = item.clip, off = marks(item.song.id).off || {};
  mark(item.song.id, { off: { ...off, [key]: Math.max(-60, Math.min(60, (off[key] || 0) + sec)) } });
  const clip = [...clipsFor(item.song), originalClip(item.song)].find((c) => c?.key === key);
  if (item.phase === "answer") hold(true);
  if (clip) switchTo(clip);
  toast(`Тепер ця пісня починається на ${Math.abs(sec)} с ${sec < 0 ? "раніше" : "пізніше"}`);
}
/** The recording is unusable (words can be heard, or it's another song): never play it again for this song. */
function report(kind) {
  const { item } = S, { song } = item, { vid } = P.clip || item.clip; // the one that sounds now
  mark(song.id, { rep: { ...marks(song.id).rep, [vid]: kind } });
  toast("Дякую! Цей запис більше не гратиме", { label: "Повернути", run: () => mark(song.id, { rep: { ...marks(song.id).rep, [vid]: false } }) });
  const next = item.phase === "guess" && clipFor(song);
  if (next) { item.switched = true; switchTo(next); } else skip();
}
function hide() {
  const { song } = S.item;
  mark(song.id, { unknown: true });
  toast(`Прибрано «${song.title}»`, { label: "Повернути", run: () => mark(song.id, { unknown: false }) });
  skip();
}
function favourite() {
  const { song } = S.item, fav = !marks(song.id).fav;
  mark(song.id, { fav });
  ui.favBtn.setAttribute("aria-pressed", String(fav));
  toast(fav ? "Додано в обране" : "Прибрано з обраного");
}
function openMenu() {
  const guess = S.item.phase === "guess";
  const row = (name, text, sub, run) => h("button.row", { type: "button", onclick: () => { close("menu"); run(); } }, icon(name), h("span", null, h("b", null, text), sub && h("small", null, sub)));
  ui.menuBody.replaceChildren(
    ...(guess ? [row("skip", "Пропустити", "Без оцінки", skip)] : [row("list", "Картка пісні", "Історія відповідей", () => showSong(S.item.song))]),
    row("back5", "Почати на 5 с раніше", "Запам’ятається для цієї пісні", () => nudge(-5)),
    row("fwd5", "Почати на 5 с пізніше", "", () => nudge(5)),
    ...(P.clip?.kind === "original" ? [] : [row("mic", "Чути слова", "Більше не грати цей запис", () => report("words"))]),
    ...(guess ? [] : [row("flag", "Це не та пісня", "Більше не грати цей запис", () => report("wrong"))]),
    row("hide", "Не грати цю пісню", "Повернути можна у «Піснях»", hide));
  open("menu");
}

// ---------- device ----------
let lock = null;
async function stayAwake(on) {
  try {
    if (on) lock = await navigator.wakeLock?.request("screen"); else { await lock?.release(); lock = null; }
  } catch { /* the screen may dim, nothing else */ }
}
let asleep = false, onReturn = null; // another screen or app is in front; what to do when the player is back
/** The music and the clock wait until the player is back. */
export function away() {
  if (!S || asleep) return;
  const { clip } = P;
  if (P.going) onReturn = carryOn;
  else if (!P.started && !ui.veil.classList.contains("trouble")) onReturn = () => play(clip);
  asleep = true;
  stopTimers();
  P.pause();
}
export function back() {
  if (!S) return;
  const go = onReturn;
  asleep = false; onReturn = null;
  stayAwake(true);
  go?.();
  if (S.item.phase === "answer" && !S.held) hold(false);
}
function carryOn() { if (asleep) onReturn = carryOn; else P.resume(); }

const KEYS = {
  ArrowRight: right, Enter: right, ArrowLeft: left, Space: replay, KeyJ: right, KeyF: left,
  KeyP: togglePause, KeyM: togglePause, KeyO: () => { if (S.item.phase === "guess") other(); }, KeyV: () => { if (S.item.phase === "answer") other(); },
  KeyS: () => { if (S.item.phase === "guess") skip(); else advance(); }, KeyZ: flipLast, KeyX: () => { if (P.clip?.kind !== "original") report("words"); }, KeyL: () => { if (S.item.phase === "answer") favourite(); },
  ArrowUp: () => volume(5), ArrowDown: () => volume(-5), Escape: finish,
};
function volume(step) {
  const v = Math.max(5, Math.min(100, (data.settings.volume ?? 100) + step));
  set("volume", v); P.setVolume(v);
  toast(`Гучність ${v} %`, null, 1200);
}
/** Handles a key during the game; returns true when it meant something. */
export function key(e) {
  if (!S) return false;
  const n = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
  if (n && S.mode === "quiz") { ui.options.children[n[1] - 1]?.click(); return true; }
  const f = KEYS[e.code === "NumpadEnter" ? "Enter" : e.code];
  if (!f) return false;
  f();
  return true;
}

export function init({ onLeave, onSong }) {
  leave = onLeave; showSong = onSong;
  $("#endBtn").onclick = finish;
  ui.noBtn.onclick = left; ui.yesBtn.onclick = right;
  ui.pauseBtn.onclick = togglePause; ui.replayBtn.onclick = replay; ui.otherBtn.onclick = other; ui.moreBtn.onclick = openMenu;
  ui.last.onclick = flipLast; ui.favBtn.onclick = favourite; ui.veilBtn.onclick = retry;
  ui.veil.onclick = (e) => { if (e.target !== ui.veilBtn) togglePause(); };
  window.addEventListener("online", retry);
  // While a window is open, a song being guessed waits, and an answer stays on screen.
  for (const d of $$("dialog")) {
    d.addEventListener("opened", () => { if (!S) return; if (S.item.phase === "answer") hold(true); else if (P.going) { P.pause(); S.paused = S.item; } });
    d.addEventListener("close", () => { if (S?.paused === S?.item && S?.item.phase === "guess" && !anyOpen()) carryOn(); if (S) S.paused = null; });
  }
  // Swipe across the picture or the answer: right = know / next, left = don't know.
  let from = null;
  const deck = $("#play .deck");
  deck.addEventListener("touchstart", (e) => { from = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  deck.addEventListener("touchend", (e) => {
    if (!from || !S) return;
    const dx = e.changedTouches[0].clientX - from[0], dy = e.changedTouches[0].clientY - from[1];
    from = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) (dx > 0 ? right : left)();
  }, { passive: true });
}

/** Numbers for the summary of a finished game. */
export function results(game) {
  const { n, ok, ms } = totals(game.done.map((x) => x.entry));
  const up = game.done.filter((x) => { const k = knowOne(x.song.id); return k && bandOf(k.score)[0] > (x.before == null ? -1 : bandOf(x.before)[0]) && x.ok; }).length;
  return { n, ok, ms, up, missed: [...new Map(game.done.filter((x) => !x.ok).map((x) => [x.song.id, x.song])).values()] };
}
export const songsWord = (n) => plural(n, "пісня", "пісні", "пісень");
