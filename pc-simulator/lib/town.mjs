// Home's town by voice, for the weather and the rain map (settings weather.place and weather.at): "I live in Leeds",
// or the answer to "Which town are you in?" (asked when the swipe screens reach the weather with no town set). The
// screen shows the town found on a map with a pin and asks "Is Leeds, England your town?"; a yes (said or tapped)
// keeps it, a no shows the next town of that name, then asks again with the state or country.
import { plain } from './quick.mjs';

const TIMEOUT_MS = 8000;
// Said at any time.
const SAY = /^(?:i live in|i'm from|i am from|we live in|my (?:home ?)?(?:town|city) is|our (?:home ?)?(?:town|city) is|home is|(?:set|change|move) (?:my |the )?(?:home ?)?(?:town|city|location|home|weather location|weather town) to) (.+)$/;
// Just after the question: the answer alone, or with a few words in front.
const ANSWER = /^(?:it's |it is |i'm in |i am in |we're in |we are in |i live in |in |that's |that is )?(.+)$/;
const YES = /^(?:yes|yeah|yep|yup|ya|correct|right|that's right|that is right|that's it|it is|sure|exactly|that's my town|yes it is|yes that's right|ok|okay|perfect)(?: it is| that's it| that's right)?$/;
const NO = /^(?:no|nope|nah|wrong|not that one|that's wrong|it's not|it isn't|no it's not|no it isn't|no that's wrong)$/;
const NO_THEN = /^(?:no|nope|nah)(?: it's| it is| i mean| i'm in| i live in)? (.+)$/;
const CANCEL = /^(?:never mind|nevermind|cancel|stop|skip|forget it|not now|later|maybe later|no thanks|no thank you)$/;
// Not a town: a request of its own, which goes on as usual.
const REQUEST = /\b(?:what|what's|how|when|why|who|play|turn|set|show|stop|pause|open|tell|call|wake|remind|add|timer|alarm|music|song|volume|weather|lights?)\b/;

/** A town name as said: letters and a few marks, at most six words; else ''. */
function townName(said) {
  const name = String(said || '').replace(/^the /, '').trim();
  if (!/^[\p{L}][\p{L}\p{N} .'-]{0,59}$/u.test(name) || name.split(' ').length > 6) return '';
  return name;
}

/**
 * What was said about home's town, or null: { say: name }, { yes: true }, { no: true }, { cancel: true }.
 * asked: "Which town are you in?" was just asked; showing: a town is on the screen waiting for a yes or no.
 */
export function townCommand(text, { asked = false, showing = false } = {}) {
  const said = plain(text);
  const stated = said.match(SAY)?.[1];
  if (stated) { const name = townName(stated); return name ? { say: name } : null; }
  if (showing) {
    if (YES.test(said)) return { yes: true };
    if (NO.test(said)) return { no: true };
    const instead = townName(said.match(NO_THEN)?.[1]);
    if (instead && !REQUEST.test(instead)) return { say: instead };
  }
  if (!asked && !showing) return null;
  if (CANCEL.test(said)) return { cancel: true };
  if (!asked || REQUEST.test(said)) return null;
  const name = townName(said.match(ANSWER)?.[1]);
  return name ? { say: name } : null;
}

const STATES_FIRST = new Set(['US', 'CA', 'AU', 'IN', 'BR', 'MX']);
/** "Seattle, Washington", "Leeds, United Kingdom": the town with its state where people say one, else its country. */
export function townLabel(place) {
  const second = STATES_FIRST.has(place.country_code) ? place.admin1 : place.country;
  return [place.name, second && second !== place.name ? second : ''].filter(Boolean).join(', ');
}

const lookups = new Map();
async function search(name, signal) {
  const key = name.toLowerCase();
  if (lookups.has(key)) return lookups.get(key);
  const url = `https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name, count: 8, language: 'en' })}`;
  const response = await fetch(url, { signal: signal || AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The map lookup answered ${response.status}.`);
  const found = ((await response.json()).results || []).filter((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude))
    .map((p) => ({ name: String(p.name), admin1: String(p.admin1 || ''), country: String(p.country || ''), country_code: String(p.country_code || '').toUpperCase(),
      latitude: Math.round(p.latitude * 1e4) / 1e4, longitude: Math.round(p.longitude * 1e4) / 1e4 }));
  if (lookups.size >= 100) lookups.delete(lookups.keys().next().value);
  lookups.set(key, found);
  return found;
}

/**
 * The towns a name could be, likeliest first (at most 5). "Portland Maine": the map lookup knows only names, so the
 * words after the town pick among them by state or country.
 */
export async function townCandidates(said, signal) {
  const words = String(said).trim().split(/\s+/);
  for (let cut = words.length; cut >= 1; cut--) {
    const name = words.slice(0, cut).join(' '), rest = words.slice(cut).join(' ').toLowerCase();
    const found = await search(name, signal);
    if (!found.length) continue;
    if (!rest) return found.slice(0, 5);
    const fits = found.filter((p) => [p.admin1, p.country, p.country_code].some((part) => part && part.toLowerCase().startsWith(rest)));
    if (fits.length) return fits.slice(0, 5);
  }
  return [];
}

/** weather.at as kept in the settings: "47.6062,-122.3321,US". */
export const townAt = (place) => `${place.latitude},${place.longitude},${place.country_code}`;
/** weather.at read back: { latitude, longitude, country } or null. */
export function readAt(at) {
  const m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?),([A-Z]{0,2})$/.exec(String(at || ''));
  if (!m) return null;
  const latitude = Number(m[1]), longitude = Number(m[2]);
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 ? { latitude, longitude, country: m[3] } : null;
}
