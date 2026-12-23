"""Bridge to the single ffmpeg resolver in _ffmpeg.mjs.

Avoids a second copy of the resolution logic (which caused the original drift).
Lazy + cached: importing tts.py/mix.py never spawns a subprocess.
"""
import shutil
import subprocess
import sys
from pathlib import Path

_CACHE = {}
_MJS = Path(__file__).with_name("_ffmpeg.mjs")


def _resolve(name):
    if name in _CACHE:
        return _CACHE[name]
    node = shutil.which("node")
    if node:
        r = subprocess.run([node, str(_MJS), "--print", name], capture_output=True, text=True)
        if r.returncode == 0 and r.stdout.strip():
            _CACHE[name] = r.stdout.strip()
            return _CACHE[name]
        msg = (r.stderr or r.stdout or "unknown resolver error").strip()
        raise RuntimeError(f"cannot resolve {name} via _ffmpeg.mjs: {msg}")
    # Last resort: node unavailable. Keep old behavior with an explicit warning.
    print(f"ffmpeg resolver: node unavailable; falling back to bare '{name}' on PATH", file=sys.stderr)
    _CACHE[name] = name
    return name


def ffmpeg_bin():
    return _resolve("ffmpeg")


