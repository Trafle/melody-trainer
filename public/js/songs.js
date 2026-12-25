// The song list (only the rows on screen exist in the page, so a thousand songs scroll and filter at once) and a song's card.
import { bandOf, speedClass, seconds, coverUrl, plural, search, SPEED_SCALE } from "./core.js";
import { data, marks, mark } from "./store.js";
import { songs, know, whyHidden } from "./pool.js";
import { $, h, icon, open, close, setCover, shortDate, whenNext, toast } from "./ui.js";

const FILTERS = [["all", "Усі"], ["ua", "Українські"], ["world", "Світові"], ["weak", "Слабкі"], ["new", "Не грали"], ["fav", "Обрані"], ["hidden", "Приховані"]];
const BANDS = { k4: "Знання: напам’ять", k3: "Знання: добре", k2: "Знання: так собі", k1: "Знання: слабо" };
const view = { show: "all", q: "", sort: "slow" };
let list = [], play = () => {};

const names = new Intl.Collator("uk", { sensitivity: "base", numeric: true });
const pct = (x) => Math.round(x * 100) + " %";
/** The average time in words. A miss counts as 5 s and so does a slower answer, so at the end of the scale there is no exact time. */
const pace = (k) => (!k.ok ? "не вгадано" : k.avgSec > SPEED_SCALE - 0.05 ? `понад ${SPEED_SCALE} с` : seconds(k.avgSec * 1000));

function matches(s, k) {
  switch (view.show) {
    case "ua": return !s.world;
    case "world": return s.world;
    case "weak": return !!k?.weak;
    case "new": return !k;
    case "fav": return !!marks(s.id).fav;
    case "all": case "hidden": return true;
    default: return !!k && bandOf(k.score)[2] === view.show;
  }
}
const SORT = {
  slow: (a, b, k) => sec(b, k, -1) - sec(a, k, -1) || b.pop - a.pop,
  fast: (a, b, k) => sec(a, k, 99) - sec(b, k, 99) || b.pop - a.pop,
  due: (a, b, k) => (k.get(a.id)?.due ?? Infinity) - (k.get(b.id)?.due ?? Infinity) || b.pop - a.pop,
  pop: (a, b) => b.pop - a.pop || names.compare(a.artist, b.artist),
  artist: (a, b) => names.compare(a.artist, b.artist) || names.compare(a.title, b.title),
  year: (a, b) => a.year - b.year || names.compare(a.artist, b.artist),
};
const sec = (s, k, none) => { const x = k.get(s.id); return !x ? none : x.ok ? x.avgSec : SPEED_SCALE + 1; }; // never named is slower than slow

function refresh() {
  const k = know(), asked = !!view.q.trim(), hidden = view.show === "hidden";
  list = search(songs, view.q).filter((s) => !!whyHidden(s) === hidden && matches(s, k.get(s.id)));
  const order = SORT[view.sort];
  list.sort((a, b) => order(a, b, k) || a.id - b.id);
  rows.set(list);
  const heard = songs.reduce((n, s) => n + k.has(s.id), 0);
  $("#songsCount").textContent = view.show === "all" && !asked ? `${heard} з ${songs.length} зіграно` : `${list.length} ${plural(list.length, "пісня", "пісні", "пісень")}`;
  const none = $("#songsEmpty");
  none.hidden = list.length > 0;
  none.textContent = asked ? "Нічого не знайшлося. Спробуй частину назви або виконавця." : { weak: "Слабких пісень немає. Так тримати!", fav: "Позначай пісні зірочкою, і вони будуть тут.", hidden: "Прихованих пісень немає.", new: "Усі пісні вже зіграно!" }[view.show] || "Тут поки порожньо.";
  const all = view.show === "all" && !asked, train = $("#trainList");
  $("#listDock").hidden = all || hidden || !list.length;
  train.textContent = `Тренувати ${list.length === 1 ? "цю пісню" : `ці ${list.length} ${plural(list.length, "пісню", "пісні", "пісень")}`}`;
}

// ---------- rows ----------
/** Keeps only the visible rows of a long list in the page. Rows have one height, set in the stylesheet as --row. */
class Rows {
  constructor(ul, build) { this.ul = ul; this.build = build; this.items = []; this.live = new Map(); }
  set(items) { this.items = items; this.live.clear(); this.ul.replaceChildren(); this.measure(); }
  measure() {
    this.size = parseFloat(getComputedStyle(this.ul).getPropertyValue("--row")) || 68;
    this.ul.style.height = this.items.length * this.size + "px";
    this.paint();
  }
  paint() {
    if (!this.ul.offsetParent) return; // the screen isn't shown
    const top = this.ul.getBoundingClientRect().top;
    const from = Math.max(0, Math.floor(-top / this.size) - 4), to = Math.min(this.items.length, Math.ceil((innerHeight - top) / this.size) + 4);
    for (const [i, li] of this.live) if (i < from || i >= to) { li.remove(); this.live.delete(i); }
    for (let i = from; i < to; i++) {
      if (this.live.has(i)) continue;
      const li = this.build(this.items[i], i);
      li.style.transform = `translateY(${i * this.size}px)`;
      let after = i + 1; // keep the order in the page equal to the order on screen: Tab and screen readers follow it
      while (after < to && !this.live.has(after)) after++;
      this.ul.insertBefore(li, this.live.get(after) || null);
      this.live.set(i, li);
    }
  }
  focus(i) {
    if (i < 0 || i >= this.items.length) return;
    const y = this.ul.getBoundingClientRect().top + i * this.size;
    if (y < 180 || y + this.size > innerHeight - 90) { window.scrollBy(0, y < 180 ? y - 180 : y + this.size - innerHeight + 90); this.paint(); }
    this.live.get(i)?.firstChild.focus({ preventScroll: true });
  }
}
let rows;

function buildRow(s, i) {
  const k = know().get(s.id), why = view.show === "hidden" ? whyHidden(s) : "";
  const img = h("img", { alt: "", loading: "lazy", decoding: "async", width: 48, height: 48 });
  setCover(img, s.cover && coverUrl(s.cover, 120));
  const speed = h("i.gauge." + (k ? speedClass(k.avgSec) : "k0"), null, h("i", { style: `transform:scaleX(${k ? Math.max(0.02, 1 - k.avgSec / SPEED_SCALE) : 0})` }));
  return h("li", { "aria-setsize": list.length, "aria-posinset": i + 1 }, h("button.song", { type: "button", "data-i": i, onclick: () => showSong(s) },
    img,
    h("span.names", null, h("b", null, s.title), h("small", null, s.artist)),
    h("span.year", null, String(s.year || "")),
    h("span.pace", null, speed, h("small", null, why ? { off: "прибрано", bad: "чути слова", gone: "немає відео" }[why] : k ? pace(k) : "нова")),
    h("span.known", null, k ? pct(k.score) : ""),
    h("span.next", null, k ? (k.due <= Date.now() ? "зараз" : whenNext(k.due)) : "")));
}

// ---------- a song's card ----------
let opened = null;
export function showSong(s) {
  opened = s;
  const k = know().get(s.id), m = marks(s.id), why = whyHidden(s);
  const img = h("img.cover", { alt: "", width: 250, height: 250 });
  setCover(img, s.cover && coverUrl(s.cover, 250));
  const tile = (label, value) => h("div.tile", null, h("small", null, label), h("b", null, value));
  const answers = data.log.filter((l) => l.id === s.id).slice(-12);
  const same = songs.filter((x) => x.artist === s.artist && !whyHidden(x));
  const act = (name, text, run, cls = "") => h("button.row" + cls, { type: "button", onclick: run }, icon(name), h("span", null, h("b", null, text)));
  $("#songBody").replaceChildren(
    h("div.song-top", null, img, h("div", null, h("h3", null, s.title), h("p", null, s.artist + (s.feat ? ` і ${s.feat}` : "")), h("small", null, [s.year, s.world ? "світова" : "українська"].filter(Boolean).join(" · ")))),
    ...(why ? [h("p.note", null, { off: "Цю пісню прибрано з гри.", bad: "Позначено, що в записі чути слова або це інша пісня. Іншого запису поки немає.", gone: "Зараз у YouTube немає запису, який можна тут увімкнути." }[why])] : []),
    ...(k ? [h("div.tiles", null, tile("Знання", pct(k.score)), tile("Середній час", pace(k)), tile("Вгадано", `${k.ok} з ${k.n}`), tile("Повторення", k.due <= Date.now() ? "зараз" : whenNext(k.due)))] : [h("p.note", null, "Цієї пісні в грі ще не було.")]),
    ...(answers.length > 1 ? [h("ol.answers", { "aria-label": "Останні відповіді, від давніших" }, answers.map((l) => h("li." + (l.ok ? "ok" : "miss"), { title: `${shortDate(l.t)}: ${l.ok ? "вгадано за " + seconds(l.ms || 0) : "не вгадано"}` },
      h("i", { style: `height:${l.ok ? Math.max(8, 100 - Math.min(5, (l.ms || 4000) / 1000) * 18) : 8}%` }), h("small", null, l.ok ? seconds(l.ms || 0).replace(" с", "") : "✗"))))] : []),
    h("div.menu", null,
      ...(why === "gone" || why === "bad" ? [] : [act("play", "Слухати", () => go({ mode: "listen", list: [s], label: "Прослуховування" }))]),
      act("star", m.fav ? "Прибрати з обраного" : "В обране", () => { mark(s.id, { fav: !m.fav }); showSong(s); }, m.fav ? ".on" : ""),
      ...(same.length > 1 ? [act("head", `Тренувати ${s.artist}: ${same.length} ${plural(same.length, "пісня", "пісні", "пісень")}`, () => go({ mode: "free", list: same, label: s.artist, focus: "mix" }))] : []),
      why && why !== "gone" ? act("loop", "Повернути в гру", () => restore(s)) : why ? null : act("hide", "Не грати цю пісню", () => { mark(s.id, { unknown: true }); close("song"); toast(`Прибрано «${s.title}»`, { label: "Повернути", run: () => restore(s) }); })));
  open("song");
}
function restore(s) {
  const { rep } = marks(s.id);
  mark(s.id, { unknown: false, badIntro: false, ...(rep ? { rep: Object.fromEntries(Object.keys(rep).map((v) => [v, false])) } : {}) });
  close("song");
  toast(`«${s.title}» знову в грі`);
}
const go = (opts) => { close("song"); play(opts); };

// ---------- the screen ----------
/** Opens the list showing "weak", "new", a knowledge level such as "k2"…, or a search. */
export function showList({ show = view.show, q = "" } = {}) {
  view.show = show; view.q = q;
  $("#songSearch").value = q;
}
export function paint() {
  const chips = BANDS[view.show] ? [[view.show, BANDS[view.show]], ...FILTERS] : FILTERS;
  $("#songFilter").replaceChildren(...chips.map(([value, text]) => h("label", null, h("input", { type: "radio", name: "show", value, checked: value === view.show }), h("span", null, text))));
  $("#songSort").value = view.sort;
  refresh();
}
/** Progress changed while the list or a card is open. */
export function update() {
  if ($("#song").open && opened) { const d = $("#song"), y = d.scrollTop; showSong(opened); d.scrollTop = y; }
  if (!$("#songs").hidden) refresh();
}
export const focusSearch = () => { $("#songSearch").focus(); $("#songSearch").select(); };

export function init(start) {
  play = start;
  rows = new Rows($("#songList"), buildRow);
  $("#songSearch").oninput = (e) => { view.q = e.target.value; refresh(); };
  $("#songSort").onchange = (e) => { view.sort = e.target.value; window.scrollTo(0, 0); refresh(); };
  $("#songFilter").onchange = (e) => { view.show = e.target.value; window.scrollTo(0, 0); refresh(); };
  $("#songFilter").onsubmit = (e) => e.preventDefault();
  const label = () => view.q.trim() || BANDS[view.show] || FILTERS.find(([v]) => v === view.show)?.[1] || "";
  $("#trainList").onclick = () => play({ mode: "free", list: [...list], label: label(), focus: "mix" });
  $("#listenList").onclick = () => play({ mode: "listen", list: [...list], label: label() });
  let waiting = false;
  const soon = () => { if (waiting) return; waiting = true; requestAnimationFrame(() => { waiting = false; if (!$("#songs").hidden) rows.paint(); }); };
  window.addEventListener("scroll", soon, { passive: true });
  window.addEventListener("resize", () => { if (!$("#songs").hidden) rows.measure(); });
  $("#songs").addEventListener("keydown", (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    const on = e.target.closest("[data-i]");
    if (!step || (!on && e.target.id !== "songSearch")) return;
    e.preventDefault();
    const i = on ? +on.dataset.i + step : 0;
    if (on && i < 0) return focusSearch();
    rows.focus(Math.min(list.length - 1, i));
  });
}
