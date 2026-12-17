// Requests jaxels carries out itself, without asking a model. A model takes seconds to call a tool and then needs
// a second request to say it is done, so by the end of "your timer is set for 20 seconds, anything else?" a 20 s
// timer was nearly over. A request read here for certain (a timer, cancelling one, the time, the date) is done in
// milliseconds with a short reply. Anything less clear still goes to the model.
import { string } from './state.mjs';
import { spoken, spokenExpression, spokenSum } from './calc.mjs';
import { localStamp, nextDue, readAlarm, spokenRepeat } from './alarms.mjs';

const UNITS = { zero: 0, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const words = (table) => Object.keys(table).join('|');
const NUM = String.raw`(?:\d+(?:\.\d+)?|(?:${words(TENS)})(?: (?:${words(UNITS)}))?|${words(TEENS)}|${words(UNITS)})`;
const UNIT = String.raw`(?:hours?|hrs?|minutes?|mins?|seconds?|secs?)`;
const PART = String.raw`${NUM}(?: and a half)? ${UNIT}(?: and a half)?`;
const DURATION = String.raw`(?:half an? (?:hour|minute)|${PART}(?:(?: and | )${PART})*)`;
const LABEL = String.raw`[a-z]+(?: [a-z]+)?`;
const TIMER = [
  new RegExp(String.raw`^(?:(?:set|start|make|put on|give me|i need|i want) )?(?:(?:me )?(?:a|an|the) )?(${DURATION}) (?:(${LABEL}) )?timer(?: for (?:the )?(${LABEL}))?$`),
  new RegExp(String.raw`^(?:(?:set|start|make|put on|give me|i need|i want) )?(?:(?:me )?(?:a|an|the) )?(?:(${LABEL}) )?timer (?:for|of|on) (${DURATION})(?: for (?:the )?(${LABEL}))?$`),
];
// "Skip tomorrow's alarm", "skip my next alarm", "no alarm tomorrow", "cancel my alarm just for tomorrow": one ringing.
const SKIP = /^(?:skip (?:my |the )?(?:(?:tomorrow(?: morning)?'?s|next|monday's|tuesday's|wednesday's|thursday's|friday's|saturday's|sunday's) )?alarm(?: (?:for )?tomorrow(?: morning)?| this once| once)?|skip (?:my |the )?alarm|(?:cancel|turn off|switch off) (?:my |the )?(?:(?:tomorrow(?: morning)?'?s|next) )?alarm (?:just )?(?:for )?(?:tomorrow(?: morning)?|this once|once)|(?:no|don't wake me(?: up)?) (?:alarm )?(?:tomorrow(?: morning)?)|(?:cancel|turn off) (?:my |the )?(?:tomorrow(?: morning)?'?s) alarm)$/;
// All alarms off for a while (a trip) and back on: kept, not deleted ("cancel my alarms" deletes them).
const ALARMS_OFF = /^(?:turn off|switch off|disable|pause)(?: all(?: of)?)?(?: my| the)? alarms(?: for now| for a while| while i'm away| for the week)?$/;
const ALARMS_ON = /^(?:turn|switch) (?:all )?(?:of )?(?:my |the )?alarms (?:back )?on(?: again)?$|^(?:turn on|switch on|turn back on|enable|resume|unpause)(?: all(?: of)?)?(?: my| the)? alarms(?: again)?$/;
const CANCEL = /^(?:cancel|stop|delete|remove|clear|end|turn off)(?: (all(?: of)?(?: the| my)?|the|my|that|this))? (timer|alarm|reminder)(s?)$/;
const TIME = /^(?:what(?:'s| is) the time|what time is it|tell me the time|do you know (?:the time|what time it is))(?: now| right now)?$/;
const LIST = /^(?:(?:what|which) (timer|alarm|reminder)s? (?:do i have|have i got|are (?:there|set|running|on))(?: set| running| on)?|(?:list|show|tell me)(?: me)?(?: all)? (?:my |the )?(timer|alarm|reminder)s?|do i have (?:any |a )?(timer|alarm|reminder)s?(?: set| running| on)?|(?:are there|is there) (?:any |a )?(timer|alarm|reminder)s?(?: set| running| on)?)$/;
const LEFT = /^(?:how (?:long|much time)(?: is| has)? (?:left|remaining) (?:on|for) (?:the|my) timer|how long (?:until|till|before) (?:the|my) timer (?:goes off|is done|rings|ends)|how much (?:longer|time) (?:on|for) (?:the|my) timer|how long left on (?:the|my) timer)$/;
const DATE = /^(?:what(?:'s| is) (?:the date|today's date)|what day is (?:it|today)|what(?:'s| is) today)(?: today)?$/;
const NOT_LABELS = new Set(['a', 'an', 'the', 'me', 'my', 'new', 'quick', 'countdown', 'kitchen timer']);

// Lower case, no punctuation, no "hey jaxels, can you ... please".
export function plain(text) {
  let said = string(text, 300).toLowerCase().replace(/[’‘]/g, "'").replace(/(\d)\.(\d)/g, '$1\u0000$2')
    .replace(/[.,!?;:"]/g, ' ').replace(/\u0000/g, '.').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  const lead = /^(?:hey |hi |ok |okay |um |uh |so |jaxels? |please |can you |could you |would you |will you |can i get |i'd like |go ahead and )/;
  const tail = / (?:please|for me|now|thanks|thank you|jaxels?)$/;
  for (let i = 0; i < 6 && lead.test(said); i++) said = said.replace(lead, '');
  for (let i = 0; i < 4 && tail.test(said); i++) said = said.replace(tail, '');
  return said;
}

function count(text) {
  if (/^\d/.test(text)) return Number(text);
  const [first, second] = text.split(' ');
  return (TENS[first] ?? TEENS[first] ?? UNITS[first]) + (second ? UNITS[second] : 0);
}

// "1 hour and 30 minutes" → 5400. NaN for anything it cannot read.
export function seconds(duration) {
  const half = /^half an? (hour|minute)$/.exec(duration);
  if (half) return half[1] === 'hour' ? 1800 : 30;
  let total = 0;
  for (const part of duration.matchAll(new RegExp(String.raw`(${NUM})( and a half)? (${UNIT})( and a half)?`, 'g'))) {
    const size = part[3].startsWith('h') ? 3600 : part[3].startsWith('m') ? 60 : 1;
    total += (count(part[1]) + (part[2] || part[4] ? 0.5 : 0)) * size;
  }
  return Math.round(total);
}

// 90 → "1 minute and 30 seconds".
export function spokenDuration(total) {
  const parts = [[Math.floor(total / 3600), 'hour'], [Math.floor(total % 3600 / 60), 'minute'], [total % 60, 'second']]
    .filter(([n]) => n > 0).map(([n, unit]) => `${n} ${unit}${n === 1 ? '' : 's'}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || '0 seconds';
}

const clock = (date) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(date);
const today = (date) => new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(date);

// "7:00 AM tomorrow", "3:05 PM", "9:00 AM on Tuesday".
export function spokenWhen(due, now = new Date()) {
  const at = new Date(due), days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return clock(at);
  if (days === 1) return `${clock(at)} tomorrow`;
  return days < 7 ? `${clock(at)} on ${new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(at)}` : `${clock(at)} on ${today(at)}`;
}

// Time left, said the way a person would: seconds near the end, whole minutes once it is long.
function left(ms) {
  const total = Math.max(1, Math.round(ms / 1000));
  return spokenDuration(total >= 600 ? Math.round(total / 60) * 60 : total);
}

// "You have one timer, 4 minutes and 10 seconds left." Read from the store, never from memory.
function listing(kind, alarms, now) {
  const waiting = alarms.filter((item) => item.kind === kind && !item.fired && (item.due > +now || item.off)).sort((a, b) => a.off - b.off || a.due - b.due);
  if (!waiting.length) return `You have no ${kind}s set.`;
  const named = (item) => item.label && item.label.toLowerCase() !== kind ? item.label : '';
  const one = (item) => {
    if (kind === 'timer') return `${named(item) ? `the ${timerName(named(item)).toLowerCase()}` : 'one'} with ${left(item.due - now)} left`;
    if (kind === 'alarm') return `${item.repeat ? `${clock(new Date(item.due))} ${spokenRepeat(item.repeat)}` : item.off ? clock(new Date(item.due)) : spokenWhen(item.due, now)}${named(item) ? ` (${named(item)})` : ''}${item.off ? ', turned off' : ''}`;
    return `${named(item) || 'a reminder'} at ${spokenWhen(item.due, now)}`;
  };
  if (waiting.length === 1) {
    const [item] = waiting;
    if (kind === 'timer') return `${named(item) ? `Your ${timerName(named(item)).toLowerCase()}` : 'Your timer'} has ${left(item.due - now)} left.`;
    return kind === 'alarm' ? `You have an alarm at ${one(item)}.` : `You have one reminder: ${one(item)}.`;
  }
  const items = waiting.slice(0, 5).map(one);
  return `You have ${waiting.length} ${kind}s: ${items.slice(0, -1).join(', ')} and ${items.at(-1)}.`;
}

// "pasta" → "Pasta timer"; a model's "oven timer" stays "Oven timer"; no label → "Timer".
function timerName(label) {
  const name = String(label || '').replace(/\s*timer$/i, '').trim();
  return name ? `${name[0].toUpperCase()}${name.slice(1)} timer` : 'Timer';
}

// What to do for a request, or null to ask the model. alarms is the list of timers, alarms and reminders.
// Doom (public/doom.mjs), said as "run Doom".
const DOOM = /^run doom$/;

export function quickCommand(text, alarms = [], now = new Date()) {
  const said = plain(text);
  if (DOOM.test(said)) return { doom: true, reply: '' };
  if (TIME.test(said)) return { reply: `It's ${clock(now)}.` };
  if (DATE.test(said)) return { reply: `It's ${today(now)}.` };
  const list = LIST.exec(said);
  // "Show my alarms" also opens the alarms screen, where they can be changed by touch (public/glance.mjs).
  if (list) { const kind = list.slice(1).find(Boolean); return { reply: listing(kind, alarms, now), ...(kind === 'alarm' && /^(?:show|list)/.test(said) ? { glance: 'alarms' } : {}) }; }
  if (LEFT.test(said)) return { reply: listing('timer', alarms, now) };
  for (const [index, pattern] of TIMER.entries()) {
    const match = pattern.exec(said);
    if (!match) continue;
    const [duration, ...labels] = index === 0 ? [match[1], match[2], match[3]] : [match[2], match[1], match[3]];
    const total = seconds(duration), label = labels.find((name) => name && !NOT_LABELS.has(name)) || '';
    if (!(total >= 1 && total <= 86400)) return null;
    return { tool: 'set_timer', input: { seconds: total, ...(label ? { label } : {}) },
      reply: `[[nod]] ${timerName(label)} set for ${spokenDuration(total)}.` };
  }
  // "Wake me up at 6:30", "set an alarm for 7 every weekday" (lib/alarms.mjs).
  const alarm = readAlarm(said, +now);
  if (alarm) {
    const when = alarm.repeat ? `${clock(new Date(alarm.due))} ${spokenRepeat(alarm.repeat)}` : spokenWhen(alarm.due, now);
    return { tool: 'set_alarm', input: { when: localStamp(alarm.due), ...(alarm.repeat ? { repeat: alarm.repeat } : {}) }, reply: `[[nod]] Alarm set for ${when}.` };
  }
  if (SKIP.test(said)) {
    const day = /tomorrow/.test(said) ? 1 : (/(mon|tues|wednes|thurs|fri|satur|sun)day's/.exec(said) || [])[1];
    const waiting = alarms.filter((item) => item.kind === 'alarm' && !item.fired && !item.off).sort((a, b) => a.due - b.due);
    const names = ['sun', 'mon', 'tues', 'wednes', 'thurs', 'fri', 'satur'];
    const onDay = (item) => {
      const at = new Date(item.due);
      if (day === 1) { const t = new Date(now); t.setDate(t.getDate() + 1); return at.toDateString() === t.toDateString(); }
      return day ? names[at.getDay()] === day : true;
    };
    const item = waiting.find(onDay);
    if (!item) return { reply: waiting.length ? `You have no alarm ${day === 1 ? 'tomorrow' : day ? `on ${day}day` : 'waiting'}.` : 'You have no alarms set.' };
    if (!item.repeat) return { cancel: [item.id], reply: `[[nod]] Your ${clock(new Date(item.due))} alarm is cancelled.` };
    const at = new Date(item.due), next = nextDue(item.repeat, at.getHours(), at.getMinutes(), item.due);
    return { tool: 'skip_alarm', input: { id: item.id }, reply: `[[nod]] Skipped. It rings again ${spokenWhen(next, now)}.` };
  }
  if (ALARMS_OFF.test(said) || ALARMS_ON.test(said)) {
    const on = ALARMS_ON.test(said), mine = alarms.filter((item) => item.kind === 'alarm' && !item.fired);
    if (!mine.length) return { reply: 'You have no alarms set.' };
    const changing = mine.filter((item) => Boolean(item.off) === on);
    if (!changing.length) return { reply: on ? 'Your alarms are already on.' : 'Your alarms are already off.' };
    const count = changing.length === 1 ? 'Your alarm is' : changing.length === 2 ? 'Both alarms are' : `All ${changing.length} alarms are`;
    return { tool: 'alarms_on', input: { on }, reply: on ? `[[nod]] ${count} back on.` : `[[nod]] ${count} off. Say "turn my alarms back on" when you want them again.` };
  }
  const cancel = CANCEL.exec(said);
  if (cancel) {
    const [, which = '', kind, plural] = cancel;
    const waiting = alarms.filter((item) => item.kind === kind && !item.fired).sort((a, b) => b.id - a.id);
    if (!waiting.length) return { reply: `You have no ${kind}s set.` };
    const every = Boolean(plural) || which.startsWith('all');
    // Several and "the timer": which one is the model's call. "That timer" is the last one set.
    if (!every && waiting.length > 1 && !/^(that|this)$/.test(which)) return null;
    const ids = every ? waiting.map((item) => item.id) : [waiting[0].id];
    const name = kind[0].toUpperCase() + kind.slice(1);
    return { cancel: ids, reply: ids.length > 1 ? `${ids.length === 2 ? 'Both' : `All ${ids.length}`} ${kind}s cancelled.` : `${name} cancelled.` };
  }
  // A plain sum ("what's 15 times 23"): worked out exactly here (lib/calc.mjs), the model never asked.
  const sum = spokenSum(said);
  if (sum) return { reply: sum.reply };
  return null;
}

// After a model's tool call that needs no more words (a timer set, an alarm cancelled), jaxels says it is done itself
// instead of asking the model a second time. Null when the model should answer: another tool, or an error.
const ACTIONS = new Set(['set_timer', 'set_alarm', 'set_reminder', 'cancel_alarm']);
const FACE = new Set(['set_expression', 'perform_sequence', 'eye_gesture', 'os_morph']);
export function confirmation(calls, results, now = new Date()) {
  // One sum worked out (calculate): its answer is said at once, without a second request to the model, with the sum
  // itself, so a question the small model read wrong is plain to hear ("84.5 times 0.2 divided by 3 is 5.63").
  const sums = calls.filter((call) => call.name === 'calculate');
  if (sums.length === 1 && calls.every((call) => call.name === 'calculate' || FACE.has(call.name))) {
    const result = results[calls.indexOf(sums[0])]?.result;
    if (result?.result === undefined) return null;
    const said = spokenExpression(result.expression);
    return `${said ? `${said[0].toUpperCase()}${said.slice(1)} is` : "That's"} ${spoken(result.result)}.`;
  }
  // A recipe's steps shown (show_steps): its first step is said at once.
  const shown = calls.filter((call) => call.name === 'show_steps');
  if (shown.length === 1 && calls.every((call) => call === shown[0] || FACE.has(call.name))) return results[calls.indexOf(shown[0])]?.result?.say || null;
  // A screen shown (show_screen) and nothing else: said in a few words at once.
  const screens = calls.filter((call) => call.name === 'show_screen');
  if (screens.length === 1 && calls.every((call) => call === screens[0] || FACE.has(call.name))) {
    const result = results[calls.indexOf(screens[0])]?.result || {};
    return { weather: "Here's the weather.", radar: "Here's the rain map.", calendar: "Here's your calendar.", alarms: 'Here are your alarms.',
      todo: "Here's your list.", home: "Here's your home.", face: 'Okay.' }[result.shown] || null;
  }
  // The volume set, or "Shut down?" asked (lib/device.mjs): said at once too.
  const own = calls.filter((call) => call.name === 'set_volume' || call.name === 'power');
  if (own.length === 1 && calls.every((call) => own.includes(call) || FACE.has(call.name))) {
    const result = results[calls.indexOf(own[0])]?.result || {};
    if (Number.isFinite(result.volume)) return `Volume ${result.volume}.`;
    if (result.asked === 'off') return 'Shut down? Say yes to turn me off.';
    if (result.asked === 'restart') return 'Restart? Say yes to restart me.';
    return null;
  }
  if (!calls.some((call) => ACTIONS.has(call.name)) || !calls.every((call) => ACTIONS.has(call.name) || FACE.has(call.name))) return null;
  const lines = [];
  for (const [index, call] of calls.entries()) {
    if (!ACTIONS.has(call.name)) continue;
    const result = results[index]?.result || {}, item = result.scheduled;
    if (result.error || (call.name === 'cancel_alarm' ? result.removed !== true : !item)) return null;
    if (call.name === 'cancel_alarm') lines.push('Cancelled.');
    else if (call.name === 'set_timer') lines.push(`${timerName(item.label)} set for ${spokenDuration(Math.max(1, Math.round((item.due - now) / 1000)))}.`);
    else if (call.name === 'set_alarm') lines.push(`Alarm set for ${spokenWhen(item.due, now)}.`);
    else lines.push(`I'll remind you at ${spokenWhen(item.due, now)}.`);
  }
  return lines.join(' ');
}

// ---- music (lib/music.mjs) ----------------------------------------------------------------------------------------
// "play <something>" searches YouTube Music through the home server; the rest act on what is playing. Games and the
// like ("play a game", "play trivia") still go to the model.
const PLAY = /^(?:play|put on|shuffle|listen to|i want to (?:hear|listen to)|let's (?:hear|listen to)|let me hear)(?: (?:me|us))? (.+)$/;
// "Play" said across the room can come back from Whisper as another word ("Put the song kick by the ocean", "Quail
// song I just made by Bruce" on the Spot, Dec 2026). Before "song" or "track" it can only have been "play".
const MISHEARD_PLAY = /^(?:put|quail|flay|clay|lay|pray|played|plays|plate|place|blame|blay|plague) (?=(?:the |a )?(?:song|track)\b)/;
const NOT_MUSIC = /\b(?:game|games|trivia|quiz|joke|jokes|riddle|riddles|pretend|hide and seek|rock paper scissors|tic tac toe|(?:20|twenty) questions|i spy|with me|a trick|dead|fair|it cool|it safe|catch)\b/;
const RESUME = /^(?:resume|unpause|continue|play|keep playing|play (?:the )?music(?: again)?|(?:resume|continue|unpause) (?:the |my )?(?:music|song|playback))$/;
const PAUSE = /^(?:pause|pause (?:the |this |my )?(?:music|song|track|it|playback)|hold (?:the )?music)$/;
const STOP = /^(?:stop|stop (?:the |this |my )?(?:music|song|track|playing|playback|it)|turn (?:off|the music off)|turn off (?:the |this )?(?:music|song)|music off|quiet|be quiet|silence|enough)$/;
const NEXT = /^(?:skip|next|skip (?:this|it|the song|this song|this track|the track|this one|ahead)|next (?:song|track|one)|play (?:the )?next (?:song|track|one)|(?:i )?don't like this(?: song| one)?)$/;
const BACK = /^(?:previous|go back|back|previous (?:song|track|one)|last (?:song|track)|play (?:the )?(?:previous|last) (?:song|track|one)(?: again)?|replay|restart (?:the |this )?(?:song|track)|start (?:the |this )?(?:song|track) (?:again|over))$/;
// "Repeat the song": the song playing starts again each time it ends, until "stop repeating", another song or "stop".
const SONG = "(?:the |this |that )?(?:song|track|one|music)";
const REPEAT_ON = new RegExp(`^(?:repeat|loop|repeat (?:it|this|that)|(?:repeat|loop) ${SONG}|(?:put|play|keep|set) (?:it|this|that|${SONG}) on (?:repeat|loop|a loop)|(?:turn on|switch on) (?:the )?repeat|repeat on|play (?:it|this|that|${SONG}) (?:again and again|over and over(?: again)?|on repeat))$`);
const REPEAT_OFF = new RegExp(`^(?:stop (?:repeating|looping)(?: (?:it|this|that|${SONG}))?|(?:don't|do not) (?:repeat|loop)(?: (?:it|this|that|${SONG}))?(?: anymore)?|repeat off|loop off|turn (?:the )?repeat off|turn off (?:the )?repeat|(?:no|no more) (?:repeat|repeating)|(?:take it|take this|turn it) off repeat)$`);
const REPEAT_SONG = new RegExp(`^(?:repeat|loop) ${SONG}$`);
const ON_REPEAT = / on (?:repeat|loop|a loop)$/;
const LYRICS = /^(?:(?:show|open|display|put up|turn on)(?: me)?(?: the)? lyrics|lyrics|what are the (?:lyrics|words))$/;
const COVER = /^(?:(?:hide|close|turn off)(?: the)? lyrics|(?:show|go back to)(?: me)? the (?:cover|album art|album cover|player))$/;
const WHAT = /^(?:what(?:'s| is) (?:this|that|playing|this song|the song|that song|this track|this music)|what(?:'s| is) playing(?: right)?(?: now)?|what song (?:is (?:this|that|playing)|was that)|who (?:is this|sings this|is singing|is playing|is this by|made this)|what am i listening to|name (?:this|that) (?:song|track)|what(?:'s| is) the name of (?:this|that) song)$/;

// "some jazz music" → "jazz music"; "music", "something", "some songs" → popular songs.
// "the song best day ever" → "best day ever"; "a song by queen" → "queen". "play the song" alone (the name was cut off:
// the Spot stopped listening at a pause) → '' (ask which song).
const NAMED = /^(?:(?:the|a|this|that) )?(?:song|track|tune)(?: (?:called|named|titled))?(?: by)?(?: |$)/;
// A question or a request is not the name of a song.
const NOT_A_SONG = /^(?:what|what's|who|who's|when|where|why|how|is|are|can|could|would|will|do|does|did|should|set|tell|turn|show|open|call|remind|cancel (?:the|my)|stop|pause)\b/;
const NO_SONG = /^(?:never ?mind|nothing|cancel|forget it|no|nope|none|no thanks)$/;
// Asking jaxels to choose ("something you recommend", "your favorite song", "surprise me") or asking for a feeling or
// a moment ("happy music", "something upbeat", "songs to study to") goes to the model: it picks something specific and
// plays it with its play_music tool. Searched word for word, "something you recommend" found a song called that.
const MOODS = 'happy|sad|chill|chilled|calm|relaxing|relaxed|upbeat|energetic|hype|cheerful|mellow|sleepy|romantic|angry|moody|cozy|cosy|focus|study|studying|workout|gym|party|dance|danceable|feel good|uplifting|peaceful|soothing|motivating|motivational|summer|rainy day|road trip|sunday|morning|bedtime|dinner';
const CHOOSE = new RegExp(String.raw`\b(?:recommend\w*|suggest\w*|you (?:like|love|pick|choose|think|want|enjoy)|your (?:favou?rite|pick|choice|taste)|surprise me|whatever you|something (?:good|nice|fun|new|different|cool|for|to|that|like)|anything (?:good|for|to|that)|(?:music|songs?|tunes) (?:for|to) )|^(?:something|anything|some) (?:${MOODS})\b|\b(?:${MOODS}) (?:music|songs?|tunes|vibes|playlist|beats|stuff)\b`);
function musicQuery(said) {
  const query = said.replace(/ (?:on|from) (?:youtube(?: music)?|spotify|the radio)$/, '').replace(/^(?:some|any|a few|a bit of|something) /, '').trim();
  if (/^(?:music|songs|something|anything|tunes|a song|whatever|the music)$/.test(query)) return 'top hits';
  return query.replace(NAMED, '').trim();
}

/** What was said without the wake phrase in front: "Hey computer. Play best day of my life" → "Play best day of my
 * life". The recording starts the moment the wake phrase is heard, and the end of it can still be in the recording
 * (on the Spot, Dec 6 2026). With nothing after it, the words are left as they were. */
export function withoutWake(text, phrase) {
  const words = plain(phrase || '').split(' ').filter(Boolean);
  if (!words.length) return text;
  const escape = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lead = new RegExp(`^[^a-z0-9]*(?:(?:hey|hi|ok|okay)[^a-z0-9]+)?${words.map(escape).join('[^a-z0-9]+')}\\b[^a-z0-9]*`, 'i');
  return String(text).replace(lead, '') || text;
}

/** A music request read for certain: { music: action, query?, reply? }, or null. music is the page's player:
 * { track: { title, artist }, playing } or null when nothing is loaded. */
export function musicCommand(text, music, askedSong = false) {
  const said = plain(text), loaded = Boolean(music?.track);
  if (WHAT.test(said)) {
    if (!loaded) return { music: 'none', reply: 'Nothing is playing right now.' };
    const { title, artist, now } = music.track;
    // A station that sends its song titles (lib/radio.mjs): the song, then the station.
    if (now) {
      const [singer, ...song] = now.split(' - ');
      return { music: 'none', reply: song.length ? `This is ${song.join(' - ')} by ${singer}, on ${title}.` : `This is ${now}, on ${title}.` };
    }
    if (artist === 'Radio') return { music: 'none', reply: `This is ${title}. The station doesn't say which song.` };
    return { music: 'none', reply: `This is ${title}${artist ? ` by ${artist}` : ''}.` };
  }
  if (loaded) {
    if (REPEAT_OFF.test(said)) return { music: 'repeat-off', reply: 'Okay, no more repeating.' };
    if (REPEAT_ON.test(said)) return { music: 'repeat', reply: `Repeating ${music.track.title || 'this song'}.` };
    if (PAUSE.test(said)) return { music: 'pause' };
    if (STOP.test(said)) return { music: 'stop' };
    if (NEXT.test(said)) return { music: 'next' };
    if (BACK.test(said)) return { music: 'previous' };
    if (RESUME.test(said)) return { music: 'resume' };
    if (LYRICS.test(said)) return { music: 'lyrics' };
    if (COVER.test(said)) return { music: 'cover' };
  }
  if (!loaded && REPEAT_SONG.test(said)) return { music: 'none', reply: 'Nothing is playing right now.' };
  const play = PLAY.exec(said.replace(MISHEARD_PLAY, 'play '));
  if (play && CHOOSE.test(play[1])) return null;
  if (play && !NOT_MUSIC.test(said)) {
    // "Play Riptide on repeat": that song, repeating.
    const repeat = ON_REPEAT.test(play[1]), query = musicQuery(play[1].replace(ON_REPEAT, ''));
    if (!query) return { music: 'ask', reply: 'Which song?' };
    if (query.length <= 120) return { music: 'play', query, ...(repeat ? { repeat } : {}) };
  }
  // The answer to "Which song?": a short reply is the song's name.
  if (askedSong && said && said.split(' ').length <= 10 && !NOT_MUSIC.test(said) && !NOT_A_SONG.test(said)) {
    if (NO_SONG.test(said)) return { music: 'none', reply: 'Okay.' };
    if (CHOOSE.test(said)) return null;
    const query = musicQuery(said);
    if (query) return { music: 'play', query };
  }
  return null;
}
