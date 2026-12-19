import { createServer } from 'node:http';
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { homedir, networkInterfaces } from 'node:os';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openStore, string } from './lib/state.mjs';
import { complete, getProvider, listModels, parseArguments, letGo, readAhead } from './lib/providers.mjs';
import { CUE_PATTERN, sentenceQueue } from './lib/sentences.mjs';
import { animationPrompt, createExecutor, demoAnswer, hesitationPrompt, lengthPrompt, localPerformancePrompt, localSearchPrompt, performancePrompt, screenPrompt, searchPrompt, spokenTime, stallLine, timePrompt, toolFits, toolsFor } from './lib/tools.mjs';
import { cueFilter, parseCue } from './public/performance.mjs';
import { builtins } from './public/eye-dsl.mjs';
import { normalizeGesture, tuneExpression } from './public/agent-eyes.mjs';
import { openVosk, recordingWav, speech, transcribe } from './lib/media.mjs';
import { checkHome, cloudTrouble, homeBase, homeOn, homeParts, rest, useInternetStatus, withHome } from './lib/home-server.mjs';
import { openRealtime } from './lib/realtime.mjs';
import { serveWad } from './lib/doom.mjs';
import { confirmation, musicCommand, plain, quickCommand, spokenDuration, spokenWhen, withoutWake } from './lib/quick.mjs';
import { HOME_CHARS, QUIET_CHARS, quickNote, textOnly, trimmed } from './lib/conversation.mjs';
import { deviceCommand, volumeFor, volumeLevel } from './lib/device.mjs';
import { findPicture, sendPicture } from './lib/pictures.mjs';
import { stepLine, stepsCommand, stepsFrom } from './lib/steps.mjs';
import { listItems, parseScreenCue, pictureAsked, screenAsk, screenHint } from './public/screen.mjs';
import { findMusic, holdWordTiming, lyricsFor, moreMusic, musicPick, prepareMusic, relayMusic, useRelay } from './lib/music.mjs';
import { isStreamId, podcastTracks, radioKind, radioTracks, relayStream, sourceOf, streamInfo } from './lib/radio.mjs';
import { createInternet } from './lib/internet.mjs';
import { createSpotify } from './lib/spotify.mjs';
import { createDlna } from './lib/dlna.mjs';
import { createHaMqtt } from './lib/ha-mqtt.mjs';
import { languageCode, replyLanguage } from './lib/language.mjs';
import { sleepCommand, sleepReply, sleepTimerCommand, sleepTimerReply } from './lib/sleep.mjs';
import { alarmDone, morningBriefing } from './lib/morning.mjs';
import { WAKE_WORDS, stripWake, wakeHeardFor } from './lib/wake-words.mjs';
import { THEMES, lookCommand } from './public/look.mjs';
import { callCommand, createSip } from './lib/sip.mjs';
import { createDashboardProxy, dashboardCommand } from './lib/dashboard.mjs';
import { createSnapcast } from './lib/snapcast.mjs';
import { createElsewhere, elsewhereCommand } from './lib/elsewhere.mjs';
import { createPhotoStore, framePhotos, homeFolderList, homePhoto, homePhotoFolder, immichPhoto, photosCommand } from './lib/photos.mjs';
import { applyTodo, homeTodo, homeTodoApply, homeTodoItems, tickTodo, todoCommand } from './lib/todo.mjs';
import { listReply, routineCommand, sayStep, taughtReply, withRoutine } from './lib/routines.mjs';
import { townCandidates, townCommand, townAt, townLabel } from './lib/town.mjs';
import { calendarLine, calendarView, glanceCalendar, glanceCommand, weatherPlace, glanceHome, glanceRadar, glanceTile, glanceToggle, glanceWeather, weatherLine } from './lib/glance.mjs';
import { createAirplay } from './lib/airplay.mjs';
import { createMdns } from './lib/mdns.mjs';
import { createEsphome } from './lib/esphome.mjs';
import { Readable } from 'node:stream';
import { nextDue, readSnooze, repeatDays, tidyRepeat } from './lib/alarms.mjs';
import { findCamera, findHomeAssistant, homeAsk, homeCall, homeKind, homeReady, homeTest, sendCamera } from './lib/home-assistant.mjs';
import { checkAll, discover, modelChoices, setupPatch, setupState } from './lib/setup.mjs';
import { createReport } from './lib/report.mjs';

const port = Number(process.env.JAXELS_PORT || 8080);
const directory = process.env.JAXELS_DATA_DIR || resolve(homedir(), '.jaxels-pc');
// By default only this machine can open jaxels. With JAXELS_HOST=0.0.0.0 (the Echo Spot's launcher sets it), browsers on
// the same Wi-Fi can open the settings page after pairing: the Spot shows a QR code and a 6-digit code, /pair checks the
// code and gives that browser the jaxels_spot cookie, and every request from another machine must carry it.
const bindHost = process.env.JAXELS_HOST || '127.0.0.1';
const lan = !['127.0.0.1', 'localhost', '::1'].includes(bindHost);
const spotToken = lan ? pairingCode() : '';
function pairingCode() {
  if (process.env.JAXELS_SPOT_TOKEN) return process.env.JAXELS_SPOT_TOKEN;
  const file = resolve(directory, 'spot-token');
  try { const saved = readFileSync(file, 'utf8').trim(); if (/^[\w-]{24,}$/.test(saved)) return saved; } catch {}
  mkdirSync(directory, { recursive: true });
  const code = randomBytes(24).toString('base64url');
  writeFileSync(file, code, { mode: 0o600 });
  return code;
}
let pairing = null; // { code, expires, attempts } while the Spot's browser panel offers a code
function lanAddress() {
  const all = Object.entries(networkInterfaces()).flatMap(([name, items]) => (items || []).map((item) => ({ name, ...item })))
    .filter((item) => item.family === 'IPv4' && !item.internal);
  // Wi-Fi first (wlan0 on the Spot, "Wi-Fi" on Windows), then wired; virtual adapters (Hyper-V, WSL, VPNs) last.
  const real = all.filter((item) => !/vethernet|virtual|vmware|vbox|docker|wsl|hyper-v|tailscale|zerotier|bluetooth/i.test(item.name));
  return (real.find((item) => /^(wlan|wi-?fi|wireless)/i.test(item.name)) || real.find((item) => /^(eth|en)/i.test(item.name))
    || real[0] || all[0])?.address || '';
}
const loopback = (address = '') => address === '::1' || address === '127.0.0.1' || address === '::ffff:127.0.0.1';
function paired(request) {
  if (loopback(request.socket.remoteAddress)) return true;
  if (!spotToken) return false;
  const cookie = /(?:^|;\s*)jaxels_spot=([^;]+)/.exec(request.headers.cookie || '')?.[1] || '';
  const given = Buffer.from(cookie), wanted = Buffer.from(spotToken);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
const basePath = resolve(publicDir);
const store = openStore(directory);
// Problem reports for testers (lib/report.mjs; Settings, Report a problem): recent errors, versions, how it last started.
const report = createReport({ dataDir: directory, version: process.env.JAXELS_VERSION || '', config: () => store.config });
const sessions = new Map();
// The conversations of pages that went away, by page: a page that reconnects or reloads (its id is kept for the tab)
// carries on where it was, and the home model does not have to read it all again.
const resting = new Map();
// The song the Spot's page is playing ({ track: { id, title, artist }, playing }), as it last said; null when none.
let nowPlaying = null;
const monitorListeners = new Set(); // the baby monitor's listening phones (responses)
// What a "play ..." plays (lib/music.mjs, lib/radio.mjs): radio and podcasts straight from the internet; songs from the
// home server's music service, and when there is none, a station of that kind of music ("play jazz").
// Returns { tracks, source, note? }.
async function findAnything(config, query, signal) {
  const source = sourceOf(query);
  if (source === 'radio') return { tracks: await radioTracks(query, signal), source };
  if (source === 'podcast') return { tracks: await podcastTracks(query, signal), source };
  try { return { tracks: await findMusic(config, query, signal), source: 'songs' }; } catch (error) {
    if (signal?.aborted || !error.noServer || !radioKind(query)) throw error;
    return { tracks: await radioTracks(query, signal), source: 'radio' };
  }
}
/** What is playing, with a station's current song (lib/radio.mjs) when it says. */
function playingNow() {
  if (!nowPlaying?.track) return nowPlaying;
  const info = isStreamId(nowPlaying.track.id) ? streamInfo(nowPlaying.track.id) : null;
  return info?.now ? { ...nowPlaying, track: { ...nowPlaying.track, now: info.now } } : nowPlaying;
}
// The alarm that rang last, for "snooze" (it is only an alarm while it rings, then for 20 minutes).
let lastRang = null;
/** The morning briefing (lib/morning.mjs), from what jaxels knows now; at most 5 s for the weather and calendar. */
function briefing(config, greet = true) {
  const signal = AbortSignal.timeout(5000);
  const nextAlarm = store.alarms().filter((item) => item.kind === 'alarm' && !item.fired && !item.off && item.due > Date.now()).map((item) => item.due).sort((a, b) => a - b)[0] || null;
  return morningBriefing({ greet, nextAlarm, weather: () => glanceWeather(config, signal), calendar: () => glanceCalendar(config, signal) });
}
const briefingOn = (config) => config.morning?.briefing !== false;
/** Snoozes: the alarm rings again in so many minutes. The words to say. */
/** The alarms screen's list: alarms still to ring, soonest first, with their hour, minute and days. */
function alarmScreen() {
  return store.alarms().filter((a) => a.kind === 'alarm' && !a.fired).map((a) => { const at = new Date(a.due);
    return { id: a.id, hour: at.getHours(), minute: at.getMinutes(), days: repeatDays(a.repeat), repeat: a.repeat, due: a.due, label: a.label, on: !a.off }; });
}
function snoozeAlarm(label, minutes) {
  const due = Date.now() + minutes * 60_000;
  store.schedule('alarm', label || 'alarm', due);
  toPages('alarms_changed', {});
  return `[[sleepy]] Okay, ${minutes} more minutes. I'll ring again at ${new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(due)}.`;
}
const isSpotifyId = (id) => /^@[A-Za-z0-9]{1,40}$/.test(String(id || ''));
// Spotify's songs and what was cast have no lyrics, no "more like it" and nothing to prepare.
const isElsewhere = (id) => /^[@^!][A-Za-z0-9]{1,40}$/.test(String(id || ''));
const playReply = (found, repeat) => {
  const first = found.tracks[0];
  if (found.source === 'radio') return `[[nod]] Here's ${first.title}.`;
  if (found.source === 'podcast') return `[[nod]] Playing the latest ${first.artist}: ${first.title}.`;
  return `[[nod]] Playing ${first.title}${first.artist ? ` by ${first.artist}` : ''}${repeat ? ' on repeat' : ''}.`;
};
// The Spot's own Wi-Fi (settings, Wi-Fi, Independent). Android's Wi-Fi is reached through the launcher's bridge in the
// Spot's own page (WifiPicker.java), so the brain asks that page and waits for its answer (POST /api/spot-answer). Only
// pages on this device are asked: a Wi-Fi password never goes to a paired phone's page.
const spotAsks = new Map();
function askSpot(kind, data = {}, ms = 8000) {
  if (!lan) return Promise.reject(new Error("The PC simulator uses this computer's own network: the Wi-Fi list is on the Spot."));
  const pages = [...sessions.values()].filter((session) => session.local);
  if (!pages.length) return Promise.reject(new Error("The Spot's screen is not showing Axel right now. Try again in a moment."));
  const id = randomBytes(8).toString('hex');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { spotAsks.delete(id); reject(new Error("The Spot's screen did not answer. Update Axel on the Spot, or try again.")); }, ms);
    spotAsks.set(id, (answer) => { clearTimeout(timer); spotAsks.delete(id); if (answer.error) reject(new Error(answer.error)); else resolve(answer.result || {}); });
    for (const session of pages) send(session, 'spot-ask', { id, kind, ...data });
  });
}
// Music commands go to every page: only the Spot's own page plays (a paired phone only shows what happened).
// Sleep sounds (lib/sleep.mjs, public/sleep-sounds.mjs): until when they play, so a plain "stop" can mean them.
let sleepUntil = 0;
// The sleep timer (lib/sleep.mjs): when the music and sleep sounds stop, as "stop" by voice would stop them.
// JAXELS_TEST_MINUTE_MS only shortens a minute for the silent checks (work/verify-sleep.mjs).
const MINUTE = Number(process.env.JAXELS_TEST_MINUTE_MS) || 60_000;
let musicSleep = { at: 0, timer: null };
function setMusicSleep(minutes) {
  clearTimeout(musicSleep.timer);
  musicSleep = { at: 0, timer: null };
  if (!minutes) return;
  musicSleep = { at: Date.now() + minutes * MINUTE, timer: setTimeout(() => {
    musicSleep = { at: 0, timer: null };
    toPages('music', { action: 'stop' });
    if (sleepUntil > Date.now()) toPages('sleep', { stop: true });
  }, minutes * MINUTE) };
}
const sleepLeft = () => musicSleep.at > Date.now() ? Math.ceil((musicSleep.at - Date.now()) / MINUTE) : 0;
const toPages = (type, data) => {
  if (type === 'log') report.log(data?.text);
  // Something played by voice ends a Spotify or AirPlay session, as on any speaker; one of them starting ends the other.
  if (type === 'music' && data?.action === 'play') { spotify?.release(); void airplay?.release(); }
  // Music starting ends sleep sounds; sleep sounds starting are told to every page.
  if (['music', 'airplay', 'spotify'].includes(type) && data?.action === 'play' && sleepUntil > Date.now()) { sleepUntil = 0; for (const s of sessions.values()) send(s, 'sleep', { stop: true }); }
  if (type === 'sleep') sleepUntil = data.stop ? 0 : Date.now() + data.minutes * 60_000;
  if (type === 'airplay' && data?.action === 'play' && spotify?.now()) spotify.release();
  if (type === 'spotify' && data?.action === 'play' && airplay?.now()) void airplay.release();
  for (const s of sessions.values()) send(s, type, data);
  // Home Assistant's Next alarm (lib/ha-mqtt.mjs) follows alarms set, cancelled or rung, not only every 15 s.
  if (type === 'alarms_changed' || type === 'alarm') setTimeout(() => { try { haMqtt.changed(); esphome.changed(); } catch {} }, 0);
};
// Spotify Connect: the Spot as a speaker in the Spotify app (lib/spotify.mjs; only where librespot is, the Spot).
let spotify = null, airplay = null;
// Where the internet comes from: the home network or the relay (settings, Connections, Internet).
// The updater's test of a new version (Updater.java preflight): an empty data folder on 127.0.0.1, with nothing that
// would show up on the network (Spotify Connect, AirPlay).
if (process.env.JAXELS_PREFLIGHT === '1') store.save({ spotify: { on: false }, airplay: { on: false } });
spotify = createSpotify({ dataDir: directory, config: () => store.config, toPages, log: (text) => toPages('log', { text }) });
spotify.apply();
process.on('exit', () => spotify.stop());
// Casting (lib/dlna.mjs): Home Assistant, Music Assistant and casting apps play through the Spot. What they cast is
// passed to the page's music player as /api/music/audio/^<n>.
const casts = new Map(); // '^n' -> { uri, art, title, artist }
let castCount = 0, knownVolume = 50;
const dlna = createDlna({ dataDir: directory, port, name: () => store.config.spotify?.name || 'Axel', log: (text) => toPages('log', { text }),
  ssdp: lan && !process.env.JAXELS_NO_SSDP,
  play(item) {
    const id = `^${++castCount}`;
    casts.set(id, item); if (casts.size > 20) casts.delete(casts.keys().next().value);
    if (item.video) toPages('video', { action: 'play', id, src: `/api/music/audio/${id}`, title: item.title, artist: item.artist, seconds: item.duration || 0 });
    else toPages('music', { action: 'play', tracks: [{ id, title: item.title, artist: item.artist, seconds: item.duration || 0, source: 'cast' }] });
    return id;
  },
  control(action, value) { toPages('music', action === 'seek' ? { action, seconds: value } : { action }); },
  now: () => {
    if (!nowPlaying?.track) return null;
    const { position = 0, at = Date.now() } = nowPlaying;
    return { ...nowPlaying, position: position + (nowPlaying.playing ? (Date.now() - at) / 1000 : 0) };
  },
  volume: {
    get: () => knownVolume,
    set(level) { knownVolume = level; toPages('device', { volume: level, show: false }); },
    mute(on) { toPages('device', { volume: on ? 0 : knownVolume, show: false }); },
  },
});
dlna.start();
// AirPlay (lib/airplay.mjs): the Spot as a speaker for iPhones, iPads and Macs, found through Bonjour (lib/mdns.mjs) on the
// Wi-Fi. Its sound goes to the page's music player as /api/music/audio/!<n>.
// Calls (lib/sip.mjs): the Spot as a SIP phone, and calls between jaxels on the Wi-Fi (found over SSDP, lib/dlna.mjs).
let jaxelsFound = { at: 0, list: [] };
async function otherJaxels() {
  if (Date.now() - jaxelsFound.at < 60_000) return jaxelsFound.list;
  const { createSocket } = await import('node:dgram');
  const socket = createSocket({ type: 'udp4', reuseAddr: true }), seen = new Map();
  await new Promise((resolve) => {
    socket.on('message', (message, from) => { const text = String(message); if (/^SERVER:.*jaxels\//im.test(text) && from.address !== lanAddress()) seen.set(from.address, /^LOCATION: *(\S+)/im.exec(text)?.[1]); });
    socket.on('error', resolve);
    socket.bind(0, () => {
      const search = ['M-SEARCH * HTTP/1.1', 'HOST: 239.255.255.250:1900', 'MAN: "ssdp:discover"', 'MX: 1', 'ST: urn:schemas-upnp-org:device:MediaRenderer:1', '', ''].join('\r\n');
      socket.send(search, 1900, '239.255.255.250'); setTimeout(() => socket.send(search, 1900, '239.255.255.250'), 300);
      setTimeout(resolve, 1600);
    });
  });
  try { socket.close(); } catch {}
  const list = [];
  for (const [address, location] of seen) {
    const xml = location ? await (await fetch(location, { signal: AbortSignal.timeout(2000) })).text().catch(() => '') : '';
    list.push({ name: /<friendlyName>([^<]+)</.exec(xml)?.[1] || address, address });
  }
  jaxelsFound = { at: Date.now(), list };
  return list;
}
const sip = createSip({ port: Number(process.env.JAXELS_SIP_PORT) || 5060, config: () => store.config.calls, address: lanAddress,
  name: () => store.config.spotify?.name || 'Axel', devices: otherJaxels, log: (text) => toPages('log', { text }),
  onEvent: (type, data) => toPages(type === 'sound' ? 'call-sound' : 'call', data) });
if ((lan || process.env.JAXELS_SIP_PORT) && process.env.JAXELS_PREFLIGHT !== '1') sip.start().catch((error) => toPages('log', { text: `Calls · ${error.message}` }));
// Home Assistant dashboards on the screen (lib/dashboard.mjs), passed through on 127.0.0.1 only.
const dashboards = createDashboardProxy({ port: Number(process.env.JAXELS_DASH_PORT) || 8124, home: () => store.config.home, log: (text) => toPages('log', { text }) });
if (process.env.JAXELS_PREFLIGHT !== '1') dashboards.start();
const dashboardPath = (name) => {
  const list = store.config.dashboards || [], word = String(name || '').toLowerCase();
  const found = word ? list.find((d) => d.name.toLowerCase() === word) : list[0];
  return (found?.path || (word ? word.replace(/\s+/g, '-') : 'lovelace/0')).replace(/^\/+/, '');
};
// Replies on another speaker (lib/elsewhere.mjs): through Home Assistant, from this Spot's Wi-Fi address.
const elsewhere = createElsewhere({ call: (path, options = {}) => haCall(store.config)(path, options), base: () => `http://${process.env.JAXELS_REPLY_HOST || lanAddress()}:${port}`,
  log: (text) => toPages('log', { text }) });
const bonjour = lan && !process.env.JAXELS_NO_MDNS ? createMdns({ address: lanAddress, log: (text) => toPages('log', { text }) }) : null;
airplay = createAirplay({ dataDir: directory, config: () => store.config, host: lan ? '0.0.0.0' : '127.0.0.1', port: Number(process.env.JAXELS_AIRPLAY_PORT) || 5000,
  mdns: bonjour, toPages, log: (text) => toPages('log', { text }),
  volume: { set(level) { knownVolume = level; toPages('device', { volume: level, show: false }); } },
  // The checks stand in for the phone's remote-control service, which is otherwise found through Bonjour.
  lookupDacp: process.env.JAXELS_AIRPLAY_DACP ? async () => Number(process.env.JAXELS_AIRPLAY_DACP) : null });
airplay.apply();
// Snapcast (lib/snapcast.mjs): the Spot as one more speaker of a Snapcast server. Its decoded chunks go to the page
// that listens at /api/snapcast/stream, each with the time it should be heard (public/snapcast.mjs plays them then).
let snapListener = null;
const snapcast = createSnapcast({ config: () => store.config.snapcast, name: String(store.config.spotify?.name || 'Axel').slice(0, 40),
  id: (airplay.id || '020000000000').toLowerCase().match(/../g).join(':'), version: process.env.JAXELS_VERSION || '0',
  log: (text) => toPages('log', { text }),
  onChunk({ at, rate, channels, samples }) {
    if (!snapListener) return;
    const s = snapcast.state(), head = Buffer.alloc(20);
    head.writeDoubleLE(at, 0); head.writeUInt32LE(rate, 8); head.writeUInt16LE(channels, 12); head.writeUInt8(Math.min(100, Math.max(0, s.volume)), 14); head.writeUInt8(s.muted ? 1 : 0, 15);
    head.writeUInt32LE(samples.byteLength, 16);
    snapListener.write(Buffer.concat([head, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]));
  },
  onState(s) {
    if (s.playing) toPages('snapcast', { action: 'play', track: { id: '~snapcast', title: 'Snapcast', artist: s.server.replace(/:1704$/, '') }, playing: true, position: 0 });
    else toPages('snapcast', { action: 'stop' });
  } });
if (process.env.JAXELS_PREFLIGHT !== '1') snapcast.apply();
// jaxels as a Home Assistant device over MQTT (lib/ha-mqtt.mjs), when a broker is set in Settings.
// Lists (lib/todo.mjs): Home Assistant's to-do list of the same name when there is one, else the list kept here.
const haCall = (config) => (path, options = {}) => homeCall(config.home, path, { ...options, signal: options.signal || AbortSignal.timeout(8000) });
async function todoDo(config, asked) {
  const name = asked.add?.list || asked.remove?.list || asked.read?.list || asked.clear?.list || '';
  const entity = name && homeReady(config.home) ? await homeTodo(haCall(config), name).catch(() => null) : null;
  if (entity) return homeTodoApply(haCall(config), entity, asked);
  const done = applyTodo(store.config.lists, asked);
  store.save({ lists: done.lists });
  return done;
}
async function todoScreen(config, name) {
  const kept = config.lists || [];
  const chosen = name || kept.find((list) => list.items.some((item) => !item.done))?.name || 'shopping';
  const entity = homeReady(config.home) ? await homeTodo(haCall(config), chosen).catch(() => null) : null;
  const items = entity ? await homeTodoItems(haCall(config), entity) : kept.find((list) => list.name === chosen)?.items || [];
  return { list: chosen, items, lists: kept.map((list) => list.name), shared: Boolean(entity) };
}
const photoStore = createPhotoStore(directory);
// Home's town by voice (lib/town.mjs): askedAt, when "Which town are you in?" was asked; list, the towns of the name
// said, with the one on the screen at i; at, when it was shown. One Spot, one question at a time.
const town = { askedAt: 0, list: null, i: 0, at: 0 };
const townShown = (p) => ({ name: p.name, label: townLabel(p), latitude: p.latitude, longitude: p.longitude });
/** One step of setting the town: { say }, { yes }, { no } or { cancel }. Returns what to say and what to show. */
async function townStep(step, signal) {
  if (step.cancel) { town.list = null; town.askedAt = 0; return { reply: '[[nod]] Okay. Say "I live in" and your town whenever you like.', close: true }; }
  if (step.yes) {
    const p = town.list?.[town.i];
    if (!p) return { reply: 'Which town? Say "I live in" and the town.' };
    store.save({ weather: { place: townLabel(p), at: townAt(p) } });
    town.list = null;
    return { reply: `[[happy]] Got it: ${p.name} is home.`, show: 'weather', saved: townShown(p) };
  }
  if (step.no) {
    if (town.list && town.i + 1 < town.list.length) {
      town.i++; town.at = Date.now();
      return { reply: `[[tilt]] ${townLabel(town.list[town.i])}, then?`, town: townShown(town.list[town.i]), listen: true };
    }
    town.list = null; town.askedAt = Date.now();
    return { reply: '[[tilt]] Which town is it? Say it with the state or country.', ask: true, listen: true };
  }
  const list = await townCandidates(step.say, signal);
  if (!list.length) { town.list = null; town.askedAt = Date.now(); return { reply: `[[sad]] I couldn't find ${step.say} on the map. Which town is it?`, ask: true, listen: true }; }
  town.list = list; town.i = 0; town.at = Date.now(); town.askedAt = 0;
  return { reply: `[[tilt]] Is ${townLabel(list[0])} your town?`, town: townShown(list[0]), listen: true };
}
let glanceNow = 'face';
// One alarm changed from Home Assistant (MQTT or ESPHome): its time (keeping its days), on or off alone, or a new one.
function alarmFromHome(kind, value) {
  try {
    const alarm = alarmScreen().find((a) => a.id === value.id);
    if (kind === 'alarm-time' && alarm) store.changeAlarm(alarm.id, nextDue(alarm.repeat, value.hour, value.minute), alarm.repeat);
    else if (kind === 'alarm-on' && alarm) store.setAlarmsOn([alarm.id], value.on);
    else if (kind === 'alarm-new') store.schedule('alarm', 'alarm', nextDue('', value.hour, value.minute));
    else return;
    toPages('alarms_changed', {});
  } catch (error) { toPages('log', { text: `Home Assistant · alarm · ${message(error)}` }); }
}
// For Home Assistant (MQTT and ESPHome): whether the alarms are on (none set counts as on), and the next one to ring.
const alarmsOnNow = () => !store.alarms().some((item) => item.kind === 'alarm' && !item.fired) || store.alarms().some((item) => item.kind === 'alarm' && !item.fired && !item.off);
const nextAlarmAt = () => store.alarms().filter((item) => item.kind === 'alarm' && !item.fired && !item.off && item.due > Date.now()).map((item) => item.due).sort((a, b) => a - b)[0] || null;
const saveFromHome = (patch) => { const settings = store.save(patch); toPages('settings', { bedtime: settings.bedtime, wakeSensitivity: settings.wakeSensitivity }); };
const haMqtt = createHaMqtt({ id: airplay.id || 'spot', version: process.env.JAXELS_VERSION || '', config: () => store.config, log: (text) => toPages('log', { text }),
  save: saveFromHome,
  state: () => ({ volume: knownVolume, glance: glanceNow, playing: nowPlaying?.track ? { title: nowPlaying.track.title, artist: nowPlaying.track.artist } : null,
    alarmsOn: alarmsOnNow(), nextAlarm: nextAlarmAt(), alarms: alarmScreen(),
    // The launcher's updater writes what it found beside the brain's data folder (Updater.java, update.json).
    latest: (() => { try { return String(JSON.parse(readFileSync(resolve(directory, '..', 'update.json'), 'utf8')).latest || ''); } catch { return ''; } })() }),
  act(kind, value) {
    if (kind === 'volume') { knownVolume = value; toPages('device', { volume: value, show: true }); }
    else if (kind === 'ring-stop') toPages('ring', { stop: 'Home Assistant' });
    else if (kind === 'bedtime') toPages('device', { bedtime: value });
    else if (kind === 'glance') { glanceNow = value; toPages('glance', { kind: value === 'face' ? null : value }); setTimeout(() => { glanceNow = 'face'; haMqtt.changed(); }, 60_000); }
    else if (kind === 'announce') toPages('announce', { text: value });
    else if (kind === 'update') toPages('device', { update: 'check' });
    else if (kind === 'alarms') { store.setAlarmsOn(null, value); toPages('alarms_changed', {}); }
    else if (kind.startsWith('alarm-')) alarmFromHome(kind, value);
  } });
haMqtt.apply();
// jaxels as an ESPHome device (lib/esphome.mjs), when turned on in Settings, Home Assistant: Home Assistant finds it on
// the Wi-Fi by itself (Bonjour, _esphomelib._tcp) and asks for the key shown there. Announcements (Home Assistant's
// assist_satellite.announce and media announcements) are fetched here and played on the Spot's page over the music;
// Home Assistant hears back once the page has played them.
const announcing = new Map(); // id -> done(heard)
const homeTimers = new Map(); // Home Assistant's timer id -> the jaxels timer standing for it
let announceCount = 0, mutedFrom = null;
const espName = `jaxels-${String(airplay.id || '000000').slice(-6).toLowerCase()}`, espMac = String(airplay.id || '020000000000').match(/../g).join(':').toUpperCase();
const esphomePort = Number(process.env.JAXELS_ESPHOME_PORT) || 6053;
// The launcher's last word on Bluetooth (POST /api/bluetooth/heard), for Settings: when, whether it scans, any problem;
// and the devices heard in the last minute, by address.
// able: the launcher says Android offers Bluetooth LE scanning here (BleProxy.java); only then is the proxy offered.
let bluetoothHeard = { at: 0, scanning: false, able: false, connect: false, problem: '' };
const bluetoothSeen = new Map();
// Connections Home Assistant borrows (BleGatt.java): commands wait here for the launcher, which asks with a long
// POST /api/bluetooth/gatt; gattAsked is when it last asked. Without a launcher asking, a connection fails at once.
const gattCommands = [];
let gattWaiter = null, gattAsked = 0;
const launcherAsks = () => Boolean(gattWaiter) || Date.now() - gattAsked < 30_000;
function toLauncher(command) {
  if (!launcherAsks()) {
    if (command.op === 'connect' || command.op === 'disconnect') setImmediate(() => esphome.gattEvent({ type: 'connection', address: command.address, connected: false, error: 0x85 }));
    return;
  }
  if (gattCommands.length < 500) gattCommands.push(command);
  gattWaiter?.();
}
const esphomeMdns = lan && !process.env.JAXELS_NO_MDNS ? createMdns({ address: lanAddress, log: (text) => toPages('log', { text }) }) : null;
async function announceFromHome({ url, text }) {
  if (![...sessions.values()].some((s) => s.local)) return false; // the Spot's own screen, not a phone's settings page
  let data = '', mime = '';
  if (/^https?:\/\//i.test(url || '')) {
    try {
      const answer = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      const bytes = Buffer.from(await answer.arrayBuffer());
      if (answer.ok && bytes.length && bytes.length <= 6_000_000) { data = bytes.toString('base64'); mime = (answer.headers.get('content-type') || 'audio/mpeg').split(';')[0]; }
    } catch (error) { toPages('log', { text: `ESPHome · the announcement could not be fetched: ${error.message}` }); }
  }
  if (!data && !text) return false;
  const id = ++announceCount;
  const heard = new Promise((done) => { announcing.set(id, done); setTimeout(() => done(false), 180_000); });
  toPages('announce', { id, text: String(text || '').slice(0, 200), data, mime, quiet: Boolean(data && !text) });
  esphome.changed();
  const result = await heard;
  announcing.delete(id); esphome.changed();
  return result;
}
const esphome = createEsphome({ port: esphomePort, host: lan ? '0.0.0.0' : '127.0.0.1', log: (text) => toPages('log', { text }),
  gatt: toLauncher,
  config: () => ({ on: store.config.esphome?.on === true, key: store.config.esphome?.encryption || '', name: espName, mac: espMac, bluetooth: store.config.esphome?.bluetooth !== false && bluetoothHeard.able,
    connections: bluetoothHeard.connect,
    friendlyName: store.config.spotify?.name || 'Axel', version: process.env.JAXELS_VERSION || '' }),
  state: () => ({ volume: mutedFrom ?? knownVolume, muted: mutedFrom !== null, alarmsOn: alarmsOnNow(), nextAlarm: nextAlarmAt(), alarms: alarmScreen(), bedtime: store.config.bedtime?.on === true,
    media: announcing.size ? 'announcing' : nowPlaying?.track ? (nowPlaying.playing ? 'playing' : 'paused') : 'idle' }),
  act(kind, value) {
    if (kind === 'volume') { mutedFrom = null; knownVolume = value; toPages('device', { volume: value, show: true }); }
    else if (kind === 'mute') {
      if (value && mutedFrom === null) { mutedFrom = knownVolume; toPages('device', { volume: 0, show: true }); }
      else if (!value && mutedFrom !== null) { knownVolume = mutedFrom; mutedFrom = null; toPages('device', { volume: knownVolume, show: true }); }
    } else if (kind === 'switch' && value.id === 'alarms') { store.setAlarmsOn(null, value.on); toPages('alarms_changed', {}); }
    else if (kind === 'switch' && value.id === 'bedtime') { saveFromHome({ bedtime: { ...store.config.bedtime, on: value.on } }); haMqtt.changed(); }
    else if (kind === 'button') {
      if (value === 'stop_alarm') toPages('ring', { stop: 'Home Assistant' });
      else toPages('device', { bedtime: value === 'goodnight' ? 'night' : 'morning' });
    } else if (kind.startsWith('alarm-')) alarmFromHome(kind, value);
    else if (kind === 'announce') return announceFromHome(value);
    else if (kind === 'media') {
      if (value.command === 'url' && value.announcement) return announceFromHome({ url: value.url });
      if (value.command === 'url') {
        const id = `^${++castCount}`, title = decodeURIComponent(String(value.url).split(/[?#]/)[0].split('/').pop() || '').replace(/\.\w{2,4}$/, '').slice(0, 80) || 'Home Assistant';
        casts.set(id, { uri: value.url, title, artist: 'Home Assistant' }); if (casts.size > 20) casts.delete(casts.keys().next().value);
        toPages('music', { action: 'play', tracks: [{ id, title, artist: 'Home Assistant', seconds: 0, source: 'cast' }] });
      } else if (value.command === 'toggle') toPages('music', { action: nowPlaying?.playing ? 'pause' : 'resume' });
      else toPages('music', { action: value.command === 'play' ? 'resume' : value.command });
    } else if (kind === 'timer') {
      // A timer set through Home Assistant's Assist on this Spot is kept as a jaxels timer: it shows, rings and stops
      // like any other. Paused, it is taken away and set again when it resumes; finished, jaxels' own copy rings.
      const mine = homeTimers.get(value.id);
      if (value.event === 'finished') { homeTimers.delete(value.id); return; }
      if (mine) { store.removeAlarm(mine); homeTimers.delete(value.id); }
      if ((value.event === 'started' || (value.event === 'updated' && value.active)) && value.left > 0) {
        const item = store.schedule('timer', value.name || 'Home Assistant timer', Date.now() + value.left * 1000);
        homeTimers.set(value.id, item.id);
        if (homeTimers.size > 50) homeTimers.delete(homeTimers.keys().next().value);
      }
      toPages('alarms_changed', {});
    }
  } });
function applyEsphome() {
  esphome.apply();
  const on = store.config.esphome?.on === true;
  if (!esphomeMdns) return;
  if (!on) return esphomeMdns.stop();
  esphomeMdns.start({ instance: espName, type: '_esphomelib._tcp', host: espName, port: esphomePort,
    txt: [`friendly_name=${store.config.spotify?.name || 'Axel'}`, `version=2025.12.0`, `mac=${espMac.replace(/:/g, '').toLowerCase()}`, 'platform=ESP32', 'board=echo-spot',
      'network=wifi', 'api_encryption=Noise_NNpsk0_25519_ChaChaPoly_SHA256', 'project_name=jaxels.spot', `project_version=${process.env.JAXELS_VERSION || ''}`] });
}
applyEsphome();
setInterval(() => esphome.changed(), 5000).unref();
/** What was cast: its sound or cover, passed through from where it is (with seeking). */
async function relayCast(kind, id, request, response) {
  const item = casts.get(id), url = kind === 'art' ? item?.art : item?.uri;
  if (!url) { response.writeHead(404, headers); return response.end(); }
  const stop = new AbortController();
  response.on('close', () => stop.abort());
  try {
    const upstream = await fetch(url, { signal: stop.signal, headers: request.headers.range ? { Range: request.headers.range } : {} });
    const pass = {};
    for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) { const value = upstream.headers.get(name); if (value) pass[name] = value; }
    response.writeHead(upstream.status, { ...headers, ...pass });
    if (!upstream.body) return response.end();
    Readable.fromWeb(upstream.body).on('error', () => response.destroy()).pipe(response);
  } catch { if (!response.headersSent) response.writeHead(502, headers); response.end(); }
}
const internet = createInternet({ config: () => store.config, onChange: (status) => toPages('internet', status), log: (text) => toPages('log', { text }) });
useRelay(() => internet.forHomeServer(), () => internet.status());
useInternetStatus(() => internet.online());
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.gif': 'image/gif', '.ico': 'image/x-icon', '.wasm': 'application/wasm' };
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(self), microphone=(self), speaker-selection=(self)',
  // Frames: only this page's own, and the Home Assistant dashboard passed through on loopback (lib/dashboard.mjs).
  'Content-Security-Policy': `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob: data:; media-src 'self' blob: data:; frame-src 'self' http://localhost:${Number(process.env.JAXELS_DASH_PORT) || 8124}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`,
};
const json = (response, status, value) => { response.writeHead(status, { ...headers, 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
const message = (error) => {
  let value = String(error?.message || 'Unexpected error.').slice(0, 400);
  const secrets = [...Object.values(store.config.providers).map((p) => p.key), store.config.stt.key, store.config.tts.key, store.config.search.key,
    store.config.home.key, ...store.config.webhooks.map((hook) => hook.key)].filter(Boolean);
  for (const secret of secrets) value = value.replaceAll(secret, '[key]');
  return value;
};

async function bytes(request, limit = 4_000_000) {
  const chunks = []; let count = 0;
  for await (const chunk of request) {
    count += chunk.length;
    if (count > limit) throw new Error('Request exceeds the size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function body(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Error('Expected JSON.');
  return JSON.parse((await bytes(request)).toString() || '{}');
}

function send(session, type, data = {}) {
  if (session.response.destroyed || session.response.writableEnded) return;
  if (session.response.writableLength > 1_800_000) return session.response.destroy();
  if (type === 'error') data = { ...data, message: message(new Error(data.message)) };
  session.response.write(`data: ${JSON.stringify({ type, ...data })}\n\n`);
}

// Music actions after which jaxels does not listen for a follow-up (it would duck the music it just started).
const MUSIC_ON = new Set(['play', 'resume', 'next', 'previous', 'repeat', 'repeat-off']);
// Small home models answer a follow-up on its own ("how many people live there?" about the world, not the city just named).
const FOLLOW_ON = 'Questions follow on from the conversation: "how many people live there" right after a city means that city.';
// What Whisper writes for a moment with no words in it (room noise, a breath) in the follow-up window.
// The wake word as Whisper writes it down, generously ("Computer", "compute her", "commuter"): a real call that is
// turned away is worse than a false wake let through.
const NOTHING_SAID = /^\W*(?:you|thank you|thanks|thanks for watching|bye|okay|ok|um+|uh+|hmm+|mm+)\W*$/i;
const clampFollowUp = (seconds) => Math.min(15, Math.max(0, Number(seconds) || 0));
// After a reply the Spot listens again without the wake word only when the reply wants an answer: the model ends it with
// [[listen]], or it ends on a question ("Which city?"). A reply that just answers ("It's 3 o'clock.") ends the turn.
// The home model answered "I have a question." with just "Okay." (Dec 15 2026), so the prompt shows that very case.
const listenPrompt = 'When you need an answer from them right away, because you asked them something or they said they want something without saying what ("I have a question", "search something up"), ask for it and end your reply with [[listen]], for example: "Sure, what\'s your question? [[listen]]". Never answer that with just "Okay."';
// [[listen]] asks for an answer. The listening eyes ([[listening]], a feeling cue) do too: put on at the end of a reply,
// they wait for one; the model also wrote them in its place.
const LISTEN_CUE = /^\s*listen\s*$/i, LISTENING_CUE = /^\s*listening\b/i;
const endsAsking = (text) => /\?["'”’)\]]*\s*$/.test(String(text).replace(CUE_PATTERN, ' ').trim());

// What is going on, for the model: the music and the timers, alarms and reminders that are set.
function situation(now = new Date()) {
  const parts = [];
  if (nowPlaying?.track) {
    const { title, artist } = nowPlaying.track;
    parts.push(`Music ${nowPlaying.playing ? 'playing' : 'paused'}: ${title}${artist ? ` by ${artist}` : ''}.`);
  }
  const waiting = store.alarms().filter((item) => !item.fired && !item.off && item.due > +now).sort((a, b) => a.due - b.due).slice(0, 4);
  if (waiting.length) parts.push(`Set: ${waiting.map((item) => item.kind === 'timer'
    ? `${item.label || 'a'} timer, ${spokenDuration(Math.max(1, Math.round((item.due - now) / 1000)))} left`
    : `${item.label || `a ${item.kind}`} at ${spokenWhen(item.due, now)}`).join('; ')}.`);
  return parts.join(' ');
}

/** The model's instructions. On the home model they never change from turn to turn (the clock rides in the note before
 * each question), so it reads them once and keeps them. */
function systemPrompt(config, local, voiced, clock = '', now = '') {
  return `${config.personality}\nUse tools for real actions.${local ? ' Most questions need no tool: answer them in words. Call a tool only when the question asks for exactly what that tool does.' : ''} To play music, call play_music; never say music is playing unless play_music returned it. For arithmetic, call calculate. ${FOLLOW_ON}${hesitationPrompt} ${local ? `${localPerformancePrompt()} ${localSearchPrompt}` : `${animationPrompt(config)} ${performancePrompt()} ${searchPrompt}`}${voiced ? ` ${screenPrompt}` : ''} ${listenPrompt} ${timePrompt} ${lengthPrompt} Ask for a place if weather is ambiguous. Do not guess a tool result.${replyLanguage(config)} ${local ? 'A note before each question gives the local date and time and what is going on: use it only when it is needed, never repeat it. Your answers are spoken aloud: plain sentences only, no markdown, asterisks or emoji.' : `${clock}${now ? ` ${now}` : ''}`}`;
}

// The home model reads its instructions and tools (about 2,200 tokens) in 8 to 19 s on the home server's CPU, and
// remembers them while it stays loaded: a question after that is read in under a second (measured Dec 8 2026). So the
// brain has it read them before anyone asks: when it starts, and whenever the model is found not loaded (the home
// server restarted). It looks once a minute (GET /api/ps, which changes nothing).
// granite4 is a hybrid model: it carries on only from where a request stopped, and a request stops where the model
// was about to answer. Warmed with "Hello.", the first question still read 7.8 s, as it did after each cut of a long
// conversation (20.7 to 24.5 s on the Spot, Dec 6 2026). So every conversation starts with a note and a short answer
// (AHEAD): the warm-up reads the note and stops where the answer starts, and the first question carries on from there.
// A conversation cut short is read ahead the same way, at once, in the background (readAheadFor).
const AHEAD = [{ role: 'user', note: true, text: '(Not a question: no reply needed.)' }, { role: 'assistant', text: 'Okay.', calls: [] }];
// The same short answer after each note for one question only (hint: dropped when the conversation is cut, trimmed).
const OKAY = { ...AHEAD[1], hint: true };
let turnsRunning = 0, warming = false, warmedFor = '';
function homeChat(saved = store.config) {
  if (saved.provider === 'ollama') return saved;
  return saved.homeServer?.use === 'local' && homeBase(saved) ? withHome(saved, { chat: true }) : null;
}
async function warmHome() {
  const config = homeChat();
  if (!config || warming || turnsRunning) return;
  const provider = getProvider(config, 'ollama'), base = String(provider.url || '').replace(/\/+$/, '');
  if (!base || !provider.model) return;
  warming = true;
  try {
    const system = systemPrompt(config, true, true), key = `${base} ${provider.model} ${system.length}`;
    const loaded = await fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json())
      .then((ps) => (ps.models || []).some((m) => m.name === provider.model || m.model === provider.model), () => null);
    if (loaded === null) return;
    if (loaded && warmedFor === key) return;
    // Loaded, and a conversation going on: its turns have read the instructions already, and reading the start of a
    // new conversation now would send the model back there, so the next question read the whole conversation again
    // (3,000 tokens and more) while its own read-ahead ran. That happened when the first warm-up met a turn (Dec 10 2026).
    if (loaded && [...sessions.values()].some((session) => session.history?.length || session.preread)) { warmedFor = key; return; }
    // Loaded with another conversation (this brain has just started): let go of it first (letGoHome).
    if (loaded && homeHolds !== null && homeHolds !== WARM) await letGoHome(config);
    const began = performance.now();
    await readAhead(provider, AHEAD.slice(0, 1), system, toolsFor(config, true), AbortSignal.timeout(120_000)).catch(() => {});
    if (!turnsRunning) warmedFor = key;
    if (!homeHolds) homeHolds = WARM;
    console.log(`Home model ready: instructions read in ${((performance.now() - began) / 1000).toFixed(1)} s`);
  } finally { warming = false; }
}

/** The notes before each question to the home model: the date, the usual hints, then the time with what is going on
 * (music, timers), all read ahead (readNoteAhead); a screen hint comes after them, right before the question. */
const spokenDate = (date = new Date()) => { try { return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(date); } catch { return date.toDateString(); } };
const spokenClock = (date = new Date()) => { try { return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(date); } catch { return date.toTimeString().slice(0, 5); } };
const dateNote = (date = new Date()) => ({ role: 'user', note: true, hint: true, text: `(Local date: ${spokenDate(date)}. Not a question: no reply needed.)` });
const timeNote = (date, now) => ({ role: 'user', note: true, hint: true, text: `(Local time: ${spokenClock(date)}.${now ? ` ${now}` : ''} Not a question: no reply needed.)` });
// The hints a question to the home model gets (turn: hints), each in a note of its own, most often given first, so
// they can be read ahead (readNoteAhead). A question with other hints carries on from the last one it shares.
// The answer itself first, in a few words, as people say it ("About 384,400 kilometres."), which is also the first thing
// the voice can say.
// The home model answered "I have a question for you." with the time in New York, an earlier question (Dec 15 2026):
// the note right before each question is what it follows best, so it says what to do then.
const SHORT = 'Answer the next question in one or two short sentences, the answer itself first, in a few words. If it only says they have a question or want something, without saying what, ask what it is and end with [[listen]].';
const NO_SEARCH = 'The next question needs no web search: answer it from your own knowledge.';
const SEARCH_NOW = 'The next question needs current information: use web_search for it, then answer from the results.';
const hintOf = (hint) => ({ role: 'user', note: true, hint: true, text: `(${hint.trim()})` });
const USUAL_HINTS = [hintOf(SHORT), hintOf(NO_SEARCH)];

/** Right after each answer or quick request (remember), while it is said, the home model reads the notes that come
 * before the next question (the date, the usual hints, then the time with what is going on), stopping where its short
 * answer starts; the question carries on from there and reads only itself: about 15 tokens instead of about 100, each
 * about 11 ms on the home server's CPU (Dec 10 2026). As each minute starts only the time note is read again, about 25
 * tokens, carrying on from the hints (keepNotesRead). Longer reads come right after an answer or after five quiet minutes,
 * when nobody is likely to be talking: alongside Whisper, it took 1.46 s instead of 0.82 s, and the reading twice as
 * long (Dec 10 2026). */
async function readNoteAhead(session, config, fresh = false) {
  if (!session.history.length) session.history = [...AHEAD];
  const base = session.history, notes = [dateNote(), ...USUAL_HINTS, timeNote(new Date(), situation())];
  // Only from the first note that changed: a request reads on only from where one stopped, one note more each time, so
  // a question with other hints than the usual ones carries on from the last note it shares.
  const before = session.preread?.base === base ? session.preread.notes : [], from = notes.findIndex((note, i) => note.text !== before[i]?.text);
  if (from < 0) return;
  const provider = getProvider(config), system = systemPrompt(config, true, true), tools = toolsFor(config, true), previous = session.preread?.done;
  const read = (history) => readAhead(provider, history, system, tools, AbortSignal.timeout(120_000));
  const done = (async () => {
    await previous; // one request at a time
    if (fresh) await letGoHome(config); // a conversation cut: from the start (letGoHome)
    await homeFor(session, config, system, tools);
    const counts = [], began = performance.now();
    for (let upTo = from + 1; upTo <= notes.length; upTo++) counts.push(tokensRead(await read([...base, ...notes.slice(0, upTo).flatMap((item, i) => i ? [OKAY, item] : [item])])));
    console.log(`Home model: read ahead ${counts.join(' + ')} tokens in ${((performance.now() - began) / 1000).toFixed(1)} s`);
  })().catch((error) => console.log(`Home model: reading ahead failed: ${message(error)}`));
  session.preread = { base, notes, done };
}

/** How many tokens a read-ahead had to read: the prompt less what the model remembered, when Ollama says so. */
const tokensRead = (result) => Number.isFinite(result?.kept) ? result.read - result.kept : result?.read;

/** history, cut when it has grown past limit (trimmed); a home conversation then starts again where the warm-up stopped
 * (AHEAD), as a new one does, and is read from there (letGoHome). */
function cut(history, limit) {
  const home = history[0]?.text === AHEAD[0].text, kept = trimmed(history, limit ?? (home ? HOME_CHARS : undefined));
  return kept !== history && home ? [...AHEAD, ...kept] : kept;
}

/** Lets the home model go (Ollama unloads it) with all it remembered, before it is sent back to the start of a
 * conversation: a cut one, or one of this brain's when it starts. Sent back without that, it kept the old
 * conversation's saved states in memory beside the new one's, and the home server's model was killed for want of
 * memory 1 to 8 requests later ("unexpected EOF": a failed answer, then about 60 s to load it again and read all),
 * 6 times out of 6, the request before each taking up to four times as long (Dec 10 2026). Loading it again takes
 * about 40 s, so a conversation is cut when nobody is talking to it (keepNotesRead) where it can be. */
async function letGoHome(config) {
  const provider = config && getProvider(config, 'ollama');
  if (!provider?.url || !provider.model) return;
  await letGo(provider, AbortSignal.timeout(30_000)).catch(() => {});
  warmedFor = ''; homeHolds = null;
  console.log('Home model: let go, to read a conversation from its start');
}

// What the home model read last from this brain: { session, start } (start: its instructions and tools), WARM after
// the warm-up (the start of every home conversation), null when it holds nothing (let go), undefined when not known
// (this brain has just started, and the model may hold another brain's conversation).
const WARM = { session: null, start: '' };
let homeHolds;
/** Before the home model reads a conversation of this brain: it is let go first (letGoHome) unless that carries on
 * from what it read last: the same conversation with the same instructions, the warm-up's start, or nothing. */
async function homeFor(session, config, system, tools) {
  const start = `${system}\n${tools.map((tool) => tool.name).join(' ')}`;
  const goesOn = homeHolds === null || homeHolds === WARM ? true : homeHolds?.session === session && homeHolds.start === start;
  if (!goesOn) await letGoHome(config);
  homeHolds = { session, start };
}

/** Keeps the conversation (cut when long), and has the notes for the next question read ahead while this answer is
 * said, which also reads a conversation that was cut again, from the start. */
function remember(session, history) {
  const kept = cut(history), fresh = kept !== history && kept[0] === AHEAD[0];
  session.history = kept;
  session.answeredAt = Date.now();
  if (session.homeConfig) void readNoteAhead(session, session.homeConfig, fresh).catch(() => {});
  else if (fresh) void letGoHome(homeChat()).catch(() => {});
}

/** As each minute starts, the time note is read again for the home conversation the model holds, when it was answered
 * in the last half hour and nobody is being answered now. A home conversation nobody has talked to for five minutes is
 * cut instead, once past QUIET_CHARS, and the one the model holds read again from the start (about 50 s with letting
 * the model go), rather than right after an answer, when the next question may come before that is done. Another
 * conversation is not read: the model would let go of the one it holds (homeFor). */
const QUIET_MS = 5 * 60_000, KEEP_READING_MS = 30 * 60_000;
function keepNotesRead() {
  for (const session of sessions.values()) {
    if (!session.homeConfig || session.turn) continue;
    const held = homeHolds?.session === session, quiet = Date.now() - (session.answeredAt || 0);
    const kept = quiet >= QUIET_MS ? cut(session.history, QUIET_CHARS) : session.history;
    if (kept !== session.history) { session.history = kept; if (held) void readNoteAhead(session, session.homeConfig, true).catch(() => {}); }
    else if (held && quiet < KEEP_READING_MS) void readNoteAhead(session, session.homeConfig).catch(() => {});
  }
}

function clean(session) {
  session.turn?.abort(); session.realtime?.close(); session.wake?.close(); session.early?.stop.abort();
  session.camera?.abort();
}

function cameraRequest(session, question, signal) {
  session.camera?.abort();
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const finish = () => { clearTimeout(timeout); signal?.removeEventListener('abort', abort); session.camera = null; };
    const abort = () => { finish(); reject(new Error('Camera request cancelled.')); };
    const timeout = setTimeout(abort, 30_000);
    signal?.addEventListener('abort', abort, { once: true });
    session.camera = { id, abort, resolve(image) { finish(); resolve(image); } };
    send(session, 'camera', { id, question });
  });
}

// Microphone mode (the Spot as the computer's USB microphone) is the page's to start: the page that is talking says
// whether it can ({ on }) or why not ({ error }), so the model never says it is on when it is not.
function micRequest(session, on, signal) {
  session.mic?.abort();
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const finish = (result) => { clearTimeout(timeout); signal?.removeEventListener('abort', abort); session.mic = null; resolve(result); };
    const abort = () => finish({ error: 'Turn cancelled.' });
    const timeout = setTimeout(() => finish({ error: 'The screen did not answer.' }), 5000);
    signal?.addEventListener('abort', abort, { once: true });
    session.mic = { id, abort, answer: finish };
    send(session, 'mic_mode', { id, on });
  });
}

const CUE_INTENSITY = .7;

// Plain words for the screen when the voice service refuses; the full error stays in the log.
function voiceTrouble(error) {
  const text = message(error);
  if (/\b429\b|quota|rate.?limit/i.test(text)) return { title: 'Voice out of quota', hint: 'Try later or change the voice model',
    message: 'The voice is out of quota for now. Try again later, pick another voice model in Voice, or turn on billing for the key.' };
  if (/\b40[13]\b|api key|permission/i.test(text)) return { title: 'Voice key refused', hint: 'Check the key in Voice',
    message: 'The voice service did not accept the key. Check it in Voice or Connections.' };
  return { title: 'Voice failed', hint: 'Details are in Activity', message: `The voice failed: ${text.slice(0, 140)}` };
}


/** The settings a turn runs with: the second wake word's assistant, a Gemini voice for a page with none of its own,
 * and, with a home server set, the parts the cloud cannot serve right now (no internet, an outage, no quota). */
async function turnConfig(input) {
  let saved = store.config;
  if (['local', 'cloud'].includes(input.assistant) && saved.homeServer?.url) saved = { ...saved, homeServer: { ...saved.homeServer, use: input.assistant } };
  const asked = input.voice === 'gemini' && saved.tts.service === 'browser' && saved.providers.gemini.key
    ? { ...saved, tts: { ...saved.tts, service: 'gemini', model: '', voice: '', key: '' } } : saved;
  const atHome = await homeParts(asked);
  return { saved, atHome, config: atHome ? withHome(asked, atHome) : asked };
}

// Listening ends after 1.3 s of quiet on the Spot, and the home server's Whisper then took about 0.7 s to write the
// question down, however short (it always works through 30 s of sound; measured Dec 10 2026). So after 0.3 s of quiet
// the page sends what it has (POST /api/hear): when nothing more is said, the turn uses that transcript and does not
// wait for it, and the page ends a request that sounds finished as soon as it is back (public/endpoint.mjs). Only with
// Whisper on the network: a metered cloud service is not asked for words that may still change.
async function hearEarly(session, input) {
  const { config } = await turnConfig(input);
  if (config.stt.service !== 'whisper_lan') return { skip: true };
  session.early?.stop.abort();
  const stop = new AbortController(), id = string(input.id, 60);
  const early = { id, stt: JSON.stringify(config.stt), stop, words: transcribe(config, input.audio, stop.signal) };
  early.words.catch(() => {});
  session.early = early;
  try { return { text: string(await early.words, 4000) }; }
  catch (error) { if (session.early === early) session.early = null; return { error: message(error) }; }
}

async function turn(session, input) {
  session.turn?.abort();
  const aborter = new AbortController(); session.turn = aborter;
  const signal = aborter.signal, turnId = string(input.turn, 60) || crypto.randomUUID();
  let saved = store.config;
  const started = performance.now();
  let hasSearchAnswer = false, visible = false, echoed = '';
  const emit = (type, data = {}) => {
    if (signal.aborted) return;
    if (['delta', 'audio', 'speak'].includes(type)) visible = true;
    send(session, type, { ...data, turn: turnId });
    // A Google Search answer is shown in full, but only its start is read out: the whole of it took a minute to say.
    if (type === 'search_result') { hasSearchAnswer = true; pipeline.append(firstSentences(data.answer, 2)); }
  };
  const metric = (label) => emit('metric', { label, ms: Math.round(performance.now() - started) });
  // The model's play_music: the same as "play ..." (answerQuick below), with the model choosing what to play.
  const playMusic = async (query, sig = signal) => {
    try {
      const pick = musicPick(query), found = await findAnything(config, pick, sig), tracks = found.tracks;
      if (!tracks.length) return { error: `Nothing was found for ${pick}.` };
      if (sig?.aborted) return { error: 'Turn cancelled.' };
      toPages('music', { action: 'play', tracks }); busy = true;
      return { playing: { title: tracks[0].title, artist: tracks[0].artist }, from: found.source,
        then: found.source === 'radio' ? 'other stations like it on "next"' : found.source === 'podcast' ? 'older episodes' : 'songs like it' };
    } catch (error) {
      emit('log', { text: `Music · ${message(error)}` });
      return { error: `Music cannot play right now: ${message(error)}` };
    }
  };
  // The Spot itself (lib/device.mjs): its volume changes on the page at once; turning it off or restarting only asks, and
  // the page listens for the yes, which the next turn hears (pendingPower). Nothing powers off without that yes.
  let volumeNow = Number(input.volume);
  if (Number.isFinite(volumeNow)) knownVolume = volumeNow;
  const askPower = (action) => { session.pendingPower = { action, at: Date.now() }; emit('listen-again', {}); };
  const device = {
    volume: (args) => {
      const next = volumeFor(args, volumeNow);
      if (next === null) return { error: 'Give a level from 0 to 10, or change up or down.' };
      volumeNow = next; emit('device', { volume: next });
      return { volume: volumeLevel(next) };
    },
    power: (action) => {
      if (!['off', 'restart'].includes(action)) return { error: 'action is off or restart.' };
      askPower(action);
      return { asked: action, waiting_for: 'the user to say yes' };
    },
    // A recipe or how-to on the screen, one step at a time (lib/steps.mjs); the first step is said at once.
    steps: (input) => {
      const shown = stepsFrom(input);
      if (!shown) return { error: 'Give at least two steps.' };
      session.steps = { ...shown, index: 0, at: Date.now() };
      emit('screen', { kind: 'steps', ...shown, index: 0 });
      return { showing: 'step 1', steps: shown.steps.length, say: stepLine(shown.steps, 0) };
    },
  };
  const tool = createExecutor(store, emit, (q, sig) => cameraRequest(session, q, sig), signal, playMusic, (on, sig) => { busy = true; return micRequest(session, on, sig); }, device);
  let text = string(input.text, 4000), playQueue = Promise.resolve(), heard = false, firstToken = true, busy = false, quiet = false;
  const voiced = input.speak !== false && saved.tts.service !== 'off';
  // A page whose device has no system voice (the Spot: LineageOS ships no text-to-speech engine) asks for Gemini's.
  // The second wake word can use the other assistant (lib/wake-words.mjs): the home server, or the cloud.
  // Or Home Assistant's own Assist, with the Spot as its voice satellite (lib/esphome.mjs): Home Assistant hears it,
  // answers and speaks; jaxels shows the words and plays the answer.
  if (input.assistant === 'home' && input.audio && esphome.satellite) return homeAssist();
  async function homeAssist() {
    try {
      emit('state', { state: 'listening' });
      const result = await esphome.assist({ pcm: Buffer.from(String(input.audio), 'base64'), conversationId: session.homeConversation || '', signal,
        onEvent: (name, data) => { if (name === 'stt_vad_end') emit('state', { state: 'thinking' }); if (name === 'tts_end') emit('log', { text: `Home Assistant Assist · answer at ${data.url || 'no link'}` }); } });
      session.homeConversation = result.conversationId;
      metric('Home Assistant Assist');
      if (!result.heard) return emit('done', { quiet: true });
      emit('transcript', { text: result.heard, side: 'user' });
      if (result.reply) emit('delta', { text: result.reply });
      let spoken = false;
      if (voiced && /^https?:\/\//i.test(result.url)) {
        try {
          const answer = await fetch(result.url, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) }), bytes = Buffer.from(await answer.arrayBuffer());
          if (answer.ok && bytes.length && bytes.length <= 6_000_000) { emit('audio', { data: bytes.toString('base64'), mime: (answer.headers.get('content-type') || 'audio/mpeg').split(';')[0], text: result.reply }); spoken = true; }
        } catch (error) { emit('log', { text: `Home Assistant Assist · its answer could not be fetched: ${message(error)}` }); }
      }
      if (!spoken && voiced && result.reply) emit('speak', { text: result.reply });
      emit('done', { followUp: false });
    } catch (error) { emit('error', { message: `Home Assistant Assist · ${message(error)}` }); }
  }
  let config, atHome;
  ({ saved, config, atHome } = await turnConfig(input));
  if (atHome && Object.values(atHome).some(Boolean)) emit('log', { text: `Home server · ${Object.keys(atHome).filter((part) => atHome[part]).join(', ')}` });
  let voice = config;
  let wantsAnswer = false, replyText = '', replyRaw = '';
  let voiceFailed = false, batch = [], wordsSaid = false, screenCued = false, pictured = false, listWanted = false, listed = false, numberWanted = false, numbered = false;
  const say = (sentence) => {
    // Cues ride inside their sentence so the face acts them as the words are heard; the voice never reads them.
    const spoken = sentence.replace(CUE_PATTERN, ' ').replace(/\s+/g, ' ').trim();
    if (!spoken) { playQueue = playQueue.then(() => { if (!signal.aborted) emit('speak', { text: sentence }); }); return; }
    wordsSaid = true;
    const sayWith = voice;
    const synthesis = speech(sayWith, spoken, signal).catch((error) => {
      // A cloud voice that fails mid-reply hands this and later sentences to the home server's voice.
      if (signal.aborted || !homeOn(saved) || sayWith.atHome?.tts || !cloudTrouble(error)) throw error;
      rest('tts', error); voice = withHome(voice, { tts: true });
      emit('log', { text: `Speech · ${message(error)} · using the home server` });
      return speech(voice, spoken, signal);
    }).then((audio) => ({ audio }), (error) => ({ error }));
    playQueue = playQueue.then(async () => {
      const result = await synthesis;
      if (signal.aborted) return;
      if (result.error) {
        emit('log', { text: `Speech · ${message(result.error)}` });
        if (!voiceFailed) { voiceFailed = true; emit('voice_error', voiceTrouble(result.error)); }
        return;
      }
      if (!heard) { heard = true; metric('First speech queued'); }
      // Answering on another speaker (lib/elsewhere.mjs); if that fails, here.
      if (result.audio && saved.replyOn && homeReady(saved.home)) {
        try { await elsewhere.play(saved.replyOn, result.audio, signal); return; }
        catch (error) { emit('log', { text: `Reply · ${saved.replyOn} · ${message(error)} · answering here` }); }
      }
      if (result.audio) emit('audio', { ...result.audio, text: sentence }); else emit('speak', { text: sentence });
    });
  };
  // Gemini's voice is metered per request. The first sentence still goes out alone so jaxels starts talking quickly;
  // the rest of each stretch of speech goes out as one request, not one per sentence.
  const batched = () => voice.tts.service === 'gemini';
  let spokeFirst = false;
  const pipeline = sentenceQueue((sentence) => {
    if (!voiced) return;
    // Asked for a list, the home model named the things with no cue in a quarter of its answers (Dec 7 2026): the first
    // sentence that names three or more is shown as the list.
    if (listWanted && !listed && !sentence.includes('[[list]]') && listItems(sentence.replace(CUE_PATTERN, ' ')).length >= 3) sentence = `[[list]] ${sentence}`;
    if (sentence.includes('[[list]]')) listed = true;
    // Asked how tall, far or many, the brain puts up the number itself: the model writing [[number]] cost it about 5
    // more tokens (0.2 s at 24 a second on the home server), and the hint asking for it 20 more to read.
    if (numberWanted && !numbered && !sentence.includes('[[number]]')) {
      // The first number standing as a word of its own (not the 2 in K2), outside any cue.
      const at = sentence.replace(/\[\[[^\]]*\]\]/g, (cue) => ' '.repeat(cue.length)).search(/(?<![\p{L}\p{N}.,'’-])\d/u);
      if (at >= 0) sentence = `${sentence.slice(0, at)}[[number]] ${sentence.slice(at)}`;
    }
    if (sentence.includes('[[number]]')) numbered = true;
    if (!batched() || !spokeFirst) { spokeFirst = true; say(sentence); } else batch.push(sentence);
  // The first clause goes on its own (CLAUSE_WORDS), but not to a voice that says the rest of a stretch at once
  // (batched: it would leave a gap), and not when a list was asked for: its sentence stays whole to be shown.
  }, () => !spokeFirst && voiced && !batched() && !listWanted);
  const speakNow = () => {
    cues.finish(); pipeline.finish();
    if (batch.length) { say(batch.join(' ')); batch = []; }
  };
  // Cues such as [[curious]] are stripped from the words and sent to the face in stream order.
  const cues = cueFilter((value) => {
    if (firstToken) { firstToken = false; metric('First text'); }
    emit('delta', { text: value }); pipeline.append(value); replyText += value; replyRaw += value;
  }, (raw) => {
    replyRaw += `[[${raw}]]`;
    if (LISTEN_CUE.test(raw)) { wantsAnswer = true; return; }
    if (LISTENING_CUE.test(raw)) wantsAnswer = true;
    let shown = parseScreenCue(raw);
    // Asked for a list, it sometimes put up a picture of each thing instead ("[[picture: jupiter]] Jupiter, [[picture:
    // saturn]] Saturn"): the first becomes the list, the others go.
    if (shown?.kind === 'picture' && listWanted) { if (listed) return; raw = 'list'; shown = parseScreenCue(raw); }
    if (shown?.kind === 'list') { if (listed) return; listed = true; }
    // One picture an answer (asked for good houseplants, the home model put up three, one after another).
    if (shown?.kind === 'picture') { if (pictured) return; pictured = true; void findPicture(config, shown.arg).catch(() => {}); }
    if (shown) screenCued = true;
    if (voiced) { pipeline.append(`[[${raw}]]`); return; }
    if (shown) return;
    const cue = parseCue(raw);
    if (!cue) return emit('log', { text: `Ignored eye cue · ${raw.slice(0, 48)}` });
    if (cue.expression) {
      // A feeling while talking is a tint, not a mask: cues default to 70% unless the model gives an intensity.
      const spec = tuneExpression(builtins[cue.expression], { intensity: cue.intensity ?? CUE_INTENSITY });
      return emit('expression', { name: cue.expression, spec, tuned: true, agent: true, cue: true });
    }
    emit('gesture', { ...normalizeGesture(cue), agent: true, cue: true });
  });
  // While the spoken words are still being written down, the answer's text waits behind this gate (see direct below).
  let held = null;
  // Background talk in the follow-up window is kept out on the Spot, by loudness (public/endpoint.mjs, nearGate). Asking
  // the home model whether words were meant for it was tried (Dec 6 2026): granite4:tiny-h ignored a real follow-up
  // ("How many people live there?") as well as the chatter, so that was taken out.
  const delta = (value) => { if (!value || signal.aborted) return; if (held) held.push(value); else cues.push(value); };
  // The model's own requests stop when the turn stops, or early when the recording turns out to hold no words.
  let thinking, unheard;
  // A request jaxels does itself (lib/quick.mjs): a timer, cancelling one, the time, the date. No model, no wait.
  let quick = null;
  // A routine's step (lib/routines.mjs): what it would be said alone, without the AI. run false only checks it can be
  // done (Home Assistant is then not asked, as asking it does it). Turning off, restarting and "which song?" are not steps.
  const stepQuick = async (step, run) => {
    const words = sayStep(step);
    if (words) return { reply: words };
    const todo = todoCommand(step);
    if (todo) return { todo };
    const found = deviceCommand(step, { volume: volumeNow }) || sleepTimerCommand(step) || quickCommand(step, store.alarms()) || sleepCommand(step, sleepUntil > Date.now()) || musicCommand(step, playingNow(), false);
    if (found) return found.confirm || found.music === 'ask' ? null : found;
    const kind = glanceCommand(step);
    if (kind) return { glance: kind };
    if (homeReady(config.home) && homeKind(step)) return run ? await homeQuick(step) : { home: true };
    return null;
  };
  const answerQuick = async () => {
    held = null; emit('state', { state: 'thinking' });
    if (quick.routine) {
      const asked = quick.routine, kept = store.config.routines || [];
      if (asked.teach) {
        const unknown = [];
        for (const step of asked.teach.steps) if (!(await stepQuick(step, false))) unknown.push(step);
        if (!unknown.length) store.save({ routines: withRoutine(kept, asked.teach) });
        quick.reply = taughtReply(asked.teach, unknown);
      } else if (asked.forget) {
        store.save({ routines: kept.filter((r) => r.phrase !== asked.forget) });
        quick.reply = `[[nod]] Okay, I forgot "${asked.forget}".`;
      } else if (asked.list) quick.reply = listReply(kept);
      else {
        // Each step runs as it would said alone; their answers are said together at the end.
        const replies = [];
        for (const step of asked.run.steps) {
          if (signal.aborted) return;
          quick = await stepQuick(step, true);
          if (!quick) { replies.push(`I couldn't ${step}.`); continue; }
          quick.inRoutine = true;
          await answerQuick();
          if (quick.reply) replies.push(quick.reply);
        }
        emit('log', { text: `Routine · ${asked.run.phrase} · ${asked.run.steps.length} steps` });
        quick = { routine: asked, reply: replies.join(' ') || '[[nod]] Done.' };
      }
      delta(quick.reply);
      metric('Routine');
      const note = quickNote(text, {}, quick.reply);
      if (note) remember(session, [...session.history, note]);
      return;
    }
    // Doom: the page runs it (public/doom.mjs), with the shareware episode from /api/doom/wad; nothing is said.
    if (quick.doom) { toPages('doom', {}); busy = true; }
    else if (quick.music === 'play') {
      try {
        const found = await findAnything(config, quick.query, signal), tracks = found.tracks;
        if (signal.aborted) return;
        if (!tracks.length) quick.reply = `I couldn't find ${quick.query}.`;
        else {
          toPages('music', { action: 'play', tracks, repeat: Boolean(quick.repeat) && found.source === 'songs' }); busy = true;
          quick.reply = playReply(found, quick.repeat);
        }
      } catch (error) {
        if (signal.aborted) return;
        emit('log', { text: `Music · ${message(error)}` });
        quick.reply = `Sorry, I can't play music right now. ${message(error)}`;
      }
    } else if (quick.music === 'ask') {
      // "play the song" with the name cut off: ask, and the page listens again for the answer.
      session.songAsked = Date.now();
      emit('listen-again', {});
    } else if (quick.music && quick.music !== 'none') { toPages('music', { action: quick.music }); if (MUSIC_ON.has(quick.music)) busy = true; }
    if (quick.device) {
      if (Number.isFinite(quick.device.volume)) volumeNow = quick.device.volume;
      emit('device', quick.device);
      // Shutting down: no follow-up listening after "Bye!".
      if (quick.device.power) busy = true;
    }
    if (quick.confirm) askPower(quick.confirm);
    if (quick.steps) {
      if (quick.steps.done) { session.steps = null; emit('screen', { kind: 'steps', done: true }); }
      else {
        Object.assign(session.steps, { index: quick.steps.index, at: Date.now() });
        emit('screen', { kind: 'steps', title: session.steps.title, steps: session.steps.steps, index: quick.steps.index });
      }
    }
    if (quick.tool) {
      const done = await tool(quick.tool, quick.input);
      if (done?.error) quick.reply = quick.tool === 'skip_alarm' ? `Sorry, I couldn't skip it. ${done.error}` : quick.tool === 'alarms_on' ? `Sorry, I couldn't change your alarms. ${done.error}` : `Sorry, I couldn't set that ${quick.tool === 'set_alarm' ? 'alarm' : 'timer'}. ${done.error}`;
    }
    for (const id of quick.cancel || []) await tool('cancel_alarm', { id });
    if (quick.snooze) { toPages('ring', { stop: 'snoozed' }); quick.reply = snoozeAlarm(quick.snooze.label, quick.snooze.minutes); }
    if (quick.morning) {
      if (lastRang) lastRang.briefed = true;
      const said = await briefing(config);
      quick.reply = said.text;
      if (said.weather) emit('glance', { kind: 'weather' });
    }
    if (quick.sleepTimer) {
      const left = sleepLeft();
      if (quick.sleepTimer.minutes) setMusicSleep(quick.sleepTimer.minutes);
      if (quick.sleepTimer.cancel) setMusicSleep(0);
      quick.reply = sleepTimerReply(quick.sleepTimer, left);
    }
    if (quick.sleep) {
      if (!quick.sleep.none) toPages('sleep', quick.sleep.stop ? { stop: true } : { kind: quick.sleep.kind, also: quick.sleep.also, minutes: quick.sleep.minutes });
      quick.reply = sleepReply(quick.sleep);
    }
    if (quick.look) {
      const settings = store.save({ look: { theme: quick.look.theme } });
      toPages('settings', { look: settings.look });
      quick.reply = quick.look.theme === 'ice' ? '[[joy]] Back to my own blue.' : `[[joy]] ${THEMES[quick.look.theme].name} it is.`;
    }
    if (quick.answerOn) {
      const where = quick.answerOn.where;
      if (!where) { store.save({ replyOn: '' }); quick.reply = "[[joy]] I'll answer here."; }
      else if (!homeReady(config.home)) quick.reply = '[[sad]] Connect Home Assistant in Settings first, with a token.';
      else {
        const found = await elsewhere.find(where).catch(() => null);
        if (!found) quick.reply = `[[sad]] Home Assistant has no speaker called ${where}.`;
        else { store.save({ replyOn: found.entity_id }); quick.reply = `[[joy]] I'll answer on ${found.attributes?.friendly_name || found.entity_id}.`; }
      }
    }
    if (quick.dash) {
      if (quick.dash.show && !dashboards.ready()) quick.reply = '[[sad]] Connect Home Assistant in Settings first, with a token.';
      else { toPages('dashboard', quick.dash.show ? { show: true, url: `http://localhost:${dashboards.port}/${dashboardPath(quick.dash.name)}` } : { show: false }); quick.reply = ''; }
    }
    if (quick.calling) {
      const asked = quick.calling;
      if (asked.action === 'answer') quick.reply = sip.answer() ? '' : 'Nothing is ringing.';
      else if (asked.action === 'hangup') quick.reply = (await sip.hangUp()) ? '' : 'There is no call.';
      else if (asked.action === 'mute' || asked.action === 'unmute') quick.reply = sip.mute(asked.action === 'mute') ? (asked.action === 'mute' ? 'Muted. They can\'t hear you.' : 'They can hear you again.') : 'There is no call.';
      else {
        const started = asked.action === 'help' ? sip.help() : sip.dial(asked.who, { dropIn: asked.dropIn === true });
        // Calling takes as long as it rings: the reply comes at once, the call screen shows the rest.
        const first = await Promise.race([started, new Promise((resolve) => setTimeout(() => resolve(null), 400))]);
        quick.reply = first?.error ? `[[sad]] ${first.error}` : asked.action === 'help' ? 'Calling for help.' : `${asked.dropIn ? 'Dropping in on' : 'Calling'} ${asked.who}.`;
      }
    }
    if (quick.photos) {
      const count = quick.photos.show ? (await framePhotos(photoStore, config, signal)).photos.length : 0;
      if (!quick.photos.show) { emit('photos', { show: false }); quick.reply = '[[nod]] Okay.'; }
      else if (!count) quick.reply = 'There are no photos yet. Add some on your phone: Settings, Photo frame.';
      else { emit('photos', { show: true }); quick.reply = ''; }
    }
    if (quick.todo) {
      try {
        const done = await todoDo(config, quick.todo);
        quick.reply = done.reply;
        if (done.show) emit('glance', { kind: 'todo', list: done.show });
      } catch (error) { quick.reply = message(error); }
    }
    if (quick.townAsk) {
      town.askedAt = Date.now(); town.list = null;
      quick.reply = '[[tilt]] Which town are you in?';
      emit('glance', { kind: 'town', ask: true });
      emit('listen-again', {});
    }
    if (quick.town) {
      try {
        const step = await townStep(quick.town, signal);
        quick.reply = step.reply;
        emit('glance', step.town ? { kind: 'town', town: step.town } : step.ask ? { kind: 'town', ask: true } : step.show ? { kind: step.show } : { kind: null });
        if (step.listen) emit('listen-again', {});
      } catch (error) { quick.reply = `[[sad]] I can't reach the map right now. ${message(error)}`; }
    }
    if (quick.glance) {
      emit('glance', { kind: quick.glance, view: quick.view, ...(quick.place ? { place: quick.place } : {}) });
      try {
        if (quick.glance === 'weather') quick.reply = weatherLine(await glanceWeather(config, signal, new Date(), 'day', quick.place || ''));
        else if (quick.glance === 'calendar') quick.reply = calendarLine(await glanceCalendar(config, signal, new Date(), quick.view || 'day'));
        else if (quick.glance === 'alarms') quick.reply ||= 'Here are your alarms.';
        else quick.reply = quick.glance === 'radar' ? "Here's the rain map." : "Here's your home.";
      } catch (error) { quick.reply = message(error); }
    }
    if (quick.inRoutine) return;
    if (quick.reply) delta(quick.reply);
    metric('Quick command');
    // Every quick request goes into the conversation as a note (lib/conversation.mjs), so the model knows what was
    // asked and answered. Without any note it went on to list a cancelled timer.
    const note = quickNote(text, quick, quick.reply);
    if (note) remember(session, [...session.history, note]);
  };

  // Home Assistant's own Assist (lib/home-assistant.mjs) for what sounds like the home; a camera goes on the screen.
  // When Assist does not understand it, or cannot be reached, the model gets the turn as usual (it has home_control).
  const homeQuick = async (said) => {
    const started = Date.now();
    try {
      if (homeKind(said) === 'camera') {
        const camera = await findCamera(config.home, said, signal);
        if (camera) return { reply: `[[camera: ${camera.entity}]] [[nod]] Here's the ${camera.name.replace(/\s*camera$/i, '').toLowerCase()} camera.` };
        return null;
      }
      const answer = await homeAsk(config.home, said, signal, languageCode(config));
      emit('log', { text: `Home Assistant · ${answer.kind || 'no answer'}${answer.code ? ` (${answer.code})` : ''} · ${Date.now() - started} ms` });
      if (!answer.done) return null;
      return { reply: `${answer.kind === 'action_done' ? '[[nod]] ' : ''}${answer.speech || 'Done.'}`, home: true };
    } catch (error) {
      if (signal.aborted) return null;
      emit('log', { text: `Home Assistant · ${message(error)}` });
      return null;
    }
  };

  // One try at the turn with the current config. If the cloud fails before anything was shown or said, it runs again
  // with the failing parts on the home server (see the catch below).
  const run = async () => {
    held = null; unheard = null; quick = null; thinking = new AbortController();
    if (signal.aborted) return;
    signal.addEventListener('abort', () => thinking.abort(), { once: true });
    const provider = getProvider(config);
    // With Gemini both answering and writing down the words, both start from the recording at once, so the answer
    // no longer waits about 3 s for the transcript. The transcript still shows first, and it is what history keeps.
    const direct = Boolean(input.audio) && provider.name === 'gemini' && ['browser', 'gemini'].includes(config.stt.service);
    let words = Promise.resolve(text), recording = null;
    if (input.audio) {
      emit('state', { state: 'listening' });
      // Written down already while the page waited out the quiet (hearEarly), when nothing was said after that.
      const early = input.early && session.early?.id === input.early && session.early.stt === JSON.stringify(config.stt) ? session.early : null;
      if (early) session.early = null;
      words = (early ? early.words : transcribe(config, input.audio, signal)).then((heard) => { metric('Transcription'); return string(heard, 4000); },
        (error) => { error.part = direct ? 'heard' : 'stt'; throw error; });
      if (direct) { recording = recordingWav(input.audio); held = []; words.catch(() => {}); }
      else text = await words;
    }
    // Shows what was heard and opens the gate. Without words the turn stops: nothing was asked.
    const hear = async () => {
      text = await words;
      if (!text || (input.followUp && NOTHING_SAID.test(text))) {
        // The follow-up window (the page listens a few seconds after a reply) ends quietly when nothing was said.
        if (input.followUp) { quiet = true; return false; }
        throw new Error('No words were recognized. Try speaking closer to the microphone.');
      }
      if (signal.aborted) return false;
      // A retry on the home server does not repeat what you said.
      if (text !== echoed) { echoed = text; emit('transcript', { text, side: 'user' }); emit('log', { text: `Heard · "${text.slice(0, 200)}"` }); }
      // A quick request stops the model (Gemini may already be answering the recording); what it wrote stays held.
      // Just after "Which song?", a short answer is the song.
      const askedSong = Date.now() - (session.songAsked || 0) < 30_000;
      session.songAsked = 0;
      // Just after "Shut down?", a yes turns it off and a no keeps it on; anything else is asked as usual.
      const pending = session.pendingPower && Date.now() - session.pendingPower.at < 30_000 ? session.pendingPower.action : null;
      session.pendingPower = null;
      const command = stripWake(text, config);
      // Home's town (lib/town.mjs): "I live in …" at any time, or the answer just after "Which town are you in?", or a
      // yes or no while a town waits on the screen.
      const townSaid = townCommand(command, { asked: Date.now() - town.askedAt < 60_000, showing: Boolean(town.list) && Date.now() - town.at < 120_000 });
      town.askedAt = 0;
      // While a recipe's steps are shown, "next", "go back" and "repeat" move through them (lib/steps.mjs).
      const stepsNow = session.steps && Date.now() - session.steps.at < 3 * 3600_000 ? session.steps : null;
      const moved = stepsCommand(command, stepsNow);
      // "Stop" or "I'm up" just after an alarm rang (the wake word stopped it): the morning briefing, once.
      const alarmStopped = lastRang && !lastRang.briefed && Date.now() - lastRang.at < 10 * 60_000 && alarmDone(plain(command)) && briefingOn(config);
      // Routines taught by voice (lib/routines.mjs): teaching, listing, forgetting and running one. Yours win over jaxels' own.
      const routine = routineCommand(command, config.routines || []);
      // Lists by voice (lib/todo.mjs): "add milk to the shopping list", "what's on my to-do list".
      const todo = todoCommand(command);
      const photos = photosCommand(plain(command));
      const calling = store.config.calls?.on ? callCommand(plain(command)) : null;
      const dash = dashboardCommand(plain(command));
      const answerOn = elsewhereCommand(plain(command));
      const look = lookCommand(plain(command));
      quick = (alarmStopped && { morning: 'alarm' }) || (townSaid && { town: townSaid }) || (routine && { routine }) || (todo && { todo }) || (photos && { photos }) || (look && { look }) || (calling && { calling }) || (dash && { dash }) || (answerOn && { answerOn }) || (moved && { steps: moved, reply: moved.reply }) || deviceCommand(command, { volume: volumeNow, pending }) || sleepTimerCommand(command) || quickCommand(command, store.alarms()) || sleepCommand(command, sleepUntil > Date.now() && !playingNow()?.playing) || musicCommand(command, playingNow(), askedSong);
      // "Snooze" just after an alarm rang (the wake word stopped it): it rings again in 9 minutes, or as many as said.
      const snoozeFor = !quick && lastRang && Date.now() - lastRang.at < 20 * 60_000 ? readSnooze(plain(command)) : 0;
      if (snoozeFor) quick = { snooze: { label: lastRang.label, minutes: snoozeFor } };
      // "Good morning" (the screen comes back, lib/device.mjs) also gets the briefing.
      if (quick?.device?.bedtime === 'morning' && /morning/.test(plain(command)) && briefingOn(config)) quick.morning = 'asked';
      // Spotify picks its own songs (lib/spotify.mjs): skipping is done in the Spotify app.
      if (['next', 'previous'].includes(quick?.music) && isSpotifyId(playingNow()?.track?.id)) quick = { reply: "[[tilt]] Spotify's in charge of the songs: skip in the Spotify app. I can pause, play or stop it." };
      // About the home ("turn off the kitchen lights", "show the porch camera"): Home Assistant answers, no model.
      // "Show the weather", "what's on my calendar", "show my lights": a glance screen (lib/glance.mjs), no model.
      // Weather and the rain map need a place (a town in Settings, or Home Assistant's home): without one the assistant
      // answers as before (it asks which city, or searches), rather than "set your town".
      if (!quick) {
        const kind = glanceCommand(command);
        if (kind && (!['weather', 'radar'].includes(kind) || config.weather?.place || homeReady(config.home))) quick = { glance: kind, ...(kind === 'calendar' ? { view: calendarView(command) } : {}) };
        else if (kind) quick = { townAsk: true }; // no town yet: Axel asks for it, and shows it on a map to check
      }
      if (!quick) { const town = weatherPlace(command); if (town) quick = { glance: 'weather', place: town }; }
      if (!quick && homeReady(config.home) && homeKind(command)) quick = await homeQuick(command);
      if (quick) { thinking.abort(); return true; }
      emit('state', { state: 'thinking' });
      if (held) { const waiting = held; held = null; for (const value of waiting) cues.push(value); }
      return true;
    };
    const hearing = direct ? hear().catch((error) => { unheard = error; thinking.abort(); return false; }) : null;
    if (!direct && !(await hear())) { if (quiet) emit('done', { quiet: true }); return; }
    if (quick) await answerQuick();
    else if (provider.name === 'demo') delta(await demoAnswer(text, tool, delta));
    else {
      const signature = `${provider.name}:${provider.model}:${provider.api || ''}`;
      // Another model (Auto moving between Gemini and the home server) keeps what was said, without the tool calls.
      if (session.historyKey && session.historyKey !== signature) session.history = textOnly(session.history);
      session.historyKey = signature;
      // A model on a home server's CPU re-reads its prompt from the first thing that changed (about a minute for jaxels'
      // instructions and tools). The time changes every turn, so for Ollama it rides with the question, after the
      // instructions and tool list, which then stay the same and are not read again: answers in seconds. It comes as a
      // note of its own before the question (small models copy it into their answers when it is part of the question).
      // Written the way it is said ("Saturday, December 5, 2026 at 2:33 PM"): small models read it out as given.
      const clock = `Local date and time: ${spokenTime()}.`, local = provider.name === 'ollama';
      const question = direct
        ? { role: 'user', text: 'Answer what I say in this recording.', audio: { mime: 'audio/wav', data: recording } }
        : { role: 'user', text };
      // Small home models search the web for nearly everything (a search adds seconds), even when told not to. The note
      // says so for the one question it comes with, which a small model heeds, unlike a rule in its instructions.
      // Told to keep answers short, it also stopped searching for the news ("I don't have real-time information"),
      // so a clear ask for something current gets the opposite hint.
      const showFirst = local && voiced ? pictureAsked(text) : '';
      listWanted = local && voiced && screenAsk(text) === 'list'; numberWanted = local && voiced && screenAsk(text) === 'number';
      const notesOf = (...hints) => hints.filter(Boolean).flatMap((hint) => [hintOf(hint), OKAY]);
      const hints = !local ? [] : notesOf(!wantsLong(text) && SHORT, !mayNeedSearch(text) ? NO_SEARCH : mustSearch(text) ? SEARCH_NOW : '');
      // A clear ask for a list, picture, number or steps: what to show (public/screen.mjs). Asked to show something,
      // the brain shows it itself, and the model only says what it is. After the time note, read ahead with the usual
      // hints (readNoteAhead), so a question with one reads only it and itself.
      const shown = !local || !voiced ? [] : notesOf(showFirst ? `A picture of ${showFirst} is on the screen now. Describe it in one sentence, in words; no tool is needed.` : screenHint(text));
      // After the conversation come the date and the hints, then the time with what is going on right now (music,
      // timers), so none of them makes the home model read the conversation again. Each note gets a short answer
      // (AHEAD's): the date, the usual hints and the time are read ahead after the last answer (readNoteAhead), and a
      // request reads on only from where one stopped. A new conversation starts where the warm-up stopped (AHEAD).
      const now = situation();
      // The notes for the next question are read ahead with this one's settings, with a voice only: a typed
      // conversation has other instructions.
      session.homeConfig = local && voiced ? config : null;
      // Any reading ahead still going is waited for: sent alongside it, the question would only share the CPU with it.
      if (local && session.preread) await Promise.race([session.preread.done, new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))]);
      session.preread = null;
      if (local && !session.history.length) session.history = [...AHEAD];
      const history = [...session.history, ...(local ? [dateNote(), OKAY, ...hints, timeNote(new Date(), now), OKAY, ...shown] : []), question];
      if (showFirst) delta(`[[picture: ${showFirst}]]`); // shown with the first words said
      const system = systemPrompt(config, local, voiced, clock, now);
      if (local && !signal.aborted) await homeFor(session, config, system, toolsFor(config, local));
      for (let step = 0; step < 5 && !signal.aborted; step++) {
        const result = await complete(provider, history, system, toolsFor(config, local), delta, thinking.signal)
          .catch((error) => { if (quick) return null; error.part ??= 'chat'; throw error; });
        // How long the home model took to read its prompt: under a second when it remembered the conversation
        // (measured Dec 6 2026: 2,755–3,064 tokens in 0.8–1.0 s), about 20 s when it had to read it all again.
        if (result?.usage) emit('log', { text: `Model · prompt of ${result.usage.read} tokens${Number.isFinite(result.usage.kept) ? ` (${result.usage.kept} remembered)` : ''} read in ${(result.usage.readMs / 1000).toFixed(1)} s` });
        // Nothing is said or done until the words are known.
        if (hearing && !(await hearing)) break;
        if (quick) break;
        const { usage, ...said } = result;
        history.push(said);
        if (result.calls.length === 0) {
          if (!result.text && firstToken) throw new Error('The selected model returned no usable text.');
          break;
        }
        // Models often call a tool without a word first. jaxels still hesitates out loud before slow work.
        // A search for something that does not change ("what is eBay") is turned down without running: the model
        // answers from its own knowledge a second later, instead of 10 to 45 s of searching and a paragraph read out.
        // On the home model a tool the question has no word for is turned down the same way (lib/tools.mjs toolFits).
        const stray = (call) => local && !toolFits(call.name, text);
        const needless = (call) => (call.name === 'web_search' && !mayNeedSearch(text)) || stray(call);
        if (firstToken) delta(stallLine(result.calls.filter((call) => !needless(call)).map((call) => call.name)));
        speakNow(); // What was said before a tool runs is heard before the wait, not after it.
        const results = await Promise.all(result.calls.slice(0, 12).map(async (call) => ({ role: 'tool', id: call.id,
          name: call.name, providerId: call.providerId, result: stray(call)
            ? { error: 'No tool is needed for this. Answer in words, in one or two short sentences.' }
            : needless(call)
            ? { error: 'No search needed for this. Answer from your own knowledge, in one or two short sentences.' }
            : await tool(call.name, parseArguments(call.args)) })));
        if (hasSearchAnswer) {
          history.splice(-1, 1, { role: 'assistant', text: 'A sourced Google Search answer was displayed.' });
          break;
        }
        history.push(...results);
        // A timer or alarm set needs no second request to the model to say so: jaxels says it, a second sooner.
        const done = confirmation(result.calls, results);
        if (done) { delta(done); history.push({ role: 'assistant', text: done, calls: [] }); break; }
        if (step === 4) delta('I reached the tool limit for this turn.');
      }
      if (hearing && !(await hearing)) { if (unheard) throw unheard; if (quiet) emit('done', { quiet: true }); return; }
      if (quick) await answerQuick();
      // History keeps the words, not the recording.
      else if (direct) history[history.indexOf(question)] = { role: 'user', text };
      if (!quick && !signal.aborted) remember(session, history);
    }
    speakNow();
    // Something shown with no words at all (the home model once answered "show me a red panda" with the picture cue
    // alone): jaxels still says something, so the picture does not appear in silence.
    if (voiced && screenCued && !wordsSaid && !signal.aborted) { delta('Here you go.'); speakNow(); }
    await playQueue;
    metric('Turn complete');
    // After a reply that wants an answer (listenPrompt), the Spot listens a few seconds more without the wake word; not
    // after music or microphone mode starts, nor when nothing was said.
    const followUp = visible && !busy && clampFollowUp(saved.followUp) > 0 && (wantsAnswer || endsAsking(replyText));
    // For debugging: the reply as the model wrote it, cues included, and why the Spot does or does not listen again.
    if (replyRaw.trim()) emit('log', { text: `Reply · "${replyRaw.trim().replace(/\s+/g, ' ').slice(0, 300)}" · listens again: ${followUp ? (wantsAnswer ? 'yes, it asked to' : 'yes, it ends on a question') : busy ? 'no, music or a device action' : clampFollowUp(saved.followUp) ? 'no, it did not ask to' : 'no, follow-up is off'}` });
    emit('done', { followUp });
  };

  try {
    // Up to two switches: a turn can lose its hearing and then its thinking to the same outage.
    for (let attempt = 0; ; attempt++) try { await run(); break; } catch (error) {
      const trouble = unheard || error;
      if (attempt >= 2 || signal.aborted || visible || !homeOn(saved) || !cloudTrouble(trouble)) throw trouble;
      // Nothing was shown or said yet: run the turn again on the home server for the part that failed. An answer
      // from Gemini's recording also needs Gemini's hearing, so both move together.
      const part = trouble.part || (input.audio && !text ? 'stt' : 'chat');
      const moved = part === 'heard' ? { stt: true, chat: true } : { [part]: true };
      if (Object.keys(moved).every((key) => config.atHome?.[key])) throw trouble;
      for (const key of Object.keys(moved)) rest(key, trouble);
      emit('log', { text: `${message(trouble)} · using the home server` });
      config = withHome(config, moved); voice = voice.atHome?.tts ? withHome(config, { tts: true }) : config; text = string(input.text, 4000);
    }
  } catch (error) { emit('error', { message: message(error), ...(error.notice || {}) }); }
  finally { if (session.turn === aborter) session.turn = null; }
}

// Questions that may need the web: news and other things that change, or asking to look something up.
const SEARCH_WORDS = /\b(news|latest|new|newest|upcoming|still|anymore|near me|nearby|last (night|week|month|year)|next (week|month|year|game)|recent(ly)?|today|tonight|yesterday|tomorrow|this (week|month|year)|right now|currently|current|price|prices|cost|stocks?|score|scores|won|winning|game|match|playing|release[sd]?|released|update|election|weather|forecast|open|hours|schedule|search|look ?up|look (it|that|this|them) up|find out|check online|google|browse|web|online|who is|who's|20\d\d)\b/i;
export function mayNeedSearch(text) { return SEARCH_WORDS.test(String(text || '')); }
// A clear ask for something current or to look something up (not just "today" or "game", which may not need the web).
const MUST_SEARCH = /\b(news|headlines?|latest|look ?up|look (it|that|this|them) up|search|google|browse|online|prices?|stocks?|scores?|who won|results?)\b/i;
export function mustSearch(text) { return MUST_SEARCH.test(String(text || '')); }

// Asking for something long: a story, a list, steps, more detail. Otherwise a spoken answer is kept to a sentence or two.
const LONG_WORDS = /\b(story|stories|list|steps|step by step|recipe|instructions|in detail|detailed|details|explain more|tell me more|more about|elaborate|essay|poem|paragraph|everything about|long)\b/i;
export function wantsLong(text) { return LONG_WORDS.test(String(text || '')); }

// The first sentences of a long text, for reading aloud (a Google Search answer is shown in full).
export function firstSentences(text, count = 2) {
  const sentences = String(text || '').replace(/\s+/g, ' ').trim().match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) || [];
  return sentences.slice(0, count).join(' ').trim();
}

function sessionFrom(url) {
  const session = sessions.get(url.searchParams.get('client'));
  if (!session) throw new Error('The simulator connection closed. Reload the page.');
  return session;
}

const PAIR_PAGE = (error) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pair with Axel</title><style>body{margin:0;min-height:100svh;display:grid;place-items:center;background:#101519;color:#eaf2f3;font:17px/1.5 system-ui,sans-serif}
main{width:min(88vw,360px)}h1{font-size:1.4rem;margin:0 0 6px}p{color:#a6bac2;margin:0 0 18px}label{display:block;margin-bottom:6px}
input{box-sizing:border-box;width:100%;font:600 1.6rem/1 ui-monospace,monospace;letter-spacing:.3em;text-align:center;padding:12px;border-radius:10px;border:1px solid #35444d;background:#171e24;color:#eaf2f3}
button{margin-top:14px;width:100%;padding:12px;border:0;border-radius:10px;background:#9eeefa;color:#10232c;font-weight:700;font-size:1rem}
.error{color:#ffb7a9;margin-top:12px}</style></head><body><main><h1>Pair with Axel</h1>
<p>On the Spot, swipe down for quick settings and open the browser panel. Enter the 6-digit code shown under the QR code.</p>
<form method="get" action="/pair"><label for="code">Pairing code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus>
<button type="submit">Pair this browser</button></form>${error ? `<p class="error" role="alert">${error}</p>` : ''}</main></body></html>`;

function pairPage(request, response, url) {
  const code = (url.searchParams.get('code') || '').replace(/\D/g, '');
  let error = '';
  if (paired(request)) { response.writeHead(303, { ...headers, Location: '/' }); return response.end(); }
  if (code) {
    const live = pairing && Date.now() < pairing.expires;
    if (live && code.length === 6 && timingSafeEqual(Buffer.from(code), Buffer.from(pairing.code))) {
      response.writeHead(303, { ...headers, Location: '/', 'Set-Cookie': `jaxels_spot=${spotToken}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax` });
      return response.end();
    }
    // Five wrong tries end the code, so it cannot be guessed; the Spot shows a fresh one next time.
    if (live && ++pairing.attempts >= 5) pairing = null;
    error = pairing && Date.now() < pairing.expires ? 'That code did not match. Check the code on the Spot.' : 'That code has expired. Open the browser panel on the Spot again for a new one.';
  }
  response.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
  response.end(PAIR_PAGE(error));
}

async function api(request, response, url) {
  const action = `${request.method} ${url.pathname}`;
  // The Spot's browser panel: only the Spot itself (this machine) may create or end a pairing code.
  if (action === 'POST /api/pairing/start' || action === 'POST /api/pairing/stop') {
    if (!lan || !loopback(request.socket.remoteAddress)) return json(response, 403, { error: 'Pairing is only available on the Spot.' });
    if (action.endsWith('stop')) { pairing = null; return json(response, 200, {}); }
    pairing = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expires: Date.now() + 10 * 60_000, attempts: 0 };
    const address = lanAddress();
    return json(response, 200, { code: pairing.code, address, port, url: address ? `http://${address}:${port}/pair?code=${pairing.code}` : '' });
  }
  // The baby monitor: a paired phone listens (GET /api/monitor/listen, 16 kHz 16-bit mono PCM as it comes); the Spot's
  // own page sends what its microphone hears while someone listens (POST /api/monitor/sound, from this device only).
  // Off until turned on in Settings; the Spot shows a mark while anyone listens; muting the Spot stops the sound.
  // The morning briefing after the Stop button or a tap ended an alarm (public/app.mjs): its words, said by the page.
  if (action === 'POST /api/morning') {
    if (!briefingOn(store.config) || lastRang?.briefed) return json(response, 200, { text: '' });
    if (lastRang) lastRang.briefed = true;
    const said = await briefing(store.config);
    // The page says these words itself: without the face cues ([[happy]]) that turns carry.
    return json(response, 200, { ...said, text: said.text.replace(/\[\[[^\]]*\]\]\s*/g, '') });
  }
  if (action === 'GET /api/monitor/listen') {
    if (!store.config.monitor?.on) return json(response, 403, { error: 'Turn on the baby monitor in Settings first.' });
    if (monitorListeners.size >= 4) return json(response, 429, { error: 'Four phones are listening already.' });
    response.writeHead(200, { ...headers, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Sample-Rate': '16000', 'X-Accel-Buffering': 'no' });
    response.flushHeaders?.();
    monitorListeners.add(response);
    toPages('monitor', { listeners: monitorListeners.size });
    const leave = () => { if (monitorListeners.delete(response)) toPages('monitor', { listeners: monitorListeners.size }); };
    request.on('close', leave); response.on('close', leave);
    return;
  }
  if (action === 'POST /api/monitor/sound') {
    if (!loopback(request.socket.remoteAddress)) return json(response, 403, { error: 'Only the Spot sends its sound.' });
    const pcm = Buffer.from(string((await body(request)).pcm, 20_000), 'base64');
    // In a call the microphone goes to it (lib/sip.mjs), monitor or not.
    if (sip.micPcm(pcm) && !monitorListeners.size) return json(response, 200, { listeners: 0, call: true });
    if (store.config.monitor?.on) for (const listener of monitorListeners) if (!listener.destroyed && listener.writableLength < 256_000) listener.write(pcm);
    return json(response, 200, { listeners: monitorListeners.size });
  }
  if (action === 'GET /api/events') {
    const id = url.searchParams.get('client');
    if (!/^[0-9a-f-]{36}$/i.test(id || '') || sessions.size >= 12 && !sessions.has(id)) return json(response, 400, { error: 'Too many or invalid sessions.' });
    const previous = sessions.get(id);
    if (previous) previous.response.end();
    response.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const before = previous || resting.get(id);
    const session = { response, history: before?.history || [], historyKey: before?.historyKey, homeConfig: before?.homeConfig, answeredAt: before?.answeredAt,
      preread: before?.preread, local: loopback(request.socket.remoteAddress) };
    resting.delete(id);
    sessions.set(id, session); send(session, 'connected');
    response.on('close', () => {
      clean(session);
      if (sessions.get(id) !== session) return;
      sessions.delete(id);
      resting.set(id, { history: session.history, historyKey: session.historyKey, homeConfig: session.homeConfig, answeredAt: session.answeredAt, preread: session.preread });
      if (resting.size > 12) resting.delete(resting.keys().next().value);
    });
    return;
  }
  if (action === 'GET /api/state') return json(response, 200, { setup: setupState(store.config), settings: store.publicConfig(), expressions: store.expressions(), alarms: store.alarms(), memory: store.memory(), hasAlarmSound: store.hasSound(), sounds: store.sounds(), internet: internet.status(), spotify: { available: spotify.available(), now: spotify.now() }, airplay: { on: Boolean(airplay.port), now: airplay.now() }, mqtt: { connected: haMqtt.connected }, esphome: { connected: esphome.connected, satellite: esphome.satellite, bluetooth: { able: bluetoothHeard.able, listening: esphome.bluetoothWanted, scanning: bluetoothHeard.scanning && Date.now() - bluetoothHeard.at < 15_000, devices: [...bluetoothSeen.values()].filter((at) => Date.now() - at < 60_000).length, connect: bluetoothHeard.connect, linked: esphome.linked, problem: bluetoothHeard.problem } }, wakeWords: Object.fromEntries(Object.entries(WAKE_WORDS).map(([word, about]) => [word, { name: about.name }])) });
  if (action === 'GET /api/alarm-sound') {
    const sound = store.sound(url.searchParams.get('kind') || 'alarm');
    if (!sound) return json(response, 404, { error: 'No custom alarm sound.' });
    response.writeHead(200, { ...headers, 'Content-Type': sound.mime, 'Content-Length': sound.data.length });
    return response.end(Buffer.from(sound.data));
  }
  if (action === 'GET /api/wifi') return json(response, 200, lan ? await askSpot('wifi-list') : { unavailable: "The PC simulator uses this computer's own network. On the Spot, its Wi-Fi networks show here." });
  if (action === 'GET /api/home-server/check') return json(response, 200, { parts: await checkHome(store.config) });
  if (action === 'GET /api/models') return json(response, 200, { models: await listModels(getProvider(store.config, url.searchParams.get('provider') || store.config.provider)) });
  // Setup (lib/setup.mjs): the finding and checking that the settings page's Assistant section asks for.
  if (action === 'GET /api/setup/discover') return json(response, 200, { servers: await discover() });
  if (action === 'POST /api/setup/models') return json(response, 200, await modelChoices(store.config, await body(request), AbortSignal.timeout(15_000)));
  if (action === 'POST /api/setup/check') {
    const parts = await checkAll(store.config, { online: internet.online() });
    report.checked(parts);
    return json(response, 200, { parts });
  }
  // A problem report: shown on the settings page for the tester to read and copy; never sent anywhere by Axel.
  if (action === 'GET /api/report') return json(response, 200, { text: await report.text() });
  if (action === 'POST /api/report/page') {
    if (!loopback(request.socket.remoteAddress)) return json(response, 403, { error: 'Only the Spot\'s own page reports its errors.' });
    report.page(await body(request)); return json(response, 200, {});
  }
  if (action === 'POST /api/settings' || action === 'POST /api/setup') {
    const previousCreative = store.config.allow_ai_custom_animations;
    const before = JSON.stringify(store.config.internet);
    // POST /api/setup: the one choice (Cloud with a service and key, or Local with the home server) becomes every
    // detailed setting at once (setupPatch).
    const asked = await body(request);
    const input = action === 'POST /api/setup' ? setupPatch(store.config, asked) : asked;
    const settings = store.save(input);
    if (JSON.stringify(store.config.internet) !== before) void internet.changed();
    spotify.apply(); airplay.apply(); haMqtt.apply(); applyEsphome(); sip.apply(); if (process.env.JAXELS_PREFLIGHT !== '1') snapcast.apply();
    toPages('settings', { player: settings.player, wakeNeedsHey: settings.wakeNeedsHey, bedtime: settings.bedtime, wakeSensitivity: settings.wakeSensitivity, language: settings.language, wakeWords: settings.wakeWords, photos: store.publicConfig().photos, look: settings.look, soundPack: settings.soundPack, voiceLevel: settings.voiceLevel });
    // Baby monitor turned off: whoever listens is let go.
    if (!settings.monitor?.on && monitorListeners.size) { for (const listener of monitorListeners) listener.end(); monitorListeners.clear(); toPages('monitor', { listeners: 0 }); }
    // The music player's look changes nothing a conversation depends on: saving only that leaves the turns alone.
    if (Object.keys(input || {}).some((key) => key !== 'player')) for (const current of sessions.values()) {
      clean(current); current.realtime = null; current.wake = null;
      if (previousCreative !== settings.allow_ai_custom_animations) current.history = [];
    }
    return json(response, 200, { settings, setup: setupState(store.config) });
  }
  if (action === 'POST /api/audio') {
    const session = sessionFrom(url);
    const data = await bytes(request, 48_000);
    if (data.length % 2) throw new Error('Audio must be mono PCM16.');
    if (url.searchParams.get('target') === 'wake') session.wake?.send(data);
    else session.realtime?.push(data);
    return json(response, 200, {});
  }
  // Doom's shareware episode, fetched from id Software's archive the first time and kept (lib/doom.mjs).
  if (request.method === 'GET' && url.pathname === '/api/doom/wad') return serveWad(directory, request, response, (text) => toPages('log', { text }));
  // A song's audio or cover, from the home server's music service (lib/music.mjs).
  const relay = /^\/api\/music\/(audio|art)\/([\w-]{11})$/.exec(url.pathname);
  if (request.method === 'GET' && relay) return relayMusic(store.config, relay[1], relay[2], request, response, headers);
  // What was cast (lib/dlna.mjs): its sound and cover.
  // Browsers may send the ^ as %5E.
  const fromCast = /^\/api\/music\/(audio|art)\/(?:\^|%5[Ee])(\d{1,9})$/.exec(url.pathname);
  if (request.method === 'GET' && fromCast) return relayCast(fromCast[1], `^${fromCast[2]}`, request, response);
  // AirPlay's sound and the song's cover (lib/airplay.mjs).
  const fromAirplay = /^\/api\/music\/(audio|art)\/(?:!|%21)(\d{1,9})$/.exec(url.pathname);
  if (request.method === 'GET' && fromAirplay) return fromAirplay[1] === 'audio' ? airplay.listen(request, response, headers) : airplay.art(`!${fromAirplay[2]}`, response, headers);
  if (action === 'POST /api/airplay/hold') { const input = await body(request); return json(response, 200, { reached: await airplay.hold(input.hold === true) }); }
  if (action === 'POST /api/airplay/control') { const input = await body(request); return json(response, 200, { reached: await airplay.control(String(input.action || '')) }); }
  if (action === 'POST /api/airplay/stop') { await airplay.release(); return json(response, 200, {}); }
  // Snapcast's sound, as timed chunks (lib/snapcast.mjs): the newest page to ask gets it.
  if (action === 'GET /api/snapcast/stream') {
    if (snapListener && snapListener !== response) snapListener.end();
    snapListener = response;
    response.writeHead(200, { ...headers, 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
    response.flushHeaders?.();
    response.on('close', () => { if (snapListener === response) snapListener = null; });
    return;
  }
  if (action === 'GET /api/snapcast') return json(response, 200, snapcast.state());
  if (action === 'POST /api/snapcast/hold') { const input = await body(request); snapcast.hold(input.hold === true); return json(response, 200, {}); }
  if (action === 'POST /api/snapcast/stop') { snapcast.hold(true); toPages('snapcast', { action: 'stop' }); return json(response, 200, {}); }
  // Spotify's sound and the song's cover (lib/spotify.mjs).
  const fromSpotify = /^\/api\/music\/(audio|art)\/(@[A-Za-z0-9]{1,40})$/.exec(url.pathname);
  if (request.method === 'GET' && fromSpotify) return fromSpotify[1] === 'audio' ? spotify.listen(request, response, headers) : spotify.art(fromSpotify[2], response, headers);
  if (action === 'POST /api/spotify/hold') { const input = await body(request); spotify.hold(input.hold === true); return json(response, 200, {}); }
  if (action === 'POST /api/spotify/stop') { spotify.release(); return json(response, 200, {}); }
  if (action === 'POST /api/alarm/snooze') {
    const input = await body(request), minutes = Math.round(Number(input.minutes) || 9);
    if (!(minutes >= 1 && minutes <= 60)) return json(response, 400, { error: 'Snooze for 1 to 60 minutes.' });
    return json(response, 200, { reply: snoozeAlarm(string(input.label, 160), minutes).replace(/\[\[[^\]]*\]\]\s*/g, '') });
  }
  // A radio station's or a podcast episode's sound or picture (lib/radio.mjs).
  const stream = /^\/api\/music\/(audio|art)\/(~[a-z0-9]{6,16})$/.exec(url.pathname);
  if (request.method === 'GET' && stream) return relayStream(stream[1], stream[2], request, response, headers);
  // Glance screens (lib/glance.mjs): their data, the map and radar pictures, and a tap on a home tile.
  // Lato and Rubik for the look (public/look.mjs): Android lists them in /product/fonts, but the WebView does not offer
  // them by name, so the page loads them from here. Only these six files; elsewhere (a PC) it is 404 and a local font stands in.
  const font = /^\/api\/fonts\/((?:Lato|Rubik)-(?:Regular|Medium|Bold)\.ttf)$/.exec(url.pathname);
  if (request.method === 'GET' && font) {
    try { const body = readFileSync(`/product/fonts/${font[1]}`); response.writeHead(200, { ...headers, 'content-type': 'font/ttf', 'cache-control': 'max-age=604800' }); return response.end(body); }
    catch { return json(response, 404, { error: 'This font is not on this device.' }); }
  }
  // Calls (lib/sip.mjs): the state, and answer, hang up, mute or call from the screen or the phone.
  if (action === 'GET /api/calls') return json(response, 200, sip.state());
  if (action === 'GET /api/reply-on') return json(response, 200, { players: homeReady(store.config.home) ? await elsewhere.players().catch(() => []) : [] });
  if (action === 'GET /api/dashboard') return json(response, 200, { ready: dashboards.ready(), url: `http://localhost:${dashboards.port}/${dashboardPath(url.searchParams.get('name'))}` });
  if (action === 'POST /api/calls') {
    const input = await body(request), what = string(input.action, 12);
    if (what === 'answer') return json(response, 200, { ok: sip.answer() });
    if (what === 'hangup') return json(response, 200, { ok: await sip.hangUp() });
    if (what === 'mute') return json(response, 200, { ok: sip.mute(input.on === true) });
    if (!store.config.calls?.on) return json(response, 400, { error: 'Turn calls on in Settings first.' });
    if (what === 'help') return json(response, 200, await Promise.race([sip.help(), new Promise((r) => setTimeout(() => r({ started: true }), 400))]));
    if (what === 'call') return json(response, 200, await Promise.race([sip.dial(string(input.who, 120), { dropIn: input.dropIn === true }), new Promise((r) => setTimeout(() => r({ started: true }), 400))]));
    if (what === 'devices') return json(response, 200, { devices: await otherJaxels() });
    return json(response, 400, { error: 'Unknown call action.' });
  }
  // The photo frame (lib/photos.mjs): the list, one photo, a photo from the phone, removing and hiding them, and Home
  // Assistant's media folders for Settings.
  if (action === 'GET /api/photos') return json(response, 200, { ...await framePhotos(photoStore, store.config, AbortSignal.timeout(12_000)), kept: photoStore.list().length });
  if (action === 'GET /api/photos/folders') {
    try { return json(response, 200, { folders: await homeFolderList(store.config.home, url.searchParams.get('at') || '', AbortSignal.timeout(12_000)) }); }
    catch (error) { return json(response, 400, { error: message(error) }); }
  }
  const photo = /^\/api\/photos\/(k|i|h)-([a-f0-9-]{16,36})$/.exec(url.pathname);
  if (request.method === 'GET' && photo) {
    const signal = AbortSignal.timeout(25_000);
    const found = photo[1] === 'k' ? { type: 'image/jpeg', body: photoStore.read(photo[2]) }
      : photo[1] === 'i' ? await immichPhoto(store.config.photos.immich, photo[2], signal).catch(() => null)
        : await homePhoto(store.config.home, `h-${photo[2]}`, signal).catch(() => null);
    if (!found?.body) { response.writeHead(404, headers); return response.end(); }
    response.writeHead(200, { ...headers, 'content-type': found.type, 'content-length': found.body.length, 'cache-control': 'max-age=3600' });
    return response.end(found.body);
  }
  if (action === 'POST /api/photos') {
    const input = await body(request);
    try {
      if (input.clear === true) photoStore.clear();
      else if (typeof input.remove === 'string') photoStore.remove(input.remove.replace(/^k-/, ''));
      else if (typeof input.hide === 'string') {
        const folder = input.folder === true ? homePhotoFolder(input.hide) : '';
        if (input.folder === true && !folder) throw new Error('Only photos from Home Assistant come from a folder.');
        const hidden = photoStore.hide(folder ? { folder } : { photo: input.hide });
        return json(response, 200, { kept: photoStore.list().length, hidden: hidden.photos.length + hidden.folders.length });
      } else if (input.unhide === true) photoStore.unhide();
      else photoStore.save(Buffer.from(string(input.jpeg, 1_300_000), 'base64'), string(input.taken, 10));
      return json(response, 200, { kept: photoStore.list().length });
    } catch (error) { return json(response, 400, { error: message(error), kept: photoStore.list().length }); }
  }
  // The alarms screen (public/glance.mjs): the alarms waiting, and changes made by touch.
  // Which swipe screens have something to show (public/glance.mjs leaves the others out, and asks for the town).
  if (action === 'GET /api/glance/ready') {
    const config = store.config, home = homeReady(config.home), place = Boolean(String(config.weather?.place || '').trim()) || home;
    return json(response, 200, { weather: place, radar: place, calendar: home || (config.calendars?.links || []).length > 0,
      alarms: alarmScreen().length > 0, todo: home || (config.lists || []).some((list) => list.items.some((item) => !item.done)), home });
  }
  // The town screen (public/glance.mjs): asked from the swipe screens, and a tap on Yes or No under the map.
  if (action === 'POST /api/town/ask') { town.askedAt = Date.now(); town.list = null; return json(response, 200, { text: 'Which town are you in?' }); }
  if (action === 'POST /api/town') {
    const input = await body(request), act = string(input.action, 10);
    if (!['yes', 'no', 'cancel'].includes(act)) return json(response, 400, { error: 'action is yes, no or cancel.' });
    try {
      const step = await townStep({ [act]: true });
      return json(response, 200, { ...step, reply: step.reply.replace(/\[\[[^\]]*\]\]\s*/g, '') });
    } catch (error) { return json(response, 200, { error: message(error) }); }
  }
  if (action === 'GET /api/glance/alarms') return json(response, 200, { alarms: alarmScreen() });
  if (action === 'POST /api/glance/alarm') {
    const input = await body(request), id = Number(input.id), what = string(input.action, 10);
    try {
      if (what === 'remove') store.removeAlarm(id);
      else if (what === 'on' || what === 'off') { if (!store.setAlarmsOn([id], what === 'on').length) throw new Error('That alarm is not waiting.'); }
      else if (what === 'skip') { if (!store.skipAlarm(id)) throw new Error('That alarm is not waiting.'); }
      else if (what === 'add' || what === 'change') {
        const hour = Number(input.hour), minute = Number(input.minute);
        if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error('Choose a time.');
        const days = Array.isArray(input.days) ? [...new Set(input.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : [];
        const repeat = tidyRepeat(days.join(',')), due = nextDue(repeat, hour, minute);
        // A change keeps the alarm (its id, label and switch), so Home Assistant's controls for it stay its own.
        if (what === 'change') { if (!store.changeAlarm(id, due, repeat)) throw new Error('That alarm is not waiting.'); }
        else store.schedule('alarm', 'alarm', due, repeat);
      } else throw new Error('Unknown change.');
      toPages('alarms_changed', {});
      return json(response, 200, { alarms: alarmScreen() });
    } catch (error) { return json(response, 200, { error: message(error), alarms: alarmScreen() }); }
  }
  // The lists screen (lib/todo.mjs): one list's things, and a tap that ticks one off.
  if (action === 'GET /api/glance/todo') {
    try { return json(response, 200, await todoScreen(store.config, string(url.searchParams.get('list'), 40))); }
    catch (error) { return json(response, 200, { error: message(error) }); }
  }
  if (action === 'POST /api/glance/todo') {
    const input = await body(request), name = string(input.list, 40), text = string(input.text, 120);
    try {
      const entity = homeReady(store.config.home) ? await homeTodo(haCall(store.config), name) : null;
      if (entity) {
        const item = (await homeTodoItems(haCall(store.config), entity)).find((had) => had.text === text);
        if (item) await haCall(store.config)('api/services/todo/update_item', { method: 'POST', body: { entity_id: entity, item: text, status: item.done ? 'needs_action' : 'completed' } });
      } else store.save({ lists: tickTodo(store.config.lists, name, text) });
      return json(response, 200, await todoScreen(store.config, name));
    } catch (error) { return json(response, 200, { error: message(error) }); }
  }
  const glance = /^\/api\/glance\/(weather|radar|calendar|home)$/.exec(url.pathname);
  if (request.method === 'GET' && glance) {
    const read = { weather: glanceWeather, radar: glanceRadar, calendar: glanceCalendar, home: glanceHome }[glance[1]];
    try { return json(response, 200, await read(store.config, AbortSignal.timeout(12_000), new Date(), ['week', 'month'].includes(url.searchParams.get('view')) ? url.searchParams.get('view') : 'day', string(url.searchParams.get('place') || '', 100))); }
    catch (error) { return json(response, 200, { error: message(error) }); }
  }
  const tile = /^\/api\/glance\/tile\/(base|radar)\/(?:([a-f0-9]{6,40})\/)?(\d{1,2})\/(\d{1,4})\/(\d{1,4})$/.exec(url.pathname);
  if (request.method === 'GET' && tile) {
    const found = await glanceTile(tile[1], tile[2] || '', Number(tile[3]), Number(tile[4]), Number(tile[5])).catch(() => null);
    if (!found) { response.writeHead(404, headers); return response.end(); }
    response.writeHead(200, { ...headers, 'content-type': found.type, 'content-length': found.body.length, 'cache-control': 'max-age=600' });
    return response.end(found.body);
  }
  if (action === 'POST /api/glance/toggle') {
    const input = await body(request);
    try { return json(response, 200, await glanceToggle(store.config, string(input.entity, 100), AbortSignal.timeout(8000))); }
    catch (error) { return json(response, 200, { error: message(error) }); }
  }
  // A Home Assistant camera's picture for the screen, refreshed by the page while it shows (lib/home-assistant.mjs).
  const camera = /^\/api\/home\/camera\/(camera\.[a-z0-9_]{1,80})$/.exec(url.pathname);
  if (request.method === 'GET' && camera) return sendCamera(store.config.home, camera[1], response, headers);
  if (action === 'POST /api/home/find') return json(response, 200, { found: await findHomeAssistant() });
  if (action === 'POST /api/home/test') {
    try { return json(response, 200, await homeTest(store.config.home, AbortSignal.timeout(10_000))); }
    catch (error) { return json(response, 200, { ok: false, error: message(error) }); }
  }
  // Pictures for the screen (lib/pictures.mjs): found by name, then passed through.
  if (action === 'GET /api/picture') return json(response, 200, await findPicture(store.config, string(url.searchParams.get('q'), 80)));
  const picture = /^[/]api[/]picture[/](\d{1,9})$/.exec(url.pathname);
  if (request.method === 'GET' && picture) return sendPicture(picture[1], response, headers);
  if (action === 'GET /api/music/lyrics') return json(response, 200, isStreamId(url.searchParams.get('id')) || isElsewhere(url.searchParams.get('id')) ? { synced: false, source: '', lines: [] } : await lyricsFor(store.config, url.searchParams.get('id')));
  if (request.method !== 'POST') return json(response, 404, { error: 'Unknown API endpoint.' });
  const input = await body(request);
  // The Spot's page answering askSpot; only this device's own page may.
  if (action === 'POST /api/spot-answer') {
    if (!loopback(request.socket.remoteAddress)) return json(response, 403, { error: 'Only the Spot answers this.' });
    spotAsks.get(string(input.id, 40))?.({ result: input.result && typeof input.result === 'object' ? input.result : {}, error: string(input.error, 300) });
    return json(response, 200, {});
  }
  // Home Assistant's Bluetooth proxy (lib/esphome.mjs): the launcher (BleProxy.java) sends what the Spot heard, about
  // twice a second while a Home Assistant listens, and asks every few seconds otherwise; the answer says whether to scan.
  if (action === 'POST /api/bluetooth/heard') {
    if (!loopback(request.socket.remoteAddress)) return json(response, 403, { error: 'Only the Spot sends this.' });
    const ads = [];
    for (const item of Array.isArray(input.ads) ? input.ads.slice(0, 400) : []) {
      if (!Array.isArray(item) || !/^[0-9A-F]{12}$/i.test(item[0]) || typeof item[3] !== 'string') continue;
      const data = Buffer.from(item[3], 'base64');
      if (data.length > 62) continue;
      ads.push({ address: parseInt(item[0], 16), rssi: Math.max(-127, Math.min(20, Math.round(Number(item[1]) || 0))), type: item[2] === 1 ? 1 : 0, data });
    }
    esphome.bluetooth(ads);
    const now = Date.now();
    for (const ad of ads) bluetoothSeen.set(ad.address, now);
    for (const [address, at] of bluetoothSeen) if (now - at > 60_000) bluetoothSeen.delete(address);
    const able = input.able === true, connect = able && input.connect === true, changed = able !== bluetoothHeard.able || connect !== bluetoothHeard.connect;
    bluetoothHeard = { at: now, scanning: input.scanning === true, able, connect, problem: string(input.problem, 200) };
    if (changed) applyEsphome(); // Home Assistant reconnects and sees the device as a Bluetooth proxy, or no longer
    return json(response, 200, { scan: able && store.config.esphome?.on === true && store.config.esphome?.bluetooth !== false && esphome.bluetoothWanted });
  }
  // Connections Home Assistant borrows (lib/esphome.mjs, BleGatt.java): the launcher posts what happened (events) and,
  // with wait, holds the request open until there are commands for it, 20 seconds at most.
  if (action === 'POST /api/bluetooth/gatt') {
    if (!loopback(request.socket.remoteAddress)) return json(response, 403, { error: 'Only the Spot sends this.' });
    gattAsked = Date.now();
    for (const event of Array.isArray(input.events) ? input.events.slice(0, 200) : []) if (event && typeof event === 'object') esphome.gattEvent(event);
    if (input.reset === true) esphome.dropAll(); // the launcher started afresh or Bluetooth went off: no connection is left
    if (input.wait === true && !gattCommands.length) {
      gattWaiter?.();
      await new Promise((done) => {
        const timer = setTimeout(finish, 20_000);
        function finish() { clearTimeout(timer); if (gattWaiter === finish) gattWaiter = null; done(); }
        gattWaiter = finish;
        response.once('close', finish);
      });
      gattAsked = Date.now();
    }
    return json(response, 200, { commands: input.wait === true ? gattCommands.splice(0) : [], lend: esphome.lendWanted });
  }
  // Join or forget a Wi-Fi network. The password goes to Android and is not kept or logged here.
  if (action === 'POST /api/wifi') {
    const ssid = typeof input.ssid === 'string' ? input.ssid : '';
    if (!ssid || Buffer.byteLength(ssid) > 32) throw new Error('Choose a network.');
    if (input.forget === true) return json(response, 200, await askSpot('wifi-forget', { ssid }));
    const password = typeof input.password === 'string' ? input.password : '';
    if (password && (password.length < 8 || password.length > 63)) throw new Error('A Wi-Fi password has 8 to 63 characters.');
    return json(response, 200, await askSpot('wifi-join', { ssid, password }, 15000));
  }
  if (action === 'POST /api/expression') return json(response, 200, input.remove ? { removed: store.removeExpression(input.name) } : store.saveExpression(input.name, input.spec));
  if (action === 'POST /api/memory') return json(response, 200, input.remove ? { removed: store.forget(input.name) } : store.remember(input.name, input.value));
  if (action === 'POST /api/alarm-sound') {
    const kind = string(input.kind, 12) || 'alarm';
    if (input.remove) store.removeSound(kind);
    else store.saveSound(string(input.mime, 32), Buffer.from(string(input.data, 2_670_000), 'base64'), kind);
    toPages('sounds', { sounds: store.sounds() });
    return json(response, 200, { saved: store.hasSound(kind), sounds: store.sounds() });
  }
  if (action === 'POST /api/music/state') {
    const track = input.track && typeof input.track === 'object' ? { id: string(input.track.id, 48), title: string(input.track.title, 120), artist: string(input.track.artist, 80) } : null;
    nowPlaying = track ? { track, playing: input.playing === true, position: Number(input.position) || 0, duration: Number(input.length) || 0, at: Date.now() } : null;
    dlna.changed(); haMqtt.changed(); esphome.changed();
    return json(response, 200, {});
  }
  if (action === 'POST /api/announced') { announcing.get(Number(input.id))?.(input.heard !== false); return json(response, 200, {}); }
  if (action === 'POST /api/music/more') return json(response, 200, { tracks: isStreamId(input.id) || isElsewhere(input.id) ? [] : await moreMusic(store.config, string(input.id, 16)) });
  if (action === 'POST /api/music/prepare') { if (!isStreamId(input.id) && !isElsewhere(input.id)) await prepareMusic(store.config, string(input.id, 16)); return json(response, 200, {}); }
  if (action === 'POST /api/alarm') {
    const due = input.seconds ? Date.now() + Number(input.seconds) * 1000 : Number(input.due);
    const result = input.remove ? { removed: store.removeAlarm(input.id) } : store.schedule(input.kind, input.label, due);
    haMqtt.changed();
    return json(response, 200, result);
  }
  // The launcher heard the wake word (WakeWord.java) and sent the 2 s around it: the home server's Whisper checks the
  // word is really in it, and the page stops listening if not (random wakes from a phone's videos, Dec 2026). Only
  // with a home server (on the network, not metered); without one, or when the check fails or is slow, the wake counts.
  if (action === 'POST /api/wake-check') {
    const config = store.config;
    if (!homeOn(config)) return json(response, 200, { checked: false });
    holdWordTiming(config);
    try {
      const said = await transcribe(withHome(config, { stt: true }), string(input.clip, 200_000), AbortSignal.timeout(3000));
      return json(response, 200, { checked: true, heard: wakeHeardFor(said, string(input.word, 40)) });
    } catch (error) { return json(response, 200, { checked: false, problem: message(error) }); }
  }
  const session = sessionFrom(url);
  const emit = (type, data) => send(session, type, data);
  if (action === 'POST /api/hear') { holdWordTiming(store.config); return json(response, 200, await hearEarly(session, input)); }
  if (action === 'POST /api/turn') { turnsRunning++; void turn(session, input).finally(() => { turnsRunning--; }); return json(response, 202, {}); }
  if (action === 'POST /api/interrupt') {
    session.turn?.abort(); session.realtime?.interrupt(Number(input.playedMs) || 0); session.camera?.abort();
    return json(response, 200, {});
  }
  if (action === 'POST /api/realtime/start') {
    if (session.realtime && !session.realtime.closed) return json(response, 200, {});
    const execute = createExecutor(store, emit, (q, sig) => cameraRequest(session, q, sig));
    const config = store.config;
    const opening = session.realtimeOpening ??= openRealtime(config, toolsFor(config), execute, emit, input.handsFree === true);
    try {
      const realtime = await opening;
      if (config !== store.config) { realtime.close(); return json(response, 409, { error: 'Settings changed. Start realtime listening again.' }); }
      session.realtime = realtime;
    } finally { if (session.realtimeOpening === opening) session.realtimeOpening = null; }
    if (session.response.destroyed) session.realtime.close();
    return json(response, 200, {});
  }
  if (action === 'POST /api/realtime/commit') { session.realtime?.commit(); return json(response, 200, {}); }
  if (action === 'POST /api/realtime/stop') { session.realtime?.close(); session.realtime = null; return json(response, 200, {}); }
  if (action === 'POST /api/wake/start') {
    session.wake?.close();
    session.wake = openVosk(store.config, { message(event) { if (event.ready) emit('wake_status', { enabled: true }); if (event.wake) emit('wake', {}); },
      error(error) { emit('error', { message: error.message }); emit('wake_status', { enabled: false }); } }, true);
    return json(response, 200, {});
  }
  if (action === 'POST /api/wake/stop') { session.wake?.close(); session.wake = null; return json(response, 200, {}); }
  if (action === 'POST /api/camera') {
    if (!session.camera || session.camera.id !== input.id) throw new Error('No matching camera request is open.');
    if (input.decline) session.camera.abort();
    else if (input.mime !== 'image/jpeg' || !/^[a-z0-9+/=]{20,820000}$/i.test(input.data || '')) throw new Error('Invalid camera frame.');
    else session.camera.resolve({ mime: input.mime, data: input.data });
    return json(response, 200, {});
  }
  if (action === 'POST /api/mic-mode') {
    if (!session.mic || session.mic.id !== input.id) throw new Error('No matching microphone request is open.');
    session.mic.answer(input.error ? { error: string(input.error, 200) } : { on: input.on === true, ...(input.on ? { note: 'It starts once you finish speaking. On the PC, pick "Spot Mic" as the microphone. Tapping the screen ends it.' } : {}) });
    return json(response, 200, {});
  }
  if (action === 'POST /api/tool') {
    const execute = createExecutor(store, emit, (q, sig) => cameraRequest(session, q, sig));
    return json(response, 200, await execute(string(input.name, 80), parseArguments(input.args)));
  }
  return json(response, 404, { error: 'Unknown API endpoint.' });
}

const server = createServer(async (request, response) => {
  try {
    const remote = !loopback(request.socket.remoteAddress), path = (request.url || '').split('?')[0];
    // Casting apps on the Wi-Fi talk to the speaker part without pairing, as to any network speaker (lib/dlna.mjs).
    if (path.startsWith('/dlna/')) return await dlna.handle(request, response);
    // A reply playing on another speaker fetches its sound here, by its random address (lib/elsewhere.mjs).
    if (path.startsWith('/reply/') && elsewhere.handle(request, response, path)) return;
    if (remote && lan && path === '/pair' && request.method === 'GET') return pairPage(request, response, new URL(request.url, 'http://jaxels.invalid'));
    if (!paired(request)) {
      // A browser that has not paired yet is sent to the code page; anything else is refused.
      if (remote && lan && request.method === 'GET' && !path.startsWith('/api/')) { response.writeHead(303, { ...headers, Location: '/pair' }); return response.end(); }
      return json(response, 403, { error: 'Pair this browser with the Spot first.' });
    }
    const host = request.headers.host;
    const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
    // A paired browser on the Wi-Fi uses the Spot's address. A rebinding page under another name never has the cookie.
    if (remote && /^(?:\d{1,3}\.){3}\d{1,3}:\d+$|^[a-z0-9-]+\.local:\d+$/i.test(host || '') && host.endsWith(`:${port}`)) hosts.push(host);
    const origin = request.headers.origin;
    if (!hosts.includes(host) || origin && !hosts.some((allowed) => origin === `http://${allowed}`) || request.headers['sec-fetch-site'] === 'cross-site') {
      return json(response, 403, { error: 'Open the simulator through its local address.' });
    }
    const url = new URL(request.url, `http://${host}`);
    if (url.pathname.startsWith('/api/')) return await api(request, response, url);
    if (!['GET', 'HEAD'].includes(request.method)) return json(response, 405, { error: 'Method not allowed.' });
    const pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const file = resolve(basePath, `.${pathname}`);
    if (!file.startsWith(basePath + sep) || !types[extname(file)]) return json(response, 404, { error: 'File not found.' });
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return json(response, 404, { error: 'File not found.' });
    const pageHeaders = pathname === '/shell.html' ? { ...headers, 'X-Frame-Options': 'SAMEORIGIN',
      'Content-Security-Policy': headers['Content-Security-Policy'].replace("frame-ancestors 'none'", "frame-ancestors 'self'") } : headers;
    response.writeHead(200, { ...pageHeaders, 'Content-Type': types[extname(file)], 'Content-Length': info.size });
    if (request.method === 'HEAD') response.end(); else createReadStream(file).pipe(response);
  } catch (error) {
    if (!response.headersSent) json(response, 400, { error: message(error) });
    else response.end();
  }
});

const timers = setInterval(() => {
  if (!sessions.size) return;
  for (const alarm of store.takeDue(Date.now())) {
    if (alarm.kind === 'alarm') lastRang = { label: alarm.label, at: Date.now() };
    for (const s of sessions.values()) send(s, 'alarm', { alarm });
  }
}, 500);
const keepAlive = setInterval(() => { for (const s of sessions.values()) send(s, 'heartbeat'); }, 17000);
// Just after each minute starts, when the time in the notes read ahead changes (keepNotesRead).
const nextMinute = () => 60_000 - (Date.now() % 60_000) + 1000;
let warmer = setTimeout(function tick() { keepNotesRead(); void warmHome().catch(() => {}); warmer = setTimeout(tick, nextMinute()); }, nextMinute());
server.listen(port, bindHost, () => {
  void internet.start();
  setTimeout(() => { void warmHome().catch(() => {}); }, 3000);
  console.log(`Axel running at http://localhost:${port}\nData directory: ${directory}\nPress Ctrl+C to stop.`);
  if (!lan) return;
  const addresses = Object.values(networkInterfaces()).flat().filter((item) => item?.family === 'IPv4' && !item.internal).map((item) => item.address);
  console.log(`Network access is on: http://${addresses[0] || 'this-address'}:${port}/ (pairing required).`);
  console.log('Browsers on this network can open Axel after pairing with the code from the browser panel.');
});
server.on('error', (error) => { console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Stop the old simulator or set JAXELS_PORT.` : error.message); process.exit(1); });
for (const event of ['SIGINT', 'SIGTERM']) process.on(event, () => {
  clearInterval(timers); clearInterval(keepAlive); clearTimeout(warmer);
  spotify.stop(); dlna.stop(); airplay.stop(); haMqtt.stop(); sip.stop(); dashboards.stop(); snapcast.stop();
  for (const session of sessions.values()) { clean(session); session.response.end(); }
  server.close(() => { store.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 1500).unref();
});
