// adb, as TWRP speaks it over USB: a connection (CNXN), streams opened by name (OPEN shell:..., sync:), data both ways
// (WRTE, each answered by OKAY before the next), closed by CLSE. Enough for running TWRP's commands and copying the
// zips. TWRP's adb asks for no key; Android's does (AUTH), and the flasher then asks for TWRP instead.

const CNXN = 0x4e584e43, AUTH = 0x48545541, OPEN = 0x4e45504f, OKAY = 0x59414b4f, CLSE = 0x45534c43, WRTE = 0x45545257;
const VERSION = 0x01000001, OUR_MAX = 256 * 1024;
const text = new TextEncoder(), words = new TextDecoder();

function packet(command, arg0, arg1, payload = new Uint8Array(0)) {
  const head = new DataView(new ArrayBuffer(24));
  let sum = 0; for (const b of payload) sum = (sum + b) >>> 0; // only older devices check it
  [command, arg0, arg1, payload.length, sum, (command ^ 0xffffffff) >>> 0].forEach((v, i) => head.setUint32(i * 4, v >>> 0, true));
  return new Uint8Array(head.buffer);
}

export async function adbConnect(usb, { banner = 'host::\0', ms = 8000 } = {}) {
  const streams = new Map(); // our id → { remote, okay: waiter[], data: chunk handler, closed }
  let nextId = 1, maxData = 4096, failed = null, reading = null;
  const writeLock = { busy: Promise.resolve() };

  async function send(command, arg0, arg1, payload) {
    const turn = writeLock.busy.then(async () => {
      await usb.write(packet(command, arg0, arg1, payload));
      if (payload?.length) { await usb.write(payload); if (payload.length % usb.packetSize === 0) await usb.write(new Uint8Array(0)); }
    });
    writeLock.busy = turn.catch(() => {});
    return turn;
  }
  async function readExact(n, wait) {
    const out = new Uint8Array(n); let at = 0;
    while (at < n) { const part = await usb.read(n - at, wait, 'adb'); out.set(part.subarray(0, n - at), at); at += part.length; }
    return out;
  }
  async function readPacket(wait = 0) {
    const head = new DataView((await readExact(24, wait)).buffer);
    const [command, arg0, arg1, length] = [0, 4, 8, 12].map((at) => head.getUint32(at, true));
    if (((command ^ 0xffffffff) >>> 0) !== head.getUint32(20, true)) throw new Error('garbled adb packet');
    return { command, arg0, arg1, payload: length ? await readExact(length, wait || 30_000) : new Uint8Array(0) };
  }

  await send(CNXN, VERSION, OUR_MAX, text.encode(banner));
  for (;;) {
    const p = await readPacket(ms);
    if (p.command === AUTH) throw Object.assign(new Error('the Spot asks for permission (Android is running, not TWRP)'), { auth: true });
    if (p.command === CNXN) { maxData = Math.min(p.arg1 || 4096, OUR_MAX); break; }
  }

  // One reader for the connection: hands each packet to its stream.
  async function readLoop() {
    try {
      for (;;) {
        const p = await readPacket();
        const s = streams.get(p.arg1);
        if (!s) { if (p.command === WRTE) await send(CLSE, 0, p.arg0); continue; }
        if (p.command === OKAY) { s.remote = p.arg0; s.okay.shift()?.(); }
        else if (p.command === WRTE) { await send(OKAY, p.arg1, p.arg0); s.data(p.payload); }
        else if (p.command === CLSE) { s.closed = true; streams.delete(p.arg1); s.okay.splice(0).forEach((f) => f()); s.close(); }
      }
    } catch (error) { failed = error; for (const s of streams.values()) { s.closed = true; s.okay.splice(0).forEach((f) => f()); s.close(error); } streams.clear(); }
  }
  reading = readLoop();

  /** Opens a stream; returns { write(bytes), close(), done } with incoming data going to onData. */
  async function open(name, onData = () => {}) {
    if (failed) throw failed;
    const id = nextId++;
    let finish; const done = new Promise((resolve) => { finish = resolve; });
    const s = { remote: 0, okay: [], data: onData, closed: false, close: (error) => finish(error || null) };
    streams.set(id, s);
    const opened = new Promise((resolve) => s.okay.push(resolve));
    await send(OPEN, id, 0, text.encode(`${name}\0`));
    await opened;
    if (s.closed) throw failed || new Error(`the Spot refused ${name.split(':')[0]}`);
    return {
      done,
      async write(bytes) {
        for (let at = 0; at < bytes.length; at += maxData) {
          if (s.closed) throw failed || new Error('the stream closed');
          const acked = new Promise((resolve) => s.okay.push(resolve));
          await send(WRTE, id, s.remote, bytes.subarray(at, Math.min(at + maxData, bytes.length)));
          await acked;
        }
      },
      async close() { if (!s.closed) { s.closed = true; streams.delete(id); await send(CLSE, id, s.remote); finish(null); } },
    };
  }

  /** Runs a shell command; resolves { code, output }. onText gets the output as it comes. */
  async function shell(command, onText = () => {}) {
    const MARK = '\n__AXEL_EXIT=';
    let output = '';
    const stream = await open(`shell:(${command}) 2>&1; echo "${MARK.slice(1)}$?"`, (bytes) => { const piece = words.decode(bytes, { stream: true }); output += piece; onText(piece); });
    const error = await stream.done;
    if (error) throw error;
    const at = output.lastIndexOf(MARK.slice(1));
    if (at < 0) return { code: -1, output };
    return { code: Number(output.slice(at + MARK.length - 1).trim()), output: output.slice(0, at).replace(/\n$/, '') };
  }

  /** Copies a Blob to a path on the Spot (sync SEND); onProgress(0..1). */
  async function push(blob, path, onProgress = () => {}, mode = 0o100644) {
    let reply = new Uint8Array(0), answered;
    const answer = new Promise((resolve) => { answered = resolve; });
    const stream = await open('sync:', (bytes) => { const all = new Uint8Array(reply.length + bytes.length); all.set(reply); all.set(bytes, reply.length); reply = all; if (reply.length >= 8) answered(); });
    void stream.done.then(() => answered());
    const record = (id, length, body = new Uint8Array(0)) => { const r = new Uint8Array(8 + body.length); r.set(text.encode(id)); new DataView(r.buffer).setUint32(4, length, true); r.set(body, 8); return r; };
    const target = text.encode(`${path},${mode}`);
    await stream.write(record('SEND', target.length, target));
    const PIECE = 64 * 1024, READ = 1 << 20;
    for (let at = 0; at < blob.size; at += READ) {
      const part = new Uint8Array(await blob.slice(at, Math.min(at + READ, blob.size)).arrayBuffer());
      const records = [];
      for (let p = 0; p < part.length; p += PIECE) records.push(record('DATA', Math.min(PIECE, part.length - p), part.subarray(p, p + PIECE)));
      const joined = new Uint8Array(records.reduce((n, r) => n + r.length, 0)); let o = 0; for (const r of records) { joined.set(r, o); o += r.length; }
      await stream.write(joined);
      onProgress(Math.min(at + READ, blob.size) / blob.size);
    }
    await stream.write(record('DONE', Math.floor(Date.now() / 1000)));
    await answer;
    const id = words.decode(reply.subarray(0, 4));
    await stream.write(record('QUIT', 0)).catch(() => {});
    await stream.close().catch(() => {});
    if (id !== 'OKAY') throw new Error(`the Spot did not keep ${path}: ${words.decode(reply.subarray(8))}`);
  }

  return { shell, push, open, get maxData() { return maxData; }, get failed() { return failed; }, reading };
}
