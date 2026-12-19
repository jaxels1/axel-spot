import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { builtins, clamp, expressionName } from '../public/eye-dsl.mjs';
import { normalizeAnimation } from '../public/animation-dsl.mjs';
import { homeUrl } from './home-assistant.mjs';
import { albumIds } from './photos.mjs';
import { nextDue, tidyRepeat } from './alarms.mjs';
import { cleanLists } from './todo.mjs';
import { icalUrl } from './ical.mjs';
import { FONTS, THEMES } from '../public/look.mjs';
import { SOUND_PACKS } from '../public/sound-packs.mjs';

export const defaults = {
  provider: 'demo', mode: 'modular', personality: 'Be concise, curious, and friendly. You are Axel, a desk companion.',
  allow_ai_custom_animations: false,
  wakePhrase: 'hey computer', wakeNeedsHey: false, followUp: 5, language: 'en', vad: .016, popGate: true,
  providers: {
    openai: { key: '', model: 'gpt-4.1-mini', realtimeModel: 'gpt-realtime', voice: 'marin', api: 'responses' },
    gemini: { key: '', model: 'gemini-2.5-flash', realtimeModel: '', voice: 'Kore' },
    anthropic: { key: '', model: '' }, ollama: { url: 'http://127.0.0.1:11434', key: '', model: '' },
    custom: { url: 'http://127.0.0.1:1234/v1', key: '', model: '' },
  },
  stt: { service: 'browser', model: '', url: '', key: '' },
  tts: { service: 'browser', model: '', voice: '', url: '', key: '' },
  offline: { python: 'python', model: '' },
  search: { service: 'auto', key: '', model: 'gemini-3.5-flash-lite' },
  home: { url: '', key: '', transport: 'rest', allowed: [] },
  // Spotify Connect (lib/spotify.mjs): the Spot in the Spotify app, by this name.
  spotify: { on: true, name: 'Axel' },
  // AirPlay (lib/airplay.mjs): the Spot in iPhones' and Macs' speaker lists, by the same name.
  airplay: { on: true },
  // Glance screens (lib/glance.mjs): the town for the weather and rain map (blank: Home Assistant's home location), and
  // degrees: auto (Fahrenheit in the US and a few others), c or f.
  // at: where the town is, "latitude,longitude,country", kept when it was set by voice and checked on a map (lib/town.mjs).
  weather: { place: '', units: 'auto', at: '' },
  // Calendar links in iCal format (lib/ical.mjs), shown with Home Assistant's calendars.
  calendars: { links: [] },
  // The look (public/look.mjs): the eyes' colour theme and the screens' font.
  look: { theme: 'ice', font: 'sans-serif' },
  // Calls (lib/sip.mjs): a SIP account (optional), contacts ("help" ones get the help call), calls from other jaxels on
  // the Wi-Fi, and Drop In for jaxels with the same household key.
  // Home Assistant dashboards by name (lib/dashboard.mjs): [{ name, path }]; the first is "my dashboard".
  dashboards: [],
  // Snapcast (lib/snapcast.mjs): this Spot as a speaker of a Snapcast server; server '' looks for one on the network.
  snapcast: { on: false, server: '' },
  // Replies on another speaker (lib/elsewhere.mjs): a Home Assistant media_player, or '' for this Spot.
  replyOn: '',
  // "Stop" with no wake word while an alarm or timer rings (the launcher's StopWord).
  stopWord: true,
  calls: { on: false, sip: { server: '', user: '', key: '' }, contacts: [], fromDevices: true, dropIn: false, household: { key: '' } },
  // jaxels' short built-in sounds (public/sound-packs.mjs).
  soundPack: 'jaxels',
  // How loud the voice is next to music and sounds, in percent (20–100).
  voiceLevel: 100,
  // The photo frame (lib/photos.mjs): photos when idle, from the phone, Immich albums and Home Assistant's media.
  photos: { on: false, after: 5, every: 20, clock: true, memories: true, immich: { url: '', key: '', album: '' }, home: { on: false, folders: '', skip: '' } },
  // How loud an alarm or timer rings (public/ring.mjs): 0 the speaker's volume, else that percent while it rings
  // (an alarm set to 70 wakes you even if the speaker was turned down to 10 last night).
  ring: { alarm: 0, timer: 0 },
  // The baby monitor (server.mjs /api/monitor): off until turned on; then a paired phone can listen to the room.
  monitor: { on: false },
  // The morning briefing (lib/morning.mjs) after an alarm and on "good morning".
  morning: { briefing: true },
  // Routines taught by voice (lib/routines.mjs): [{ phrase, steps }].
  routines: [],
  // To-do and shopping lists by voice (lib/todo.mjs): [{ name, items: [{ text, done }] }].
  lists: [],
  // The Spot's wake words (lib/wake-words.mjs): up to two; the second can use the home server or the cloud.
  wakeWords: { words: [], second: 'same' },
  // Home Assistant over MQTT (lib/ha-mqtt.mjs): the broker Home Assistant uses, as mqtt://host:1883 (key: its password).
  mqtt: { url: '', username: '', key: '' },
  // jaxels as an ESPHome device (lib/esphome.mjs): Home Assistant finds it by itself. encryption: its key (base64 of 32
  // bytes), made when it is first turned on and shown in Settings, since Home Assistant asks for it. bluetooth: Home
  // Assistant may hear the Bluetooth devices nearby through the Spot (a Bluetooth proxy).
  esphome: { on: false, encryption: '', bluetooth: true },
  // The home server (see lib/home-server.mjs): cloud, never used for the assistant; local, always. auto, the older
  // default (the cloud, with the home server as its voice and backup), is still understood.
  homeServer: { use: 'cloud', url: '', chatModel: 'granite4:tiny-h', speechModel: 'Systran/faster-whisper-base.en', voice: 'speaches-ai/piper-en_US-ryan-medium' },
  // Where the internet comes from (lib/internet.mjs): home (the Spot's own Wi-Fi; Independent in settings) or relay (a
  // computer on USB). auto, the older default, is still understood.
  internet: { use: 'home', relay: 'http://127.0.0.1:3128' },
  // The music player screen (public/player-view.mjs): default, the square cover; vinyl, a spinning record (vinyl-view.mjs)
  // whose backlight follows the music when reactive is on.
  player: { style: 'default', reactive: true },
  // Bedtime (public/bedtime.mjs): from start to end the Spot goes dark while nothing is going on, with the screen fully
  // off (screen 'off'; 'dark' keeps it on, black, at its lowest level). A tap shows the time for a moment; the wake word,
  // alarms and music work as by day. On by default: a dark room was what a reviewer's comparison of these devices turned on.
  bedtime: { on: true, start: '22:00', end: '07:00', screen: 'off', clock: 'eyes', level: 'auto', sunrise: 20 },
  // How readily the wake word wakes jaxels (WakeWord.java): low, normal or high.
  wakeSensitivity: 'normal',
  webhooks: [],
};

const record = (x) => x && typeof x === 'object' && !Array.isArray(x);
export const string = (x, max = 3600) => typeof x === 'string' ? x.trim().slice(0, max) : '';

function mergeKnown(previous, incoming) {
  if (!record(incoming)) return previous;
  const result = { ...previous };
  for (const [key, value] of Object.entries(previous)) {
    if (!Object.hasOwn(incoming, key)) continue;
    const candidate = incoming[key];
    if (key === 'key') {
      if (incoming.clearKey === true) result[key] = '';
      else if (typeof candidate === 'string' && candidate.trim()) result[key] = string(candidate, 4096);
    } else if (record(value)) result[key] = mergeKnown(value, candidate);
    else if (Array.isArray(value) && Array.isArray(candidate)) result[key] = candidate.slice(0, 24);
    else if (typeof candidate === typeof value) result[key] = typeof candidate === 'string' ? string(candidate, 4096) : candidate;
  }
  return result;
}

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (!record(value)) return value;
  const copy = Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'key').map(([key, child]) => [key, redact(child)]));
  if (Object.hasOwn(value, 'key')) { copy.key = ''; copy.hasKey = Boolean(value.key); }
  return copy;
}

// Your own sounds: alarms, timers and reminders ring with them; the others replace jaxels' short sounds (public/audio.mjs):
// wake (it heard its name), volume (the volume changed), done (it stopped listening), announce (before an announcement).
export const SOUND_KINDS = ['alarm', 'timer', 'reminder', 'wake', 'volume', 'done', 'announce'];
const soundKind = (kind) => { if (!SOUND_KINDS.includes(kind)) throw new Error(`Sounds are for ${SOUND_KINDS.join(', ')}.`); return kind; };

export function openStore(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'jaxels.sqlite'));
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id = 1), value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS expression (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memory (name TEXT PRIMARY KEY, value TEXT NOT NULL, edited_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS alarm_sound (id INTEGER PRIMARY KEY CHECK(id = 1), mime TEXT NOT NULL, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS sound (kind TEXT PRIMARY KEY CHECK(kind IN ('alarm', 'timer', 'reminder')), mime TEXT NOT NULL, data BLOB NOT NULL);
    -- Your own sounds, every kind (SOUND_KINDS); checked in code so a new kind needs no new table.
    CREATE TABLE IF NOT EXISTS sounds (kind TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL);
    -- The one custom sound of before Dec 9 2026 becomes the alarm's; the first table of Dec 9 moves over.
    INSERT OR IGNORE INTO sounds (kind, mime, data) SELECT 'alarm', mime, data FROM alarm_sound;
    INSERT OR IGNORE INTO sounds (kind, mime, data) SELECT kind, mime, data FROM sound;
    DELETE FROM alarm_sound; DELETE FROM sound;
    CREATE TABLE IF NOT EXISTS alarm (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, label TEXT NOT NULL,
      due INTEGER NOT NULL, fired INTEGER NOT NULL DEFAULT 0);
  `);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  // Repeating alarms (lib/alarms.mjs): added after the first installs, so older data gets the column here.
  try { db.exec("ALTER TABLE alarm ADD COLUMN repeat TEXT NOT NULL DEFAULT ''"); } catch {}
  // An alarm turned off (for a trip) keeps its time and days but does not ring until turned on again.
  try { db.exec('ALTER TABLE alarm ADD COLUMN off INTEGER NOT NULL DEFAULT 0'); } catch {}
  const stored = get('SELECT value FROM settings LIMIT 1');
  let config = mergeKnown(structuredClone(defaults), stored ? JSON.parse(stored.value) : {});
  // jaxels became Axel: a personality still on the old default takes the new one (a written one is kept).
  if (config.personality === 'Be concise, curious, and friendly. You are the jaxels desk companion.') config.personality = defaults.personality;
  return {
    get config() { return config; },
    publicConfig() { return redact(config); },
    save(input) {
      const next = mergeKnown(config, input);
      if (!['demo', ...Object.keys(defaults.providers)].includes(next.provider)) throw new Error('Invalid provider.');
      if (!['modular', 'realtime'].includes(next.mode)) throw new Error('Invalid voice mode.');
      if (!['auto', 'searxng', 'gemini', 'brave', 'tavily', 'duckduckgo'].includes(next.search.service)) throw new Error('Invalid search provider.');
      next.vad = clamp(Number.isFinite(next.vad) ? next.vad : defaults.vad, .005, .16);
      next.webhooks = next.webhooks.filter(record).map((hook, index) => {
        const id = expressionName(hook.id);
        const previous = config.webhooks.find((item) => item.id === id);
        if (!['http', 'mqtt'].includes(hook.kind || 'http')) throw new Error(`Invalid webhook type for ${id}.`);
        return { id, kind: hook.kind || 'http', url: string(hook.url, 1024), topic: string(hook.topic, 180),
          method: ['POST', 'PUT', 'PATCH'].includes(hook.method) ? hook.method : 'POST',
          key: hook.clearKey ? '' : string(hook.key, 4096) || previous?.key || '',
          username: string(hook.username, 120), label: string(hook.label, 100) || `Webhook ${index + 1}` };
      });
      // The home server is one address on this network; blank fields fall back to the defaults.
      if (next.homeServer.url && !/^(https?:\/\/)?[\w.-]+(:\d+)?\/?$/i.test(next.homeServer.url)) throw new Error('Enter the home server as an address like 192.168.1.20.');
      for (const field of ['chatModel', 'speechModel', 'voice']) next.homeServer[field] ||= defaults.homeServer[field];
      // An unknown choice keeps the one before.
      if (!['auto', 'local', 'cloud'].includes(next.homeServer.use)) next.homeServer.use = config.homeServer.use;
      if (!['auto', 'home', 'relay'].includes(next.internet.use)) next.internet.use = config.internet.use;
      if (!['default', 'vinyl'].includes(next.player.style)) next.player.style = 'default';
      const clock = (value, fallback) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback;
      next.bedtime.start = clock(next.bedtime.start, config.bedtime.start); next.bedtime.end = clock(next.bedtime.end, config.bedtime.end);
      if (!['off', 'dark', 'clock'].includes(next.bedtime.screen)) next.bedtime.screen = config.bedtime.screen;
      if (!['eyes', 'red', 'moon', 'hands'].includes(next.bedtime.clock)) next.bedtime.clock = config.bedtime.clock || 'eyes';
      // The night clock's brightness: 'auto' or a step '1' to '10' (text, like the default).
      if (!/^(auto|[1-9]|10)$/.test(String(next.bedtime.level))) next.bedtime.level = config.bedtime.level ?? 'auto';
      // Sunrise before an alarm (public/bedtime.mjs): its minutes, or 0 for none.
      if (![0, 10, 20, 30].includes(Number(next.bedtime.sunrise))) next.bedtime.sunrise = config.bedtime.sunrise ?? 20;
      next.bedtime.sunrise = Number(next.bedtime.sunrise);
      if (!['low', 'normal', 'high'].includes(next.wakeSensitivity)) next.wakeSensitivity = config.wakeSensitivity;
      next.photos.after = Math.min(120, Math.max(1, Math.round(Number(next.photos.after)) || 5));
      next.photos.every = Math.min(600, Math.max(5, Math.round(Number(next.photos.every)) || 20));
      next.photos.immich.url = string(next.photos.immich.url, 200).trim();
      next.photos.immich.album = albumIds(next.photos.immich.album).join('\n') || string(next.photos.immich.album, 64).trim();
      next.photos.memories = next.photos.memories !== false;
      next.photos.home = { on: next.photos.home?.on === true, folders: string(next.photos.home?.folders, 2000).split(/\n/).map((l) => l.trim()).filter(Boolean).slice(0, 10).join('\n'),
        skip: string(next.photos.home?.skip, 1000).split(/\n/).map((l) => l.trim()).filter(Boolean).slice(0, 30).join('\n') };
      if (next.photos.home.folders.split('\n').some((line) => /(^|\/)\.\.(\/|$)/.test(line))) throw new Error('A Home Assistant folder cannot go up with "..".');
      if (next.photos.immich.url && !/^https?:\/\/[^\s/]+/i.test(next.photos.immich.url)) throw new Error('Enter Immich as an address like http://192.168.1.20:2283.');
      if (next.photos.immich.album && !albumIds(next.photos.immich.album).length) throw new Error("The album id is the long code at the end of the album's address in Immich.");
      next.voiceLevel = Math.round(Math.min(100, Math.max(20, Number(next.voiceLevel) || 100)));
      next.dashboards = (Array.isArray(next.dashboards) ? next.dashboards : []).slice(0, 8).map((d) => ({ name: String(d?.name || '').trim().slice(0, 40), path: String(d?.path || '').trim().replace(/^\/+/, '').slice(0, 120) }))
        .filter((d) => d.name && /^[\w./?=&-]+$/.test(d.path));
      next.stopWord = next.stopWord !== false;
      next.replyOn = /^media_player\.[a-z0-9_]{1,80}$/.test(String(next.replyOn || '')) ? next.replyOn : '';
      next.snapcast = { on: next.snapcast?.on === true, server: /^[a-z0-9.-]{1,120}(?::\d{1,5})?$/i.test(String(next.snapcast?.server || '').trim()) ? String(next.snapcast.server).trim() : '' };
      next.calls.contacts = (Array.isArray(next.calls.contacts) ? next.calls.contacts : []).slice(0, 20).map((c) => ({
        name: String(c?.name || '').trim().slice(0, 40), to: String(c?.to || '').trim().slice(0, 120), help: c?.help === true })).filter((c) => c.name && c.to);
      for (const c of next.calls.contacts) if (!/^(?:sip:[^\s@]+@[\w.-]+(?::\d+)?|\+?[\d\s-]{3,20}|[\w.-]{1,40})$/i.test(c.to)) throw new Error(`"${c.to}" is not a phone number or a SIP address (sip:name@server).`);
      if (next.calls.sip.server && !/^[\w.-]+(?::\d{1,5})?$/.test(String(next.calls.sip.server).trim())) throw new Error('Enter the phone system as a name or address, like pbx.local or 192.168.1.5:5060.');
      if (!Object.hasOwn(SOUND_PACKS, next.soundPack)) next.soundPack = config.soundPack || 'jaxels';
      if (!Object.hasOwn(THEMES, next.look.theme)) next.look.theme = config.look?.theme || 'ice';
      if (!Object.hasOwn(FONTS, next.look.font)) next.look.font = config.look?.font || 'sans-serif';
      next.calendars.links = (Array.isArray(next.calendars.links) ? next.calendars.links : []).map((link) => string(link, 400).trim()).filter(Boolean).slice(0, 6);
      for (const link of next.calendars.links) { try { icalUrl(link); } catch { throw new Error(`"${link.slice(0, 60)}" is not a calendar link. It starts with https:// or webcal://.`); } }
      next.weather.place = string(next.weather.place, 80).replace(/[^\p{L}\p{N} ,.'’-]+/gu, '').trim();
      // A town typed in Settings is looked up by name again; the spot found by voice goes with the old name.
      if (next.weather.place !== String(config.weather?.place || '').trim() && typeof input?.weather?.at !== 'string') next.weather.at = '';
      if (!/^-?\d{1,2}(?:\.\d+)?,-?\d{1,3}(?:\.\d+)?,[A-Z]{0,2}$/.test(next.weather.at) || !next.weather.place) next.weather.at = '';
      if (!['auto', 'c', 'f'].includes(next.weather.units)) next.weather.units = config.weather?.units || 'auto';
      for (const kind of ['alarm', 'timer']) { const n = Math.round(Number(next.ring[kind])); next.ring[kind] = n >= 10 && n <= 100 ? n : 0; }
      next.mqtt.url = string(next.mqtt.url, 200).trim();
      next.esphome.on = next.esphome.on === true;
      next.esphome.bluetooth = next.esphome.bluetooth !== false;
      if (!/^[A-Za-z0-9+/]{43}=$/.test(next.esphome.encryption)) next.esphome.encryption = config.esphome?.encryption || '';
      if (input?.esphome?.newKey === true || (next.esphome.on && !next.esphome.encryption)) next.esphome.encryption = randomBytes(32).toString('base64');
      next.wakeWords.words = [...new Set(next.wakeWords.words.filter((word) => typeof word === 'string' && /^[a-z_0-9]{2,20}$/.test(word)))].slice(0, 2);
      if (!['same', 'local', 'cloud', 'home'].includes(next.wakeWords.second)) next.wakeWords.second = 'same';
      next.lists = cleanLists(next.lists);
      next.routines = next.routines.filter((r) => record(r) && Array.isArray(r.steps))
        .map((r) => ({ phrase: string(r.phrase, 60).toLowerCase(), steps: r.steps.map((step) => string(step, 200)).filter(Boolean).slice(0, 8) }))
        .filter((r) => r.phrase && r.steps.length);
      if (next.mqtt.url && !/^mqtts?:\/\/[\w.-]+(:\d{1,5})?\/?$/i.test(next.mqtt.url)) throw new Error('Enter the MQTT broker as an address like mqtt://192.168.1.5:1883.');
      // A blank password keeps the one saved (the settings page never gets it back), unless clearKey asks to remove it.
      if (input?.mqtt && !input.mqtt.key && !input.mqtt.clearKey) next.mqtt.key = config.mqtt?.key || '';
      next.spotify.name = next.spotify.name.replace(/[^\p{L}\p{N} '’._-]+/gu, '').trim().slice(0, 40) || config.spotify.name || defaults.spotify.name;
      if (!/^http:\/\/[\w.-]+:\d{1,5}$/.test(next.internet.relay)) next.internet.relay = defaults.internet.relay;
      // Home Assistant as typed ("homeassistant.local") made whole: http and port 8123 (lib/home-assistant.mjs).
      if (next.home.url) { next.home.url = homeUrl(next.home.url); if (!next.home.url) throw new Error('Enter Home Assistant as an address like homeassistant.local or 192.168.1.20:8123.'); }
      next.home.allowed = next.home.allowed.map((entry) => string(entry, 96)).filter((entry) => /^[a-z_]+\.[a-z_]+$/.test(entry));
      run('INSERT INTO settings(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value', JSON.stringify(next));
      config = next;
      return this.publicConfig();
    },
    expressions() { return { ...builtins, ...Object.fromEntries(all('SELECT name,value FROM expression ORDER BY name').map(({ name, value }) => [name, JSON.parse(value)])) }; },
    expression(name) {
      name = expressionName(name);
      if (Object.hasOwn(builtins, name)) return builtins[name];
      const row = get('SELECT value FROM expression WHERE name=?', name);
      if (!row) throw new Error(`Expression ${name} does not exist.`);
      return JSON.parse(row.value);
    },
    saveExpression(name, value) {
      name = expressionName(name);
      if (Object.hasOwn(builtins, name)) throw new Error('Choose a name different from the built-in expressions.');
      const spec = normalizeAnimation(value);
      run('INSERT INTO expression VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value', name, JSON.stringify(spec));
      return { name, spec };
    },
    removeExpression(name) { return run('DELETE FROM expression WHERE name=?', expressionName(name)).changes > 0; },
    memory(query = '') {
      const pattern = `%${string(query, 120)}%`;
      return all('SELECT name,value,edited_at FROM memory WHERE name LIKE ? OR value LIKE ? ORDER BY edited_at DESC LIMIT 100', pattern, pattern);
    },
    remember(name, value) {
      name = string(name, 80); value = string(value, 1800);
      if (!name || !value) throw new Error('A memory needs a name and a value.');
      run('INSERT INTO memory VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, edited_at=excluded.edited_at', name, value, Date.now());
      return { name, value };
    },
    forget(name) { return run('DELETE FROM memory WHERE name=?', string(name, 80)).changes > 0; },
    alarms() { return all('SELECT * FROM alarm ORDER BY fired ASC,due ASC LIMIT 100'); },
    schedule(kind, label, due, repeat = '') {
      if (!['timer', 'alarm', 'reminder'].includes(kind) || !Number.isFinite(due) || due < Date.now() || due > Date.now() + 366*864e5) {
        throw new Error('Choose a future time within the next year.');
      }
      const every = kind === 'alarm' ? tidyRepeat(repeat) : '';
      const id = Number(run('INSERT INTO alarm(kind,label,due,repeat) VALUES(?,?,?,?)', kind, string(label, 160) || kind, Math.round(due), every).lastInsertRowid);
      return get('SELECT * FROM alarm WHERE id=?', id);
    },
    removeAlarm(id) { return run('DELETE FROM alarm WHERE id=?', Number(id)).changes > 0; },
    /** Changes a waiting alarm's time (and days) in place: it keeps its id, label and on or off. */
    changeAlarm(id, due, repeat) {
      if (!Number.isFinite(due) || due < Date.now()) throw new Error('Choose a future time.');
      return run('UPDATE alarm SET due=?, repeat=? WHERE id=? AND kind=? AND fired=0', Math.round(due), tidyRepeat(repeat), Number(id), 'alarm').changes > 0;
    },
    /** Skips one ringing: a repeating alarm moves on to its next day; a one-time alarm is removed. */
    skipAlarm(id) {
      const item = get('SELECT * FROM alarm WHERE id=? AND fired=0', Number(id));
      if (!item) return null;
      if (!item.repeat) { run('DELETE FROM alarm WHERE id=?', item.id); return { ...item, removed: true }; }
      const at = new Date(item.due), next = nextDue(item.repeat, at.getHours(), at.getMinutes(), item.due);
      if (!Number.isFinite(next)) return null;
      run('UPDATE alarm SET due=? WHERE id=?', next, item.id);
      return { ...item, due: next };
    },
    /** Turns alarms off without removing them, or back on (ids, or null for all). One turned on after its time had
     *  passed moves to its next time. The alarms changed. */
    setAlarmsOn(ids, on, now = Date.now()) {
      const changed = [];
      for (const item of all("SELECT * FROM alarm WHERE kind='alarm' AND fired=0")) {
        if ((ids && !ids.includes(item.id)) || Boolean(item.off) === !on) continue;
        if (!on) { run('UPDATE alarm SET off=1 WHERE id=?', item.id); changed.push({ ...item, off: 1 }); continue; }
        const at = new Date(item.due), due = item.due > now ? item.due : nextDue(item.repeat, at.getHours(), at.getMinutes(), now);
        if (!Number.isFinite(due)) continue;
        run('UPDATE alarm SET off=0, due=? WHERE id=?', due, item.id); changed.push({ ...item, off: 0, due });
      }
      return changed;
    },
    /** The timers, alarms and reminders due now, marked as fired; a repeating alarm is set again for its next day. */
    takeDue(now) {
      const due = all('UPDATE alarm SET fired=1 WHERE fired=0 AND off=0 AND due<=? RETURNING id,kind,label,due,repeat', now);
      for (const item of due) {
        if (!item.repeat) continue;
        const at = new Date(item.due), next = nextDue(item.repeat, at.getHours(), at.getMinutes(), Math.max(now, item.due));
        if (Number.isFinite(next)) run('UPDATE alarm SET due=?, fired=0 WHERE id=?', next, item.id);
      }
      return due;
    },
    // Your own sounds: one each for alarms, timers and reminders (a timer or reminder without its own uses the alarm's).
    sounds() { return all('SELECT kind FROM sounds ORDER BY kind').map((row) => row.kind); },
    hasSound(kind = 'alarm') { return Boolean(get('SELECT kind FROM sounds WHERE kind=?', soundKind(kind))); },
    sound(kind = 'alarm') { return get('SELECT mime,data FROM sounds WHERE kind=?', soundKind(kind)); },
    saveSound(mime, data, kind = 'alarm') {
      if (!/^audio\/(mpeg|mp3|mp4|aac|ogg|wav|x-wav|webm|flac|x-flac|x-m4a)$/i.test(mime) || data.length < 32 || data.length > 2_000_000) {
        throw new Error('Choose an MP3, WAV, M4A, Ogg, WebM, or FLAC file under 2 MB.');
      }
      run('INSERT INTO sounds VALUES(?,?,?) ON CONFLICT(kind) DO UPDATE SET mime=excluded.mime,data=excluded.data', soundKind(kind), mime, data);
    },
    removeSound(kind = 'alarm') { run('DELETE FROM sounds WHERE kind=?', soundKind(kind)); },
    close() { db.close(); },
  };
}
