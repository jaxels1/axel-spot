// Doom's data, for the page's Doom (public/doom.mjs): the shareware episode (DOOM1.WAD v1.8, the first episode, which
// id Software made free to share), from id's own archive as mirrored by GWDG. It is not part of jaxels: the brain fetches
// it the first time Doom is asked for, checks it is exactly that file, and keeps it next to its other data.
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const URL = 'https://ftp.gwdg.de/pub/misc/ftp.idsoftware.com/idstuff/doom/doom-1.8.wad.gz';
const SHA256 = 'bb449c7480e9a02a62012d041406e8e43daa51caa0650646d1307d8650b8f837'; // of the WAD itself, 4196020 bytes
let fetching = null;

const sha = (data) => createHash('sha256').update(data).digest('hex');

/** The WAD, from disk, or fetched once and kept. */
export async function doomWad(dataDir, log = () => {}) {
  const file = join(dataDir, 'doom1.wad');
  try { const data = await fs.readFile(file); if (sha(data) === SHA256) return data; } catch {}
  fetching ??= (async () => {
    log('Doom · fetching the shareware episode (1.7 MB) the first time');
    const answer = await fetch(URL, { signal: AbortSignal.timeout(120_000) });
    if (!answer.ok) throw new Error(`the Doom archive answered ${answer.status}`);
    const data = gunzipSync(Buffer.from(await answer.arrayBuffer()));
    if (sha(data) !== SHA256) throw new Error('the Doom download was not the expected file');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(`${file}.part`, data); await fs.rename(`${file}.part`, file);
    return data;
  })().finally(() => { fetching = null; });
  return fetching;
}

export async function serveWad(dataDir, request, response, log) {
  try {
    const data = await doomWad(dataDir, log);
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': data.length, 'cache-control': 'no-store' });
    response.end(data);
  } catch (error) {
    log(`Doom · could not get the episode: ${error.message}`);
    response.writeHead(502, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: error.message }));
  }
}
