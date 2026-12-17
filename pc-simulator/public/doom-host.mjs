// Runs doom.wasm (jaxels-spot/tools/build_doom.py): the little of WASI it asks for, as a file system in memory that
// holds the WAD and keeps what the game writes (its settings) until the page closes, and its own imports
// (doomgeneric_axel.c). No screen, keys or speakers here: doom.mjs hands those in, and checks run it under Node.
const OK = 0, BADF = 8, EXIST = 20, INVAL = 28, ISDIR = 31, NOENT = 44, NOTDIR = 54;
const ROOT = 3; // the one folder handed to the game, "/"

export class DoomExit extends Error {
  constructor(code) { super(`Doom quit (${code})`); this.code = code; }
}

/**
 * @param {object} o
 * @param {WebAssembly.Module} o.module doom.wasm, compiled
 * @param {Uint8Array} o.wad the IWAD, served to the game as /doom1.wad
 * @param {(pixels: Uint32Array, width: number, height: number) => void} o.draw a frame, 0xXXRRGGBB per pixel
 * @param {() => number} o.ticks milliseconds since some start
 * @param {() => number} o.key the next key change (pressed << 8 | key) or -1
 * @param {(line: string) => void} [o.print] what the game prints, a line at a time
 * @param {object} [o.sound] { start(channel, lump: Uint8Array, volume, separation), params(channel, volume, separation), stop(channel), playing(channel) }
 */
export async function createDoomHost({ module, wad, draw, ticks, key, print = () => {}, sound = {} }) {
  const files = new Map([['doom1.wad', wad]]), folders = new Set(['']);
  const open = new Map(); // fd → { path, at } or { folder }
  let nextFd = ROOT + 1, memory = null, line = '';
  const bytes = () => new Uint8Array(memory.buffer), view = () => new DataView(memory.buffer);
  const pathAt = (ptr, len) => new TextDecoder().decode(bytes().subarray(ptr, ptr + len)).replace(/^(\.?\/)+/, '').replace(/\/+$/, '');
  const iovs = (ptr, count) => Array.from({ length: count }, (_, i) => [view().getUint32(ptr + i * 8, true), view().getUint32(ptr + i * 8 + 4, true)]);
  const lumps = new Map(); // a sound's lump, by where it sits in the game's memory: copied once

  const wasi = {
    fd_prestat_get(fd, out) {
      if (fd !== ROOT) return BADF;
      view().setUint8(out, 0); view().setUint32(out + 4, 1, true); return OK;
    },
    fd_prestat_dir_name(fd, out, len) { if (fd !== ROOT) return BADF; if (len) bytes()[out] = 47; return OK; },
    fd_fdstat_get(fd, out) {
      const entry = open.get(fd), type = fd <= 2 ? 2 : fd === ROOT || entry?.folder !== undefined ? 3 : entry ? 4 : 0;
      if (!type) return BADF;
      const v = view(); v.setUint8(out, type); v.setUint16(out + 2, 0, true);
      v.setBigUint64(out + 8, 0xffffffffffffffffn, true); v.setBigUint64(out + 16, 0xffffffffffffffffn, true); return OK;
    },
    fd_fdstat_set_flags: () => OK,
    path_open(dirFd, _lookup, ptr, len, oflags, _rights, _inherit, _fdflags, out) {
      if (dirFd !== ROOT && open.get(dirFd)?.folder === undefined) return BADF;
      const base = dirFd === ROOT ? '' : open.get(dirFd).folder, path = [base, pathAt(ptr, len)].filter(Boolean).join('/');
      if (folders.has(path)) {
        if (oflags & 8) return ISDIR;
        open.set(nextFd, { folder: path });
      } else {
        if (oflags & 2) return NOTDIR;
        if (!files.has(path)) { if (!(oflags & 1)) return NOENT; files.set(path, new Uint8Array(0)); }
        else if (oflags & 4) return EXIST;
        if (oflags & 8) files.set(path, new Uint8Array(0));
        open.set(nextFd, { path, at: 0 });
      }
      view().setUint32(out, nextFd++, true); return OK;
    },
    fd_read(fd, ptr, count, out) {
      const entry = open.get(fd);
      if (fd === 0) { view().setUint32(out, 0, true); return OK; }
      if (!entry?.path) return BADF;
      const data = files.get(entry.path); let read = 0;
      for (const [to, len] of iovs(ptr, count)) {
        const part = data.subarray(entry.at, entry.at + len);
        bytes().set(part, to); entry.at += part.length; read += part.length;
        if (part.length < len) break;
      }
      view().setUint32(out, read, true); return OK;
    },
    fd_write(fd, ptr, count, out) {
      let written = 0;
      for (const [from, len] of iovs(ptr, count)) {
        const part = bytes().slice(from, from + len); written += len;
        if (fd === 1 || fd === 2) {
          line += new TextDecoder().decode(part);
          for (let n; (n = line.indexOf('\n')) >= 0; line = line.slice(n + 1)) print(line.slice(0, n));
          continue;
        }
        const entry = open.get(fd);
        if (!entry?.path) return BADF;
        let data = files.get(entry.path);
        if (entry.at + len > data.length) { const bigger = new Uint8Array(entry.at + len); bigger.set(data); data = bigger; files.set(entry.path, data); }
        data.set(part, entry.at); entry.at += len;
      }
      view().setUint32(out, written, true); return OK;
    },
    fd_seek(fd, offset, whence, out) {
      const entry = open.get(fd);
      if (!entry?.path) return BADF;
      const at = [0, entry.at, files.get(entry.path).length][whence] + Number(offset);
      if (at < 0 || whence > 2) return INVAL;
      entry.at = at; view().setBigUint64(out, BigInt(at), true); return OK;
    },
    fd_close(fd) { return open.delete(fd) ? OK : BADF; },
    path_create_directory(dirFd, ptr, len) {
      const path = pathAt(ptr, len);
      if (folders.has(path) || files.has(path)) return EXIST;
      folders.add(path); return OK;
    },
    path_remove_directory(dirFd, ptr, len) { return folders.delete(pathAt(ptr, len)) ? OK : NOENT; },
    path_unlink_file(dirFd, ptr, len) { return files.delete(pathAt(ptr, len)) ? OK : NOENT; },
    path_rename(fromFd, fromPtr, fromLen, toFd, toPtr, toLen) {
      const from = pathAt(fromPtr, fromLen), to = pathAt(toPtr, toLen);
      if (!files.has(from)) return NOENT;
      files.set(to, files.get(from)); files.delete(from); return OK;
    },
    proc_exit(code) { throw new DoomExit(code); },
  };

  const axel = {
    draw(ptr, width, height) { draw(new Uint32Array(memory.buffer, ptr, width * height), width, height); },
    ticks: () => Math.floor(ticks()) >>> 0,
    key,
    sound(channel, ptr, length, volume, separation) {
      let lump = lumps.get(ptr);
      if (!lump || lump.length !== length) { lump = bytes().slice(ptr, ptr + length); lumps.set(ptr, lump); }
      sound.start?.(channel, lump, volume, separation, ptr);
    },
    sound_params: (channel, volume, separation) => sound.params?.(channel, volume, separation),
    sound_stop: (channel) => sound.stop?.(channel),
    sound_playing: (channel) => (sound.playing?.(channel) ? 1 : 0),
  };

  const instance = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi, axel });
  memory = instance.exports.memory;
  instance.exports._initialize();
  const run = (fn) => { try { fn(); } finally { if (line) { print(line); line = ''; } } };
  return {
    start: () => run(() => instance.exports.start()),
    tick: () => run(() => instance.exports.tick()),
    turn: (dx) => instance.exports.turn(dx | 0),
    files,
  };
}
