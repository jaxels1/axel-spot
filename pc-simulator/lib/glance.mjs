// Glance screens (public/glance.mjs): things to look at on the round screen, opened by voice ("show the weather",
// "show the rain map", "what's on my calendar", "show my lights") or by swiping sideways on the face.
//   weather   now, the next 12 hours around the edge of the round screen at their clock positions, and 5 days
//             (Open-Meteo; the place is settings weather.place, else Home Assistant's home location)
//   radar     the rain map around home: the last hour of rain radar (RainViewer) over a dark map (CARTO, OpenStreetMap)
//   calendar  today and tomorrow, the week or the month, from Home Assistant's calendars and calendar links (lib/ical.mjs)
//   home      Home Assistant's lights, switches, fans, locks, covers, scenes and thermostats as tiles to tap, by area
// Map and radar pictures come through this server (/api/glance/tile/...), kept a while in memory, so the page needs no
// internet of its own (the Spot may reach it through the PC relay).
import { homeReady } from './home-assistant.mjs';
import { bearer, endpoint } from './providers.mjs';
import { plain } from './quick.mjs';
import { icalEvents } from './ical.mjs';
import { languageCode } from './language.mjs';
import { alertWords, weatherAlerts } from './weather-alerts.mjs';
import { readAt } from './town.mjs';

const TIMEOUT_MS = 8000;
const json = async (url, init = {}) => {
  const response = await fetch(url, { ...init, signal: init.signal || AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  return response.json();
};
const ha = (home, path, init = {}) => json(endpoint(home.url, path), { ...init, headers: { ...(init.headers || {}), ...bearer(home.key), 'content-type': 'application/json' } });

// What was said: a glance to open, or null. Only the plain asks; "weather in Paris" stays with the weather tool.
const ASKS = [
  ['radar', /^(?:show (?:me )?)?(?:the )?(?:rain|weather|radar) (?:map|radar)(?: please)?$|^show (?:me )?(?:the )?radar$|^where(?:'s| is) (?:the |it )?raining$/],
  ['weather', /^(?:show (?:me )?)?(?:the )?(?:weather|forecast)(?: (?:today|now|for today|this week|for the week|outside))?$|^what(?:'s| is) the (?:weather|forecast)(?: like)?(?: (?:today|now|outside|this week|tomorrow))?$|^how(?:'s| is) the weather(?: (?:today|now|outside))?$|^what(?:'s| is) it like outside$|^(?:do i need|should i (?:take|bring)) an umbrella(?: today)?$/],
  ['calendar', /^(?:show (?:me )?|open )?(?:my |the )?(?:calendar|agenda|schedule)(?: (?:today|for today|tomorrow|(?:for )?(?:this|the|next) (?:week|month)))?$|^what(?:'s| is) (?:on )?(?:my |the )?(?:calendar|agenda|schedule)(?: (?:today|for today|tomorrow|(?:for )?(?:this|the|next) (?:week|month)))?$|^what do i have (?:on )?(?:today|tomorrow|this afternoon|this evening|this week|next week|this month)$|^what(?:'s| is) next on my (?:calendar|schedule)$/],
  ['home', /^(?:show (?:me )?|open )(?:my |the )?(?:home|house|lights|devices|dashboard|switches|smart home)(?: dashboard| controls)?$/],
  ['alarms', /^(?:open|edit|change|show(?: me)?) (?:my |the )?alarms?(?: clock| list)?$|^alarms?$/],
];
export function glanceCommand(text) {
  // "the weather screen", "go to the calendar", "switch to the rain map page": the same as asking for it.
  const said = plain(text).replace(/\s+(?:screen|page|view)$/, '').replace(/^(?:go to|switch to|bring up|pull up|put up) (?:the |my )?/, 'show the ');
  for (const [kind, pattern] of ASKS) if (pattern.test(said)) return kind;
  return null;
}

// "What's the weather in Sunnyvale", "show me the weather in Tokyo", "weather for Paris tomorrow": that town's weather
// screen and line, without the model. Returns the town, or ''. Today only: "tomorrow" and later go to the model.
const IN_PLACE = /^(?:show (?:me )?|what(?:'s| is) |how(?:'s| is) )?(?:the )?(?:weather|forecast)(?: like)? (?:in|for|at) ([\p{L}][\p{L} .'-]{1,40}?)(?: (?:today|now|right now))?$/u;
export function weatherPlace(text) {
  const town = plain(text).match(IN_PLACE)?.[1]?.trim() || '';
  return /\b(?:tomorrow|week|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/.test(town) ? '' : town;
}

// Weather codes (WMO, as Open-Meteo gives them) in a few words and an icon name for the page.
export function sky(code) {
  if (code === 0) return ['Clear', 'clear'];
  if (code <= 2) return ['Partly cloudy', 'partly'];
  if (code === 3) return ['Cloudy', 'cloudy'];
  if (code === 45 || code === 48) return ['Fog', 'fog'];
  if (code >= 51 && code <= 57) return ['Drizzle', 'rain'];
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return [code >= 65 && code !== 80 && code !== 81 ? 'Heavy rain' : 'Rain', 'rain'];
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ['Snow', 'snow'];
  if (code >= 95) return ['Thunderstorms', 'storm'];
  return ['', 'cloudy'];
}

const FAHRENHEIT = new Set(['US', 'LR', 'MM', 'BS', 'BZ', 'KY', 'PW', 'FM', 'MH']);
const places = new Map();
const weatherCache = new Map(); // forecasts by place and units, for 10 minutes

/** Where home is: { name, latitude, longitude, country } from the setting, else Home Assistant's location. */
export async function homePlace(config, signal) {
  const typed = String(config.weather?.place || '').trim(), at = readAt(config.weather?.at);
  if (typed && at) return { name: typed.split(',')[0].trim(), latitude: at.latitude, longitude: at.longitude, country: at.country };
  if (typed) {
    const key = typed.toLowerCase();
    if (!places.has(key)) {
      const found = (await json(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: typed, count: 1, language: 'en' })}`, { signal })).results?.[0];
      if (!found) throw new Error(`I couldn't find ${typed} on the map. Check the town in Settings.`);
      places.set(key, { name: found.name, latitude: found.latitude, longitude: found.longitude, country: found.country_code || '', admin1: found.admin1 || '', admin2: found.admin2 || '', admin3: found.admin3 || '' });
    }
    return places.get(key);
  }
  if (homeReady(config.home)) {
    const about = await ha(config.home, 'api/config', { signal });
    if (Number.isFinite(about.latitude) && Number.isFinite(about.longitude)) return { name: String(about.location_name || 'Home'), latitude: about.latitude, longitude: about.longitude, country: String(about.country || '') };
  }
  throw new Error('Set your town in Settings (Weather) to see the weather here.');
}

/** A town by name, looked up once: { name, latitude, longitude, country }. */
async function findPlace(name, signal) {
  const key = String(name).trim().toLowerCase();
  if (!places.has(key)) {
    const found = (await json(`https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: String(name).trim(), count: 1, language: 'en' })}`, { signal })).results?.[0];
    if (!found) throw new Error(`I couldn't find ${String(name).trim()} on the map.`);
    if (places.size >= 100) places.delete(places.keys().next().value);
    places.set(key, { name: found.name, latitude: found.latitude, longitude: found.longitude, country: found.country_code || '', admin1: found.admin1 || '', admin2: found.admin2 || '', admin3: found.admin3 || '' });
  }
  return places.get(key);
}

/**
 * The weather glance: now, 12 hours and 5 days, in the units of home's country unless the setting says otherwise.
 * placeName: another town (what the assistant was asked about); away says it is not home, so the screen names it.
 */
export async function glanceWeather(config, signal, _now, _view, placeName = '') {
  let place, home = null, away = false;
  if (String(placeName || '').trim()) {
    place = await findPlace(placeName, signal);
    home = await homePlace(config, signal).catch(() => null);
    away = !home || Math.abs(home.latitude - place.latitude) + Math.abs(home.longitude - place.longitude) > 0.05;
  } else place = home = await homePlace(config, signal);
  const units = config.weather?.units === 'f' || (config.weather?.units !== 'c' && FAHRENHEIT.has((home || place).country)) ? 'f' : 'c';
  const key = `${place.latitude},${place.longitude},${units}`;
  const cached = weatherCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60_000) return { ...cached.data, away };
  const params = new URLSearchParams({ latitude: place.latitude, longitude: place.longitude, timezone: 'auto', forecast_days: 6,
    current: 'temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day,precipitation',
    hourly: 'temperature_2m,weather_code,precipitation_probability,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
    ...(units === 'f' ? { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph' } : {}) });
  // Warnings (lib/weather-alerts.mjs) come with the forecast; a large country feed still on its way joins this reading when it lands.
  const alertsSoon = weatherAlerts(place, { language: languageCode(config) }).catch(() => []);
  const data = await json(`https://api.open-meteo.com/v1/forecast?${params}`, { signal });
  // The hours from the current one on, as local "YYYY-MM-DDTHH:MM" times of the place.
  const nowHour = String(data.current.time).slice(0, 13);
  const start = Math.max(0, data.hourly.time.findIndex((time) => time.slice(0, 13) === nowHour));
  const hours = data.hourly.time.slice(start, start + 12).map((time, i) => ({ hour: Number(time.slice(11, 13)), temp: Math.round(data.hourly.temperature_2m[start + i]),
    icon: sky(data.hourly.weather_code[start + i])[1], rain: data.hourly.precipitation_probability[start + i] ?? 0, day: data.hourly.is_day[start + i] === 1 }));
  const days = data.daily.time.slice(0, 5).map((date, i) => ({ date, max: Math.round(data.daily.temperature_2m_max[i]), min: Math.round(data.daily.temperature_2m_min[i]),
    icon: sky(data.daily.weather_code[i])[1], rain: data.daily.precipitation_probability_max[i] ?? 0 }));
  const [words, icon] = sky(data.current.weather_code);
  const result = { place: place.name, away, units, latitude: place.latitude, longitude: place.longitude,
    now: { temp: Math.round(data.current.temperature_2m), feels: Math.round(data.current.apparent_temperature), words, icon, day: data.current.is_day === 1,
      wind: Math.round(data.current.wind_speed_10m), windUnit: units === 'f' ? 'mph' : 'km/h', raining: data.current.precipitation > 0 },
    hours, days, sunrise: data.daily.sunrise[0]?.slice(11, 16) || '', sunset: data.daily.sunset[0]?.slice(11, 16) || '', source: 'Open-Meteo' };
  result.alerts = (await Promise.race([alertsSoon, new Promise((r) => setTimeout(r, 4000, null))])) ?? [];
  void alertsSoon.then((alerts) => { result.alerts = alerts; });
  if (weatherCache.size >= 20) weatherCache.delete(weatherCache.keys().next().value);
  weatherCache.set(key, { at: Date.now(), data: result });
  return result;
}

/** A short spoken line for the weather glance. */
export function weatherLine(w) {
  const rainSoon = w.hours.slice(0, 6).reduce((most, hour) => Math.max(most, hour.rain), 0);
  const today = w.days[0];
  return `It's ${w.now.temp} degrees and ${w.now.words.toLowerCase() || 'mild'} in ${w.place}`
    + (today ? `, with a high of ${today.max} and a low of ${today.min}` : '')
    + (w.now.raining ? '. It is raining now.' : rainSoon >= 50 ? `. Rain is likely in the next few hours.` : '.')
    + (w.alerts?.length ? ` There's ${w.alerts.slice(0, 2).map((alert) => alertWords(alert)).join(', and ')}.` : '');
}

let radarCache = { at: 0, data: null };
/** The rain map: the last hour of radar frames (every 10 minutes) and where home is. */
export async function glanceRadar(config, signal) {
  const place = await homePlace(config, signal);
  if (!radarCache.data || Date.now() - radarCache.at > 5 * 60_000) {
    const maps = await json('https://api.rainviewer.com/public/weather-maps.json', { signal });
    const frames = (maps.radar?.past || []).slice(-7).map((frame) => ({ time: frame.time, id: String(frame.path).split('/').pop() })).filter((frame) => /^[a-f0-9]{6,40}$/.test(frame.id));
    radarCache = { at: Date.now(), data: { frames } };
  }
  return { place: place.name, latitude: place.latitude, longitude: place.longitude, zoom: 7, frames: radarCache.data.frames, credit: 'Radar: RainViewer · Map: © OpenStreetMap contributors' };
}

// Map and radar pictures, kept in memory (at most 300; radar an hour, the map a week, as OpenStreetMap asks).
const tiles = new Map();
/** One map or radar picture: { type, body } or null. kind 'base' or 'radar' (with its frame id). */
export async function glanceTile(kind, frame, z, x, y) {
  if (!(z >= 2 && z <= 10) || !(x >= 0 && x < 2 ** z) || !(y >= 0 && y < 2 ** z)) return null;
  if (kind === 'radar' && !/^[a-f0-9]{6,40}$/.test(frame)) return null;
  // The map is OpenStreetMap's own (its tile use policy: a real user agent, kept a while, credited on screen); the page
  // darkens it for the night-friendly screen.
  const url = kind === 'base' ? `https://tile.openstreetmap.org/${z}/${x}/${y}.png` : `https://tilecache.rainviewer.com/v2/radar/${frame}/256/${z}/${x}/${y}/2/1_1.png`;
  const saved = tiles.get(url);
  if (saved && Date.now() - saved.at < (kind === 'base' ? 7 * 86400_000 : 3600_000)) return saved;
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'jaxels-spot/0.1 (open-source smart display; weather glance)' } });
  if (!response.ok) return null;
  const tile = { type: response.headers.get('content-type') || 'image/png', body: Buffer.from(await response.arrayBuffer()), at: Date.now() };
  if (tiles.size >= 300) tiles.delete(tiles.keys().next().value);
  tiles.set(url, tile);
  return tile;
}

/** Today's and tomorrow's events from every Home Assistant calendar, soonest first (at most 10). */
/** The days a calendar view covers: day (today and tomorrow), week (seven days from today), month (this month). */
export function calendarRange(view, now = new Date()) {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  if (view === 'month') start.setDate(1);
  const end = new Date(start);
  if (view === 'month') end.setMonth(end.getMonth() + 1); else end.setDate(end.getDate() + (view === 'week' ? 7 : 2));
  return { start, end };
}
// What was said about the calendar's span: "this week", "next week", "this month".
export function calendarView(text) {
  const said = plain(text);
  return /\bmonth\b/.test(said) ? 'month' : /\bweek\b/.test(said) ? 'week' : 'day';
}

/** The calendar for a view, from Home Assistant's calendars and the calendar links in settings: { calendars, events, view, from }. */
export async function glanceCalendar(config, signal, now = new Date(), view = 'day') {
  const links = config.calendars?.links || [];
  if (!homeReady(config.home) && !links.length) throw new Error('Add a calendar link or connect Home Assistant in Settings to see your calendar here.');
  const { start, end } = calendarRange(view, now);
  const range = new URLSearchParams({ start: start.toISOString(), end: end.toISOString() });
  const calendars = homeReady(config.home) ? await ha(config.home, 'api/calendars', { signal }).catch((error) => (links.length ? [] : Promise.reject(error))) : [];
  const lists = await Promise.all(calendars.slice(0, 12).map(async (calendar) => {
    try { return (await ha(config.home, `api/calendars/${calendar.entity_id}?${range}`, { signal })).map((event) => ({ ...event, calendar: calendar.name })); }
    catch { return []; }
  }));
  const at = (when) => when?.dateTime ? new Date(when.dateTime) : when?.date ? new Date(`${when.date}T00:00:00`) : null;
  const fromHome = lists.flat().map((event) => ({ title: String(event.summary || 'Busy').slice(0, 80), calendar: String(event.calendar || '').slice(0, 40),
    start: at(event.start)?.getTime() || 0, end: at(event.end)?.getTime() || 0, allDay: Boolean(event.start?.date && !event.start?.dateTime), where: String(event.location || '').slice(0, 60) }));
  const fromLinks = links.length ? await icalEvents(links, start.getTime(), end.getTime(), signal) : [];
  const after = view === 'month' ? start.getTime() : now.getTime() - 60_000;
  const events = [...fromHome, ...fromLinks]
    .filter((event) => event.start && event.end > after)
    .sort((a, b) => a.start - b.start || a.allDay - b.allDay).slice(0, view === 'month' ? 200 : view === 'week' ? 40 : 10);
  return { calendars: calendars.length + links.length, events, view, from: start.getTime() };
}

/** A short spoken line for the calendar glance. */
export function calendarLine(c, now = new Date()) {
  if (c.view === 'week' || c.view === 'month') {
    const span = c.view === 'week' ? 'in the next seven days' : 'this month';
    const ahead = c.events.filter((event) => event.end > now.getTime());
    if (!ahead.length) return `Nothing on your calendar ${span}.`;
    const next = ahead[0], day = new Date(next.start).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    const time = next.allDay ? '' : ` at ${new Date(next.start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
    return `${ahead.length === 1 ? 'One thing' : `${ahead.length} things`} ${span}. Next: ${next.title}, ${day}${time}.`;
  }
  const today = new Date(now); today.setHours(23, 59, 59, 999);
  const todays = c.events.filter((event) => event.start <= today.getTime());
  if (!c.calendars) return 'There are no calendars in Home Assistant yet.';
  if (!todays.length) return c.events.length ? `Nothing else today. Tomorrow starts with ${c.events[0].title}.` : 'Your calendar is clear today and tomorrow.';
  const next = todays.find((event) => !event.allDay) || todays[0];
  const when = next.allDay ? 'all day' : next.start <= now.getTime() ? 'now' : `at ${new Date(next.start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  return `${todays.length === 1 ? 'One thing' : `${todays.length} things`} today. ${next.start <= now.getTime() && !next.allDay ? 'Now' : 'Next'}: ${next.title}, ${when}.`;
}

const DOMAINS = ['light', 'switch', 'fan', 'lock', 'cover', 'climate', 'scene'];
/** Home Assistant's devices as tiles: { entity, name, domain, state, on, area, temp } by area, at most 24. */
export async function glanceHome(config, signal) {
  if (!homeReady(config.home)) throw new Error('Connect Home Assistant in Settings to see your home here.');
  const template = `{% set ns = namespace(items=[]) %}{% for s in states if s.domain in ${JSON.stringify(DOMAINS)} and not s.attributes.get('hidden') %}{% set ns.items = ns.items + [[s.entity_id, area_name(s.entity_id) or '']] %}{% endfor %}{{ ns.items | tojson }}`;
  const [all, areaList] = await Promise.all([
    ha(config.home, 'api/states', { signal }),
    fetch(endpoint(config.home.url, 'api/template'), { method: 'POST', headers: { ...bearer(config.home.key), 'content-type': 'application/json' }, body: JSON.stringify({ template }), signal: signal || AbortSignal.timeout(TIMEOUT_MS) })
      .then((r) => (r.ok ? r.text() : '[]')).then((text) => { try { return JSON.parse(text); } catch { return []; } }).catch(() => []),
  ]);
  const areas = new Map(areaList);
  const tiles = all.filter((state) => DOMAINS.includes(state.entity_id.split('.')[0]) && state.state !== 'unavailable')
    .map((state) => {
      const domain = state.entity_id.split('.')[0];
      return { entity: state.entity_id, domain, name: String(state.attributes?.friendly_name || state.entity_id).slice(0, 40), state: state.state,
        on: ['on', 'open', 'unlocked', 'heat', 'cool', 'heat_cool', 'auto', 'opening'].includes(state.state), area: areas.get(state.entity_id) || '',
        temp: domain === 'climate' ? state.attributes?.current_temperature ?? null : null };
    })
    .sort((a, b) => Number(!a.area) - Number(!b.area) || a.area.localeCompare(b.area) || DOMAINS.indexOf(a.domain) - DOMAINS.indexOf(b.domain) || a.name.localeCompare(b.name));
  return { tiles: tiles.slice(0, 24), more: Math.max(0, tiles.length - 24) };
}

/** A tap on a tile: switches it (a lock locks or unlocks, a scene turns on) and returns its state after. */
export async function glanceToggle(config, entity, signal) {
  if (!homeReady(config.home)) throw new Error('Home Assistant is not connected.');
  const [domain] = String(entity).split('.');
  if (!DOMAINS.includes(domain) || domain === 'climate' || !/^[a-z_]+\.[a-z0-9_]{1,80}$/.test(entity)) throw new Error('That cannot be switched from here.');
  let service = 'toggle';
  if (domain === 'lock') service = (await ha(config.home, `api/states/${entity}`, { signal })).state === 'locked' ? 'unlock' : 'lock';
  if (domain === 'scene') service = 'turn_on';
  await ha(config.home, `api/services/${domain}/${service}`, { method: 'POST', body: JSON.stringify({ entity_id: entity }), signal });
  return { service };
}
