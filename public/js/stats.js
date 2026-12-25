// Statistics: is the show getting closer, what has faded, what to train next.
import { knowledge, readiness, totals, daily, streak, BANDS, bandOf, decadeOf, decadeLabel, seconds, plural, coverUrl, DAY } from "./core.js";
import { data } from "./store.js";
import { songs, know, alias, decades, whyHidden } from "./pool.js";
import { $, h, icon, setCover } from "./ui.js";
import { showSong, showList } from "./songs.js";

const WEEKS = 8;
const pct = (x) => Math.round(x * 100) + " %";
const share = (t) => (t.n ? t.ok / t.n : 0);
let play = () => {}, go = () => {};
export function init(start, navigate) { play = start; go = navigate; }

const playable = () => songs.filter((s) => !whyHidden(s));
/** Weak songs, the ones that would be missed first. */
export function weakest(list = playable()) {
  const k = know();
  return list.filter((s) => k.get(s.id)?.weak).sort((a, b) => k.get(a.id).score - k.get(b.id).score || b.pop - a.pop);
}

// ---------- pieces ----------
const card = (cls, title, ...kids) => h("section.card" + cls, null, title && h("h2", null, title), ...kids);
const delta = (now, was, unit, better = 1) => {
  const d = now - was;
  if (!d) return h("small.delta", null, "як тиждень тому");
  return h("small.delta." + (d * better > 0 ? "up" : "down"), null, `${d > 0 ? "+" : "−"}${unit(Math.abs(d))} за тиждень`);
};
const trainButton = (text, run) => h("button.btn.small", { type: "button", onclick: run }, icon("play"), h("span", null, text));
/** Plays the originals one after another with the names shown: the quickest way to learn songs one doesn't know at all. */
export const listenButton = (list, label) => h("button.btn.small.listen", { type: "button", title: "Слухати оригінали з назвами", onclick: () => play({ mode: "listen", list, label }) }, icon("mic"), h("span", null, "Слухати"));

export function songLine(s, right) {
  const img = h("img", { alt: "", loading: "lazy", width: 40, height: 40 });
  setCover(img, s.cover && coverUrl(s.cover, 120));
  return h("li", null, h("button.row-song", { type: "button", onclick: () => showSong(s) }, img, h("span.names", null, h("b", null, s.title), h("small", null, s.artist)), right));
}

/** Answers per day: right ones at the bottom, misses on top. */
export function activity(days = 14) {
  const list = daily(data.log, days), top = Math.max(5, ...list.map((d) => d.n));
  const date = new Intl.DateTimeFormat("uk", { weekday: "short", day: "numeric", month: "short" }), letter = new Intl.DateTimeFormat("uk", { weekday: "short" });
  const say = (d) => `${date.format(d.day)}: ${d.n ? `${d.ok} з ${d.n}` : "без гри"}`;
  const tip = h("p.tip", { "aria-hidden": "true" });
  const show = (d) => { tip.textContent = say(d); };
  show(list[list.length - 1]);
  return h("figure.activity", null,
    h("div.plot", { role: "img", "aria-label": `Відповіді за ${days} днів: ${list.reduce((n, d) => n + d.n, 0)}`, onpointerleave: () => show(list[list.length - 1]) }, list.map((d, i) =>
      h("div.day" + (i === days - 1 ? ".now" : ""), { onpointerenter: () => show(d) },
        h("span.col", null, d.n > d.ok && h("i.miss", { style: `height:${((d.n - d.ok) / top) * 100}%` }), d.ok > 0 && h("i.ok", { style: `height:${(d.ok / top) * 100}%` })),
        h("small", null, days <= 7 || i % 2 === (days - 1) % 2 ? letter.format(d.day) : "")))),
    h("figcaption", null, tip, h("span.legend", null, h("span", null, h("i.ok"), "вгадано"), h("span", null, h("i.miss"), "ні"))),
    h("table.sr", null, h("tbody", null, list.map((d) => h("tr", null, h("td", null, date.format(d.day)), h("td", null, `${d.ok} з ${d.n}`))))));
}

/** A small line of weekly values; the last one is the current week. */
function spark(values, text) {
  const known = values.map((v, i) => [i, v]).filter(([, v]) => v != null);
  if (known.length < 3) return null;
  const lo = Math.min(...known.map(([, v]) => v)), hi = Math.max(...known.map(([, v]) => v));
  const x = (i) => 4 + (i / (values.length - 1)) * 112, y = (v) => 28 - ((v - lo) / (hi - lo || 1)) * 22;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 120 32"); svg.setAttribute("class", "spark"); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "По тижнях: " + known.map(([, v]) => text(v)).join(", "));
  const line = document.createElementNS(svg.namespaceURI, "polyline"), dot = document.createElementNS(svg.namespaceURI, "circle"), last = known[known.length - 1];
  line.setAttribute("points", known.map(([i, v]) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" "));
  dot.setAttribute("cx", x(last[0])); dot.setAttribute("cy", y(last[1])); dot.setAttribute("r", 4);
  svg.append(line, dot);
  return svg;
}
const tile = (label, value, change, line) => h("section.card.tile", null, h("small", null, label), h("b", null, value), change, line);

/** What the numbers were at the end of each of the last weeks. */
function weekly(list) {
  const now = Date.now(), first = data.log.length ? data.log[0].t : now;
  return Array.from({ length: WEEKS }, (_, i) => {
    const to = now - (WEEKS - 1 - i) * 7 * DAY, from = to - 7 * DAY;
    if (to < first) return null;
    const t = totals(data.log, from, to), k = i === WEEKS - 1 ? know() : knowledge(data.log.filter((l) => l.t <= to), to, alias);
    return { t, ready: readiness(list, k), heard: list.reduce((n, s) => n + k.has(s.id), 0), good: list.reduce((n, s) => n + ((k.get(s.id)?.score || 0) >= 0.6), 0) };
  });
}

function knowledgeBar(list) {
  const k = know(), counts = Object.fromEntries(BANDS.map(([, , c]) => [c, 0]));
  let heard = 0;
  for (const s of list) { const x = k.get(s.id); if (x) { heard++; counts[bandOf(x.score)[2]]++; } }
  const parts = [...BANDS.map(([, name, c]) => [c, name, counts[c]]), ["new", "Не грали", list.length - heard]];
  return [
    h("div.split", { "aria-hidden": "true" }, parts.filter(([, , n]) => n).map(([c, , n]) => h("i." + (c === "new" ? "k0" : c), { style: `flex-grow:${n}` }))),
    h("div.levels", null, parts.map(([c, name, n]) => h("button", { type: "button", disabled: !n, onclick: () => { showList({ show: c }); go("songs"); } }, h("i." + (c === "new" ? "k0" : c)), h("span", null, name), h("b", null, String(n))))),
  ];
}

/** A name, a share as a bar and as a number, and a button that plays just these songs. */
const barRow = (name, value, list) => h("li", null, h("span", null, name), h("span.track", null, h("i", { style: `width:${value * 100}%` })), h("b", null, pct(value)),
  h("button.ib", { type: "button", "aria-label": `Тренувати: ${name}`, onclick: () => play({ mode: "free", list, label: name, focus: "mix" }) }, icon("play")));

/** How well each part of the list is known. */
function partRows(list) {
  const k = know(), part = (name, test) => { const own = list.filter(test); return own.length > 0 && barRow(name, readiness(own, k, list), own); };
  return [
    h("ul.bars", null, decades().map((d) => part(decadeLabel(d), (s) => decadeOf(s.year) === d))),
    h("ul.bars", null, part("Українські", (s) => !s.world), part("Світові", (s) => s.world)),
  ];
}

/** Artists whose songs are missed most often. */
function weakArtists(list) {
  const k = know(), per = new Map();
  for (const s of list) {
    const x = k.get(s.id), a = per.get(s.artist) || { songs: [], n: 0, ok: 0 };
    a.songs.push(s); if (x) { a.n += x.n; a.ok += x.ok; }
    per.set(s.artist, a);
  }
  return [...per].filter(([, a]) => a.n >= 3 && a.ok / a.n < 0.7).sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n || b[1].n - a[1].n).slice(0, 6);
}

/** Most songs named in one sprint. */
export function bestSprint(log = data.log) {
  const per = new Map();
  for (const l of log) if (l.s && l.ok) per.set(l.s, (per.get(l.s) || 0) + 1);
  return Math.max(0, ...per.values());
}

// ---------- the screen ----------
export function paint() {
  const box = $("#statsBody"), { log } = data, list = playable();
  if (!log.length) {
    box.replaceChildren(card(".wide.blank", "Тут буде твій прогрес", h("p", null, "Зіграй кілька пісень, і побачиш свою готовність до шоу, що вже знаєш напам’ять і що варто повторити."), trainButton("Почати", () => play({}))));
    return;
  }
  const weeks = weekly(list), now = weeks[WEEKS - 1], was = weeks[WEEKS - 2] || { t: { n: 0, ok: 0, ms: 0 }, ready: 0, heard: 0, good: 0 };
  const line = (f, text) => spark(weeks.map((w) => (w ? f(w) : null)), text);
  const days = Math.min(7, Math.max(1, (Date.now() - log[0].t) / DAY)); // a newcomer hasn't had a whole week yet
  const left = list.length - now.heard, pace = (now.heard - was.heard) * 7 / days, wait = Math.ceil(left / pace);
  const weak = weakest(list), artists = weakArtists(list), best = bestSprint(), half = artists.length ? "" : ".wide";
  const due = list.filter((s) => { const x = know().get(s.id); return x && x.due <= Date.now(); });
  const fastest = Math.min(...log.filter((l) => l.ok && l.ms > 300).map((l) => l.ms));
  box.replaceChildren(
    card(".ready-card", "Готовність до шоу",
      h("p.hero", null, pct(now.ready)), delta(Math.round(now.ready * 100), Math.round(was.ready * 100), (x) => x + " п."),
      h("p", null, "Стільки пісень із добірки вдалося б назвати просто зараз. Відоміші важать більше."),
      left > 0 && h("p", null, `Ще не зіграно ${left}: їх оцінено за тим, як даються нові.` + (pace > 0 ? ` За нинішнього темпу перевіриш усі ${wait > 52 ? "за понад рік" : `за ${wait}\u00a0${plural(wait, "тиждень", "тижні", "тижнів")}`}.` : "")),
      h("div.meter", { "aria-hidden": "true" }, h("i", { style: `width:${Math.round(now.ready * 100)}%` })),
      due.length ? trainButton(`Повторити: ${due.length} ${plural(due.length, "пісня", "пісні", "пісень")}`, () => play({ mode: "free", list: due, label: "Повторення", focus: "review" })) : trainButton("Вчити нові", () => play({ focus: "new" }))),
    h("div.tiles3", null,
      tile("Вгадано за тиждень", now.t.n ? pct(share(now.t)) : "—", was.t.n && now.t.n ? delta(Math.round(share(now.t) * 100), Math.round(share(was.t) * 100), (x) => x + " п.") : h("small.delta", null, `${now.t.n} ${plural(now.t.n, "відповідь", "відповіді", "відповідей")}`), line((w) => (w.t.n ? share(w.t) : null), pct)),
      tile("Зазвичай за", now.t.ms ? seconds(now.t.ms) : "—", was.t.ms && now.t.ms ? delta(Math.round(now.t.ms / 100) * 100, Math.round(was.t.ms / 100) * 100, seconds, -1) : h("small.delta", null, "час до відповіді"), line((w) => w.t.ms || null, seconds)),
      tile("Знаєш добре", `${now.good}`, delta(now.good, was.good, (x) => `${x} ${plural(x, "пісня", "пісні", "пісень")}`), line((w) => w.good, String))),
    card(".wide.chart", "Останні 14 днів", activity(14)),
    card(".wide", "Рівень знання", ...knowledgeBar(list)),
    card(half, "Що знаєш краще", ...partRows(list)),
    weak.length ? card(half, "Варто повторити", h("ul.lines", null, weak.slice(0, 6).map((s) => songLine(s, h("span.num", null, pct(know().get(s.id).score))))), h("div.both", null, trainButton(`Тренувати: ${weak.length}`, () => play({ mode: "mistakes", list: weak })), listenButton(weak, "Слабкі пісні"))) : card(half, "Варто повторити", h("p", null, "Слабких пісень зараз немає.")),
    ...(artists.length ? [card(".artists", "Важкі виконавці", h("ul.bars", null, artists.map(([name, a]) => barRow(name, a.ok / a.n, a.songs))))] : []),
    card(".records", "Рекорди", h("dl.facts", null, [
      ["Днів поспіль", streak(log)],
      ["Найшвидша відповідь", Number.isFinite(fastest) ? seconds(fastest) : "—"],
      ["Найкращий спринт", best ? `${best} ${plural(best, "пісня", "пісні", "пісень")}` : "—"],
      ["Усього відповідей", log.length],
    ].map(([name, value]) => h("div", null, h("dt", null, name), h("dd", null, String(value)))))));
}
