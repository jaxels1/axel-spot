// The music player (see lib/music.mjs): plays the queue jaxels found, one song after another, from /api/music/audio/,
// and asks for more songs like the last one when the queue runs low. It gets quieter while jaxels listens, talks or
// rings (duck), and tells jaxels what is playing, for "what's playing" and for pause, skip and stop.
const DUCK_MS = 250;
// Sources that play one endless stream the brain gets from elsewhere: Spotify Connect and AirPlay. A phone on Bluetooth
// (the Spot as a Bluetooth speaker) plays through Android's Bluetooth app, not this page: it is shown and controlled here.
const LIVE = new Set(['spotify', 'airplay', 'snapcast', 'bluetooth']);
const live = (track) => LIVE.has(track?.source);

export class MusicPlayer {
  constructor({ api, log, note, level, full = level, onTrack = () => {}, snapcast = null, bluetooth = () => {} }) {
    this.snapcast = snapcast; this.bluetoothControl = bluetooth; this.full = full; this.btDucked = false; this.api = api; this.log = log; this.note = note; this.level = level; this.onTrack = onTrack;
    this.queue = []; this.index = -1; this.errors = 0; this.refilling = false; this.paused = false; this.repeat = false;
    this.element = null; this.ramp = 0; this.pausedAt = 0; this.retried = ''; this.handled = ''; this.retry = 0;
    this.onChange = () => {}; this.onProgress = () => {}; this.onState = () => {};
  }

  get track() { return this.queue[this.index] || null; }
  /** Where the song is, in seconds: Spotify says it (its sound is one endless stream); otherwise the audio's own time. */
  get position() {
    const track = this.track;
    if (live(track)) return Math.max(0, (track.position + (track.playing && !this.paused ? performance.now() - track.at : 0)) / 1000);
    return this.element?.currentTime || 0;
  }

  /**
   * Spotify Connect (lib/spotify.mjs) and AirPlay (lib/airplay.mjs): { action: 'play', track, playing, position } when
   * a song starts, plays, pauses or moves; { action: 'stop' } when the phone lets go. The sound is one stream for every
   * song, so a new song only changes what is shown.
   */
  spotify(event) { this.live({ ...event, source: 'spotify' }); }
  airplay(event) { this.live({ ...event, source: 'airplay' }); }
  /** Snapcast (lib/snapcast.mjs, public/snapcast.mjs): the same, with its sound timed on the page. */
  snapcastEvent(event) { this.live({ ...event, source: 'snapcast' }); }
  /** A phone on Bluetooth (BtSpeaker.java): its song and whether it plays; the sound never comes through this page. */
  bluetooth(event) { this.live({ ...event, source: 'bluetooth' }); }
  live({ action, track, playing, position, source }) {
    const now = this.track;
    if (action === 'stop') { if (now?.source === source) this.stop(false); return; }
    if (action !== 'play' || !track) return;
    const info = { ...track, source, playing: Boolean(playing), position: Number(position) || 0, at: performance.now() };
    if (now?.source === source) {
      const changed = now.id !== info.id, was = now.playing;
      this.queue[this.index] = info;
      if (playing && this.paused) { this.paused = false; if (source !== 'bluetooth') void this.element?.play().catch((error) => this.failed(error)); }
      // AirPlay paused on the phone: its sound stops coming, so the player pauses too, and listens afresh when it plays
      // again (nothing old is left waiting in the player).
      if (source === 'airplay' && was && !playing && !this.paused) this.element?.pause();
      else if (source === 'airplay' && !was && playing && !this.paused && this.element?.paused) this.connect();
      if (changed) this.onTrack(info);
      this.report();
      return;
    }
    // It takes over from whatever was playing.
    this.queue = [info]; this.index = 0; this.errors = 0; this.paused = false; this.repeat = false;
    this.connect();
    this.onTrack(info);
    this.report();
  }
  connect() {
    if (this.track.source === 'bluetooth') { this.element?.pause(); return; } // Android's Bluetooth app plays it
    const element = this.element ??= this.create();
    if (this.track.source === 'snapcast' && this.snapcast) {
      this.snapcast.follow(element);
      element.srcObject = this.snapcast.stream();
      element.volume = this.level();
      void element.play().catch((error) => this.failed(error));
      return;
    }
    this.unhook(element);
    element.src = `/api/music/audio/${this.track.id}?at=${Date.now()}`;
    element.volume = this.level();
    void element.play().catch((error) => this.failed(error));
  }
  get playing() {
    if (this.track?.source === 'bluetooth') return this.track.playing && !this.paused;
    return Boolean(this.element && this.track && !this.paused && !this.element.paused);
  }

  command({ action, tracks, repeat = false, seconds }) {
    if (action === 'play') { this.queue = tracks || []; this.index = -1; this.errors = 0; this.paused = false; this.repeat = Boolean(repeat); this.next(); return; }
    if (!this.track) return;
    if (live(this.track)) {
      // The sound is held in the brain while paused (librespot waits; an iPhone is asked to pause), and picked up fresh
      // on resume. AirPlay's next and previous go to the phone.
      const source = this.track.source;
      if (source === 'bluetooth') {
        if (action === 'pause' || action === 'stop') { this.paused = true; this.bluetoothControl('pause'); if (action === 'stop') this.stop(false); else this.report(); }
        else if (action === 'resume') { this.paused = false; this.bluetoothControl('play'); this.report(); }
        else if (action === 'next' || action === 'previous') this.bluetoothControl(action);
        return;
      }
      if (action === 'pause') { this.paused = true; this.element?.pause(); void this.api(`${source}/hold`, { hold: true }).catch(() => {}); this.report(); }
      else if (action === 'resume') { this.paused = false; void this.api(`${source}/hold`, { hold: false }).catch(() => {}); this.connect(); this.report(); }
      else if (source === 'airplay' && (action === 'next' || action === 'previous')) void this.api('airplay/control', { action }).catch(() => {});
      else if (action === 'stop') this.stop();
      return;
    }
    if (action === 'pause') { this.paused = true; this.pausedAt = performance.now(); this.element?.pause(); this.report(); }
    else if (action === 'resume') { this.paused = false; void this.element?.play().catch((error) => this.failed(error)); this.report(); }
    else if (action === 'next') { this.paused = false; this.next(); }
    else if (action === 'seek') { if (this.element && Number.isFinite(Number(seconds))) { this.element.currentTime = Math.max(0, Number(seconds)); this.report(); } }
    else if (action === 'repeat' || action === 'repeat-off') { this.repeat = action === 'repeat'; this.report(); }
    else if (action === 'previous') {
      this.paused = false;
      // Like a music app: a few seconds in, "go back" starts the song again; at its start, it goes to the one before.
      if (this.element && this.element.currentTime > 5) { this.element.currentTime = 0; void this.element.play().catch(() => {}); this.report(); }
      else { this.index = Math.max(-1, this.index - 2); this.next(); }
    } else if (action === 'stop') this.stop();
  }

  next() {
    clearTimeout(this.retry);
    this.index++;
    if (!this.track) { this.stop(); return; }
    const element = this.element ??= this.create();
    this.unhook(element);
    element.src = `/api/music/audio/${this.track.id}`;
    element.volume = this.level();
    void element.play().catch((error) => this.failed(error));
    this.onTrack(this.track);
    this.report();
    void this.refill();
  }

  // A Snapcast stream gives way to a song's address (a stream object would win over it).
  unhook(element) { if (element.srcObject) { element.srcObject = null; this.snapcast?.close(); } }

  create() {
    const element = new Audio();
    element.preload = 'auto';
    // On repeat the song starts again when it ends (the lyrics follow its position: onseeked/onplay below).
    element.onended = () => {
      this.errors = 0;
      if (live(this.track)) { this.stop(false); return; }
      if (this.repeat && this.track) { element.currentTime = 0; void element.play().catch((error) => this.failed(error)); return; }
      this.next();
    };
    element.ontimeupdate = () => this.onProgress();
    // The lyrics follow the song's own position: a jump, a stall or a restart re-syncs them.
    element.onseeked = element.onpause = element.onplay = element.onwaiting = () => { this.onChange(); this.onState(); };
    element.onerror = () => this.failed(new Error(element.error?.message || 'the song could not be played'));
    element.onplaying = () => {
      this.errors = 0; this.handled = '';
      if (live(this.track)) this.retried = '';
      // The next song's audio is found while this one plays, so it starts at once.
      const after = this.queue[this.index + 1];
      if (after && !live(after)) void this.api('music/prepare', { id: after.id }).catch(() => {});
    };
    return element;
  }

  failed(error) {
    const track = this.track, element = this.element, src = element?.src || '';
    // One failed load reports twice (the element's error and play() refusing): it counts once.
    if (!track || error?.name === 'AbortError' || src === this.handled) return;
    this.handled = src;
    this.log(`Music · ${track.title} · ${error?.message || error}`);
    // Spotify's or AirPlay's stream: connect again once, then let it go (the phone still shows the Spot).
    if (live(track)) {
      if (this.retried === track.source) { this.stop(); return; }
      this.retried = track.source; clearTimeout(this.retry);
      this.retry = setTimeout(() => { if (this.track === track && !this.paused) this.connect(); }, 1500);
      return;
    }
    // YouTube sometimes refuses a song's audio for a moment: try it once more, from where it was, before skipping.
    if (this.retried !== track.id) {
      this.retried = track.id;
      const at = element?.currentTime || 0;
      clearTimeout(this.retry);
      this.retry = setTimeout(() => {
        if (this.track !== track || this.paused || !element) return;
        element.src = `/api/music/audio/${track.id}?again=1`;
        if (at > 1) element.addEventListener('loadedmetadata', () => { element.currentTime = at; }, { once: true });
        void element.play().catch((retryError) => this.failed(retryError));
      }, 1500);
      return;
    }
    // A song that will not play is skipped; three in a row means the music service is in trouble.
    if (++this.errors >= 3) { this.note('Music stopped: the home server could not play the songs.', true); this.stop(); return; }
    this.next();
  }

  async refill() {
    if (this.refilling || this.queue.length - this.index > 3 || !this.track || live(this.track)) return;
    this.refilling = true;
    try {
      const { tracks } = await this.api('music/more', { id: this.queue.at(-1).id });
      const known = new Set(this.queue.map((item) => item.id));
      this.queue.push(...tracks.filter((item) => !known.has(item.id)));
    } catch (error) { this.log(`Music · more songs · ${error.message}`); }
    finally { this.refilling = false; }
  }

  /** Stops the music. A Spotify or AirPlay session ends too, unless it was the phone that stopped (tell false). */
  stop(tell = true) {
    if (tell && this.track?.source === 'bluetooth') this.bluetoothControl('pause');
    else if (tell && live(this.track)) void this.api(`${this.track.source}/stop`, {}).catch(() => {});
    if (this.element) { this.element.pause(); this.unhook(this.element); this.element.removeAttribute('src'); this.element.load(); }
    this.queue = []; this.index = -1; this.paused = false; this.repeat = false;
    this.report();
  }

  // The level follows jaxels: lower while it listens or talks, back up after, in a quarter of a second.
  duck() {
    const element = this.element;
    // The phone's sound is turned down by Android's Bluetooth app, which ducks it while the Spot holds audio focus.
    if (this.track?.source === 'bluetooth') {
      const ducked = this.level() < this.full() * .9;
      if (ducked !== this.btDucked) { this.btDucked = ducked; this.bluetoothControl(ducked ? 'duck' : 'unduck'); }
      return;
    }
    if (!element || !this.track) return;
    const want = this.level();
    if (Math.abs(element.volume - want) < .01) return;
    cancelAnimationFrame(this.ramp);
    const from = element.volume, start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / DUCK_MS);
      element.volume = Math.max(0, Math.min(1, from + (want - from) * t));
      if (t < 1) this.ramp = requestAnimationFrame(step);
    };
    this.ramp = requestAnimationFrame(step);
  }

  report() {
    this.onChange(); this.onState();
    const track = this.track;
    const length = this.element && Number.isFinite(this.element.duration) ? this.element.duration : track?.seconds || 0;
    void this.api('music/state', { track: track ? { id: track.id, title: track.title, artist: track.artist } : null, playing: Boolean(track) && !this.paused, repeat: Boolean(track) && this.repeat,
      position: track ? this.position : 0, length })
      .catch(() => {});
  }
}
