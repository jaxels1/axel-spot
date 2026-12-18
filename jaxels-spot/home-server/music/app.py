"""jaxels music: plays songs from YouTube Music on the Echo Spot, the way an Echo's "play ..." does.

Runs on the home server (port 8890). The Spot's jaxels asks it, and only it plays the sound:
  GET /health             {"ok": true, "yt_dlp": "...", "ytmusicapi": "..."}
  GET /find?q=...         the best match for what was asked (a song, an artist, an album or a playlist) and a radio of
                          songs like it after it: {"tracks": [{"id", "title", "artist", "seconds"}, ...]}
  GET /radio?id=VIDEO     more songs like this one (when the queue runs low)
  GET /prepare?id=VIDEO   finds the song's audio now, so it starts at once when its turn comes (&model=: and its
                          word times)
  GET /audio/VIDEO        the song's audio (m4a), passed through as it downloads; seeking (Range) works
  GET /art/VIDEO          the song's cover (JPEG), for the Spot's player
  GET /hold?ms=MS         the Spot is listening or speaking: word timing waits MS ms (at most 60 s) for its Whisper
  GET /lyrics?id=VIDEO    the song's lyrics: {"synced": true/false, "source": "...", "lines": [{"t": ms, "end": ms,
                          "text": "..."}]}; t and end are null when only the words are known. Empty lines: none found.
                          With &model=WHISPER_MODEL, timed lyrics also get each word's time from this server's Whisper
                          (lines[].words: [{"t", "end", "text"}], "words": "timed"); until that is worked out (a minute
                          or two, once per song) "words" is "pending" and the lines keep their own times.

Searching uses ytmusicapi (YouTube Music's own search and radio, no account). The audio address comes from yt-dlp,
which keeps up with YouTube's changes: the container updates both each time it starts.

Relay: while the Spot's jaxels gets its internet through a computer on USB (its Internet setting), it names a port on
the Spot with each request (X-Jaxels-Relay: http://<the Spot's address>:<port>), and everything this service fetches
for that request goes through it. Only an address on this network is taken.
"""
import json
import os
import re
import struct
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.metadata import version

import yt_dlp
from ytmusicapi import YTMusic

PORT = 8890
VIDEO = re.compile(r"^[A-Za-z0-9_-]{11}$")
QUEUE = 25

music = YTMusic()
music_lock = threading.Lock()  # one search at a time: ytmusicapi shares one web session

# The relay this request asked for ('' for this server's own internet): set per request (and passed to its threads).
relay_now = threading.local()
LAN_RELAY = re.compile(r"^http://(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}:\d{1,5}$")


def relay():
    return getattr(relay_now, "url", "")


def ytm():
    """YouTube Music, through the relay when there is one. Call it holding music_lock."""
    via = relay()
    music.proxies = {"http": via, "https": via} if via else None
    return music


def opener():
    via = relay()
    return urllib.request.build_opener(urllib.request.ProxyHandler({"http": via, "https": via} if via else {}))


def artists(item):
    names = [a.get("name", "") for a in item.get("artists") or [] if a.get("name")]
    return " & ".join(names[:2]) if names else item.get("author") or ""


def seconds(item):
    if item.get("duration_seconds"):
        return int(item["duration_seconds"])
    parts = str(item.get("length") or item.get("duration") or "").split(":")
    try:
        total = 0
        for part in parts:
            total = total * 60 + int(part)
        return total
    except ValueError:
        return 0


# Covers seen in search and radio answers, by song: YouTube Music's own square art, asked for at 400 px.
covers, covers_lock = {}, threading.Lock()


def remember_cover(item):
    pictures = [t.get("url") for t in item.get("thumbnails") or item.get("thumbnail") or [] if isinstance(t, dict) and t.get("url")]
    if not pictures:
        return
    url = re.sub(r"=w\d+-h\d+", "=w400-h400", pictures[-1])
    with covers_lock:
        if len(covers) > 5000:
            covers.clear()
        covers[item["videoId"]] = url


def track(item):
    remember_cover(item)
    return {"id": item["videoId"], "title": item.get("title") or "", "artist": artists(item), "seconds": seconds(item)}


def tracks(items, skip=()):
    seen, out = set(skip), []
    for item in items or []:
        video = item.get("videoId")
        if video and VIDEO.match(video) and video not in seen:
            seen.add(video)
            out.append(track(item))
    return out


def watch(**kwargs):
    with music_lock:
        return ytm().get_watch_playlist(limit=QUEUE, **kwargs).get("tracks") or []


def radio(video):
    return tracks(watch(videoId=video, radio=True), skip=[video])


def find(query):
    """The best match first, then songs like it. An artist plays their radio; an album or playlist plays in order.
    Anything that does not work out (YouTube Music's answers vary) falls back to the best song and its radio."""
    with music_lock:
        results = ytm().search(query, limit=10)
    top = next((r for r in results if r.get("category") == "Top result"), results[0] if results else None) or {}
    try:
        found = top_match(top)
        if found:
            return found
    except Exception as error:  # noqa: BLE001 - fall back to a song search
        print(f"find {top.get('resultType')}: {error}", flush=True)
    with music_lock:
        songs = ytm().search(query, filter="songs", limit=5)
    if not songs:
        return []
    first = track(songs[0])
    return [first] + radio(first["id"])


def top_match(top):
    kind, browse = top.get("resultType"), str(top.get("browseId") or "")
    if kind in ("song", "video") and top.get("videoId"):
        first = track(top)
        return [first] + radio(first["id"])
    if kind == "artist" and browse:
        with music_lock:
            artist = ytm().get_artist(browse)
        playlist = artist.get("radioId") or artist.get("shuffleId")
        return tracks(watch(playlistId=playlist)) if playlist else []
    if kind == "album" and browse.startswith("MPRE"):
        with music_lock:
            album = ytm().get_album(browse)
        return tracks(watch(playlistId=album["audioPlaylistId"])) if album.get("audioPlaylistId") else []
    playlist = top.get("playlistId") or (browse[2:] if browse.startswith("VL") else "")
    if kind in ("playlist", "album") and playlist:
        return tracks(watch(playlistId=playlist))
    return []


# ---- lyrics ------------------------------------------------------------------------------------------------------
# YouTube Music's own lyrics first, timed line by line when it has the timing (from the song's watch page), then
# LRCLIB (lrclib.net: free, no key; asked by title, artist and length), then either one's words without timing.
LRCLIB = "https://lrclib.net/api/get"
AGENT = "jaxels music (https://github.com/jaxels1/axel-spot)"
lyrics_cache, lyrics_lock = {}, threading.Lock()
LRC_LINE = re.compile(r"^\[(\d+):(\d+(?:\.\d+)?)\](.*)$")


def plain_lines(text):
    return [{"t": None, "end": None, "text": line.strip()} for line in str(text or "").splitlines() if line.strip()]


def sung(text):
    """A line with words in it (not an empty line or a lone music note)."""
    return bool(re.sub(r"[\s♪♫♬]", "", text or ""))


def from_lrclib(title, artist, length):
    title = re.sub(r"\s*[(\[](?:feat|ft|with|official|lyric|audio|video|remaster)[^)\]]*[)\]]", "", title, flags=re.I)
    title = re.sub(r"\s+-\s+.*(?:remaster|version|edit|mix|live).*$", "", title, flags=re.I).strip()
    artist = re.split(r"\s*,\s*|\s+(?:&|feat\.?|ft\.?|x)\s+", artist, maxsplit=1, flags=re.I)[0].strip()
    if not title or not artist:
        return None
    query = {"track_name": title, "artist_name": artist}
    if length:
        query["duration"] = str(int(length))
    try:
        request = urllib.request.Request(f"{LRCLIB}?{urllib.parse.urlencode(query)}", headers={"User-Agent": AGENT})
        with opener().open(request, timeout=8) as answer:
            found = json.loads(answer.read(2_000_000))
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise
    lines = []
    for raw in str(found.get("syncedLyrics") or "").splitlines():
        match = LRC_LINE.match(raw.strip())
        if match and sung(match.group(3)):
            lines.append({"t": round((int(match.group(1)) * 60 + float(match.group(2))) * 1000), "end": None, "text": match.group(3).strip()})
    if lines:
        return {"synced": True, "source": "LRCLIB", "lines": lines}
    words = plain_lines(found.get("plainLyrics"))
    return {"synced": False, "source": "LRCLIB", "lines": words} if words else None


def lyrics_for(video):
    with lyrics_lock:
        if video in lyrics_cache:
            return lyrics_cache[video]
    untimed, about, failed = None, {}, False
    try:
        with music_lock:
            page = ytm().get_watch_playlist(videoId=video, limit=1)
        first = (page.get("tracks") or [{}])[0]
        about = {"title": first.get("title") or "", "artist": artists(first), "length": seconds(first)}
        if page.get("lyrics"):
            with music_lock:
                found = ytm().get_lyrics(page["lyrics"], timestamps=True)
            source = re.sub(r"^Source:\s*", "", str((found or {}).get("source") or "YouTube Music"))
            if found and found.get("hasTimestamps"):
                lines = [{"t": line.start_time, "end": line.end_time, "text": line.text.strip()} for line in found["lyrics"] if sung(line.text)]
                if lines:
                    return keep(video, {"synced": True, "source": source, "lines": lines})
            elif found and found.get("lyrics"):
                untimed = {"synced": False, "source": source, "lines": plain_lines(found["lyrics"])}
    except Exception as error:  # noqa: BLE001 - LRCLIB may still have them
        print(f"lyrics {video}: {error}", flush=True)
        failed = True
    try:
        found = from_lrclib(about.get("title", ""), about.get("artist", ""), about.get("length", 0))
        if found and (found["synced"] or not untimed):
            return keep(video, found)
    except Exception as error:  # noqa: BLE001 - not kept, so it is tried again next time
        print(f"lrclib {video}: {error}", flush=True)
        return untimed or {"synced": False, "source": "", "lines": []}
    # "No lyrics" is kept only when YouTube Music answered: after a failure (no internet for a moment) it is asked again.
    if failed and not untimed:
        return {"synced": False, "source": "", "lines": []}
    return keep(video, untimed or {"synced": False, "source": "", "lines": []})


def keep(video, lyrics):
    with lyrics_lock:
        if len(lyrics_cache) > 500:
            lyrics_cache.clear()
        lyrics_cache[video] = lyrics
    return lyrics


# ---- word timing -------------------------------------------------------------------------------------------------
# Most lyrics are timed line by line, and some of those times are off. So this server's own Whisper listens to the
# song and times every word: YouTube's audio comes in pieces of about 10 seconds (a fragmented MP4), and each piece
# and each pair of neighbouring pieces goes to Whisper as it is (no decoding here). Every lyric word is then matched,
# in order, to a word Whisper heard near that line's time; a word it did not catch is placed between its neighbours by
# syllables. A line where fewer than half the words were caught keeps its old timing. Each line then starts at its
# first word. One song at a time, one piece at a time, so the Spot's own speech waits at most a few seconds for it.
# Measured on 18 December 2026 (Mr. Brightside, faster-whisper-base.en): 84% of words caught, in 97 s; the same word
# in the repeated verse lands within 60 ms of its twin for 80% of words and within 200 ms for 95%.
WORDS_DIR = "/data/words"
WORDS_SLACK_MS, WORDS_SYLLABLE_MS, WORDS_GAP_MS = 2500, 250, 2500
# Whisper starts the first word after a pause early: 350 ms (150 to 570) in 12 lines spoken over music at known times
# (18 December 2026). That word moves this much later (never closer than 100 ms to its end): then 50 ms early typically.
WORDS_FIRST_MS = 300
SPEECH_MODEL = re.compile(r"^[A-Za-z0-9_.:/-]{1,100}$")
words_done, words_lock, words_queue, words_wake = {}, threading.Lock(), [], threading.Event()
# While the Spot listens and answers, its speech goes first: /hold pauses the word timing between pieces.
words_hold = [0.0]


def whisper_bases():
    """Where this server's Whisper may be: JAXELS_WHISPER, Compose's name for it, or the machine running Docker."""
    found = [os.environ.get("JAXELS_WHISPER", "").rstrip("/"), "http://whisper:8000"]
    try:
        with open("/proc/net/route") as table:
            for row in table.read().splitlines()[1:]:
                part = row.split()
                if len(part) > 2 and part[1] == "00000000":
                    found.append("http://" + ".".join(str(b) for b in reversed(bytes.fromhex(part[2]))) + ":8000")
    except OSError:
        pass
    return [base for base in found if base]


def mp4_pieces(data):
    """(header, [(start ms, piece bytes)]) of a fragmented MP4, or None when it is not one."""
    head, sidx, frags, at = b"", None, [], 0
    while at + 8 <= len(data):
        size, kind = struct.unpack(">I4s", data[at:at + 8])
        if size == 1:
            size = struct.unpack(">Q", data[at + 8:at + 16])[0]
        if size < 8:
            break
        if kind in (b"ftyp", b"moov"):
            head += data[at:at + size]
        elif kind == b"sidx":
            sidx = data[at:at + size]
        elif kind == b"moof":
            frags.append([at, at + size])
        elif kind == b"mdat" and frags:
            frags[-1][1] = at + size
        at += size
    if not head or not sidx or not frags:
        return None
    scale = struct.unpack(">I", sidx[16:20])[0]
    at = 20 + (8 if sidx[8] == 0 else 16)
    count = struct.unpack(">H", sidx[at + 2:at + 4])[0]
    starts, clock = [], 0
    for k in range(count):
        starts.append(clock * 1000 / scale)
        clock += struct.unpack(">I", sidx[at + 4 + 12 * k + 4:at + 4 + 12 * k + 8])[0]
    # A file cut short loses its last pieces (and the last one found may be cut): the rest is still timed.
    if frags[-1][1] > len(data):
        frags.pop()
    if not scale or not frags or len(frags) > len(starts) or len(frags) < len(starts) * .8:
        return None
    return head, [(starts[k], data[a:b]) for k, (a, b) in enumerate(frags)]


def whisper_words(base, model, audio):
    """The words Whisper hears in a piece of audio: [{"word", "start", "end"}] in seconds from its start."""
    mark = uuid.uuid4().hex
    fields = [("model", model), ("response_format", "verbose_json"), ("timestamp_granularities[]", "word"),
              ("language", "en"), ("vad_filter", "false")]  # the voice filter throws singing away
    body = b"".join(f'--{mark}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in fields)
    body += (f'--{mark}\r\nContent-Disposition: form-data; name="file"; filename="piece.m4a"\r\n'
             "Content-Type: audio/mp4\r\n\r\n").encode() + audio + f"\r\n--{mark}--\r\n".encode()
    request = urllib.request.Request(f"{base}/v1/audio/transcriptions", data=body,
                                     headers={"Content-Type": f"multipart/form-data; boundary={mark}"})
    # Straight to this network's Whisper, never through the relay.
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=120) as answer:
        return json.loads(answer.read(5_000_000)).get("words") or []


def word_key(text):
    return re.sub(r"[^a-z0-9]", "", text.lower())


def syllable_count(word):
    letters = re.sub(r"[^a-z]", "", word.lower())
    groups = re.findall(r"[aeiouy]{1,2}", re.sub(r"^y", "", re.sub(r"(?:[^laeiouy]es|[^laeiouy]e)$", "", letters)))
    return max(1, len(groups))


def time_words(lines, heard):
    """The lyric lines with word times ("words") and their start and end moved to them, where enough words were heard."""
    heard = sorted((h for h in heard if word_key(h["word"])), key=lambda h: h["start"])
    keys = [word_key(h["word"]) for h in heard]
    starts = [h["start"] * 1000 for h in heard]
    lyric = []
    for k, line in enumerate(lines):
        low = line["t"] - WORDS_SLACK_MS
        high = (lines[k + 1]["t"] if k + 1 < len(lines) else line["t"] + 8000) + WORDS_SLACK_MS
        for text in line["text"].split():
            lyric.append({"line": k, "text": text, "key": word_key(text), "low": low, "high": high})
    n, m = len(lyric), len(heard)
    fits = lambda i, j: lyric[i]["key"] and lyric[i]["key"] == keys[j] and lyric[i]["low"] <= starts[j] <= lyric[i]["high"]
    # The longest in-order match (every heard word used once), filled from the end.
    best = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        row, below = best[i], best[i + 1]
        for j in range(m - 1, -1, -1):
            row[j] = below[j + 1] + 1 if fits(i, j) else max(below[j], row[j + 1])
    i = j = 0
    while i < n and j < m:
        if fits(i, j) and best[i][j] == best[i + 1][j + 1] + 1:
            lyric[i]["t"], lyric[i]["end"] = starts[j], heard[j]["end"] * 1000
            i, j = i + 1, j + 1
        elif best[i + 1][j] >= best[i][j + 1]:
            i += 1
        else:
            j += 1
    # A caught word far from the rest of its line (the same word sung again later, or an echo) is taken back: one more
    # than WORDS_GAP_MS plus 600 ms for each word in between after the line's caught words before it.
    for k in range(len(lines)):
        own = [w for w in lyric if w["line"] == k]
        caught = [w for w in own if "t" in w]
        if len(caught) > 1:
            middle = sorted(w["t"] for w in caught)[len(caught) // 2]
            for w in caught:
                between = abs(own.index(w) - next(own.index(c) for c in caught if c["t"] == middle))
                if abs(w["t"] - middle) > WORDS_GAP_MS + 600 * between:
                    del w["t"], w["end"]

    def trusted(k):
        """A line's caught words, when there are enough to go by: half its words, and for a short line (where the same
        words sung again nearby could be taken for it) three, or a start within a second of the line's own time."""
        own = [w for w in lyric if w["line"] == k]
        caught = [index for index, w in enumerate(own) if "t" in w]
        if not own or len(caught) * 2 < len(own):
            return own, None
        if len(caught) < 3 and abs(own[caught[0]]["t"] - lines[k]["t"]) > 1000:
            return own, None
        return own, caught

    out, previous_end = [], 0
    for k, line in enumerate(lines):
        own, caught = trusted(k)
        next_start = lines[k + 1]["t"] if k + 1 < len(lines) else line["t"] + 8000
        if k + 1 < len(lines):
            after, then = trusted(k + 1)
            if then:
                next_start = min(next_start, after[then[0]]["t"])
        if not caught:
            out.append(dict(line))
            previous_end = line.get("end") or line["t"]
            continue
        times = [w.get("t") for w in own]
        if times[0] is not None and times[0] - previous_end > WORDS_FIRST_MS:
            times[0] = max(times[0], min(times[0] + WORDS_FIRST_MS, (own[0].get("end") or times[0]) - 100))
        # Not caught: shared out by syllables between the caught words around it, or before the first and after the last.
        first, last = caught[0], caught[-1]
        for index in range(first - 1, -1, -1):
            times[index] = max(previous_end, times[index + 1] - syllable_count(own[index]["text"]) * WORDS_SYLLABLE_MS)
        for a, b in zip(caught, caught[1:]):
            weights = [syllable_count(own[x]["text"]) for x in range(a, b)]
            span, total, at = times[b] - times[a], sum(weights), times[a]
            for x in range(a, b):
                times[x] = at
                at += span * syllable_count(own[x]["text"]) / total
        for index in range(last + 1, len(own)):
            times[index] = times[index - 1] + syllable_count(own[index - 1]["text"]) * WORDS_SYLLABLE_MS
        # Words after the last caught one end before the next line starts: squeezed in when they would not.
        if last + 1 < len(own) and times[-1] + syllable_count(own[-1]["text"]) * WORDS_SYLLABLE_MS > next_start:
            room = max(0, next_start - (own[last].get("end") or times[last]))
            begin, weights = own[last].get("end") or times[last], [syllable_count(own[x]["text"]) for x in range(last + 1, len(own))]
            at = begin
            for x in range(last + 1, len(own)):
                times[x] = at
                at += room * syllable_count(own[x]["text"]) / sum(weights)
        words = []
        for index, w in enumerate(own):
            following = times[index + 1] if index + 1 < len(own) else None
            end = w.get("end") or following or times[index] + syllable_count(w["text"]) * WORDS_SYLLABLE_MS
            if following is not None:
                end = min(end, following)
            end = min(end, next_start)
            words.append({"t": round(times[index]), "end": round(max(end, times[index] + 80)), "text": w["text"]})
        if words[0]["t"] < previous_end:  # never before the line before it has finished
            for w in words:
                if w["t"] >= previous_end:
                    break
                w["t"] = previous_end
                w["end"] = max(w["end"], w["t"] + 40)
        for a, b in zip(words, words[1:]):  # in order, never overlapping
            b["t"] = max(b["t"], a["t"] + 40)
            a["end"] = max(a["t"] + 40, min(a["end"], b["t"]))
        out.append({**line, "t": words[0]["t"], "end": words[-1]["end"], "words": words})
        previous_end = words[-1]["end"]
    return out, sum(1 for w in lyric if "t" in w), n


def song_audio(video):
    """The whole of a song's audio (bytes), a megabyte at a time as the player asks for it (YouTube can end a single
    answer for the whole song early), with /audio's same tries after a refusal."""
    data, total, plan, attempt, fresh = bytearray(), None, [(False, 0), (False, 2), (True, 2), (False, 3)], 0, False
    while total is None or len(data) < total:
        fresh, wait = plan[attempt]
        source = resolve(video, fresh=fresh)
        if wait:
            time.sleep(wait)
        headers = {**source["headers"], "Range": f"bytes={len(data)}-{len(data) + 1_048_575}"}
        try:
            with opener().open(urllib.request.Request(source["url"], headers=headers), timeout=30) as answer:
                piece = answer.read(1_100_000)
                whole = re.search(r"/(\d+)$", answer.headers.get("Content-Range") or "")
                total = int(whole.group(1)) if whole else (len(data) + len(piece) if answer.status == 200 else total)
        except urllib.error.HTTPError as error:
            attempt += 1
            if error.code not in (403, 410) or attempt == len(plan):
                raise
            continue
        if not piece or len(data) + len(piece) > 60_000_000:
            break
        data += piece
        attempt = 0
    return bytes(data)


def words_file(video):
    return os.path.join(WORDS_DIR, f"{video}.json")


def timed_words(video):
    """This song's word-timed lines once worked out, else None."""
    with words_lock:
        if video in words_done:
            return words_done[video]
    try:
        with open(words_file(video)) as saved:
            found = json.load(saved)
    except (OSError, ValueError):
        return None
    with words_lock:
        words_done[video] = found
    return found


def want_words(video, model, now=False):
    """Queues a song for word timing: the song playing now (now) first, then songs coming up in the order asked."""
    if not SPEECH_MODEL.match(model or ""):
        return
    with words_lock:
        if video in words_done or any(v == video for v, _, _ in words_queue):
            return
        words_queue.insert(0 if now else len(words_queue), (video, model, relay()))
        del words_queue[4:]
    words_wake.set()


def words_worker():
    while True:
        words_wake.wait()
        with words_lock:
            if not words_queue:
                words_wake.clear()
                continue
            video, model, via = words_queue.pop(0)
        relay_now.url = via
        started = time.time()
        try:
            if timed_words(video) is not None:
                continue
            lyrics = lyrics_for(video)
            if not lyrics.get("synced") or not lyrics.get("lines"):
                continue
            pieces = mp4_pieces(song_audio(video))
            if not pieces:
                print(f"words {video}: the audio is not in pieces, left as it is", flush=True)
                result = {"lines": lyrics["lines"], "caught": 0}
            else:
                head, parts = pieces
                bases, heard = whisper_bases(), []
                for span in (1, 2):
                    for k in range(len(parts) - span + 1):
                        while time.time() < words_hold[0]:
                            time.sleep(0.25)
                        audio = head + b"".join(piece for _, piece in parts[k:k + span])
                        for base in list(bases):
                            try:
                                got = whisper_words(base, model, audio)
                                bases = [base]  # the one that answered, from now on
                                break
                            except (urllib.error.URLError, OSError, ValueError):
                                got = None
                        if got is None:
                            raise RuntimeError("Whisper did not answer")
                        heard += [{"word": w.get("word", ""), "start": parts[k][0] / 1000 + float(w.get("start", 0)),
                                   "end": parts[k][0] / 1000 + float(w.get("end", 0))} for w in got]
                lines, caught, total = time_words(lyrics["lines"], heard)
                result = {"lines": lines, "caught": caught, "of": total}
                print(f"words {video}: {caught}/{total} words heard in {round(time.time() - started)} s", flush=True)
            os.makedirs(WORDS_DIR, exist_ok=True)
            with open(words_file(video) + ".new", "w") as saved:
                json.dump(result, saved)
            os.replace(words_file(video) + ".new", words_file(video))
            with words_lock:
                if len(words_done) > 200:
                    words_done.clear()
                words_done[video] = result
        except Exception as error:  # noqa: BLE001 - tried again the next time the song's lyrics are asked for
            print(f"words {video}: {error}", flush=True)


def lyrics_with_words(video, model):
    """lyrics_for, with word times when this song's are ready; "words": "pending" while they are being worked out."""
    lyrics = lyrics_for(video)
    if not lyrics.get("synced") or not lyrics.get("lines"):
        return lyrics
    done = timed_words(video)
    if done is not None:
        return {**lyrics, "lines": done["lines"], "words": "timed" if done.get("caught") else "lines"}
    if not SPEECH_MODEL.match(model or ""):
        return lyrics
    want_words(video, model, now=True)
    return {**lyrics, "words": "pending"}


# ---- audio -----------------------------------------------------------------------------------------------------
sources, sources_lock = {}, threading.Lock()


def resolve(video, fresh=False):
    """The song's audio address from yt-dlp, kept until shortly before YouTube's address expires (about 6 hours)."""
    with sources_lock:
        known = sources.get(video)
    # An address YouTube gave works only from where it was asked: a change of relay asks again.
    if known and not fresh and known["until"] > time.time() and known.get("via", "") == relay():
        return known
    options = {"format": "bestaudio[ext=m4a]/bestaudio", "quiet": True, "no_warnings": True, "noplaylist": True,
               "skip_download": True, "cachedir": "/data/yt-dlp", "proxy": relay()}
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video}", download=False)
    url = info.get("url")
    if not url:
        raise RuntimeError("no audio found")
    expire = urllib.parse.parse_qs(urllib.parse.urlparse(url).query).get("expire", [""])[0]
    until = min(int(expire) - 600 if expire.isdigit() else 1e12, time.time() + 4 * 3600)
    mime = {"m4a": "audio/mp4", "webm": "audio/webm", "mp3": "audio/mpeg"}.get(info.get("ext"), "application/octet-stream")
    source = {"url": url, "headers": dict(info.get("http_headers") or {}), "mime": mime, "until": until, "via": relay()}
    with sources_lock:
        for old in [key for key, value in sources.items() if value["until"] < time.time()]:
            del sources[old]
        sources[video] = source
    return source


def prepare(video, model=""):
    """Finds the song's audio and lyrics now, so both are ready when its turn comes (and its word times, with model)."""
    via = relay()

    def run():
        relay_now.url = via
        _quietly(resolve, video)
        _quietly(lyrics_for, video)
        if model:
            _quietly(want_words, video, model)
    threading.Thread(target=run, daemon=True).start()


def _quietly(fn, *args):
    try:
        fn(*args)
    except Exception as error:  # noqa: BLE001 - a song that cannot be prepared is tried again when it plays
        print(f"prepare {args}: {error}", flush=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "jaxels-music"

    def log_message(self, fmt, *args):  # the address only, never the song
        pass

    def reply(self, status, value):
        data = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):  # noqa: N802 - the name http.server calls
        url = urllib.parse.urlparse(self.path)
        query = urllib.parse.parse_qs(url.query)
        given = (query.get("q") or query.get("id") or [""])[0].strip()
        asked = (self.headers.get("X-Jaxels-Relay") or "").strip()
        relay_now.url = asked if LAN_RELAY.match(asked) else ""
        try:
            if url.path == "/health":
                return self.reply(200, {"ok": True, "yt_dlp": version("yt-dlp"), "ytmusicapi": version("ytmusicapi")})
            if url.path == "/find":
                if not given or len(given) > 200:
                    return self.reply(400, {"error": "say what to play"})
                found = find(given)
                if found:
                    prepare(found[0]["id"])
                return self.reply(200, {"tracks": found})
            if url.path == "/hold":
                try:
                    ms = min(60000, max(0, int((query.get("ms") or ["0"])[0])))
                except ValueError:
                    ms = 0
                words_hold[0] = max(words_hold[0], time.time() + ms / 1000)
                return self.reply(200, {})
            if url.path == "/lyrics":
                if not VIDEO.match(given):
                    return self.reply(400, {"error": "bad song id"})
                return self.reply(200, lyrics_with_words(given, (query.get("model") or [""])[0]))
            if url.path in ("/radio", "/prepare"):
                if not VIDEO.match(given):
                    return self.reply(400, {"error": "bad song id"})
                if url.path == "/prepare":
                    prepare(given, (query.get("model") or [""])[0])
                    return self.reply(200, {})
                return self.reply(200, {"tracks": radio(given)})
            if url.path.startswith("/art/") and VIDEO.match(url.path[5:]):
                return self.cover(url.path[5:])
            if url.path.startswith("/audio/") and VIDEO.match(url.path[7:]):
                return self.audio(url.path[7:])
            return self.reply(404, {"error": "unknown address"})
        except (BrokenPipeError, ConnectionResetError):
            return None
        except Exception as error:  # noqa: BLE001 - the Spot shows the reason
            print(f"{url.path}: {error}", flush=True)
            message = re.sub(r"\x1b\[[0-9;]*m", "", str(error)).replace("ERROR: ", "")[:300]
            try:
                return self.reply(502, {"error": message})
            except OSError:
                return None

    def cover(self, video):
        with covers_lock:
            known = covers.get(video)
        # Without YouTube Music's square art, the video's own picture (4:3; the player crops it).
        for url in [known, f"https://i.ytimg.com/vi/{video}/hqdefault.jpg"]:
            if not url or not url.startswith("https://"):
                continue
            try:
                with opener().open(urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"}), timeout=10) as answer:
                    data = answer.read(2_000_000)
                    kind = answer.headers.get("Content-Type", "image/jpeg")
            except (urllib.error.URLError, TimeoutError):
                continue
            if not kind.startswith("image/"):
                continue
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "max-age=86400")
            self.end_headers()
            self.wfile.write(data)
            return
        self.reply(404, {"error": "no cover"})

    def audio(self, video):
        # YouTube can refuse a song's address for the first seconds after it was given (HTTP 403; measured through the
        # relay on 5 December 2026: refused at once, played when asked again seconds later). So after a refusal the same address is
        # tried again after a moment, then a fresh one, also after a moment. (fresh address?, seconds to wait first)
        plan = [(False, 0), (False, 2), (True, 2), (False, 3)]
        for attempt, (fresh, wait) in enumerate(plan):
            source = resolve(video, fresh=fresh)
            if wait:
                time.sleep(wait)
            headers = {**source["headers"]}
            if self.headers.get("Range"):
                headers["Range"] = self.headers["Range"]
            try:
                upstream = opener().open(urllib.request.Request(source["url"], headers=headers), timeout=20)
                break
            except urllib.error.HTTPError as error:
                # An address YouTube no longer accepts (expired, tied to another session, or refused for a moment):
                # try again as planned above.
                if error.code in (403, 410) and attempt < len(plan) - 1:
                    continue
                if error.code == 416:
                    self.send_response(416)
                    self.send_header("Content-Range", error.headers.get("Content-Range", "bytes */0"))
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                raise RuntimeError(f"YouTube answered HTTP {error.code}") from None
        with upstream:
            self.send_response(upstream.status)
            self.send_header("Content-Type", source["mime"])
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-store")
            for name in ("Content-Length", "Content-Range"):
                if upstream.headers.get(name):
                    self.send_header(name, upstream.headers[name])
            self.end_headers()
            while True:
                chunk = upstream.read(64 * 1024)
                if not chunk:
                    break
                self.wfile.write(chunk)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    threading.Thread(target=words_worker, daemon=True).start()
    print(f"jaxels music on port {PORT} (yt-dlp {version('yt-dlp')}, ytmusicapi {version('ytmusicapi')})", flush=True)
    server.serve_forever()
