// The Spot over WebUSB: finds its fastboot or adb interface and moves bytes. Chrome and Edge have WebUSB; on Windows the
// Spot needs a WinUSB driver (Amazon's Kindle Fire driver is one), and adb on the PC must not be running (it would hold
// the interface).

// Amazon, MediaTek (the Spot's fastboot), Google (TWRP and LineageOS adb), MediaTek's own id.
export const FILTERS = [{ vendorId: 0x1949 }, { vendorId: 0x0bb4 }, { vendorId: 0x18d1 }, { vendorId: 0x0e8d }];
const FASTBOOT = 0x03, ADB = 0x01; // protocol numbers of interface class 0xff, subclass 0x42

export class Timeout extends Error { constructor(what) { super(`no answer from the Spot (${what})`); this.name = 'Timeout'; } }

/** A transport over one bulk interface: write(bytes), read(max, ms), packetSize, close(), kind 'fastboot' | 'adb'. */
export async function openUsb(device) {
  await device.open();
  if (!device.configuration) await device.selectConfiguration(1);
  for (const iface of device.configuration.interfaces) {
    for (const alt of iface.alternates) {
      if (alt.interfaceClass !== 0xff || alt.interfaceSubclass !== 0x42 || ![FASTBOOT, ADB].includes(alt.interfaceProtocol)) continue;
      const input = alt.endpoints.find((e) => e.direction === 'in' && e.type === 'bulk');
      const output = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
      if (!input || !output) continue;
      try { await device.claimInterface(iface.interfaceNumber); }
      catch (error) { throw new Error('USB is in use. Close adb and other Android tools.'); }
      if (alt.alternateSetting) await device.selectAlternateInterface(iface.interfaceNumber, alt.alternateSetting);
      return transport(device, input, output, alt.interfaceProtocol === FASTBOOT ? 'fastboot' : 'adb');
    }
  }
  await device.close().catch(() => {});
  throw new Error('Not a Spot in fastboot or TWRP.');
}

function transport(device, input, output, kind) {
  let pending = null; // a read that timed out stays pending: its bytes are the next read's
  return {
    kind, device, packetSize: output.packetSize || 512,
    async write(bytes) {
      const done = await device.transferOut(output.endpointNumber, bytes);
      if (done.status !== 'ok') throw new Error(`USB write ${done.status}`);
    },
    async read(max, ms = 0, what = 'read') {
      pending ??= device.transferIn(input.endpointNumber, max).then((r) => { if (r.status !== 'ok') throw new Error(`USB read ${r.status}`); return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength); });
      const mine = pending;
      const result = ms ? await Promise.race([mine, new Promise((_, no) => setTimeout(() => no(new Timeout(what)), ms))]) : await mine;
      pending = null; return result;
    },
    async close() { try { await device.close(); } catch {} },
  };
}
