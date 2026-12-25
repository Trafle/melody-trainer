// The person's progress on this device: load, save, back up, and stay in step with other tabs.
import { emptyData, normalize, merge, same, answerKey, trimLog, DAY } from "./core.js";

const KEY = "gm-trainer-v1";          // same key as in the first version: old progress is simply continued
const BACKUP = "gm-trainer-backup";   // yesterday's state, replaced once a day
const BROKEN = "gm-trainer-broken";   // text that could not be read, kept instead of being overwritten

export let data = load();
const listeners = new Set();
/** f(kind) runs after every change; kind is "local", or "remote" when it came from another tab or device. */
export const onChange = (f) => { listeners.add(f); };
const emit = (kind) => listeners.forEach((f) => f(kind));

function read(key) {
  try { return normalize(JSON.parse(localStorage.getItem(key))); } catch { return null; }
}
/** Saves a text; when there is no room for it, the daily copy makes way. */
function write(key, value) {
  try { localStorage.setItem(key, value); return true; } catch { /* full, or storage is blocked */ }
  if (key === BACKUP) return false;
  try { localStorage.removeItem(BACKUP); localStorage.setItem(key, value); return true; } catch { return false; }
}

function load() {
  let raw = null;
  try { raw = localStorage.getItem(KEY); } catch { /* storage is blocked: play without saving */ }
  const d = read(KEY);
  if (d) return d;
  if (raw) write(BROKEN, raw);
  return read(BACKUP) || emptyData();
}

export let saveFailed = false;
export function save(kind = "local") {
  saveFailed = !write(KEY, JSON.stringify(data));
  emit(kind);
}

/** Once a day, before the first change, yesterday's progress is copied aside. */
function backup() {
  let at = 0;
  try { at = +localStorage.getItem(BACKUP + "-at") || 0; } catch { return; }
  if (Date.now() - at < DAY || !data.log.length) return;
  if (write(BACKUP, JSON.stringify(data))) write(BACKUP + "-at", String(Date.now()));
}

// ---------- changes ----------
export const marks = (id) => data.songs[id] || {};

/** Per-song marks: {fav, unknown, clip, off, rep…}. Clearing one writes false so that other devices see it. */
export function mark(id, change) {
  data.songs[id] = { ...data.songs[id], ...change, ft: Date.now() };
  save();
}
export function set(key, value) {
  data.settings[key] = value;
  data.settings.at = Date.now();
  save();
}

export function addAnswer(answer) {
  backup();
  const last = data.log[data.log.length - 1];
  if (last && answer.t <= last.t) answer.t = last.t + 1; // keeps the log in order and every key unique
  data.log.push(answer);
  data.log = trimLog(data.log);
  save();
  return answer;
}
export function removeAnswer(answer) {
  const key = answerKey(answer), i = data.log.findLastIndex ? data.log.findLastIndex((l) => answerKey(l) === key) : data.log.findIndex((l) => answerKey(l) === key);
  if (i >= 0) data.log.splice(i, 1);
  data.del[key] = 1;
  save();
}
/** Forgets all answers here and on every other device; hidden songs, favourites and settings stay. */
export function resetStats() {
  write(BACKUP, JSON.stringify(data));
  data = { ...data, log: [], del: {}, resetAt: Date.now() };
  save();
}
/** Adds progress from another copy (a file, another tab, the account). Returns how many answers were new. */
export function absorb(other, kind = "remote") {
  const before = data, merged = merge(data, other);
  data = merged;
  if (!same(before, merged)) save(kind);
  return Math.max(0, merged.log.length - before.log.length);
}
export const parseCopy = (text) => { try { return normalize(JSON.parse(text)); } catch { return null; } };

// ---------- accounts ----------
// Progress belongs to an account once someone signs in. Another person signing in on this device gets their own.
const stash = (owner) => KEY + "@" + owner;
export function useAccount(owner) {
  if (data.owner === owner) return;
  const kept = read(stash(owner));
  if (data.owner) { write(stash(data.owner), JSON.stringify(data)); data = kept || emptyData(); } // someone else's progress was here
  else if (kept) data = merge(data, kept); // played signed out for a while: both parts are theirs
  data.owner = owner;
  save("remote");
  if (!saveFailed) try { localStorage.removeItem(stash(owner)); } catch { /* stays as a spare copy */ }
}
/** Signing out: the account's progress is put aside on this device, the settings stay. */
export function leaveAccount() {
  if (!data.owner) return;
  write(stash(data.owner), JSON.stringify(data));
  data = { ...emptyData(), settings: data.settings };
  save("remote");
}

// ---------- other tabs ----------
window.addEventListener("storage", (e) => {
  if (e.key !== KEY || !e.newValue) return;
  const other = parseCopy(e.newValue);
  if (!other || (other.owner || "") !== (data.owner || "")) return;
  data = merge(data, other);
  if (!same(data, other)) write(KEY, JSON.stringify(data)); // the other tab hadn't seen our latest answers
  emit("remote");
});

/** Asks the browser not to clear our storage when space runs low. */
export function keepStorage() { navigator.storage?.persist?.().catch(() => {}); }
