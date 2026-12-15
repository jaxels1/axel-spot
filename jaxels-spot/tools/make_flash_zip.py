"""Packs the TWRP zips for the Echo Spot from a built APK and rendered boot animation.

  py -3 -I tools/make_flash_zip.py

Needs dist/jaxels-spot.apk (tools/build_apk.py) and build/bootanimation (tools/render_bootanimation.cjs). Writes:
  dist/jaxels-spot-flash-<version>.zip      flash after LineageOS 18.1, before its first boot
  dist/jaxels-spot-uninstall.zip            puts LineageOS' own launcher, boot animation and power key back
The flash zip only has to be flashed once: after that the launcher updates itself from GitHub releases.
"""
import json
import re
import subprocess
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_apk import EPOCH, PACKAGE, ROOT, WORK, fail, run, sdk_tools  # noqa: E402

INSTALLER = ROOT / 'installer'
DIST = ROOT / 'dist'
BOOT = ROOT / 'build' / 'bootanimation'

# Every permission the launcher asks for must be classified here. Privileged ones go in the privapp whitelist: Android 11
# refuses to boot (ro.control_privapp_permissions=enforce) if a privileged app asks for one that is not whitelisted.
PRIVILEGED = {'INSTALL_PACKAGES', 'REBOOT', 'SHUTDOWN', 'STATUS_BAR', 'WRITE_SECURE_SETTINGS', 'START_ACTIVITIES_FROM_BACKGROUND',
              'SET_TIME', 'BLUETOOTH_PRIVILEGED',
              'CHANGE_COMPONENT_ENABLED_STATE'}  # BLUETOOTH_PRIVILEGED: making the Spot discoverable and accepting pairing
RUNTIME = {'RECORD_AUDIO', 'CAMERA', 'ACCESS_FINE_LOCATION'}  # granted at first boot by default-permissions (location: the Wi-Fi picker's list)
ORDINARY = {'INTERNET', 'ACCESS_NETWORK_STATE', 'ACCESS_WIFI_STATE', 'MODIFY_AUDIO_SETTINGS', 'WAKE_LOCK',
            'FOREGROUND_SERVICE', 'RECEIVE_BOOT_COMPLETED', 'REQUEST_INSTALL_PACKAGES', 'CHANGE_WIFI_STATE',
            'CHANGE_WIFI_MULTICAST_STATE', 'WRITE_SETTINGS', 'BLUETOOTH', 'BLUETOOTH_ADMIN'}  # WRITE_SETTINGS: an app-op a preinstalled app holds


def entry(name, compress=True, mode=0o644):
    info = zipfile.ZipInfo(name, EPOCH)
    info.compress_type = zipfile.ZIP_DEFLATED if compress else zipfile.ZIP_STORED
    info.external_attr = mode << 16
    return info


def lf(path):
    return path.read_bytes().replace(b'\r\n', b'\n')


def permissions(apk):
    out = subprocess.run([str(sdk_tools()['aapt2']), 'dump', 'permissions', str(apk)], capture_output=True, text=True, check=True).stdout
    names = re.findall(r"uses-permission: name='android\.permission\.([A-Z_]+)'", out)
    unknown = set(names) - PRIVILEGED - RUNTIME - ORDINARY
    if unknown:
        fail(f'classify these permissions in make_flash_zip.py first: {", ".join(sorted(unknown))}')
    return names


def xml_files(names):
    privileged = ''.join(f'        <permission name="android.permission.{n}"/>\n' for n in names if n in PRIVILEGED)
    runtime = ''.join(f'        <permission name="android.permission.{n}" fixed="false"/>\n' for n in names if n in RUNTIME)
    return {
        f'privapp-permissions-{PACKAGE}.xml':
            f'<?xml version="1.0" encoding="utf-8"?>\n<!-- jaxels launcher: privileged permissions -->\n<permissions>\n'
            f'    <privapp-permissions package="{PACKAGE}">\n{privileged}    </privapp-permissions>\n</permissions>\n',
        f'default-permissions-{PACKAGE}.xml':
            f'<?xml version="1.0" encoding="utf-8"?>\n<!-- jaxels listens and sees on its own screen: granted at first boot -->\n'
            f'<exceptions>\n    <exception package="{PACKAGE}">\n{runtime}    </exception>\n</exceptions>\n',
        f'sysconfig-{PACKAGE}.xml':
            f'<?xml version="1.0" encoding="utf-8"?>\n<!-- jaxels keeps listening and updating in the background, and hides the status bar -->\n'
            f'<config>\n    <allow-in-power-save package="{PACKAGE}"/>\n    <allow-in-data-usage-save package="{PACKAGE}"/>\n'
            f'    <hidden-api-whitelisted-app package="{PACKAGE}"/>\n</config>\n',
    }


def bluetooth_overlay():
    """installer/bluetooth-overlay as a signed resource overlay APK (signed with the release key; any key works for an
    overlay on the product partition)."""
    tools, build = sdk_tools(), ROOT / 'build' / 'bluetooth-overlay'
    src = INSTALLER / 'bluetooth-overlay'
    ks = WORK / 'spot-signing' / 'jaxels-spot.p12'
    password = ks.with_name(ks.stem + '-password.txt')
    if not ks.exists() or not password.exists():
        fail(f'release key not found at {ks}')
    build.mkdir(parents=True, exist_ok=True)
    for old in build.glob('*'):
        old.unlink()
    run(tools['aapt2'], 'compile', '--dir', src / 'res', '-o', build / 'res.zip')
    run(tools['aapt2'], 'link', '-I', tools['android.jar'], '--manifest', src / 'AndroidManifest.xml',
        '--min-sdk-version', 30, '--target-sdk-version', 30, '-o', build / 'unsigned.apk', build / 'res.zip')
    run(tools['zipalign'], '-p', '-f', 4, build / 'unsigned.apk', build / 'aligned.apk')
    run(tools['apksigner'], 'sign', '--ks', ks, '--ks-key-alias', 'jaxels', '--ks-pass', f'file:{password}',
        '--min-sdk-version', 30, '--v4-signing-enabled', 'false', '--out', build / 'AxelBluetooth.apk', build / 'aligned.apk')
    return build / 'AxelBluetooth.apk'


def bootanimation():
    desc = BOOT / 'desc.txt'
    if not desc.exists():
        fail('no boot animation; run tools/render_bootanimation.cjs first')
    target = ROOT / 'build' / 'bootanimation.zip'
    # Android plays boot animations straight out of the zip, so every entry must be stored, not compressed.
    with zipfile.ZipFile(target, 'w') as z:
        z.writestr(entry('desc.txt', False), lf(desc))
        for part in sorted(p for p in BOOT.iterdir() if p.is_dir()):
            for frame in sorted(part.glob('*.png')):
                z.writestr(entry(f'{part.name}/{frame.name}', False), frame.read_bytes())
    return target


def binary(mode):
    script = lf(INSTALLER / 'update-binary')
    if not script.startswith(b'#!/sbin/sh\n') or b'\nMODE=install\n' not in script:
        fail('installer/update-binary is not in the expected shape')
    return script.replace(b'\nMODE=install\n', f'\nMODE={mode}\n'.encode(), 1)


def meta(z, mode):
    z.writestr(entry('META-INF/com/google/android/update-binary', mode=0o755), binary(mode))
    z.writestr(entry('META-INF/com/google/android/updater-script'), b'#jaxels: the work is done by update-binary\n')


def main():
    apk = DIST / 'jaxels-spot.apk'
    if not apk.exists():
        fail('no dist/jaxels-spot.apk; run tools/build_apk.py first')
    version = json.loads((DIST / 'jaxels-spot.json').read_text(encoding='utf-8'))['versionName']
    names = permissions(apk)
    anim = bootanimation()
    overlay = bluetooth_overlay()

    flash = DIST / f'jaxels-spot-flash-{version}.zip'
    with zipfile.ZipFile(apk) as src, zipfile.ZipFile(flash, 'w') as z:
        meta(z, 'install')
        z.writestr(entry('files/JaxelsSpot.apk', False), apk.read_bytes())
        libs = [i for i in src.infolist() if i.filename.startswith('lib/armeabi-v7a/') and i.filename.endswith('.so')]
        if not any(i.filename.endswith('/libjxnode.so') for i in libs):
            fail('the APK has no Node runtime')
        for info in libs:
            z.writestr(entry('files/lib/' + info.filename.rsplit('/', 1)[1]), src.read(info))
        for name, text in xml_files(names).items():
            z.writestr(entry('files/' + name), text.encode())
        z.writestr(entry('files/bootanimation.zip', False), anim.read_bytes())
        z.writestr(entry('files/mtk-kpd.kl'), lf(INSTALLER / 'mtk-kpd.kl'))
        z.writestr(entry('files/50-jaxels.sh', mode=0o755), lf(INSTALLER / '50-jaxels.sh'))
        z.writestr(entry('files/bluetooth.patch'), lf(INSTALLER / 'bluetooth.patch'))
        z.writestr(entry('files/bluetooth-vendor.patch'), lf(INSTALLER / 'bluetooth-vendor.patch'))
        z.writestr(entry('files/android.hardware.bluetooth_le.xml'), lf(INSTALLER / 'android.hardware.bluetooth_le.xml'))
        z.writestr(entry('files/AxelBluetooth.apk', False), overlay.read_bytes())

    uninstall = DIST / 'jaxels-spot-uninstall.zip'
    with zipfile.ZipFile(uninstall, 'w') as z:
        meta(z, 'uninstall')

    print(f'{flash.name}: {flash.stat().st_size / 1e6:.1f} MB ({len(libs)} runtime libraries, '
          f'{sum(n in PRIVILEGED for n in names)} privileged permissions whitelisted)')
    print(f'{uninstall.name}: {uninstall.stat().st_size} bytes')


if __name__ == '__main__':
    main()
