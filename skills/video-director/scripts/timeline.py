"""Build frame-accurate timeline.json from narration gaps + measured clip durations."""
import argparse
import json
import re
from pathlib import Path


def norm(s: str) -> str:
    return re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]", "", s)


TRAILING_PERIOD = re.compile(r"。+([”’」』）】》〉]*)$")


def display_text(part: str) -> str:
    """Subtitle display text: drop trailing full stops (。), keep other marks.

    Only the full-width Chinese period is stripped, so punctuation that carries
    meaning (？ ！ … etc.) and ASCII code tokens (return 0;, e.g., stdio.h) are
    preserved. Closing quotes/brackets after the period are kept.
    """
    s = part.strip()
    stripped = TRAILING_PERIOD.sub(r"\1", s)
    return stripped if stripped else s


def segments(ln, words, start, dur):
    parts = ln["text"].split("|")
    if len(parts) == 1:
        return [{"text": display_text(parts[0]), "start": start, "end": start + dur}]
    read_parts = ln["read"].split("|")
    assert len(read_parts) == len(parts), f"{ln['id']}: '|' count differs between text and read"
    cum, total = [], 0
    for w in words:
        total += len(norm(w["text"]))
        cum.append(total)
    cuts, acc = [], 0
    for i, rp in enumerate(read_parts):
        acc += len(norm(rp))
        if i == len(read_parts) - 1:
            cuts.append(dur)
        else:
            k = next((j for j, c in enumerate(cum) if c > acc), len(cum) - 1)
            cuts.append(words[k]["f"] + 1 if words else int(dur * (i + 1) / len(parts)))
    res = []
    for i, part in enumerate(parts):
        s = start + (cuts[i - 1] if i > 0 else 0)
        e = start + (cuts[i] if i < len(parts) - 1 else dur)
        res.append({"text": display_text(part), "start": s, "end": e})
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", default=".")
    args = ap.parse_args()
    root = Path(args.project).resolve()
    pj = json.loads((root / "project.json").read_text(encoding="utf-8"))
    fps = int(pj.get("fps", 30))
    tail = float(pj.get("tailSeconds", 3.5))
    refs = float(pj.get("referencesSeconds", 0))
    if refs < 0:
        raise SystemExit("timeline: project.json referencesSeconds must be non-negative")
    narr = json.loads((root / "src/data/narration.json").read_text(encoding="utf-8"))
    vo = json.loads((root / "src/data/vo.json").read_text(encoding="utf-8"))
    prev_end = 0
    lines = []
    for ln in narr:
        if ln["id"] not in vo:
            raise SystemExit(f"timeline: no voice clip for {ln['id']} (run tts)")
        dur = vo[ln["id"]]["dur"]
        gap = float(ln.get("gap", 0.4))
        if gap < 0:
            raise SystemExit(f"timeline: {ln['id']} gap must be non-negative")
        # Gap and duration are converted to frames independently so every pause
        # is exactly round(gap*fps) frames; accumulating seconds in float made
        # identical gaps land on 5/6/7 frames (audible rhythm jitter).
        start = prev_end + round(gap * fps)
        d = round(dur * fps)
        words = [{"f": round(w["t"] * fps), "d": max(1, round(w["d"] * fps)), "text": w["text"]} for w in vo[ln["id"]]["words"]]
        line = {
            "id": ln["id"],
            "sec": ln.get("sec", 0),
            "text": ln["text"].replace("|", ""),
            "start": start,
            "dur": d,
            "end": start + d,
            "words": words,
            "subs": segments(ln, words, start, d),
        }
        # Semantic character timeline: pass the narration structure through to
        # timeline.json (cues.ts reads timeline.json). Frames stay relative to
        # the cue start, like words. check.mjs validates structure/semantics.
        if ln.get("explainChars") is True:
            line["explainChars"] = True
        if "codeChars" in ln:
            line["codeChars"] = ln["codeChars"]
        if "char_timeline" in ln:
            line["char_timeline"] = ln["char_timeline"]
        lines.append(line)
        prev_end = start + d
    refs_frames = round(refs * fps)
    total = prev_end + round(tail * fps) + refs_frames
    out = {
        "fps": fps,
        "totalFrames": total,
        "referencesSeconds": refs,
        "referencesFrames": refs_frames,
        "lines": lines,
    }
    (root / "src/data/timeline.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print(
        f"timeline: {len(lines)} lines, {total} frames = {total / fps:.2f}s "
        f"(tail {tail}s + references {refs}s)"
    )


if __name__ == "__main__":
    main()
