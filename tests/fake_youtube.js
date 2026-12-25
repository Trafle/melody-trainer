// Stands in for YouTube's IFrame API in the tests: the same calls and events, with delays set through window.__yt.
(() => {
  const cfg = window.__yt = { ready: 80, think: 0, load: 250, seek: 60, dead: [], blocked: false, mutedBlocked: false, seekPlays: false, length: 215, log: [], players: [], ...window.__yt };
  const PLAYING = 1, PAUSED = 2, BUFFERING = 3;
  class Player {
    constructor(host, options) {
      const el = document.createElement("div");
      el.id = host.id;
      el.style.cssText = "background:linear-gradient(135deg,#234,#533);position:absolute;inset:0;width:100%;height:100%";
      host.replaceWith(el);
      Object.assign(this, { el, on: options.events || {}, state: -1, at: 0, since: 0, vid: null, muted: false, volume: 100, turn: 0, no: cfg.players.length });
      cfg.players.push(this);
      setTimeout(() => this.on.onReady?.({ target: this }), cfg.ready);
    }
    _set(state) {
      if (state === this.state) return;
      if (this.state === PLAYING) this.at = this.getCurrentTime();
      this.state = state;
      if (state === PLAYING) this.since = performance.now();
      cfg.log.push({ player: this.no, state, vid: this.vid, at: this.at, muted: this.muted, t: performance.now() });
      this.on.onStateChange?.({ data: state, target: this });
    }
    _begin(ms) {
      const turn = ++this.turn;
      this._set(BUFFERING);
      setTimeout(() => {
        if (turn !== this.turn) return;
        this.loading = false;
        if (this.muted ? cfg.mutedBlocked : cfg.blocked) { this._set(-1); this.on.onAutoplayBlocked?.({ target: this }); } else this._set(PLAYING);
      }, ms);
    }
    loadVideoById({ videoId, startSeconds = 0 }) {
      this.turn++;
      this._set(-1);
      Object.assign(this, { vid: videoId, at: startSeconds, loading: true });
      if (cfg.dead.includes(videoId) || cfg.dead === "all") { const turn = this.turn; setTimeout(() => { if (turn === this.turn) this.on.onError?.({ data: 150, target: this }); }, 60); } else if (cfg.think) { const turn = this.turn; setTimeout(() => { if (turn === this.turn) this._begin(cfg.load); }, cfg.think); } else this._begin(cfg.load);
    }
    playVideo() { if (this.state !== PLAYING && this.vid && !this.loading) this._begin(this.state === PAUSED ? 10 : 50); }
    pauseVideo() { if (this.state === PLAYING || this.state === BUFFERING) { this.turn++; this.loading = false; this._set(PAUSED); } }
    seekTo(t) { const was = this.state; this.at = t; this.since = performance.now(); if (was === PLAYING || (cfg.seekPlays && was === PAUSED)) { this.state = BUFFERING; this.on.onStateChange?.({ data: BUFFERING, target: this }); this._begin(cfg.seek); } }
    getCurrentTime() { return this.state === PLAYING ? Math.min(cfg.length, this.at + (performance.now() - this.since) / 1000) : this.at; }
    mute() { this.muted = true; }
    unMute() { this.muted = false; }
    setVolume(v) { this.volume = v; }
    getIframe() { return this.el; }
    /** The person taps YouTube's own play button. */
    tap() { cfg.blocked = false; this._begin(50); }
  }
  window.YT = { Player };
  setTimeout(() => window.onYouTubeIframeAPIReady?.(), 0);
})();
