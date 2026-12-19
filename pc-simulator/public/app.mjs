import { native, onSpot, remote, spot, uuid } from './spot.mjs';
import { qrMatrix } from './qr.mjs';
import { AudioIO, base64, rms } from './audio.mjs';
import { EARLY_MS, HOLD_MS, TRANSCRIBE_MS, holdFor, endOf, heard, nearGate, voiceLevel } from './endpoint.mjs';
import { builtins, clamp } from './eye-dsl.mjs';
import { DEFAULT_REACTION_MS, ExpressionLifecycle } from './expression-lifecycle.mjs';
import { installCompanion } from './companion.mjs';
import { showSearchResult } from './search-result.mjs';
import { MusicPlayer } from './music.mjs';
import { createPlayerView } from './player-view.mjs';
import { createMicScreen } from './mic-screen.mjs';
import { createDoom } from './doom.mjs';
import { TextPerformer, cueFilter, firstImpression, parseCue } from './performance.mjs';
import { Screen, listItems, numberIn, parseScreenCue } from './screen.mjs';
import { normalizeGesture, tuneExpression } from './agent-eyes.mjs';
import { createBedtime } from './bedtime.mjs';
import { createGlance } from './glance.mjs';
import { createNightClock, levels, stepForLux } from './night-clock.mjs';
import { createRinger } from './ring.mjs';
import { localize, tr } from './i18n.mjs';
import { createPhotoFrame } from './photos.mjs';
import { createVideoScreen } from './video.mjs';
import { createCallScreen } from './call.mjs';
import { createSnapStream } from './snapcast.mjs';
import { FONTS, THEMES } from './look.mjs';
import { createSleepSounds } from './sleep-sounds.mjs';

const $ = (id) => document.getElementById(id);
const canvas = $('face'); canvas.tabIndex = 0;
const shell = $('shell');
// The page's conversation id, kept for this tab: after a reload or a lost connection jaxels carries on the same
// conversation (server.mjs, resting).
const client = (() => { try { return sessionStorage.getItem('jaxels-client') || (sessionStorage.setItem('jaxels-client', uuid()), sessionStorage.getItem('jaxels-client')) || uuid(); } catch { return uuid(); } })();
const state = { settings: null, expressions: builtins, alarms: [], memory: [] };
const startup = matchMedia('(prefers-reduced-motion: reduce)');
let online = false, muted = false, night = false, privateCamera = false, played = false, serviceState = 'idle';
let currentTurn = '', reply = null, nativeUser = null, shown = null, alarmTimer, listenAgain = false;
let ringer = null; // public/ring.mjs, made once the page is up
// How loud the voice was that last asked jaxels something (endpoint.mjs, nearGate): the follow-up window's bar.
let lastVoice = 0;
let capture = null, recognition = null, offline = false, handsFree = false, readyNative = false, nativeOpening = null;
let camera = null, wakeCooldown = 0, lastInteraction = performance.now();
// The wake phrase on the Spot: what the launcher was last asked to listen for ('' = not listening), and until when the
// chime it plays when it hears it must not count as you speaking.
let wakeSensitivity = null, bedtime = null;
let wakeAsked = null, wakeStrict = false, wakeHey = null, chimeUntil = 0, music = null, playerView = null, menuPulled = false;
// Microphone mode (below, at askedMicMode): { phase: waiting | connecting | on | ending, muted }, or null.
let micState = null, micCovered = false, micWaiting = 0, micEnding = 0;
const micScreen = remote ? null : createMicScreen($('mic-screen'));
let doom = null;
const transmissions = { realtime: { pending: 0, task: Promise.resolve(), epoch: 0 }, wake: { pending: 0, task: Promise.resolve(), epoch: 0 } };

function note(text, error = false, id = 'feedback') {
  const node = $(id); node.textContent = text; node.dataset.error = String(error);
}
function log(text) {
  const row = document.createElement('li'), clock = document.createElement('time');
  clock.textContent = new Date().toLocaleTimeString(); row.append(clock, document.createTextNode(text));
  const list = $('activity-log'); list.append(row);
  while (list.children.length > 90) list.firstElementChild.remove();
  list.scrollTop = list.scrollHeight;
  // The Spot's log gets it too (adb logcat, "page:"), for debugging.
  if (spot) console.info(text);
}

// Problem reports (lib/report.mjs): the Spot's page tells the brain its errors and its state, so a tester's report has them.
if (spot) {
  let told = 0;
  const tell = (input) => { void api('report/page', input).catch(() => {}); };
  const pageError = (text) => { if (told++ < 60) tell({ error: String(text).slice(0, 400) }); };
  addEventListener('error', (event) => pageError(event.error?.stack || `${event.message} (${String(event.filename || '').split('/').pop()}:${event.lineno})`));
  addEventListener('unhandledrejection', (event) => pageError(event.reason?.stack || String(event.reason)));
  const pageState = () => {
    let bluetooth = null;
    try { bluetooth = JSON.parse(native('btState') || 'null'); } catch {}
    tell({ state: { webview: /Chrome\/[\d.]+/.exec(navigator.userAgent)?.[0] || '', echo: native('echoState') || '',
      bluetooth: bluetooth && { available: Boolean(bluetooth.available), on: Boolean(bluetooth.on), connected: Boolean(bluetooth.connected) } } });
  };
  setTimeout(pageState, 20_000); setInterval(pageState, 10 * 60_000);
}

async function api(path, input) {
  const separator = path.includes('?') ? '&' : '?';
  const url = `/api/${path}${separator}client=${client}`;
  const result = await fetch(url, input === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  const data = await result.json();
  if (!result.ok) throw new Error(data.error || `Local server returned ${result.status}.`);
  return data;
}

const labels = { idle: 'Ready', listening: 'Listening', speaking: 'Speaking', thinking: 'Thinking', browsing: 'Browsing the web', muted: 'Microphone muted', night: 'Night mode', alarm: 'Alarm', timer: 'Timer running' };
const lease = new ExpressionLifecycle(() => { 
  const reaction = shown; shown = null; updateFace(true); reaction?.onReturn?.();
});
let shellReady = false, bootPending = false, baseMode = '', activeTimer = null, quickOpen = false, requestEpoch = 0;
const radial = $('radial');
let bootFromLoading = false;
const searches = new Map(), works = new Map();
let textActing = false, textSettle;
// The performer plays each reply at speaking pace: model cues land on their words, and automatic reactions fill the rest.
// Tool work, searches and visuals wait their turn in the same queue, so "let me check" finishes before the loading face.
const performer = new TextPerformer({
  gesture: (gesture) => { if (baseMode !== 'muted') sendShell('gesture', gesture); },
  cue: (event) => (event.type === 'screen' ? screen.handle(event) : applyFaceEvent(event)),
  active: (on) => {
    // With speech off, the performer drives the talking face. With speech on, audio does, and this only refreshes busy state.
    clearTimeout(textSettle);
    if (on) { textActing = state.settings?.tts.service === 'off'; updateFace(); return; }
    textSettle = setTimeout(() => { textActing = false; updateFace(); }, 700);
  },
});
function sendShell(command, data = {}) {
  if (shellReady) shell.contentWindow.postMessage({ jaxelsShell: command, ...data }, location.origin);
}
// What the model asks to show while it talks (screen.mjs): a list, a picture, a number, choices, a recipe's steps.
const screen = new Screen(shell.parentElement, {
  look: (gesture) => { if (baseMode !== 'muted') sendShell('gesture', gesture); },
  picture: async (query) => (await api(`picture?q=${encodeURIComponent(query)}`)).src || '',
  choose: (text) => { void submit({ text }); },
});
window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== shell.contentWindow) return;
  if (event.data?.jaxelsShell === 'menu-progress') {
    const amount = clamp(event.data.amount, 0, 1);
    // A finger pulling the menu down brings the eyes back from the music player, so the shield shows as it opens.
    if ((amount > .02) !== menuPulled) { menuPulled = amount > .02; updateFace(); }
    // The power menu shares the shell's menu motion; it is shown and hidden by openPower.
    if (powerFade) {
      power.style.setProperty('--menu-progress', amount);
      // The power menu took the shield over from quick settings: those controls must not linger, drawn but dead.
      if (!quickOpen) { radial.hidden = true; radial.style.setProperty('--menu-progress', 0); }
      if (!powerOpen && amount < .02) { powerFade = false; power.hidden = true; }
      return;
    }
    // The tiles only start to fade in at .3 (style.css). Below that, while a finger pulls the shield or it closes, they are
    // taken out entirely: restyling six invisible tiles every frame cost the Spot frames during the swipe.
    const hide = !quickOpen && amount < .3;
    // Tiles that start to show during a swipe show the real levels and toggles, not the page's defaults until let go.
    if (radial.hidden && !hide) syncControls();
    radial.hidden = hide;
    if (!hide) radial.style.setProperty('--menu-progress', amount);
    return;
  }
  if (event.data?.jaxelsShell !== 'ready' || shellReady) return;
  shellReady = true; updateFace(true); applyLook();
  if (shown && baseMode !== 'browsing') sendShell('reaction', shown.visual);
  // The Spot's launcher starts where Android's boot animation ends: the loading lights, then the eyes open.
  else if (bootPending) sendBoot();
  bootPending = false;
  if (quickOpen) sendShell('menu', { open: true, title: tr('Quick Menu') });
});

function requestShellReady() {
  if (!shellReady) shell.contentWindow.postMessage({ jaxelsShell: 'hello' }, location.origin);
}
shell.addEventListener('load', requestShellReady);
requestShellReady();

function updateFace(force = false) {
  const busy = Boolean(currentTurn || performer.busy || searches.size || works.size || played || audio.pending || ['thinking', 'speaking'].includes(serviceState));
  lease.setBusy(busy);
  $('interrupt').disabled = !(busy || capture || alarmOn());
  const mode = muted ? 'muted' : alarmOn() ? 'alarm' : capture ? 'listening' : searches.size ? 'browsing' : works.size ? 'thinking' : played || textActing ? 'speaking' : serviceState !== 'idle' ? serviceState :
    handsFree && readyNative ? 'listening' : night || Number($('ambient').value) < 15 || (performance.now() - lastInteraction > 240000 && !photosOn()) ? 'night' :
    activeTimer ? 'timer' : 'idle';
  if (mode !== baseMode && (mode === 'muted' || mode === 'night')) { lease.clear(); shown = null; }
  const label = (mode === 'browsing' && searches.values().next().value === 'Google Search' ? 'Searching Google' : mode === 'speaking' && textActing && !played ? 'Replying' : labels[mode]) + (mode === 'idle' && offline ? ' · Offline wake enabled' : '');
  // The photo frame (photos.mjs): idle long enough with it on, or asked for, and nothing else on the screen.
  const quiet = mode === 'idle' && !glance?.kind && !playerView?.visible && !videoScreen?.showing && !callScreen?.showing && ($('dashboard')?.hidden ?? true) && !lease.busy;
  if (quiet && (photosAsked || (photosOn() && performance.now() - lastInteraction > state.settings.photos.after * 60_000))) void photoFrame?.show();
  else if (photoFrame?.showing && !quiet) { photosAsked = false; photoFrame.hide(); }
  const faceState = $('face-state');
  if (faceState.textContent !== label) faceState.textContent = label;
  if (faceState.dataset.mode !== mode) faceState.dataset.mode = mode;
  if (mode !== baseMode || force) {
    const resume = baseMode === 'browsing' && mode !== 'browsing' && shown;
    const showBase = mode === 'browsing' || !shown;
    baseMode = mode;
    sendShell('base', { mode, timer: activeTimer, preserve: !showBase });
    if (showBase) canvas.dataset.mode = mode;
    if (resume) {
      canvas.dataset.mode = shown.visual.action || 'expression';
      sendShell('reaction', shown.visual);
    }
  }
  syncWake(); music?.duck(); bedtime?.tick();
  if (!['idle', 'night'].includes(mode)) hideNightClock();
  // With music loaded, the player is in front while jaxels is idle; while it listens, thinks or talks, the player dims
  // and the eyes pop up over it. A menu takes the player away. Without music nothing here changes the eyes.
  if (playerView) playerView.want(!music.track || micState || quickOpen || powerOpen || menuPulled ? 'off'
    : ['idle', 'night', 'timer', 'muted'].includes(mode) ? 'idle' : 'busy');
  syncMicScreen();
}

// On the Spot, the launcher listens for the wake phrase (WakeWord: openWakeWord, on the Spot itself, nothing sent anywhere)
// whenever jaxels can be woken: not while it records, speaks or rings an alarm, and never while muted, so only one of
// them holds the microphone and jaxels never wakes itself. An empty phrase in the settings turns it off.
let monitoring = false, wakeDetect = true, inCall = false, stopListening = false;
// The baby monitor (server.mjs /api/monitor): while a paired phone listens, the launcher hands over what the wake
// word's microphone hears and this page sends it on; a mark on the screen shows someone is listening.
function monitorListeners(count) {
  const on = count > 0 && spot && !remote;
  $('monitor-mark').hidden = !(count > 0) || remote;
  if (on === monitoring) return;
  monitoring = on; native('monitor', monitoring || inCall); log(on ? 'Baby monitor: a phone is listening' : 'Baby monitor: no one is listening'); syncWake();
}
function syncWake() {
  if (!spot || remote) return;
  const phrase = String(state.settings?.wakePhrase || '').trim();
  // The baby monitor also needs the wake word's microphone while a phone listens, with detection off if the word is off.
  // In a call the microphone stays on while the other side talks (their voice plays through the page), with the wake
  // word not listened for: "computer" said in a call is part of the call.
  // "Stop" with no wake word while an alarm or timer rings (StopWord in the launcher; settings, Voice). Only then: in
  // music, words like "stop" or "shop" in a song would pause it.
  const stopWanted = alarmOn() && !inCall && !muted && state.settings?.stopWord !== false;
  if (stopWanted !== stopListening) { stopListening = stopWanted; native('stopWord', stopWanted); }
  const want = inCall && !muted ? 'monitor'
    : stopWanted ? 'stop'
    : (phrase || monitoring) && online && !muted && !micState && !capture && !handsFree && !played && !audio.pending && !alarmOn() ? phrase || 'monitor' : '';
  const detect = Boolean(phrase) && !inCall && !stopWanted;
  if (detect !== wakeDetect) { wakeDetect = detect; native('wakeDetect', wakeDetect); }
  // While music plays, its singing can sound like the wake word: the launcher then needs to be surer (WakeWord.strict).
  const strict = Boolean(music?.track && music.element && !music.element.paused);
  if (strict !== wakeStrict) { wakeStrict = strict; native('wakeStrict', strict); }
  // "Require hey" in the settings: only "hey computer" wakes it; off, plain "computer" does too (WakeWord.needsHey).
  const hey = state.settings?.wakeNeedsHey === true;
  if (hey !== wakeHey) { wakeHey = hey; native('wakeHey', hey); }
  // The chosen wake words (lib/wake-words.mjs), up to two, heard together (WakeWord.words).
  const words = (state.settings?.wakeWords?.words || []).map((word) => `${word}.onnx`).join(',');
  if (words !== wakeWordList) { wakeWordList = words; native('wakeWords', words); }
  const sensitivity = state.settings?.wakeSensitivity || 'normal';
  if (sensitivity !== wakeSensitivity) { wakeSensitivity = sensitivity; native('wakeSensitivity', sensitivity); }
  if (want === wakeAsked) return;
  wakeAsked = want;
  native('wakeListen', want);
}

// Microphone mode (PcMic in the launcher): the Spot's microphone becomes a microphone of the PC it is plugged into by
// USB, through the jaxels relay there (VB-Cable's "CABLE Output"), asked for with the model's microphone_mode tool. It
// starts once jaxels has finished its answer, pauses the music, and keeps the wake word off: the microphone is the PC's.
// A tap ends it; the mute button mutes it; the relay stopping or the cable coming out ends it in the launcher.
const MIC_TROUBLE = {
  'no-relay': 'Start the Axel relay on the PC, with the Spot plugged in by USB.',
  'no-cable': 'The PC needs VB-Audio Virtual Cable for microphone mode.',
  'not-windows': 'Microphone mode needs a Windows PC.',
  'no-permission': 'Axel may not use the microphone.',
  mic: 'The microphone stopped.',
  'relay-lost': 'The PC stopped taking the microphone.',
};
function askedMicMode({ id, on }) {
  const answer = (result) => { void api('mic-mode', { id, ...result }).catch(() => {}); };
  if (!on) { answer({ on: false }); endMic(); return; }
  if (remote || typeof window.JaxelsSpot?.micMode !== 'function') {
    answer({ error: spot && !remote ? 'This Axel app is too old for microphone mode: update it.' : 'Microphone mode works only on the Spot itself, plugged into the PC by USB.' });
    return;
  }
  answer({ on: true });
  if (micState) return;
  micState = { phase: 'waiting', muted: false, asked: performance.now() };
  updateFace(); startMicWhenQuiet();
}
function startMicWhenQuiet() {
  clearTimeout(micWaiting);
  if (micState?.phase !== 'waiting') return;
  const talking = currentTurn || played || audio.pending || performer.busy || ['thinking', 'speaking'].includes(serviceState);
  if (talking && performance.now() - micState.asked < 30000) { micWaiting = setTimeout(startMicWhenQuiet, 250); return; }
  stopAllVoice();
  if (music?.playing) music.command({ action: 'pause' });
  micState.phase = 'connecting';
  updateFace(); // the wake word lets the microphone go
  native('micMode', true, false, 0);
}
function endMic() {
  if (!micState) return;
  clearTimeout(micWaiting);
  if (micState.phase === 'waiting') { micState = null; updateFace(); return; }
  if (micState.phase === 'ending') return;
  micState.phase = 'ending'; updateFace();
  native('micMode', false, false, 0);
  // The launcher says "off" once the USB port is back; if it never does, the page lets go anyway.
  micEnding = setTimeout(() => { if (micState?.phase === 'ending') { micState = null; updateFace(); micScreen?.hide(); } }, 20000);
}
function syncMicScreen() {
  if (!micScreen) return;
  if (micState) micScreen.show(micState);
  const cover = Boolean(micState);
  if (cover === micCovered) return;
  micCovered = cover;
  // Behind the microphone the eyes stop drawing (as behind the music player).
  if (cover) { showEyes('normal'); sendShell('covered', { covered: true }); } else sendShell('covered', { covered: false });
}

// clip is the sound around the word from the Spot's launcher: while jaxels listens, the home server's Whisper checks the
// word is really in it (server.mjs, /api/wake-check). If not, listening stops quietly and nothing is asked.
// False wakes (the check turned the word away, or nothing was said after it) come in runs: a TV show, a video on a
// phone. Two within ten minutes make the wake word surer for the next ten (WakeWord.backoff); real wakes are unaffected.
const falseWakes = [];
let wokeAt = 0;
function falseWake(why) {
  const now = Date.now();
  falseWakes.push(now);
  while (falseWakes.length && now - falseWakes[0] > 600_000) falseWakes.shift();
  log(`Wake phrase · false wake (${why})`);
  if (falseWakes.length >= 2) { native('wakeBackoff', 600); log('Wake phrase · surer for 10 minutes after false wakes'); falseWakes.length = 0; }
}

function heardWakePhrase(clip, score) {
  if (micState) return;
  ringer?.stop('wake word');
  wokeAt = Date.now();
  chimeUntil = performance.now() + 400;
  void audio.chime().catch(() => {});
  void startCapture(true);
  const recording = capture;
  if (!clip || !recording) return;
  const scored = Number.isFinite(score) ? `score ${score.toFixed(2)}` : 'heard';
  recording.wakeCheck = api('wake-check', { clip, word: wokenBy.word }).then((result) => {
    if (!result.checked || result.heard) { log(`Wake phrase · ${scored}${result.checked ? ', confirmed' : ''}`); return true; }
    log(`Wake phrase · ${scored}, not confirmed: ignored`);
    falseWake('the word was not in it');
    if (capture === recording) { discardCapture(); setMode('idle'); }
    return false;
  }, () => true);
}

function displayExpression(spec, duration, { action, value, name, agent = false, onReturn } = {}) {
  if (baseMode === 'muted' && agent) return;
  if (spec === builtins.neutral || action === 'idle') { useStandardFace(); onReturn?.(); return; }
  const ms = duration ?? spec?.durationMs ?? DEFAULT_REACTION_MS;
  shown = { visual: { spec, action, value, name, agent, duration: ms }, onReturn };
  if (baseMode !== 'browsing') {
    canvas.dataset.mode = action || 'expression';
    sendShell('reaction', shown.visual);
  }
  lease.show({ duration: ms, speechAware: agent });
}
function useStandardFace() { lease.clear(); shown = null; updateFace(true); }
function setMode(mode) { if (mode !== 'idle') lastInteraction = performance.now(); serviceState = mode; updateFace(); }

function showScheduledTimer(items) {
  const now = Date.now();
  const timer = items.filter(({ kind, fired, due }) => kind === 'timer' && !fired && due > now).sort((a, b) => a.due - b.due)[0];
  if (timer?.id === activeTimer?.id) return;
  activeTimer = timer ? { id: timer.id, remaining: timer.due - now, due: timer.due } : null;
  updateFace(true);
}

let speechGap;
function setPlayed(playing) {
  if (played === playing) return;
  played = playing; sendShell('speech-active', { active: playing }); updateFace();
}
const audio = new AudioIO(onMic, (playing) => {
  clearTimeout(speechGap);
  // A short gap between two spoken sentences keeps the talking face, so it does not flick to idle and back.
  if (playing || !currentTurn) setPlayed(playing);
  else speechGap = setTimeout(() => setPlayed(false), 450);
  if (!playing && !audio.pending) afterSpeech.splice(0).forEach((fn) => fn());
}, (message) => { note(message, true); log(message); }, (sample) => sendShell('speech-motion', sample));
// Sleep sounds (public/sleep-sounds.mjs): on the speaker's own page; much quieter while jaxels listens or rings, quieter
// while it talks, like music.
const sleepSounds = remote ? null : createSleepSounds({ audio, log,
  level: () => (capture || alarmOn() ? .1 : played || audio.pending ? .3 : 1) });
// Music (public/music.mjs) plays on the Spot's own page only, never on a paired phone. It is much quieter while jaxels
// listens or rings, and quieter while it talks.
music = new MusicPlayer({ api, log, note, snapcast: createSnapStream({ log }),
  level: () => audio.volume * (capture || alarmOn() ? .1 : played || audio.pending || currentTurn ? .25 : 1),
  full: () => audio.volume, bluetooth: (what) => native('btControl', what),
 });
music.onState = () => syncWake();

// A voiced turn performs each sentence as its audio starts; a text-only turn performs the words as they stream in.
const voicedTurn = (data) => Boolean(data.turn) && state.settings?.tts.service !== 'off';
function textPerformance(text, data = {}) { if (text && !voicedTurn(data)) performer.push(text); }
function cueEvent(raw) {
  const cue = parseCue(raw);
  if (!cue) return null;
  // A feeling while talking is a tint, not a mask: 70% unless the model gives an intensity (same as the server).
  if (cue.expression) return { type: 'expression', name: cue.expression, spec: tuneExpression(builtins[cue.expression], { intensity: cue.intensity ?? .7 }),
    tuned: true, agent: true, cue: true };
  try { return { type: 'gesture', ...normalizeGesture(cue), agent: true, cue: true }; } catch { return null; }
}
// Splits a spoken sentence into its words, punctuation and cues, each with its place in the spoken text.
// As the voice reaches each word, everything up to it is performed, so reactions land on the word being said.
function voicedSentence(text) {
  const parts = [], shown = [];
  let clean = '';
  const filter = cueFilter((words) => { parts.push({ at: clean.length, words }); clean += words; },
    (raw) => {
      const event = cueEvent(raw);
      if (event) { parts.push({ at: clean.length, event }); return; }
      const cue = parseScreenCue(raw);
      if (cue) shown.push({ at: clean.length, cue });
    });
  filter.push(text); filter.finish();
  const lead = clean.length - clean.trimStart().length, items = [];
  for (const part of parts) {
    if (part.event) { items.push({ at: Math.max(0, part.at - lead), event: part.event }); continue; }
    for (const token of part.words.matchAll(/[\p{L}\p{N}'’]+|[^\s\p{L}\p{N}]+/gu)) items.push({ at: Math.max(0, part.at + token.index - lead), words: token[0] });
  }
  // Screen cues (screen.mjs): each thing in a list as it is said, a number as it is said, a picture or choices at once.
  for (const { at, cue } of shown) {
    const from = (offset) => Math.max(0, at + offset - lead), rest = clean.slice(at);
    const screenEvent = (extra) => ({ type: 'screen', cue: true, ...extra });
    if (cue.kind === 'list') for (const item of listItems(rest)) items.push({ at: from(item.at), event: screenEvent({ kind: 'item', text: item.text }) });
    else if (cue.kind === 'number') { const found = numberIn(rest); if (found) items.push({ at: from(found.at), event: screenEvent({ kind: 'number', ...found }) }); }
    else {
      if (cue.kind === 'picture') void screen.prefetch(cue.arg);
      items.push({ at: from(0), event: screenEvent({ kind: cue.kind, arg: cue.arg }) });
    }
  }
  items.sort((a, b) => a.at - b.at);
  let next = 0;
  const release = (upTo) => {
    while (next < items.length && items[next].at <= upTo) {
      const item = items[next++];
      if (item.event) performer.cue(item.event); else performer.pushNow(item.words);
    }
  };
  return { clean: clean.trim(), start: () => release(0), progress: release };
}
// Speech that is still queued or playing goes first too, so a voiced "let me check" is heard before the loading face.
const afterSpeech = [];
// speech: fn queues audio itself, so it may join the audio queue behind sentences already playing.
// Anything else that waited in the performer's queue checks again when its turn comes, because a sentence queued
// just before it may have started speaking in the meantime (for example, the answer after the weather visual).
function staged(fn, holdMs = 0, speech = false) {
  if (audio.pending > 0) { afterSpeech.push(() => staged(fn, holdMs, speech)); return; }
  const run = speech ? fn : () => { if (audio.pending > 0) afterSpeech.push(() => staged(fn, holdMs)); else fn(); };
  if (performer.busy) performer.after(run, holdMs); else { fn(); if (holdMs) performer.after(() => {}, holdMs); }
}

function applyFaceEvent(data) {
  if (data.type === 'gesture' || data.gesture) { if (baseMode !== 'muted') sendShell('gesture', data); return; }
  // A tuned neutral (for example, neutral looking left) is a real pose, not a request for the standard face.
  if (data.name === 'neutral' && !data.tuned) useStandardFace();
  else displayExpression(data.spec, data.duration, data);
  if (data.spec) companion.receiveExpression(data.name, data.spec, data.saved);
}

// Slow work (a tool or a search) shows its working face. If nothing was said first, the eyes still think, then commit.
function beginWork(map, id, value) {
  if (!performer.started) {
    performer.cued = true;
    // This runs while the tool works, so it only adds a moment when the tool answers faster than the beat.
    performer.after(() => sendShell('gesture', { gesture: 'ponder', source: 'auto', x: Math.random() < .5 ? -1 : 1, duration_ms: 760 }), 620);
    performer.after(() => sendShell('gesture', { gesture: 'eager', source: 'auto', duration_ms: 700 }), 480);
  }
  // The working face stays up long enough to read as a beat, even when the tool answers at once.
  staged(() => { map.set(id, value); updateFace(); }, 700);
}
function endWork(map, id) { staged(() => { map.delete(id); updateFace(); }); }

function resetPerformance() {
  clearTimeout(textSettle); textActing = false; performer.reset(); works.clear(); afterSpeech.length = 0; sendShell('speech-reset');
}

function resetTransmission(name) {
  const channel = transmissions[name]; channel.epoch++; channel.pending = 0; channel.task = Promise.resolve();
}
function sendChunk(name, bytes) {
  const channel = transmissions[name], epoch = channel.epoch;
  if (channel.pending >= 36) return;
  channel.pending++;
  channel.task = channel.task.then(() => {
    if (epoch !== channel.epoch) return;
    return fetch(`/api/audio?client=${client}&target=${name}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes })
      .then((response) => { if (!response.ok) throw new Error('The audio stream closed.'); });
  }).catch((error) => { if (epoch === channel.epoch) note(error.message, true); })
    .finally(() => { if (epoch === channel.epoch) channel.pending--; });
}

let lastMicMotion = 0;
function onMic(bytes) {
  if (muted || !state.settings) return;
  const power = rms(bytes);
  const now = performance.now();
  if (state.settings.popGate && capture && now - capture.at < 200 && power > .48) return;
  if (baseMode === 'listening' && now - lastMicMotion > 59) {
    lastMicMotion = now;
    const gate = state.settings.vad;
    sendShell('mic-level', { level: clamp((power - gate) / (gate * 5), 0, 1) });
  }
  if (offline && !capture && !handsFree) sendChunk('wake', bytes);
  if (handsFree) { if (readyNative) sendChunk('realtime', bytes); return; }
  if (!capture || capture.browser) return;
  if (capture.native && readyNative) sendChunk('realtime', bytes);
  else if (capture.chunks.length < 430) capture.chunks.push(bytes);
  const counts = now >= chimeUntil;
  if (counts && !capture.followUp) voiceLevel(capture, power, state.settings.vad);
  if (heard(capture, power, now, capture.followUp ? nearGate(state.settings.vad, lastVoice) : state.settings.vad, counts)) {
    log(`Listening · stopped${capture.followUp ? ' (follow-up)' : ''}: ${capture.why} · ${((now - capture.at) / 1000).toFixed(1)} s in all · loudest ${(capture.peak || 0).toFixed(4)}, gate ${state.settings.vad}, quietest ${(capture.floor || 0).toFixed(4)}`); void finishCapture();
  }
  else if (!capture.native) hearEarly(capture, now);
}

// After a short quiet, what was said so far is written down already (EARLY_MS, endpoint.mjs). Nothing said after it:
// the turn uses those words without waiting for them, and a request that sounds finished ends listening right there.
// More said: it is written down again at the next quiet. One at a time, so the home server is not asked twice at once.
function joined(chunks) {
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0; for (const chunk of chunks) { bytes.set(new Uint8Array(chunk), offset); offset += chunk.byteLength; }
  return bytes;
}
/** The second wake word can ask the other assistant (lib/wake-words.mjs); the turn is told so in submit(). */
function secondAssistant() {
  const second = wokenBy.index === 1 ? state.settings?.wakeWords?.second : 'same';
  return second && second !== 'same' ? { assistant: second } : {};
}
function hearEarly(recording, now, queued = false) {
  if (!recording.spoke || recording.early === false || recording.hearing || now - recording.lastSpeech < EARLY_MS) return;
  if (recording.early?.lastSpeech === recording.lastSpeech) return;
  const lastSpeech = recording.lastSpeech, id = uuid();
  recording.hearing = true; recording.hearingFor = lastSpeech;
  // A queued pause gets the same transcription budget as the first one.
  recording.waitMs = queued ? Math.min(HOLD_MS, now - lastSpeech + TRANSCRIBE_MS - EARLY_MS) : TRANSCRIBE_MS;
  api('hear', { id, audio: base64(joined(recording.chunks)), ...secondAssistant() })
    .then((result) => {
      recording.hearing = false;
      if (result.skip || result.error) { recording.early = false; return; }
      if (capture !== recording) return;
      if (recording.lastSpeech !== lastSpeech) return hearEarly(recording, performance.now(), true);
      recording.early = { id, lastSpeech };
      // Finished: stop now. Clearly unfinished ("set a timer for…"): wait longer for the rest of this pause.
      // Can't tell: the usual wait, which may already be over while the words were being written down.
      const verdict = endOf(result.text);
      if (verdict === 'more') recording.holdMs = holdFor(result.text);
      log(`Listening · early words "${String(result.text || '').trim().slice(0, 160)}" after ${Math.round(performance.now() - lastSpeech)} ms of quiet: ${verdict === 'done' ? 'sounds finished, stopping' : verdict === 'more' ? `unfinished, allowing ${recording.holdMs / 1000} s total quiet` : 'can\'t tell, usual wait'}`);
      if (verdict === 'done') void finishCapture();
      else if (verdict === 'more') recording.hold = lastSpeech;
      else if (performance.now() - lastSpeech > recording.pause) void finishCapture();
    }, () => { recording.hearing = false; recording.early = false; });
}

function bubble(side, initial = '') {
  $('welcome').hidden = true;
  const block = document.createElement('div'), name = document.createElement('small'), text = document.createElement('span');
  block.className = `bubble ${side}`; name.textContent = side === 'user' ? 'You' : 'Axel'; text.textContent = initial;
  block.append(name, text); $('conversation').append(block);
  while ($('conversation').children.length > 42) $('conversation').children[1].remove();
  scrollTalk(); return text;
}
const conversation = $('conversation'), jumpLatest = $('jump-latest');
let followConversation = true, scrollFrame = 0;
conversation.addEventListener('scroll', () => {
  followConversation = conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight <= 32;
  jumpLatest.hidden = followConversation;
}, { passive: true });
function scrollTalk(force = false) {
  if (force) { followConversation = true; jumpLatest.hidden = true; }
  if (scrollFrame || !followConversation) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    if (followConversation) conversation.scrollTop = conversation.scrollHeight;
  });
}
jumpLatest.onclick = () => { scrollTalk(true); conversation.focus({ preventScroll: true }); };

function interrupt(send = true, preserveCapture = false) {
  requestEpoch++; resetPerformance();
  const playedMs = audio.heardMs();
  searches.clear(); audio.interrupt(); currentTurn = ''; reply = null; nativeUser = null; listenAgain = false;
  if (!preserveCapture) discardCapture();
  setMode('idle');
  if (send && online) return api('interrupt', { playedMs }).catch((error) => log(error.message));
}

async function submit(input) {
  if (!online) { note('Waiting for the local simulator connection.', true); return; }
  // Cut off mid-reply, the eyes blink as they stop, like someone interrupted, unless what you said gets its own reaction.
  const cutOff = Boolean(played || audio.pending || performer.playing);
  const interrupted = interrupt(true, true);
  const queued = requestEpoch;
  await interrupted;
  if (queued !== requestEpoch) return;
  note(''); useStandardFace(); powerAfterReply = ''; // a new request: an earlier "Bye!" cut off powers nothing off
  const turn = uuid(); currentTurn = turn; screen.newTurn(turn); reply = null; performer.reset(); works.clear(); setMode(input.audio ? 'listening' : 'thinking');
  if (!(input.text && firstImpression(input.text)) && cutOff) sendShell('gesture', { gesture: 'blink', source: 'auto' });
  react(input.text);
  // The Spot's system voice is Android's text-to-speech engine; LineageOS has none, so Gemini speaks instead.
  const voice = spot && state.settings?.tts.service === 'browser' && !native('ttsReady') && state.settings?.providers?.gemini?.hasKey ? 'gemini' : undefined;
  // The volume goes along, so "turn it up" starts from where it is (lib/device.mjs).
  const second = wokenBy.index === 1 ? state.settings?.wakeWords?.second : 'same';
  wokenBy = { word: '', index: 0 };
  try { await api('turn', { ...input, turn, speak: !remote, voice, volume: Number($('volume').value), ...(second && second !== 'same' ? { assistant: second } : {}) }); }
  catch (error) { if (currentTurn === turn) { currentTurn = ''; note(error.message, true); setMode('idle'); } }
}

// The face reacts to what you said the moment it arrives (see firstImpression), before any reply.
function react(text) {
  const reaction = text && baseMode !== 'muted' ? firstImpression(text) : null;
  if (reaction) sendShell('gesture', { ...reaction, source: 'auto' });
}

function buttonSpeech(active) {
  $('push').setAttribute('aria-pressed', String(active));
  $('push').textContent = active ? 'Finish speaking' : 'Push to talk';
  updateFace();
}

function discardCapture() {
  capture = null;
  if (recognition) { const recognizer = recognition; recognition = null; try { recognizer.abort(); } catch {} }
  if (!offline && !handsFree) audio.stopMic();
  buttonSpeech(false);
}

async function openNative(continuous = false) {
  if (readyNative) return;
  nativeOpening ??= api('realtime/start', { handsFree: continuous }).then(() => { readyNative = true; });
  try { await nativeOpening; } finally { nativeOpening = null; }
}

// followUp: seconds to wait for speech after a reply (the follow-up window); nothing said, it ends quietly.
async function startCapture(automatic = false, followUp = 0) {
  if (!online || !state.settings || capture || micState) return;
  if (muted) { note('Unmute the microphone first.', true); return; }
  if (handsFree) { void interrupt(true, true); return; }
  const settings = state.settings;
  const native = settings.mode === 'realtime';
  // The Spot's WebView defines webkitSpeechRecognition but it never hears anything, so the Spot records audio and the
  // brain transcribes it (with Gemini when "Browser speech" is selected).
  const BrowserRecognition = spot ? null : window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!native && settings.stt.service === 'browser' && !BrowserRecognition && !settings.providers?.gemini?.hasKey) {
    note(spot ? 'Listening needs a Gemini key: add it in Connections from your phone.'
      : 'Browser speech is unavailable here. Select a speech service in Voice, or use Chrome or Edge.', true); return;
  }
  // On the Spot, listening ends after 1.8 s of quiet when the words can't tell (1.3 s cut people off mid-thought, Dec 15);
  // a whole request ends sooner, as soon as its words are back (endpoint.mjs, endOf).
  const recording = { native, auto: automatic, pause: spot ? 1800 : 720, chunks: [], at: performance.now(), spoke: false, browser: !native && settings.stt.service === 'browser' && Boolean(BrowserRecognition),
    followUp: followUp > 0, noSpeech: followUp > 0 ? followUp * 1000 : 0 };
  capture = recording;
  useStandardFace(); buttonSpeech(true); setMode('listening'); note('');
  try {
    await interrupt(true, true);
    if (capture !== recording) return;
    if (recording.browser) {
      const recognizer = new BrowserRecognition(); recognition = recognizer;
      recognizer.lang = settings.language || navigator.language;
      recognizer.continuous = false; recognizer.interimResults = false;
      recognizer.onresult = (event) => {
        if (recognition !== recognizer) return;
        const transcript = Array.from(event.results).filter((result) => result.isFinal).map((result) => result[0].transcript).join(' ');
        if (!transcript.trim()) return;
        recognition = null; discardCapture(); void submit({ text: transcript });
      };
      recognizer.onerror = (event) => { if (recognition === recognizer) { discardCapture(); setMode('idle'); note(`Browser speech · ${event.error}. You can select another recognizer in Voice.`, true); } };
      recognizer.onend = () => { if (recognition === recognizer) { discardCapture(); setMode('idle'); } };
      recognizer.start(); return;
    }
    const opening = native ? openNative() : null;
    if (opening) opening.catch(() => {});
    await audio.startMic();
    if (capture !== recording) return;
    recording.at = performance.now();
    if (opening) {
      await opening;
      if (capture === recording) { for (const chunk of recording.chunks) sendChunk('realtime', chunk); recording.chunks = []; }
    }
  } catch (error) { if (capture === recording) { discardCapture(); setMode('idle'); note(error.message, true); } }
}

async function finishCapture() {
  const recording = capture;
  if (!recording) return;
  if (recording.browser) { try { recognition?.stop(); } catch {} return; }
  capture = null;
  if (!offline && !handsFree) audio.stopMic();
  buttonSpeech(false);
  audio.done();
  // Someone asked something: their loudness sets the follow-up window's bar. A follow-up keeps the bar it passed.
  if (!recording.followUp && recording.voiceCount >= 4) lastVoice = recording.voiceSum / recording.voiceCount;
  setMode('thinking');
  try {
    if (recording.native) {
      await openNative(); for (const chunk of recording.chunks) sendChunk('realtime', chunk);
      recording.chunks = []; await transmissions.realtime.task;
      await api('realtime/commit', {});
      if (!recording.spoke) { setMode('idle'); note('No speech detected. You can lower the activity threshold in Voice.'); }
      return;
    }
    // The follow-up window passed with nothing said: back to waiting for the wake word, no error.
    if (recording.followUp && !recording.spoke) { setMode('idle'); return; }
    // A wake the check turned away asks nothing (heardWakePhrase); a slow check lets it through after 3.5 s.
    if (recording.wakeCheck && !(await Promise.race([recording.wakeCheck, new Promise((done) => setTimeout(done, 3500, true))]))) { setMode('idle'); return; }
    if (!recording.chunks.length) throw new Error('No microphone audio was captured.');
    const early = recording.early && recording.early.lastSpeech === recording.lastSpeech ? { early: recording.early.id } : {};
    await submit({ audio: base64(joined(recording.chunks)), ...early, ...(recording.followUp ? { followUp: true } : {}) });
  } catch (error) { note(error.message, true); setMode('idle'); }
}

async function toggleWake() {
  if (offline) {
    offline = false; resetTransmission('wake'); await api('wake/stop', {});
    if (!capture && !handsFree) audio.stopMic(); syncVoiceButtons(); updateFace(); return;
  }
  if (muted) throw new Error('Unmute the microphone first.');
  if (handsFree) throw new Error('Stop realtime listening before enabling offline wake.');
  await audio.startMic();
  try { await api('wake/start', {}); note('Loading the local Vosk model…', false, 'voice-result'); }
  catch (error) { if (!capture) audio.stopMic(); throw error; }
}

async function toggleHandsFree() {
  if (handsFree) {
    handsFree = false; readyNative = false; resetTransmission('realtime');
    audio.stopMic(); await api('realtime/stop', {}); void interrupt(false); syncVoiceButtons(); return;
  }
  if (muted || offline) throw new Error('Realtime listening needs an unmuted microphone and offline wake turned off.');
  if (state.settings.mode !== 'realtime') throw new Error('Select Native realtime audio in Connections.');
  if (readyNative) { await api('realtime/stop', {}); readyNative = false; }
  handsFree = true; note('Connecting realtime audio…', false, 'voice-result');
  try { await Promise.all([openNative(true), audio.startMic()]); syncVoiceButtons(); note('Realtime mic is on.', false, 'voice-result'); }
  catch (error) { handsFree = false; readyNative = false; audio.stopMic(); void api('realtime/stop', {}).catch(() => {}); throw error; }
}

function syncVoiceButtons() {
  $('wake').setAttribute('aria-pressed', String(offline)); $('handsfree').setAttribute('aria-pressed', String(handsFree));
  $('wake').textContent = offline ? 'Turn off offline wake' : 'Enable offline wake';
  $('handsfree').textContent = handsFree ? 'Stop realtime listening' : 'Start realtime listening';
}

function stopAllVoice() {
  offline = false; handsFree = false; readyNative = false;
  resetTransmission('wake'); resetTransmission('realtime'); discardCapture(); audio.stopMic(); syncVoiceButtons();
  resetPerformance(); searches.clear(); audio.interrupt(); currentTurn = ''; setMode('idle');
  if (online) { void api('wake/stop', {}).catch(() => {}); void api('realtime/stop', {}).catch(() => {}); }
}

function toggleMute() {
  // In microphone mode the mute button mutes what the computer hears.
  if (micState) { micState.muted = !micState.muted; native('micMute', micState.muted); updateFace(); return; }
  muted = !muted;
  if (!remote) audio.muteSound(muted);
  if (muted) { void interrupt(); stopAllVoice(); }
  $('mute').setAttribute('aria-pressed', String(muted)); $('mute').setAttribute('aria-label', muted ? 'Unmute microphone' : 'Mute microphone');
  $('mute').title = muted ? 'Unmute microphone' : 'Mute microphone'; $('mute').firstElementChild.src = `/assets/${muted ? 'mute' : 'unmute'}.svg`;
  if (quickOpen) syncControls();
  useStandardFace();
}

function setVolume(value) {
  value = clamp(Number(value), 0, 100); $('volume').value = value; $('volume-value').value = `${value}%`;
  // On the Spot the hardware volume does the attenuation, so the page plays at full level.
  audio.setVolume(spot ? 1 : value / 100); videoScreen?.setVolume(spot ? 1 : value / 100); localStorage.setItem('jaxels-volume', value);
}

// Asked by voice (lib/device.mjs): the volume changes at once, so its "Volume 6." is heard at the new level. Turning
// off or restarting waits for the turn's end and then until "Bye!" has been heard (powerAfterReply, in 'done').
// Only the Spot itself does it; the PC simulator says so instead.
let powerAfterReply = '';
function deviceRequest({ volume, power: action, bedtime: when, update, bluetooth }) {
  if (bluetooth) bluetoothRequest(bluetooth);
  if (update === 'check' && spot) { native('checkForUpdates'); log('Update check from Home Assistant'); }
  if (Number.isFinite(volume)) { changeVolume(volume); if (spot) native('setVolume', Number($('volume').value)); }
  if (when === 'night') bedtime?.goodnight(); else if (when === 'morning') bedtime?.goodMorning();
  if (action === 'off' || action === 'restart') powerAfterReply = action;
}
// The Spot as a Bluetooth speaker (BtSpeaker.java; the flash zip switches it on): pairing for two minutes, or letting
// the phone go. What the phone plays shows on the player (music.bluetooth); its sound plays in Android's Bluetooth app.
const PAIR_SECONDS = 120;
function bluetoothRequest(what) {
  if (typeof window.JaxelsSpot?.btPair !== 'function') { note('Bluetooth pairing works on the Spot.'); return; }
  const now = JSON.parse(native('btState') || '{}');
  if (!now.available) { audio.enqueue({ text: 'Bluetooth needs the newest flash zip first.' }); return; }
  if (what === 'pair') native('btPair', PAIR_SECONDS);
  else { native('btPair', 0); native('btDisconnect'); }
}
onSpot('bluetooth', ({ event, device = '', connected = '', playing = {}, pairing = 0 }) => {
  if (event === 'pairing') note(pairing > 0 ? `Pairing: pick ${JSON.parse(native('btState') || '{}').name || 'Axel'} in your phone's Bluetooth settings.` : '');
  else if (event === 'connected') { note(''); audio.enqueue({ text: `Connected to ${device || 'your phone'}.` }); }
  if (event === 'disconnected' || !connected) { music.bluetooth({ action: 'stop' }); return; }
  if (!playing.title) return;
  music.bluetooth({ action: 'play', playing: Boolean(playing.playing), position: Number(playing.position) || 0,
    track: { id: `bt:${playing.title}|${playing.artist || ''}`, title: playing.title, artist: playing.artist || connected, album: playing.album || '',
      seconds: Math.round((Number(playing.duration) || 0) / 1000) } });
});

function powerWhenQuiet(action) {
  const until = performance.now() + 15000;
  const go = () => {
    if ((played || audio.pending) && performance.now() < until) { setTimeout(go, 200); return; }
    if (typeof window.JaxelsSpot?.power === 'function') native('power', action);
    else note(action === 'off' ? 'On the Spot, Axel would shut down now.' : 'On the Spot, Axel would restart now.');
  };
  setTimeout(go, 300);
}

// The brain asks the Spot's own page for what only the launcher can do (server.mjs askSpot): the Wi-Fi picker on the
// settings page (WifiPicker.java). The answer goes straight back; nothing of it is shown or logged here.
function answerSpot({ id, kind, ssid, password }) {
  const calls = { 'wifi-list': ['wifiNetworks'], 'wifi-join': ['wifiJoin', ssid, password || ''], 'wifi-forget': ['wifiForget', ssid] };
  const [method, ...args] = calls[kind] || [];
  let result = null, error = '';
  if (!method) error = 'Unknown request.';
  else if (typeof window.JaxelsSpot?.[method] !== 'function') error = 'This Axel app on the Spot is too old for the Wi-Fi list: update it.';
  else {
    try { result = JSON.parse(native(method, ...args) || '{}'); error = result.error || ''; }
    catch (problem) { error = problem.message; }
  }
  void api('spot-answer', { id, result, error }).catch(() => {});
}

// An alarm or timer rings until stopped (public/ring.mjs, ringer); a reminder chimes once and is said.
let ringVolumeBefore = null;
/** Your own short sounds, decoded ahead in the speaker's page (audio.useSound). */
function loadOwnSounds() {
  if (remote) return;
  for (const kind of ['wake', 'volume', 'done', 'announce']) void audio.useSound(kind, state.sounds?.includes(kind) ? `/api/alarm-sound?kind=${kind}&v=${Date.now()}` : null);
}
/** Your own sound for a kind of alarm: its own, else the alarm's, else none (the built-in tone). */
function soundFor(kind) {
  const saved = state.sounds || (state.hasAlarmSound ? ['alarm'] : []);
  const pick = saved.includes(kind) ? kind : saved.includes('alarm') ? 'alarm' : '';
  return pick ? `/api/alarm-sound?kind=${pick}` : null;
}
function alarmOn() { return Boolean(alarmTimer || ringer?.ringing); }
function playAlarm(alarm) {
  useStandardFace(); note(`${alarm.kind} · ${alarm.label}`); log(`${alarm.kind} fired · ${alarm.label}`);
  if (alarm.kind !== 'reminder' && ringer) { wake(); ringer.ring(alarm); updateFace(true); void companion.refreshRecords(); return; }
  clearTimeout(alarmTimer); alarmTimer = setTimeout(() => { alarmTimer = null; updateFace(true); }, 3000);
  const source = soundFor('reminder');
  const sound = source ? fetch(source).then(async (response) => {
    if (!response.ok) throw new Error('Custom alarm sound is unavailable.');
    await audio.playBlob(await response.blob());
  }).catch(() => audio.tone()) : audio.tone();
  void sound.catch((error) => note(error.message, true));
  if (alarm.kind === 'reminder') audio.enqueue({ text: alarm.label });
  void companion.refreshRecords();
}

async function useCamera(accept) {
  const request = camera; camera = null;
  if ($('camera-dialog').open) $('camera-dialog').close();
  if (!request) return;
  if (!accept) { await api('camera', { id: request.id, decline: true }); return; }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    const video = document.createElement('video'); video.muted = true; video.srcObject = stream;
    await video.play();
    if (!video.videoWidth) await Promise.race([new Promise((resolve) => video.addEventListener('loadeddata', resolve, { once: true })), new Promise((_, reject) => setTimeout(() => reject(new Error('Camera frame timed out.')), 5000))]);
    const frame = document.createElement('canvas'); frame.width = 640; frame.height = Math.round(video.videoHeight * 640 / video.videoWidth);
    frame.getContext('2d').drawImage(video, 0, 0, frame.width, frame.height);
    stream.getTracks().forEach((track) => track.stop());
    await api('camera', { id: request.id, mime: 'image/jpeg', data: frame.toDataURL('image/jpeg', .72).split(',')[1] });
  } catch (error) { await api('camera', { id: request.id, decline: true }).catch(() => {}); note(error.message, true); }
  finally { stream?.getTracks().forEach((track) => track.stop()); }
}

const companion = installCompanion({ state, api, note, log, audio, onExpression: displayExpression, stopVoice: stopAllVoice,
  toggleWake, toggleHandsFree, onTimer: showScheduledTimer });

function receive(event) {
  const data = JSON.parse(event.data);
  if (data.turn && data.turn !== currentTurn) return;
  switch (data.type) {
    case 'connected': online = true; $('connection').dataset.online = 'true'; $('connection').lastElementChild.textContent = 'Local server online'; break;
    case 'delta': if (!reply) reply = bubble('assistant'); reply.textContent += data.text; textPerformance(data.text, data); scrollTalk(); break;
    case 'transcript':
      if (data.partial) { nativeUser ??= bubble('user'); nativeUser.textContent += data.text; scrollTalk(); }
      else { bubble('user', data.text); if (!performer.started && !played) react(data.text); }
      break;
    case 'expression': case 'gesture':
      // Cues belong to their words. Other face events keep their place behind any words still playing.
      // A system visual such as the weather's sun holds the stage briefly before the words move on.
      if (data.cue) performer.cue(data); else staged(() => applyFaceEvent(data), data.action && data.action !== 'idle' ? 1500 : 0);
      break;
    case 'working':
      if (data.active) beginWork(works, data.id, data.kind); else endWork(works, data.id);
      break;
    case 'audio': case 'speak': {
      if (remote) break; // A paired phone shows the words; only the Spot speaks.
      const sentence = voicedSentence(data.text || ''), play = () => audio.enqueue({ ...data, text: sentence.clean, onStart: sentence.start, onProgress: sentence.progress });
      // Speech that arrives while the loading face or a visual is waiting its turn plays after it, not over it.
      if (afterSpeech.length || (performer.busy && !performer.playing)) staged(play, 0, true); else play();
      break;
    }
    case 'pcm': if (!remote) audio.sendPcm(data.data, data.rate); break;
    case 'state': setMode(data.state); break;
    case 'browse':
      if (data.active) beginWork(searches, data.id, data.provider); else endWork(searches, data.id);
      break;
    case 'search_result': staged(() => { showSearchResult(bubble('assistant', data.answer), data); textPerformance(data.answer, data); scrollTalk(); }); break;
    case 'done': {
      // Woken, then nothing said: a false wake (falseWake).
      if (data.quiet && wokeAt && Date.now() - wokeAt < 20_000) { wokeAt = 0; falseWake('nothing was said'); } else if (!data.quiet) wokeAt = 0;
      const asked = /\?["'”’)]*\s*$/.test(reply?.textContent || '');
      performer.finish(); staged(() => { searches.clear(); works.clear(); updateFace(); });
      // Once the last word is heard, the eyes hand the turn over: eye contact, held longer with a tilt after a question.
      if (reply) staged(() => sendShell('attend', { kind: asked ? 'question' : 'yield', ms: asked ? 4800 : 1800 }));
      currentTurn = ''; reply = null; nativeUser = null; setMode('idle');
      staged(() => screen.replyDone()); // after the last word is heard
      if (powerAfterReply) { powerWhenQuiet(powerAfterReply); powerAfterReply = ''; listenAgain = false; break; }
      // jaxels asked something it needs at once ("Which song?"): once it has said it, it listens for the answer.
      // Otherwise, after a reply, the Spot keeps listening a few seconds for a follow-up (settings, followUp), without
      // the wake word: it starts once the last word has been heard, so it never hears itself. Not while music plays:
      // listening turns it down, and after every answer that would get in the way of the song.
      const musicOn = Boolean(music?.track && music.element && !music.element.paused);
      const followUp = !listenAgain && data.followUp && spot && !remote && !musicOn ? Math.min(15, Number(state.settings?.followUp) || 0) : 0;
      if (listenAgain || followUp > 0) {
        listenAgain = false;
        const until = performance.now() + 60000; // a long answer is still being said after the turn is done
        const again = () => {
          if (capture || muted || currentTurn || micState || alarmOn()) return;
          if (played || audio.pending || performer.busy) { if (performance.now() < until) setTimeout(again, 200); return; }
          void startCapture(true, followUp);
        };
        setTimeout(again, 300);
      }
      break;
    }
    case 'listen-again': listenAgain = !remote; break;
    case 'device': if (!remote) deviceRequest(data); break;
    case 'screen': if (!remote) screen.steps(data); break;
    case 'sleep': if (!remote && sleepSounds) { if (data.stop) sleepSounds.stop(); else void sleepSounds.play([data.kind, data.also].filter(Boolean), data.minutes * 60_000); } break;
    case 'monitor': monitorListeners(Number(data.listeners) || 0); break;
    case 'sounds': state.sounds = data.sounds || []; state.hasAlarmSound = state.sounds.includes('alarm'); loadOwnSounds(); break;
    case 'photos': if (!remote) { photosAsked = data.show === true; if (!photosAsked) photoFrame?.hide(); lastInteraction = performance.now(); updateFace(true); } break;
    case 'glance': if (!remote) { if (data.kind) void glance?.open(data.kind, { list: data.list, view: data.view, place: data.place, town: data.town, ask: data.ask }); else glance?.close(); } break;
    // Home Assistant's Announce (lib/ha-mqtt.mjs): the chime, then the words in jaxels' voice.
    // From the ESPHome device (lib/esphome.mjs) it may come as Home Assistant's own recording (data), and the brain is
    // told once it has been heard (id), which Home Assistant waits for.
    case 'announce': if (!remote && (data.text || data.data)) {
      wake(); bedtime?.tick(); void audio.announceSound().catch(() => {});
      const heard = data.id ? (offset) => { if (offset === Infinity) void api('announced', { id: data.id }).catch(() => {}); } : undefined;
      audio.enqueue({ text: String(data.text || '').slice(0, 200), ...(data.data ? { data: data.data, mime: data.mime || 'audio/mpeg' } : {}), onProgress: heard });
      if (data.text) note(`Announcement · ${data.text}`);
      log('Announcement from Home Assistant');
    } break;
    case 'error': powerAfterReply = ''; resetPerformance(); searches.clear(); currentTurn = ''; note(data.message, true); log(data.message); setMode('idle');
      if (baseMode !== 'muted') sendShell('gesture', { gesture: 'droop', strength: .5, duration_ms: 1200, source: 'auto' });
      if (data.title && spot && !remote) sendShell('notice', { text: data.title, subtitle: data.hint, ms: 6000 });
      break;
    case 'log': log(data.text); break;
    case 'internet': state.internet = data; companion.showInternet(data); break;
    case 'spot-ask': if (spot) answerSpot(data); break;
    case 'settings':
      if (data.player && state.settings) { state.settings.player = data.player; playerView?.style(data.player); }
      if (typeof data.wakeNeedsHey === 'boolean' && state.settings) { state.settings.wakeNeedsHey = data.wakeNeedsHey; syncWake(); }
      if (data.bedtime && state.settings) { state.settings.bedtime = data.bedtime; bedtime?.tick(); }
      if (data.wakeSensitivity && state.settings) { state.settings.wakeSensitivity = data.wakeSensitivity; syncWake(); }
      if (typeof data.language === 'string' && state.settings) { state.settings.language = data.language; localize(data.language, $('face').closest('section')); }
      if (data.wakeWords && state.settings) { state.settings.wakeWords = data.wakeWords; syncWake(); }
      if (data.photos && state.settings) { state.settings.photos = data.photos; updateFace(true); }
      if (data.look && state.settings) { state.settings.look = data.look; applyLook(); }
      if (typeof data.soundPack === 'string') audio.pack = data.soundPack;
      if (data.voiceLevel) audio.setVoice(data.voiceLevel);
      break;
    case 'voice_error':
      note(data.message, true);
      if (spot && !remote) sendShell('notice', { text: data.title, subtitle: data.hint, ms: 6000 });
      break;
    case 'metric': log(`${data.label} · ${data.ms} ms`); break;
    case 'interrupt':
      if (data.requestTruncate) void interrupt(true, true); else void interrupt(false, true);
      break;
    case 'wake_status':
      offline = data.enabled; syncVoiceButtons(); updateFace();
      if (offline) note(`Listening locally for “${state.settings.wakePhrase}”.`, false, 'voice-result');
      else if (!handsFree && !capture) audio.stopMic();
      break;
    case 'wake':
      if (offline && !capture && !muted && performance.now() > wakeCooldown) {
        wakeCooldown = performance.now() + 1500; heardWakePhrase();
      }
      break;
    case 'spotify': if (!remote) music.spotify(data); break;
    case 'airplay': if (!remote) music.airplay(data); break;
    case 'snapcast': if (!remote) music.snapcastEvent(data); break;
    case 'ring': ringer?.stop(data.stop || 'stopped'); break;
    case 'call': if (!remote) callScreen?.show(data); break;
    case 'dashboard':
      if (remote || !$('dashboard')) break;
      if (data.show) { $('dashboard-frame').src = data.url; $('dashboard').hidden = false; photoFrame?.hide(); }
      else { $('dashboard').hidden = true; $('dashboard-frame').src = 'about:blank'; }
      updateFace(true);
      break;
    case 'call-sound': if (!remote && data.pcm) audio.sendPcm(data.pcm, 16000); break;
    case 'video':
      if (remote || !videoScreen) break;
      if (data.action === 'play') { music.command({ action: 'stop' }); photoFrame?.hide(); glance?.close?.(); void videoScreen.play(data).then(() => updateFace(true)); }
      else videoScreen.command(data);
      break;
    case 'music':
      if (remote) break;
      if (data.action === 'lyrics' || data.action === 'cover') playerView?.lyrics(data.action === 'lyrics');
      // While a video plays, pause, resume, seek and stop are for it.
      else if (data.action !== 'play' && videoScreen?.command(data)) break;
      // Doom: "stop" or "pause" quits it.
      else if (doom?.on && (data.action === 'stop' || data.action === 'pause')) doom.stop(`music ${data.action}`);
      else { if (data.action === 'play') videoScreen?.close('music'); music.command(data); }
      break;
    case 'doom': if (!remote) { videoScreen?.close('music'); doom ??= createDoom({ element: $('doom'), music, log }); doom.start(); } break;
    case 'alarm': if (micState) endMic(); if (remote) { log(`${data.alarm.kind} fired · ${data.alarm.label}`); void companion.refreshRecords(); } else playAlarm(data.alarm); break;
    case 'alarms_changed': if (glance?.kind === 'alarms' && !glance.editing) void glance.open('alarms'); // falls through
    case 'memory_changed': void companion.refreshRecords(); break;
    case 'mic_mode': askedMicMode(data); break;
    case 'camera':
      if (privateCamera) { void api('camera', { id: data.id, decline: true }).catch(() => {}); break; }
      camera = data; $('camera-question').textContent = data.question;
      if (!$('camera-dialog').open) $('camera-dialog').showModal();
      break;
  }
}

let quickTimer;
function quickIdle() { clearTimeout(quickTimer); if (quickOpen) quickTimer = setTimeout(() => openQuick(false), 20000); }
function openQuick(open) {
  quickOpen = open; quickIdle();
  $('quick-menu').setAttribute('aria-expanded', String(open));
  if (open) {
    syncControls();
    radial.classList.toggle('bare', !shellReady);
    radial.hidden = false;
    radial.inert = false;
    radial.querySelector('button').focus({ preventScroll: true });
  } else {
    $('quick-menu').focus({ preventScroll: true });
    radial.inert = true;
    if (!shellReady) radial.hidden = true;
  }
  if (!shellReady) radial.style.setProperty('--menu-progress', open ? 1 : 0);
  sendShell('menu', { open, title: tr('Quick Menu') });
}

// fromLoading: the Spot's launcher starts where Android's boot animation ends, at the loading lights.
// The browser panel: a QR code and address for the Spot's own settings page, with a 6-digit pairing code.
// It stays up for two minutes or until the face is tapped.
async function showBrowserPanel() {
  try {
    const pair = await api('pairing/start', {});
    if (!pair.url) { displayExpression(null, 2400, { action: 'wifi' }); note('Connect the Spot to Wi-Fi first.', true); return; }
    sendShell('qr-code', { matrix: qrMatrix(pair.url), text: `${pair.address}:${pair.port}`, subtitle: `Code ${pair.code.slice(0, 3)} ${pair.code.slice(3)}` });
    displayExpression(null, 120000, { action: 'qr' });
  } catch (error) { note(error.message, true); log(error.message); }
}

// First run: while jaxels is not set up, the Spot offers its settings page by itself (the QR code and pairing code),
// a little after boot and then every few minutes while nobody is using it, until Settings, Assistant is saved.
let setupTimer = 0;
function setupPrompt() {
  clearTimeout(setupTimer);
  if (!spot || remote) return;
  setupTimer = setTimeout(async () => {
    try { const fresh = await api('state'); state.setup = fresh.setup; state.settings = fresh.settings; } catch {}
    if (!state.setup?.needed) return;
    if (['idle', 'night'].includes(baseMode) && !quickOpen && !(music?.track && music.element && !music.element.paused)) {
      note('Scan the code with your phone to set Axel up.');
      void showBrowserPanel();
    }
    setupPrompt();
  }, state.setup?.needed && !setupTimer ? 9000 : 180000);
}

function replayBoot(fromLoading = false) {
  if (startup.matches) { handOff(); return; }
  bootFromLoading = fromLoading === true;
  if (shellReady) sendBoot();
  else bootPending = true;
}

function sendBoot() {
  sendShell('boot', bootFromLoading ? { from: 'loading', phase: Number(native('loadingPhase')) || 0 } : {});
  if (bootFromLoading) handOff();
}

// On the Spot the launcher draws the loading lights until the page's own take over; then it fades its copy out.
let handedOff = false;
function handOff() {
  if (!spot || handedOff) return;
  handedOff = true;
  native('pageReady');
  // A page loaded again while the launcher was still in microphone mode: it ends, so the two agree.
  native('micMode', false, false, 0);
}
if (spot) setTimeout(handOff, 15000);

$('quick-menu').onclick = () => openQuick(!quickOpen);
$('radial').addEventListener('pointerdown', quickIdle);
$('radial').addEventListener('click', (event) => {
  const brain = event.target.closest('[data-brain]')?.dataset.brain;
  if (brain) { void setBrain(brain); return; }
  const action = event.target.closest('[data-quick]')?.dataset.quick;
  // A tap on the empty face around the controls closes the menu.
  if (!action) { if (!event.target.closest('.tile')) openQuick(false); return; }
  if (!['mute', 'night', 'camera'].includes(action)) openQuick(false);
  if (action === 'mute') toggleMute();
  if (action === 'night') { night = !night; useStandardFace(); }
  if (action === 'reboot') replayBoot();
  if (action === 'power') openPower(true);
  if (spot) {
    // On the Spot there is no companion panel: Wi-Fi opens Android's own screen, and settings shows the QR browser panel.
    if (action === 'connections') native('openSettings', 'wifi');
    if (action === 'settings') void showBrowserPanel();
  } else {
    if (action === 'connections') companion.selectTab('connections', true);
    if (action === 'settings') { $('device-adjust').open = true; $('device-adjust').querySelector('summary').focus(); }
  }
  if (action === 'camera') {
    privateCamera = !privateCamera;
    note(privateCamera ? 'Camera access blocked.' : 'Camera requests may be approved one frame at a time.');
  }
  syncControls();
});

// The control center's sliders. Like iOS, a drag moves the level by how far the finger travels (a tap changes nothing);
// the arrow keys step it. Volume is the speaker (the real one on the Spot); brightness is the screen's backlight on the
// Spot and dims the simulated screen on the PC.
let brightness = 100;
function setBrightness(value, save = true) {
  brightness = clamp(Math.round(Number(value)), 5, 100);
  if (save) localStorage.setItem('jaxels-brightness', brightness);
  if (spot) native('setBrightness', brightness);
  else document.querySelector('.bezel').style.setProperty('--screen', String(.25 + .75 * brightness / 100));
}
const sliders = {
  volume: { get: () => Number($('volume').value), set: (value) => { setVolume(value); native('setVolume', Number($('volume').value)); } },
  brightness: { get: () => brightness, set: (value) => setBrightness(value) },
};
function showLevel(element) {
  const value = sliders[element.dataset.slider].get();
  element.style.setProperty('--level', value / 100);
  element.setAttribute('aria-valuenow', String(Math.round(value)));
  element.setAttribute('aria-valuetext', `${Math.round(value)}%`);
  element.classList.toggle('covered', value > 22);
}
// The assistant switch: Cloud (the cloud answers, the home server is not used) or Local (the home server answers).
// An older choice, Auto, shows neither until one is picked. The settings page can change it too, so the menu asks the
// brain for the current choice each time it shows.
function showBrain() {
  const use = state.settings?.homeServer?.use || 'cloud';
  radial.querySelectorAll('[data-brain]').forEach((button) => button.setAttribute('aria-checked', String(button.dataset.brain === use)));
}
async function setBrain(use) {
  if (use === 'local' && !state.settings?.homeServer?.url) { note('Set the home server’s address in Settings first.', true); return; }
  try {
    const { settings } = await api('settings', { homeServer: { use } });
    state.settings = settings; showBrain(); companion.showAssistant();
    note({ local: 'Local: every answer comes from the home server.', cloud: 'Cloud: the cloud answers; the home server is not used.' }[use]);
  } catch (error) { note(error.message, true); }
}
function syncControls() {
  const pressed = { mute: muted, night, camera: privateCamera };
  for (const [name, on] of Object.entries(pressed)) radial.querySelector(`[data-quick=${name}]`).setAttribute('aria-pressed', String(on));
  radial.querySelectorAll('[data-slider]').forEach(showLevel);
  showBrain();
  void api('state').then(({ settings, sounds }) => { if (settings) { state.settings = settings; showBrain(); localize(settings.language, $('face').closest('section')); } state.sounds = sounds || []; loadOwnSounds(); }).catch(() => {});
}
radial.querySelectorAll('[data-slider]').forEach((element) => {
  const slider = sliders[element.dataset.slider];
  let drag = null;
  element.addEventListener('pointerdown', (event) => {
    event.preventDefault(); element.focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, y: event.clientY, start: slider.get(), height: element.getBoundingClientRect().height || 1 };
  });
  element.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    slider.set(clamp(drag.start + (drag.y - event.clientY) / drag.height * 100, 0, 100)); showLevel(element);
  });
  const end = (event) => {
    if (drag?.id !== event.pointerId) return;
    if (element.dataset.slider === 'volume' && slider.get() !== drag.start) boop();
    drag = null;
  };
  element.addEventListener('pointerup', end); element.addEventListener('pointercancel', end);
  element.addEventListener('keydown', (event) => {
    const step = { ArrowUp: 5, ArrowRight: 5, ArrowDown: -5, ArrowLeft: -5, PageUp: 20, PageDown: -20, Home: -100, End: 100 }[event.key];
    if (!step) return;
    event.preventDefault(); slider.set(clamp(slider.get() + step, 0, 100)); showLevel(element);
    if (element.dataset.slider === 'volume') boop();
  });
});
// The menus are laid out in display units: one unit is 1/480 of the round screen, whatever size it is shown at.
const displayUnit = new ResizeObserver((entries) => {
  for (const entry of entries) if (entry.contentRect.width) entry.target.style.setProperty('--u', `${entry.contentRect.width / 480}px`);
});
displayUnit.observe(radial); displayUnit.observe($('power'));
{
  const saved = Number(localStorage.getItem('jaxels-brightness')), system = Number(native('brightness'));
  if (saved > 0) setBrightness(saved, false);
  else if (system > 0) brightness = clamp(system, 5, 100);
}

let pointer, hoverSent = 0;
// A face asleep from inactivity wakes when you come back (the shell plays a sleepy double blink as it opens).
function wake() {
  const dozing = baseMode === 'night' && performance.now() - lastInteraction > 240000;
  lastInteraction = performance.now();
  if (dozing) updateFace();
}
// Hovering over the device: the eyes notice the pointer and follow it for a moment.
function hover(event) {
  if (event.pointerType === 'touch' || event.timeStamp - hoverSent < 50) return;
  wake();
  hoverSent = event.timeStamp;
  const box = canvas.getBoundingClientRect();
  sendShell('attend', { kind: 'pointer', x: (event.clientX - box.left) * 480 / box.width, y: (event.clientY - box.top) * 480 / box.height });
}
canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const box = canvas.getBoundingClientRect();
  const scale = 480 / box.width;
  // Inside the face a touch can pet, talk or pull the menu down. Above it, near the top edge, a touch can only pull the
  // menu down: that is where a finger naturally starts the swipe.
  const edge = Math.hypot(event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2) * scale > 210;
  if (edge && (event.clientY - box.top) * scale > 130) return;
  pointer = { x: event.clientX, y: event.clientY, lastY: event.clientY, at: event.timeStamp, id: event.pointerId, scale, amount: 0, velocity: 0, dragging: false, edge };
  canvas.setPointerCapture(event.pointerId); lastInteraction = performance.now();
  // On the Spot, holding a finger still on the face is push to talk; lifting it finishes.
  if (spot && !edge) {
    const held = pointer;
    held.hold = setTimeout(() => { if (pointer === held && !held.dragging && !muted) { held.talking = true; void startCapture(); } }, 320);
  }
});
canvas.addEventListener('pointermove', (event) => {
  if (!pointer) { hover(event); return; }
  if (pointer.id !== event.pointerId) return;
  const dx = (event.clientX - pointer.x) * pointer.scale, dy = (event.clientY - pointer.y) * pointer.scale;
  const dt = Math.max(8, event.timeStamp - pointer.at) / 1000;
  const speed = (event.clientY - pointer.lastY) * pointer.scale / (180 * dt);
  pointer.velocity = (pointer.velocity + clamp(speed, -8, 8)) / 2;
  pointer.at = event.timeStamp; pointer.lastY = event.clientY;
  if (Math.hypot(dx, dy) > 22) clearTimeout(pointer.hold);
  if (!pointer.talking && (pointer.dragging || (dy > 14 && dy > Math.abs(dx) * 1.18))) {
    pointer.dragging = true;
    pointer.amount = clamp(dy / 180, 0, 1);
    sendShell('menu-drag', { amount: pointer.amount, velocity: pointer.velocity });
  }
});
function releasePointer(event, cancelled = false) {
  if (!pointer || pointer.id !== event.pointerId) return;
  const gesture = pointer; pointer = null;
  clearTimeout(gesture.hold);
  if (gesture.talking) { void finishCapture(); return; }
  if (gesture.dragging) {
    const velocity = event.timeStamp - gesture.at < 85 ? gesture.velocity : 0;
    if (!cancelled && gesture.amount + Math.max(0, velocity) * .11 > .41) openQuick(true);
    else sendShell('menu', { open: false, velocity: cancelled ? 0 : velocity });
    return;
  }
  // A sideways swipe on the face opens the glance screens (public/glance.mjs): weather, rain map, calendar, home.
  const sideways = (event.clientX - gesture.x) * gesture.scale, upDown = (event.clientY - gesture.y) * gesture.scale;
  if (!cancelled && !gesture.edge && Math.abs(sideways) > 70 && Math.abs(sideways) > Math.abs(upDown) * 1.4) { glance?.swipe(sideways < 0 ? 1 : -1); return; }
  if (cancelled || gesture.edge || Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) * gesture.scale > 22) return;
  // On the Spot a tap talks, like the action button on a smart speaker: tap, speak, and it stops listening when you
  // stop talking. Tapping while it listens sends right away; tapping while it talks or thinks stops it.
  // In microphone mode a tap anywhere ends it.
  if (micState) { endMic(); return; }
  if (spot && capture?.auto) { void finishCapture(); return; }
  if (currentTurn || played || searches.size || serviceState === 'thinking') { void interrupt(); return; }
  if (shown?.visual.action === 'qr') { useStandardFace(); return; }
  // The vinyl player (quiet while a song plays) shows or hides its controls on a tap; holding still talks.
  if (playerView?.tap()) return;
  if (spot && !muted && !gesture.talking) { void startCapture(true); return; }
  const box = canvas.getBoundingClientRect();
  displayExpression(null, 950, { action: 'pet', value: [(event.clientX - box.left) * 480 / box.width, (event.clientY - box.top) * 480 / box.height] });
}
canvas.addEventListener('pointerup', releasePointer);
for (const event of ['pointercancel', 'lostpointercapture']) canvas.addEventListener(event, (e) => releasePointer(e, true));
canvas.addEventListener('keydown', (event) => {
  if (event.code === 'Space' && !event.repeat) { event.preventDefault(); void startCapture(); }
  if (event.key === 'ArrowDown') { event.preventDefault(); openQuick(true); }
});
canvas.addEventListener('keyup', (event) => { if (event.code === 'Space') { event.preventDefault(); void finishCapture(); } });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && powerOpen) openPower(false);
  else if (event.key === 'Escape' && quickOpen) openQuick(false);
});

$('push').onclick = () => { void (capture ? finishCapture() : startCapture()); };
$('mute').onclick = toggleMute;
$('interrupt').onclick = () => { clearTimeout(alarmTimer); alarmTimer = null; ringer?.stop('stopped'); updateFace(true); void interrupt(); };
// The boop follows a deliberate volume change (a button press, a slider let go), never a sync from the system.
function boop() { if (!remote) void audio.boop().catch(() => {}); }
function changeVolume(value) {
  setVolume(value);
  if (quickOpen || powerOpen) { syncControls(); return; }
  displayExpression(null, 2250, { action: 'volume', value: Number($('volume').value) });
}
$('lower-volume').onclick = () => { changeVolume(Number($('volume').value) - 8); boop(); };
$('upper-volume').onclick = () => { changeVolume(Number($('volume').value) + 8); boop(); };
$('volume').oninput = () => changeVolume($('volume').value);

// The Spot's own buttons. The launcher changes the real volume and reports the level; the eyes show it.
// The mute button mutes the mics (in software: the Spot has no hardware cut-off on LineageOS). Holding it opens the power menu.
const power = $('power');
let powerOpen = false, powerFade = false, powerTimer;
// The eyes with the music player (player-view.mjs): 'normal' the usual eyes view; 'hidden' behind the player and not
// drawn at all (their frame loop stops); 'over' popped up over the dimmed player, drawn see-through.
let eyesLeaving = 0;
function showEyes(state) {
  if (state !== 'normal') screen.clear(); // the music player takes the screen
  const bezel = shell.parentElement;
  clearTimeout(eyesLeaving);
  if (state === 'over') {
    sendShell('see-through', { on: true }); sendShell('covered', { covered: false });
    bezel.classList.remove('eyes-leaving'); bezel.classList.add('eyes-over');
  } else if (state === 'hidden') {
    if (!bezel.classList.contains('eyes-over')) { sendShell('see-through', { on: true }); sendShell('covered', { covered: true }); return; }
    // The eyes drop away first, then stop.
    bezel.classList.add('eyes-leaving');
    eyesLeaving = setTimeout(() => { bezel.classList.remove('eyes-over', 'eyes-leaving'); sendShell('covered', { covered: true }); }, 220);
  } else {
    bezel.classList.remove('eyes-over', 'eyes-leaving');
    sendShell('see-through', { on: false }); sendShell('covered', { covered: false });
  }
}
// The music player screen (after powerOpen and displayUnit exist: updateFace reads them for it).
if (!remote) {
  playerView = createPlayerView($('player'), music, { api, onEyes: showEyes });
  displayUnit.observe($('player'));
}
function openPower(open) {
  if (open && quickOpen) openQuick(false);
  if (open) { radial.hidden = true; radial.style.setProperty('--menu-progress', 0); }
  powerOpen = open; clearTimeout(powerTimer); power.inert = !open;
  if (open) { power.hidden = false; powerFade = shellReady; power.classList.toggle('bare', !shellReady); }
  // Without the shell's menu motion (it is still loading), the menu simply appears and disappears.
  if (!shellReady) { power.hidden = !open; power.style.setProperty('--menu-progress', open ? 1 : 0); }
  if (open) {
    updateCheck++; power.querySelector('[data-power="update"] span').textContent = 'Check for updates';
    power.querySelector('button').focus({ preventScroll: true }); powerTimer = setTimeout(() => openPower(false), 9000);
  }
  sendShell('menu', { open, title: tr('Power') });
}
// Check for updates asks the launcher's updater to look at GitHub now and shows its answer in the row. A newer release
// downloads and installs by itself, then jaxels restarts on it.
let updateCheck = 0;
function checkForUpdates(row) {
  const label = row.querySelector('span'), started = Date.now(), check = ++updateCheck;
  const show = (text) => { if (check === updateCheck) label.textContent = text; };
  const keepOpen = () => { clearTimeout(powerTimer); powerTimer = setTimeout(() => openPower(false), 9000); };
  show('Checking…'); keepOpen(); native('checkForUpdates');
  const poll = () => {
    if (check !== updateCheck) return;
    let status = {};
    try { status = JSON.parse(native('info') || '{}').update || {}; } catch {}
    const fresh = Number(status.checked) >= started - 1000;
    if (fresh && status.state === 'current') { show(status.latest ? `Up to date · ${status.latest}` : 'Up to date'); keepOpen(); return; }
    if (fresh && status.state === 'error') { show('Update failed'); keepOpen(); return; }
    if (fresh && ['downloading', 'installing'].includes(status.state)) { show(status.latest ? `Installing ${status.latest}…` : 'Installing…'); keepOpen(); }
    if (Date.now() - started > 90_000) { show('No answer · try later'); return; }
    setTimeout(poll, 1500);
  };
  setTimeout(poll, 1500);
}
power.addEventListener('click', (event) => {
  const choice = event.target.closest('[data-power]')?.dataset.power;
  if (!choice) return;
  if (choice === 'update') { checkForUpdates(event.target.closest('[data-power]')); return; }
  openPower(false);
  if (choice !== 'close') native('power', choice);
});
onSpot('volume', ({ value, show = true }) => { if (show) { changeVolume(value); boop(); } else setVolume(value); });
onSpot('key', ({ key }) => {
  wake();
  if (key === 'mute') { if (powerOpen) openPower(false); else toggleMute(); }
});
onSpot('power-menu', () => openPower(!powerOpen));
// Microphone mode's progress in the launcher (PcMic): connecting, on, off or failed, with why.
onSpot('mic', ({ state: phase, reason }) => {
  log(`Microphone mode · ${phase}${reason ? ` (${reason})` : ''}`);
  if (phase === 'connecting' || phase === 'on') {
    if (!micState) micState = { phase, muted: false };
    else if (micState.phase !== 'ending') micState.phase = phase;
    if (phase === 'on' && micState.muted) native('micMute', true);
    updateFace(); return;
  }
  clearTimeout(micEnding);
  micState = null; updateFace();
  const why = phase === 'failed' ? MIC_TROUBLE[reason] || 'Microphone mode stopped.' : reason === 'relay-lost' ? 'The PC stopped taking the microphone.' : '';
  if (why) { note(why, phase === 'failed'); micScreen?.flash(why); } else micScreen?.hide();
});
onSpot('monitor-sound', ({ pcm }) => { if ((monitoring || inCall) && !muted && pcm) void api('monitor/sound', { pcm }).catch(() => {}); });
onSpot('resume', () => { wake(); updateFace(true); bedtime?.touched(); });
onSpot('bedtime', ({ fallback }) => { if (fallback) bedtime?.fellBack(); });

// The look (look.mjs): the eyes' theme goes to the shell, the font to the screens.
function applyLook() {
  const look = state.settings?.look || {};
  sendShell('theme', { tint: THEMES[look.theme]?.tint || null });
  document.documentElement.style.setProperty('--screen-font', FONTS[look.font]?.css || 'system-ui');
}
// A tap on a button of the round screen: the sound pack's tap, if it has one (the jaxels pack has none).
if (!remote) document.addEventListener('pointerdown', (event) => {
  if (event.target.closest?.('button') && !event.target.closest('#settings, .settings, dialog')) void audio.notes('button').catch(() => {});
}, true);
// Calls (public/call.mjs, lib/sip.mjs): while talking, the wake word's microphone feeds the call (as for the monitor).
function callMic(on) {
  if (on === inCall) return;
  inCall = on;
  if (spot) { native('monitor', monitoring || inCall); syncWake(); }
}
const callScreen = !remote && $('call-screen') ? createCallScreen({ element: $('call-screen'), log, setMic: callMic,
  post: (path, input) => api(path, input).catch((error) => log(`Call · ${error.message}`)),
  ring: (dropIn) => void audio.chime().catch(() => {}),
  onChange: (on) => { if (on) { videoScreen?.close('a call'); photoFrame?.hide(); music.command({ action: 'pause' }); } updateFace(true); } }) : null;
// A Home Assistant dashboard (lib/dashboard.mjs): the × closes it.
$('dashboard-close')?.addEventListener('pointerdown', (event) => { event.stopPropagation(); $('dashboard').hidden = true; $('dashboard-frame').src = 'about:blank'; updateFace(true); });
// Video cast to the Spot (public/video.mjs, lib/dlna.mjs).
const videoScreen = !remote && $('video-screen') ? createVideoScreen({ element: $('video-screen'), log, volume: () => audio.volume,
  report: (state) => void api('music/state', state).catch(() => {}), onEnd: () => updateFace(true) }) : null;
// The photo frame (public/photos.mjs, lib/photos.mjs).
let photosAsked = false;
const photosOn = () => state.settings?.photos?.on === true;
const photoFrame = !remote && $('photo-frame') ? createPhotoFrame({ element: $('photo-frame'), fetchJson: (path) => api(path), post: (path, input) => api(path, input), settings: () => state.settings?.photos || {}, log,
  onTap: () => { photosAsked = false; lastInteraction = performance.now(); updateFace(true); } }) : null;
// Glance screens (public/glance.mjs, lib/glance.mjs) over the face.
// The eyes lead them: they move aside or up (style.css, data-glance-eyes) and keep looking where the screen says,
// renewing the look before it fades (the eyes' 'pointer' attention lasts about a second).
let glanceLook = 0;
const glance = !remote && $('glance') ? createGlance({ element: $('glance'), fetchJson: (path) => api(path), post: (path, input) => api(path, input), log,
  onChange: (open) => { lastInteraction = performance.now(); updateFace(true); },
  eyes: (pose, look) => {
    const bezel = shell.parentElement;
    if (pose) bezel.dataset.glanceEyes = pose; else delete bezel.dataset.glanceEyes;
    clearInterval(glanceLook);
    if (!look) return;
    const send = () => sendShell('attend', { kind: 'pointer', x: look.x, y: look.y });
    send(); glanceLook = setInterval(send, 800);
  },
  flick: (direction) => { if (baseMode !== 'muted') sendShell('gesture', { gesture: 'look', x: direction > 0 ? .8 : -.8, y: 0, strength: .7, duration_ms: 700, source: 'auto' }); },
  // "Which town are you in?": said, then the Spot listens for the answer once the words are out (as after a question).
  voice: ({ text, listen }) => {
    if (!text || muted) return;
    audio.enqueue({ text });
    if (!listen) return;
    const until = performance.now() + 30000;
    const again = () => {
      if (capture || muted || currentTurn || micState || alarmOn()) return;
      if (played || audio.pending || performer.busy) { if (performance.now() < until) setTimeout(again, 200); return; }
      void startCapture(true, 8);
    };
    setTimeout(again, 400);
  } }) : null;
// Bedtime (public/bedtime.mjs): only on the Spot (or ?spot), never on a phone's settings page or the PC simulator.
// A tap on the dark screen shows the time, dim, for a few seconds.
// The night clock (public/night-clock.mjs) in the chosen style; its brightness is the chosen step, or with Auto the
// room's light from the Spot's light sensor (off the Spot, a lamp-lit room).
let nightClockTimer = 0;
const nightClock = $('night-clock') ? createNightClock({ element: $('night-clock'), nextAlarm: () => { const left = nextAlarmIn(); return Number.isFinite(left) ? Date.now() + left : null; } }) : null;
function nightStep() {
  const level = state.settings?.bedtime?.level ?? 'auto';
  if (level !== 'auto') return Number(level);
  const lux = typeof window.JaxelsSpot?.roomLight === 'function' ? Number(window.JaxelsSpot.roomLight()) : 40;
  return stepForLux(lux);
}
/** Shows the night clock and returns the backlight it wants (0 to 1). */
function showNight() {
  const { backlight, glow } = levels(nightStep());
  nightClock?.show(state.settings?.bedtime?.clock || 'eyes', glow);
  document.documentElement.style.setProperty('--night-backlight', String(backlight));
  return backlight;
}
function showNightClock(ms) {
  showNight();
  clearTimeout(nightClockTimer); nightClockTimer = setTimeout(hideNightClock, ms);
}
function hideNightClock() { clearTimeout(nightClockTimer); nightClock?.hide(); }
if (!remote) ringer = createRinger({ audio, panel: $('ring'), soundFor, log,
  // An alarm ended with the Stop button or a tap: the morning briefing (lib/morning.mjs), said and with the weather shown.
  onStop(alarm, reason) {
    if (alarm.kind !== 'alarm' || reason !== 'stopped') return;
    setTimeout(() => void api('morning', {}).then(({ text, weather }) => {
      if (!text) return;
      if (weather) void glance?.open('weather');
      audio.enqueue({ text });
    }).catch(() => {}), 900);
  },
  loudFor: (kind) => Number(state.settings?.ring?.[kind]) || 0,
  // A set loudness: the speaker goes there for the ringing (on the Spot, Android's own volume), then back to where it was.
  loud(percent) {
    if (percent) { ringVolumeBefore ??= Number($('volume').value); if (spot) native('setVolume', percent); else audio.setVolume(percent / 100); }
    else if (ringVolumeBefore !== null) { const was = ringVolumeBefore; ringVolumeBefore = null; setVolume(was); if (spot) native('setVolume', was); }
  },
  // The microphone switches to listening for "stop" as soon as it rings (syncWake), and back after.
  onChange: () => { updateFace(true); syncWake(); },
  snooze: (alarm) => void api('alarm/snooze', { label: alarm.label, minutes: 9 }).then(({ reply }) => { if (reply) note(reply); void companion.refreshRecords(); }).catch((error) => note(error.message, true)) });
// Sunrise (bedtime): the ten minutes before an alarm, the dark screen warms up like a sky at dawn.
function nextAlarmIn() {
  const now = Date.now(), next = (state.alarms || []).filter((item) => item.kind === 'alarm' && !item.fired && !item.off && item.due > now).map((item) => item.due).sort((a, b) => a - b)[0];
  return next ? next - now : Infinity;
}
function showSunrise(part) {
  const sky = $('sunrise');
  if (!sky) return;
  if (part === null) { if (!sky.hidden) sky.hidden = true; return; }
  sky.hidden = false; sky.style.setProperty('--rise', String(Math.max(0, Math.min(1, part)).toFixed(3)));
}
if (spot && !remote) {
  bedtime = createBedtime({
    sunrise: { next: nextAlarmIn, show: showSunrise },
    settings: () => state.settings?.bedtime,
    busy: () => !['idle', 'night', 'timer'].includes(baseMode) || quickOpen || powerOpen || menuPulled || Boolean(capture || micState) || screen.kind === 'camera' || Boolean(glance?.kind),
    screen: (mode) => {
      if (typeof window.JaxelsSpot?.screen === 'function') native('screen', mode);
      else { document.documentElement.classList.toggle('bedtime-dark', mode === 'off' || mode === 'dark'); document.documentElement.classList.toggle('bedtime-night', mode.startsWith('night:')); }
    },
    showClock: showNightClock,
    night: { show: showNight, hide: hideNightClock },
    log,
  });
  // A tap on the night clock brings the face back (the screen is on, so the page gets the tap, not the launcher).
  document.addEventListener('pointerdown', (event) => {
    if (bedtime.clock) { event.stopPropagation(); event.preventDefault(); bedtime.tapped(); wake(); updateFace(true); }
  }, true);
  // Off the Spot (?spot in a browser), a tap on the stand-in cover does what the launcher's cover does.
  document.addEventListener('pointerdown', () => {
    if (document.documentElement.classList.contains('bedtime-dark')) { document.documentElement.classList.remove('bedtime-dark'); bedtime.touched(); }
  }, true);
}
// The launcher heard the wake phrase. It has already let the microphone go and stopped listening.
// Which wake word woke it: the second can send the request to the other assistant (settings wakeWords.second).
let wakeWordList = null, wokenBy = { word: '', index: 0 };
onSpot('wake', ({ clip, score, word = '', index = 0 } = {}) => {
  wakeAsked = null;
  wokenBy = { word, index };
  if (!muted && !capture && !handsFree && online) { lastInteraction = performance.now(); wake(); heardWakePhrase(clip, score); }
  syncWake();
});
// "Stop" heard with no wake word while something rang: the same as tapping stop.
onSpot('stop-word', () => {
  if (!alarmOn()) return;
  // As the Stop button: after an alarm, the morning briefing follows.
  log('Stop word · the ringing stopped');
  clearTimeout(alarmTimer); alarmTimer = null; ringer?.stop('stopped'); updateFace(true);
  syncWake();
});
onSpot('wake-state', ({ state: listening, problem }) => {
  if (listening === 'error') log(`Wake phrase · ${problem || 'stopped'}`); // it tries again after the next turn
});
// Also on a timer, in case a change of state or settings went by without updating the face.
if (spot && !remote) setInterval(syncWake, 2000);
// Eyes-only by default on the Spot: camera requests are declined until camera privacy is turned off in quick settings.
if (spot) privateCamera = true;
$('ambient').oninput = () => {
  $('ambient-value').value = `${$('ambient').value}%`; updateFace();
  if (baseMode !== 'night') displayExpression(null, 2250, { action: 'brightness', value: Number($('ambient').value) });
};
$('suggestion').onclick = () => { $('message').value = state.settings?.allow_ai_custom_animations ? 'Invent moon and star eyes and save as moon star' : 'Show happy eyes'; $('message').focus(); };
$('suggest-timer').onclick = () => { $('message').value = 'Set a timer for 10 seconds'; $('message').focus(); };
let typingSent = 0;
// The eyes look toward the text box (wherever the layout puts it) and read along as the line grows.
// Clicking into the box draws the same glance, as if jaxels noticed you are about to say something.
function attendTyping() {
  const now = performance.now();
  wake();
  if (now - typingSent < 90) return;
  const face = canvas.getBoundingClientRect(), box = $('message').getBoundingClientRect(), chars = $('message').value.length;
  if (!face.width || !box.width) return;
  const dx = box.left + box.width / 2 - (face.left + face.width / 2), dy = box.top + box.height / 2 - (face.top + face.height / 2), far = Math.hypot(dx, dy) || 1;
  typingSent = now; sendShell('attend', { kind: 'typing', chars, dir: [dx / far, dy / far], progress: clamp(chars * 7.5 / Math.max(80, box.width - 24), 0, 1) });
}
$('message').addEventListener('input', () => { if ($('message').value) attendTyping(); });
$('message').addEventListener('focus', attendTyping);
$('message').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault(); $('message-form').requestSubmit();
});
$('message-form').onsubmit = (event) => {
  event.preventDefault(); const text = $('message').value.trim(); if (!text) return;
  if (!online) { note('Waiting for the local simulator connection.', true); return; }
  if (state.settings?.tts.service !== 'off') void audio.init().catch((error) => log(error.message));
  $('message').value = ''; scrollTalk(true); void submit({ text });
};
$('camera-accept').onclick = () => { void useCamera(true).catch((error) => note(error.message, true)); };
$('camera-decline').onclick = () => { void useCamera(false).catch((error) => note(error.message, true)); };
$('camera-dialog').addEventListener('cancel', () => { void useCamera(false).catch(() => {}); });

// The voice speaks the reply language (settings, lib/language.mjs); English needs nothing.
audio.language = () => { const lang = String(state.settings?.language || '').trim(); return /^en(?![a-z])/i.test(lang) ? '' : lang; };
setVolume(localStorage.getItem('jaxels-volume') ?? 75); updateFace(true);
setInterval(() => updateFace(), 2000);
const events = new EventSource(`/api/events?client=${client}`);
// The Spot's screens in the home's language (i18n.mjs); a change arrives with the settings event.
void api('state').then(({ settings }) => { localize(settings?.language, $('face').closest('section')); if (settings) { state.settings ||= settings; state.settings.look = settings.look; applyLook(); audio.pack = settings.soundPack; audio.setVoice(settings.voiceLevel); } }).catch(() => {});
events.onmessage = receive;
events.onerror = () => {
  online = false; stopAllVoice();
  // On the Spot, a server that stays away hands over to the launcher's offline face, which reloads once it is back.
  if (spot) setTimeout(() => { if (!online) location.reload(); }, 9000);
  $('connection').dataset.online = 'false'; $('connection').lastElementChild.textContent = 'Reconnecting';
};
void companion.load().then(() => { playerView?.style(state.settings?.player); setupPrompt();
  // Spotify already playing when the page (re)loads picks up where it is.
  if (!remote && state.spotify?.now) music.spotify({ action: 'play', ...state.spotify.now });
  else if (!remote && state.airplay?.now) music.airplay({ action: 'play', ...state.airplay.now });
  return replayBoot(spot); }).catch((error) => { note(error.message, true); handOff(); });
