"""Collect all characters that may be rendered, for deterministic font loading."""
import argparse
import json
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("--project", default=".")
args = ap.parse_args()
root = Path(args.project).resolve()
chars = set(chr(c) for c in range(0x20, 0x7F))
for p in list((root / "src").rglob("*")) + [root / "project.json"]:
    if not p.is_file():
        continue
    if p.name == "charset.json" or p.suffix not in (".ts", ".tsx", ".json", ".css", ".md", ".mjs"):
        continue
    text = p.read_text(encoding="utf-8", errors="ignore")
    chars.update(ch for ch in text if ord(ch) > 0x7F and not ch.isspace())
s = "".join(sorted(chars))
(root / "src/data/charset.json").write_text(json.dumps({"text": s}, ensure_ascii=False), encoding="utf-8")
print(f"charset: {len(s)} chars")
