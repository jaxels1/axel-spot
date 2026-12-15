// The install in TWRP, the same steps as the PC kit (spot-jailbreak-kit/kit.ps1), which were tried on the real Spot:
// wipe Dalvik/ART cache, cache, system, format data, then install LineageOS and the Axel zip, then restart.
// Each step's output is checked for TWRP's own error lines as well as the exit code.

const FAILED = /Updater process ended with ERROR|Error installing zip|Error with wipe command|Unrecognized script command|Invalid command/;

/** Checks that this is TWRP on an Echo Spot. Returns { device, twrp }. */
export async function checkTwrp(adb) {
  const device = (await adb.shell('getprop ro.product.device')).output.trim();
  const mode = (await adb.shell('getprop ro.bootmode')).output.trim();
  const twrp = (await adb.shell('getprop ro.twrp.version')).output.trim();
  if (device !== 'rook') throw new Error(`Not an Echo Spot (${device || 'unknown'}).`);
  if (!twrp && mode !== 'recovery') throw new Error('Android is running. Start TWRP first.');
  return { device, twrp: twrp || 'TWRP' };
}

// What is installed, read in TWRP: the LineageOS version from system's build.prop, and the Axel version from the
// app's own manifest, both the one flashed to system and a newer one the Spot updated itself to in /data/app (Android
// runs the higher of the two). System is mounted read-only for this if TWRP had not, and unmounted again.
const INSPECT = `S=; for r in /system_root/system /system_root /system; do [ -f $r/build.prop ] && S=$r && break; done
M=; if [ -z "$S" ]; then for p in /system_root /system; do mount -o ro $p 2>/dev/null && M="$M $p"; done
for r in /system_root/system /system_root /system; do [ -f $r/build.prop ] && S=$r && break; done; fi
[ -n "$S" ] && echo "LINEAGE=$(grep -m1 '^ro.lineage.version=' $S/build.prop | cut -d= -f2)"
man() { [ -f "$1" ] && echo "$2=$(unzip -p "$1" AndroidManifest.xml 2>/dev/null | base64 | tr -d '\\n')"; }
man "$S/priv-app/JaxelsSpot/JaxelsSpot.apk" SYS
man "$(ls -d /data/app/*/com.jaxels.spot-*/base.apk /data/app/com.jaxels.spot-*/base.apk 2>/dev/null | head -1)" DATA
for p in $M; do umount $p 2>/dev/null; done; true`;

/** { lineage: '18.1-...' | '', axel: 'x.y.z' | 'installed' | '' }: what TWRP finds on the Spot. Reads only. */
export async function inspect(adb, manifestVersion) {
  const out = (await adb.shell(INSPECT)).output;
  const field = (key) => out.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1]?.trim();
  const version = (b64) => { if (b64 === undefined) return null; try { return manifestVersion(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) || 'installed'; } catch { return 'installed'; } };
  const sys = version(field('SYS')), data = version(field('DATA'));
  const newer = (a, b) => (a || '').split('.').map(Number).reduce((d, n, i) => d || n - ((b || '').split('.').map(Number)[i] || 0), 0) > 0;
  const axel = [sys, data].filter(Boolean).reduce((best, v) => !best || best === 'installed' || (v !== 'installed' && newer(v, best)) ? v : best, '');
  return { lineage: field('LINEAGE') || '', axel };
}

async function twrp(adb, command, { optional = false, log = () => {} } = {}) {
  log(`> twrp ${command}\n`);
  const result = await adb.shell(`twrp ${command}`, log);
  const failed = result.code !== 0 || FAILED.test(result.output);
  if (failed && optional) { log(`(twrp ${command} did not work; the next step covers it)\n`); return false; }
  if (failed) throw new Error(`TWRP failed: twrp ${command}`);
  return true;
}

async function freeBytes(adb, path) {
  const last = (await adb.shell(`df -k ${path}`)).output.trim().split('\n').pop().trim().split(/\s+/);
  return /^\d+$/.test(last[3] || '') ? Number(last[3]) * 1024 : 0;
}

async function installZip(adb, file, label, folder, { log, progress }) {
  const path = `${folder}/${file.name.replace(/[^\w.+-]/g, '_')}`;
  progress({ step: label, phase: 'copying', part: 0 });
  await adb.push(file, path, (part) => progress({ step: label, phase: 'copying', part }));
  progress({ step: label, phase: 'installing' });
  await twrp(adb, `install ${path}`, { log });
  await adb.shell(`rm -f ${path}`);
}

/**
 * A new install: erases everything, then LineageOS and Axel. setup: optional { wifi, key } for the first start
 * (written for the launcher to pick up once, then deleted by it). Stops at the first problem.
 */
export async function freshInstall(adb, { lineage, axel, setup = null }, { log = () => {}, progress = () => {} } = {}) {
  let folder = '/tmp';
  if (await freeBytes(adb, '/tmp') < lineage.size + 64 * 1024 * 1024) folder = '/sdcard';
  progress({ step: 'Erasing', phase: 'wiping' });
  await twrp(adb, 'wipe dalvik', { log });
  await twrp(adb, 'wipe cache', { log });
  await twrp(adb, 'wipe system', { optional: true, log });
  await twrp(adb, 'format data', { log });
  if (folder === '/sdcard') await twrp(adb, 'mount /data', { optional: true, log });
  await installZip(adb, lineage, 'LineageOS 18.1', folder, { log, progress });
  await installZip(adb, axel, 'Axel', folder, { log, progress });
  if (setup) await writeSetup(adb, setup, log);
  return { folder };
}

/** Axel only, over an install that is already there: keeps everything (settings, alarms, Wi-Fi). */
export async function axelOnly(adb, { axel }, { log = () => {}, progress = () => {} } = {}) {
  await installZip(adb, axel, 'Axel', '/tmp', { log, progress });
}

// The first start's Wi-Fi and key, for the launcher to read once (FirstRun in the launcher), then delete.
export const SETUP_DIR = '/data/axel-setup';
async function writeSetup(adb, setup, log) {
  const body = new TextEncoder().encode(JSON.stringify(setup));
  await twrp(adb, 'mount /data', { optional: true, log });
  await adb.shell(`mkdir -p ${SETUP_DIR} && chmod 0777 ${SETUP_DIR}`);
  await adb.push(new Blob([body]), `${SETUP_DIR}/setup.json`, () => {}, 0o100666);
  const check = await adb.shell(`chmod 0666 ${SETUP_DIR}/setup.json && wc -c < ${SETUP_DIR}/setup.json`);
  if (Number(check.output.trim()) !== body.length) throw new Error('Couldn\'t save Wi-Fi details.');
  log('Wi-Fi details left for the first start.\n');
}

// adb's own reboot service (what `adb reboot` uses). A reboot left running in the background of a shell is ended by
// TWRP when the shell closes, so the Spot stayed in TWRP (Dec 13, on the real Spot).
export async function restart(adb) {
  await Promise.race([adb.open('reboot:').catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
}
