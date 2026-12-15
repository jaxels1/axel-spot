// The Spot itself by voice: its speaker volume ("turn it up", "volume 6", "what's the volume") and turning it off or
// restarting it ("shut down", "restart"), which asks first and needs a yes. Done here at once, without the model (like
// lib/quick.mjs); the model has set_volume and power tools for other wordings (lib/tools.mjs).
// The page's volume is 0 to 100; it is said 0 to 10, as Echo devices do.
import { plain } from './quick.mjs';

const WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, 'a hundred': 100, 'one hundred': 100 };
const NUMBER = String.raw`(\d{1,3}|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?: (?:one|two|three|four|five|six|seven|eight|nine))?|a hundred|one hundred|${Object.keys(WORDS).join('|')})`;
const THING = String.raw`(?:volume|sound|speaker|music)`;
const MORE = String.raw`(?: (a (?:bit|little|tad|lot)|way|more|some|please|a little bit|a bit more|a lot more))*`;
const UP = new RegExp(String.raw`^(?:(?:turn|crank|bring) (?:it|that|yourself|the ${THING}) up|turn up (?:the )?${THING}|${THING} up|louder|(?:be|speak|talk|get|go) louder|make (?:it|yourself) louder|(?:raise|increase) (?:the )?${THING}|up the ${THING}|(?:it's|its|you're|youre) too quiet|i can't hear you)${MORE}$`);
const DOWN = new RegExp(String.raw`^(?:(?:turn|bring) (?:it|that|yourself|the ${THING}) down|turn down (?:the )?${THING}|${THING} down|quieter|softer|(?:be|speak|talk|get|go) (?:quieter|softer)|make (?:it|yourself) (?:quieter|softer)|(?:lower|decrease|reduce) (?:the )?${THING}|(?:it's|its|you're|youre|that's|thats) too loud|not so loud)${MORE}$`);
const SET = new RegExp(String.raw`^(?:(?:set|turn|change|put|make) (?:the )?${THING} (?:to |at |on )?|${THING} (?:to |at |on )?)${NUMBER}(?:%| percent| out of (?:ten|10))?$`);
const MAX = new RegExp(String.raw`^(?:${THING} (?:to )?(?:max|maximum|full|all the way up)|(?:max|maximum|full) ${THING}|turn (?:it|the ${THING}) all the way up)$`);
const ZERO = new RegExp(String.raw`^(?:mute (?:the |your )?${THING}|${THING} (?:off|to zero|zero)|turn (?:it|the ${THING}) all the way down)$`);
const ASK = new RegExp(String.raw`^(?:what(?:'s| is) (?:the|your) ${THING}(?: at| level)?|what ${THING} (?:are you|is it)(?: at| on)?|how loud are you)$`);
const OFF = /^(?:shut (?:yourself |it |the spot |jaxels |axel )?down|shut down (?:yourself|the spot|jaxels|axel|the device)|power (?:yourself |the spot |jaxels |axel )?(?:off|down)|power down|turn (?:yourself|the spot|jaxels|the device) off|turn off (?:yourself|the spot|jaxels|the device)|switch (?:yourself )?off)(?: now| please)?$/;
const RESTART = /^(?:restart|reboot)(?: yourself| the spot| jaxels| axel| the device)?(?: now| please)?$/;
const YES = /^(?:yes|yeah|yep|yup|sure|ok|okay|do it|go ahead|confirm|please|yes please|yes do it|i'm sure|im sure|shut down|turn off|power off|restart|reboot)(?: please| do it| now| go ahead)?$/;
const NO = /^(?:no|nope|nah|cancel|don't|dont|never mind|nevermind|stop|wait|no thanks|not now|stay on)\b/;

// Bedtime (public/bedtime.mjs) by voice: dark now until morning, or the day back.
const NIGHT = /^(?:good ?night|nighty night|night night|(?:i'm|im|i am) going to (?:bed|sleep)|(?:go|time) to (?:bed|sleep)|(?:turn|switch) (?:off )?(?:the |your )?(?:screen|display)(?: off)?|(?:screen|display) off|lights out|bedtime|go dark)(?: now| please| jaxels| axel| computer)*$/;
const MORNING = /^(?:good ?morning|(?:turn|switch) (?:on )?(?:the |your )?(?:screen|display)(?: on)?|(?:screen|display) on|wake up|rise and shine)(?: now| please| jaxels| axel| computer)*$/;

// The Spot as a Bluetooth speaker (BtSpeaker.java on the Spot): pairing for two minutes, or letting the phone go.
const PHONE = String.raw`(?:(?:my|a|the|your|new) )?(?:phone|iphone|android|tablet|ipad|laptop|computer|device|bluetooth|speaker)`;
const PAIR = new RegExp(String.raw`^(?:(?:start |turn on |enter |go into )?(?:bluetooth )?pairing(?: mode)?|pair(?: with)?(?: ${PHONE})?(?: (?:to|with) (?:you|yourself|axel|jaxels|bluetooth))?|(?:connect|link) (?:${PHONE})(?: (?:to|with) (?:you|yourself|axel|jaxels|bluetooth))?(?: over bluetooth| by bluetooth)?|(?:turn on|switch on|enable) bluetooth|bluetooth (?:on|pairing|pair)|(?:be|become|act as) a bluetooth speaker)(?: please| now)*$`);
const UNPAIR = new RegExp(String.raw`^(?:disconnect(?: ${PHONE})?(?: (?:from )?bluetooth)?|(?:stop|cancel) (?:bluetooth )?pairing|bluetooth (?:off|disconnect)|(?:turn|switch) off bluetooth|disable bluetooth)(?: please| now)*$`);

const level = (percent) => Math.round(percent / 10);
function number(word) {
  if (/^\d+$/.test(word)) return Number(word);
  if (Object.hasOwn(WORDS, word)) return WORDS[word];
  const [tens, unit] = word.split(' ');
  return (WORDS[tens] ?? NaN) + (WORDS[unit] ?? NaN);
}
const volumeReply = (percent) => `[[nod]] Volume ${level(percent)}.`;

/** A request about the Spot itself, or null. volume is the page's level (0 to 100) when the request was made; pending is
 * 'off' or 'restart' when jaxels has just asked "Shut down?" and waits for a yes. Returns { reply, device: { volume } |
 * { power }, confirm: 'off' | 'restart' }: device is done by the page; confirm means jaxels asks and listens again. */
export function deviceCommand(text, { volume, pending = null } = {}) {
  const said = plain(text), now = Number.isFinite(Number(volume)) ? Math.max(0, Math.min(100, Number(volume))) : 50;
  if (pending) {
    if (YES.test(said)) return { device: { power: pending }, reply: pending === 'off' ? 'Okay, shutting down. Bye!' : 'Okay, restarting. Back in a minute.' };
    if (NO.test(said)) return { reply: "Okay, I'll stay on." };
  }
  if (PAIR.test(said)) return { device: { bluetooth: 'pair' }, reply: '[[eager]] Ready to pair. On your phone, open Bluetooth and pick Axel.' };
  if (UNPAIR.test(said)) return { device: { bluetooth: 'disconnect' }, reply: '[[nod]] Bluetooth disconnected.' };
  if (NIGHT.test(said)) return { device: { bedtime: 'night' }, reply: "[[sleepy]] Goodnight. I'll still hear you if you need me." };
  if (MORNING.test(said)) return { device: { bedtime: 'morning' }, reply: /morning/.test(said) ? '[[happy]] Good morning!' : '[[nod]] Screen on.' };
  if (OFF.test(said)) return { confirm: 'off', reply: '[[curious]] Shut down? Say yes to turn me off.' };
  if (RESTART.test(said)) return { confirm: 'restart', reply: '[[curious]] Restart? Say yes to restart me.' };
  if (ASK.test(said)) return { reply: `The volume is ${level(now)}.` };
  const step = (match) => (/lot|way/.test(match.slice(1).join(' ')) ? 30 : 10);
  const up = UP.exec(said);
  if (up) { const next = Math.min(100, now + step(up)); return { device: { volume: next }, reply: next === now ? "I'm as loud as I go." : volumeReply(next) }; }
  const down = DOWN.exec(said);
  if (down) { const next = Math.max(0, now - step(down)); return { device: { volume: next }, reply: volumeReply(next) }; }
  if (MAX.test(said)) return { device: { volume: 100 }, reply: volumeReply(100) };
  if (ZERO.test(said)) return { device: { volume: 0 }, reply: volumeReply(0) };
  const set = SET.exec(said);
  if (set) {
    const value = number(set[1]), percent = /percent|%/.test(said) || value > 10 ? value : value * 10;
    if (!(percent >= 0 && percent <= 100)) return null;
    return { device: { volume: Math.round(percent) }, reply: volumeReply(percent) };
  }
  return null;
}

/** The model's set_volume tool: level 0 to 10, or change up or down from the page's level. */
export function volumeFor(input, volume) {
  const now = Number.isFinite(Number(volume)) ? Math.max(0, Math.min(100, Number(volume))) : 50;
  if (Number.isFinite(input?.level)) return Math.round(Math.max(0, Math.min(10, input.level)) * 10);
  if (input?.change === 'up') return Math.min(100, now + 10);
  if (input?.change === 'down') return Math.max(0, now - 10);
  return null;
}
export { level as volumeLevel };
