// Recognizes and checks the three files the flasher needs. Nothing is downloaded by the page itself: GitHub's file
// downloads refuse other web pages, so the user downloads them and drops them in; each is checked before use.
import { zipEntries, zipRead } from './zip.mjs';

// amonet-rook-v2.0.0.zip (the unlock thread on XDA): only its unlock image is used, checked byte for byte.
export const UNLOCK = { zip: 'amonet-rook-v2.0.0.zip', entry: 'amonet/bin/fastbrick.img', size: 114_294_816,
  sha256: 'ff94d44511a9ea51bb22cd3d13becd871f931c895f4f59492ba510710977314f' };
// LineageOS 18.1 for the Echo Spot, v0.3 (amazon-oss/releases): the SHA-256 its release publishes.
export const LINEAGE = { name: 'lineage-18.1-20251108-UNOFFICIAL-rook.zip', size: 474_757_106,
  sha256: '2755428c124df88ffd3bc6a9c36db16bbe3b7e639883fd1092dc839ac5ae9d13' };
// Firmware builds (fastboot lk_build_desc) the unlock is known to work on, and the factory 2017 one it fails on.
export const KNOWN_GOOD = { c1c79aa: 'Fire OS 5.5.6.9', beb022a: 'Fire OS 5.5.5.2', d9a2246: 'Fire OS 5.5.3.4' };
export const FACTORY = '9e8e596';
/** What is known about the unlock on this firmware: { name, status: 'confirmed' | 'fails' | 'unknown' }. */
export function firmware(lkBuildDesc = '') {
  const id = lkBuildDesc.trim().split(/[\s-]/)[0].slice(0, 7);
  if (KNOWN_GOOD[id]) return { id, name: KNOWN_GOOD[id], status: 'confirmed' };
  if (id === FACTORY) return { id, name: 'Factory firmware (2017)', status: 'fails' };
  return { id, name: id ? `Fire OS build ${id}` : 'Unknown firmware', status: 'unknown' };
}

export const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function sha256(data) {
  // crypto.subtle has no streaming digest; a File is read whole (the largest, LineageOS, is under 500 MB).
  const buffer = data instanceof Blob ? await data.arrayBuffer() : data;
  return hex(await crypto.subtle.digest('SHA-256', buffer));
}

/** What a dropped file is: { kind: 'unlock' | 'lineage' | 'axel', ... } or { kind: null, why }. Checks it fully.
 * releases: the Axel releases from GitHub's API (each asset carries its sha256 digest). */
export async function identify(file, { releases = null, progress = () => {} } = {}) {
  const name = file.name || '';
  if (name === LINEAGE.name || (file.size === LINEAGE.size && /lineage/i.test(name))) {
    if (file.size !== LINEAGE.size) return { kind: null, why: 'Wrong size. Download it again.' };
    progress('checking LineageOS');
    const sum = await sha256(file);
    return sum === LINEAGE.sha256 ? { kind: 'lineage', file } : { kind: null, why: 'Checksum mismatch. Download it again.' };
  }
  let entries;
  try { entries = await zipEntries(file); } catch { return { kind: null, why: `${name}: not an installer file.` }; }
  const image = entries.find((e) => e.name.endsWith(UNLOCK.entry));
  if (image) {
    if (image.size !== UNLOCK.size) return { kind: null, why: 'Wrong unlock image.' };
    progress('unpacking the unlock image');
    const bytes = await zipRead(file, image);
    const sum = await sha256(bytes);
    return sum === UNLOCK.sha256 ? { kind: 'unlock', image: bytes } : { kind: null, why: 'Wrong unlock image.' };
  }
  const apk = entries.find((e) => e.name === 'files/JaxelsSpot.apk');
  if (apk && entries.some((e) => e.name === 'META-INF/com/google/android/update-binary')) {
    // The version from the app inside it, not the file name (a browser renames a second download "...(1).zip").
    let version = '';
    try { const inner = new Blob([await zipRead(file, apk)]); const m = (await zipEntries(inner)).find((e) => e.name === 'AndroidManifest.xml'); if (m) version = manifestVersion(await zipRead(inner, m)); } catch { }
    version ||= name.match(/flash-(\d+\.\d+\.\d+)/)?.[1] || '';
    // Checked against GitHub's own checksum for the release it came from, when the page could read the releases.
    const list = releases || [];
    if (!list.length) return { kind: 'axel', file, version, checked: false };
    progress('checking the Axel zip');
    const sum = await sha256(file);
    const release = list.find((r) => r.assets?.some((a) => a.digest === `sha256:${sum}`));
    if (!release) return { kind: null, why: 'Not a published Axel release, or damaged. Download it again.' };
    return { kind: 'axel', file, version, checked: true, release: release.tag_name };
  }
  return { kind: null, why: `${name}: not an installer file.` };
}

/**
 * versionName from an APK's binary AndroidManifest.xml: the string pool's dotted version string (the manifest has
 * no other a.b.c string). Returns '' when there is none.
 */
export function manifestVersion(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 36 || v.getUint16(0, true) !== 0x0003 || v.getUint16(8, true) !== 0x0001) return '';
  const pool = 8, count = v.getUint32(pool + 8, true), flags = v.getUint32(pool + 16, true), start = pool + v.getUint32(pool + 20, true);
  const utf8 = (flags & 0x100) !== 0;
  for (let i = 0; i < count; i++) {
    let at = start + v.getUint32(pool + 28 + i * 4, true), text = '';
    if (utf8) {
      at += (bytes[at] & 0x80) ? 2 : 1; // length in characters
      let n = bytes[at]; if (n & 0x80) { n = ((n & 0x7f) << 8) | bytes[at + 1]; at += 2; } else at += 1;
      text = new TextDecoder().decode(bytes.subarray(at, at + n));
    } else {
      let n = v.getUint16(at, true); if (n & 0x8000) { n = ((n & 0x7fff) << 16) | v.getUint16(at + 2, true); at += 4; } else at += 2;
      text = new TextDecoder('utf-16le').decode(bytes.subarray(at, at + n * 2));
    }
    if (/^\d+\.\d+\.\d+$/.test(text)) return text;
  }
  return '';
}
