#!/usr/bin/env bash
# jaxels home server on Proxmox: creates a container named "spot" with the Echo Spot's voice, and everything it falls
# back to when the internet is down or Gemini is out of quota (or always, with the switch on Local):
#   Thinking  Ollama + granite4:tiny-h                       port 11434
#   Hearing   Speaches (Whisper) + faster-whisper-base.en    port 8000
#   Voice     Speaches (Piper) + piper-en_US-ryan-medium     port 8000 (Kokoro, a slower voice, on 8880 if you start it)
#   Search    SearXNG (web search, done here in about a second) port 8888
#   Music     YouTube Music search and audio (music/ next to this file) port 8890
#
# Run it as root in the Proxmox host's Shell (web page: the host, then Shell). It needs internet access while it
# runs (a few GB of downloads). Running it again reuses the "spot" container and only fills in what is missing.
#
# Options (environment variables): CORES (default 6), MEMORY in MB (default 7168), DISK in GB (default 40),
# MODEL (default granite4:tiny-h), WHISPER (default Systran/faster-whisper-base.en),
# VOICE (default speaches-ai/piper-en_US-ryan-medium), STORAGE (default: local-lvm if present, else local),
# BRIDGE (default vmbr0).
set -euo pipefail

CORES=${CORES:-6}
MEMORY=${MEMORY:-7168}
DISK=${DISK:-40}
MODEL=${MODEL:-granite4:tiny-h}
WHISPER=${WHISPER:-Systran/faster-whisper-base.en}
VOICE=${VOICE:-speaches-ai/piper-en_US-ryan-medium}
BRIDGE=${BRIDGE:-vmbr0}
NAME=spot

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }

command -v pct >/dev/null || die "run this in the Proxmox host's Shell (pct was not found)."
[ "$(id -u)" = 0 ] || die "run this as root."
getent hosts deb.debian.org >/dev/null || die "this network has no internet right now. Try again when it does."

# ---- the container -----------------------------------------------------------------------------------------
ID=$(pct list | awk -v name="$NAME" 'NR > 1 && $NF == name { print $1; exit }')
if [ -n "$ID" ]; then
  say "Using the existing container $ID ($NAME)"
else
  if [ -z "${STORAGE:-}" ]; then
    if pvesm status | awk 'NR > 1 { print $1 }' | grep -qx local-lvm; then STORAGE=local-lvm; else STORAGE=local; fi
  fi
  say "Finding the Debian 12 template"
  pveam update >/dev/null
  TEMPLATE=$(pveam available --section system | awk '{ print $2 }' | grep '^debian-12-standard' | sort -V | tail -n 1)
  [ -n "$TEMPLATE" ] || die "no Debian 12 template is offered."
  pveam list local | grep -q "$TEMPLATE" || pveam download local "$TEMPLATE"
  ID=$(pvesh get /cluster/nextid)
  say "Creating container $ID ($NAME): $CORES cores, $MEMORY MB memory, $DISK GB disk on $STORAGE"
  pct create "$ID" "local:vztmpl/$TEMPLATE" --hostname "$NAME" --cores "$CORES" --memory "$MEMORY" --swap 512 \
    --rootfs "$STORAGE:$DISK" --net0 "name=eth0,bridge=$BRIDGE,ip=dhcp" --unprivileged 1 --features nesting=1,keyctl=1 \
    --onboot 1 --startup order=1,up=30 --cpuunits 1000 --description "jaxels: thinking, hearing and voice for the Echo Spot"
fi
pct status "$ID" | grep -q running || pct start "$ID"

say "Waiting for the container's network"
for _ in $(seq 1 60); do pct exec "$ID" -- getent hosts deb.debian.org >/dev/null 2>&1 && break; sleep 2; done
pct exec "$ID" -- getent hosts deb.debian.org >/dev/null 2>&1 || die "the container did not get internet access (check $BRIDGE and DHCP)."

# ---- Docker and the three services -------------------------------------------------------------------------
say "Installing Docker in the container"
pct exec "$ID" -- bash -c 'export DEBIAN_FRONTEND=noninteractive; command -v docker-compose >/dev/null || { apt-get update -q && apt-get install -y -q docker.io docker-compose curl; }'

say "Writing /opt/jaxels/compose.yaml"
COMPOSE=$(mktemp)
cat > "$COMPOSE" <<'YAML'
# jaxels home server (written by setup-proxmox.sh)
services:
  ollama:
    image: ollama/ollama:latest
    ports: ["11434:11434"]
    environment:
      OLLAMA_KEEP_ALIVE: 24h
      OLLAMA_CONTEXT_LENGTH: 8192
      OLLAMA_MAX_LOADED_MODELS: 1
      OLLAMA_NUM_PARALLEL: 1
    volumes: [ollama:/root/.ollama]
    restart: unless-stopped
  whisper:
    image: ghcr.io/speaches-ai/speaches:latest-cpu
    environment:
      STT_MODEL_TTL: "-1"
      HF_HUB_OFFLINE: "${JAXELS_SPEECH_OFFLINE:-1}"
    ports: ["8000:8000"]
    volumes: [whisper:/home/ubuntu/.cache/huggingface/hub]
    restart: unless-stopped
  kokoro:
    image: ghcr.io/remsky/kokoro-fastapi-cpu:latest
    ports: ["8880:8880"]
    profiles: [kokoro]
    restart: unless-stopped
  searxng:
    image: searxng/searxng:latest
    ports: ["8888:8080"]
    volumes: ["./searxng:/etc/searxng:rw"]
    restart: unless-stopped
  music:
    build: ./music
    ports: ["8890:8890"]
    volumes: [music:/data]
    restart: unless-stopped
volumes:
  ollama:
  whisper:
  music:
YAML
pct exec "$ID" -- mkdir -p /opt/jaxels
pct push "$ID" "$COMPOSE" /opt/jaxels/compose.yaml
rm -f "$COMPOSE"

# SearXNG's settings: answers in JSON (what jaxels reads), no bot limiter (only the Spot asks), and every search engine
# gets 2 s at most, so one slow engine cannot hold up an answer. Kept as it is when it already exists.
say "Setting up web search (SearXNG)"
pct exec "$ID" -- bash -c 'set -e; mkdir -p /opt/jaxels/searxng; f=/opt/jaxels/searxng/settings.yml
  [ -s "$f" ] && exit 0
  key=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d " \n")
  printf "%s\n" "# jaxels: web search for the Spot (written by setup-proxmox.sh)" "use_default_settings: true" "server:" \
    "  secret_key: \"$key\"" "  limiter: false" "  image_proxy: false" "search:" "  formats: [html, json]" "  safe_search: 1" \
    "outgoing:" "  request_timeout: 2.0" "  max_request_timeout: 3.0" > "$f"; chmod 644 "$f"'

# Music: music/app.py and music/Dockerfile, packed by tools/pack_music.py (base64 of a .tar.gz).
say "Writing the music service"
PACK=$(mktemp)
grep -v '^#' <<'MUSIC' | base64 -d > "$PACK"
# music payload begins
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
AA==
# music payload ends
MUSIC
pct push "$ID" "$PACK" /tmp/jaxels-music.tgz && rm -f "$PACK"
pct exec "$ID" -- bash -c 'mkdir -p /opt/jaxels/music && tar xzf /tmp/jaxels-music.tgz -C /opt/jaxels/music && rm -f /tmp/jaxels-music.tgz'

say "Downloading and starting Ollama, Whisper, SearXNG and music (a few GB, this takes a while)"
# add-search.sh and add-music.sh run SearXNG and music on their own; compose takes them over from here, on the same ports.
pct exec "$ID" -- bash -c 'docker rm -f jaxels-searxng jaxels-music >/dev/null 2>&1 || true; cd /opt/jaxels && docker-compose pull && docker-compose build --pull music && JAXELS_SPEECH_OFFLINE=0 docker-compose up -d'

wait_for() { # url, name
  for _ in $(seq 1 90); do pct exec "$ID" -- curl -fsS -o /dev/null "$1" 2>/dev/null && return 0; sleep 2; done
  die "$2 did not start. Look with: pct exec $ID -- docker-compose -f /opt/jaxels/compose.yaml logs"
}
wait_for http://localhost:11434/api/tags Ollama
wait_for http://localhost:8000/v1/models Whisper
wait_for "http://localhost:8888/search?q=test&format=json" SearXNG
wait_for http://localhost:8890/health Music

say "Downloading the thinking model $MODEL"
pct exec "$ID" -- bash -c "cd /opt/jaxels && docker-compose exec -T ollama ollama pull '$MODEL'"

say "Downloading the hearing model $WHISPER"
pct exec "$ID" -- curl -fsS -X POST "http://localhost:8000/v1/models/$WHISPER" >/dev/null \
  || echo "  (could not download $WHISPER through the API; jaxels' Check home server button will say if it is missing)"

say "Downloading the voice $VOICE"
pct exec "$ID" -- curl -fsS -X POST "http://localhost:8000/v1/models/$VOICE" >/dev/null   || echo "  (could not download $VOICE through the API; jaxels' Check home server button will say if it is missing)"

# Speaches was started able to download (above). From now on it uses only what it has, so that loading a model never
# waits on the internet: with the internet blocked, Whisper once stopped answering.
say "Speaches: from now on only the downloaded models"
pct exec "$ID" -- bash -c 'cd /opt/jaxels && docker-compose up -d whisper'
wait_for http://localhost:8000/v1/models Whisper

# ---- a time server for the Spot -----------------------------------------------------------------------------
# The Spot forgets the date when unplugged and gets it back over NTP, which some routers block. jaxels then asks the
# home server instead. chrony serves the container's clock (the Proxmox host's) to the local network; -x because a
# container cannot set the clock itself, "local" so it answers even when the internet's time servers are out of reach.
say "Setting up a time server for the Spot"
pct exec "$ID" -- bash -c 'set -e; export DEBIAN_FRONTEND=noninteractive
  command -v chronyd >/dev/null || { apt-get update -q && apt-get install -y -q chrony; }
  printf "%s\n" "# jaxels: serve the time to the Spot (written by setup-proxmox.sh)" "allow 10.0.0.0/8" "allow 172.16.0.0/12" \
    "allow 192.168.0.0/16" "local stratum 8" > /etc/chrony/conf.d/jaxels.conf
  sed -i "s/^DAEMON_OPTS=.*/DAEMON_OPTS=\"-F 1 -x\"/" /etc/default/chrony
  mkdir -p /etc/systemd/system/chrony.service.d
  printf "%s\n" "[Unit]" "ConditionCapability=" > /etc/systemd/system/chrony.service.d/jaxels.conf
  systemctl daemon-reload && systemctl enable chrony >/dev/null 2>&1 && systemctl restart chrony' \
  || echo "  (the time server did not start; jaxels works without it, but the Spot's clock may be wrong after it is unplugged)"

# ---- done ---------------------------------------------------------------------------------------------------
ADDRESS=$(pct exec "$ID" -- hostname -I | awk '{ print $1 }')
say "Done. Container $ID ($NAME) is at $ADDRESS"
cat <<EOF

  On your phone, open jaxels' settings -> Connections -> Home server:
    Address:  $ADDRESS
  Save, then press "Check home server". It should say Thinking, Hearing, Voice, Search and Music are ready.
  The Spot also takes its time from here (port 123) when your router blocks internet time.

  The container starts by itself when Proxmox starts. Tip: give it a fixed address in your router
  (DHCP reservation) so jaxels can always find it.
EOF
