// The song list, what the filters select from it, and how well every song is known.
import { unpack, knowledge, chooseClip, clipsOf, isPlayable, decadeOf, DAY } from "./core.js";
import { data, marks } from "./store.js";

export let songs = [], byId = new Map(), alias = {};

export async function loadSongs() {
  const r = await fetch("songs.min.json");
  if (!r.ok) throw new Error("songs " + r.status);
  const file = await r.json();
  alias = file.alias || {};
  songs = unpack(file);
  byId = new Map(songs.map((s) => [s.id, s]));
  for (const [from, to] of Object.entries(alias)) if (byId.has(to)) byId.set(+from, byId.get(to));
}

// ---------- videos that don't play ----------
// Remembered on this device only: the reason may be the country or a passing problem, so it is forgotten in two weeks.
const DEAD = "gm-dead", DEAD_DAYS = 14;
const dead = new Set(), deadAt = (() => { try { return JSON.parse(localStorage.getItem(DEAD)) || {}; } catch { return {}; } })();
for (const [vid, t] of Object.entries(deadAt)) if (Date.now() - t < DEAD_DAYS * DAY) dead.add(vid); else delete deadAt[vid];
export function markDead(vid) {
  dead.add(vid); deadAt[vid] = Date.now();
  try { localStorage.setItem(DEAD, JSON.stringify(deadAt)); } catch { /* only costs a retry next time */ }
}
/** Videos not to use for this song: the broken ones and those the person marked ("чути слова", "не та пісня"). */
function without(s) {
  const rep = marks(s.id).rep;
  return rep ? new Set([...dead, ...Object.keys(rep).filter((v) => rep[v])]) : dead;
}

// ---------- selection ----------
/** Why a song isn't played: "off" (the person's choice), "bad" (marked recordings, no other left), "gone", or "". */
export function whyHidden(s) {
  const m = marks(s.id);
  if (m.unknown) return "off";
  if (m.badIntro) return "bad";
  if (isPlayable(s, without(s))) return "";
  return m.rep && isPlayable(s, dead) ? "bad" : "gone";
}
export const DECADE_MIN = 10; // a decade gets its own button from this many songs
export function decades() {
  const n = new Map();
  for (const s of songs) n.set(decadeOf(s.year), (n.get(decadeOf(s.year)) || 0) + 1);
  return [...n].filter(([, c]) => c >= DECADE_MIN).map(([d]) => d).sort((a, b) => a - b);
}
export function selection() {
  const { region = "all", decades: ds = [] } = data.settings;
  return songs.filter((s) => (region === "all" || s.world === (region === "world")) && (!ds.length || ds.includes(decadeOf(s.year))) && !whyHidden(s));
}

export const clipFor = (s) => chooseClip(s, { part: data.settings.part, cap: data.settings.cap, pref: marks(s.id).clip, off: marks(s.id).off, dead: without(s) });
export const clipsFor = (s) => clipsOf(s, { cap: data.settings.cap, off: marks(s.id).off, dead: without(s) });
/** The original recording from its chorus, for listening after the answer. */
export const originalClip = (s) => (s.orig && !without(s).has(s.orig) ? { kind: "original", key: "orig", vid: s.orig, start: Math.max(0, (s.chorusAt || 0) + (marks(s.id).off?.orig || 0)), end: null } : null);

// ---------- knowledge ----------
let cache = null;
/** Map id -> knowledge, recomputed only after new answers or once an hour. */
export function know() {
  const { log } = data, last = log[log.length - 1];
  const key = log.length + ":" + (last ? last.t : 0) + ":" + Math.floor(Date.now() / 36e5) + ":" + songs.length;
  if (!cache || cache.key !== key) cache = { key, map: knowledge(log, Date.now(), alias) };
  return cache.map;
}
/** Knowledge of one song at a moment, without recomputing everything. */
export const knowOne = (id, log = data.log) => knowledge(log.filter((l) => (alias[l.id] || l.id) === id)).get(id) || null;
