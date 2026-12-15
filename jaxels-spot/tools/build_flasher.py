"""Builds the web flasher into one file: dist/jaxels-spot-flasher.html (opened straight from disk in Chrome or Edge,
or from any https page). Each module of flasher/src becomes a block whose exports the next ones take.

  py -3 -I tools/build_flasher.py
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC, PAGE, OUT = ROOT / 'flasher' / 'src', ROOT / 'flasher' / 'page.html', ROOT / 'dist' / 'jaxels-spot-flasher.html'
ORDER = ['usb', 'zip', 'checks', 'fastboot', 'adb', 'twrp', 'led', 'app']

def module(name):
    code = (SRC / f'{name}.mjs').read_text(encoding='utf-8')
    code = re.sub(r"^import \{([^}]*)\} from '\./(\w+)\.mjs';$", lambda m: f'const {{{m.group(1)}}} = mod_{m.group(2)};', code, flags=re.M)
    if re.search(r'^import ', code, re.M): raise SystemExit(f'{name}.mjs: unexpected import')
    exported = re.findall(r'^export (?:async function|function|const|class) (\w+)', code, re.M)
    code = re.sub(r'^export ', '', code, flags=re.M)
    return f'const mod_{name} = (() => {{\n{code}\nreturn {{ {", ".join(exported)} }};\n}})();\n'

page = PAGE.read_text(encoding='utf-8')
OUT.write_text(page.replace('/*MODULES*/', '\n'.join(module(n) for n in ORDER)), encoding='utf-8', newline='\n')
print(f'{OUT.name}: {OUT.stat().st_size // 1024} KB')
