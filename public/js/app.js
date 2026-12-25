// Start-up, navigation, the home screen and settings.
import { totals, daily, streak, readiness, decadeLabel, seconds, plural } from "./core.js";
import { data, set, onChange, absorb, parseCopy, resetStats, keepStorage } from "./store.js";
import { songs, loadSongs, selection, decades, know, whyHidden } from "./pool.js";
import { $, $$, h, icon, initDialogs, open, anyOpen, ask, toast } from "./ui.js";
import { canSetVolume } from "./player.js";
import * as play from "./play.js";
import * as list from "./songs.js";
import * as stats from "./stats.js";
import * as sync from "./sync.js";

const DEFAULTS = { mode: "free", region: "all", decades: [], part: "chorus", cap: -1, focus: "mix", goal: 30, auto: true, volume: 100 };
const CAPS = [3, 5, 10, 15, -1];
for (const [k, v] of Object.entries(DEFAULTS)) data.settings[k] ??= v;
if (!CAPS.includes(data.settings.cap)) data.settings.cap = -1; // "Повне" from the first version
if (data.settings.mode === "mistakes") data.settings.mode = "free"; // a drill is for now: left on, the same few songs would play every day

const setup = $("#setup"), wide = matchMedia("(min-width: 900px) and (min-height: 501px)"), roomy = matchMedia("(min-width: 600px) and (min-height: 900px)");
let summary = null, loaded = false;

// ---------- navigation ----------
const SCREENS = { home: { paint: paintHome }, play: {}, summary: { paint: paintSummary }, songs: { paint: list.paint }, stats: { paint: stats.paint } };
let screen = "", scrollAt = {}, origin = "home"; // origin: where the current game was started from
const go = (name) => { const hash = name === "home" ? "#/" : "#/" + name; if ((location.hash || "#/") !== hash) history.pushState(null, "", hash); route(); };

function route() {
  let name = location.hash.replace(/^#\/?/, "") || "home";
  if (!SCREENS[name] || (name === "play" && !play.active()) || (name === "summary" && !summary)) { history.replaceState(null, "", "#/"); name = "home"; }
  if (name !== screen) for (const d of $$("dialog[open]")) d.close(); // it belongs to the screen that is left
  if (screen === "play" && name !== "play") play.away();
  scrollAt[screen] = window.scrollY;
  const from = screen;
  screen = name;
  document.body.dataset.screen = name;
  for (const id of Object.keys(SCREENS)) if (id !== "play") $("#" + id).hidden = id !== name;
  $("#play").classList.toggle("away", name !== "play");
  const tab = { play: "home", summary: "home" }[name] || name;
  for (const a of $$("[data-nav]")) { if (a.dataset.nav === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); }
  $('[data-nav="home"]').href = play.active() ? "#/play" : "#/";
  if (loaded || name === "home") SCREENS[name].paint?.();
  window.scrollTo(0, name === "songs" || name === "stats" ? scrollAt[name] || 0 : 0);
  if (name === "play" && from !== "play") play.back();
}

function startGame(options) {
  if (!loaded) return;
  if (!play.start(options)) return toast(options?.mode === "mistakes" || (!options?.mode && data.settings.mode === "mistakes") ? "Помилок немає. Обери інший режим" : "Немає пісень для такого вибору");
  keepStorage();
  if (screen !== "play") origin = screen;
  go("play");
}

// ---------- home ----------
/** All choices live in one form; a change is saved at once. */
function readForm() {
  const f = new FormData(setup), num = (k) => +f.get(k);
  const next = { mode: f.get("mode"), region: f.get("region"), part: f.get("part"), focus: f.get("focus"), cap: num("cap"), goal: num("goal"), auto: f.has("auto") };
  if (loaded) next.decades = f.getAll("decade").map(Number); // the buttons appear together with the songs
  for (const [k, v] of Object.entries(next)) if (JSON.stringify(data.settings[k]) !== JSON.stringify(v)) set(k, v);
}
function fillForm() {
  const s = data.settings;
  for (const el of setup.elements) {
    if (el.type === "radio") el.checked = String(s[el.name]) === el.value;
    else if (el.name === "decade") el.checked = s.decades.includes(+el.value);
    else if (el.name === "auto") el.checked = s.auto !== false;
  }
  if ($("#allYears")) $("#allYears").checked = !s.decades.length;
  $("#volume").value = s.volume;
}
function paintDecades() {
  const box = $("#decades");
  box.replaceChildren(
    h("label", null, h("input", { id: "allYears", type: "checkbox", onchange: (e) => { set("decades", []); fillForm(); paintHome(); e.stopPropagation(); } }), h("span", null, "Усі")),
    ...decades().map((d) => { const i = h("input", { type: "checkbox", name: "decade", value: d }); i.setAttribute("form", "setup"); return h("label", null, i, h("span", null, decadeLabel(d))); }));
}

function paintHome() {
  const { settings: s, log } = data, today = new Date().setHours(0, 0, 0, 0);
  const t = totals(log, today), days = streak(log), goal = s.goal;
  $("#todayN").textContent = t.n;
  $("#ringBar").style.strokeDashoffset = 100 - Math.min(100, (t.n / goal) * 100);
  $("#ring").classList.toggle("done", t.n >= goal);
  $("#todayTitle").textContent = !log.length ? "Перша гра" : t.n >= goal ? "Мету виконано!" : t.n ? `Ще ${goal - t.n} до мети` : "Сьогодні без гри";
  $("#todaySub").replaceChildren(!log.length ? "Назви пісню за приспівом без слів" : days > 1 ? h("span.flame", null, icon("flame"), `${days} ${plural(days, "день", "дні", "днів")} поспіль`) : `Мета на день: ${goal}`);
  paintWeek(goal);
  if (!loaded) return;
  const k = know(), pool = selection(), now = Date.now();
  const weak = pool.filter((x) => k.get(x.id)?.weak).length, due = pool.filter((x) => k.get(x.id)?.due <= now).length, fresh = pool.length - pool.filter((x) => k.has(x.id)).length;
  $("#readyN").textContent = Math.round(readiness(songs.filter((x) => !whyHidden(x)), k) * 100) + " %";
  $("#subFree").replaceChildren(...(log.length ? [h("span.long", null, "Слухай і називай · "), due ? `${due} на повторення` : `${fresh} нових`] : ["Слухай і називай"]));
  $("#subMistakes").replaceChildren(...(weak ? [`${weak} ${plural(weak, "пісня", "пісні", "пісень")}`, h("span.long", null, ", які не вгадуєш")] : ["Поки немає"]));
  const best = stats.bestSprint();
  $("#subSprint").replaceChildren(h("span.long", null, best ? "Скільки вгадаєш за 60 с · " : "Скільки вгадаєш за "), best ? `рекорд ${best}` : "60 с музики");
  const part = { chorus: "приспів", intro: "вступ", middle: "середина", mix: "різні частини" }[s.part], cap = s.cap > 0 ? `${s.cap} с` : "до кінця", focus = { new: "нові", review: "повторення" }[s.focus];
  $("#filterText").textContent = [s.decades.length ? [...s.decades].sort().map(decadeLabel).join(", ") : "Усі роки", part, cap, focus].filter(Boolean).join(" · ");
  const n = s.mode === "mistakes" ? weak : s.focus === "new" ? fresh : s.focus === "review" ? pool.length - fresh : pool.length;
  $("#poolInfo").textContent = n ? `${n} ${plural(n, "пісня", "пісні", "пісень")}` : s.mode === "mistakes" ? "помилок немає" : "немає пісень";
  $("#startText").textContent = play.active() ? "Нова гра" : "Почати";
  $("#startBtn").disabled = !n;
  $("#resumeBtn").hidden = !play.active();
  $("#filtersDone").textContent = n ? `Готово · ${n} ${plural(n, "пісня", "пісні", "пісень")}` : "Готово";
  if (wide.matches || roomy.matches) paintSide();
}
/** The last seven days as a row of circles: how many songs, or a tick when the goal was met. */
function paintWeek(goal) {
  const letter = new Intl.DateTimeFormat("uk", { weekday: "short" });
  $("#week").replaceChildren(...daily(data.log, 7).map((d) => h("span" + (d.n >= goal ? ".full" : d.n ? ".some" : ""), null, h("small", null, letter.format(d.day)), h("i", null, d.n >= goal ? icon("check") : d.n || ""))));
}
/** Big screens have room for the week and the songs to repeat right next to the start button. */
function paintSide() {
  const weak = stats.weakest().slice(0, wide.matches ? 5 : 4);
  $("#homeSide").replaceChildren(
    h("section.card", null, h("h2", null, "Останні 14 днів"), stats.activity(14)),
    ...(weak.length ? [h("section.card", null, h("h2", null, "Варто повторити"), h("ul.lines", null, weak.map((s) => stats.songLine(s, h("span.num", null, Math.round(know().get(s.id).score * 100) + " %")))))]
      : [h("section.card", null, h("h2", null, "Як грати"), h("ol.how", null, h("li", null, "Грає приспів без слів."), h("li", null, "Назви пісню вголос і натисни «Знаю!», що швидше, то краще."), h("li", null, "Пісні, які не вгадав, повернуться самі.")))]));
}
/** The filters live next to the start button on wide screens and in a sheet on phones. */
function placeFilters() { $(wide.matches ? "#filtersInline" : "#filtersSheet").append($("#filterPanel")); if (wide.matches && $("#filters").open) $("#filters").close(); if (screen === "home") paintHome(); }

// ---------- summary ----------
function paintSummary() {
  const r = play.results(summary), { mode, label } = summary, { missed } = r;
  $("#sumTitle").textContent = `${r.ok} з ${r.n}`;
  const best = mode === "sprint" ? stats.bestSprint() : 0;
  $("#sumSub").textContent = mode === "sprint" ? (r.ok >= best ? "Твій найкращий спринт!" : `за 60 секунд музики · рекорд ${best}`)
    : [label, `${Math.round((r.ok / r.n) * 100)} % вгадано`, r.ms && `зазвичай за ${seconds(r.ms)}`].filter(Boolean).join(" · ");
  const lines = (items) => h("ul.lines", null, items.map((x) => stats.songLine(x.song, h("span.num" + (x.ok ? "" : ".miss"), null, x.ok ? seconds(x.ms) : "не вгадав"))));
  const once = [...new Map(summary.done.map((x) => [x.song.id, x])).values()], bad = once.filter((x) => !x.ok), good = once.filter((x) => x.ok);
  $("#sumBody").replaceChildren(
    ...(r.up ? [h("p.note", null, `${r.up} ${plural(r.up, "пісню ти тепер знаєш", "пісні ти тепер знаєш", "пісень ти тепер знаєш")} краще, ніж до гри.`)] : []),
    ...(bad.length ? [h("section", null, h("header.line", null, h("h2", null, "Повторити"), stats.listenButton(missed, "Помилки")), lines(bad))] : []),
    ...(good.length ? [h("section", null, h("h2", null, "Вгадав"), lines(good))] : []));
  $("#drillBtn").hidden = !missed.length;
  $("#drillBtn").replaceChildren(icon("loop"), h("span", null, `Помилки: ${missed.length}`));
  $("#drillBtn").onclick = () => startGame({ mode: "free", list: missed, label: "Повторення", focus: "mix" });
  $("#againBtn").onclick = () => startGame(summary.again);
  $("#sumTitle").focus({ preventScroll: true });
}

// ---------- settings ----------
function initSettings() {
  const volume = $("#volume");
  $("#volumeRow").hidden = !canSetVolume;
  volume.oninput = () => play.setVolume(+volume.value);
  volume.onchange = () => set("volume", +volume.value);
  $("#exportBtn").onclick = () => {
    const a = h("a", { href: URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" })), download: `vmm-progres-${new Date().toISOString().slice(0, 10)}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  };
  $("#importInput").onchange = async (e) => {
    const file = e.target.files[0], copy = file && parseCopy(await file.text());
    e.target.value = "";
    if (!file) return;
    if (!copy) return toast("Це не схоже на копію прогресу");
    const n = absorb({ ...copy, owner: data.owner, settings: {} }, "local");
    toast(n ? `Додав ${n} ${plural(n, "відповідь", "відповіді", "відповідей")}` : "Усе з цієї копії вже є");
  };
  $("#resetBtn").onclick = async () => {
    if (!(await ask({ title: "Почати статистику з нуля?", text: `Усі відповіді (${data.log.length}) зникнуть на всіх твоїх пристроях. Обрані й прибрані пісні залишаться. Спершу можна зберегти копію прогресу.`, yes: "Стерти відповіді" }))) return;
    resetStats();
    toast("Статистику очищено");
  };
  // Installing: a button where the browser offers it, a hint on iPhone.
  const row = $("#installBtn"), installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  let offer = null;
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); offer = e; row.hidden = false; });
  window.addEventListener("appinstalled", () => { row.hidden = true; });
  if (!installed && /iP(hone|ad|od)/.test(navigator.userAgent)) { row.hidden = false; $("#installHint").textContent = "Кнопка «Поділитися» → «На початковий екран». Тоді Safari не стиратиме прогрес"; }
  row.onclick = async () => { if (offer) { offer.prompt(); offer = null; row.hidden = true; } else toast("Натисни «Поділитися», а тоді «На початковий екран»"); };
}

// ---------- keyboard ----------
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || anyOpen()) return;
  const typing = e.target.matches?.("input[type=search], input[type=text], select, input[type=range]");
  if (typing) { if (e.key === "Escape") e.target.blur(); return; }
  if (e.key === "?" ) { e.preventDefault(); return open("keys"); }
  if (e.code === "Slash" || e.key === "/") { e.preventDefault(); if (screen !== "songs") go("songs"); return list.focusSearch(); }
  // A control reached with Tab does its own thing on Enter and Space.
  const own = (e.key === "Enter" || e.key === " ") && e.target.closest?.("button, a, input, summary") && e.target.matches(":focus-visible");
  if (screen === "play") { if (!own && !e.repeat && play.key(e)) e.preventDefault(); else if (e.repeat && !own) e.preventDefault(); return; }
  if (own) return;
  if (screen === "summary" && e.key === "Enter") { e.preventDefault(); $("#againBtn").click(); }
  if (screen === "home") {
    const n = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
    if (n) { const el = $$('input[name="mode"]')[n[1] - 1]; el.checked = true; el.dispatchEvent(new Event("change", { bubbles: true })); }
    else if (e.key === "Enter" && !$("#startBtn").disabled) { e.preventDefault(); startGame(); }
  }
  if (e.key === "Escape" && screen !== "home") go("home");
});
// Clicking the video moves the focus into YouTube's frame; take it back so that the keys go on working.
window.addEventListener("blur", () => setTimeout(() => { if (document.activeElement?.tagName === "IFRAME") document.activeElement.blur(); }, 200));

// ---------- start ----------
initDialogs();
initSettings();
list.init(startGame);
stats.init(startGame, go);
/** A game is over: its summary, or, when nothing was answered, the screen it was started from. */
function leaveGame(game) {
  if (game) summary = game;
  if (screen !== "play") return;
  history.replaceState(null, "", "#/" + (game ? "summary" : origin === "home" ? "" : origin));
  route();
}
play.init({ onLeave: leaveGame, onSong: list.showSong });
setup.onsubmit = (e) => { e.preventDefault(); startGame(); };
document.addEventListener("change", (e) => { if (e.target.form === setup) { readForm(); fillForm(); if (screen === "home") paintHome(); } });
$("#resumeBtn").onclick = () => go("play");
for (const m of [wide, roomy]) m.addEventListener("change", placeFilters);
window.addEventListener("hashchange", route);
document.addEventListener("visibilitychange", () => {
  if (screen === "play") { if (document.hidden) play.away(); else play.back(); }
  else if (!document.hidden && screen === "home") paintHome(); // a new day may have begun
});
onChange((kind) => {
  if (kind === "remote") fillForm();
  if (screen === "home" && kind === "remote") paintHome();
  if (screen === "stats") stats.paint();
  if (loaded) list.update();
});

const asked = new URLSearchParams(location.search).get("mode"); // a shortcut of the installed app: "Помилки", "Спринт"…
if (asked) { if (["free", "quiz", "mistakes", "sprint"].includes(asked)) set("mode", asked); history.replaceState(null, "", location.pathname + location.hash); }
fillForm();
route();
loadSongs().then(() => {
  loaded = true;
  const known = decades();
  if (data.settings.decades.some((d) => !known.includes(d))) set("decades", data.settings.decades.filter((d) => known.includes(d)));
  paintDecades(); placeFilters(); fillForm();
  $("#about").textContent = `${songs.length} ${plural(songs.length, "пісня", "пісні", "пісень")} · музика грає з YouTube`;
  SCREENS[screen].paint?.();
  (window.requestIdleCallback || setTimeout)(() => play.warmUp(), { timeout: 2000 });
}, () => {
  $("#poolInfo").textContent = "Список не завантажився";
  $("#startText").textContent = "Спробувати ще"; $("#startBtn").disabled = false;
  setup.onsubmit = (e) => { e.preventDefault(); location.reload(); };
});
sync.init();

if ("serviceWorker" in navigator) {
  let installed = !!navigator.serviceWorker.controller, checked = Date.now();
  navigator.serviceWorker.register("sw.js").then((r) => document.addEventListener("visibilitychange", () => {
    if (document.hidden || Date.now() - checked < 36e5) return; // an installed app may stay open for days
    checked = Date.now();
    r.update().catch(() => {});
  }), () => {});
  // A new version was installed in the background: switch to it right away, or offer to when a game is on.
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!installed) return void (installed = true); // the first visit: this is the version already on screen
    if (play.active() || anyOpen() || performance.now() > 20000) toast("Є нова версія застосунку", { label: "Оновити", run: () => location.reload() }, 20000);
    else location.reload();
  });
}
