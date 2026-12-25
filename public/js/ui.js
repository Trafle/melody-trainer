// Small DOM helpers shared by the screens.
import { plural } from "./core.js";

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** h("li.row", {title: "…", onclick: f}, child, "text") builds an element. Text is never parsed as HTML. */
export function h(spec, props, ...kids) {
  const [tag, ...classes] = spec.split(".");
  const el = document.createElement(tag || "div");
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list" && k !== "form") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

const SVG = "http://www.w3.org/2000/svg";
export function icon(name) {
  const svg = document.createElementNS(SVG, "svg"), use = document.createElementNS(SVG, "use");
  svg.setAttribute("class", "i"); svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}
export const setIcon = (root, name) => $("use", root).setAttribute("href", "#i-" + name);

// ---------- dialogs ----------
// Native <dialog>: focus stays inside, Esc and the Android back gesture close it.
export function open(id) {
  const d = $("#" + id);
  if (!d.open) { d.showModal(); d.dispatchEvent(new Event("opened")); }
  return d;
}
export const close = (id) => $("#" + id).close();
export const anyOpen = () => $("dialog[open]");
export function initDialogs() {
  for (const d of $$("dialog")) d.addEventListener("click", (e) => {
    if (e.target === d || e.target.closest("[data-close]")) d.close(); // the backdrop counts as the dialog itself
  });
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-open]"); if (b) open(b.dataset.open); });
}

/** Asks a yes/no question; resolves to true or false. */
export function ask({ title, text, yes }) {
  $("#askH").textContent = title; $("#askText").textContent = text; $("#askYes").textContent = yes;
  const d = open("ask");
  return new Promise((done) => {
    const finish = (v) => { d.onclose = $("#askYes").onclick = $("#askNo").onclick = null; if (d.open) d.close(); done(v); };
    $("#askYes").onclick = () => finish(true);
    $("#askNo").onclick = () => finish(false);
    d.onclose = () => finish(false);
  });
}

// ---------- toast ----------
let toastTimer = 0;
/** A short note at the bottom, optionally with one action: toast("Прибрано", {label: "Повернути", run}). */
export function toast(text, action, ms = action ? 7000 : 3500) {
  const box = $("#toast");
  const hide = () => { clearTimeout(toastTimer); box.classList.remove("on"); };
  box.replaceChildren(h("span", null, text), ...(action ? [h("button", { type: "button", onclick: () => { hide(); action.run(); } }, action.label)] : []));
  box.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, ms);
}

export const buzz = (pattern) => { try { navigator.vibrate?.(pattern); } catch { /* not allowed before the first tap */ } };

/** Cover pictures: sharp enough for the size shown, and an empty tile instead of a broken image. */
export function setCover(img, url) {
  img.onerror = () => { img.onerror = null; img.removeAttribute("src"); };
  if (url) img.src = url; else img.removeAttribute("src");
}

const dateFmt = new Intl.DateTimeFormat("uk", { day: "numeric", month: "short" });
export const shortDate = (t) => dateFmt.format(t);
/** When a song comes back: "сьогодні", "завтра", "через 5 днів", "12 бер." */
export function whenNext(t, now = Date.now()) {
  const midnight = new Date(now).setHours(24, 0, 0, 0);
  if (t < midnight) return "сьогодні";
  const days = Math.floor((t - midnight) / 864e5) + 1;
  return days === 1 ? "завтра" : days < 30 ? `через ${days} ${plural(days, "день", "дні", "днів")}` : shortDate(t);
}
