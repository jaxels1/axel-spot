// Reads entries out of a zip file in the browser (a File or Blob), without loading the whole zip: the central
// directory at its end says where each entry is; stored entries are sliced, deflated ones go through the browser's
// own DecompressionStream. Zip64 is not needed for the files the flasher reads (all under 4 GB).

const u16 = (view, at) => view.getUint16(at, true), u32 = (view, at) => view.getUint32(at, true);
const decoder = new TextDecoder();

/** The entries of a zip: [{ name, method, compressedSize, size, offset, crc }], or throws when it is not a zip. */
export async function zipEntries(blob) {
  const tailSize = Math.min(blob.size, 65_557); // the end record (22 bytes) and a comment of up to 64 KB
  const tail = new DataView(await blob.slice(blob.size - tailSize).arrayBuffer());
  let end = -1;
  for (let at = tail.byteLength - 22; at >= 0; at--) if (u32(tail, at) === 0x06054b50) { end = at; break; }
  if (end < 0) throw new Error('not a zip file');
  const count = u16(tail, end + 10), dirSize = u32(tail, end + 12), dirOffset = u32(tail, end + 16);
  const dir = new DataView(await blob.slice(dirOffset, dirOffset + dirSize).arrayBuffer());
  const entries = [];
  for (let at = 0, i = 0; i < count; i++) {
    if (u32(dir, at) !== 0x02014b50) throw new Error('damaged zip directory');
    const nameLength = u16(dir, at + 28), extraLength = u16(dir, at + 30), commentLength = u16(dir, at + 32);
    entries.push({ name: decoder.decode(new Uint8Array(dir.buffer, dir.byteOffset + at + 46, nameLength)), method: u16(dir, at + 10),
      crc: u32(dir, at + 16), compressedSize: u32(dir, at + 20), size: u32(dir, at + 24), offset: u32(dir, at + 42) });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** One entry's bytes (Uint8Array). */
export async function zipRead(blob, entry) {
  const head = new DataView(await blob.slice(entry.offset, entry.offset + 30).arrayBuffer());
  if (u32(head, 0) !== 0x04034b50) throw new Error(`damaged zip entry ${entry.name}`);
  const start = entry.offset + 30 + u16(head, 26) + u16(head, 28);
  const packed = blob.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return new Uint8Array(await packed.arrayBuffer());
  if (entry.method !== 8) throw new Error(`${entry.name}: compression ${entry.method} is not supported`);
  const out = new Uint8Array(entry.size);
  let at = 0;
  const reader = packed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > out.length) throw new Error(`${entry.name} is larger than its zip says`);
    out.set(value, at); at += value.length;
  }
  if (at !== entry.size) throw new Error(`${entry.name} is shorter than its zip says`);
  return out;
}
