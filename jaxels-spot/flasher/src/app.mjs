// The installer page: four steps (connect, files, unlock, install), each opening when the Spot is ready for it.
// Connecting first tells the page what the Spot needs: its firmware in fastboot, or what LineageOS and Axel it has in
// TWRP. The files step then lists only those files, at the Axel version picked. What is done to the Spot is in
// fastboot.mjs (unlock) and twrp.mjs (install); this only drives them.
import { FILTERS, openUsb } from './usb.mjs';
import { identify, firmware, manifestVersion, LINEAGE } from './checks.mjs';
import { fastboot, unlock } from './fastboot.mjs';
import { adbConnect } from './adb.mjs';
import { checkTwrp, inspect, freshInstall, axelOnly, restart } from './twrp.mjs';
import { ledText, ledBar } from './led.mjs';

const REPO = 'jaxels1/axel-spot';
const LINEAGE_URL = 'https://github.com/amazon-oss/releases/releases/download/lineage-18.1-rook-v0.3/lineage-18.1-20251108-UNOFFICIAL-rook.zip';
const UNLOCK_URL = 'https://xdaforums.com/t/unlock-root-twrp-unbrick-amazon-echo-spot-2017-rook.4754878/';
const FLASH_ZIP = /^jaxels-spot-flash-\d+\.\d+\.\d+\.zip$/;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mb = (bytes) => Math.round(bytes / 1048576);
const older = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };

const files = { unlock: null, lineage: null, axel: null };
const state = { unlock: '', lineage: '', axel: '' }; // 'checking' or why a dropped file was refused
let releases = null, releasesFailed = false, chosen = '';
let device = null; // { mode: 'fastboot', locked, fw } | { mode: 'twrp', twrp, lineage, axel } | { mode: 'android' }
let usb = null, adb = null, busy = false, phase = '', unlockedHere = false, bar = null;

function note(id, text, tone = '') { const el = $(id); el.textContent = text; el.className = `note ${tone}`; }
const log = (line) => { $('log-box').hidden = false; const box = $('log'); box.textContent += line; box.scrollTop = box.scrollHeight; };

if (!navigator.usb) $('support').textContent = "This browser can't use USB. Open this page in Chrome or Edge on a computer.";

// --- Axel releases: the versions to pick from, and GitHub's checksum for each zip ---------------------------------
fetch(`https://api.github.com/repos/${REPO}/releases?per_page=50`).then((r) => r.ok ? r.json() : Promise.reject(new Error(r.status)))
  .then((list) => {
    releases = list.filter((r) => !r.draft && r.assets.some((a) => FLASH_ZIP.test(a.name)));
    chosen ||= releases[0]?.tag_name || '';
    render();
  }).catch(() => { releasesFailed = true; render(); });
const release = (tag = chosen) => releases?.find((r) => r.tag_name === tag);
const flashAsset = (r) => r?.assets.find((a) => FLASH_ZIP.test(a.name));
const versionOf = (tag) => tag.replace(/^v/, '');

// --- what this Spot needs ---------------------------------------------------------------------------------------
const how = () => device?.mode === 'twrp' && !device.lineage ? 'erase' : document.querySelector('input[name=how]:checked').value;
function needed() {
  if (device?.mode === 'fastboot' && device.locked) return ['unlock', 'lineage', 'axel']; // the last two for after the unlock
  if (device?.mode === 'twrp') return how() === 'erase' ? ['lineage', 'axel'] : ['axel'];
  return [];
}
const readyFor = () => device?.mode === 'fastboot' ? Boolean(files.unlock) : needed().every((k) => files[k]);

// --- files --------------------------------------------------------------------------------------------------------
function fileRow(kind) {
  const ready = files[kind], why = state[kind], checking = why === 'checking';
  const mark = ready ? '✓' : why && !checking ? '✕' : '○', cls = ready ? 'ready' : why && !checking ? 'bad' : '';
  let title, detail, get;
  if (kind === 'axel') {
    const r = release(), asset = flashAsset(r);
    const options = (releases || []).map((x, i) => `<option value="${esc(x.tag_name)}"${x.tag_name === chosen ? ' selected' : ''}>${esc(versionOf(x.tag_name))}${i === 0 ? ' (newest)' : ''}${device?.axel === versionOf(x.tag_name) ? ' (on this Spot)' : ''}</option>`).join('');
    title = releases?.length ? `Axel <select id="version" aria-label="Axel version">${options}</select>` : 'Axel';
    detail = ready ? `Ready · ${ready.checked ? 'matches the release' : "couldn't be checked against the release"}` : asset ? `${mb(asset.size)} MB` : releasesFailed ? "Couldn't read the releases. Download the newest flash zip." : 'Reading the releases…';
    get = `<a class="small-link" href="${esc(asset?.browser_download_url || `https://github.com/${REPO}/releases/latest`)}">Download</a>`;
  } else if (kind === 'lineage') {
    title = 'LineageOS 18.1'; detail = ready ? 'Ready · matches its published checksum' : `${mb(LINEAGE.size)} MB · Android for the Spot`;
    get = `<a class="small-link" href="${LINEAGE_URL}">Download</a>`;
  } else {
    title = 'Unlock tool'; detail = ready ? 'Ready · amonet v2.0.0, checked' : 'amonet-rook-v2.0.0.zip from the XDA thread';
    get = `<a class="small-link" href="${UNLOCK_URL}" target="_blank" rel="noopener">XDA</a>`;
  }
  if (checking) detail = 'Checking…'; else if (why && !ready) detail = esc(why);
  const later = device?.mode === 'fastboot' && kind !== 'unlock' ? ' <span class="dim">· for after the unlock</span>' : '';
  return `<li class="${cls}"><span class="mark">${mark}</span><span>${title}${later}<small>${detail}</small></span><span class="get">${get}<button class="small" data-add>Add</button></span></li>`;
}
async function addFiles() {
  if (window.showOpenFilePicker) {
    try { const handles = await showOpenFilePicker({ id: 'axel-files', startIn: 'downloads', multiple: true, types: [{ description: 'Zip files', accept: { 'application/zip': ['.zip'] } }] }); return take(await Promise.all(handles.map((h) => h.getFile()))); }
    catch (error) { if (error.name === 'AbortError') return; }
  }
  $('pick').click();
}
async function take(list) {
  note('files-note', '');
  for (const file of list) {
    const guess = /amonet/i.test(file.name) ? 'unlock' : /lineage/i.test(file.name) ? 'lineage' : /jaxels|axel/i.test(file.name) ? 'axel' : '';
    if (guess) { state[guess] = 'checking'; render(); }
    const found = await identify(file, { releases });
    if (!found.kind) { if (guess) state[guess] = found.why; else note('files-note', found.why, 'bad'); render(); continue; }
    files[found.kind] = found; state[found.kind] = '';
    if (found.kind === 'axel' && found.release) chosen = found.release; // the version dropped is the version wanted
    render();
  }
}
$('file-list').addEventListener('click', (e) => { if (e.target.closest('[data-add]')) addFiles(); });
$('file-list').addEventListener('change', (e) => { if (e.target.id === 'version') { chosen = e.target.value; if (files.axel?.release !== chosen) files.axel = null; render(); } });
$('pick').addEventListener('change', (e) => { take([...e.target.files]); e.target.value = ''; });
for (const type of ['dragenter', 'dragover']) document.addEventListener(type, (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
document.addEventListener('drop', (e) => { e.preventDefault(); document.body.classList.remove('dragging'); take([...e.dataTransfer.files]); });
for (const input of document.querySelectorAll('input[name=how]')) input.addEventListener('change', render);

// --- connecting: what the Spot is and has ----------------------------------------------------------------------------
async function connect() {
  if (busy) return;
  note('connect-note', '');
  try {
    const picked = await navigator.usb.requestDevice({ filters: FILTERS });
    await usb?.close().catch(() => {}); adb = null;
    usb = await openUsb(picked);
    if (usb.kind === 'fastboot') {
      const fb = fastboot(usb), product = await fb.getvar('product');
      if (product.toUpperCase() !== 'ROOK') { device = null; note('connect-note', `Not an Echo Spot (${product || 'unknown'}). Nothing was changed.`, 'bad'); return; }
      const unlocked = (await fb.getvar('unlock_status')) === 'true';
      device = { mode: 'fastboot', locked: !unlocked, fw: firmware(await fb.getvar('lk_build_desc')) };
      if (unlocked) $('to-twrp-why').textContent = 'Already unlocked. Installing happens in TWRP.';
      return;
    }
    try { adb = await adbConnect(usb); }
    catch (error) { if (!error.auth) throw error; device = { mode: 'android' }; $('to-twrp-why').textContent = 'Android is running. Installing happens in TWRP.'; return; }
    const { twrp } = await checkTwrp(adb);
    device = { mode: 'twrp', twrp, ...await inspect(adb, manifestVersion) };
    if (phase === 'unlocked') unlockedHere = true;
    phase = '';
  } catch (error) {
    if (error.name !== 'NotFoundError') note('connect-note', error.message, 'bad'); // NotFoundError: the chooser was closed
  } finally { render(); }
}
$('connect').addEventListener('click', connect);
$('reconnect').addEventListener('click', connect);

// --- progress, shown inside the step that is running --------------------------------------------------------------
function showProgress(step, part, label, left = '', working = false) {
  const box = $('progress'); if (box.parentElement !== $(step).querySelector('.body')) $(step).querySelector('.body').append(box);
  box.hidden = false; bar = { part, working }; $('bar-label').textContent = label; $('bar-left').textContent = left;
}
const hideProgress = () => { $('progress').hidden = true; bar = null; };

// --- unlocking -----------------------------------------------------------------------------------------------------
$('untested').addEventListener('change', render);
$('unlock').addEventListener('click', async () => {
  if (!confirm('Unlock the Spot? This replaces Fire OS for good.')) return;
  busy = true; phase = 'unlocking'; render(); note('unlock-note', '');
  const size = mb(files.unlock.image.length);
  try {
    const done = await unlock(fastboot(usb), files.unlock.image, { onStatus: ({ attempt, phase: p, part }) => {
      if (p === 'sending') showProgress('step-unlock', part || 0, `Sending the unlock (${size} MB) · try ${attempt}`);
      else if (p === 'flashing') showProgress('step-unlock', 1, 'Waiting for the Spot…', '', true);
      else log(`Try ${attempt}: the Spot answered, trying again\n`);
    } });
    log(`Unlocked after ${done.attempts} ${done.attempts === 1 ? 'try' : 'tries'}.\n`);
    phase = 'unlocked'; usb = null;
  } catch (error) { phase = ''; note('unlock-note', error.message, 'bad'); }
  finally { busy = false; hideProgress(); render(); }
});

// --- installing ----------------------------------------------------------------------------------------------------
$('install').addEventListener('click', async () => {
  const erase = how() === 'erase';
  if (erase && !confirm('Erase everything on the Spot and install LineageOS and Axel?')) return;
  busy = true; phase = 'installing'; note('install-note', ''); render();
  const lineage = erase ? files.lineage.file : null, axel = files.axel.file, total = (lineage?.size || 0) + axel.size, started = performance.now();
  const progress = ({ step, phase: p, part }) => {
    if (p === 'copying') {
      const sent = (step === 'Axel' && lineage ? lineage.size : 0) + part * (step === 'Axel' ? axel.size : lineage.size);
      const rate = sent / ((performance.now() - started) / 1000), left = rate > 0 && sent > 4e6 ? `${Math.max(1, Math.round((total - sent) / rate))} s left` : '';
      showProgress('step-install', sent / total, `Copying ${step} · ${mb(sent)} of ${mb(total)} MB`, left ? `about ${left}` : '');
    } else if (p === 'installing') showProgress('step-install', bar?.part ?? 1, `Installing ${step}…`, '', true);
    else showProgress('step-install', 0, 'Erasing…', '', true);
  };
  const ssid = $('wifi-name').value.trim(), password = $('wifi-password').value, key = $('gemini-key').value.trim();
  const setup = erase && (ssid || key) ? { ...(ssid ? { wifi: { ssid, password } } : {}), ...(key ? { key } : {}) } : null;
  try {
    if (erase) await freshInstall(adb, { lineage, axel, setup }, { log, progress });
    else await axelOnly(adb, { axel }, { log, progress });
    log('Restarting.\n');
    await restart(adb);
    phase = 'done';
    $('done-text').textContent = `Axel ${files.axel.version} is installed. The Spot is restarting${erase ? '; its first start takes a while' : ''}. Unplug the USB cable once the eyes show.`;
  } catch (error) { phase = 'failed'; note('install-note', `${error.message} The Spot is still in TWRP, so you can try again.`, 'bad'); }
  finally { busy = false; hideProgress(); render(); }
});
$('again').addEventListener('click', (e) => { e.preventDefault(); device = null; usb = null; adb = null; phase = ''; unlockedHere = false; render(); });

// --- the steps ---------------------------------------------------------------------------------------------------
function step(id, status, summary = '') {
  const el = $(id); el.className = `step ${status}`;
  el.dataset.n ||= el.querySelector('.num').textContent;
  el.querySelector('.num').textContent = status === 'done' ? '✓' : el.dataset.n;
  el.querySelector('.summary').textContent = summary;
}
function view(id, name) { for (const v of $(id).querySelectorAll('[data-view]')) v.hidden = v.dataset.view !== name; }
let word = '', wordAt = 0;
function render() {
  const d = device, toTwrp = d?.mode === 'android' || (d?.mode === 'fastboot' && !d.locked);
  const fw = d?.mode === 'fastboot' ? d.fw : null;
  const deviceText = !d ? '' : d.mode === 'fastboot' ? `Echo Spot · ${fw.name} · ${d.locked && phase !== 'unlocked' ? 'locked' : 'unlocked'}` : d.mode === 'android' ? 'Echo Spot · Android'
    : `Echo Spot · ${d.lineage ? `LineageOS ${d.lineage.split('-')[0]}` : 'no LineageOS'} · ${d.axel ? `Axel${d.axel === 'installed' ? '' : ` ${d.axel}`}` : 'no Axel'}`;
  const connected = Boolean(d) && !toTwrp;
  // 1 · connect
  step('step-connect', connected ? 'done' : 'current', connected ? deviceText : '');
  view('step-connect', toTwrp ? 'to-twrp' : 'start');
  $('connect').textContent = toTwrp ? 'Reconnect' : 'Connect';
  $('connect').disabled = busy || !navigator.usb;
  // 2 · files
  const need = needed(), filesReady = connected && readyFor();
  $('how-box').hidden = !(d?.mode === 'twrp' && d.lineage); $('clean-only').hidden = !(d?.mode === 'twrp' && !d.lineage);
  $('file-list').innerHTML = need.map(fileRow).join('');
  const installed = d?.axel && d.axel !== 'installed' ? d.axel : '', picked = chosen ? versionOf(chosen) : '';
  if (d?.mode === 'twrp' && installed && picked && older(picked, installed)) note('files-note', `This Spot already has Axel ${installed}. Android keeps the newer one, so ${picked} won't replace it.`, 'warn');
  else if (d?.mode === 'twrp' && installed && picked === installed) note('files-note', `This Spot already has Axel ${installed}. Installing it again repairs it.`, 'dim');
  else if (/warn|dim/.test($('files-note').className)) note('files-note', '');
  const fileSummary = d?.mode === 'fastboot' ? (files.unlock ? 'Unlock tool ready' : '') : need.map((k) => files[k] ? (k === 'axel' ? `Axel ${files.axel.version}` : k === 'lineage' ? 'LineageOS' : '') : '').filter(Boolean).join(' · ');
  step('step-files', !connected ? 'todo' : filesReady ? 'done' : 'current', filesReady ? fileSummary : '');
  // 3 · unlock
  if (d?.mode === 'twrp' && phase !== 'unlocked') step('step-unlock', 'done', unlockedHere ? 'Unlocked' : 'Not needed');
  else if (phase === 'unlocked') { step('step-unlock', 'current', 'Unlocked'); view('step-unlock', 'after'); }
  else if (d?.mode === 'fastboot' && d.locked && filesReady) {
    step('step-unlock', 'current'); view('step-unlock', 'ready');
    const tone = { confirmed: 'good', fails: 'bad', unknown: 'warn' }[fw.status];
    $('firmware').className = tone;
    $('firmware').textContent = fw.status === 'confirmed' ? `${fw.name} · the unlock is confirmed on it.`
      : fw.status === 'fails' ? `${fw.name} · the unlock doesn't work on it. Set the Spot up with Alexa on Wi-Fi so Fire OS updates, then come back.`
      : `${fw.name} · not confirmed. The unlock has been reported working on Fire OS 5.5.3.4, 5.5.5.2 and 5.5.6.9.`;
    $('untested-box').hidden = fw.status !== 'unknown';
    $('unlock').hidden = fw.status === 'fails';
    $('unlock').disabled = busy || (fw.status === 'unknown' && !$('untested').checked);
  } else step('step-unlock', 'todo');
  // 4 · install
  if (phase === 'done') { step('step-install', 'done', `Axel ${files.axel.version} installed`); view('step-install', 'done'); $('step-install').classList.replace('done', 'current'); }
  else if (d?.mode === 'twrp' && filesReady) {
    step('step-install', 'current'); view('step-install', 'ready');
    const erase = how() === 'erase';
    $('install-what').textContent = erase ? `Erases the Spot, then installs LineageOS 18.1 and Axel ${files.axel.version}.` : `Installs Axel ${files.axel.version}. Settings, alarms and Wi-Fi stay.`;
    $('setup').hidden = !erase; $('install').className = erase ? 'danger' : ''; $('install').textContent = erase ? 'Erase and install' : 'Install';
    $('install').disabled = busy;
  } else step('step-install', 'todo');
  // the status line
  const current = [...document.querySelectorAll('.step')].findIndex((s) => s.classList.contains('current'));
  $('what').textContent = phase === 'done' ? 'All done' : current >= 0 ? `Step ${current + 1} of 4` : '';
  const next = phase === 'done' ? 'DONE' : phase === 'failed' ? 'STOPPED' : ['CONNECT', 'FILES', 'UNLOCK', 'INSTALL'][current] || 'CONNECT';
  if (next !== word) { word = next; wordAt = performance.now(); }
}

// --- the LED status word and bar ---------------------------------------------------------------------------------
let drawn = '';
function frame(now) {
  const text = bar && !bar.working ? `${Math.round(bar.part * 100)}%` : word, flip = Math.min(1, (now - wordAt) / 500);
  const key = `${text}|${flip < 1 ? Math.round(flip * 20) : 'x'}`;
  if (key !== drawn) { drawn = key; ledText($('led'), text, 7, { flip: bar ? 1 : flip }); }
  if (bar) ledBar($('bar'), bar.working ? (Math.sin(now / 250) > 0 ? bar.part : 0) : bar.part);
  requestAnimationFrame(frame);
}
ledText($('logo'), 'axel', 2.6);
render(); requestAnimationFrame(frame);
