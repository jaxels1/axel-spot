// jaxels as an ESPHome device: Home Assistant's ESPHome integration finds it (mDNS _esphomelib._tcp) and talks to it
// with ESPHome's native API on TCP 6053, encrypted with Noise (Noise_NNpsk0_25519_ChaChaPoly_SHA256, the key shown in
// Settings) or, with no key, in plain text. What it offers Home Assistant:
//   a media player (the Spot's speaker: play a link, pause, stop, volume, mute, announcements over the music),
//   switches (alarms on or off, bedtime), buttons (stop the alarm, goodnight, good morning), the next alarm, four alarm
//   slots (each alarm's time to change, and its own switch; a time typed in an empty slot adds an alarm), and
//   the voice assistant's announcements (assist_satellite.announce), timers and its wake word list.
// The messages are ESPHome's api.proto (MIT, github.com/esphome/esphome); only those used here are written out.

import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import dgram from 'node:dgram';

// ----- Protocol Buffers: just what these messages need -----
const WIRE = { varint: 0, fixed64: 1, bytes: 2, fixed32: 5 };
function varint(value) {
  let n = BigInt.asUintN(64, BigInt(value));
  const out = [];
  do { let byte = Number(n & 0x7fn); n >>= 7n; if (n) byte |= 0x80; out.push(byte); } while (n);
  return Buffer.from(out);
}
/** A message from [field, kind, value] entries; kind: 'uint', 'int', 'sint' (zigzag), 'bool', 'enum', 'string', 'bytes', 'fixed32',
 *  'float', 'message' (value: a Buffer from encode). Empty and zero values are left out, as proto3 does. */
export function encode(fields) {
  const parts = [];
  for (const [field, kind, value] of fields) {
    if (value === undefined || value === null || value === false || value === '' || (value === 0 && kind !== 'message')) continue;
    if (['uint', 'int', 'bool', 'enum'].includes(kind)) parts.push(varint((field << 3) | WIRE.varint), varint(kind === 'bool' ? 1 : value));
    else if (kind === 'sint') parts.push(varint((field << 3) | WIRE.varint), varint(value < 0 ? -2 * value - 1 : 2 * value));
    else if (kind === 'fixed32') { const b = Buffer.alloc(4); b.writeUInt32LE(value >>> 0); parts.push(varint((field << 3) | WIRE.fixed32), b); }
    else if (kind === 'float') { const b = Buffer.alloc(4); b.writeFloatLE(value); parts.push(varint((field << 3) | WIRE.fixed32), b); }
    else {
      const body = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
      parts.push(varint((field << 3) | WIRE.bytes), varint(body.length), body);
    }
  }
  return Buffer.concat(parts);
}
/** A message's fields: field number → list of raw values (varints as numbers, the rest as Buffers). */
export function decode(buf) {
  const fields = new Map();
  let at = 0;
  const readVarint = () => {
    let result = 0n, shift = 0n;
    for (;;) {
      if (at >= buf.length) throw new Error('varint runs past the message');
      const byte = buf[at++]; result |= BigInt(byte & 0x7f) << shift; shift += 7n;
      if (!(byte & 0x80)) return result;
    }
  };
  while (at < buf.length) {
    const tag = Number(readVarint()), field = tag >>> 3, wire = tag & 7;
    let value;
    if (wire === WIRE.varint) value = Number(BigInt.asUintN(53, readVarint()));
    else if (wire === WIRE.fixed64) { value = buf.subarray(at, at + 8); at += 8; }
    else if (wire === WIRE.bytes) { const length = Number(readVarint()); value = buf.subarray(at, at + length); at += length; }
    else if (wire === WIRE.fixed32) { value = buf.subarray(at, at + 4); at += 4; }
    else throw new Error(`wire type ${wire}`);
    if (at > buf.length) throw new Error('field runs past the message');
    if (!fields.has(field)) fields.set(field, []);
    fields.get(field).push(value);
  }
  return {
    uint: (f) => fields.get(f)?.[0] ?? 0, bool: (f) => Boolean(fields.get(f)?.[0]),
    string: (f) => (fields.get(f)?.[0] ?? Buffer.alloc(0)).toString('utf8'), bytes: (f) => fields.get(f)?.[0] ?? Buffer.alloc(0),
    fixed32: (f) => fields.get(f)?.[0]?.readUInt32LE(0) ?? 0, float: (f) => fields.get(f)?.[0]?.readFloatLE(0) ?? 0,
    all: (f) => fields.get(f) || [],
  };
}

// ----- Message ids (api.proto option (id)) -----
export const MSG = {
  HelloRequest: 1, HelloResponse: 2, ConnectRequest: 3, ConnectResponse: 4, DisconnectRequest: 5, DisconnectResponse: 6, PingRequest: 7, PingResponse: 8,
  DeviceInfoRequest: 9, DeviceInfoResponse: 10, ListEntitiesRequest: 11, ListEntitiesSwitchResponse: 17, ListEntitiesTextSensorResponse: 18,
  ListEntitiesDoneResponse: 19, SubscribeStatesRequest: 20, SwitchStateResponse: 26, TextSensorStateResponse: 27, SubscribeLogsRequest: 28,
  SwitchCommandRequest: 33, SubscribeHomeassistantServicesRequest: 34, GetTimeRequest: 36, GetTimeResponse: 37,
  SubscribeHomeAssistantStatesRequest: 38, ListEntitiesButtonResponse: 61, ButtonCommandRequest: 62,
  ListEntitiesMediaPlayerResponse: 63, MediaPlayerStateResponse: 64, MediaPlayerCommandRequest: 65,
  SubscribeVoiceAssistantRequest: 89, VoiceAssistantRequest: 90, VoiceAssistantResponse: 91, VoiceAssistantEventResponse: 92,
  VoiceAssistantAudio: 106, VoiceAssistantTimerEventResponse: 115, VoiceAssistantAnnounceRequest: 119, VoiceAssistantAnnounceFinished: 120,
  ListEntitiesTextResponse: 97, TextStateResponse: 98, TextCommandRequest: 99,
  VoiceAssistantConfigurationRequest: 121, VoiceAssistantConfigurationResponse: 122, VoiceAssistantSetConfiguration: 123,
  SubscribeBluetoothLEAdvertisementsRequest: 66, SubscribeBluetoothConnectionsFreeRequest: 80, BluetoothConnectionsFreeResponse: 81,
  UnsubscribeBluetoothLEAdvertisementsRequest: 87, BluetoothLERawAdvertisementsResponse: 93,
  BluetoothDeviceRequest: 68, BluetoothDeviceConnectionResponse: 69, BluetoothGATTGetServicesRequest: 70, BluetoothGATTGetServicesResponse: 71,
  BluetoothGATTGetServicesDoneResponse: 72, BluetoothGATTReadRequest: 73, BluetoothGATTReadResponse: 74, BluetoothGATTWriteRequest: 75,
  BluetoothGATTReadDescriptorRequest: 76, BluetoothGATTWriteDescriptorRequest: 77, BluetoothGATTNotifyRequest: 78, BluetoothGATTNotifyDataResponse: 79,
  BluetoothGATTErrorResponse: 82, BluetoothGATTWriteResponse: 83, BluetoothGATTNotifyResponse: 84, BluetoothDevicePairingResponse: 85,
  BluetoothDeviceUnpairingResponse: 86, BluetoothDeviceClearCacheResponse: 88,
};
export const VOICE_EVENT = { ERROR: 0, RUN_START: 1, RUN_END: 2, STT_START: 3, STT_END: 4, INTENT_START: 5, INTENT_END: 6, TTS_START: 7, TTS_END: 8,
  STT_VAD_START: 11, STT_VAD_END: 12, TTS_STREAM_START: 98, TTS_STREAM_END: 99, INTENT_PROGRESS: 100 };
const NAME = Object.fromEntries(Object.entries(MSG).map(([k, v]) => [v, k]));
export const API_VERSION = [1, 12];
export const MEDIA = { IDLE: 1, PLAYING: 2, PAUSED: 3, ANNOUNCING: 4 };
export const MEDIA_COMMAND = { PLAY: 0, PAUSE: 1, STOP: 2, MUTE: 3, UNMUTE: 4, TOGGLE: 5, VOLUME_UP: 6, VOLUME_DOWN: 7 };
// aioesphomeapi's VoiceAssistantFeature and MediaPlayerEntityFeature flags.
export const VOICE = { VOICE_ASSISTANT: 1, SPEAKER: 2, API_AUDIO: 4, TIMERS: 8, ANNOUNCE: 16, START_CONVERSATION: 32 };
// aioesphomeapi's BluetoothProxyFeature flags: the Spot passes on what it hears, as raw advertisements, and lends
// Home Assistant connections to devices (REMOTE_CACHING: Home Assistant keeps the services and asks with CONNECT_V3).
export const BLUETOOTH = { PASSIVE_SCAN: 1, ACTIVE_CONNECTIONS: 2, REMOTE_CACHING: 4, PAIRING: 8, CACHE_CLEARING: 16, RAW_ADVERTISEMENTS: 32 };
export const DEVICE_REQUEST = { CONNECT: 0, DISCONNECT: 1, PAIR: 2, UNPAIR: 3, CONNECT_V3_WITH_CACHE: 4, CONNECT_V3_WITHOUT_CACHE: 5, CLEAR_CACHE: 6 };
// Connections lent at once, as ESPHome's proxies do by default.
export const BLUETOOTH_LIMIT = 3;
// Errors in the GATT status codes ESPHome passes on (esp_gatt_status_t): no free connection, not connected, not found.
const GATT_ERROR = { NO_RESOURCES: 0x80, NOT_CONNECTED: 0x85, INVALID_HANDLE: 0x01 };
/** "AA:BB:CC:DD:EE:FF" for a 48-bit address, and back. */
export const macOf = (address) => address.toString(16).padStart(12, '0').toUpperCase().match(/../g).join(':');
export const addressOf = (mac) => parseInt(String(mac).replace(/:/g, ''), 16);
/** A 128-bit UUID ("0000180f-0000-1000-8000-00805f9b34fb") as the two 64-bit halves ESPHome sends. */
export function uuidHalves(uuid) {
  const hex = String(uuid).replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error(`bad UUID ${uuid}`);
  return [BigInt(`0x${hex.slice(0, 16)}`), BigInt(`0x${hex.slice(16)}`)];
}
const MEDIA_FEATURES = (1 << 0) | (1 << 2) | (1 << 3) | (1 << 9) | (1 << 12) | (1 << 14) | (1 << 20); // pause, volume set, mute, play media, stop, play, announce

const slots = (s) => [...(s.alarms || [])].sort((a, b) => a.id - b.id).slice(0, 4);
const hhmm = (a) => `${String(a.hour).padStart(2, '0')}:${String(a.minute).padStart(2, '0')}`;
const readTime = (text) => { const m = /^\s*([01]?\d|2[0-3]):([0-5]\d)\s*$/.exec(String(text)); return m ? { hour: Number(m[1]), minute: Number(m[2]) } : null; };

/** ESPHome's entity key: the FNV-1 hash of its object id. */
export function entityKey(objectId) {
  let hash = 2166136261;
  for (const byte of Buffer.from(objectId, 'utf8')) { hash = Math.imul(hash, 16777619) >>> 0; hash = (hash ^ byte) >>> 0; }
  return hash;
}

// ----- Noise_NNpsk0_25519_ChaChaPoly_SHA256, the responder (the device) -----
const PROTOCOL = 'Noise_NNpsk0_25519_ChaChaPoly_SHA256';
const sha256 = (...parts) => createHash('sha256').update(Buffer.concat(parts)).digest();
const hmac = (key, ...parts) => createHmac('sha256', key).update(Buffer.concat(parts)).digest();
function hkdf(chainingKey, input, outputs) {
  const temp = hmac(chainingKey, input), out = [];
  let previous = Buffer.alloc(0);
  for (let i = 1; i <= outputs; i++) { previous = hmac(temp, previous, Buffer.from([i])); out.push(previous); }
  return out;
}
const nonce = (n) => { const b = Buffer.alloc(12); b.writeBigUInt64LE(BigInt(n), 4); return b; };
export function chachaSeal(key, n, ad, plain) {
  const c = createCipheriv('chacha20-poly1305', key, nonce(n), { authTagLength: 16 });
  c.setAAD(ad, { plaintextLength: plain.length });
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}
export function chachaOpen(key, n, ad, sealed) {
  if (sealed.length < 16) throw new Error('too short');
  const d = createDecipheriv('chacha20-poly1305', key, nonce(n), { authTagLength: 16 });
  d.setAAD(ad, { plaintextLength: sealed.length - 16 }); d.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
}
const X25519_SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const rawPublic = (key) => key.export({ format: 'der', type: 'spki' }).subarray(-32);
const publicFromRaw = (raw) => createPublicKey({ key: Buffer.concat([X25519_SPKI, raw]), format: 'der', type: 'spki' });

/** The responder's side of the handshake: read(message 1) checks the client's first message; write() gives message 2
 *  and the two transport keys { receive, send }. */
export function noiseResponder(psk, prologue) {
  let h = Buffer.from(PROTOCOL).length <= 32 ? Buffer.concat([Buffer.from(PROTOCOL), Buffer.alloc(32 - PROTOCOL.length)]) : sha256(Buffer.from(PROTOCOL));
  let ck = h, k = null, n = 0, remoteE = null;
  const mixHash = (data) => { h = sha256(h, data); };
  const mixKey = (input) => { const [nextCk, temp] = hkdf(ck, input, 2); ck = nextCk; k = temp; n = 0; };
  const mixKeyAndHash = (input) => { const [nextCk, tempH, temp] = hkdf(ck, input, 3); ck = nextCk; mixHash(tempH); k = temp; n = 0; };
  const encryptAndHash = (plain) => { const out = k ? chachaSeal(k, n++, h, plain) : plain; mixHash(out); return out; };
  const decryptAndHash = (sealed) => { const out = k ? chachaOpen(k, n++, h, sealed) : sealed; mixHash(sealed); return out; };
  mixHash(prologue);
  return {
    read(message) {
      if (message.length < 32) throw new Error('Handshake message too short');
      mixKeyAndHash(psk);                       // psk
      remoteE = message.subarray(0, 32); mixHash(remoteE); mixKey(remoteE); // e (psk handshakes also mix it into the key)
      decryptAndHash(message.subarray(32));     // payload (empty), authenticated: a wrong key fails here
    },
    write() {
      const { publicKey, privateKey } = generateKeyPairSync('x25519'), e = rawPublic(publicKey);
      mixHash(e); mixKey(e);                                                        // e
      mixKey(diffieHellman({ privateKey, publicKey: publicFromRaw(remoteE) }));     // ee
      const message = Buffer.concat([e, encryptAndHash(Buffer.alloc(0))]);
      const [toResponder, toInitiator] = hkdf(ck, Buffer.alloc(0), 2);
      return { message, receive: toResponder, send: toInitiator };
    },
  };
}

/** A new random Noise key, as ESPHome writes them (base64 of 32 bytes). */
export const newKey = () => randomBytes(32).toString('base64');

// ----- The device -----
/**
 * createEsphome({ port, host, config, state, act, log }):
 *   config() → { on, key, name, friendlyName, mac, version, area }   (key '' = plain text)
 *   state()  → { volume 0..100, muted, media: 'idle'|'playing'|'paused', alarmsOn, bedtime, nextAlarm: ms|null }
 *   act(kind, value): 'volume' n, 'mute' bool, 'media' { command, url, announcement }, 'switch' { id, on }, 'button' id,
 *                     'announce' { url, text } → Promise (resolves when it has been heard), 'timer' { event, id, name, total, left }
 * Returns { apply(), changed(), connected, stop() }.
 */
export function createEsphome({ port = 6053, host = '0.0.0.0', config, state, act, gatt = () => {}, log = () => {} }) {
  let server = null, signature = '';
  const clients = new Set();
  // Bluetooth connections lent to Home Assistant, by device address: { client (who asked), connected, mtu, services }.
  // The launcher (BleGatt.java) makes them: gatt(command) sends it one, and gattEvent() gets what it reports.
  const links = new Map();
  const ENTITIES = [
    { kind: 'media', id: 'speaker', name: 'Speaker', icon: 'mdi:speaker' },
    { kind: 'switch', id: 'alarms', name: 'Alarms', icon: 'mdi:alarm' },
    { kind: 'switch', id: 'bedtime', name: 'Bedtime', icon: 'mdi:weather-night' },
    { kind: 'button', id: 'stop_alarm', name: 'Stop alarm', icon: 'mdi:alarm-off' },
    { kind: 'button', id: 'goodnight', name: 'Goodnight', icon: 'mdi:power-sleep' },
    { kind: 'button', id: 'good_morning', name: 'Good morning', icon: 'mdi:weather-sunny' },
    { kind: 'text', id: 'next_alarm', name: 'Next alarm', icon: 'mdi:alarm', deviceClass: 'timestamp' },
    // The waiting alarms in the order they were made, four at most (ESPHome's entities are fixed while connected).
    ...[0, 1, 2, 3].flatMap((slot) => [
      { kind: 'time', id: `alarm_${slot + 1}`, name: `Alarm ${slot + 1} time`, icon: 'mdi:alarm', slot },
      { kind: 'switch', id: `alarm_${slot + 1}_on`, name: `Alarm ${slot + 1}`, icon: 'mdi:alarm-check', slot },
    ]),
  ].map((e) => ({ ...e, key: entityKey(e.id) }));
  const byKey = new Map(ENTITIES.map((e) => [e.key, e]));

  function listMessages() {
    return ENTITIES.map((e) => {
      const common = [[1, 'string', e.id], [2, 'fixed32', e.key], [3, 'string', e.name], [5, 'string', e.icon]];
      if (e.kind === 'switch') return [MSG.ListEntitiesSwitchResponse, encode(common)];
      if (e.kind === 'button') return [MSG.ListEntitiesButtonResponse, encode(common)];
      if (e.kind === 'time') return [MSG.ListEntitiesTextResponse, encode([...common, [8, 'uint', 0], [9, 'uint', 5], [10, 'string', '^(([01]?[0-9]|2[0-3]):[0-5][0-9])?$']])];
      if (e.kind === 'text') return [MSG.ListEntitiesTextSensorResponse, encode([...common, [8, 'string', e.deviceClass]])];
      const formats = [encode([[1, 'string', 'mp3'], [2, 'uint', 48000], [3, 'uint', 2], [4, 'enum', 0]]), encode([[1, 'string', 'mp3'], [2, 'uint', 48000], [3, 'uint', 1], [4, 'enum', 1]])];
      return [MSG.ListEntitiesMediaPlayerResponse, encode([...common, [8, 'bool', true], ...formats.map((f) => [9, 'message', f]), [11, 'uint', MEDIA_FEATURES]])];
    });
  }
  function stateMessages() {
    const s = state();
    return ENTITIES.filter((e) => e.kind !== 'button').map((e) => {
      if (e.kind === 'media') return [MSG.MediaPlayerStateResponse, encode([[1, 'fixed32', e.key], [2, 'enum', MEDIA[String(s.media || 'idle').toUpperCase()] || MEDIA.IDLE], [3, 'float', Math.max(0, Math.min(1, (s.volume ?? 50) / 100))], [4, 'bool', Boolean(s.muted)]])];
      const alarm = e.slot !== undefined ? slots(s)[e.slot] : null;
      if (e.kind === 'time') return [MSG.TextStateResponse, encode([[1, 'fixed32', e.key], [2, 'string', alarm ? hhmm(alarm) : '']])];
      if (e.slot !== undefined) return [MSG.SwitchStateResponse, encode([[1, 'fixed32', e.key], [2, 'bool', Boolean(alarm && alarm.on !== false)]])];
      if (e.id === 'alarms') return [MSG.SwitchStateResponse, encode([[1, 'fixed32', e.key], [2, 'bool', s.alarmsOn !== false]])];
      if (e.id === 'bedtime') return [MSG.SwitchStateResponse, encode([[1, 'fixed32', e.key], [2, 'bool', Boolean(s.bedtime)]])];
      return [MSG.TextSensorStateResponse, encode([[1, 'fixed32', e.key], [2, 'string', s.nextAlarm ? new Date(s.nextAlarm).toISOString() : ''], [3, 'bool', !s.nextAlarm]])];
    });
  }

  function connection(socket) {
    const c = config(), key = c.key ? Buffer.from(c.key, 'base64') : null;
    const client = { socket, subscribed: false, voice: 0, bluetooth: false, slots: false, name: '', last: new Map(), send: null };
    let buffer = Buffer.alloc(0), phase = key ? 'hello' : 'ready', noise = null, keys = null, inCount = 0, outCount = 0, closed = false;
    const close = () => { if (closed) return; closed = true; clients.delete(client); client.run?.finish(new Error('Home Assistant disconnected.')); dropLinks(client); try { socket.destroy(); } catch {} };
    const rawFrame = (body) => { const head = Buffer.from([1, body.length >> 8, body.length & 0xff]); socket.write(Buffer.concat([head, body])); };
    client.send = (type, payload = Buffer.alloc(0)) => {
      if (closed) return;
      if (!key) { socket.write(Buffer.concat([Buffer.from([0]), varint(payload.length), varint(type), payload])); return; }
      const plain = Buffer.alloc(4 + payload.length); plain.writeUInt16BE(type, 0); plain.writeUInt16BE(payload.length, 2); payload.copy(plain, 4);
      rawFrame(chachaSeal(keys.send, outCount++, Buffer.alloc(0), plain));
    };
    socket.setNoDelay(true);
    socket.on('error', () => close());
    socket.on('close', () => close());
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        for (;;) {
          if (!key) {
            if (!buffer.length) return;
            if (buffer[0] !== 0) {
              // A client that expects encryption: say so in its own framing, as ESPHome does, then close.
              if (buffer[0] === 1) rawFrame(Buffer.concat([Buffer.from([1]), Buffer.from('Encryption is off on this device')]));
              return close();
            }
            let at = 1; const read = () => { let v = 0, shift = 0; for (;;) { if (at >= buffer.length) return null; const b = buffer[at++]; v |= (b & 0x7f) << shift; shift += 7; if (!(b & 0x80)) return v; } };
            const length = read(), type = length === null ? null : read();
            if (type === null || buffer.length < at + length) return;
            const payload = buffer.subarray(at, at + length); buffer = buffer.subarray(at + length);
            handle(type, payload);
            continue;
          }
          if (buffer.length < 3) return;
          if (buffer[0] !== 1) { // a plain-text client to an encrypted device: an encrypted frame tells it a key is needed
            rawFrame(Buffer.concat([Buffer.from([1]), Buffer.from('Bad indicator byte')])); return close();
          }
          const length = (buffer[1] << 8) | buffer[2];
          if (buffer.length < 3 + length) return;
          const frame = buffer.subarray(3, 3 + length); buffer = buffer.subarray(3 + length);
          if (phase === 'hello') {
            noise = noiseResponder(key, Buffer.concat([Buffer.from('NoiseAPIInit'), Buffer.from([length >> 8, length & 0xff]), frame]));
            rawFrame(Buffer.concat([Buffer.from([1]), Buffer.from(c.name), Buffer.from([0]), Buffer.from(c.mac || ''), Buffer.from([0])]));
            phase = 'handshake';
          } else if (phase === 'handshake') {
            try { if (frame[0] !== 0) throw new Error('bad'); noise.read(frame.subarray(1)); }
            catch { rawFrame(Buffer.concat([Buffer.from([1]), Buffer.from('Handshake MAC failure')])); log('ESPHome · a client with the wrong key'); return close(); }
            const done = noise.write(); keys = done;
            rawFrame(Buffer.concat([Buffer.from([0]), done.message])); phase = 'ready';
          } else {
            const plain = chachaOpen(keys.receive, inCount++, Buffer.alloc(0), frame);
            handle(plain.readUInt16BE(0), plain.subarray(4, 4 + plain.readUInt16BE(2)));
          }
        }
      } catch (error) { log(`ESPHome · ${error.message}`); close(); }
    });

    function handle(type, payload) {
      const m = decode(payload);
      switch (type) {
        case MSG.HelloRequest:
          client.name = m.string(1).slice(0, 60);
          client.send(MSG.HelloResponse, encode([[1, 'uint', API_VERSION[0]], [2, 'uint', API_VERSION[1]], [3, 'string', `jaxels ${c.version || ''}`.trim()], [4, 'string', c.name]]));
          clients.add(client); log(`ESPHome · ${client.name || 'a client'} connected${key ? ' (encrypted)' : ''}`);
          break;
        // Older clients (Home Assistant before 2025) still log in with a password; there is none, so any is right.
        case MSG.ConnectRequest: client.send(MSG.ConnectResponse, encode([[1, 'bool', false]])); break;
        case MSG.DisconnectRequest: client.send(MSG.DisconnectResponse); setTimeout(close, 50); break;
        case MSG.PingRequest: client.send(MSG.PingResponse); break;
        case MSG.DeviceInfoRequest:
          client.send(MSG.DeviceInfoResponse, encode([[2, 'string', c.name], [3, 'string', c.mac], [4, 'string', '2025.12.0'], [5, 'string', c.built || ''],
            [6, 'string', 'Echo Spot (Axel)'], [8, 'string', 'jaxels.spot'], [9, 'string', c.version || ''], [12, 'string', 'Axel'],
            [13, 'string', c.friendlyName || c.name], [16, 'string', c.area || ''], [14, 'uint', 1], [17, 'uint', VOICE.VOICE_ASSISTANT | VOICE.API_AUDIO | VOICE.TIMERS | VOICE.ANNOUNCE],
            [15, 'uint', features(c)], [19, 'bool', Boolean(key)]]));
          break;
        case MSG.ListEntitiesRequest:
          for (const [t, p] of listMessages()) client.send(t, p);
          client.send(MSG.ListEntitiesDoneResponse);
          break;
        case MSG.SubscribeStatesRequest: client.subscribed = true; sendStates(client, true); break;
        case MSG.SwitchCommandRequest: {
          const e = byKey.get(m.fixed32(1));
          if (e?.slot !== undefined) { const alarm = slots(state())[e.slot]; if (alarm) act('alarm-on', { id: alarm.id, on: m.bool(2) }); }
          else if (e?.kind === 'switch') act('switch', { id: e.id, on: m.bool(2) });
          setTimeout(changed, 200); break;
        }
        case MSG.TextCommandRequest: {
          const e = byKey.get(m.fixed32(1)), time = readTime(m.string(2));
          if (e?.kind === 'time' && time) { const alarm = slots(state())[e.slot]; act(alarm ? 'alarm-time' : 'alarm-new', alarm ? { id: alarm.id, ...time } : time); }
          setTimeout(changed, 200); break;
        }
        case MSG.ButtonCommandRequest: { const e = byKey.get(m.fixed32(1)); if (e?.kind === 'button') act('button', e.id); break; }
        case MSG.MediaPlayerCommandRequest: {
          if (m.bool(4)) act('volume', Math.round(m.float(5) * 100));
          if (m.bool(2)) {
            const command = m.uint(3);
            if (command === MEDIA_COMMAND.MUTE || command === MEDIA_COMMAND.UNMUTE) act('mute', command === MEDIA_COMMAND.MUTE);
            else if (command === MEDIA_COMMAND.VOLUME_UP || command === MEDIA_COMMAND.VOLUME_DOWN) act('volume', Math.max(0, Math.min(100, (state().volume ?? 50) + (command === MEDIA_COMMAND.VOLUME_UP ? 10 : -10))));
            else act('media', { command: Object.keys(MEDIA_COMMAND).find((k) => MEDIA_COMMAND[k] === command)?.toLowerCase() || 'play' });
          }
          if (m.bool(6) && m.string(7)) act('media', { command: 'url', url: m.string(7), announcement: m.bool(8) && m.bool(9) });
          setTimeout(changed, 300);
          break;
        }
        case MSG.SubscribeVoiceAssistantRequest: client.voice = m.bool(1) ? (m.uint(2) || 0) | 0x100 : 0; break;
        case MSG.VoiceAssistantResponse: client.run?.response(m.uint(1), m.bool(2)); break;
        case MSG.VoiceAssistantEventResponse: {
          const data = Object.fromEntries(m.all(2).map((entry) => { const d = decode(entry); return [d.string(1), d.string(2)]; }));
          client.run?.event(m.uint(1), data);
          break;
        }
        case MSG.VoiceAssistantAnnounceRequest: {
          Promise.resolve(act('announce', { url: m.string(1), text: m.string(2), preannounce: m.string(3), conversation: m.bool(4) }))
            .then((ok) => client.send(MSG.VoiceAssistantAnnounceFinished, encode([[1, 'bool', ok !== false]])))
            .catch(() => client.send(MSG.VoiceAssistantAnnounceFinished, encode([[1, 'bool', false]])));
          break;
        }
        case MSG.VoiceAssistantTimerEventResponse:
          act('timer', { event: ['started', 'updated', 'cancelled', 'finished'][m.uint(1)] || 'updated', id: m.string(2), name: m.string(3), total: m.uint(4), left: m.uint(5), active: m.bool(6) });
          break;
        case MSG.VoiceAssistantConfigurationRequest: {
          const word = encode([[1, 'string', 'stop'], [2, 'string', 'Stop'], [3, 'string', 'en']]);
          client.send(MSG.VoiceAssistantConfigurationResponse, encode([[1, 'message', word], [3, 'uint', 1]]));
          break;
        }
        case MSG.SubscribeLogsRequest: case MSG.SubscribeHomeassistantServicesRequest: case MSG.SubscribeHomeAssistantStatesRequest:
        case MSG.GetTimeResponse: case MSG.VoiceAssistantSetConfiguration: break;
        // Home Assistant's Bluetooth: it asks for raw advertisements (flag 1), which the Spot's launcher scans for only
        // while someone listens (BleProxy.java, server.mjs /api/bluetooth/heard), and borrows connections (below).
        case MSG.SubscribeBluetoothLEAdvertisementsRequest:
          client.bluetooth = c.bluetooth && (m.uint(1) & 1) === 1;
          if (c.bluetooth && !client.bluetooth) log('ESPHome · Home Assistant asked for Bluetooth in the old form; update Home Assistant');
          else if (client.bluetooth) log(`ESPHome · ${client.name || 'Home Assistant'} listens to Bluetooth through this speaker`);
          break;
        case MSG.UnsubscribeBluetoothLEAdvertisementsRequest: client.bluetooth = false; break;
        case MSG.SubscribeBluetoothConnectionsFreeRequest: client.slots = true; client.send(MSG.BluetoothConnectionsFreeResponse, freeMessage(c)); break;
        case MSG.BluetoothDeviceRequest: deviceRequest(client, c, m.uint(1), m.uint(2)); break;
        case MSG.BluetoothGATTGetServicesRequest: sendServices(client, m.uint(1)); break;
        case MSG.BluetoothGATTReadRequest: toDevice(client, m.uint(1), m.uint(2), { op: 'read' }); break;
        case MSG.BluetoothGATTReadDescriptorRequest: toDevice(client, m.uint(1), m.uint(2), { op: 'readDescriptor' }); break;
        case MSG.BluetoothGATTWriteRequest: toDevice(client, m.uint(1), m.uint(2), { op: 'write', response: m.bool(3), data: m.bytes(4).toString('base64') }); break;
        case MSG.BluetoothGATTWriteDescriptorRequest: toDevice(client, m.uint(1), m.uint(2), { op: 'writeDescriptor', data: m.bytes(3).toString('base64') }); break;
        case MSG.BluetoothGATTNotifyRequest: toDevice(client, m.uint(1), m.uint(2), { op: 'notify', enable: m.bool(3) }); break;
        default: log(`ESPHome · not handled: ${NAME[type] || type}`);
      }
    }
  }
  // ----- Bluetooth connections -----
  const lending = (c) => Boolean(c.bluetooth && c.connections);
  function features(c) {
    if (!c.bluetooth) return 0;
    return BLUETOOTH.PASSIVE_SCAN | BLUETOOTH.RAW_ADVERTISEMENTS
      | (lending(c) ? BLUETOOTH.ACTIVE_CONNECTIONS | BLUETOOTH.REMOTE_CACHING | BLUETOOTH.PAIRING | BLUETOOTH.CACHE_CLEARING : 0);
  }
  function freeMessage(c = config()) {
    const limit = lending(c) ? BLUETOOTH_LIMIT : 0;
    return encode([[1, 'uint', Math.max(0, limit - links.size)], [2, 'uint', limit], ...[...links.keys()].map((a) => [3, 'uint', a])]);
  }
  function slotsChanged() { const payload = freeMessage(); for (const client of clients) if (client.slots) client.send(MSG.BluetoothConnectionsFreeResponse, payload); }
  const linkState = (client, address, connected, mtu = 0, error = 0) =>
    client.send(MSG.BluetoothDeviceConnectionResponse, encode([[1, 'uint', address], [2, 'bool', connected], [3, 'uint', mtu], [4, 'int', error]]));
  const gattError = (client, address, handle, error) =>
    client.send(MSG.BluetoothGATTErrorResponse, encode([[1, 'uint', address], [2, 'uint', handle], [3, 'int', error]]));
  function deviceRequest(client, c, address, kind) {
    const mac = macOf(address), link = links.get(address);
    if (kind === DEVICE_REQUEST.CONNECT || kind === DEVICE_REQUEST.CONNECT_V3_WITH_CACHE || kind === DEVICE_REQUEST.CONNECT_V3_WITHOUT_CACHE) {
      if (!lending(c)) return linkState(client, address, false, 0, GATT_ERROR.NO_RESOURCES);
      if (link) { link.client = client; if (link.connected) linkState(client, address, true, link.mtu); return; }
      if (links.size >= BLUETOOTH_LIMIT) return linkState(client, address, false, 0, GATT_ERROR.NO_RESOURCES);
      links.set(address, { client, connected: false, mtu: 0, services: [] });
      slotsChanged();
      log(`ESPHome · ${client.name || 'Home Assistant'} connects to a Bluetooth device through this speaker`);
      return gatt({ op: 'connect', address: mac });
    }
    if (kind === DEVICE_REQUEST.DISCONNECT) {
      if (!link) return linkState(client, address, false);
      return gatt({ op: 'disconnect', address: mac });
    }
    if (!lending(c)) {
      const type = kind === DEVICE_REQUEST.PAIR ? MSG.BluetoothDevicePairingResponse : kind === DEVICE_REQUEST.UNPAIR ? MSG.BluetoothDeviceUnpairingResponse : MSG.BluetoothDeviceClearCacheResponse;
      return client.send(type, encode([[1, 'uint', address], [2, 'bool', false], [3, 'int', GATT_ERROR.NO_RESOURCES]]));
    }
    if (kind === DEVICE_REQUEST.PAIR) return gatt({ op: 'pair', address: mac });
    if (kind === DEVICE_REQUEST.UNPAIR) return gatt({ op: 'unpair', address: mac });
    if (kind === DEVICE_REQUEST.CLEAR_CACHE) return gatt({ op: 'clearCache', address: mac });
    log(`ESPHome · unknown Bluetooth device request ${kind}`);
  }
  function sendServices(client, address) {
    const link = links.get(address);
    if (!link?.connected) return gattError(client, address, 0, GATT_ERROR.NOT_CONNECTED);
    const uuid = (u) => uuidHalves(u).map((half) => [1, 'uint', half]);
    // One service to a message, as ESPHome sends them, then "done".
    for (const service of link.services) {
      const characteristics = service.characteristics.map((ch) => [3, 'message', encode([...uuid(ch.uuid), [2, 'uint', ch.handle], [3, 'uint', ch.properties],
        ...ch.descriptors.map((d) => [4, 'message', encode([...uuid(d.uuid), [2, 'uint', d.handle]])])])]);
      client.send(MSG.BluetoothGATTGetServicesResponse, encode([[1, 'uint', address], [2, 'message', encode([...uuid(service.uuid), [2, 'uint', service.handle], ...characteristics])]]));
    }
    client.send(MSG.BluetoothGATTGetServicesDoneResponse, encode([[1, 'uint', address]]));
  }
  function toDevice(client, address, handle, command) {
    const link = links.get(address);
    if (!link?.connected) return gattError(client, address, handle, GATT_ERROR.NOT_CONNECTED);
    link.client = client;
    gatt({ ...command, address: macOf(address), handle });
  }
  // Home Assistant gone: its connections are let go (ESPHome does the same).
  function dropLinks(client) {
    for (const [address, link] of links) if (link.client === client) gatt({ op: 'disconnect', address: macOf(address) });
  }
  function servicesFrom(list) {
    const handle = (n) => Math.max(0, Math.min(0xffff, Math.round(Number(n) || 0)));
    const clean = (u) => { uuidHalves(u); return String(u); };
    return (Array.isArray(list) ? list : []).slice(0, 64).map((s) => ({ uuid: clean(s.uuid), handle: handle(s.handle),
      characteristics: (Array.isArray(s.characteristics) ? s.characteristics : []).slice(0, 128).map((ch) => ({ uuid: clean(ch.uuid), handle: handle(ch.handle),
        properties: handle(ch.properties) & 0xff, descriptors: (Array.isArray(ch.descriptors) ? ch.descriptors : []).slice(0, 16).map((d) => ({ uuid: clean(d.uuid), handle: handle(d.handle) })) })) }));
  }
  /**
   * What the launcher reports about a connection: { type, address ("AA:BB:..."), ... }:
   *   connection { connected, mtu, error, services: [{ uuid, handle, characteristics: [{ uuid, handle, properties, descriptors: [{ uuid, handle }] }] }] }
   *   read { handle, data (base64) }, write { handle }, notifyDone { handle }, notify { handle, data }, error { handle, error }
   *   pair { paired, error }, unpair { success, error }, clearCache { success, error }
   */
  function gattEvent(event) {
    const address = addressOf(event?.address), link = links.get(address);
    if (!Number.isFinite(address) || address <= 0 || address >= 2 ** 48) return;
    const owner = link && clients.has(link.client) ? link.client : null; // only the Home Assistant that asked hears of it
    const data = () => Buffer.from(String(event.data || ''), 'base64');
    const handle = Math.max(0, Math.min(0xffff, Math.round(Number(event.handle) || 0)));
    const error = Math.round(Number(event.error) || 0);
    switch (event.type) {
      case 'connection':
        if (event.connected === true) {
          if (!link) return gatt({ op: 'disconnect', address: macOf(address) }); // nobody asked for it any more
          link.connected = true; link.mtu = Math.max(23, Math.min(517, Math.round(Number(event.mtu) || 23)));
          try { link.services = servicesFrom(event.services); } catch (e) { log(`ESPHome · the device's services were not readable: ${e.message}`); link.services = []; }
          if (owner) linkState(owner, address, true, link.mtu);
        } else {
          if (link) { links.delete(address); slotsChanged(); }
          if (owner) linkState(owner, address, false, 0, error);
        }
        return;
      case 'read': return owner?.send(MSG.BluetoothGATTReadResponse, encode([[1, 'uint', address], [2, 'uint', handle], [3, 'bytes', data()]]));
      case 'write': return owner?.send(MSG.BluetoothGATTWriteResponse, encode([[1, 'uint', address], [2, 'uint', handle]]));
      case 'notifyDone': return owner?.send(MSG.BluetoothGATTNotifyResponse, encode([[1, 'uint', address], [2, 'uint', handle]]));
      case 'notify': return owner?.send(MSG.BluetoothGATTNotifyDataResponse, encode([[1, 'uint', address], [2, 'uint', handle], [3, 'bytes', data()]]));
      case 'error': return owner && gattError(owner, address, handle, error || GATT_ERROR.NOT_CONNECTED);
      case 'pair': return owner?.send(MSG.BluetoothDevicePairingResponse, encode([[1, 'uint', address], [2, 'bool', event.paired === true], [3, 'int', error]]));
      case 'unpair': return owner?.send(MSG.BluetoothDeviceUnpairingResponse, encode([[1, 'uint', address], [2, 'bool', event.success === true], [3, 'int', error]]));
      case 'clearCache': return owner?.send(MSG.BluetoothDeviceClearCacheResponse, encode([[1, 'uint', address], [2, 'bool', event.success === true], [3, 'int', error]]));
      default: log(`ESPHome · unknown Bluetooth event ${String(event.type).slice(0, 30)}`);
    }
  }
  // Every connection let go at once (the launcher gone, Bluetooth off, the proxy turned off): Home Assistant is told.
  function dropAll() {
    for (const [address, link] of links) {
      gatt({ op: 'disconnect', address: macOf(address) });
      if (link.client && clients.has(link.client)) linkState(link.client, address, false, 0, GATT_ERROR.NOT_CONNECTED);
    }
    if (links.size) { links.clear(); slotsChanged(); }
  }

  function sendStates(client, force = false) {
    for (const [type, payload] of stateMessages()) {
      const id = payload.toString('base64'), key = `${type}:${payload.subarray(0, 6).toString('hex')}`;
      if (!force && client.last.get(key) === id) continue;
      client.last.set(key, id); client.send(type, payload);
    }
  }
  function changed() { for (const client of clients) if (client.subscribed) sendStates(client); }

  /**
   * One turn of Home Assistant's Assist through this device, as an ESPHome voice satellite does it: pcm (16 kHz mono
   * 16-bit, what was said after the wake word) is streamed to Home Assistant, over UDP to the port it gives (Home
   * Assistant before 2024.10) or in the connection itself; then silence, until Home Assistant hears the end. Resolves
   * { heard, reply, url, conversationId } (url: Home Assistant's spoken reply); onEvent(name, data) follows along.
   */
  function assist({ pcm, wakeWord = '', conversationId = '', signal, onEvent = () => {} }) {
    const client = [...clients].find((c) => c.voice);
    if (!client) return Promise.reject(new Error('Home Assistant is not connected to this speaker as a voice assistant.'));
    if (client.run) return Promise.reject(new Error('Home Assistant is already listening.'));
    return new Promise((resolve, reject) => {
      const run = { heard: '', reply: '', url: '', conversationId: '', done: false, streaming: false, stop: false };
      let udp = null;
      const finish = (error) => {
        if (run.done) return;
        run.done = true; run.stop = true; client.run = null; clearTimeout(timer);
        try { udp?.close(); } catch {}
        if (error) reject(error); else resolve({ heard: run.heard, reply: run.reply, url: run.url, conversationId: run.conversationId });
      };
      const timer = setTimeout(() => finish(new Error('Home Assistant did not answer in time.')), 60_000);
      signal?.addEventListener('abort', () => { client.send(MSG.VoiceAssistantRequest, encode([[1, 'bool', false]])); finish(new Error('Turn cancelled.')); }, { once: true });
      // The recording at four times its speed (32 ms pieces every 8 ms), then up to 3 s of silence for Home Assistant
      // to hear the end of it.
      async function stream(port) {
        const piece = 1024, silence = Buffer.alloc(piece);
        const send = port
          ? (chunk) => udp.send(chunk, port, client.socket.remoteAddress.replace(/^::ffff:/, ''))
          : (chunk) => client.send(MSG.VoiceAssistantAudio, encode([[1, 'bytes', chunk]]));
        if (port) udp = dgram.createSocket(client.socket.remoteFamily === 'IPv6' && !client.socket.remoteAddress.startsWith('::ffff:') ? 'udp6' : 'udp4');
        const pieces = Math.ceil(pcm.length / piece) + 94;
        for (let i = 0; i < pieces && !run.stop; i++) {
          send(i * piece < pcm.length ? pcm.subarray(i * piece, (i + 1) * piece) : silence);
          await new Promise((r) => setTimeout(r, 8));
        }
        if (!port && !run.done) client.send(MSG.VoiceAssistantAudio, encode([[2, 'bool', true]]));
      }
      run.response = (port, error) => {
        if (error) return finish(new Error('Home Assistant could not start listening.'));
        if (run.streaming) return;
        run.streaming = true; void stream(port).catch((e) => finish(e));
      };
      run.event = (type, data) => {
        const name = Object.keys(VOICE_EVENT).find((k) => VOICE_EVENT[k] === type)?.toLowerCase() || String(type);
        onEvent(name, data);
        if (type === VOICE_EVENT.STT_VAD_END || type === VOICE_EVENT.STT_END) run.stop = true;
        if (type === VOICE_EVENT.STT_END) run.heard = data.text || '';
        if (type === VOICE_EVENT.INTENT_END) run.conversationId = data.conversation_id || '';
        if (type === VOICE_EVENT.TTS_START) run.reply = data.text || '';
        if (type === VOICE_EVENT.TTS_END) run.url = data.url || '';
        if (type === VOICE_EVENT.ERROR) finish(new Error(data.message || data.code || 'Home Assistant could not answer.'));
        if (type === VOICE_EVENT.RUN_END) finish();
      };
      run.finish = finish; client.run = run;
      client.send(MSG.VoiceAssistantRequest, encode([[1, 'bool', true], [2, 'string', conversationId], [3, 'uint', 1], [4, 'message', encode([[3, 'float', 1]])], [5, 'string', wakeWord]]));
    });
  }
  return {
    apply() {
      const c = config();
      const next = c.on ? JSON.stringify([c.key, c.name, port, host, features(c)]) : '';
      if (next === signature) return changed();
      signature = next;
      dropAll();
      for (const client of clients) try { client.socket.destroy(); } catch {}
      clients.clear();
      server?.close(); server = null;
      if (!next) return;
      server = createServer(connection);
      server.on('error', (error) => { log(`ESPHome · ${error.message}`); });
      server.listen(port, host);
    },
    changed,
    assist,
    /**
     * What the Spot heard over Bluetooth, to each Home Assistant listening: ads are { address (48-bit number), rssi,
     * type (0 public, 1 random), data (a Buffer, the advertisement and scan response, 62 bytes at most) }.
     */
    bluetooth(ads) {
      const listening = [...clients].filter((client) => client.bluetooth);
      if (!listening.length || !ads.length) return;
      for (let at = 0; at < ads.length; at += 16) {
        const payload = encode(ads.slice(at, at + 16).map((ad) => [1, 'message', encode([[1, 'uint', ad.address], [2, 'sint', ad.rssi], [3, 'uint', ad.type], [4, 'bytes', ad.data]])]));
        for (const client of listening) client.send(MSG.BluetoothLERawAdvertisementsResponse, payload);
      }
    },
    /** Whether a Home Assistant listens to Bluetooth through this speaker now: the launcher scans only then. */
    get bluetoothWanted() { return [...clients].some((client) => client.bluetooth); },
    gattEvent,
    dropAll,
    /** Connections lent now, and whether the launcher should take connection commands (lending, and Home Assistant here). */
    get linked() { return links.size; },
    get lendWanted() { return lending(config()) && ([...clients].some((client) => client.bluetooth) || links.size > 0); },
    /** Whether Home Assistant listens to this speaker as a voice assistant now. */
    get satellite() { return [...clients].some((c) => c.voice); },
    get connected() { return [...clients].map((client) => client.name); },
    stop() { signature = ''; dropAll(); for (const client of clients) try { client.socket.destroy(); } catch {} clients.clear(); server?.close(); server = null; },
  };
}
