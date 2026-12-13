// Weather warnings for home: in the United States from the National Weather Service (by the point), in Europe from
// MeteoAlarm (the country's feed: warnings whose area contains home, or whose area is named like home's region).
// Shown on the weather screen and said with the weather and in the morning briefing. Read at most every 15 minutes.

const TIMEOUT_MS = 20_000, KEEP_MS = 15 * 60_000, MAX_BYTES = 24 * 1024 * 1024;
const FEEDS = { AT: 'austria', BE: 'belgium', BA: 'bosnia-herzegovina', BG: 'bulgaria', HR: 'croatia', CY: 'cyprus', CZ: 'czechia', DK: 'denmark',
  EE: 'estonia', FI: 'finland', FR: 'france', DE: 'germany', GR: 'greece', HU: 'hungary', IS: 'iceland', IE: 'ireland', IL: 'israel', IT: 'italy',
  LV: 'latvia', LT: 'lithuania', LU: 'luxembourg', MT: 'malta', MD: 'moldova', ME: 'montenegro', NL: 'netherlands', MK: 'republic-of-north-macedonia',
  NO: 'norway', PL: 'poland', PT: 'portugal', RO: 'romania', RS: 'serbia', SK: 'slovakia', SI: 'slovenia', ES: 'spain', SE: 'sweden',
  CH: 'switzerland', GB: 'united-kingdom', UK: 'united-kingdom', UA: 'ukraine' };
const LEVELS = { minor: 'yellow', moderate: 'orange', severe: 'red', extreme: 'red' };
const kept = new Map(); // url → { at, data }

async function read(url, signal) {
  const known = kept.get(url);
  if (known && Date.now() - known.at < KEEP_MS) return known.data;
  const ask = () => fetch(url, { headers: { accept: 'application/geo+json, application/json', 'user-agent': 'jaxels home speaker' },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS) });
  let response = await ask();
  // MeteoAlarm answers 500 now and then (2 of 12 in a row on Dec 12 2026) and fine a moment later: one more try.
  if (response.status >= 500) { await new Promise((done) => setTimeout(done, 500)); response = await ask(); }
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new Error('the warnings were too large');
  const data = JSON.parse(text);
  kept.set(url, { at: Date.now(), data });
  return data;
}

/** Whether a point is inside a polygon given as "lat,lon lat,lon …" (MeteoAlarm) or [[lon, lat], …] (GeoJSON). */
export function inside(latitude, longitude, polygon) {
  const points = typeof polygon === 'string' ? polygon.trim().split(/\s+/).map((pair) => pair.split(',').map(Number)) : polygon.map(([lon, lat]) => [lat, lon]);
  let within = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [yi, xi] = points[i], [yj, xj] = points[j];
    if ((yi > latitude) !== (yj > latitude) && longitude < ((xj - xi) * (latitude - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}
const plainName = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** MeteoAlarm's warnings for a place: { event, level, until, headline } for each warning whose area is home's. */
export function meteoalarmFor(feed, place, now = Date.now(), language = 'en') {
  const names = [place.name, place.admin1, place.admin2, place.admin3].filter(Boolean).map(plainName);
  const found = [];
  for (const warning of feed?.warnings || []) {
    const infos = warning.alert?.info || [];
    const info = infos.find((i) => String(i.language || '').toLowerCase().startsWith(language)) || infos.find((i) => /^en/i.test(i.language || '')) || infos[0];
    if (!info || Date.parse(info.expires) < now || /^(test|exercise)$/i.test(warning.alert?.status || '')) continue;
    const ours = (info.area || []).some((area) => (area.polygon || []).some((p) => inside(place.latitude, place.longitude, p))
      || (!(area.polygon || []).length && names.some((name) => name && plainName(area.areaDesc).split(/ (?:and|e|und|et|y|i|og|och|en) | - /).some((part) => part === name || part.endsWith(` ${name}`)))));
    if (!ours) continue;
    const level = /;\s*(yellow|orange|red)\s*;/i.exec((info.parameter || []).find((p) => p.valueName === 'awareness_level')?.value || '')?.[1]?.toLowerCase()
      || LEVELS[String(info.severity || '').toLowerCase()] || 'yellow';
    found.push({ event: String(info.event || 'Weather warning').slice(0, 80), level, until: Date.parse(info.expires) || 0, from: Date.parse(info.onset) || 0, headline: String(info.headline || '').slice(0, 160) });
  }
  return tidy(found);
}

/** The National Weather Service's alerts (GeoJSON) as warnings. */
export function nwsFor(data, now = Date.now()) {
  return tidy((data?.features || []).map((feature) => feature.properties || {}).filter((p) => Date.parse(p.ends || p.expires) > now && p.status !== 'Test')
    .map((p) => ({ event: String(p.event || 'Weather alert').slice(0, 80), level: LEVELS[String(p.severity || '').toLowerCase()] || 'yellow',
      until: Date.parse(p.ends || p.expires) || 0, from: Date.parse(p.onset || p.effective) || 0, headline: String(p.headline || '').slice(0, 160) })));
}
// The worst first; one per kind of warning.
function tidy(list) {
  const rank = { red: 0, orange: 1, yellow: 2 }, seen = new Set();
  return list.sort((a, b) => rank[a.level] - rank[b.level] || a.until - b.until).filter((w) => !seen.has(w.event) && seen.add(w.event)).slice(0, 4);
}

/** Home's warnings now ([] where none, or where the country has no feed here). */
export async function weatherAlerts(place, { signal, language = 'en' } = {}) {
  const country = String(place.country || '').toUpperCase();
  if (country === 'US') return nwsFor(await read(`https://api.weather.gov/alerts/active?point=${place.latitude.toFixed(4)},${place.longitude.toFixed(4)}`, signal));
  if (FEEDS[country]) return meteoalarmFor(await read(`https://feeds.meteoalarm.org/api/v1/warnings/feeds-${FEEDS[country]}`, signal), place, Date.now(), language);
  return [];
}

/** A warning in words: "an orange warning for wind until 6 PM". */
export function alertWords(alert, now = new Date()) {
  const until = new Date(alert.until), sameDay = until.toDateString() === now.toDateString();
  const when = until.getTime() ? ` until ${until.toLocaleString('en-US', sameDay ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'long', hour: 'numeric', minute: '2-digit' })}` : '';
  return `${/^[aeiou]/i.test(alert.level) ? 'an' : 'a'} ${alert.level} warning: ${alert.event}${when}`;
}
