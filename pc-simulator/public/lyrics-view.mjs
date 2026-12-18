// Lyrics on the music player (player-view.mjs), synced to the song. Our own take on how the best lyric players show
// them (no code taken from any of them):
//  - the line being sung is bright, and a soft edge of light runs through its words as each one is sung;
//  - a sung word lifts a little on a springy curve and glows; a word held a long time swells and glows more;
//  - the other lines are dimmer and softer the further they are from it (blurred with a text shadow, which is cheap,
//    never with a CSS filter, which is very slow on the Spot), and the list glides to keep the sung line in the middle;
//  - a long break between lines shows three breathing dots.
// Lyrics come from the home server (lib/music.mjs, /api/music/lyrics). Most are timed line by line; the home server's
// Whisper then listens to the song once and times each word (a minute or two: until then the lyrics say pending, and
// they are asked again every RECHECK_MS while the song plays, then swapped in). When a line has no word times
// (line.words), each word's time is estimated: the line's time is shared out by syllables, at most
// SYLLABLE_MS each, so a fast line fills as it is sung and a line before a long break does not crawl.
// Cheap on the Spot: the words are laid out once per song; the sweep redraws at most 30 times a second, and only the
// sung line's words; while jaxels' eyes are up (busy) there is no sweep at all, only a timer for the next line, so the
// eyes' animation and this one never run at once. Everything is worked out from the song's own playback position,
// so pause, seek, a new song or coming back from the eyes picks up exactly where the song is.
const SYLLABLE_MS = 520, GAP_MS = 5000, LEAD_MS = 120, FRAME_MS = 33, RECHECK_MS = 30000, RECHECKS = 8;

/** A word's syllables, roughly: groups of vowels, a silent final e left out. At least one. */
export function syllables(word) {
  const letters = String(word).toLowerCase().replace(/[^a-z]/g, '');
  if (!letters) return 1;
  const groups = letters.replace(/(?:[^laeiouy]es|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

/** Times for each word of a line: [{ text, t, end }]. Uses the line's own word times when it has them. */
export function wordTimes(line, nextStart) {
  if (Array.isArray(line.words) && line.words.length && line.words.every((word) => Number.isFinite(word.t))) {
    return line.words.map((word, index) => ({ text: word.text, t: word.t,
      end: Number.isFinite(word.end) ? word.end : line.words[index + 1]?.t ?? line.end ?? word.t + SYLLABLE_MS }));
  }
  const words = line.text.split(/\s+/).filter(Boolean), counts = words.map(syllables);
  const total = counts.reduce((sum, count) => sum + count, 0);
  const span = Math.max(200, (line.end ?? nextStart ?? line.t + total * SYLLABLE_MS) - line.t);
  const used = Math.min(span, total * SYLLABLE_MS);
  let at = line.t;
  return words.map((text, index) => {
    const length = used * counts[index] / total, word = { text, t: at, end: at + length };
    at += length;
    return word;
  });
}

/** The lines to show: the lyric lines with their word times, and a dots line in every long break. */
export function layout(lyrics) {
  const out = [], lines = lyrics.lines || [];
  if (!lyrics.synced) return lines.map((line) => ({ text: line.text, t: null, end: null, words: [] }));
  lines.forEach((line, index) => {
    const before = index ? out.at(-1).end : 0;
    if (line.t - before >= GAP_MS) out.push({ dots: true, t: before, end: line.t - 300 });
    const words = wordTimes(line, lines[index + 1]?.t);
    out.push({ text: line.text, t: line.t, end: Math.max(words.at(-1).end, line.end ?? 0), words });
  });
  return out;
}

export function createLyricsView(root, music, api) {
  const track = root.querySelector('.lyrics-track'), status = root.querySelector('.lyrics-status');
  const cache = new Map();
  let id = '', lines = [], rows = [], active = -2, frame = 0, timer = 0, open = false, synced = false, asked = 0;
  let busy = false, drawn = 0, recheck = 0;

  function say(text) { status.textContent = text; status.hidden = !text; track.hidden = Boolean(text); }

  async function load(song) {
    clearTimeout(recheck);
    id = song?.id || ''; lines = []; rows = []; active = -2; track.replaceChildren();
    if (!id) return say('');
    say('Finding the lyrics…');
    const ask = ++asked;
    // A failed ask (the home server's way to the internet dropping for a moment) is tried twice more, a few seconds
    // apart. Only lyrics that were found are kept here, so "none" is asked again next time.
    let lyrics = cache.get(id);
    for (let attempt = 0; !lyrics && attempt < 3; attempt++) {
      if (attempt) { await new Promise((resolve) => setTimeout(resolve, 2500 * attempt)); if (ask !== asked) return; }
      try { lyrics = await api(`music/lyrics?id=${id}`); } catch {}
    }
    if (ask !== asked) return;
    if (!lyrics) return say('The lyrics could not be loaded.');
    if (!lyrics.lines?.length) return say('No lyrics for this song.');
    apply(lyrics);
    if (lyrics.pending) recheck = setTimeout(() => void again(ask, 1), RECHECK_MS);
  }

  // Shows these lyrics (kept for the song once each word's time is known, or it never will be).
  function apply(lyrics) {
    if (!lyrics.pending) {
      cache.set(id, lyrics);
      if (cache.size > 30) cache.delete(cache.keys().next().value);
    }
    stop();
    synced = lyrics.synced; lines = layout(lyrics); rows = []; active = -2; track.replaceChildren();
    build(); say(''); tick(true);
  }

  // The word times, once the home server has them: the same song's lyrics, asked again.
  async function again(ask, count) {
    let lyrics = null;
    try { lyrics = await api(`music/lyrics?id=${id}`); } catch {}
    if (ask !== asked) return;
    if (lyrics?.lines?.length && !lyrics.pending) return apply(lyrics);
    if (count < RECHECKS) recheck = setTimeout(() => void again(ask, count + 1), RECHECK_MS);
  }

  function build() {
    rows = lines.map((line) => {
      const row = document.createElement('p');
      row.className = line.dots ? 'lyric dots' : 'lyric';
      if (line.dots) row.innerHTML = '<i></i><i></i><i></i>';
      else if (!synced || !line.words.length) row.textContent = line.text;
      else line.words.forEach((word, index) => {
        if (index) row.append(' ');
        const span = document.createElement('span');
        span.className = 'w'; span.textContent = word.text;
        // A word held long swells as it is sung, over its own length.
        if (word.end - word.t > 900) { span.classList.add('held'); span.style.setProperty('--hold', `${Math.round(word.end - word.t)}ms`); }
        row.append(span);
      });
      track.append(row);
      return row;
    });
    root.classList.toggle('unsynced', !synced);
  }

  // Which line is being sung: the last one started (a line keeps the light until the next starts, so a short pause
  // between two lines does not flick back), or -1 before the first.
  function current(ms) {
    let found = -1;
    for (let i = 0; i < lines.length && lines[i].t <= ms + LEAD_MS; i++) found = i;
    return found;
  }

  function place(index) {
    const row = rows[Math.max(0, index)];
    if (!row) return;
    const middle = root.clientHeight * .42;
    track.style.transform = `translate3d(0, ${Math.round(middle - row.offsetTop - row.offsetHeight / 2)}px, 0)`;
  }

  function stop() { cancelAnimationFrame(frame); clearTimeout(timer); frame = timer = 0; }

  // What runs next: the 30 fps sweep while a line is being sung and the player is in front; otherwise one timer for
  // the next line (or, untimed, a slow glide step). Nothing while paused or hidden.
  function schedule(ms) {
    stop();
    if (!open || !rows.length || music.paused || music.element?.paused) return;
    const rate = music.element?.playbackRate || 1;
    if (!synced) { timer = setTimeout(() => tick(), 1000); return; }
    const line = lines[active];
    if (!busy && line && !line.dots && ms < line.end + 400) {
      frame = requestAnimationFrame(function step(now) {
        if (now - drawn < FRAME_MS - 2) { frame = requestAnimationFrame(step); return; }
        drawn = now; tick();
      });
      return;
    }
    if (!busy && line?.dots) { timer = setTimeout(() => tick(), 250); return; } // the dots fill in, a few times a second
    const next = lines[active + 1];
    if (next) timer = setTimeout(() => tick(), Math.max(16, (next.t - LEAD_MS - ms) / rate));
  }

  function tick(force = false) {
    frame = timer = 0;
    if (!open || !rows.length) return;
    const element = music.element, ms = music.position * 1000;
    if (!synced) {
      // Untimed: the words glide by at the song's pace (the track's transition smooths each step).
      const length = Number.isFinite(element?.duration) ? element.duration * 1000 : (music.track?.seconds || 0) * 1000;
      const travel = Math.max(0, track.scrollHeight - root.clientHeight * .6);
      track.style.transform = `translate3d(0, ${Math.round(root.clientHeight * .2 - travel * (length ? Math.min(1, ms / length) : 0))}px, 0)`;
    } else {
      const now = current(ms);
      if (now !== active || force) {
        active = now;
        rows.forEach((row, index) => {
          const distance = now < 0 ? index + 1 : Math.abs(index - now);
          row.dataset.d = String(Math.min(distance, 3));
          row.classList.toggle('now', index === now);
          row.classList.toggle('past', index < now);
        });
        place(now);
      }
      const line = lines[now];
      if (line?.dots) rows[now].style.setProperty('--gap', String(Math.min(1, Math.max(0, (ms - line.t) / (line.end - line.t)))));
      else if (line) {
        const spans = rows[now].children;
        line.words.forEach((word, index) => {
          const span = spans[index]; if (!span) return;
          // -20 (not reached) to 120 (passed): the soft edge is 40 wide, so it is still fading in as the next word starts.
          // While the eyes are up the whole line is lit at once.
          const fill = busy ? 120 : Math.round(Math.max(-20, Math.min(120, (ms - word.t) / Math.max(1, word.end - word.t) * 140 - 20)));
          if (span._fill !== fill) { span._fill = fill; span.style.setProperty('--fill', `${fill}%`); }
          const sung = busy || ms >= word.t, holding = !busy && sung && ms < word.end;
          if (span._sung !== sung) { span._sung = sung; span.classList.toggle('sung', sung); }
          if (span._holding !== holding) { span._holding = holding; span.classList.toggle('holding', holding); }
        });
      }
    }
    schedule(ms);
  }

  return {
    show(on) {
      open = on; stop();
      if (on && music.track?.id !== id) void load(music.track);
      else if (on) tick(true);
    },
    /** True while jaxels' eyes are up: line by line, no sweep. */
    busy(on) { if (on !== busy) { busy = on; root.classList.toggle('line-only', on); if (open) tick(true); } },
    /** The song changed, paused, played or jumped: follow it. */
    update() {
      if (!open) return;
      if (music.track?.id !== id) { void load(music.track); return; }
      tick(true);
    },
    resize() { if (open) place(active); },
  };
}
