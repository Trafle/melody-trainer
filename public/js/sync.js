// Google sign-in and progress in the account. The device is always right first: everything is saved locally at once,
// the account only adds what other devices have. Data is united on both sides, never replaced.
import { GOOGLE_CLIENT_ID, PROGRESS_API } from "./config.js";
import { normalize, emptyData, snapshot, news } from "./core.js";
import * as store from "./store.js";
import { $, $$, h, icon, ask, toast } from "./ui.js";

const KEY = "gm-session", OLD_KEY = "gm-google-token", DIRTY = "gm-unsent";
const SOON = 8000, STALE = 10 * 60e3, BEACON_LIMIT = 60000;
const RETRY = [15e3, 60e3, 300e3, 900e3];

let me = readJson(KEY); // {token, exp, sub, name, picture, rev}
let had = null;         // what the server has, as far as we know; null until the first successful exchange
let united = true;      // the server unites progress itself (false: an old server that stores what it gets)
let status = "", lastPull = 0, timer = 0, fails = 0, queue = Promise.resolve();

function readJson(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function put(key, value) { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch { /* the session just won't be remembered */ } }
const remember = () => put(KEY, me && JSON.stringify(me));
const claims = (jwt) => { try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))); } catch { return {}; } };

class Expired extends Error {}
async function api(method, query = "", body, extra = {}) {
  if (me.exp < Date.now() + 5000) throw new Expired();
  const r = await fetch(PROGRESS_API + query, { method, headers: { Authorization: "Bearer " + me.token, "Content-Type": "application/json" }, body: body && JSON.stringify(body), ...extra });
  if (r.status === 401) throw new Expired();
  if (!r.ok) throw new Error("sync " + r.status);
  return r.json();
}

// ---------- exchange ----------
/** Runs exchanges one at a time and keeps the status honest. */
function run(job) {
  if (!me) return Promise.resolve();
  return (queue = queue.then(async () => {
    if (!me) return;
    say("busy");
    try { await job(); fails = 0; say("ok"); } catch (e) {
      if (e instanceof Expired) return say("expired");
      say(navigator.onLine === false ? "offline" : "error");
      clearTimeout(timer);
      timer = setTimeout(sync, RETRY[Math.min(fails++, RETRY.length - 1)]);
    }
  }));
}
const sync = () => run(async () => { if (!had || Date.now() - lastPull > STALE) await pull(); await push(); });

async function pull() {
  const known = localStorage.getItem(DIRTY) ? -1 : me.rev ?? -1;
  const r = await api("GET", "?rev=" + known);
  if (r.token) Object.assign(me, { token: r.token, exp: r.exp }); // a long-lived token instead of Google's one-hour one
  united = r.rev !== undefined;
  if (r.same) had ||= snapshot(store.data);
  else {
    const server = normalize(r.data) || emptyData();
    had = snapshot(server);
    store.absorb(server);
  }
  me.rev = r.rev; lastPull = Date.now();
  if (r.name !== undefined) Object.assign(me, { name: r.name, picture: r.picture });
  remember(); paintFaces();
}

async function push(extra) {
  const part = news(store.data, had);
  if (part) {
    const r = await api("PUT", "", united ? { ...part, rev: me.rev } : store.data, extra);
    for (const l of part.log) had.log.add(l.id + ":" + l.t);
    for (const k of Object.keys(part.del)) { had.del.add(k); had.log.delete(k); }
    for (const [id, m] of Object.entries(part.songs)) had.songs[id] = m.ft || 0;
    had.settingsAt = Math.max(had.settingsAt, part.settings.at || 0); had.resetAt = part.resetAt;
    if (r.rev !== undefined) me.rev = r.rev;
    if (r.data) { const server = normalize(r.data); had = snapshot(server); store.absorb(server); } // another device wrote in between
    remember();
  }
  if (!news(store.data, had)) put(DIRTY, null);
}

/** The page is going away: send what's left in a request that outlives it. */
function flush() {
  if (!me || !had) return;
  const part = news(store.data, had);
  if (!part || !united) return;
  clearTimeout(timer);
  if (JSON.stringify(part).length < BEACON_LIMIT) run(() => push({ keepalive: true }));
}

store.onChange((kind) => {
  if (kind !== "local" || !me) return;
  put(DIRTY, "1");
  clearTimeout(timer);
  timer = setTimeout(sync, SOON);
});
document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); else if (me && Date.now() - lastPull > STALE) sync(); });
window.addEventListener("online", () => { if (me) sync(); });

// ---------- sign-in ----------
let gsi = null;
function loadGoogle() {
  return (gsi ||= new Promise((resolve, reject) => {
    const s = h("script", { src: "https://accounts.google.com/gsi/client", async: true, onload: resolve, onerror: () => { gsi = null; reject(new Error("google")); } });
    document.head.append(s);
  }).then(() => google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: (r) => signIn(r.credential), auto_select: true, use_fedcm_for_prompt: true })));
}
async function signIn(jwt) {
  const c = claims(jwt);
  if (!c.sub) return;
  me = { token: jwt, exp: c.exp * 1000, sub: c.sub, name: c.given_name || c.name || "", picture: c.picture || "" };
  had = null; put(OLD_KEY, null); remember();
  store.useAccount(c.sub);
  put(DIRTY, "1"); // compare everything once
  paint();
  await sync();
  if (status === "ok") toast("Прогрес тепер зберігається у твоєму акаунті");
}
async function signOut() {
  if (!(await ask({ title: "Вийти з акаунта?", text: "Прогрес залишиться в акаунті, але на цьому пристрої його не буде видно, поки не ввійдеш знову.", yes: "Вийти" }))) return;
  if (status !== "expired") await sync();
  clearTimeout(timer);
  me = null; had = null; status = "";
  remember(); put(DIRTY, null);
  store.leaveAccount();
  window.google?.accounts?.id.disableAutoSelect();
  paint();
}

// ---------- picture ----------
const TEXT = { "": "", busy: "Синхронізую…", ok: "Збережено в акаунті", offline: "Немає інтернету. Зберігаю на пристрої, надішлю пізніше", error: "Акаунт не відповідає. Зберігаю на пристрої, спробую ще", expired: "Увійди ще раз, щоб прогрес знову зберігався в акаунті" };
function say(s) { status = s; const el = $("#syncText"); if (el) el.textContent = TEXT[s]; document.body.classList.toggle("unsynced", s === "expired" || s === "error"); if (s === "expired") paint(); }

function paintFaces() {
  for (const el of $$(".face-pic")) {
    const img = me?.picture && h("img", { alt: "", src: me.picture, referrerPolicy: "no-referrer", width: 28, height: 28, onerror: () => el.replaceChildren(icon("user")) });
    el.replaceChildren(img || icon("user"));
  }
  $(".who").textContent = me?.name || "Налаштування";
}
export function paint() {
  paintFaces();
  const box = $("#account");
  if (!GOOGLE_CLIENT_ID) { box.hidden = true; return; }
  const needLogin = !me || status === "expired";
  const holder = needLogin && h("div.google");
  box.replaceChildren(...(me ? [h("div.who-row", null, h("b", null, me.name || "Акаунт Google"), h("button.link", { type: "button", onclick: signOut }, "Вийти"))] : [h("b", null, "Збережи прогрес")]),
    h("p", { id: "syncText" }, me ? TEXT[status] : "Увійди через Google, щоб прогрес не загубився і був однаковий на телефоні та комп’ютері."), ...(holder ? [holder] : []));
  if (holder && $("#settings").open) showButton(holder);
}
function showButton(holder) {
  loadGoogle().then(() => google.accounts.id.renderButton(holder, { type: "standard", theme: "filled_black", size: "large", shape: "pill", text: "signin_with", locale: "uk" }),
    () => { holder.textContent = "Google зараз недоступний. Перевір інтернет і відкрий це вікно ще раз."; });
}
export const signedIn = () => !!me;

export function init() {
  paint();
  $("#settings").addEventListener("opened", () => { const el = $(".google"); if (el && !el.childElementCount) showButton(el); });
  if (!GOOGLE_CLIENT_ID) return;
  if (me) { store.useAccount(me.sub); return void sync(); }
  // The first version kept Google's one-hour token: use it, or quietly ask Google for a new one.
  const old = localStorage.getItem(OLD_KEY), c = old && claims(old);
  if (!c) return;
  if (c.exp * 1000 > Date.now() + 60000) signIn(old);
  else loadGoogle().then(() => google.accounts.id.prompt(), () => {});
}
