# jaxels home server

jaxels normally uses Gemini to hear you and think. With a home server set, the home server speaks (its Piper voice
answers in about half a second; Gemini's voice takes seconds and has a small free quota), and it takes over
everything by itself when the internet is down, or when Gemini fails or runs out of quota, going back to Gemini a
minute later (15 minutes after a quota error). Nothing to press.

A switch decides this: **Auto** (the above), **Local** (always the home server, even when Gemini works) or **Cloud**
(never the home server). It is in the Spot's pull-down menu, under Settings and Power, and in the settings page under
Connections, Home server.

The home server can also search the web (SearXNG): on Auto and Local jaxels then searches there, in about a second,
instead of through Gemini's Google Search (about 10 s, and metered). SearXNG still asks search engines on the internet
for results, but from the home server, with no account or key. Without it, Gemini searches as before.

It can also play music, the way an Echo does: say "play" and a song, an artist, an album or a kind of music. The home
server's music service finds it on YouTube Music and plays a radio of songs like it after it; "pause", "resume",
"skip", "go back", "stop" and "what's playing" work at once, without the model. The music gets quieter while jaxels
listens or talks. It uses YouTube Music without an account (ytmusicapi to search, yt-dlp for the audio), which is
against YouTube's terms of service; a change at YouTube can break it until the next update (the service updates both
each time it starts: restart it with `docker restart jaxels-music`).

The player's lyrics come timed line by line (from YouTube Music or LRCLIB). The music service then has this server's
Whisper listen to the song once, in pieces of about 10 seconds, and times each word to the singing; a line then starts
where its first word is sung. It takes a minute or two per song (the next song is done while the current one plays),
the result is kept in the music service's data (`/data/words`), and it waits while the Spot is listening or answering,
so Whisper stays free for you. It uses the Whisper model already loaded; nothing else is downloaded.

The home server runs these free programs, all on the CPU (no GPU needed):

| Part | Program | Port |
|---|---|---|
| Thinking | Ollama with `granite4:tiny-h` | 11434 |
| Hearing | Speaches (Whisper) with `Systran/faster-whisper-base.en` | 8000 |
| Voice | Speaches (Piper) with `speaches-ai/piper-en_US-ryan-medium` | 8000 |
| Another voice (optional, slower, off unless you start it) | Kokoro, voice `am_michael` | 8880 |
| Web search (optional) | SearXNG | 8888 |
| Music (optional) | jaxels music (`music/`: ytmusicapi and yt-dlp) | 8890 |

It needs to be on the same network as the Spot, always on, with Docker, and about 12 GB of disk.
Setup needs the internet once, to download the programs and models (a few GB).

## On Proxmox: a container for it

Give it its own container (LXC), next to whatever else the host runs. A container's memory is a limit, not a
reservation, so it only uses what the models need (`granite4:tiny-h` takes 4.5 GB loaded, measured). The limits of all
containers and VMs together, plus about 1.5 GB for Proxmox itself, must fit in the machine's memory: when they do
not, the host swaps to its disk and stops answering (see "If the server runs out of memory" below).

1. In the Proxmox web page, on the host's `local` storage: **CT Templates → Templates → debian-12-standard → Download**.
2. **Create CT**: hostname `jaxels-home`, unprivileged, the Debian 12 template, disk 30 GB, 4 cores, memory 7168 MB,
   swap 512 MB, network `vmbr0` with DHCP. Before finishing, untick "Start after created".
3. Select the container, **Options → Features**, tick **nesting** (Docker needs it). Start the container.
4. In the container's **Console**, log in as root and install Docker and the setup file:

   ```sh
   apt update && apt install -y docker.io docker-compose curl
   mkdir -p /opt/jaxels && cd /opt/jaxels
   curl -fsSLO https://raw.githubusercontent.com/jaxels1/axel-spot/main/jaxels-spot/home-server/compose.yaml
   ```

   Debian's Docker uses `docker-compose` (with a dash) in the steps below.
5. Continue with **Set up** below, inside the container. The address jaxels needs is the container's own
   (`hostname -I` in the container), not the Proxmox host's.

## Set up

1. Copy `compose.yaml` from this folder to the server and open a terminal in its folder. Write SearXNG's settings
   (answers in JSON, which jaxels reads; no bot limiter; at most 2 s per search engine), then start everything:

   ```sh
   mkdir -p searxng && printf '%s\n' 'use_default_settings: true' 'server:' \
     "  secret_key: \"$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')\"" '  limiter: false' '  image_proxy: false' \
     'search:' '  formats: [html, json]' '  safe_search: 1' 'outgoing:' '  request_timeout: 2.0' '  max_request_timeout: 3.0' \
     > searxng/settings.yml
   JAXELS_SPEECH_OFFLINE=0 docker compose up -d
   ```

2. Download the three models (once):

   ```sh
   docker compose exec ollama ollama pull granite4:tiny-h
   curl -X POST http://localhost:8000/v1/models/Systran/faster-whisper-base.en
   curl -X POST http://localhost:8000/v1/models/speaches-ai/piper-en_US-ryan-medium
   docker compose up -d whisper
   ```

   The last line restarts Speaches so that it uses only the models it has downloaded (`HF_HUB_OFFLINE` in
   `compose.yaml`); it also keeps the Whisper model loaded. Otherwise loading a model can wait on the internet: with
   the internet blocked, Whisper once stopped answering. To download another Speaches model
   later, run `JAXELS_SPEECH_OFFLINE=0 docker compose up -d whisper`, download it, then
   `docker compose up -d whisper`.

   Kokoro is not started, to save memory (it took 1.7 GB, measured); jaxels speaks with Piper. To use a Kokoro voice, start it
   with `docker compose --profile kokoro up -d`. It downloads nothing more: its voices are inside it.

3. If the server has a firewall, let the Spot's network reach the four ports. On Linux with ufw:

   ```sh
   sudo ufw allow from 192.168.1.0/24 to any port 11434,8000,8880,8888 proto tcp
   ```

   On Windows (PowerShell as administrator):

   ```powershell
   New-NetFirewallRule -DisplayName "jaxels home server" -Direction Inbound -Protocol TCP -LocalPort 11434,8000,8880,8888 -RemoteAddress 192.168.1.0/24 -Profile Private -Action Allow
   ```

   Use your own network's range if it is not 192.168.1.0/24 (the Spot's address is in Android Settings, Wi-Fi).

4. Find the server's address: `hostname -I` on Linux, `ipconfig` on Windows.

5. On your phone, open jaxels' settings, Connections, Home server: enter the address, Save, then **Check home server**.
   It should say Thinking: ready · Hearing: ready · Voice: ready · Search: ready.

6. Optional, if your router blocks internet time (NTP): the Spot forgets the date when unplugged and then asks the
   home server for the time instead. `setup-proxmox.sh` sets this up. Elsewhere, install `chrony` on the server and
   add `allow 192.168.0.0/16` and `local stratum 8` to its configuration (UDP port 123).

## Choices

- **Voice:** a Piper voice (download it like the others, then enter its name), or a Kokoro voice name. Piper is
  about six times quicker on a CPU (about 0.5 s a sentence against 3 s), Kokoro sounds more natural.
  Piper, male: `speaches-ai/piper-en_US-ryan-medium`, `speaches-ai/piper-en_US-hfc_male-medium`,
  `speaches-ai/piper-en_US-joe-medium`, British `speaches-ai/piper-en_GB-alan-medium`; female:
  `speaches-ai/piper-en_US-amy-medium`, `speaches-ai/piper-en_US-hfc_female-medium`.
  Kokoro, male: `am_michael`, `am_adam`, `am_onyx`, `am_puck`, `am_echo`, `am_eric`, `am_liam`, `am_fenrir`.
  Female: `af_heart`, `af_bella`, `af_nicole`, `af_sky`. British: `bm_george`, `bm_lewis`, `bf_emma`.
- **Hearing model:** `Systran/faster-whisper-base.en` hears a short request in about a second on a CPU.
  `Systran/faster-distil-whisper-small.en` is a little more accurate and takes about twice as long.
- **Thinking model:** `granite4:tiny-h` (4.5 GB of RAM while loaded, measured) is a mixture of experts: it uses only about
  1B of its 7B weights per word, so on a CPU it answers in about a second once warm, and calls jaxels' tools reliably.
  It is a small model, though, and sometimes slips on simple sums. `qwen3:8b` (about 6 GB) is smarter but answers
  about five times slower; pull it like the first one and enter it under Models. Ollama keeps one model in memory
  at a time, so switching unloads the other.

## If the server runs out of memory

When everything on the machine together needs more memory than it has, Linux moves memory to the disk (swap). On a hard
disk that is so slow that the host stops answering: the Proxmox page, the containers, jaxels. The disk light stays on.
If it does not recover within a few minutes, hold the power button.

`fix-memory.sh` (in this folder) keeps it from happening again. Paste it into the Proxmox host's Shell. It shows each
container's memory before and after, and changes only jaxels' container: Ollama keeps one model in memory and answers
one question at a time, Kokoro is stopped, the container's limit becomes 7 GB with 512 MB of swap, and it gets first
call on the CPU and starts first when Proxmox starts. At the end it says whether all running containers and VMs now fit
in the machine's memory. If they do not, lower another one's memory (its Resources page). `setup-proxmox.sh` sets the
same limits on a new container.

If it still happens (it did again on 6 December 2026, with the container at 12 GB), paste `fix-thrash.sh` too, after
starting the container again. It gives each service its own memory cap (Ollama 7 GB, Whisper 2 GB, SearXNG and music
1 GB each), so a service that grows past its cap is restarted on its own instead of the whole container grinding. It
also turns off the container's swap, makes the host slower to swap, and writes a memory snapshot every minute to
`/var/log/jaxels-memory.log`, which shows what grew the next time. Its first lines say how to undo it.

## If jaxels stops hearing you

If the Spot listens but never answers, while the home server's voice, chat, search and music work, Whisper (in
Speaches) may be stuck. `fix-speech.sh` (in this folder) restarts it, from the image it already has (nothing is
downloaded), and sets it up as above: only downloaded models, Whisper kept loaded. Paste it into the Proxmox host's
Shell, like `fix-memory.sh`. It ends by timing two transcriptions and saying whether Whisper answers; if it does not,
it shows Speaches' last log lines. It can be run again whenever Whisper stops answering.

## Updating

```sh
docker compose pull && docker compose up -d
```

On Proxmox, running `setup-proxmox.sh` again does the same, and adds what an older setup lacks (such as search).

### Adding search to a container made before search existed

`add-search.sh` adds only SearXNG to the "spot" container and leaves everything else running. In the Proxmox web
page, select the host, open **Shell** (logged in as root), and paste the whole of `add-search.sh` (it is written to be
pasted: the commands sit inside `bash <<'JAXELS' ... JAXELS`, so an error cannot close the Shell). It takes a minute or
two (it downloads SearXNG, about 200 MB) and ends with "Search is ready on port 8888". Then press **Check home
server** in jaxels' settings: it should add "Search: ready", and jaxels searches there from then on.

### Adding music to a container made before music existed

`add-music.sh` adds only the music service to the "spot" container, the same way: paste the whole of it into the
Proxmox host's **Shell**. The block of letters in it is `music/app.py` and `music/Dockerfile`, packed so the paste stays
short (`tools/pack_music.py` writes it). It builds the service (a few minutes the first time) and ends with "Music is
ready on port 8890". **Check home server** then adds "Music: ready".
