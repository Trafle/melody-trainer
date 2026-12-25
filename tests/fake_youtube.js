// Stands in for YouTube's IFrame API in the tests: the same calls and events, with delays set through window.__yt.
// As with the real one, commands reach the video and news about it comes back a little later (`lag`, one way).
(() => {
  const cfg = window.__yt = { ready: 80, lag: 15, think: 0, load: 250, seek: 60, dead: [], blocked: false, mutedBlocked: false, quiet: false, seekPlays: false, length: 215, log: [], players: [], ...window.__yt };
  const ENDED = 0, PLAYING = 1, PAUSED = 2, BUFFERING = 3;
  const later = (f) => setTimeout(f, cfg.lag);

  /** What happens inside YouTube's frame. */
  class Video {
    constructor(tell) { Object.assign(this, { tell, state: -1, at: 0, since: 0, vid: null, muted: false, volume: 100, turn: 0, no: cfg.players.length }); }
    now() { return this.state === PLAYING ? Math.min(cfg.length, this.at + (performance.now() - this.since) / 1000) : this.at; }
    set(state) {
      if (state === this.state) return;
      this.at = this.now();
      this.state = state; this.since = performance.now();
      clearTimeout(this.end);
      if (state === PLAYING) this.end = setTimeout(() => this.set(ENDED), (cfg.length - this.at) * 1000);
      cfg.log.push({ player: this.no, state, vid: this.vid, at: this.at, muted: this.muted, t: performance.now() });
      this.tell("onStateChange", state);
    }
    /** Runs f after a while unless something else was asked for in the meantime. */
    after(ms, f) { const turn = ++this.turn; setTimeout(() => { if (turn === this.turn) f(); }, ms); }
    begin(ms) {
      this.set(BUFFERING);
      this.after(ms, () => {
        this.loading = false;
        if (!this.muted && cfg.quiet) this.muted = true; // sound isn't allowed, so it plays without it and offers a button
        if (this.muted ? cfg.mutedBlocked : cfg.blocked) { this.set(-1); this.tell("onAutoplayBlocked"); } else this.set(PLAYING);
      });
    }
    loadVideoById({ videoId, startSeconds = 0 }) {
      this.set(-1);
      Object.assign(this, { vid: videoId, at: startSeconds, loading: true });
      if (cfg.dead === "all" || cfg.dead.includes(videoId)) this.after(60, () => this.tell("onError", 150));
      else if (cfg.think) this.after(cfg.think, () => this.begin(cfg.load));
      else this.begin(cfg.load);
    }
    playVideo() {
      if (this.state === PLAYING || !this.vid || this.loading) return;
      if (this.state === ENDED) this.at = 0;
      this.begin(this.state === PAUSED ? 10 : 50);
    }
    pauseVideo() {
      if (this.loading && cfg.deaf) return;
      if (this.loading) { this.turn++; this.loading = false; this.set(-1); } // before its first frame a pause calls the start off (seen on YouTube)
      else if (this.state === PLAYING || this.state === BUFFERING) { this.turn++; this.set(PAUSED); }
    }
    seekTo(t) {
      const goesOn = this.state === PLAYING || (cfg.seekPlays && this.state === PAUSED);
      if (goesOn) this.set(BUFFERING);
      this.at = t;
      if (goesOn) this.begin(cfg.seek); else this.tell("");
    }
    mute() { this.muted = true; this.tell(""); }
    unMute() { this.muted = false; this.tell(""); }
    setVolume(v) { this.volume = v; }
  }

  /** What the page holds: it sends commands and knows what it was told last. */
  class Player {
    constructor(host, { events = {} }) {
      this.el = document.createElement("div");
      this.el.id = host.id;
      this.el.style.cssText = "background:linear-gradient(135deg,#234,#533);position:absolute;inset:0;width:100%;height:100%";
      host.replaceWith(this.el);
      this.known = { at: 0, moving: false, t: 0, state: -1, muted: false };
      this.video = new Video((event, data) => {
        const { state, muted } = this.video, known = { at: this.video.now(), moving: state === PLAYING, t: performance.now(), state, muted };
        later(() => { this.known = known; events[event]?.({ data, target: this }); });
      });
      cfg.players.push(this.video);
      setTimeout(() => events.onReady?.({ target: this }), cfg.ready);
    }
    getCurrentTime() { const { at, moving, t } = this.known; return moving ? Math.min(cfg.length, at + (performance.now() - t) / 1000) : at; }
    getPlayerState() { return this.known.state; }
    isMuted() { return this.known.muted; }
    getIframe() { return this.el; }
  }
  for (const name of ["loadVideoById", "playVideo", "pauseVideo", "seekTo", "mute", "unMute", "setVolume"])
    Player.prototype[name] = function (...args) { later(() => this.video[name](...args)); };

  /** The person taps YouTube's own play button. */
  Video.prototype.tap = function () { if (cfg.quiet) { cfg.quiet = false; return this.unMute(); } cfg.blocked = false; this.begin(50); };

  window.YT = { Player };
  setTimeout(() => window.onYouTubeIframeAPIReady?.(), 0);
})();
