// Glance screens on the round display (lib/glance.mjs gives their data): weather, the rain map, the calendar and the
// home's devices. Opened by voice ("show the weather") or by swiping sideways on the face; a sideways swipe moves to the
// next one and past the last back to the face. A tap on anything that is not a tile closes it, and so does half a
// minute with no touch. The assistant opens them too, as it answers (lib/tools.mjs show_screen, weather, alarms).
//   weather   the weather outside as a moving sky (weather-sky.mjs) behind one big temperature, the weather in a word
//             with today's high and low, and one line on rain or snow in the next 12 hours, with those hours as 12
//             small lights (a warning, when there is one, takes the line's place)
//   radar     the last hour of rain over a dark map, looping, home as a dot in the middle
//   calendar  today and tomorrow, the next thing largest
//   home      round tiles by area; a tap switches one
//   todo      a to-do or shopping list (lib/todo.mjs); a tap ticks a thing off, or back
//   alarms    the alarms waiting: a tap on one changes its time and days (and Skip there passes over its next ringing),
//             the switch turns it off for a while and back on, × removes it, + adds one (server.mjs /api/glance/alarm)
//   town      home's town (lib/town.mjs): "Which town are you in?" with the eyes looking up at you, then the town
//             found on a map with a pin, "Is Leeds, England your town?", and Yes and No to tap (or say)
// Swiping, the eyes lead: they glance the way of the swipe, and alarms, lists and the calendar come in as one card
// beside the eyes, which shrink to the left and watch it (a tap on the card opens the whole screen). Screens with
// nothing to show are left out of the swipe (server.mjs /api/glance/ready); with no town set, the last one asks for it.

import { locale } from './i18n.mjs';
import { startSky } from './weather-sky.mjs';
export const ORDER = ['weather', 'radar', 'calendar', 'alarms', 'todo', 'home'];
const BRIEF = new Set(['calendar', 'alarms', 'todo']);
// Back to the eyes after 30 seconds untouched (90 while an alarm is being changed). The motion: a slide follows the
// finger and settles like a spring; opening and closing fade over the eyes.
const IDLE_MS = 30_000, EDIT_IDLE_MS = 90_000, FRAME_MS = 650, SIZE = 480;
const EASE = 'cubic-bezier(.22, .8, .24, 1)', SLIDE_MS = 380, OPEN_MS = 280, CLOSE_MS = 300, BACK_MS = 260;

const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const WET = new Set(['rain', 'snow', 'storm']);
/** An hour of the place's day (0-23) as the screen's language writes it: "5 PM", "17:00". */
const hourWords = (hour) => {
  const at = new Date(2000, 0, 1, hour), twelve = new Intl.DateTimeFormat(locale(), { hour: 'numeric' }).resolvedOptions().hour12;
  return at.toLocaleTimeString(locale(), twelve ? { hour: 'numeric' } : { hour: '2-digit', minute: '2-digit' });
};
/** The one line under the temperature: rain or snow now and until when, or from when, or none in the next 12 hours. */
export function soonLine(w) {
  const wet = (h) => h.rain >= 50 || WET.has(h.icon), snowy = (h) => h.icon === 'snow';
  const hours = w.hours || [];
  if (w.now.raining || WET.has(w.now.icon)) {
    const word = w.now.icon === 'snow' ? 'Snow' : 'Rain', dry = hours.findIndex((h, i) => i > 0 && !wet(h));
    return { kind: word === 'Snow' ? 'snow' : 'rain', text: dry > 0 ? `${word} until ${hourWords(hours[dry].hour)}` : `${word} for the next 12 hours` };
  }
  const first = hours.findIndex((h, i) => i > 0 && wet(h));
  if (first < 0) return { kind: 'dry', text: 'Dry for the next 12 hours' };
  const word = snowy(hours[first]) ? 'Snow' : 'Rain';
  return { kind: word === 'Snow' ? 'snow' : 'rain', text: `${word} from ${hourWords(hours[first].hour)}` };
}

/** The weather screen's markup: the sky (started by startSky once it is in the page), the temperature, the weather in
 *  a word with today's high and low, and the line on rain with the next 12 hours as lights (the first one is now). */
export function weatherMarkup(w, unitMark = '°', where = '') {
  const today = w.days?.[0], soon = soonLine(w), words = String(w.now.words || '');
  const strength = /heavy/i.test(words) ? 'heavy' : /drizzle/i.test(words) ? 'light' : 'normal';
  const lights = (w.hours || []).map((h, i) => `<i class="${i === 0 ? 'now' : h.rain >= 50 || WET.has(h.icon) ? (h.icon === 'snow' ? 'snow' : 'wet') : ''}"></i>`).join('');
  const alert = w.alerts?.[0];
  const bottom = alert
    ? `<div class="g-alert ${esc(alert.level)}" translate="no">⚠ ${esc(alert.event)}${alert.until ? ` · ${esc(new Date(alert.until).toLocaleString(locale(), { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}` : ''}</div>`
    : `<div class="g-soon-words ${soon.kind}">${esc(soon.text)}</div>`;
  return `<canvas class="g-sky" width="${SIZE}" height="${SIZE}" aria-hidden="true" data-sky="${esc(w.now.icon)}" data-day="${w.now.day === false ? 0 : 1}" data-strength="${strength}" data-wind="${Number(w.now.wind) || 0}"></canvas>`
    + `<div class="g-weather-mid${where ? ' with-place' : ''}">${where ? `<div class="g-place">${esc(where)}</div>` : ''}<div class="g-temp">${esc(w.now.temp)}${unitMark}</div><div class="g-word">${esc(words)}</div>`
    + (today ? `<div class="g-hl">${esc(today.max)}° / ${esc(today.min)}°</div>` : '') + '</div>'
    + `<div class="g-soon">${bottom}<div class="g-lights">${lights}</div></div>`;
}

/** Tile numbers for a place at a zoom (Web Mercator, as map tiles are cut), with the place's pixel inside its tile. */
export function tileOf(latitude, longitude, zoom) {
  const n = 2 ** zoom, lat = latitude * Math.PI / 180;
  const x = (longitude + 180) / 360 * n, y = (1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * n;
  return { x: Math.floor(x), y: Math.floor(y), px: (x % 1) * 256, py: (y % 1) * 256 };
}

export function calendarMarkup(c, now = new Date()) {
  if (c.view === 'week') return weekMarkup(c, now);
  if (c.view === 'month') return monthMarkup(c, now);
  if (!c.events.length) return `<div class="g-title">${esc(now.toLocaleDateString(locale(), { weekday: 'long', month: 'short', day: 'numeric' }))}</div><div class="g-empty">${c.calendars ? 'Nothing on today or tomorrow' : 'No calendars in Home Assistant yet'}</div>`;
  const endOfToday = new Date(now); endOfToday.setHours(23, 59, 59, 999);
  let tomorrowShown = false;
  const rows = c.events.map((event, i) => {
    const tomorrow = event.start > endOfToday.getTime();
    const split = tomorrow && !tomorrowShown ? (tomorrowShown = true, '<div class="g-split">Tomorrow</div>') : '';
    const time = event.allDay ? 'All day' : new Date(event.start).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
    return `${split}<div class="g-event${i === 0 ? ' first' : ''}"><span class="g-when">${esc(time)}</span><span class="g-what">${esc(event.title)}${event.where ? `<small>${esc(event.where)}</small>` : ''}</span></div>`;
  }).join('');
  return `<div class="g-title">${esc(now.toLocaleDateString(locale(), { weekday: 'long', month: 'short', day: 'numeric' }))}</div><div class="g-events">${rows}</div>`;
}

/** A list's markup: its things to tap, the ticked ones struck through at the end. */
export function todoMarkup(t) {
  const title = t.list === 'shopping' ? 'Shopping list' : t.list === 'to-do' ? 'To-do list' : t.list.charAt(0).toUpperCase() + t.list.slice(1);
  const items = [...t.items.filter((item) => !item.done), ...t.items.filter((item) => item.done)].slice(0, 9);
  const rows = items.map((item) => `<button type="button" class="g-todo${item.done ? ' done' : ''}" data-text="${esc(item.text)}"><i aria-hidden="true"></i><span class="g-what">${esc(item.text)}</span></button>`).join('');
  return `<div class="g-title"${/list$/.test(title) ? '' : ' translate="no"'}>${esc(title)}</div>${rows ? `<div class="g-todos" data-list="${esc(t.list)}">${rows}</div>` : '<div class="g-empty">Nothing on this list</div>'}${t.items.length > items.length ? `<div class="g-more">and ${t.items.length - items.length} more</div>` : ''}`;
}

// Alarms: a time in the locale's own way, and its days ("Weekdays", "Mon, Wed", "Tomorrow").
const twelveHour = () => /(?:AM|PM|am|pm)/.test(new Date(2000, 0, 1, 15).toLocaleTimeString(locale(), { hour: 'numeric' }));
function alarmTime(hour, minute) {
  const text = new Date(2000, 0, 1, hour, minute).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
  const m = /^(.*?)\s*([AaPp]\.?\s?[Mm]\.?)$/.exec(text);
  return m ? `${esc(m[1])}<small>${esc(m[2])}</small>` : esc(text);
}
const weekStart = () => /^en-US|^ja|^zh/.test(locale()) ? 0 : 1;
const dayName = (day, style = 'short') => new Date(2026, 1, 1 + day).toLocaleDateString(locale(), { weekday: style }); // 1 Feb 2026 was a Sunday
function alarmDays(a, now) {
  const days = a.days || [];
  if (days.length === 7) return 'Every day';
  if (days.join() === '1,2,3,4,5') return 'Weekdays';
  if (days.join() === '0,6') return 'Weekends';
  const next = new Date(a.due), today = new Date(now); today.setHours(0, 0, 0, 0);
  const inDays = Math.round((new Date(next).setHours(0, 0, 0, 0) - today) / 864e5);
  const when = inDays === 0 ? 'Today' : inDays === 1 ? 'Tomorrow' : dayName(next.getDay());
  if (!days.length) return when;
  const order = [...days].sort((x, y) => ((x - weekStart() + 7) % 7) - ((y - weekStart() + 7) % 7));
  return order.map((d) => dayName(d)).join(', ');
}
export function alarmsMarkup(list, now = new Date()) {
  const rows = list.slice(0, 4).map((a) => `<div class="g-alarm${a.on === false ? ' off' : ''}"><button type="button" class="g-alarm-time" data-act="edit" data-id="${a.id}">${alarmTime(a.hour, a.minute)}</button>`
    + `<span class="g-alarm-days">${esc(a.on === false ? 'Turned off' : alarmDays(a, now))}</span>`
    + `<button type="button" class="g-switch" role="switch" aria-checked="${a.on !== false}" aria-label="Alarm on" data-act="toggle" data-id="${a.id}"><i></i></button>`
    + `<button type="button" class="g-del" data-act="remove" data-id="${a.id}" aria-label="Delete">×</button></div>`).join('');
  return `<div class="g-title">Alarms</div>${rows ? `<div class="g-alarms">${rows}</div>` : '<div class="g-empty">No alarms</div>'}`
    + `${list.length > 4 ? `<div class="g-more">and ${list.length - 4} more</div>` : ''}<button type="button" class="g-add" data-act="add" aria-label="New alarm">+</button>`;
}
export function alarmEditMarkup(e) {
  const twelve = twelveHour(), shown = twelve ? (e.hour % 12 || 12) : String(e.hour).padStart(2, '0');
  const chips = Array.from({ length: 7 }, (_, i) => (i + weekStart()) % 7).map((d) => `<button type="button" data-act="day" data-day="${d}" class="${e.days.has(d) ? 'on' : ''}" aria-pressed="${e.days.has(d)}" aria-label="${esc(dayName(d, 'long'))}">${esc(dayName(d, 'narrow'))}</button>`).join('');
  return `<div class="g-title">${e.id ? 'Alarm' : 'New alarm'}</div><div class="g-set">`
    + `<div class="g-spin"><button type="button" data-act="hour" data-step="1" aria-label="Later hour">▲</button><b class="g-hour">${shown}</b><button type="button" data-act="hour" data-step="-1" aria-label="Earlier hour">▼</button></div>`
    + `<span class="g-colon">:</span><div class="g-spin"><button type="button" data-act="minute" data-step="5" aria-label="5 minutes later">▲</button><b class="g-minute">${String(e.minute).padStart(2, '0')}</b><button type="button" data-act="minute" data-step="-5" aria-label="5 minutes earlier">▼</button></div>`
    + (twelve ? `<button type="button" class="g-ampm" data-act="ampm">${e.hour < 12 ? 'AM' : 'PM'}</button>` : '')
    + `</div><div class="g-weekdays">${chips}</div><div class="g-note">${e.days.size ? 'Repeats on the lit days' : 'Rings once · tap days to repeat'}</div>`
    + `<div class="g-edit-actions">${e.id ? '<button type="button" class="danger" data-act="remove">Delete</button>' : ''}${e.repeats ? '<button type="button" data-act="skip">Skip next</button>' : ''}<button type="button" data-act="cancel">Cancel</button><button type="button" class="primary" data-act="save">Save</button></div>`;
}

// The next seven days: each day with something on it, its things under it.
function weekMarkup(c, now) {
  const title = '<div class="g-title" data-view="week">Next 7 days</div>';
  if (!c.events.length) return `${title}<div class="g-empty">Nothing in the next 7 days</div>`;
  let day = '', rows = 0;
  const parts = [];
  for (const event of c.events) {
    if (rows >= 9) break;
    const name = new Date(event.start).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'short' });
    if (name !== day) { day = name; parts.push(`<div class="g-split">${esc(name)}</div>`); }
    const time = event.allDay ? 'All day' : new Date(event.start).toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
    parts.push(`<div class="g-event"><span class="g-when">${esc(time)}</span><span class="g-what">${esc(event.title)}</span></div>`); rows++;
  }
  return `${title}<div class="g-events g-week">${parts.join('')}</div>`;
}
// This month as a grid, a dot under each day with something on it, today ringed; the next thing under the grid.
function monthMarkup(c, now) {
  const first = new Date(c.from || new Date(now.getFullYear(), now.getMonth(), 1)), month = first.getMonth();
  const monday = !/^en-US|^ja|^zh/.test(locale());
  const lead = (first.getDay() + (monday ? 6 : 0)) % 7;
  const busy = new Set(c.events.flatMap((event) => {
    const days = [], d = new Date(event.start); d.setHours(0, 0, 0, 0);
    for (let n = 0; n < 31 && d.getTime() < Math.max(event.end, event.start + 1); n++, d.setDate(d.getDate() + 1)) if (d.getMonth() === month) days.push(d.getDate());
    return days;
  }));
  const names = Array.from({ length: 7 }, (_, i) => new Date(2026, 1, (monday ? 2 : 1) + i).toLocaleDateString(locale(), { weekday: 'narrow' }));
  const cells = [...names.map((n) => `<b>${esc(n)}</b>`), ...Array(lead).fill('<span></span>')];
  for (let d = 1; new Date(first.getFullYear(), month, d).getMonth() === month; d++) {
    const today = now.getMonth() === month && now.getFullYear() === first.getFullYear() && now.getDate() === d;
    cells.push(`<span class="${today ? 'today' : ''}${busy.has(d) ? ' busy' : ''}">${d}</span>`);
  }
  const next = c.events.find((event) => event.end > now.getTime());
  const when = next && (next.allDay ? new Date(next.start).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric' })
    : new Date(next.start).toLocaleString(locale(), { weekday: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
  return `<div class="g-title" data-view="month">${esc(first.toLocaleDateString(locale(), { month: 'long', year: 'numeric' }))}</div><div class="g-month">${cells.join('')}</div>`
    + (next ? `<div class="g-next"><span class="g-when">${esc(when)}</span> <span class="g-what">${esc(next.title)}</span></div>` : '');
}

export function homeMarkup(h) {
  if (!h.tiles.length) return '<div class="g-title">Home</div><div class="g-empty">No lights or switches in Home Assistant yet</div>';
  let area = null;
  const tiles = h.tiles.map((tile) => {
    const head = tile.area !== area ? (area = tile.area, `<div class="g-area">${esc(tile.area || 'Other')}</div>`) : '';
    const state = tile.domain === 'climate' ? (tile.temp != null ? `${Math.round(tile.temp)}°` : tile.state) : tile.domain === 'lock' ? tile.state : tile.domain === 'scene' ? 'scene' : tile.state;
    return `${head}<button type="button" class="g-tile${tile.on ? ' on' : ''}" data-entity="${esc(tile.entity)}" data-domain="${esc(tile.domain)}"><span class="g-tile-name">${esc(tile.name)}</span><span class="g-tile-state">${esc(state)}</span></button>`;
  }).join('');
  return `<div class="g-title">Home</div><div class="g-tiles">${tiles}</div>${h.more ? `<div class="g-more">and ${h.more} more in Home Assistant</div>` : ''}`;
}

// The cards beside the eyes: one thing, large, and a line or two under it.
const card = (big, line = '', small = '') => `<button type="button" class="g-card"><span class="g-card-big">${big}</span>${line ? `<span class="g-card-line">${line}</span>` : ''}${small ? `<span class="g-card-small">${small}</span>` : ''}</button>`;
function leftWords(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000)), h = Math.floor(minutes / 60), m = minutes % 60;
  return h >= 24 ? `in ${Math.round(h / 24)} days` : h ? `in ${h} h${m ? ` ${m} min` : ''}` : `in ${m} min`;
}
/** The next alarm that will ring, as a card. */
export function alarmsBrief(list, now = new Date()) {
  const next = list.filter((a) => a.on !== false && Number.isFinite(a.due)).sort((a, b) => a.due - b.due)[0];
  if (!next) return card('<span class="g-card-word">Alarms</span>', esc(list.length ? 'All turned off' : 'None set'));
  const more = list.filter((a) => a.on !== false).length - 1;
  return card(alarmTime(next.hour, next.minute), esc(`alarm, ${alarmDays(next, now).toLowerCase()}`), esc(leftWords(next.due - now.getTime()) + (more > 0 ? ` · ${more} more` : '')));
}
/** A list's first thing, large, and the next two under it. */
export function todoBrief(t) {
  const open = t.items.filter((item) => !item.done), name = t.list === 'shopping' ? 'shopping list' : t.list === 'to-do' ? 'to-do list' : t.list;
  if (!open.length) return card('<span class="g-card-word">Lists</span>', esc(`nothing on the ${name}`));
  const rest = open.slice(1, 3).map((item) => item.text).join(' · ') + (open.length > 3 ? ` · ${open.length - 3} more` : '');
  return card(`<span class="g-card-word">${esc(open[0].text)}</span>`, esc(rest), esc(name));
}
/** What's next today or tomorrow, as a card. */
export function calendarBrief(c, now = new Date()) {
  const next = (c.events || []).find((event) => event.end > now.getTime());
  if (!next) return card('<span class="g-card-word">Free</span>', 'nothing today or tomorrow');
  const endOfToday = new Date(now); endOfToday.setHours(23, 59, 59, 999);
  const day = next.start > endOfToday.getTime() ? 'tomorrow' : next.start <= now.getTime() ? 'now' : 'today';
  const time = next.allDay ? '<span class="g-card-word">All day</span>' : (() => { const d = new Date(next.start); return alarmTime(d.getHours(), d.getMinutes()); })();
  return card(time, esc(next.title), esc(day + (next.where ? ` · ${next.where}` : '')));
}
/** "Which town are you in?", under the eyes. */
export function townAskMarkup() {
  return '<div class="g-ask"><div class="g-ask-words">Which town are you in?</div><i class="g-ask-mic" aria-hidden="true"></i><div class="g-ask-hint">just say it</div>'
    + '<button type="button" class="g-ask-later" data-town="cancel">Not now</button></div>';
}
/** The town found, on a dark map with a pin in the middle, and the question with Yes and No. */
export function townMarkup(t) {
  return `<div class="g-map g-town-map"><div class="g-base"></div></div><div class="g-pin" aria-hidden="true"><i></i></div>`
    + `<div class="g-town"><div class="g-town-words">Is <b translate="no">${esc(t.label)}</b> your town?</div>`
    + '<div class="g-town-buttons"><button type="button" data-town="no">No</button><button type="button" class="primary" data-town="yes">Yes</button></div></div>'
    + '<div class="g-credit">© OpenStreetMap contributors</div>';
}

/**
 * eyes(pose, look): where the eyes go while a screen is open: 'side' (small, to the left, beside a card), 'up' (above
 * a question) or '' (back to the face); look { x, y } in face pixels is where they keep looking. flick(direction): a
 * quick glance the way of a swipe. voice({ text, listen }): Axel says the words and then listens for the answer.
 */
export function createGlance({ element, fetchJson, post, onChange = () => {}, log = () => {}, eyes = () => {}, flick = () => {}, voice = () => {} }) {
  // page: the open screen's own layer inside the round; while one screen slides out and the next in, both are there.
  // fade: the round's fade-out on closing. It holds opacity 0 when done, and Chrome no longer lists a finished
  // animation in getAnimations(), so it is kept here and cancelled by hand, or the next screen opens invisible.
  let kind = '', idle = 0, loop = 0, opened = 0, sky = null, page = null, place = '', fade = null;
  const seen = new Map(); // each screen's last data, shown at once on the next visit while fresh data loads
  const still = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  // Entering motion fills nothing (it ends where the page rests anyway); leaving motion holds its end until removed.
  const animate = (target, frames, ms, hold = false) => {
    if (still() || !target?.animate) return Promise.resolve();
    return target.animate(frames, { duration: ms, easing: EASE, fill: hold ? 'forwards' : 'none' }).finished.catch(() => {});
  };
  const width = () => element.clientWidth || SIZE;
  // The swipe screens with something on them, and the town question when there is no town (refreshed now and then).
  let order = ORDER.slice(), orderAt = 0;
  async function refreshOrder() {
    orderAt = Date.now();
    try {
      const ready = await fetchJson('glance/ready');
      if (!ready || ready.error) return;
      order = ORDER.filter((which) => ready[which] !== false);
      if (!ready.weather) order.push('town');
    } catch {}
  }
  void refreshOrder();
  /** The eyes for the page now open. */
  function pose(target) {
    if (!target) return eyes('', null);
    if (target.dataset.brief === '1') return eyes('side', { x: 430, y: 240 });
    if (target.dataset.kind === 'town' && target.dataset.ask === '1') return eyes('up', null);
    eyes('', null);
  }
  const touch = () => { clearTimeout(idle); idle = setTimeout(() => close(), editing ? EDIT_IDLE_MS : IDLE_MS); };
  /** Back to the eyes: the screen fades away over them (sliding off to the side after a swipe past the end). */
  function close(direction = 0, from = 0) {
    if (!kind) return;
    kind = ''; clearTimeout(idle); clearInterval(loop);
    const leaving = page, leavingSky = sky;
    page = null; sky = null; editing = null;
    pose(null); element.classList.remove('see-eyes');
    if (Date.now() - orderAt > 15_000) void refreshOrder();
    onChange(false);
    const done = () => { leavingSky?.stop(); leaving?.remove(); if (!kind) { element.hidden = true; element.replaceChildren(); } unfade(); };
    if (!leaving) return done();
    leaving.style.pointerEvents = 'none';
    void animate(leaving, direction
      ? [{ transform: `translateX(${from}px)` }, { transform: `translateX(${-direction * width() * 0.6}px)` }]
      : [{ transform: 'scale(1)' }, { transform: 'scale(.94)' }], CLOSE_MS, true);
    if (still() || !element.animate) return done();
    const mine = fade = element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CLOSE_MS, easing: EASE, fill: 'forwards' });
    // Cancelled by an open: only the old page goes; the round stays up for the new one.
    void mine.finished.catch(() => {}).then(() => { if (fade === mine) done(); else { leavingSky?.stop(); leaving.remove(); } });
  }
  function unfade() { const was = fade; fade = null; was?.cancel(); }
  function radar(data, target) {
    const zoom = data.zoom, home = tileOf(data.latitude, data.longitude, zoom);
    // 3 by 3 tiles with home's tile in the middle, moved so home is at the screen's centre.
    const left = SIZE / 2 - 256 - home.px, top = SIZE / 2 - 256 - home.py;
    // Placed from script: the page's content security policy does not allow style attributes in markup.
    const grid = (holder, layer, frame = '') => {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = (home.x + dx + 2 ** zoom) % 2 ** zoom, y = home.y + dy, image = new Image(256, 256);
        image.alt = ''; image.draggable = false; image.decoding = 'async';
        image.style.left = `${Math.round(left + (dx + 1) * 256)}px`; image.style.top = `${Math.round(top + (dy + 1) * 256)}px`;
        image.src = `/api/glance/tile/${layer}/${frame ? frame + '/' : ''}${zoom}/${x}/${y}`;
        holder.append(image);
      }
    };
    target.innerHTML = `<div class="g-map"><div class="g-base"></div><div class="g-home-dot"></div></div><div class="g-radar-time"></div><div class="g-credit">${esc(data.credit)}</div>`;
    const map = target.querySelector('.g-map');
    grid(target.querySelector('.g-base'), 'base');
    const layers = data.frames.map((frame) => { const layer = document.createElement('div'); layer.className = 'g-frame'; grid(layer, 'radar', frame.id); map.insertBefore(layer, map.lastChild); return layer; });
    const label = target.querySelector('.g-radar-time');
    let at = layers.length - 1;
    const show = () => {
      layers.forEach((layer, i) => { layer.style.opacity = i === at ? '.78' : '0'; });
      const minutes = Math.round((Date.now() / 1000 - data.frames[at].time) / 60);
      label.textContent = minutes <= 5 ? 'Now' : `${minutes} min ago`;
    };
    show();
    clearInterval(loop);
    loop = setInterval(() => { at = (at + 1) % layers.length; show(); }, FRAME_MS);
  }
  /** The town on the map: tiles at zoom 10 around it, the town at the pin a little above the middle. */
  function townMap(t, target) {
    target.innerHTML = townMarkup(t);
    const zoom = 10, at = tileOf(t.latitude, t.longitude, zoom), holder = target.querySelector('.g-base');
    const left = SIZE / 2 - 256 - at.px, top = SIZE * 0.42 - 256 - at.py;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const image = new Image(256, 256), x = (at.x + dx + 2 ** zoom) % 2 ** zoom;
      image.alt = ''; image.draggable = false; image.decoding = 'async';
      image.style.left = `${Math.round(left + (dx + 1) * 256)}px`; image.style.top = `${Math.round(top + (dy + 1) * 256)}px`;
      image.src = `/api/glance/tile/base/${zoom}/${x}/${at.y + dy}`;
      holder.append(image);
    }
  }
  /** A tap on Yes, No or Not now on the town screen. */
  async function townAct(act) {
    touch();
    const done = await post('town', { action: act }).catch((error) => ({ error: error.message }));
    if (done.error) { log(`Town · ${done.error}`); return; }
    log(`Town · ${act}`);
    if (done.show) return void open(done.show);
    if (done.close) return close();
    if (done.town) return void open('town', { town: done.town });
    if (done.ask) { void open('town', { ask: true }); voice({ text: done.reply, listen: true }); }
  }
  let list = '', view = 'day', alarmList = [], editing = null;
  const alarmsView = () => { if (page && kind === 'alarms') page.innerHTML = editing ? alarmEditMarkup(editing) : alarmsMarkup(alarmList); };
  async function alarmAct(button) {
    const act = button.dataset.act, id = Number(button.dataset.id) || editing?.id || 0;
    if (act === 'add') editing = { id: 0, hour: 7, minute: 0, days: new Set() };
    else if (act === 'edit') { const a = alarmList.find((x) => x.id === id); if (a) editing = { id: a.id, hour: a.hour, minute: a.minute, days: new Set(a.days), repeats: a.days.length > 0 && a.on !== false }; }
    else if (act === 'hour') editing.hour = (editing.hour + Number(button.dataset.step) + 24) % 24;
    else if (act === 'minute') editing.minute = (Math.round(editing.minute / 5) * 5 + Number(button.dataset.step) + 60) % 60;
    else if (act === 'ampm') editing.hour = (editing.hour + 12) % 24;
    else if (act === 'day') { const d = Number(button.dataset.day); if (editing.days.has(d)) editing.days.delete(d); else editing.days.add(d); }
    else if (act === 'cancel') editing = null;
    else {
      const body = act === 'save' ? { action: editing.id ? 'change' : 'add', id: editing.id, hour: editing.hour, minute: editing.minute, days: [...editing.days] }
        : act === 'toggle' ? { action: alarmList.find((x) => x.id === id)?.on === false ? 'on' : 'off', id } : { action: act, id };
      button.disabled = true;
      const done = await post('glance/alarm', body).catch((error) => ({ error: error.message }));
      if (done.alarms) { alarmList = done.alarms; seen.set('alarms', { alarms: done.alarms }); }
      if (done.error) log(`Alarms · ${done.error}`); else editing = null;
      log(`Alarms · ${act}`);
    }
    touch();
    alarmsView();
  }
  const TITLES = { weather: 'Weather', radar: 'Rain map', calendar: 'Calendar', home: 'Home', todo: 'Lists', alarms: 'Alarms' };
  function render(which, data, target) {
    if (data.error) { target.innerHTML = `<div class="g-title">${esc(TITLES[which])}</div><div class="g-empty">${esc(data.error)}</div>`; return; }
    if (which === 'town') {
      target.dataset.ask = data.ask || !data.town ? '1' : '';
      if (target.dataset.ask) target.innerHTML = townAskMarkup(); else townMap(data.town, target);
      if (page === target) { pose(target); element.classList.toggle('see-eyes', Boolean(target.dataset.ask)); }
      return;
    }
    if (target.dataset.brief === '1') {
      target.innerHTML = which === 'alarms' ? alarmsBrief(data.alarms || []) : which === 'todo' ? todoBrief(data) : calendarBrief(data);
      if (which === 'alarms') alarmList = data.alarms || [];
      if (which === 'todo') list = data.list;
      return;
    }
    if (which === 'weather') {
      sky?.stop();
      target.innerHTML = weatherMarkup(data, '°', place && data.away ? data.place : '');
      sky = startSky(target.querySelector('.g-sky'));
    } else if (which === 'radar') radar(data, target);
    else if (which === 'calendar') target.innerHTML = calendarMarkup(data);
    else if (which === 'todo') { list = data.list; target.innerHTML = todoMarkup(data); }
    else if (which === 'alarms') { alarmList = data.alarms || []; if (!editing) alarmsView(); }
    else target.innerHTML = homeMarkup(data);
  }
  /**
   * Opens a screen. direction: 1 when it comes in from the right (a swipe to the left), -1 from the left, 0 (asked
   * by voice) fades it up; from: how far the finger had already pulled the old screen (px). place: another town for
   * the weather (blank: home).
   */
  async function open(which, options = {}) {
    if (!ORDER.includes(which) && which !== 'town') return;
    if (Date.now() - orderAt > 60_000) void refreshOrder();
    if (which === 'todo') list = options.list ?? list;
    if (which === 'calendar') view = options.view || (kind === 'calendar' ? view : 'day');
    if (which === 'weather') place = String(options.place || '').slice(0, 100);
    const direction = Math.sign(options.direction || 0), from = Number(options.from) || 0;
    unfade(); // a screen fading away (or faded) comes back at full strength
    const wasOpen = Boolean(kind), old = page, oldSky = sky;
    clearInterval(loop); sky = null;
    if (which === 'alarms' || kind === 'alarms') editing = null;
    kind = which; opened = performance.now(); touch(); onChange(true);
    element.hidden = false; element.dataset.kind = which;
    const target = page = document.createElement('div');
    target.className = 'g-page'; target.dataset.kind = which;
    // From a swipe, alarms, lists and the calendar come in as a card beside the eyes.
    if (BRIEF.has(which) && options.brief) { target.dataset.brief = '1'; target.classList.add('brief'); }
    element.append(target);
    element.classList.toggle('see-eyes', target.dataset.brief === '1');
    pose(target);
    if (old) {
      old.style.pointerEvents = 'none';
      const gone = direction
        ? animate(old, [{ transform: `translateX(${from}px)` }, { transform: `translateX(${-direction * width()}px)`, opacity: 0.35 }], SLIDE_MS, true)
        : animate(old, [{ opacity: 1 }, { opacity: 0 }], OPEN_MS, true);
      void gone.then(() => { oldSky?.stop(); old.remove(); });
      void animate(target, direction
        ? [{ transform: `translateX(${direction * width() + from}px)` }, { transform: 'translateX(0)' }]
        : [{ opacity: 0, transform: 'scale(.96)' }, { opacity: 1, transform: 'scale(1)' }], direction ? SLIDE_MS : OPEN_MS);
    } else if (!wasOpen) {
      // Over the eyes: the dark round comes up; after a swipe on the face the screen slides in from that side.
      void animate(element, [{ opacity: 0 }, { opacity: 1 }], OPEN_MS);
      void animate(target, direction
        ? [{ transform: `translateX(${direction * width() * 0.6}px)` }, { transform: 'translateX(0)' }]
        : [{ opacity: 0, transform: 'scale(.92)' }, { opacity: 1, transform: 'scale(1)' }], direction ? SLIDE_MS : OPEN_MS + 80);
    }
    if (which === 'town') {
      render('town', { town: options.town, ask: options.ask }, target);
      // Reached by swiping: Axel asks out loud and listens for the town.
      if (!options.town && options.direction) void post('town/ask', {}).then((asked) => asked?.text && voice({ text: asked.text, listen: true })).catch(() => {});
      log('Glance · town');
      return;
    }
    const key = which === 'todo' ? `todo:${list}` : which === 'calendar' ? `calendar:${view}` : which === 'weather' ? `weather:${place.toLowerCase()}` : which;
    const cached = seen.get(key);
    if (cached) render(which, cached, target); else target.innerHTML = '<div class="g-loading">…</div>';
    const path = which === 'todo' && list ? `glance/todo?list=${encodeURIComponent(list)}`
      : which === 'calendar' && view !== 'day' ? `glance/calendar?view=${view}`
      : which === 'weather' && place ? `glance/weather?place=${encodeURIComponent(place)}` : `glance/${which}`;
    let data;
    try { data = await fetchJson(path); } catch (error) { data = { error: error.message }; }
    if (page !== target) return;
    if (data.error && cached) return; // keep what was shown rather than an error over it
    if (!data.error) seen.set(key, data);
    if (cached && JSON.stringify(cached) === JSON.stringify(data)) return;
    render(which, data, target);
    log(`Glance · ${which}`);
  }
  let swiped = 0;
  element.addEventListener('click', async (event) => {
    touch();
    if (performance.now() - swiped < 400) return;
    const townButton = event.target.closest?.('[data-town]');
    if (townButton) { event.stopPropagation(); townButton.disabled = true; await townAct(townButton.dataset.town); return; }
    if (kind === 'town') { event.stopPropagation(); return; } // a question waits: only its buttons, a swipe or the time close it
    // A tap on a card beside the eyes opens the whole screen.
    if (page?.dataset.brief === '1') { event.stopPropagation(); void open(kind); return; }
    // A tap on the calendar's title moves through its views: today and tomorrow, the week, the month.
    if (kind === 'calendar' && event.target.closest?.('.g-title')) {
      event.stopPropagation();
      void open('calendar', { view: { day: 'week', week: 'month', month: 'day' }[view] });
      return;
    }
    // The alarms screen: its buttons; a tap beside them closes it only from the list, never mid-change.
    if (kind === 'alarms') {
      const button = event.target.closest?.('button[data-act]');
      if (button) { event.stopPropagation(); await alarmAct(button); return; }
      if (editing) { event.stopPropagation(); return; }
    }
    const thing = event.target.closest?.('.g-todo');
    if (thing) {
      event.stopPropagation(); thing.classList.toggle('done');
      const done = await post('glance/todo', { list, text: thing.dataset.text }).catch((error) => ({ error: error.message }));
      if (done.error) { thing.classList.toggle('done'); log(`Lists · ${done.error}`); }
      return;
    }
    const tile = event.target.closest?.('.g-tile');
    if (!tile) { if (performance.now() - opened > 400) close(); return; }
    event.stopPropagation();
    if (tile.dataset.domain === 'climate') return;
    tile.classList.toggle('on'); tile.classList.add('busy');
    const done = await post('glance/toggle', { entity: tile.dataset.entity }).catch((error) => ({ error: error.message }));
    tile.classList.remove('busy');
    if (done.error) { tile.classList.toggle('on'); log(`Home · ${done.error}`); return; }
    setTimeout(() => { if (kind === 'home') void open('home'); }, 700);
  });
  // A sideways drag pulls the open screen with the finger; let go far or fast enough and the next one slides in (past
  // the ends, back to the eyes), else it springs back.
  let drag = null;
  const scaleOf = () => SIZE / (element.getBoundingClientRect().width || SIZE);
  element.addEventListener('pointerdown', (event) => { drag = { x: event.clientX, y: event.clientY, id: event.pointerId, at: event.timeStamp, dx: 0, speed: 0, moved: false }; touch(); });
  element.addEventListener('pointermove', (event) => {
    if (!drag || drag.id !== event.pointerId || !page) return;
    const scale = scaleOf(), dx = (event.clientX - drag.x) * scale, dy = (event.clientY - drag.y) * scale;
    if (!drag.moved) {
      if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      drag.moved = true;
      try { element.setPointerCapture(event.pointerId); } catch {}
    }
    const dt = Math.max(8, event.timeStamp - drag.at);
    drag.speed = 0.6 * ((dx - drag.dx) / dt) + 0.4 * drag.speed; drag.dx = dx; drag.at = event.timeStamp;
    page.style.transform = `translateX(${dx / scale}px)`;
  });
  function letGo(event, cancelled) {
    if (!drag || drag.id !== event.pointerId) return;
    const gesture = drag; drag = null;
    if (!gesture.moved || !page) return;
    event.stopPropagation(); swiped = performance.now();
    const from = gesture.dx / scaleOf(), target = page;
    target.style.transform = '';
    const fresh = event.timeStamp - gesture.at < 90, fling = fresh && Math.abs(gesture.speed) > 0.55 && Math.sign(gesture.speed) === Math.sign(gesture.dx);
    if (!cancelled && (Math.abs(gesture.dx) > 90 || (fling && Math.abs(gesture.dx) > 24))) swipe(gesture.dx < 0 ? 1 : -1, from);
    else void animate(target, [{ transform: `translateX(${from}px)` }, { transform: 'translateX(0)' }], BACK_MS);
  }
  element.addEventListener('pointerup', (event) => letGo(event, false));
  element.addEventListener('pointercancel', (event) => letGo(event, true));
  async function swipe(direction, from = 0) {
    flick(direction);
    // From the face (or a screen opened by voice) the screens with something on them are read again first (a local
    // answer, a few milliseconds).
    if ((!kind || !order.includes(kind)) && Date.now() - orderAt > 3000) await Promise.race([refreshOrder(), new Promise((r) => setTimeout(r, 600))]);
    if (!order.length) return close(direction, from);
    if (!kind) { const first = direction > 0 ? order[0] : order[order.length - 1]; return void open(first, { direction, brief: true }); }
    const i = order.indexOf(kind) + direction;
    if (i < 0 || i >= order.length || order.indexOf(kind) < 0) return close(direction, from);
    void open(order[i], { direction, from, brief: true });
  }
  return { open, close: () => close(), swipe, get kind() { return kind; }, get editing() { return Boolean(editing); } };
}
