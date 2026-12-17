"""Contact sheet(s): python sheet.py <out.png> <cols> [<perSheet>|all] <images...>"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

out = Path(sys.argv[1])
cols = int(sys.argv[2])
per = int(sys.argv[3]) if sys.argv[3] != "all" else 0
files = [Path(p) for p in sys.argv[4:]]
if not per:
    per = len(files)
tw, th, pad = 480, 270, 6
suffixes = list(out.suffixes)
stem = out.name[: -len("".join(suffixes))] if suffixes else out.name
for si in range(0, len(files), per):
    chunk = files[si : si + per]
    rows = (len(chunk) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * (tw + pad) + pad, rows * (th + pad) + pad), "white")
    d = ImageDraw.Draw(sheet)
    for i, f in enumerate(chunk):
        im = Image.open(f).convert("RGB")
        im.thumbnail((tw, th), Image.LANCZOS)
        x = pad + (i % cols) * (tw + pad)
        y = pad + (i // cols) * (th + pad)
        sheet.paste(im, (x, y))
        d.rectangle([x, y, x + 100, y + 18], fill=(0, 0, 0))
        d.text((x + 3, y + 3), f.stem[:18], fill=(255, 255, 255))
    target = out if len(files) <= per else out.with_name(f"{stem}_{si // per + 1}{out.suffix}")
    target.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(target)
    print(target, sheet.size)
