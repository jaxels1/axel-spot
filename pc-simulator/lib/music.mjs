// Music, the way an Echo's "play ...": the home server's music service (home-server/music, port 8890) finds the song,
// artist, album or kind of music on YouTube Music and a radio of songs like it, and passes each song's audio through.
// jaxels relays that audio to the page (same address as the page, which only plays sound from its own server) and the
// page plays it. "play ...", "pause", "resume", "skip", "go back", "stop" and "what's playing" are quick commands
// (lib/quick.mjs): done here in a moment, no model.
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { homeBase, HOME_PORTS } from './home-server.mjs';

const VIDEO = /^[\w-]{11}$/;
// While jaxels uses the relay (lib/internet.mjs), the music service reaches YouTube through the port it names here.
// internetNow: where the internet comes from now (lib/internet.mjs status()), to say so when the relay is the trouble.
let relayFor = () => '', internetNow = () => null;
export function useRelay(get, status = () => null) { relayFor = get; internetNow = status; }
const relayHeader = () => ({ 'X-Jaxels-Relay': relayFor() });
const clip = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);

function musicBase(config) {
  const base = homeBase(config);
  if (!base) throw Object.assign(new Error('Music plays from the home server. Set one up in settings, Connections.'), { noServer: true });
  return `${base}:${HOME_PORTS.music}`;
}

// The music service's way to the relay can drop for a moment (the Internet setting switched, a connection it kept
// went stale): asked once more, that works.
const RELAY_TROUBLE = /ProxyError|Unable to connect to proxy|Tunnel connection failed|RemoteDisconnected/i;

async function ask(config, path, signal, ms = 20000) {
  try { return await askOnce(config, path, signal, ms); } catch (error) {
    if (signal?.aborted || !error.relayTrouble) throw error;
    try { return await askOnce(config, path, signal, ms); } catch (again) {
      // Set to the relay and no computer passing it on (the music service only says its connection was closed).
      const now = internetNow();
      if (again.relayTrouble && now?.route === 'relay' && now.relay !== true) {
        throw new Error("Music can't reach the internet: Axel is set to get it from a computer over USB (Settings, Wi-Fi: Relay), and no computer is passing it on. Choose Independent there, or start the relay on the computer.");
      }
      throw again;
    }
  }
}

async function askOnce(config, path, signal, ms) {
  let response;
  try {
    response = await fetch(`${musicBase(config)}${path}`, { redirect: 'error', headers: relayHeader(), signal: AbortSignal.any([AbortSignal.timeout(ms), ...(signal ? [signal] : [])]) });
  } catch (error) {
    if (signal?.aborted || error.noServer) throw error;
    throw new Error(/ECONNREFUSED/.test(`${error.cause?.code} ${error.message}`)
      ? 'The home server has no music service yet (add-music.sh adds it).' : 'The home server\'s music service did not answer.');
  }
  const found = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(`The music service said: ${clip(found.error, 160) || `HTTP ${response.status}`}`),
    { relayTrouble: RELAY_TROUBLE.test(found.error || '') });
  return found;
}

const clean = (tracks) => (Array.isArray(tracks) ? tracks : []).filter((item) => VIDEO.test(item?.id || ''))
  .slice(0, 50).map((item) => ({ id: item.id, title: clip(item.title, 120), artist: clip(item.artist, 80), seconds: Number(item.seconds) || 0 }));

// For a model's pick that names nothing ("favorite song", "surprise", "best song": the home model's own picks when asked
// to recommend, measured Dec 6 2026), one of these is played instead. Told to pick a real song, it named one aloud but
// did not call play_music again.
const VAGUE = /^(?:(?:your|my|a|an|the|some|any|one|me|with|of|all time|ever|really|very|most)\s+)*(?:(?:favou?rite|best|good|great|nice|popular|top|random|surprise|surprising|recommended|recommendation|pick|choice|something|anything|whatever|music|songs?|tunes?|tracks?|hits?)\s*)+$/i;
const FAVORITES = ['Mr. Blue Sky Electric Light Orchestra', 'September Earth, Wind & Fire', 'Here Comes the Sun The Beatles',
  "Don't Stop Me Now Queen", 'Dreams Fleetwood Mac', 'Electric Feel MGMT', 'Take On Me a-ha', 'Lovely Day Bill Withers',
  'Valerie Amy Winehouse', 'Superstition Stevie Wonder', 'Hey Ya! OutKast', 'Ophelia The Lumineers', 'Blinding Lights The Weeknd',
  'Levitating Dua Lipa', 'Dancing in the Moonlight Toploader', 'Uptown Funk Mark Ronson Bruno Mars', 'Riptide Vance Joy',
  'Walking on Sunshine Katrina and the Waves', 'Golden Hour JVKE', 'Good Days SZA'];
let lastFavorite = '';
/** The query to search for a model's pick: its own words, or one of FAVORITES when they name nothing. */
export function musicPick(query) {
  const said = clip(query, 200).replace(/[.!?"']/g, '').trim();
  if (said && !VAGUE.test(said)) return said;
  const options = FAVORITES.filter((song) => song !== lastFavorite);
  return (lastFavorite = options[Math.floor(Math.random() * options.length)]);
}

/** What to play for "play <query>": the best match first, then songs like it. */
export async function findMusic(config, query, signal) {
  return clean((await ask(config, `/find?${new URLSearchParams({ q: clip(query, 200) })}`, signal)).tracks);
}

/** More songs like this one, for when the queue runs low. */
export async function moreMusic(config, id) {
  if (!VIDEO.test(id || '')) throw new Error('Bad song id.');
  return clean((await ask(config, `/radio?id=${id}`)).tracks);
}

// The home server's Whisper model, for the music service to time each word of a song's lyrics by ear (its /lyrics).
const speechModel = (config) => encodeURIComponent(String(config.homeServer?.speechModel || '').slice(0, 100));

/** The song's lyrics: { synced, source, lines: [{ t, end, text, words? }], pending }, times in ms (null when only the
 * words are known). lines is empty when there are none. pending: each word's time is still being worked out (ask
 * again in a while). */
export async function lyricsFor(config, id) {
  if (!VIDEO.test(id || '')) throw new Error('Bad song id.');
  const found = await ask(config, `/lyrics?id=${id}&model=${speechModel(config)}`, undefined, 25000);
  const time = (value) => Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  const lines = (Array.isArray(found.lines) ? found.lines : []).slice(0, 400).map((line) => ({
    t: time(line?.t), end: time(line?.end), text: clip(line?.text, 300),
    ...(Array.isArray(line?.words) ? { words: line.words.slice(0, 80).map((word) => ({ t: time(word?.t), end: time(word?.end), text: clip(word?.text, 60) })) } : {}),
  })).filter((line) => line.text);
  return { synced: found.synced === true && lines.every((line) => line.t !== null), source: clip(found.source, 60), lines,
    ...(found.words === 'pending' ? { pending: true } : {}) };
}

/** The Spot is listening or about to answer: the music service's word timing leaves the home server's Whisper alone
 * for a while (its /hold). Not waited for; nothing happens without a home server. */
export function holdWordTiming(config) {
  if (!homeBase(config)) return;
  void ask(config, '/hold?ms=30000', undefined, 1500).catch(() => {});
}

/** Asks the music service to find the song's audio now, so it starts at once when its turn comes. */
export async function prepareMusic(config, id) {
  if (VIDEO.test(id || '')) await ask(config, `/prepare?id=${id}&model=${speechModel(config)}`, undefined, 5000).catch(() => {});
}

/** Passes a song's audio (kind 'audio', with seeking) or its cover (kind 'art') from the music service to the page. */
export async function relayMusic(config, kind, id, request, response, headers) {
  if (!VIDEO.test(id || '') || !['audio', 'art'].includes(kind)) { response.writeHead(404, headers); return response.end(); }
  const stop = new AbortController();
  response.on('close', () => stop.abort());
  const get = () => fetch(`${musicBase(config)}/${kind}/${id}`, { redirect: 'error', signal: stop.signal,
    headers: { ...relayHeader(), ...(request.headers.range ? { Range: request.headers.range } : {}) } });
  let upstream;
  try {
    upstream = await get();
    // Through the relay, YouTube refuses a song's address for the first seconds after the music service got it (HTTP
    // 403; measured Dec 5 2026: refused at once, played when asked again seconds later). The service keeps the last address, so asking
    // again after a moment plays it.
    for (const wait of kind === 'audio' ? [2000, 2000, 4000] : []) {
      if (upstream.status !== 502) break;
      const said = await upstream.text().catch(() => '');
      if (!/HTTP (403|410)/.test(said) || stop.signal.aborted) { upstream = new Response(said, { status: 502, headers: upstream.headers }); break; }
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (stop.signal.aborted) return response.end();
      upstream = await get();
    }
  } catch {
    if (!response.headersSent) response.writeHead(502, headers);
    return response.end();
  }
  const pass = Object.fromEntries(['content-type', 'content-length', 'content-range', 'accept-ranges', ...(kind === 'art' ? ['cache-control'] : [])]
    .map((name) => [name, upstream.headers.get(name)]).filter(([, value]) => value));
  response.writeHead(upstream.status, { ...headers, ...pass });
  if (!upstream.body || request.method === 'HEAD') return response.end();
  // Ends when the song is through, the page stops listening, or the download breaks off (the page then moves on).
  await pipeline(Readable.fromWeb(upstream.body), response).catch(() => {});
}
