// Plays clips from YouTube. Two players take turns: while one plays, the other quietly buffers the next clip,
// so the next song starts at once. Where a second player can't start with sound by itself, one does everything.

const API = "https://www.youtube.com/iframe_api";
const PLAYING = 1, BUFFERING = 3, ENDED = 0;
const GONE = new Set([2, 100, 101, 150]); // the video is removed or can't be embedded: trying again won't help
const LOAD_WAIT = 15000, START_WAIT = 4000, SLOW_WAIT = 8000;

const iOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
/** iOS allows sound only in a player that was tapped itself, so there a second player would need a second tap. */
const PLAYERS = iOS || navigator.connection?.saveData || navigator.deviceMemory < 2 ? 1 : 2;
export const canSetVolume = !iOS;

/** Rejects when `start` hasn't called back in time. */
const within = (ms, start) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("YouTube doesn't answer")), ms);
  start((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
});

let api = null;
function loadApi() {
  return (api ||= within(LOAD_WAIT, (resolve, reject) => {
    if (window.YT?.Player) return resolve();
    const s = document.createElement("script");
    // The callback must exist before the script is requested, otherwise a fast answer is missed.
    window.onYouTubeIframeAPIReady = resolve;
    s.onerror = () => reject(new Error("YouTube can't be reached"));
    s.src = API;
    document.head.append(s);
  }).catch((e) => { api = null; throw e; }));
}

/**
 * on.change()            playing, paused or loading changed
 * on.started()           the clip is heard for the first time
 * on.finished()          the clip reached its cut point, or the video ended
 * on.failed(clip, gone)  the clip can't be played; gone = the video itself is unusable
 * on.spoiled(clip, gone) the same for the clip that was being prepared
 * on.blocked()           the browser wants a tap on the player before it allows sound
 * on.slow()              still nothing to hear after a while
 */
export class Player {
  constructor(ids, on) {
    Object.assign(this, { ids, on, slots: [], active: null, clip: null, volume: 100, turn: 0, single: PLAYERS === 1 });
    this._reset();
  }

  /** Loads YouTube's script and builds the players. Can be called again after a failure. */
  init() {
    return (this.ready ||= loadApi().then(() => this._slot(this.ids[0])).then((first) => {
      this.slots = [first];
      this._show(first);
      if (!this.single) this._slot(this.ids[1]).then((second) => { this.slots.push(second); }, () => { this.single = true; });
    }).catch((e) => { this.ready = null; throw e; }));
  }

  _slot(id) {
    return within(LOAD_WAIT, (resolve) => {
      const host = document.createElement("div"), slot = { vid: null, clip: null, state: -1, primed: false, priming: false, heard: false };
      host.id = id;
      document.getElementById(id).replaceWith(host); // on a retry this is the frame that never loaded
      slot.yt = new window.YT.Player(host, {
        width: "100%", height: "100%",
        playerVars: { playsinline: 1, controls: 1, fs: 0, rel: 0, iv_load_policy: 3, disablekb: 1, origin: location.origin },
        events: {
          onReady: () => { slot.el = slot.yt.getIframe(); slot.el.tabIndex = -1; slot.yt.setVolume(this.volume); resolve(slot); },
          onStateChange: (e) => this._state(slot, e.data),
          onError: (e) => this._error(slot, e.data),
          onAutoplayBlocked: () => { if (slot === this.active && !this.started) this._refused(); },
        },
      });
    });
  }

  _reset() {
    this.started = this.free = this.cut = false;
    this.heard = this.since = this.soughtAt = 0;
    clearTimeout(this.watch); clearTimeout(this.slow);
  }
  _show(slot) { this.active = slot; for (const s of this.slots) s.el.classList.toggle("on", s === slot); }

  // ---------- playing ----------
  /** Plays a clip from its start: at once when it has been prepared. Rejects when YouTube can't be reached. */
  async play(clip) {
    this._reset();
    this.clip = clip;
    const turn = ++this.turn;
    this.slow = setTimeout(() => this.on.slow(), SLOW_WAIT);
    await this.init();
    if (turn !== this.turn) return; // something else was asked for in the meantime
    const next = this.slots.find((s) => s !== this.active && s.vid === clip.vid && (s.primed || s.priming));
    if (next) {
      this.active.yt.pauseVideo();
      this._show(next);
      this._sound(next);
      if (next.primed && Math.abs(next.yt.getCurrentTime() - clip.start) > 0.7) this._seek(next, clip.start);
      if (next.state !== PLAYING) next.yt.playVideo(); // also when it isn't ready yet: with data saving on, nothing starts muted
      next.primed = next.priming = false; next.clip = clip;
      if (next.state === PLAYING) this._state(next, PLAYING);
    } else if (this.active.vid === clip.vid && this.active.state >= 0) {
      this.active.clip = clip;
      this._seek(this.active, clip.start);
      this.active.yt.playVideo();
      if (this.active.state === PLAYING) this._state(this.active, PLAYING);
    } else this._load(this.active, clip);
    // YouTube reports a refusal itself (onAutoplayBlocked); this is for browsers where it doesn't. Once there has been
    // sound, silence rather means a slow network, and giving up on the second player would only make it slower.
    this.watch = setTimeout(() => { if (!this.started && ![PLAYING, BUFFERING].includes(this.active.state)) this._refused(); }, this.slots.some((s) => s.heard) ? SLOW_WAIT : START_WAIT);
  }

  _sound(slot) { slot.yt.unMute(); slot.yt.setVolume(this.volume); }
  _seek(slot, t) { this.soughtAt = performance.now(); slot.yt.seekTo(t, true); }
  _load(slot, clip) {
    Object.assign(slot, { vid: clip.vid, clip, primed: false, priming: false });
    this._sound(slot);
    slot.yt.loadVideoById({ videoId: clip.vid, startSeconds: clip.start });
  }

  /** The browser didn't start the sound. A player that already made sound may do it; otherwise a tap is needed. */
  _refused() {
    clearTimeout(this.watch);
    const other = this.slots.find((s) => s !== this.active && s.heard);
    if (!other || this.active.heard) return this.on.blocked();
    this.single = true;
    this.active.yt.pauseVideo(); this.active.vid = null;
    this._show(other);
    this._load(other, this.clip);
  }

  /** Quietly buffers the clip that comes next. */
  prime(clip) {
    if (!clip || !this.canPrime) return;
    const s = this.slots.find((x) => x !== this.active);
    if (s.vid === clip.vid && (s.primed || s.priming)) return;
    Object.assign(s, { vid: clip.vid, clip, primed: false, priming: true });
    s.yt.mute();
    s.yt.loadVideoById({ videoId: clip.vid, startSeconds: clip.start });
  }
  get canPrime() { return this.slots.length > 1 && !this.single; }

  _state(slot, state) {
    slot.state = state;
    if (slot !== this.active) {
      if (state !== PLAYING) return;
      slot.yt.pauseVideo(); // whatever plays out of turn: a jump right after a pause may set the video going again
      if (slot.priming) { slot.priming = false; slot.primed = true; slot.yt.seekTo(slot.clip.start, true); }
      return;
    }
    const now = performance.now();
    if (state === PLAYING) {
      this.since ||= now;
      slot.heard = true;
      if (!this.started) { this.started = true; clearTimeout(this.slow); clearTimeout(this.watch); this.on.started(); }
    } else if (this.since) { this.heard += now - this.since; this.since = 0; }
    this.on.change();
    if (state === ENDED && this.started) this._finish();
  }

  _error(slot, code) {
    const { clip } = slot, gone = GONE.has(code);
    slot.vid = null; slot.primed = slot.priming = false;
    if (slot === this.active) { clearTimeout(this.watch); clearTimeout(this.slow); this.on.failed(clip, gone); }
    else this.on.spoiled(clip, gone);
  }

  _finish() { this.cut = true; this.on.finished(); }

  /** Stops the clip at its cut point. Call it on every animation frame while the song is being guessed. */
  checkCut() {
    const { clip } = this;
    if (this.free || this.cut || clip?.end == null || !this.playing) return;
    const t = this.active.yt.getCurrentTime();
    if (this.soughtAt) { if (t < clip.end - 0.1 || performance.now() - this.soughtAt > 1500) this.soughtAt = 0; else return; } // still the time from before the jump back
    if (t >= clip.end - 0.03) { this.active.yt.pauseVideo(); this._finish(); }
  }

  // ---------- controls ----------
  get playing() { return this.active?.state === PLAYING; }
  get loading() { return !this.started || this.active?.state === BUFFERING; }
  /** Milliseconds of music heard since play(); pauses and loading don't count. */
  get heardMs() { return Math.round(this.heard + (this.since ? performance.now() - this.since : 0)); }

  /** From now on the song simply plays on, past the cut. */
  release() { this.free = true; if (this.cut) { this.cut = false; this.active?.yt.playVideo(); } }
  replay() { if (this.active && this.clip) { this.cut = false; this._seek(this.active, this.clip.start); this.active.yt.playVideo(); } }
  pause() { this.active?.yt.pauseVideo(); }
  resume() { if (this.cut) this.replay(); else this.active?.yt.playVideo(); }
  stop() {
    this.turn++;
    this._reset();
    for (const s of this.slots) { s.priming = false; s.yt.pauseVideo(); }
  }
  setVolume(v) { this.volume = v; for (const s of this.slots) s.yt.setVolume(v); }
}
