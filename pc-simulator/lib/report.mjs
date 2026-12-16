// A problem report for testers (Settings, Report a problem): what this Spot runs, how it last started, which features
// are on, the last "Test everything" and recent errors. Nothing is sent anywhere: the settings page shows the text,
// the tester reads it and pastes it into a GitHub issue. Addresses, links, keys and the names the owner typed into
// settings (places, contacts, servers, lists) are blanked out first.
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { release, uptime } from 'node:os';
import { resolve } from 'node:path';

const KEEP = 40; // recent problems kept
const DAY = 86_400_000;

/** Blanks out what could say who or where someone is. names: strings from the owner's settings. */
export function scrub(text, names = []) {
  let out = String(text ?? '');
  for (const name of [...new Set(names)].filter((n) => typeof n === 'string' && n.trim().length >= 3).sort((a, b) => b.length - a.length)) {
    out = out.split(name.trim()).join('<setting>');
  }
  return out
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)\]]+/gi, '<link>')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, '<device>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<address>')
    .replace(/(?<![\w:])(?=[0-9a-f:]*(?:::|[a-f][0-9a-f]*:))(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi, (m) => /[a-f]|::/i.test(m) ? '<address>' : m)
    .replace(/([A-Za-z]:\\Users\\|\/home\/|\/Users\/)[^\\/\s]+/g, '$1<you>')
    .replace(/(?<![\w/])[A-Za-z0-9_+/=-]{28,}(?![\w/])/g, '<code>');
}

/** The strings the owner typed into settings that may turn up in errors. */
export function ownNames(config = {}) {
  const names = [];
  const add = (...values) => { for (const v of values) if (typeof v === 'string' && v && v !== 'Axel') names.push(v); };
  add(config.spotify?.name, config.weather?.place, config.home?.url, config.mqtt?.url, config.mqtt?.username, config.snapcast?.server,
    config.homeServer?.url, config.photos?.immich?.url, config.photos?.immich?.album, config.replyOn, config.calls?.sip?.server, config.calls?.sip?.user);
  for (const folder of String(config.photos?.home?.folders || '').split(/[,\n]/)) add(folder.trim());
  for (const link of config.calendars?.links || []) add(typeof link === 'string' ? link : link?.url, link?.name);
  for (const contact of config.calls?.contacts || []) if (contact && typeof contact === 'object') add(...Object.values(contact));
  for (const board of config.dashboards || []) add(board?.name, board?.path);
  for (const list of config.lists || []) { add(list?.name); for (const item of list?.items || []) add(item?.text); }
  for (const routine of config.routines || []) add(routine?.phrase);
  return names;
}

/** Recent problems: console errors and warnings, the pages' errors and the brain's own log lines that say something failed. */
export function createReport({ dataDir, version = '', config = () => ({}) }) {
  const recent = [];
  let lastChecks = null, page = {};
  const note = (from, text) => {
    const line = String(text ?? '').split('\n').slice(0, 6).join(' | ').slice(0, 400);
    if (!line.trim()) return;
    const last = recent.at(-1);
    if (last && last.from === from && last.text === line) { last.times++; last.at = Date.now(); return; }
    recent.push({ at: Date.now(), from, text: line, times: 1 });
    if (recent.length > KEEP) recent.shift();
  };
  for (const kind of ['error', 'warn']) {
    const original = console[kind].bind(console);
    console[kind] = (...args) => { try { note('brain', args.map((a) => a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a)).join(' ')); } catch {} original(...args); };
  }
  // Brain starts: when, so a tester can see restarts.
  const startsFile = resolve(dataDir, 'starts.json');
  let starts = [];
  try { starts = JSON.parse(readFileSync(startsFile, 'utf8')).filter((t) => Number.isFinite(t)); } catch {}
  starts = [...starts, Date.now()].slice(-30);
  try { writeFileSync(startsFile, JSON.stringify(starts)); } catch {}
  let lastCrash = '';
  try { lastCrash = readFileSync(resolve(dataDir, 'last-crash.txt'), 'utf8').slice(0, 1200); } catch {}
  process.on('uncaughtException', (error) => {
    try { writeFileSync(resolve(dataDir, 'last-crash.txt'), `${new Date().toISOString()} ${error?.stack || error}`); } catch {}
    console.error(error); process.exit(1);
  });

  const getprop = (name) => new Promise((done) => {
    try { execFile('getprop', [name], { timeout: 2000 }, (error, out) => done(error ? '' : String(out).trim())); } catch { done(''); }
  });

  return {
    /** A line from the brain's log (toPages('log')): kept when it says something went wrong. */
    log(text) { if (/\b(fail|failed|error|could ?n[o']t|cannot|can't|refused|timed? ?out|lost|crash)/i.test(String(text))) note('brain', text); },
    /** The Spot's page: an error, or its state (Bluetooth speaker, echo cancellation, WebView). */
    page(input = {}) {
      if (typeof input.error === 'string') note('page', input.error);
      if (input.state && typeof input.state === 'object') page = { ...page, ...input.state, at: Date.now() };
    },
    checked(parts) { lastChecks = { at: Date.now(), parts }; },
    async text() {
      const c = config();
      const names = ownNames(c);
      const [android, lineage, built, device, bootReason, bootReason2] = await Promise.all(
        ['ro.build.version.release', 'ro.lineage.display.version', 'ro.build.date', 'ro.product.device', 'sys.boot.reason', 'ro.boot.bootreason'].map(getprop));
      const hours = (s) => s >= 7200 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 60)} min`;
      const on = (x) => x ? 'on' : 'off';
      const assistant = c.homeServer?.use === 'local' ? 'home server' : `cloud (${c.provider || 'none'})`;
      const lines = [
        '### Axel report',
        '',
        `Axel ${version || 'dev'} · brain up ${hours(process.uptime())} · started ${((n) => `${n} ${n === 1 ? 'time' : 'times'}`)(starts.filter((t) => t > Date.now() - 7 * DAY).length)} in 7 days`,
        android ? `Spot: ${[lineage && `LineageOS ${lineage}`, `Android ${android}`, device, built && `built ${built}`].filter(Boolean).join(' · ')}` : `Computer: ${process.platform} (simulator)`,
        `Kernel ${release()} · up ${hours(uptime())}${bootReason || bootReason2 ? ` · Android's boot reason: ${bootReason || bootReason2} (it can stay from an earlier restart)` : ''}`,
      ];
      if (page.at) {
        const bt = page.bluetooth;
        lines.push(`Page: ${page.webview || 'WebView'} · echo cancellation ${page.echo || 'unknown'} · Bluetooth speaker ${bt ? bt.available ? `ready${bt.connected ? ', a phone connected' : ''}` : 'needs the newest flash zip' : 'unknown'}`);
      }
      lines.push(
        `Settings: assistant ${assistant}, ${c.mode || 'modular'}, language ${c.language || 'en'}, wake words ${(c.wakeWords?.words || []).join(' + ') || 'default'} (${c.wakeSensitivity || 'normal'})`,
        `On: Spotify ${on(c.spotify?.on)}, AirPlay ${on(c.airplay?.on)}, Snapcast ${on(c.snapcast?.on)}, calls ${on(c.calls?.on)}, photos ${on(c.photos?.on)}, ` +
          `baby monitor ${on(c.monitor?.on)}, ESPHome ${on(c.esphome?.on)}${c.esphome?.on ? ` (Bluetooth proxy ${on(c.esphome?.bluetooth)})` : ''}, ` +
          `MQTT ${on(c.mqtt?.url)}, Home Assistant ${on(c.home?.url)}, bedtime ${on(c.bedtime?.on)}, internet ${c.internet?.use || 'home'}`,
      );
      if (lastChecks) {
        lines.push('', `Test everything (${Math.round((Date.now() - lastChecks.at) / 60_000)} min ago): ` + Object.entries(lastChecks.parts)
          .map(([part, r]) => `${part} ${r.ok ? 'ok' : 'FAILED'}${r.ms ? ` ${(r.ms / 1000).toFixed(1)} s` : ''}${!r.ok && r.note ? ` (${r.note})` : ''}`).join(', '));
      }
      if (lastCrash) lines.push('', 'Last brain crash:', '```', lastCrash, '```');
      lines.push('', recent.length ? `Recent problems (${recent.length}, newest last):` : 'No problems logged since the brain started.');
      if (recent.length) {
        lines.push('```');
        for (const r of recent) lines.push(`${new Date(r.at).toISOString().slice(5, 16).replace('T', ' ')} [${r.from}] ${r.text}${r.times > 1 ? ` (×${r.times})` : ''}`);
        lines.push('```');
      }
      return scrub(lines.join('\n'), names);
    },
  };
}
