// Everything the browser tests share: a static server for public/, and pages where YouTube, Google and the
// progress API are replaced by local stand-ins, so the tests need no network and make no sound.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PUBLIC = path.join(HERE, "..", "public");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".png": "image/png", ".woff2": "font/woff2" };
const COVER = '<svg xmlns="http://www.w3.org/2000/svg" width="250" height="250"><rect width="250" height="250" fill="#7a5cff"/><circle cx="125" cy="125" r="46" fill="#0005"/></svg>';
const read = (name) => fs.readFileSync(path.join(HERE, name), "utf8");

/** Serves a folder the way the hosting does; `change(name, text)` can alter files on the way. */
export function serve(root = PUBLIC, change = (_, body) => body) {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"), file = path.join(root, name);
    if (!file.startsWith(root) || !fs.existsSync(file)) return res.writeHead(404).end();
    const type = TYPES[path.extname(file)] || "application/octet-stream", packed = !/png|woff2/.test(type);
    const body = change(name.slice(1), fs.readFileSync(file));
    res.writeHead(200, { "content-type": type, "cache-control": "public, max-age=0, must-revalidate", ...(packed ? { "content-encoding": "gzip" } : {}) }).end(packed ? zlib.gzipSync(body) : body);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ url: `http://localhost:${server.address().port}/`, close: () => { server.closeAllConnections(); server.close(); } })));
}

export async function progressServer() {
  const child = spawn("python3", [path.join(HERE, "progress_server.py")], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise((done) => child.stdout.once("data", (d) => done(+d)));
  return { url: `http://127.0.0.1:${port}/`, close: () => child.kill() };
}

export const launch = () => chromium.launch();

/**
 * A new device. yt: settings of the fake YouTube; saved: progress already on the device; person: who Google signs in;
 * api: address of the progress server. `device.errors` collects everything that went wrong on its pages.
 */
export async function device(browser, { width = 390, height = 844, touch = width < 900, yt = {}, youtube = true, saved, person, api, sw = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, serviceWorkers: sw ? "allow" : "block", locale: "uk-UA" });
  ctx.setDefaultTimeout(8000);
  const state = { youtube, api: !!api, errors: [] };
  await ctx.addInitScript(`window.__yt = ${JSON.stringify(yt)}; window.__person = ${JSON.stringify(person)};`);
  if (saved) await ctx.addInitScript(`if (location.protocol === "http:" && !localStorage.getItem("gm-trainer-v1")) localStorage.setItem("gm-trainer-v1", ${JSON.stringify(JSON.stringify(saved))});`);
  await ctx.route("https://www.youtube.com/iframe_api", (r) => (state.youtube ? r.fulfill({ contentType: "text/javascript", body: read("fake_youtube.js") }) : r.abort()));
  await ctx.route("https://accounts.google.com/**", (r) => (person ? r.fulfill({ contentType: "text/javascript", body: read("fake_google.js") }) : r.abort()));
  await ctx.route("https://cdn-images.dzcdn.net/**", (r) => r.fulfill({ contentType: "image/svg+xml", body: COVER }));
  await ctx.route("https://*.on.aws/**", async (r) => {
    if (!state.api) return r.abort();
    const q = r.request(), cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "GET,PUT" };
    if (q.method() === "OPTIONS") return r.fulfill({ status: 200, headers: cors });
    const a = await fetch(api + new URL(q.url()).search, { method: q.method(), headers: { authorization: q.headers().authorization, "accept-encoding": "gzip" }, body: q.postData() || undefined });
    return r.fulfill({ status: a.status, headers: { "content-type": "application/json", ...cors }, body: await a.text() });
  });
  ctx.on("page", (p) => {
    p.on("pageerror", (e) => state.errors.push(e.stack || e.message));
    p.on("console", (m) => { if (m.type() === "error" && !/net::ERR|Failed to load resource/.test(m.text())) state.errors.push(m.text()); });
  });
  return Object.assign(state, { ctx, close: () => ctx.close(), open: async (url) => {
    const p = await ctx.newPage();
    await p.goto(url);
    await p.waitForFunction(() => document.querySelector("#about").textContent || /не завант/.test(document.querySelector("#poolInfo").textContent));
    return p;
  } });
}

/** Saved progress of a page. */
export const saved = (p) => p.evaluate(() => JSON.parse(localStorage.getItem("gm-trainer-v1")) || { log: [], songs: {}, settings: {} });
/** Waits until a song is heard. */
export const heard = (p) => p.waitForFunction(() => !document.querySelector("#yesBtn").disabled && !document.querySelector("#guess").hidden && document.querySelector("#veil").classList.contains("on"));
/** Taps right after the buttons changed their meaning don't count, so the tests, too, wait like a person. */
export const calm = (p) => p.waitForTimeout(400);
/** Waits until a song is heard and can be answered. */
export const music = (p) => heard(p).then(() => calm(p));

/** Starts what a test file needs; the addresses are filled in before its first test runs. */
export function setup({ withApi = false } = {}) {
  const env = {};
  before(async () => { [env.site, env.browser, env.api] = await Promise.all([serve(), launch(), withApi && progressServer()]); });
  after(async () => { await env.browser.close(); env.site.close(); env.api && env.api.close(); });
  /** One test on a fresh device; an error on any of its pages fails the test. */
  env.it = (name, options, run) => test(name, async () => {
    const d = await device(env.browser, options);
    try { await run(d); assert.deepEqual(d.errors, []); } finally { await d.close(); }
  });
  /** Opens the app and starts a game in the given mode. */
  env.start = async (d, mode) => { const p = await d.open(env.site.url); if (mode) await p.click(`.mode:has-text("${mode}")`); await p.click("#startBtn"); return p; };
  return env;
}

export const file = JSON.parse(fs.readFileSync(PUBLIC + "/songs.min.json"));
const DAY = 864e5, NOW = Date.now();
/** A saved answer to song number i of the list, given some days ago. */
export const answer = (i, ok, days, more = {}) => ({ id: file.songs[i].i, ok, ms: 1500, t: NOW - Math.round(days * DAY) - i, mode: "free", part: "chorus", ...more });
export const progress = (...log) => ({ songs: {}, log, settings: {} });
export const text = (p, sel) => p.locator(sel).innerText();
export const title = (p) => text(p, "#ansTitle");
export const answered = (p) => p.waitForSelector("#answer:not([hidden])").then(() => calm(p));
/** What is heard now: [[video, second], …]. */
export const playing = (p) => p.evaluate(() => window.__yt.players.filter((x) => x.state === 1 && !x.muted).map((x) => [x.vid, Math.round(x.now())]));
export const silence = (p) => p.waitForFunction(() => !window.__yt.players.some((x) => x.state === 1 && !x.muted), null, { timeout: 1000 });
export const sound = (p) => p.waitForFunction(() => window.__yt.players.some((x) => x.state === 1 && !x.muted));
