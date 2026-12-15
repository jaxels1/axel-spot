# Installing jaxels on an Echo Spot (1st gen, 2017, "rook")

jaxels is installed on top of LineageOS 18.1 (Android 11). After that the Spot boots straight into jaxels and
updates itself from this repository's GitHub releases, so you only do this once.

**Risk.** Unlocking can brick the Spot if it loses power or a step goes wrong. Keep it plugged in the whole time, use a
data-capable micro-USB cable, and follow the unlock thread exactly. Amazon's Alexa software is erased.

## What you need

- The Spot, its power adapter, a micro-USB data cable
- A plastic pry tool or guitar pick: the Spot's micro-USB port is hidden on the back, between the power and audio
  jacks, under a small plastic cover held on by adhesive. Unplug the power and pry the cover off at a corner (warming
  it with a hair dryer helps); the Spot works fine without it. Go gently with metal blades: they slip.
- For the steps by hand: [Android platform-tools](https://developer.android.com/tools/releases/platform-tools) (adb, fastboot)
- From this repo's latest release: `jaxels-spot-flash-<version>.zip` (and keep `jaxels-spot-uninstall.zip`)
- Either the installer page below (Chrome or Edge), or a PC with platform-tools for the steps by hand

## The installer page

`jaxels-spot-flasher.html`, from this repo's latest release, does steps 1 to 3 in the browser over USB, with no
platform-tools. Open it in Chrome or Edge on a computer; it works opened straight from the downloaded file.

1. **Connect.** Plug the Spot in, start it in fastboot (Spot still runs Alexa) or TWRP (already unlocked), and click
   Connect. The page reads what the Spot has: its firmware in fastboot, or the LineageOS and jaxels versions in TWRP.
2. **Files.** The page lists only the files this Spot needs, with a link to each. Pick the jaxels version; the newest
   is chosen. Download the files and drop them on the page. Each one is checked before it is used: the unlock image
   byte for byte, LineageOS against its published checksum, the jaxels zip against its release's checksum.
3. **Unlock** (locked Spots only). The page says whether the unlock is known to work on this firmware. On an unknown
   build you have to tick a box first; on the 2017 factory firmware it won't start. When TWRP shows, choose **Allow
   Modifications** and click Reconnect.
4. **Install.** Update keeps settings, alarms and Wi-Fi. Clean install erases the Spot, installs LineageOS and
   jaxels, and can leave your Wi-Fi details and Gemini key for the first start (jaxels reads them once, then deletes
   them). The Spot restarts by itself when it's done.

On Windows the Spot needs Amazon's
[Kindle Fire USB driver](https://developer.amazon.com/docs/fire-tablets/connecting-adb-to-device.html#install_usb_driver).
Close adb and Android Studio first: they hold the USB connection. The steps below do the same by hand.

## 1. Unlock and install TWRP

Follow the unlock thread: [Unlock / Root / TWRP / Unbrick Amazon Echo Spot 2017 (rook)](https://xdaforums.com/t/unlock-root-twrp-unbrick-amazon-echo-spot-2017-rook.4754878/).
It uses R0rt1z2's [amonet](https://github.com/R0rt1z2/amonet/tree/mt8163-rook) exploit; the current release,
`amonet-rook-v2.0.0.zip`, works from Windows (`fastbrick.bat`) as well as Linux, over USB, without opening the Spot.

- On Windows, install Amazon's [Kindle Fire USB driver](https://developer.amazon.com/docs/fire-tablets/connecting-adb-to-device.html#install_usb_driver) first.
- Let Fire OS update itself before you start. The unlock is known to work on 5.5.6.9, 5.5.5.2 and 5.5.3.4. It has been
  reported to fail on the original 2017 factory firmware (fastboot `lk_build_desc` starting `9e8e596-20171115`).
- Fastboot mode: unplug the power, hold Vol+, Mute and Vol− together, and plug the power back in until
  `=> FASTBOOT mode...` shows. Check the firmware first with `fastboot getvar lk_build_desc`. Then run
  `fastbrick.bat` (in the zip's `amonet` folder), type `YES`, and don't interrupt it. It restarts into TWRP; on its
  first start, choose **Allow Modifications**.
- After the unlock, holding **Vol+** while plugging in the power starts TWRP, and **Vol−** starts the unlocked fastboot.

## 2. Flash LineageOS 18.1

From [LineageOS 18.1 for the Amazon Echo Spot 2017](https://xdaforums.com/t/rom-unofficial-11-rook-lineageos-18-1-for-the-amazon-echo-spot-2017.4762459/)
(unofficial, by bengris32), download the latest build from
[amazon-oss/releases](https://github.com/amazon-oss/releases/releases/tag/lineage-18.1-rook-v0.3) (v0.3 when this was
written: `lineage-18.1-20251108-UNOFFICIAL-rook.zip`, SHA-256
`2755428c124df88ffd3bc6a9c36db16bbe3b7e639883fd1092dc839ac5ae9d13`). In TWRP:

1. **Wipe > Format Data** (type `yes`), then **Wipe > Advanced Wipe**: Dalvik/ART cache, Cache, System.
2. **Install** the LineageOS zip (or **Advanced > ADB Sideload** and `adb sideload <zip>` from the PC, since formatting
   empties the internal storage).
3. **Do not reboot yet.**

## 3. Flash jaxels

Still in TWRP, **Install** `jaxels-spot-flash-<version>.zip` (0.1.2 or newer: the 0.1.1 zip installs nothing).
It adds to LineageOS:

- the jaxels launcher as a privileged system app (it runs the jaxels brain on the Spot itself),
- the jaxels boot animation,
- the button map: **mute tap** = mic mute, **mute hold 3 s** = jaxels' power menu (sleep screen, restart, power off).
  Volume up/down change the real volume and show it in the eyes.

It backs up everything it replaces. Then **Reboot > System**. The first boot takes a few minutes; the jaxels logo and
loading lights play, then the eyes open.

Quick settings (swipe down on the eyes) work like a phone's control center: Wi-Fi, mic mute, camera privacy and
night mode toggles, sliders for brightness and volume, Settings (the QR for your phone) and Power.

## 4. First boot setup

1. On the Spot: connect to Wi-Fi. Swipe down on the eyes to open quick settings, then tap the Wi-Fi button (top left).
   LineageOS v0.3's keyboard has trouble with numbers. With USB debugging on, you can join from the PC instead:
   `adb shell "cmd wifi connect-network 'Your network' wpa2 'your password'"`.
2. Quick settings > **Settings** shows a QR code, the Spot's address and a pairing code. Scan it with your
   phone (same Wi-Fi): the phone is paired and opens jaxels' full settings page (Gemini key and the rest). Only paired
   browsers can open it; a PC browser can pair too by opening the address and typing the code.
3. Talking: tap the eyes and speak; jaxels stops listening when you stop talking (tap again to send right away, or hold the eyes while you speak and let go). Tapping while it talks stops it. LineageOS has no speech recognizer and no text-to-speech engine, so on the
   Spot jaxels uses Gemini for both with the key from step 2 (Voice > *Browser speech* and *System voice* switch to
   Gemini automatically). For a voice that stays on your network, run a Piper server on another machine and choose
   Voice > Speech output > *LAN Piper*.
4. Set the time zone in Android's Settings > System > Date & time (LineageOS starts in GMT); jaxels follows it.
5. From the PC (USB debugging on: Android Settings > About > tap Build number 7 times > System > Developer
   options > USB debugging), run the checks. They make jaxels the home app (needed if LineageOS's launcher was
   picked first), grant the microphone and camera, and report the brain, Wi-Fi address and buttons:

   ```powershell
   powershell -ExecutionPolicy Bypass -File installer\setup.ps1 -Buttons
   ```

## Updates

The Spot checks the latest GitHub release every 6 hours, a few minutes after each boot, and when you hold mute and
choose **Check for updates**. A newer version is downloaded,
checked (checksum, same signing key, no new permissions) and installed silently, then jaxels restarts. No reflashing.
A release that needs a new system permission says so and needs the new flash zip once.

### Bluetooth proxy (flash zip 0.5.7 or newer, once)

LineageOS 18.1 v0.3 puts the Spot's Bluetooth chip in a sleep mode it can't be woken from in time, so Bluetooth LE
scans crash Android's Bluetooth. The flash zip of 0.5.7 or newer fixes that with two small patches (one byte in the
Bluetooth vendor library, a few in LineageOS' Bluetooth app) and turns on Bluetooth LE. Install it in TWRP over your
existing install; nothing else changes. It patches only the exact files of LineageOS 18.1 v0.3 and checks the result,
so on any other build it leaves Bluetooth alone. The uninstall zip puts the original files back. A LineageOS update
replaces them with unpatched ones: flash the zip again after one.

The same flash zip covers connections (0.5.8 and newer): Home Assistant can connect to Bluetooth devices through the
Spot, three at a time. Nothing more to install.

### Upgrading a Proxmox home server to v0.1.13

The Spot updates itself, but a home server made with `setup-proxmox.sh` from an older release needs two one-time
steps. A home server set up fresh with v0.1.13 or later already has both: skip this.

Run each script as root in the Proxmox host's **Shell** (in the Proxmox web page, select the host, then **Shell**).
Paste the whole script: each one is written to be pasted. See the
[v0.1.13 release notes](https://github.com/jaxels1/axel-spot/releases/tag/v0.1.13) for what changed.

- [ ] Optional, for web search on the home server: run
      [`jaxels-spot/home-server/add-search.sh`](https://github.com/jaxels1/axel-spot/blob/v0.1.13/jaxels-spot/home-server/add-search.sh).
      It ends with "Search is ready on port 8888". Run it before `fix-memory.sh`, so the memory limit counts search.
- [ ] Run [`jaxels-spot/home-server/fix-memory.sh`](https://github.com/jaxels1/axel-spot/blob/v0.1.13/jaxels-spot/home-server/fix-memory.sh)
      so the server cannot run out of memory. It limits the "spot" container's memory, keeps one model loaded at a
      time, stops the optional Kokoro voice (jaxels speaks with Piper) and prints memory use before and after.
- [ ] In jaxels' settings, under Connections, Home server, press **Check home server**.

## Uninstall

In TWRP, install `jaxels-spot-uninstall.zip`: LineageOS gets its own launcher, boot animation and power button back.
Reflashing LineageOS (step 2) also removes jaxels.

## Known limits

- With the v2.0.0 unlock, power off is reported to restart instead; unplug the power to turn the Spot off.
- The camera is not available in LineageOS v0.3. Bluetooth needs the flash zip of 0.5.7 or newer (see Updates).
- If the speaker is silent, run `setup.ps1` with Rooted debugging on and report the `Ext_Speaker_Amp_Switch` value.
- Android's own Settings screens (Wi-Fi) are reachable from jaxels' quick settings; Home returns to jaxels.
