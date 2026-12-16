// The wake words that come with jaxels on the Spot (WakeWord.WORDS in the launcher: one openWakeWord model each).
// Up to two listen at once (settings wakeWords.words); the second can use the other assistant (wakeWords.second:
// 'same', 'local' for the home server, 'cloud'), like a local and a cloud assistant on two words.
//   said:  how the words can start a transcript (taken off before the request is read)
//   heard: what the home server's Whisper may write for them (the wake check, server.mjs /api/wake-check)
import { withoutWake } from './quick.mjs';

const COMPUTER = /comput|compu|puter|pewter|kompu|commuter/i;
const NABU = /nab|nah ?boo|na boo|nobu|nabo/i;
export const WAKE_WORDS = {
  hey_computer: { name: 'Hey Computer', said: ['hey computer'], heard: COMPUTER },
  computer_v2: { name: 'Computer', said: ['computer'], heard: COMPUTER },
  alexa: { name: 'Alexa', said: ['alexa'], heard: /alex|lexa|elexa/i },
  jarvis: { name: 'Jarvis (or Hey Jarvis)', said: ['hey jarvis', 'jarvis'], heard: /jarv|jervis|jarbis/i },
  hey_nabu: { name: 'Hey Nabu', said: ['hey nabu'], heard: NABU },
  ok_nabu: { name: 'Okay Nabu', said: ['okay nabu', 'ok nabu'], heard: NABU },
  ok_computer: { name: 'OK Computer', said: ['okay computer', 'ok computer'], heard: COMPUTER },
  hey_friday: { name: 'Hey Friday', said: ['hey friday'], heard: /fri ?day/i },
  hey_house: { name: 'Hey House', said: ['hey house'], heard: /house|hows/i },
  wheatley: { name: 'Wheatley', said: ['wheatley'], heard: /wheat|whitley|wheatly|weekly/i },
  glados: { name: 'GLaDOS', said: ['glados'], heard: /glad|gla ?dos|gladys/i },
  marvin: { name: 'Marvin', said: ['marvin'], heard: /marv/i },
  // Trained for Axel (Dec 2026); it also wakes on "Axel" alone, and Whisper may write the name a few ways.
  hey_axel: { name: 'Hey Axel (or Axel)', said: ['hey axel', 'hey axle', 'hey axl', 'axel', 'axle'], heard: /\bax(?:e|i|o)?l|\baxle|excel|accel|acsel/i },
};

/** The chosen words (known ones, at most two, no repeats); [] when the "hey computer" setting picks the word. */
export function chosenWords(config) {
  return [...new Set((config.wakeWords?.words || []).filter((word) => Object.hasOwn(WAKE_WORDS, word)))].slice(0, 2);
}

/** Whether Whisper's words hold the wake word that woke it (the first chosen, or "computer"). */
export function wakeHeardFor(said, word) {
  return (WAKE_WORDS[word]?.heard || COMPUTER).test(String(said || ''));
}

/** What was said without whichever wake word starts it. */
export function stripWake(text, config) {
  const phrases = [config.wakePhrase, ...chosenWords(config).flatMap((word) => WAKE_WORDS[word].said)].filter(Boolean);
  for (const phrase of phrases) {
    const rest = withoutWake(text, phrase);
    if (rest !== text) return rest;
  }
  return text;
}
