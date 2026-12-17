// When a spoken request is over. Each 80 ms of microphone sound (its loudness, RMS) goes through heard(); it says when
// to stop recording.
//  - Speech starts with a sound at or above the gate (settings, vad).
//  - Once someone is talking, quieter sound counts as speech too, down to 40% of the gate: the soft middle of a phrase
//    ("of my" in "best day of my life") and the ends of words. In a noisy room that lower level stays above twice
//    the quietest sound heard so far, so the room alone never keeps it going.
//  - It ends after `pause` ms with nothing that counts as speech, or `pause` + 1500 ms after the last loud sound,
//    so steady noise between the two levels (music playing, a fan) cannot hold it open.
//  - With no speech at all it gives up after 6.1 s (or the follow-up window, `noSpeech` ms), and nothing records longer
//    than 30 s.
export const NO_SPEECH_MS = 6100, LONGEST_MS = 30000, SOFT_EXTRA_MS = 1500;

// The follow-up window listens without the wake word, so talk in the room must not start a turn. Someone speaking to
// the Spot is close: about as loud as the voice that just asked it something. Talk from across the room or a TV is
// quieter (each doubling of distance halves it). In the window, sound counts as speech only from NEAR of that voice's
// level up. NEAR is a starting point, not yet measured on the Spot.
export const NEAR = 0.4;

/** The speech level for the follow-up window: the gate, or NEAR of the voice last heard asking (its average loudness
 * while speaking), whichever is higher. */
export function nearGate(gate, voice) {
  return voice > 0 ? Math.max(gate, voice * NEAR) : gate;
}

/** The average loudness of speech in a recording, for nearGate: kept from sound at or above the gate. */
export function voiceLevel(capture, power, gate) {
  if (power < gate) return;
  capture.voiceSum = (capture.voiceSum || 0) + power;
  capture.voiceCount = (capture.voiceCount || 0) + 1;
}

/** Takes one piece of sound into the recording `capture` ({ at, pause, auto, spoke, lastSpeech }); true when done.
 * `counts` is false for sound that must not count as speech (the wake chime). */
// A voice a little too quiet for the gate (further away, or softer) went unheard right after the wake word, and
// listening then waited out the whole 6.1 s (Dec 15 2026). So in a quiet room speech also counts from 40% of the gate,
// as long as it is 6 times the quietest sound heard: a steady noise (a fan, a TV) sets that quietest sound, so it
// never counts itself. Starting below the gate takes two pieces in a row (160 ms), so a click does not start it.
export const QUIET_START = .4, ROOM_TIMES = 6;
export function heard(capture, power, now, gate, counts = true) {
  if (counts) {
    capture.floor = Math.min(capture.floor ?? Infinity, power);
    capture.peak = Math.max(capture.peak || 0, power);
    const level = Math.min(gate, Math.max(gate * QUIET_START, capture.floor * ROOM_TIMES));
    const soft = Math.min(level, Math.max(gate * QUIET_START, capture.floor * 2));
    capture.rising = power >= level ? (capture.rising || 0) + 1 : 0;
    if (power >= gate || (power >= level && (capture.spoke || capture.rising >= 2))) { capture.spoke = true; capture.lastSpeech = capture.lastLoud = now; }
    else if (capture.spoke && power >= soft) capture.lastSpeech = now;
  }
  if (now - capture.at > LONGEST_MS) { capture.why = 'the 30 s limit'; return true; }
  if (!capture.auto) return false;
  if (!capture.spoke) { capture.why = 'nothing said'; return now - capture.at > (capture.noSpeech || NO_SPEECH_MS); }
  // Words so far clearly unfinished (endOf: 'more', for this very pause): wait longer for the rest.
  const pause = capture.hold === capture.lastSpeech ? (capture.holdMs || HOLD_MS) : capture.pause || 720;
  // A previous pause can still own the serial transcription slot. Allow one
  // bounded wait for it and one for this pause, within the recording limit.
  const budget = capture.hearingFor === capture.lastSpeech && capture.waitMs || TRANSCRIBE_MS;
  if (capture.hearing && now - capture.lastSpeech <= budget) return false;
  capture.why = now - capture.lastSpeech > pause ? `${Math.round(now - capture.lastSpeech)} ms of quiet${capture.hold === capture.lastSpeech ? ' (held for the rest)' : ''}`
    : `${Math.round(now - capture.lastLoud)} ms since the last loud sound`;
  return now - capture.lastSpeech > pause || now - capture.lastLoud > pause + SOFT_EXTRA_MS;
}

// After this much quiet, what was said so far goes to be written down already (POST /api/hear, server.mjs hearEarly;
// 300 ms until Dec 15 2026, when Whisper took about 1.1 s and people waited for it):
// the home server's Whisper takes about 0.7 s, so its answer is back at about 1 s of quiet, before the 1.8 s wait ends.
export const EARLY_MS = 200;

// Words a request does not end on: it is still going ("play…", "set a timer for…", "what's the weather in…").
// ("this", "that", "so", "then" and "on" end whole requests too often: "what's this", "I think so", "okay then",
// "turn the lights on"; "in" does after "plug it", "log", "come" and the like.)
const GOES_ON = /(?:^|\s)(?:a|an|the|my|your|our|their|his|her|its|some|to|for|of|at|by|from|with|about|into|onto|and|or|but|because|if|than|and then|so that|play|put|set|turn|switch|call|text|show|tell|add|remind|called|named|um+|uh+|er+|erm|hmm+|like,)$|(?:^|\s)(?<!(?:plug|put|hand|turn|tuck|fill|log|sign|come|check|clock|zoom|dial|tune)(?:\s+(?:it|them|this|that))?\s)in$|^so$/i;
// Openings that need more after them: "what is…", "can you…", "remind me…", "how do I…", "I want to…".
const OPENS = [
  /(?:^|\s)(?:what|what's|whats|who|who's|where|where's|when|why|how|which|whose)(?:\s+(?:much|many|long|far|old|time|kind of))?(?:\s+(?:is|are|was|were|do|does|did|can|could|would|will|should))?$/i,
  /(?:^|\s)(?:can|could|would|will|do|did|should)\s+you$/i,
  /(?:^|\s)(?:can|could|would|will)\s+you\s+(?:tell|show|give|play|set|turn|remind|find|help)(?:\s+me)?$/i,
  /(?:^|\s)(?:remind|tell|show|give|let|wake|send|text|ask|help)\s+me$/i,
  /(?:^|\s)(?:how|where|when|what|why)\s+(?:do|can|should|would|could)\s+(?:i|we)$/i,
  /(?:^|\s)(?:i|we)\s+(?:want|need|would like|'d like|wanna)(?:\s+to)?$/i,
  /(?:^|\s)(?:is|are|was|will)\s+(?:it|there|they)\s+(?:going|gonna)(?:\s+to)?$/i,
  /(?:^|\s)turn\s+(?:on|off|up|down)$/i,
  // Half-requests that read as whole ones: "set a timer" (for how long?), "turn the volume" (up or down?).
  /(?:^|\s)(?:set|start|make|add|create)\s+(?:a|an|the|my|another)\s+(?:timer|alarm|reminder)$/i,
  /(?:^|\s)(?:wake|get)\s+me\s+up$/i,
  /(?:^|\s)turn\s+(?:the|my|your)\s+(?:volume|music|sound|brightness|screen)$/i,
];
// A timer or "in …" with a number and no unit yet: "set a timer for 20…", "remind me in 10…".
const NO_UNIT = /\b(?:timer|in)\s+(?:for\s+)?(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|(?:twenty|thirty|forty|fifty)[- ](?:one|two|three|four|five|six|seven|eight|nine))$/i;
// What Whisper writes for a moment with nothing said (as NOTHING_SAID in server.mjs).
const NOTHING = /^\W*(?:you|thank you|thanks|thanks for watching|bye|okay|ok|um+|uh+|hmm+|mm+)\W*$/i;

// When the words so far are clearly unfinished, listening waits this long in quiet for the rest instead of `pause`:
// long enough to think of a song's name or a number, short of feeling stuck.
export const TRANSCRIBE_MS = 2600, HOLD_MS = 5200;

/** What words written down after a short quiet say about the request: 'done' (a whole request: stop listening now),
 * 'more' (still going: wait up to HOLD_MS for the rest), or 'unsure' (nothing said, or can't tell: the usual wait).
 * Whisper puts a full stop or question mark at the end of a finished sentence, three dots or a comma where it trails
 * off; a request that ends on "to", "the", "play", "what is" or "a timer for 20" is still going. */
export function endOf(text) {
  const words = String(text || '').trim();
  if (!words || NOTHING.test(words)) return 'unsure';
  if (/(?:\.\.\.|…|[,;:\-–—])$/.test(words)) return 'more';
  const bare = words.replace(/[.?!"'”’)\]]+$/, '').trim();
  if (!bare) return 'unsure';
  if (GOES_ON.test(bare) || NO_UNIT.test(bare) || OPENS.some((open) => open.test(bare))) return 'more';
  return 'done';
}

/** Whether words written down after a short quiet sound like a whole request (endOf says 'done'). */
export function soundsFinished(text) {
  return endOf(text) === 'done';
}

// Punctuation alone is weaker evidence than an unfinished phrase.
export function holdFor(text) {
  const phrase = String(text || '').trim().replace(/[….,;:\-–—]+$/, '').trim();
  return endOf(phrase) === 'more' ? HOLD_MS : TRANSCRIBE_MS;
}
