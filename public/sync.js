"use strict";
// Google sign-in + progress sync. Depends on app.js globals: data, save, renderSummary, updatePoolInfo.
(function () {
  const cfg = window.APP_CONFIG || {};
  const TOKEN_KEY = "gm-google-token";
  let token = null, profile = null, pushTimer = 0, gsiReady = false;

  function tokenExp(t) {
    try { return JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).exp * 1000; } catch (e) { return 0; }
  }
  function validToken() { return token && tokenExp(token) > Date.now() + 60000; }

  async function api(method, body) {
    if (!validToken()) { promptSilently(); throw new Error("token expired"); }
    const r = await fetch(cfg.progressApi, {
      method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401) { signOut(true); throw new Error("unauthorized"); }
    return r.json();
  }

  function merge(local, remote) {
    if (!remote) return local;
    const songs = { ...remote.songs };
    for (const [id, r] of Object.entries(local.songs || {})) {
      const o = songs[id];
      if (!o) { songs[id] = r; continue; }
      const a = (r.got || 0) + (r.miss || 0), b = (o.got || 0) + (o.miss || 0);
      const pick = a > b || (a === b && (r.last || 0) >= (o.last || 0)) ? r : o;
      songs[id] = { ...pick, unknown: r.unknown || o.unknown, badIntro: r.badIntro || o.badIntro };
    }
    const seen = new Set(), log = [];
    for (const l of [...(remote.log || []), ...(local.log || [])]) {
      const k = l.id + ":" + l.t;
      if (!seen.has(k)) { seen.add(k); log.push(l); }
    }
    log.sort((x, y) => x.t - y.t);
    return { songs, log: log.slice(-20000), settings: local.settings || remote.settings };
  }

  async function pull() {
    const res = await api("GET");
    profile = { name: res.name, picture: res.picture };
    const merged = merge(data, res.data);
    Object.assign(data, merged);
    save();
    renderAccount();
    if (typeof renderSummary === "function") renderSummary();
    if (typeof updatePoolInfo === "function") updatePoolInfo();
    await push();
  }

  async function push() {
    if (!validToken()) return;
    try { await api("PUT", data); setStatus("Синхронізовано"); } catch (e) { setStatus("Не вдалося синхронізувати"); }
  }

  // Called by app.js after every change.
  window.scheduleSync = function () {
    if (!token) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(push, 4000);
  };
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && token) push(); });

  function onCredential(resp) {
    token = resp.credential;
    localStorage.setItem(TOKEN_KEY, token);
    pull().catch(() => {});
  }

  function promptSilently() { if (gsiReady) google.accounts.id.prompt(); }

  function signOut(keepAutoSelect) {
    token = null; profile = null;
    localStorage.removeItem(TOKEN_KEY);
    if (gsiReady && !keepAutoSelect) google.accounts.id.disableAutoSelect();
    renderAccount();
  }

  function setStatus(t) { const el = document.getElementById("accStatus"); if (el) el.textContent = t; }

  function renderAccount() {
    const box = document.getElementById("account");
    if (!box) return;
    box.innerHTML = "";
    if (token && profile) {
      const b = document.createElement("button");
      b.className = "avatar";
      b.title = profile.name || "Акаунт";
      if (profile.picture) { const img = document.createElement("img"); img.src = profile.picture; img.referrerPolicy = "no-referrer"; b.appendChild(img); }
      else b.textContent = (profile.name || "?")[0];
      b.onclick = () => document.getElementById("accountModal").classList.remove("hidden");
      box.appendChild(b);
      document.getElementById("accName").textContent = profile.name || "";
    } else if (gsiReady) {
      const holder = document.createElement("div");
      box.appendChild(holder);
      google.accounts.id.renderButton(holder, { type: "icon", shape: "circle", theme: "filled_black", size: "large" });
    }
  }

  function init() {
    if (!cfg.googleClientId) return;
    const saved = localStorage.getItem(TOKEN_KEY);
    if (saved && tokenExp(saved) > Date.now() + 60000) { token = saved; pull().catch(() => {}); }
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => {
      google.accounts.id.initialize({ client_id: cfg.googleClientId, callback: onCredential, auto_select: true, use_fedcm_for_prompt: true });
      gsiReady = true;
      if (!token && saved) google.accounts.id.prompt(); // returning user: silent re-login
      renderAccount();
    };
    document.head.appendChild(s);
    document.getElementById("signOutBtn").onclick = () => { signOut(false); document.getElementById("accountModal").classList.add("hidden"); };
    document.getElementById("accClose").onclick = () => document.getElementById("accountModal").classList.add("hidden");
  }
  init();
})();
