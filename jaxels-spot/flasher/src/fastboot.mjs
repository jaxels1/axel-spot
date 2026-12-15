// Fastboot, the Spot's bootloader protocol: text commands, answers INFO (more to come), OKAY, FAIL and DATA (send this
// many bytes). Used for reading the Spot's details and for amonet's unlock, exactly as amonet's own script sends it.
import { Timeout } from './usb.mjs';

const text = new TextEncoder(), words = new TextDecoder();
const CHUNK = 1 << 20;
const BLOCK_SIZE = 4096, RESPARSE_LIMIT = 0x40000000;
const SPARSE_MAGIC = 0xed26ff3a, SPARSE_HDR = 28, CHUNK_HDR = 12;
const CHUNK_RAW = 0xcac1, CHUNK_FILL = 0xcac2, CHUNK_DONT_CARE = 0xcac3;

function parseUint(s) {
  const t = s.trim();
  if (!/^(?:0[xX][0-9a-fA-F]+|\d+)$/.test(t)) return 0;
  const n = Number(t);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

// Scans a raw image in 4 KB blocks the way libsparse's sparse_file_read_normal does.
function toSparseBlocks(image) {
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  const wordView = image.byteOffset % 4 === 0 ? new Uint32Array(image.buffer, image.byteOffset, Math.floor(image.length / 4)) : null;
  const blocks = [];
  for (let offset = 0, block = 0; offset < image.length; offset += BLOCK_SIZE, block++) {
    const toRead = Math.min(BLOCK_SIZE, image.length - offset);
    let uniform = toRead === BLOCK_SIZE;
    if (uniform) {
      if (wordView) {
        const base = offset >>> 2, first = wordView[base];
        for (let i = 1; i < 1024; i++) if (wordView[base + i] !== first) { uniform = false; break; }
      } else {
        const first = view.getUint32(offset, true);
        for (let i = 4; i < BLOCK_SIZE; i += 4) if (view.getUint32(offset + i, true) !== first) { uniform = false; break; }
      }
    }
    const prev = blocks[blocks.length - 1];
    if (uniform) {
      const val = view.getUint32(offset, true);
      if (prev && prev.type === 'fill' && prev.val === val && prev.block + prev.len / BLOCK_SIZE === block) prev.len += BLOCK_SIZE;
      else blocks.push({ type: 'fill', block, len: BLOCK_SIZE, val });
    } else if (prev && prev.type === 'raw' && prev.block + Math.floor(prev.len / BLOCK_SIZE) === block && prev.offset + prev.len === offset) {
      prev.len += toRead;
    } else {
      blocks.push({ type: 'raw', block, offset, len: toRead });
    }
  }
  return blocks;
}

function writeChunkHdr(view, at, type, blocks, totalSz) {
  view.setUint16(at, type, true);
  view.setUint16(at + 2, 0, true);
  view.setUint32(at + 4, blocks, true);
  view.setUint32(at + 8, totalSz, true);
}

function buildSparsePiece(image, blocks, totalBlocks) {
  let size = SPARSE_HDR, chunks = 0, lastBlock = 0;
  for (const b of blocks) {
    if (b.block > lastBlock) { chunks++; size += CHUNK_HDR; }
    const nBlocks = Math.ceil(b.len / BLOCK_SIZE);
    chunks++;
    size += CHUNK_HDR + (b.type === 'fill' ? 4 : nBlocks * BLOCK_SIZE);
    lastBlock = b.block + nBlocks;
  }
  if (lastBlock < totalBlocks) { chunks++; size += CHUNK_HDR; }

  const out = new Uint8Array(size), view = new DataView(out.buffer);
  view.setUint32(0, SPARSE_MAGIC, true);
  view.setUint16(4, 1, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, SPARSE_HDR, true);
  view.setUint16(10, CHUNK_HDR, true);
  view.setUint32(12, BLOCK_SIZE, true);
  view.setUint32(16, totalBlocks, true);
  view.setUint32(20, chunks, true);
  view.setUint32(24, 0, true);

  let at = SPARSE_HDR;
  lastBlock = 0;
  for (const b of blocks) {
    if (b.block > lastBlock) {
      writeChunkHdr(view, at, CHUNK_DONT_CARE, b.block - lastBlock, CHUNK_HDR);
      at += CHUNK_HDR;
    }
    const nBlocks = Math.ceil(b.len / BLOCK_SIZE);
    if (b.type === 'fill') {
      writeChunkHdr(view, at, CHUNK_FILL, nBlocks, CHUNK_HDR + 4);
      view.setUint32(at + CHUNK_HDR, b.val, true);
      at += CHUNK_HDR + 4;
    } else {
      const padded = nBlocks * BLOCK_SIZE;
      writeChunkHdr(view, at, CHUNK_RAW, nBlocks, CHUNK_HDR + padded);
      out.set(image.subarray(b.offset, b.offset + b.len), at + CHUNK_HDR);
      at += CHUNK_HDR + padded;
    }
    lastBlock = b.block + nBlocks;
  }
  if (lastBlock < totalBlocks) writeChunkHdr(view, at, CHUNK_DONT_CARE, totalBlocks - lastBlock, CHUNK_HDR);
  return out;
}

// Converts a raw image to Android sparse format and splits it under maxSize (libsparse's sparse_file_resparse).
function resparse(image, maxSize) {
  const totalBlocks = Math.ceil(image.length / BLOCK_SIZE);
  const avail = maxSize - (SPARSE_HDR + 2 * CHUNK_HDR + 4);
  if (avail < CHUNK_HDR + BLOCK_SIZE) throw new Error('Spot max-download-size is too small.');
  const queue = toSparseBlocks(image), pieces = [];
  while (queue.length) {
    const taken = [];
    let lastBlock = 0, fileLen = 0;
    while (queue.length) {
      const b = queue[0], gap = b.block > lastBlock ? CHUNK_HDR : 0;
      const nBlocks = Math.ceil(b.len / BLOCK_SIZE);
      const count = gap + CHUNK_HDR + (b.type === 'fill' ? 4 : nBlocks * BLOCK_SIZE);
      if (fileLen + count > avail) {
        const used = fileLen + gap + CHUNK_HDR;
        const maxChunk = Math.floor((avail - used) / BLOCK_SIZE) * BLOCK_SIZE;
        if ((!taken.length || avail - used > Math.floor(avail / 8)) && b.type === 'raw' && maxChunk >= BLOCK_SIZE && maxChunk < b.len) {
          taken.push({ type: 'raw', block: b.block, offset: b.offset, len: maxChunk });
          queue[0] = { type: 'raw', block: b.block + maxChunk / BLOCK_SIZE, offset: b.offset + maxChunk, len: b.len - maxChunk };
        }
        break;
      }
      queue.shift();
      taken.push(b);
      fileLen += count;
      lastBlock = b.block + nBlocks;
    }
    if (!taken.length) throw new Error('Spot max-download-size is too small.');
    pieces.push(buildSparsePiece(image, taken, totalBlocks));
  }
  return pieces;
}

export function fastboot(usb) {
  /** Sends a command; resolves { ok, text, info: [lines] } at OKAY or FAIL. ms: how long to wait for each answer. */
  async function command(line, ms = 10_000, onInfo = () => {}) {
    await usb.write(text.encode(line));
    return answer(line, ms, onInfo);
  }
  async function answer(line, ms, onInfo) {
    const info = [];
    for (;;) {
      const reply = words.decode(await usb.read(256, ms, line));
      const kind = reply.slice(0, 4), rest = reply.slice(4);
      if (kind === 'INFO' || kind === 'TEXT') { info.push(rest); onInfo(rest); continue; }
      if (kind === 'OKAY') return { ok: true, text: rest, info };
      if (kind === 'FAIL') return { ok: false, text: rest, info };
      if (kind === 'DATA') return { ok: true, data: parseInt(rest, 16), info };
      throw new Error(`unexpected fastboot answer "${reply.slice(0, 40)}"`);
    }
  }
  async function getvar(name) { const r = await command(`getvar:${name}`, 6000); return r.ok ? r.text.trim() : ''; }
  /** Sends bytes for a following flash command (download:<size hex>), in 1 MB pieces. */
  async function download(bytes, onProgress = () => {}) {
    const asked = await command(`download:${bytes.length.toString(16).padStart(8, '0')}`);
    if (!asked.ok || asked.data !== bytes.length) throw new Error(`Spot refused the download: ${asked.text || asked.data}`);
    for (let at = 0; at < bytes.length; at += CHUNK) { await usb.write(bytes.subarray(at, Math.min(at + CHUNK, bytes.length))); onProgress(Math.min(at + CHUNK, bytes.length) / bytes.length); }
    if (bytes.length % usb.packetSize === 0) await usb.write(new Uint8Array(0));
    const done = await answer('download', 30_000, () => {});
    if (!done.ok) throw new Error(`the Spot did not take the data: ${done.text}`);
  }
  return { command, getvar, download, answer };
}

/**
 * amonet's unlock (fastbrick.ps1's Flash-Payload): send the image and "flash:brick" until the Spot stops answering
 * (the exploit has taken over: success). It answering with eMMC-RO (worn-out storage) or Device mismatch stops it.
 * Before that, fastboot asks what the real fastboot tool asks, in the same order. Returns { attempts }.
 */
export async function unlock(fb, image, { onStatus = () => {}, waitMs = 8000, pauseMs = 2000, maxAttempts = 30 } = {}) {
  let cached = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    onStatus({ attempt, phase: 'sending' });
    let reply, said = '';
    try {
      await fb.getvar('has-slot:brick');
      const maxDownload = parseUint(await fb.getvar('max-download-size'));
      await fb.getvar('is-logical:brick');
      const limit = maxDownload > 0 && image.length > maxDownload ? Math.min(maxDownload, RESPARSE_LIMIT) : 0;
      const pieces = limit ? (cached?.limit === limit ? cached.pieces : (cached = { limit, pieces: resparse(image, limit) }).pieces) : [image];
      const total = pieces.reduce((n, p) => n + p.length, 0);
      let sent = 0;
      for (const piece of pieces) {
        await fb.download(piece, (part) => onStatus({ attempt, phase: 'sending', part: (sent + part * piece.length) / total }));
        sent += piece.length;
        onStatus({ attempt, phase: 'flashing' });
        reply = await fb.command('flash:brick', waitMs);
        said = [reply.text, ...reply.info].join(' ');
        if (/eMMC-RO/.test(said)) {
          const boots = said.match(/boots=(\d+)/)?.[1];
          throw Object.assign(new Error(`Storage is worn out and read-only${boots ? ` (after ${boots} boots)` : ''}. This Spot can't be unlocked. Nothing was changed.`), { fatal: true });
        }
        if (/Device mismatch/.test(said)) throw Object.assign(new Error('Unlock image does not fit this device. Nothing was changed.'), { fatal: true });
        if (!reply.ok) break;
      }
    } catch (error) {
      if (error instanceof Timeout || /disconnected|NotFoundError|transfer error|device unavailable|No device selected/i.test(error.message)) return { attempts: attempt };
      throw error;
    }
    onStatus({ attempt, phase: 'again', said });
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  throw new Error(`Unlock didn't finish after ${maxAttempts} tries. Unplug the Spot and start again.`);
}
