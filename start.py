"""Run with Python 3.11+ and Node.js 22.12+ installed."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
from urllib.request import build_opener, ProxyHandler
import venv
import webbrowser

ROOT = Path(__file__).resolve().parent
URL = 'http://127.0.0.1:8765'
ENV = ROOT / '.venv'
PYTHON = ENV / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
HTTP = build_opener(ProxyHandler({}))


def running():
    try:
        with HTTP.open(URL + '/api/status', timeout=0.5) as response:
            data = json.load(response)
            return isinstance(data, dict) and {'ready', 'detail', 'yolo', 'avatars'} <= data.keys()
    except (OSError, ValueError, TypeError):
        return False


def launch_browser():
    for _ in range(200):
        if running():
            webbrowser.open(URL)
            break
        time.sleep(0.15)


def signature(files):
    h = hashlib.sha256()
    for item in sorted(files):
        if item.is_file():
            h.update(item.relative_to(ROOT).as_posix().encode())
            h.update(item.read_bytes())
    return h.hexdigest()


def prepare():
    if not PYTHON.exists():
        if sys.version_info < (3, 11):
            raise SystemExit("Please install Python 3.11 or 3.12.")
        venv.create(ENV, with_pip=True)
    stamp = ENV / 'requirements.hash'
    dependencies = signature([ROOT/'requirements.txt'])
    if not stamp.exists() or stamp.read_text() != dependencies:
        subprocess.run([str(PYTHON), '-m', 'pip', 'install', '-r', 'requirements.txt'], check=True)
        stamp.write_text(dependencies)

    lock = signature([ROOT/'package-lock.json', ROOT/'package.json'])
    packages = ROOT / 'node_modules' / '.motionmirror'
    built = ENV / 'frontend.hash'
    bundle = signature([ROOT/'index.html', ROOT/'vite.config.ts', ROOT/'tsconfig.json',
                        *(ROOT/'src').rglob('*'), *(ROOT/'public').rglob('*')]) + lock
    if not (ROOT/'dist/index.html').exists() or not built.exists() or built.read_text() != bundle:
        npm = shutil.which('npm.cmd' if os.name == 'nt' else 'npm')
        if not npm:
            raise SystemExit('Node.js 22.12+ with npm is required for the first build.')
        if not packages.exists() or packages.read_text() != lock:
            subprocess.run([npm, 'ci', '--no-fund', '--no-audit'], check=True)
            packages.write_text(lock)
        subprocess.run([npm, 'run', 'build'], check=True)
        built.write_text(bundle)


def main():
    os.chdir(ROOT)
    browser = '--no-browser' not in sys.argv
    if '--build' not in sys.argv and running():
        print(URL)
        if browser:
            webbrowser.open(URL)
        return
    prepare()
    if '--build' in sys.argv:
        return
    if browser:
        threading.Thread(target=launch_browser, daemon=True).start()
    print('MotionMirror  ' + URL, flush=True)
    try:
        raise SystemExit(subprocess.call([str(PYTHON), '-B', '-m', 'backend.server']))
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
