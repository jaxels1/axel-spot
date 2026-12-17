import { createDoomHost, DoomExit } from './doom-host.mjs';

// Doom ("run Doom": lib/quick.mjs), the thing everything with a screen gets made to run: doomgeneric compiled to
// WebAssembly (doom/doom.wasm, built by jaxels-spot/tools/build_doom.py, GPL-2.0) on the shareware episode, which the
// brain fetches the first time (/api/doom/wad, lib/doom.mjs). It starts in E1M1 on Hurt Me Plenty, with sound effects
// and no music.
// Touch: the left half is a stick wherever the thumb lands (up and down walk, sideways turns, pushed far it runs); the
// right half fires while held and turns as the finger slides; USE at the bottom opens doors (and restarts after dying);
// the cross at the top quits. "Stop" quits too.

const SIZE = 480, TIC = 1000 / 35;
const GAME = { x: 48, y: 96, w: 384, h: 288 }; // 4:3, its corners on the round glass
const KEY = { up: 0xad, down: 0xaf, left: 0xac, right: 0xae, fire: 0xa3, use: 0xa2, run: 0x80 + 0x36 };
const DEAD = 16, RUN_AT = 62;

export function createDoom({ element, music, log = () => {} }) {
  const canvas = document.createElement('canvas'), g = canvas.getContext('2d');
  element.append(canvas);
  const frame = document.createElement('canvas'); frame.width = 320; frame.height = 200;
  const fg = frame.getContext('2d'), image = fg.createImageData(320, 200), pixels = new Uint32Array(image.data.buffer);
  let base = 1, phase = '', began = 0, raf = 0, host = null, loading = null, failed = '', keys = [], held = new Set(), turn = 0;
  let clock = 0, lastNow = 0, lastTic = 0, hintUntil = 0, stopping = 0;
  const screen = () => g.setTransform(base, 0, 0, base, 0, 0);
  const text = (words, x, y, { size = 18, color = '#fff', weight = 400 } = {}) => {
    g.font = `${weight} ${size}px Roboto, sans-serif`; g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(words, x, y);
  };
  const touches = new Map(); // pointer → { kind, x0, y0, x, y }

  function fit() {
    const ratio = Math.min(2, window.devicePixelRatio || 1), px = element.offsetWidth || SIZE;
    canvas.width = canvas.height = Math.round(px * ratio); base = canvas.width / SIZE; screen();
  }

  // ---- sound effects (DMX lumps: rate, sample count, then 8-bit samples with 16 bytes of padding each side) ----
  let audio = null; const buffers = new Map(), channels = new Map();
  const level = () => Math.min(1, Math.max(0, music?.level?.() ?? 1));
  const sound = {
    start(channel, lump, volume, separation, key) {
      try {
        audio ??= new AudioContext(); if (audio.state === 'suspended') audio.resume();
        let buffer = buffers.get(key);
        if (!buffer || buffer.lump !== lump) {
          const v = new DataView(lump.buffer, lump.byteOffset, lump.length), rate = v.getUint16(2, true), count = v.getUint32(4, true);
          const samples = lump.subarray(8 + 16, Math.min(lump.length, 8 + count - 16));
          if (!samples.length || rate < 3000) return;
          const made = audio.createBuffer(1, samples.length, rate), data = made.getChannelData(0);
          for (let i = 0; i < samples.length; i++) data[i] = (samples[i] - 128) / 128;
          buffer = { lump, made }; buffers.set(key, buffer);
        }
        sound.stop(channel);
        const source = audio.createBufferSource(), gain = audio.createGain(), pan = audio.createStereoPanner();
        source.buffer = buffer.made; source.connect(gain).connect(pan).connect(audio.destination);
        const playing = { source, gain, pan, done: false }; channels.set(channel, playing);
        source.onended = () => { playing.done = true; };
        sound.params(channel, volume, separation); source.start();
      } catch {}
    },
    params(channel, volume, separation) {
      const c = channels.get(channel); if (!c) return;
      c.gain.gain.value = volume / 127 * level(); c.pan.pan.value = Math.max(-1, Math.min(1, (separation - 128) / 127));
    },
    stop(channel) { const c = channels.get(channel); if (c) { try { c.source.stop(); } catch {} channels.delete(channel); } },
    playing: (channel) => Boolean(channels.get(channel) && !channels.get(channel).done),
  };

  // ---- the game ----
  function load() {
    loading = Promise.all([
      fetch('/doom/doom.wasm').then((r) => { if (!r.ok) throw new Error('the game is missing'); return r.arrayBuffer(); }).then((b) => WebAssembly.compile(b)),
      fetch('/api/doom/wad').then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'no episode'); return new Uint8Array(await r.arrayBuffer()); }),
    ]).then(async ([module, wad]) => {
      // The game's time: real time while it is on screen, held while it is not (it waits on it inside a call).
      host = await createDoomHost({ module, wad, ticks: () => clock + Math.max(0, performance.now() - lastNow), key: () => (keys.length ? keys.shift() : -1),
        print: (line) => console.debug(`doom: ${line}`), sound, draw });
    }).catch((error) => { failed = error.message; log(`Doom · ${failed}`); });
  }
  function draw(source) {
    for (let i = 0; i < pixels.length; i++) { const p = source[i]; pixels[i] = 0xff000000 | (p & 0xff) << 16 | (p & 0xff00) | (p >> 16 & 0xff); }
    fg.putImageData(image, 0, 0);
  }
  const press = (key, down) => {
    if (down === held.has(key)) return;
    if (down) held.add(key); else held.delete(key);
    keys.push((down ? 1 << 8 : 0) | key);
  };
  function run(fn) {
    try { fn(); } catch (error) {
      stop(error instanceof DoomExit ? 'the game quit' : `the game stopped: ${error.message}`);
    }
  }

  function screenGame(now) {
    // The game's clock runs only while it is on screen, so it does not race to catch up after a pause.
    clock += Math.max(0, Math.min(100, now - lastNow)); lastNow = Math.max(lastNow, now);
    const due = Math.floor(clock / TIC);
    if (due > lastTic) { lastTic = due; if (turn) { const dx = Math.round(turn); turn -= dx; run(() => host.turn(dx)); } run(() => host.tick()); }
    if (!phase) return;
    screen(); g.fillStyle = '#000'; g.fillRect(0, 0, SIZE, SIZE);
    g.imageSmoothingEnabled = false; g.drawImage(frame, GAME.x, GAME.y, GAME.w, GAME.h);
    controls(now);
  }
  function controls(now) {
    const hint = now < hintUntil;
    g.lineWidth = 2;
    // Quit, at the top.
    g.strokeStyle = 'rgba(255,255,255,.55)'; g.beginPath(); g.moveTo(228, 40); g.lineTo(252, 64); g.moveTo(252, 40); g.lineTo(228, 64); g.stroke();
    // USE, at the bottom.
    const using = [...touches.values()].some((t) => t.kind === 'use');
    g.fillStyle = using ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.12)'; g.beginPath(); g.roundRect(180, 398, 120, 44, 22); g.fill();
    text('USE', 240, 420, { size: 17, weight: 700, color: 'rgba(255,255,255,.8)' });
    for (const t of touches.values()) if (t.kind === 'stick') {
      g.strokeStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.arc(t.x0, t.y0, RUN_AT, 0, Math.PI * 2); g.stroke();
      g.fillStyle = 'rgba(255,255,255,.3)'; g.beginPath(); g.arc(t.x, t.y, 20, 0, Math.PI * 2); g.fill();
    }
    if (hint) {
      text('MOVE', 140, 240, { size: 20, weight: 700, color: 'rgba(255,255,255,.7)' });
      text('FIRE · TURN', 340, 240, { size: 20, weight: 700, color: 'rgba(255,255,255,.7)' });
      g.strokeStyle = 'rgba(255,255,255,.25)'; g.beginPath(); g.moveTo(240, 110); g.lineTo(240, 370); g.stroke();
    }
  }

  function loop(now) {
    if (!phase) return;
    raf = requestAnimationFrame(loop);
    const ms = now - began;
    if (phase === 'loading') {
      screen(); g.fillStyle = '#000'; g.fillRect(0, 0, SIZE, SIZE);
      if (failed) { text(`Doom could not start: ${failed}`, 240, 240, { size: 15, color: '#ff8a80' }); if (!stopping) stopping = setTimeout(() => stop('could not start'), 3500); return; }
      text('Loading Doom' + '.'.repeat(Math.max(0, Math.floor(ms / 400)) % 4), 240, 240, { size: 22, weight: 700, color: '#d0d0d0' });
      if (host) { lastNow = performance.now(); run(() => host.start()); if (phase) { phase = 'game'; lastNow = performance.now(); hintUntil = now + 6000; log('Doom · playing'); } }
      return;
    }
    if (document.hidden) { lastNow = now; return; }
    screenGame(now);
  }

  // ---- touch ----
  const at = (event) => { const r = canvas.getBoundingClientRect(); return [(event.clientX - r.left) * SIZE / r.width, (event.clientY - r.top) * SIZE / r.height]; };
  function steer() {
    const stick = [...touches.values()].find((t) => t.kind === 'stick');
    const dx = stick ? stick.x - stick.x0 : 0, dy = stick ? stick.y - stick.y0 : 0;
    press(KEY.up, dy < -DEAD); press(KEY.down, dy > DEAD); press(KEY.left, dx < -DEAD); press(KEY.right, dx > DEAD);
    press(KEY.run, Math.hypot(dx, dy) > RUN_AT);
    press(KEY.fire, [...touches.values()].some((t) => t.kind === 'fire'));
    press(KEY.use, [...touches.values()].some((t) => t.kind === 'use'));
  }
  canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault(); event.stopPropagation();
    if (phase !== 'game') { if (phase) stop('tapped'); return; }
    const [x, y] = at(event);
    canvas.setPointerCapture?.(event.pointerId);
    if (y < 90 && Math.abs(x - 240) < 70) return stop('quit');
    const kind = y > 388 && Math.abs(x - 240) < 90 ? 'use' : x < 240 ? 'stick' : 'fire';
    touches.set(event.pointerId, { kind, x0: x, y0: y, x, y }); steer();
  });
  canvas.addEventListener('pointermove', (event) => {
    const t = touches.get(event.pointerId); if (!t) return;
    const [x, y] = at(event);
    if (t.kind === 'fire') turn += (x - t.x) * 9;
    t.x = x; t.y = y; steer();
  });
  const lift = (event) => { if (touches.delete(event.pointerId)) steer(); };
  canvas.addEventListener('pointerup', lift); canvas.addEventListener('pointercancel', lift);
  element.addEventListener('click', (event) => event.stopPropagation());

  function stop(reason) {
    if (!phase) return;
    phase = ''; cancelAnimationFrame(raf);
    for (const channel of [...channels.keys()]) sound.stop(channel);
    host = null; loading = null; touches.clear(); held.clear(); keys = [];
    element.classList.remove('on'); setTimeout(() => { if (!phase) element.hidden = true; }, 400);
    log(`Doom · ${reason}`);
  }

  return {
    start() {
      if (phase) return;
      failed = ''; host = null; keys = []; held.clear(); turn = 0; clock = 0; lastTic = 0; clearTimeout(stopping); stopping = 0;
      try { audio ??= new AudioContext(); audio.resume?.(); } catch {}
      load();
      if (music?.track && !music.element?.paused) music.command({ action: 'pause' });
      element.hidden = false; fit(); requestAnimationFrame(() => element.classList.add('on'));
      phase = 'loading'; began = performance.now(); log('Doom · on'); raf = requestAnimationFrame(loop);
    },
    stop,
    get on() { return Boolean(phase); },
  };
}
