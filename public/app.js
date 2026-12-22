"use strict";
// Вгадай мелодію trainer: plays the instrumental part right before the first sung line (or a hook break).

const $ = (s) => document.querySelector(s);
const STORE = "gm-trainer-v1";
const STOP_MARGIN = 1.0; // seconds before the first sung line (pickup notes and breaths start early)
const MORE_SECONDS = 15;
const SPRINT_SECONDS = 60;

let SONGS = [];
let byId = new Map();
let player = null, playerReady = false;
let data = load();
let session = null;
let raf = 0;

// ---------- storage ----------
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE));
    if (d && d.songs) return d;
  } catch (e) {}
  return { songs: {}, log: [], settings: { decades: [], mode: "free", hideFlagged: false } };
}
function save() { localStorage.setItem(STORE, JSON.stringify(data)); if (window.scheduleSync) window.scheduleSync(); }
function rec(id) { return data.songs[id] || (data.songs[id] = { box: 0, got: 0, miss: 0, last: 0 }); }


// ---------- knowledge score ----------
// Per-song "how well I know it", 0..1, derived only from data.log (so it syncs with the log).
// 1) Each attempt gets a quality q: a miss is 0; a correct answer scores higher the faster it came
//    relative to that song's intro, and loses a bit for replays and for multiple choice (easier).
// 2) Attempts are blended with recency weights (newest counts most) and shrunk toward a prior
//    until there are enough attempts to trust (Bayesian-style).
// 3) A memory "stability" in days grows with good answers and collapses on misses (spaced-repetition
//    style); retention decays with time since the last attempt, so untouched songs fade slowly.
const K_PRIOR = 0.25, K_PRIOR_W = 0.5, K_RECENCY = 0.7;
function attemptQuality(l, song) {
  if (!l.ok) return 0;
  const intro = Math.max(3000, l.clipMs || Math.min(song ? song.vocalMs || 15000 : 15000, (data.settings.cap > 0 ? data.settings.cap : 30) * 1000));
  const tau = Math.max(3500, intro * 0.6);
  const speed = l.ms > 0 ? Math.exp(-Math.max(0, l.ms - 1200) / tau) : 0.6;
  let q = 0.45 + 0.55 * speed;
  q *= Math.pow(0.88, Math.min(4, l.replays || 0));
  if (l.mode === "quiz") q *= 0.8;
  return q;
}
let knowCache = null;
function knowledgeMap() {
  const key = data.log.length + ":" + (data.log.length ? data.log[data.log.length - 1].t : 0) + ":" + Math.floor(Date.now() / 36e5);
  if (knowCache && knowCache.key === key) return knowCache.map;
  const per = new Map();
  for (const l of data.log) { let a = per.get(l.id); if (!a) per.set(l.id, (a = [])); a.push(l); }
  const now = Date.now(), map = new Map();
  for (const [id, arr] of per) {
    arr.sort((a, b) => a.t - b.t);
    const song = byId.get(id);
    let sw = 0, sq = 0, stab = 1, okN = 0;
    arr.forEach((l, i) => {
      const q = attemptQuality(l, song);
      const w = Math.pow(K_RECENCY, arr.length - 1 - i);
      sw += w; sq += w * q;
      if (l.ok) { okN++; stab = Math.min(365, stab * (1.6 + 1.6 * q)); } else stab = Math.max(0.5, stab * 0.3);
    });
    const mean = (sq + K_PRIOR * K_PRIOR_W) / (sw + K_PRIOR_W);
    const days = (now - arr[arr.length - 1].t) / 864e5;
    const retention = Math.exp(-days / stab);
    const score = mean * (0.55 + 0.45 * retention);
    const fast = arr.filter((l) => l.ok && l.ms > 0).map((l) => l.ms).sort((a, b) => a - b);
    const recent = arr.slice(-10);
    const avgSec = recent.reduce((a, l) => a + (l.ok && l.ms > 0 ? Math.min(SPEED_SCALE, l.ms / 1000) : SPEED_SCALE), 0) / recent.length;
    map.set(id, { score, avgSec, n: arr.length, ok: okN, stab, retention, last: arr[arr.length - 1].t, bestMs: fast[0] || 0 });
  }
  knowCache = { key, map };
  return map;
}
const knowOf = (id) => knowledgeMap().get(id) || null;
const SPEED_SCALE = 5; // seconds: bar is full at 0 s, empty at 5 s or more (a miss counts as 5 s)
const speedCls = (sec) => (sec <= 1.5 ? "k4" : sec <= 2.5 ? "k3" : sec <= 3.5 ? "k2" : "k1");
const KNOW_BANDS = [[0.8, "Знаю напам'ять", "k4"], [0.6, "Добре", "k3"], [0.35, "Так собі", "k2"], [0, "Слабо", "k1"]];
const bandOf = (sc) => KNOW_BANDS.find(([t]) => sc >= t);

// ---------- helpers ----------
const decadeOf = (y) => Math.floor(y / 10) * 10;
const decadeLabel = (d) => (d === 1990 ? "90-ті" : d === 2000 ? "2000-ні" : `${d}-ті`);
const plural = (n, one, few, many) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
function show(id) { document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === id)); }

// ---------- home ----------
async function init() {
  if (!data.settings.v2) { data.settings.v2 = 1; if (data.settings.mode === "mistakes") data.settings.mode = "free"; save(); }
  try {
    const r = await fetch("songs.json", { cache: "no-cache" });
    SONGS = (await r.json()).filter(playable);
  } catch (e) { SONGS = []; }
  byId = new Map(SONGS.map((s) => [s.id, s]));
  const decades = [...new Set(SONGS.map((s) => decadeOf(s.year)))].sort();
  const box = $("#decades");
  box.innerHTML = "";
  data.settings.decades = data.settings.decades.filter((d) => decades.includes(d));
  const all = document.createElement("button");
  all.className = "chip" + (data.settings.decades.length ? "" : " on");
  all.textContent = "Усі";
  all.onclick = () => { data.settings.decades = []; box.querySelectorAll(".chip").forEach((x) => x.classList.toggle("on", x === all)); save(); updatePoolInfo(); };
  box.appendChild(all);
  decades.forEach((d) => {
    const b = document.createElement("button");
    b.className = "chip" + (data.settings.decades.includes(d) ? " on" : "");
    b.textContent = decadeLabel(d);
    b.onclick = () => {
      const i = data.settings.decades.indexOf(d);
      i >= 0 ? data.settings.decades.splice(i, 1) : data.settings.decades.push(d);
      b.classList.toggle("on");
      all.classList.toggle("on", !data.settings.decades.length);
      save(); updatePoolInfo();
    };
    box.appendChild(b);
  });
  document.querySelectorAll("#modes .chip").forEach((b) => {
    b.classList.toggle("on", b.dataset.mode === data.settings.mode);
    b.onclick = () => {
      data.settings.mode = b.dataset.mode; save();
      document.querySelectorAll("#modes .chip").forEach((x) => x.classList.toggle("on", x === b));
      updatePoolInfo();
    };
  });
  if (!data.settings.region) data.settings.region = "all";
  const hasWorld = SONGS.some((s) => s.region === "world");
  $("#regionSection").classList.toggle("hidden", !hasWorld);
  if (!hasWorld) data.settings.region = "all";
  document.querySelectorAll("#regions .chip").forEach((b) => {
    b.classList.toggle("on", b.dataset.region === data.settings.region);
    b.onclick = () => {
      data.settings.region = b.dataset.region; save();
      document.querySelectorAll("#regions .chip").forEach((x) => x.classList.toggle("on", x === b));
      updatePoolInfo();
    };
  });
  if (!data.settings.part) data.settings.part = "intro";
  const hasBreaks = SONGS.some((s) => (s.breaks && s.breaks.length) || s.inst);
  // New format (Ihor, 2026-12-18): the chorus from an instrumental/karaoke version is the default part.
  if (!data.settings.chorusDefault) { data.settings.chorusDefault = 1; data.settings.part = "chorus"; save(); }
  $("#partsSection").classList.toggle("hidden", !hasBreaks);
  if (!hasBreaks) data.settings.part = "intro";
  document.querySelectorAll("#parts .chip").forEach((b) => {
    b.classList.toggle("on", b.dataset.part === data.settings.part);
    b.onclick = () => {
      data.settings.part = b.dataset.part; save();
      document.querySelectorAll("#parts .chip").forEach((x) => x.classList.toggle("on", x === b));
      updatePoolInfo();
    };
  });
  if (data.settings.cap === undefined) data.settings.cap = -1;
  // Ihor (2026-12-18): by default play from the known part to the end of the track, no stop.
  if (!data.settings.noStopDefault) { data.settings.noStopDefault = 1; data.settings.cap = -1; save(); }
  document.querySelectorAll("#caps .chip").forEach((b) => {
    b.classList.toggle("on", +b.dataset.cap === data.settings.cap);
    b.onclick = () => {
      data.settings.cap = +b.dataset.cap; save();
      document.querySelectorAll("#caps .chip").forEach((x) => x.classList.toggle("on", x === b));
    };
  });
  updatePoolInfo();
  renderSummary();
}

function renderSummary() {
  const log = data.log;
  const day = new Date().toDateString();
  $("#sumAcc").textContent = log.length ? Math.round((log.filter((l) => l.ok).length / log.length) * 100) + "%" : "—";
  $("#sumHeard").textContent = Object.keys(data.songs).filter((id) => byId.has(+id)).length;
  $("#sumToday").textContent = log.filter((l) => new Date(l.t).toDateString() === day).length;
}

function pool(mode = data.settings.mode) {
  const ds = data.settings.decades;
  return SONGS.filter((s) => {
    const r = data.songs[s.id];
    if (r && (r.unknown || r.badIntro)) return false;
    if (data.settings.hideFlagged && s.flag) return false;
    if (ds.length && !ds.includes(decadeOf(s.year))) return false;
    const region = data.settings.region || "all";
    if (region !== "all" && (s.region || "ua") !== region) return false;
    const part = data.settings.part || "intro";
    if (part === "middle" && !breakList(s, CLIP_MIN).length) return false;
    if (mode === "mistakes") return r && r.miss > 0 && r.box <= 2;
    return true;
  });
}
function updatePoolInfo() {
  const n = pool().length;
  $("#poolInfo").textContent = SONGS.length
    ? (n ? `${n} ${plural(n, "пісня", "пісні", "пісень")} у добірці` + (n < 15 ? " — мало, оберіть «Усі» або інше десятиліття" : "") : "У добірці немає пісень — змініть фільтри")
    : "Список пісень ще будується…";
  $("#startBtn").disabled = !n;
}

// ---------- session ----------
function startSession(modeOverride) {
  // A one-off drill ("Тренувати помилки") must not change the saved mode: it used to stick,
  // and every later session then replayed only those few missed songs.
  const mode = modeOverride || data.settings.mode;
  const p = pool(mode);
  if (!p.length) return;
  session = { mode, pool: p, played: new Set(), results: [], current: null, undo: [], streak: 0, sprintEnd: 0 };
  if (session.mode === "sprint") session.sprintEnd = Date.now() + SPRINT_SECONDS * 1000;
  show("play");
  requestWakeLock();
  nextSong();
}

function pickSong() {
  const now = Date.now();
  let fresh = session.pool.filter((s) => !session.played.has(s.id));
  if (!fresh.length) return null;
  // Mix (Ihor): two Ukrainian songs for every foreign one.
  const ua = fresh.filter((s) => (s.region || "ua") === "ua"), world = fresh.filter((s) => s.region === "world");
  if (ua.length && world.length) fresh = Math.random() < 2 / 3 ? ua : world;
  // ~30% of the time revisit a weak song (Leitner box 1-2) if any.
  const km = knowledgeMap();
  const weak = fresh.filter((s) => { const k = km.get(s.id); const r = data.songs[s.id]; return (k && k.score < 0.45) || (r && r.miss > 0 && r.box <= 2); });
  if (weak.length && Math.random() < 0.3) return weak[(Math.random() * weak.length) | 0];
  // Prefer songs not seen recently.
  const scored = fresh.map((s) => { const r = data.songs[s.id]; const age = r ? now - r.last : 1e12; return [s, Math.random() * Math.min(age, 1e10) * (1 + 0.5 * (5 - (r ? r.box : 0)))]; });
  scored.sort((a, b) => b[1] - a[1]);
  return scored[0][0];
}

// Clip rule (Ihor): every clip gives at least 6 s of music without vocals. If the intro is shorter,
// play a vocal-free stretch from the middle; if no 6 s stretch exists anywhere, 5 s will do;
// a song with neither is not played at all.
const CLIP_GOOD = 6, CLIP_MIN = 5;
const introLen = (s) => s.vocalMs / 1000 - STOP_MARGIN;
const breakList = (s, min) => (s.breaks || []).filter(([a, b]) => (b - a) / 1000 - STOP_MARGIN >= min);
function clipOptions(s) {
  for (const min of [CLIP_GOOD, CLIP_MIN]) {
    const intro = introLen(s) >= min, mids = breakList(s, min);
    if (intro || mids.length) return { intro, mids };
  }
  return null;
}
const playable = (s) => !!clipOptions(s);

// Which part of the song to play. Candidates, all without vocals: the stretch right before the first
// sung line (the main riff is fully in by then), the opening of the intro, the break right after a
// chorus (usually the signature riff) and the other breaks. "Інший шматок" steps through them, and the
// one that worked for a song is remembered for that song.
function clipList(s) {
  const opt = clipOptions(s) || { intro: true, mids: [] };
  const noStop = data.settings.cap === -1;
  const cap = noStop ? 15 : data.settings.cap || 0; // "До кінця" starts like 15 s, then never stops
  const win = cap ? Math.max(cap, CLIP_GOOD) : 0;
  const end = Math.max(0.5, introLen(s));
  const intros = [], mids = [];
  // No studio video of the original found: only the backing-track chorus has the right timing.
  if (s.noOrig) opt.intro = false, opt.mids = [];
  if (opt.intro) {
    intros.push({ kind: "intro", key: "i-end", start: win ? Math.max(0, end - win) : 0, end });
    if (win && end > win + 3) intros.push({ kind: "intro", key: "i-start", start: 0, end: win });
  }
  const hook = s.hook != null && s.breaks[s.hook];
  const ordered = hook && opt.mids.includes(hook) ? [hook, ...opt.mids.filter((m) => m !== hook)] : opt.mids;
  for (const [a, b] of ordered) {
    const st = a / 1000;
    let en = b / 1000 - STOP_MARGIN;
    if (cap) en = Math.min(en, st + win);
    mids.push({ kind: "mid", key: "m-" + a, start: st, end: en });
  }
  const chorus = [];
  if (s.inst) chorus.push({ kind: "chorus", key: "c", yt: s.inst.yt, start: s.inst.start, end: s.inst.start + (win || 30) });
  if (noStop) for (const x of [...chorus, ...intros, ...mids]) x.end = 1e6;
  return { chorus, intros, mids, all: [...chorus, ...intros, ...mids] };
}

function chooseClip(s) {
  const { chorus, intros, mids, all } = clipList(s);
  const pref = data.songs[s.id] && data.songs[s.id].clip;
  const saved = pref && all.find((x) => x.key === pref);
  if (saved) return saved;
  const part = data.settings.part || "intro";
  if (part === "chorus" && chorus.length) return chorus[0];
  // Middle: the hook break first; mix: intro or the hook break.
  const useBreak = mids.length && (!intros.length || part === "middle" || (part === "mix" && Math.random() < 0.5));
  return (useBreak ? mids[0] : intros[0]) || all[0] || { kind: "intro", key: "i-end", start: 0, end: Math.max(0.5, introLen(s)) };
}

const veilFor = (clip) => clip.kind === "chorus" ? "Слухай: приспів без слів…" : clip.kind === "mid" ? "Слухай: фрагмент із середини…" : "Слухай…";

function otherClip() {
  const c = session && session.current;
  if (!c || !playerReady) return;
  const { all } = clipList(c.song);
  if (all.length < 2) { $("#tapHint").textContent = "Іншого шматка без слів у цій пісні немає"; return; }
  const i = all.findIndex((x) => c.clip && x.key === c.clip.key);
  c.clip = all[(i + 1) % all.length];
  c.switched = true;
  $("#veilText").textContent = veilFor(c.clip);
  c.replays++;
  const vid = c.clip.yt || c.song.yt;
  if (vid !== c.loaded) { c.loaded = vid; player.loadVideoById({ videoId: vid, startSeconds: c.clip.start }); return; }
  player.seekTo(c.clip.start, true);
  player.playVideo();
}

function nextSong() {
  if (session.mode === "sprint" && Date.now() >= session.sprintEnd) return endSession();
  const s = pickSong();
  if (!s) return endSession();
  session.played.add(s.id);
  session.current = { song: s, started: 0, replays: 0, revealed: false, graded: false, clip: chooseClip(s) };
  $("#answer").classList.add("hidden");
  $("#veil").classList.remove("off", "playing");
  $("#veilText").textContent = veilFor(session.current.clip);
  $("#rowGuess").classList.remove("hidden");
  $("#rowGrade").classList.add("hidden");
  $("#tapHint").textContent = "";
  setupOptions(s);
  updateScore();
  playIntro(true);
}

function setupOptions(s) {
  const box = $("#options");
  box.innerHTML = "";
  if (session.mode !== "quiz") { box.classList.add("hidden"); $("#revealBtn").classList.remove("hidden"); return; }
  const d = decadeOf(s.year);
  let others = SONGS.filter((x) => x.id !== s.id && x.artist !== s.artist && decadeOf(x.year) === d);
  if (others.length < 3) others = SONGS.filter((x) => x.id !== s.id && x.artist !== s.artist);
  const opts = shuffle([s, ...shuffle(others).slice(0, 3)]);
  opts.forEach((o, i) => {
    const b = document.createElement("button");
    b.innerHTML = `<span class="n">${i + 1}</span>`;
    b.append(`${o.artist} — ${o.title}`);
    b.onclick = () => choose(o.id, b);
    b.dataset.id = o.id;
    box.appendChild(b);
  });
  box.classList.remove("hidden");
  $("#revealBtn").classList.add("hidden");
}

function choose(id, btn) {
  const c = session.current;
  if (!c || c.graded) return;
  const ok = id === c.song.id;
  document.querySelectorAll("#options button").forEach((b) => { if (+b.dataset.id === c.song.id) b.classList.add("right"); });
  if (!ok) btn.classList.add("wrong");
  reveal();
  grade(ok, 900);
}

function reveal() {
  const c = session.current;
  if (!c || c.revealed) return;
  c.revealed = true;
  c.mode = "free"; // after the answer the song plays on without a cut
  c.answerMs = c.started ? Date.now() - c.started : 0;
  const s = c.song;
  $("#cover").src = s.cover || "";
  $("#ansTitle").textContent = s.title;
  $("#ansArtist").textContent = s.artist;
  $("#ansYear").textContent = s.year || "";
  const k = knowOf(s.id);
  $("#ansKnow").innerHTML = k ? `<div class="kbar ${bandOf(k.score)[2]}"><i style="width:${Math.round(k.score * 100)}%"></i></div><span>знання ${Math.round(k.score * 100)}%</span>` : `<span>нова пісня</span>`;
  $("#answer").classList.remove("hidden");
  $("#veil").classList.add("off");
  $("#rowGuess").classList.add("hidden");
  if (session.mode !== "quiz") { $("#rowGrade").classList.remove("hidden"); $("#tapHint").textContent = "Вгадав? Натисни ✓ або ✗ — і одразу піде наступна пісня"; }
}

function grade(ok, delay = 0) {
  const c = session.current;
  if (!c || c.graded) return;
  if (!c.revealed) reveal();
  c.graded = true;
  const r = rec(c.song.id);
  session.undo.push({ id: c.song.id, before: { ...r }, streak: session.streak, logLen: data.log.length });
  if (ok && c.switched) r.clip = c.clip.key; // remember the part that worked for this song
  if (ok) { r.got++; r.box = Math.min(5, r.box + (c.replays === 0 ? 1 : 0) + 1 - (c.replays > 2 ? 1 : 0)); session.streak++; }
  else { r.miss++; r.box = 1; session.streak = 0; }
  r.last = Date.now();
  data.log.push({ id: c.song.id, ok, ms: c.answerMs || 0, replays: c.replays, t: Date.now(), mode: session.mode, part: c.clip.kind, clipMs: c.clip.end < 1e6 ? Math.round((c.clip.end - c.clip.start) * 1000) : 0 });
  if (data.log.length > 20000) data.log.splice(0, data.log.length - 20000);
  save();
  session.results.push({ song: c.song, ok });
  addHistory(c.song, ok);
  updateScore();
  vibrate(ok ? 15 : [10, 40, 10]);
  setTimeout(nextSong, delay || 350);
}

function undo() {
  const u = session && session.undo.pop();
  if (!u) return;
  data.songs[u.id] = u.before;
  data.log.length = u.logLen;
  session.streak = u.streak;
  const res = session.results.pop();
  save();
  const h = $("#history"); if (h.lastChild) h.removeChild(h.lastChild);
  // Replay the undone song so it can be graded again.
  session.played.delete(u.id);
  const s = byId.get(u.id);
  if (s && res) {
    session.current = { song: s, started: 0, replays: 0, revealed: false, graded: false };
    reveal();
    if (session.mode === "quiz") { $("#rowGrade").classList.remove("hidden"); $("#options").classList.add("hidden"); }
    updateScore();
  }
}

function skip() { if (session && session.current && !session.current.graded) { stopPlayback(); nextSong(); } }
function markSong(field) {
  const c = session && session.current;
  if (!c) return;
  rec(c.song.id)[field] = true; save();
  $("#tapHint").textContent = field === "badIntro" ? "Дякую! Пісню прибрано, перевірю її" : "Прибрано з добірки";
  setTimeout(skip, 400);
}

function endSession() {
  stopPlayback();
  releaseWakeLock();
  if (!session || !session.results.length) { session = null; show("home"); updatePoolInfo(); renderSummary(); return; }
  const got = session.results.filter((r) => r.ok).length;
  $("#sumTitle").textContent = `${got} з ${session.results.length}`;
  $("#sumSub").textContent = session.mode === "sprint" ? "за 60 секунд" : `${Math.round((got / session.results.length) * 100)}% вгадано`;
  const ol = $("#sumList"); ol.innerHTML = "";
  session.results.forEach((r) => {
    const li = document.createElement("li");
    li.textContent = `${r.ok ? "✓" : "✗"} ${r.song.artist} — ${r.song.title} (${r.song.year})`;
    if (!r.ok) li.className = "miss";
    ol.appendChild(li);
  });
  $("#drillBtn").classList.toggle("hidden", got === session.results.length);
  session = null;
  show("summary");
}

function updateScore() {
  if (!session) return;
  const got = session.results.filter((r) => r.ok).length;
  $("#scoreText").textContent = `${got} / ${session.results.length}`;
  $("#streakText").textContent = session.streak >= 3 ? `🔥${session.streak}` : "";
}
function addHistory(s, ok) {
  const li = document.createElement("li");
  li.className = ok ? "got" : "miss";
  li.textContent = `${s.artist} — ${s.title}`;
  $("#history").appendChild(li);
  li.scrollIntoView({ block: "nearest" });
}

// ---------- YouTube player ----------
window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player("yt", {
    width: "100%", height: "100%",
    playerVars: { playsinline: 1, rel: 0, modestbranding: 1, controls: 1, fs: 0, iv_load_policy: 3 },
    events: {
      onReady: () => { playerReady = true; if (session && session.current) playIntro(true); },
      onStateChange: onState,
      onError: () => { $("#tapHint").textContent = "Відео недоступне — пропускаю"; setTimeout(skip, 800); },
    },
  });
};

function onState(e) {
  const c = session && session.current;
  $("#pauseBtn").textContent = e.data === YT.PlayerState.PLAYING ? "⏸" : "▶";
  $("#moreBtn").textContent = e.data === YT.PlayerState.PLAYING ? "⏸ Пауза" : "▶ Слухати";
  if (e.data === YT.PlayerState.PAUSED) $("#veil").classList.remove("playing");
  if (e.data === YT.PlayerState.PLAYING) {
    $("#loading").classList.add("hidden");
    if (!c || !c.revealed) $("#tapHint").textContent = "";
    if (c && !c.started) c.started = Date.now();
    $("#veil").classList.add("playing");
    startMonitor();
  }
}

function playIntro(load) {
  const c = session && session.current;
  if (!c || !playerReady) return;
  c.mode = "intro";
  $("#progressBar").style.width = "0";
  if (load) {
    $("#loading").classList.remove("hidden");
    c.loaded = c.clip.yt || c.song.yt;
    player.loadVideoById({ videoId: c.loaded, startSeconds: c.clip.start });
    // iOS sometimes refuses programmatic play until the player itself is tapped.
    clearTimeout(c.tapTimer);
    c.tapTimer = setTimeout(() => {
      if (player.getPlayerState() !== YT.PlayerState.PLAYING && session && session.current === c && !c.started)
        $("#tapHint").textContent = "Торкніться темного поля, щоб почати";
    }, 2500);
  } else {
    c.replays++;
    player.seekTo(c.clip.start, true);
    player.playVideo();
  }
  if (player.unMute) player.unMute();
}

function togglePause() {
  const c = session && session.current;
  if (!c || !playerReady) return;
  if (player.getPlayerState() === YT.PlayerState.PLAYING) player.pauseVideo();
  else if (c.mode !== "intro") player.playVideo();
  else if (c.mode === "intro") {
    const t = player.getCurrentTime() || 0;
    if (t >= c.clip.end - 0.05 || t < c.clip.start - 0.5) player.seekTo(c.clip.start, true); // finished: start over
    player.playVideo();
  }
}

function playMore() {
  const c = session && session.current;
  if (!c || !playerReady) return;
  c.mode = "free";
  // After the answer the song keeps playing; this button just pauses / resumes it.
  if (player.getPlayerState() === YT.PlayerState.PLAYING) player.pauseVideo(); else player.playVideo();
}

function stopPlayback() {
  cancelAnimationFrame(raf); raf = 0;
  if (playerReady && player.pauseVideo) player.pauseVideo();
}

// Stops the clip at its cut point. Called from requestAnimationFrame (smooth, but paused when the
// tab is in the background) and from a Web Worker tick (keeps running in background tabs).
function checkCut() {
  const c = session && session.current;
  if (!c || !playerReady || c.mode !== "intro" || !player.getCurrentTime) return false;
  const t = player.getCurrentTime() || 0;
  const { start } = c.clip;
  const end = c.clip.end < 1e6 ? c.clip.end : (player.getDuration && player.getDuration()) || start + 240;
  $("#progressBar").style.width = `${Math.max(0, Math.min(100, ((t - start) / (end - start)) * 100))}%`;
  if (t >= end - 0.03 && player.getPlayerState() === YT.PlayerState.PLAYING) {
    player.pauseVideo(); $("#progressBar").style.width = "100%";
    $("#veil").classList.remove("playing"); $("#veilText").textContent = "Хто це? Пробіл / «Ще раз» — повторити";
    return true;
  }
  return false;
}
let cutWorker = null;
try {
  cutWorker = new Worker(URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 50);"], { type: "text/javascript" })));
  cutWorker.onmessage = () => { checkCut(); };
} catch (e) { setInterval(checkCut, 100); }

function startMonitor() {
  cancelAnimationFrame(raf);
  const tick = () => {
    const c = session && session.current;
    if (!c || !playerReady) return;
    if (checkCut()) return;
    if (session.mode === "sprint") {
      const left = Math.max(0, Math.ceil((session.sprintEnd - Date.now()) / 1000));
      $("#sprintTimer").textContent = left + "с";
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

// ---------- device niceties ----------
let wakeLock = null;
async function requestWakeLock() { try { wakeLock = await navigator.wakeLock?.request("screen"); } catch (e) {} }
function releaseWakeLock() { try { wakeLock?.release(); } catch (e) {} wakeLock = null; }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && session) requestWakeLock(); });
function vibrate(p) { try { navigator.vibrate?.(p); } catch (e) {} }

// Swipe on the stage: right = got it, left = missed (after reveal), tap = replay.
let touch = null;
$(".stage").addEventListener("touchstart", (e) => { touch = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true });
$(".stage").addEventListener("touchend", (e) => {
  if (!touch || !session || session.mode === "quiz") return;
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    if (!session.current.revealed) reveal();
    grade(dx > 0);
  }
}, { passive: true });

// ---------- keyboard ----------
document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  if (e.key === "?") { $("#help").classList.toggle("hidden"); return; }
  if (e.key === "Escape") { if (!$("#help").classList.contains("hidden")) $("#help").classList.add("hidden"); else if (session) endSession(); return; }
  if (!session) { if (e.key === "Enter" && $("#home").classList.contains("active")) startSession(); return; }
  const c = session.current;
  const k = e.key.toLowerCase();
  if (e.key === " ") { e.preventDefault(); playIntro(false); }
  else if (e.key === "Enter") { if (session.mode !== "quiz") reveal(); }
  else if (e.key === "ArrowRight" || k === "j" || k === "о") { if (session.mode !== "quiz") grade(true); }
  else if (e.key === "ArrowLeft" || k === "f" || k === "а") { if (session.mode !== "quiz") grade(false); }
  else if (/^[1-4]$/.test(e.key) && session.mode === "quiz") { const b = document.querySelectorAll("#options button")[+e.key - 1]; if (b) b.click(); }
  else if (k === "p" || k === "з") togglePause();
  else if (k === "m" || k === "ь") { if (c && c.revealed) playMore(); }
  else if (k === "z" || k === "я") undo();
  else if (k === "x" || k === "ч") markSong("badIntro");
  else if (k === "o" || k === "щ") otherClip();
  else if (k === "s" || k === "і") skip();
});

// ---------- stats ----------
function renderStats() {
  const log = data.log;
  const body = $("#statsBody");
  if (!log.length) { body.innerHTML = "<p class='sub'>Ще немає відповідей. Зіграйте кілька пісень.</p>"; return; }
  const ok = log.filter((l) => l.ok).length;
  const times = log.filter((l) => l.ok && l.ms).map((l) => l.ms).sort((a, b) => a - b);
  const median = times.length ? (times[times.length >> 1] / 1000).toFixed(1) + " с" : "—";
  const heard = Object.keys(data.songs).filter((id) => byId.has(+id)).length;
  let html = `<div class="kpis"><div class="kpi"><b>${Math.round((ok / log.length) * 100)}%</b><span>вгадано (${log.length})</span></div>
    <div class="kpi"><b>${median}</b><span>медіанний час</span></div>
    <div class="kpi"><b>${heard}/${SONGS.length}</b><span>почуто пісень</span></div></div>`;
  const km = knowledgeMap();
  const known = SONGS.map((s) => km.get(s.id)).filter(Boolean);
  const avgK = known.length ? known.reduce((a, k) => a + k.score, 0) / known.length : 0;
  const counts = KNOW_BANDS.map(([t, name, cls]) => [name, cls, known.filter((k) => bandOf(k.score)[2] === cls).length]);
  const total = SONGS.length || 1;
  html += `<div><div class="label">Знання пісень · середнє ${Math.round(avgK * 100)}%</div>
    <div class="kdist">${counts.map(([, cls, n]) => `<i class="${cls}" style="flex:${n}"></i>`).join("")}<i class="k0" style="flex:${SONGS.length - known.length}"></i></div>
    <div class="klegend">${counts.map(([name, cls, n]) => `<span><b class="${cls}"></b>${name} ${n}</span>`).join("")}<span><b class="k0"></b>Не чув ${SONGS.length - known.length}</span></div>
    <button class="link" id="openSongs2">Усі пісні зі шкалою знання →</button></div>`;
  const ranked = SONGS.filter((s) => km.get(s.id)).sort((a, b) => km.get(b.id).score - km.get(a.id).score);
  const row = (s) => { const k = km.get(s.id); return `<li>${esc(s.artist)} — ${esc(s.title)} <span class="sub">${Math.round(k.score * 100)}%</span></li>`; };
  if (ranked.length >= 4) {
    html += `<div class="two"><div><div class="label">Знаєш найкраще</div><ol class="list">${ranked.slice(0, 5).map(row).join("")}</ol></div>
      <div><div class="label">Варто повторити</div><ol class="list">${ranked.slice(-5).reverse().map(row).join("")}</ol></div></div>`;
  }
  const byDec = {};
  log.forEach((l) => { const s = byId.get(l.id); if (!s) return; const d = decadeOf(s.year); (byDec[d] ||= [0, 0]); byDec[d][0] += l.ok ? 1 : 0; byDec[d][1]++; });
  html += `<div><div class="label">Точність за десятиліттями</div><div class="bars">` +
    Object.keys(byDec).sort().map((d) => { const [g, n] = byDec[d]; const p = Math.round((g / n) * 100); return `<div class="bar"><span>${decadeLabel(+d)}</span><div class="track"><div class="fill" style="width:${p}%"></div></div><span>${p}%</span></div>`; }).join("") + `</div></div>`;
  const hard = Object.entries(data.songs).filter(([id, r]) => r.miss > 0 && byId.has(+id)).sort((a, b) => b[1].miss - a[1].miss || a[1].got - b[1].got).slice(0, 15);
  if (hard.length) html += `<div><div class="label">Найважчі пісні</div><ol class="list">` + hard.map(([id, r]) => { const s = byId.get(+id); return `<li>${esc(s.artist)} — ${esc(s.title)} <span class="sub">(${r.miss}✗ / ${r.got}✓)</span></li>`; }).join("") + `</ol></div>`;
  const byArtist = {};
  log.forEach((l) => { const s = byId.get(l.id); if (!s) return; (byArtist[s.artist] ||= [0, 0]); byArtist[s.artist][0] += l.ok ? 0 : 1; byArtist[s.artist][1]++; });
  const weakA = Object.entries(byArtist).filter(([, v]) => v[1] >= 3).sort((a, b) => b[1][0] / b[1][1] - a[1][0] / a[1][1]).slice(0, 8);
  if (weakA.length) html += `<div><div class="label">Слабкі виконавці</div><ol class="list">` + weakA.map(([a, v]) => `<li>${esc(a)} <span class="sub">${Math.round((v[0] / v[1]) * 100)}% помилок</span></li>`).join("") + `</ol></div>`;
  body.innerHTML = html;
  const o2 = $("#openSongs2"); if (o2) o2.onclick = openSongs;
}

// ---------- song list ----------
let songSort = "know-asc";
function openSongs() { renderSongs(); show("songs"); }
function renderSongs() {
  const km = knowledgeMap();
  const q = ($("#songSearch").value || "").trim().toLowerCase();
  let list = SONGS.filter((s) => !q || (s.artist + " " + s.title).toLowerCase().includes(q));
  const sp = (s) => { const k = km.get(s.id); return k ? k.avgSec : -1; };
  const cmp = {
    "know-asc": (a, b) => (sp(a) < 0) - (sp(b) < 0) || sp(b) - sp(a),
    "know-desc": (a, b) => (sp(a) < 0) - (sp(b) < 0) || sp(a) - sp(b),
    "year": (a, b) => a.year - b.year || a.artist.localeCompare(b.artist, "uk"),
    "artist": (a, b) => a.artist.localeCompare(b.artist, "uk") || a.title.localeCompare(b.title, "uk"),
  }[songSort];
  list.sort(cmp);
  const heard = SONGS.filter((s) => km.get(s.id)).length;
  $("#songsCount").textContent = `${heard} з ${SONGS.length} почуто`;
  $("#songList").innerHTML = list.map((s) => {
    const k = km.get(s.id);
    const p = k ? Math.round((1 - k.avgSec / SPEED_SCALE) * 100) : 0;
    const cls = k ? speedCls(k.avgSec) : "k0";
    const meta = k ? `середньо ${k.avgSec.toFixed(1)} с · ${k.ok}/${k.n} ✓ · знання ${Math.round(k.score * 100)}%` : "ще не грали";
    return `<li class="song-row"><img loading="lazy" src="${esc(s.cover || "")}" alt="">
      <div class="sr-main"><div class="sr-title">${esc(s.title)}</div><div class="sr-artist">${esc(s.artist)} · ${s.year || ""}</div>
      <div class="kbar ${cls}"><i style="width:${p}%"></i></div><div class="sr-meta">${meta}</div></div></li>`;
  }).join("") || `<li class="sub">Нічого не знайдено</li>`;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ---------- wiring ----------
$("#startBtn").onclick = () => startSession();
$("#backBtn").onclick = () => endSession();
$("#replayBtn").onclick = () => playIntro(false);
$("#pauseBtn").onclick = togglePause;
$("#revealBtn").onclick = reveal;
$("#gotBtn").onclick = () => grade(true);
$("#missBtn").onclick = () => grade(false);
$("#moreBtn").onclick = playMore;
$("#skipBtn").onclick = skip;
$("#undoBtn").onclick = undo;
$("#flagBtn").onclick = () => markSong("badIntro");
$("#otherBtn").onclick = otherClip;
$("#unknownBtn").onclick = () => markSong("unknown");
$("#againBtn").onclick = () => startSession();
$("#drillBtn").onclick = () => startSession("mistakes");
$("#homeBtn").onclick = () => { show("home"); init(); };
$("#statsBack").addEventListener("click", renderSummary);
$("#statsBtn").onclick = () => { renderStats(); show("stats"); };
$("#statsBack").onclick = () => show("home");
$("#songsBtn").onclick = openSongs;
$("#songsBack").onclick = () => show("home");
$("#songSearch").oninput = renderSongs;
document.querySelectorAll("#songSort .chip").forEach((b) => b.onclick = () => {
  songSort = b.dataset.sort;
  document.querySelectorAll("#songSort .chip").forEach((x) => x.classList.toggle("on", x === b));
  renderSongs();
});
$("#helpClose").onclick = () => $("#help").classList.add("hidden");
$("#exportBtn").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  a.download = `vgaday-stats-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
};
$("#importInput").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { const d = JSON.parse(await f.text()); if (d.songs && d.log) { data = d; save(); renderStats(); } } catch (err) { alert("Не вдалося прочитати файл"); }
};
$("#resetBtn").onclick = () => { if (confirm("Скинути всю статистику?")) { data = { songs: {}, log: [], settings: data.settings }; save(); renderStats(); } };

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
init();
