"""Builds the jaxels launcher APK for the Echo Spot without Gradle.

  py -3 -I tools/build_apk.py [--runtime DIR] [--frames DIR] [--wake DIR] [--keystore FILE] [--out DIR]

Inputs:
  launcher/          AndroidManifest.xml, java/, res/
  version.json       versionName and versionCode (raise versionCode for every release, or the Spot ignores it)
  ../pc-simulator/   the brain: server.mjs, lib/, public/ (packed into assets/brain.zip)
  --runtime          Node runtime for armeabi-v7a from tools/node_runtime.py (default ../../work/spot-runtime/armeabi-v7a)
  --frames           loading-light PNGs for assets/boot/loop (default build/bootanimation/part1 from
                     tools/render_bootanimation.cjs; without them the launcher draws the lights itself)
  --wake             the wake word (default ../../work/oww-downloads): onnxruntime-android-*.aar from Maven Central,
                     openWakeWord's melspectrogram.onnx and embedding_model.onnx (its release v0.5.1) and the word models (hey_computer.onnx, computer_v2.onnx)
  --keystore         release key (default ../../work/spot-signing/jaxels-spot.p12, created on first build).
                     Keep it and its password file backed up and out of the repo: the Spot only accepts updates
                     signed with the key it was flashed with.

Outputs dist/jaxels-spot.apk and dist/jaxels-spot.json (the release metadata the Spot's updater reads).
Needs the Android SDK (platforms;android-30 and build-tools) and a JDK 17 or newer.
"""
import argparse
import hashlib
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LAUNCHER = ROOT / 'launcher'
BRAIN = ROOT.parent / 'pc-simulator'
WORK = ROOT.parent.parent / 'work'
PACKAGE = 'com.jaxels.spot'
REPO = 'jaxels1/axel-spot'
ABI = 'armeabi-v7a'
WAKE_MODELS = ('hey_computer.onnx', 'computer_v2.onnx', 'alexa.onnx', 'jarvis.onnx', 'hey_nabu.onnx', 'ok_nabu.onnx', 'ok_computer.onnx',
               'hey_friday.onnx', 'hey_house.onnx', 'wheatley.onnx', 'glados.onnx', 'marvin.onnx', 'hey_axel.onnx')  # WakeWord.WORDS
EPOCH = (1980, 1, 1, 0, 0, 0)  # fixed timestamps: the same inputs give the same APK

# The brain is whitelisted file by file so nothing personal (keys, chats, memory) can slip into a public release.
BRAIN_FILES = ['server.mjs', 'package.json']
BRAIN_DIRS = {'lib': ('.mjs', '.py'), 'public': ('.mjs', '.html', '.css', '.svg', '.png', '.gif', '.json', '.woff2', '.wasm')}
SECRET_PATTERNS = [re.compile(rb'AIza[0-9A-Za-z_\-]{35}'), re.compile(rb'sk-[A-Za-z0-9]{20,}'),
                   re.compile(rb'gh[pousr]_[A-Za-z0-9]{30,}'), re.compile(rb'-----BEGIN [A-Z ]*PRIVATE KEY-----')]
# The one private key the brain may carry: AirPlay's public AirPort key (published in 2011, in every open AirPlay
# receiver; see lib/airplay-key.mjs). Only that file, and only with exactly these contents.
KNOWN_PUBLIC_KEYS = {'lib/airplay-key.mjs': '9706f921cf0c3651f28c492f9e2e081a8650fd9b95f3c9554085c165fca4d9b1'}
AIRPLAY_NOTICE = '''

AirPlay (lib/airplay-key.mjs): the AirPort RSA key, from shairport-sync's common.c, https://github.com/mikebrady/shairport-sync
Copyright (c) James Laird 2013. Further changes and additions (c) Mike Brady 2014--2026. All rights reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

ALAC decoding (lib/alac.mjs) follows Apple's open-source ALAC decoder, https://github.com/macosforge/alac
Copyright (c) 2011 Apple Inc. Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0).
lib/alac.mjs is a JavaScript rewrite of its decoding steps (adaptive Golomb decoding, the adaptive predictor, stereo
un-mixing), not a copy of its files.

Doom (public/doom/doom.wasm) is doomgeneric, https://github.com/ozkl/doomgeneric (from id Software's Doom source and
Chocolate Doom), built by tools/build_doom.py with this project's platform layer, doom/doomgeneric_axel.c.
Licensed under the GNU General Public License, version 2: https://www.gnu.org/licenses/old-licenses/gpl-2.0.html
The game's data, the shareware episode, is not included: the Spot fetches it from id Software's archive when asked.
'''


def fail(message):
    sys.exit(f'build_apk: {message}')


def run(*args, **kwargs):
    result = subprocess.run([str(a) for a in args], capture_output=True, text=True, **kwargs)
    if result.returncode:
        fail(f'{Path(str(args[0])).name} failed:\n{result.stdout}{result.stderr}')
    return result.stdout


def spotify_part(folder):
    """librespot for the Spot from the jaxels1/spot-librespot-build run: (binary bytes, licence text), or None."""
    binary, digest, licence = folder / 'librespot', folder / 'librespot.sha256', folder / 'LICENSE-librespot'
    if not binary.exists():
        return None
    data = binary.read_bytes()
    if digest.exists() and digest.read_text(encoding='ascii').split()[0] != hashlib.sha256(data).hexdigest():
        fail(f'{binary} does not match {digest.name}')
    if data[:4] != b'\x7fELF' or data[18] != 40:  # an ELF for 32-bit ARM
        fail(f'{binary} is not a 32-bit ARM program')
    return data, licence.read_text(encoding='utf-8') if licence.exists() else 'MIT License'


def wake_parts(folder, build):
    """The wake word: ONNX Runtime (its Java classes and native libraries for the Spot) and openWakeWord's models,
    its two shared ones and the word's own (assets/wake/)."""
    def one(pattern):
        found = sorted(folder.glob(pattern))
        if not found:
            fail(f'{folder} has no {pattern}: download it first (see --wake)')
        return found[-1]
    aar = one('onnxruntime-android-*.aar')
    jar, libs = build / f'{aar.stem}.jar', {}
    with zipfile.ZipFile(aar) as z:
        jar.write_bytes(z.read('classes.jar'))
        for name in z.namelist():
            if name.startswith(f'jni/{ABI}/') and name.endswith('.so'):
                libs[Path(name).name] = z.read(name)
    if set(libs) != {'libonnxruntime.so', 'libonnxruntime4j_jni.so'}:
        fail(f'expected libonnxruntime.so and libonnxruntime4j_jni.so for {ABI}, found {sorted(libs)}')
    models = {name: one(name).read_bytes() for name in ('melspectrogram.onnx', 'embedding_model.onnx', *WAKE_MODELS, 'stop.jxw')}
    notices = '\n'.join([
        '', '', f'---- Wake word: ONNX Runtime ({aar.stem}), openWakeWord models, {", ".join(WAKE_MODELS)} ----',
        'ONNX Runtime: Copyright Microsoft Corporation, MIT License, https://github.com/microsoft/onnxruntime',
        'openWakeWord melspectrogram.onnx and embedding_model.onnx (release v0.5.1): Copyright David Scripka,',
        'Apache License 2.0, https://github.com/dscripka/openWakeWord (https://www.apache.org/licenses/LICENSE-2.0)',
        'hey_computer.onnx ("hey computer"): trained for jaxels with the openWakeWord training notebook, Dec 2026',
        'hey_axel.onnx ("hey axel"): trained for Axel with the openWakeWord training notebook, Dec 2026; its training',
        'data includes openWakeWord\'s ACAV100M features (CC BY-NC-SA 4.0), so this model is for non-commercial use',
        'computer_v2.onnx, jarvis.onnx (its jarvis_v2), hey_nabu.onnx (hey_nabu_v2), ok_nabu.onnx, ok_computer.onnx,',
        'hey_friday.onnx, hey_house.onnx, wheatley.onnx, glados.onnx, marvin.onnx (marvin_v2): Home Assistant wake words',
        'community collection, Copyright (c) 2023 Florian Wartner, MIT License,',
        'https://github.com/fwartner/home-assistant-wakewords-collection',
        'alexa.onnx (its alexa_v1): the same collection, Apache License 2.0 (its en/alexa/LICENSE and NOTICE)',
        'stop.jxw ("stop" with no wake word): the weights of microWakeWord’s "stop" model (stop.tflite, release "stop"),',
        'Copyright Kevin Ahrendt, Apache License 2.0, https://github.com/kahrendt/microWakeWord; rewritten as plain numbers',
        'for StopWord.java, which also follows TensorFlow Lite’s micro audio frontend and integer kernels (Copyright The',
        'TensorFlow Authors, Apache License 2.0, https://github.com/tensorflow/tensorflow) and KISS FFT in fixed point',
        '(Copyright (c) 2003-2010 Mark Borgerding, BSD-3-Clause, https://github.com/mborgerding/kissfft).', ''])
    return jar, libs, models, notices


def sdk_tools():
    sdk = Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT')
               or Path(os.environ.get('LOCALAPPDATA', '')) / 'Android' / 'Sdk')
    platform = sdk / 'platforms' / 'android-30' / 'android.jar'
    if not platform.exists():
        fail(f'Android platform 30 not found under {sdk} (set ANDROID_HOME)')
    versions = sorted((p for p in (sdk / 'build-tools').iterdir() if p.is_dir()),
                      key=lambda p: [int(n) if n.isdigit() else 0 for n in re.split(r'[.\-]', p.name)])
    if not versions:
        fail('no Android build-tools installed')
    bt = versions[-1]
    windows = os.name == 'nt'
    tool = lambda name, script=False: bt / (name + ('.bat' if script and windows else '.exe' if windows else ''))
    return {'android.jar': platform, 'aapt2': tool('aapt2'), 'd8': tool('d8', True), 'zipalign': tool('zipalign'),
            'apksigner': tool('apksigner', True)}


def jdk_tool(name):
    home = os.environ.get('JAVA_HOME')
    if not home:
        out = subprocess.run(['java', '-XshowSettings:properties', '-version'], capture_output=True, text=True).stderr
        match = re.search(r'java\.home = (.+)', out)
        home = match and match.group(1).strip()
    exe = Path(home or '') / 'bin' / (name + ('.exe' if os.name == 'nt' else ''))
    if not exe.exists():
        found = shutil.which(name)
        if not found:
            fail(f'{name} not found; install a JDK 17+ or set JAVA_HOME')
        return Path(found)
    return exe


def entry(name, compress):
    info = zipfile.ZipInfo(name, EPOCH)
    info.compress_type = zipfile.ZIP_DEFLATED if compress else zipfile.ZIP_STORED
    info.external_attr = 0o644 << 16
    return info


def pack_brain(target):
    files = [BRAIN / f for f in BRAIN_FILES]
    for folder, suffixes in BRAIN_DIRS.items():
        files += sorted(p for p in (BRAIN / folder).rglob('*') if p.is_file() and p.suffix.lower() in suffixes)
    for f in files:
        if not f.exists():
            fail(f'brain file missing: {f}')
        data = f.read_bytes()
        known = KNOWN_PUBLIC_KEYS.get(f.relative_to(BRAIN).as_posix())
        if known and hashlib.sha256(data).hexdigest() == known:
            continue
        for pattern in SECRET_PATTERNS:
            if pattern.search(data):
                fail(f'{f.relative_to(BRAIN)} looks like it contains a secret; refusing to package it')
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in files:
            z.writestr(entry(f.relative_to(BRAIN).as_posix(), True), f.read_bytes())
    return len(files)


def keystore(path):
    password = path.with_name(path.stem + '-password.txt')
    if path.exists():
        if not password.exists():
            fail(f'{password} is missing; the keystore cannot be opened without it')
        return path, password
    path.parent.mkdir(parents=True, exist_ok=True)
    password.write_text(secrets.token_urlsafe(24), encoding='ascii')
    run(jdk_tool('keytool'), '-genkeypair', '-keystore', path, '-storetype', 'PKCS12', '-alias', 'jaxels',
        '-keyalg', 'RSA', '-keysize', '3072', '-validity', '36500', '-dname', 'CN=jaxels spot',
        f'-storepass:file', password)
    print(f'created release key {path}\n  back up it and {password.name}: updates must be signed with this key')
    return path, password


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--runtime', type=Path, default=WORK / 'spot-runtime' / ABI)
    parser.add_argument('--frames', type=Path, default=ROOT / 'build' / 'bootanimation' / 'part1')
    parser.add_argument('--wake', type=Path, default=WORK / 'oww-downloads')
    parser.add_argument('--spotify', type=Path, default=WORK / 'librespot-artifact' / 'librespot-armv7-android30')
    parser.add_argument('--keystore', type=Path, default=Path(os.environ.get('JAXELS_KEYSTORE') or WORK / 'spot-signing' / 'jaxels-spot.p12'))
    parser.add_argument('--out', type=Path, default=ROOT / 'dist')
    args = parser.parse_args()

    version = json.loads((ROOT / 'version.json').read_text(encoding='utf-8'))
    # The repository README names the current release; every build sets it from version.json, so it never goes stale.
    readme = ROOT.parent / 'README.md'
    if readme.exists():
        text = readme.read_text(encoding='utf-8')
        fresh = re.sub(r'The current one is v[0-9.]+ \(beta\)\.', f"The current one is v{version['versionName']} (beta).", text)
        if fresh != text:
            readme.write_text(fresh, encoding='utf-8', newline='\n')
            print(f"  README: current version set to v{version['versionName']}")
    code, name = int(version['versionCode']), str(version['versionName'])
    tools = sdk_tools()
    build = ROOT / 'build' / 'apk'
    shutil.rmtree(build, ignore_errors=True)
    gen, classes = build / 'gen', build / 'classes'
    for d in (gen, classes):
        d.mkdir(parents=True)

    libs = sorted(args.runtime.glob('lib*.so'))
    if not any(p.name == 'libjxnode.so' for p in libs):
        fail(f'no Node runtime in {args.runtime}; run tools/node_runtime.py build first')
    frames = sorted(args.frames.glob('*.png')) if args.frames.is_dir() else []

    # Generated constants.
    info = gen / 'com' / 'jaxels' / 'spot' / 'BuildInfo.java'
    info.parent.mkdir(parents=True)
    info.write_text(f'package {PACKAGE};\n\n/** Generated by tools/build_apk.py. */\nfinal class BuildInfo {{\n'
                    f'    static final int VERSION_CODE = {code};\n    static final String VERSION_NAME = {json.dumps(name)};\n'
                    f'    static final String REPO = {json.dumps(REPO)};\n    private BuildInfo() {{ }}\n}}\n', encoding='utf-8')

    # Resources and manifest.
    run(tools['aapt2'], 'compile', '--dir', LAUNCHER / 'res', '-o', build / 'res.zip')
    base = build / 'base.apk'
    run(tools['aapt2'], 'link', '-I', tools['android.jar'], '--manifest', LAUNCHER / 'AndroidManifest.xml',
        '--java', gen, '--version-code', code, '--version-name', name, '--min-sdk-version', 30,
        '--target-sdk-version', 30, '-o', base, build / 'res.zip')

    wake_jar, wake_libs, wake_models, wake_notices = wake_parts(args.wake, build)
    spotify = spotify_part(args.spotify)

    # Java to dex.
    sources = sorted(gen.rglob('*.java')) + sorted((LAUNCHER / 'java').rglob('*.java'))
    run(jdk_tool('javac'), '--release', '17', '-encoding', 'UTF-8', '-Xlint:-options', '-classpath', os.pathsep.join(map(str, [tools['android.jar'], wake_jar])),
        '-d', classes, *sources)
    jar = build / 'classes.jar'
    with zipfile.ZipFile(jar, 'w') as z:
        for c in sorted(classes.rglob('*.class')):
            z.write(c, c.relative_to(classes).as_posix())
    dex = build / 'dex'
    dex.mkdir()
    run(tools['d8'], '--release', '--min-api', 30, '--lib', tools['android.jar'], '--output', dex, jar, wake_jar)

    brain = build / 'brain.zip'
    count = pack_brain(brain)

    # Assemble. resources.arsc must stay uncompressed (and aligned, by zipalign) for Android 11 to install the APK.
    unsigned = build / 'unsigned.apk'
    with zipfile.ZipFile(base) as src, zipfile.ZipFile(unsigned, 'w') as out:
        for item in src.infolist():
            data = src.read(item)
            out.writestr(entry(item.filename, item.filename != 'resources.arsc' and item.compress_type != zipfile.ZIP_STORED), data)
        out.writestr(entry('classes.dex', True), (dex / 'classes.dex').read_bytes())
        out.writestr(entry('assets/brain.zip', False), brain.read_bytes())
        for f in frames:
            out.writestr(entry(f'assets/boot/loop/{f.name}', False), f.read_bytes())
        notices = args.runtime / 'THIRD_PARTY_NOTICES.txt'
        if not notices.exists():
            fail(f'{notices} is missing; rebuild the runtime with tools/node_runtime.py build')
        spotify_notice = b''
        if spotify:
            spotify_notice = ('\n\nlibrespot (Spotify Connect, libjxspotify.so), https://github.com/librespot-org/librespot\n'
                              + spotify[1]).encode('utf-8')
            out.writestr(entry(f'lib/{ABI}/libjxspotify.so', True), spotify[0])
        out.writestr(entry('assets/THIRD_PARTY_NOTICES.txt', True), notices.read_bytes() + wake_notices.encode('utf-8') + spotify_notice + AIRPLAY_NOTICE.encode('utf-8'))
        for model_name, data in wake_models.items():
            out.writestr(entry(f'assets/wake/{model_name}', True), data)
        for lib in libs:
            out.writestr(entry(f'lib/{ABI}/{lib.name}', True), lib.read_bytes())
        for lib_name, data in sorted(wake_libs.items()):
            out.writestr(entry(f'lib/{ABI}/{lib_name}', True), data)
    aligned = build / 'aligned.apk'
    run(tools['zipalign'], '-p', '-f', '4', unsigned, aligned)

    ks, password = keystore(args.keystore)
    args.out.mkdir(parents=True, exist_ok=True)
    apk = args.out / 'jaxels-spot.apk'
    run(tools['apksigner'], 'sign', '--ks', ks, '--ks-key-alias', 'jaxels', '--ks-pass', f'file:{password}',
        '--min-sdk-version', 30, '--v4-signing-enabled', 'false', '--out', apk, aligned)
    certs = run(tools['apksigner'], 'verify', '--verbose', '--print-certs', apk)
    run(tools['zipalign'], '-c', '-p', '4', apk)
    cert = re.search(r'certificate SHA-256 digest: ([0-9a-f]+)', certs)

    digest = hashlib.sha256(apk.read_bytes()).hexdigest()
    meta = {'versionCode': code, 'versionName': name, 'apk': apk.name, 'sha256': digest, 'size': apk.stat().st_size,
            'certificateSha256': cert.group(1) if cert else None}
    (args.out / 'jaxels-spot.json').write_text(json.dumps(meta, indent=2) + '\n', encoding='utf-8')
    print(f'jaxels-spot {name} ({code}): {apk} {apk.stat().st_size / 1e6:.1f} MB')
    print(f'  Spotify Connect: {"librespot " + str(len(spotify[0]) // 1_000_000) + " MB" if spotify else "not included (no --spotify build)"}')
    print(f'  brain files {count}, native libs {len(libs) + len(wake_libs)}, loading frames {len(frames)}, wake models {", ".join(WAKE_MODELS)}')
    print(f'  sha256 {digest}')


if __name__ == '__main__':
    main()
