#!/usr/bin/env python
"""Pixel-proxy metrics for 960x540 video thumbnails (Pillow).

This is a PROXY signal, not a real device and not a per-element analysis:
it measures whole-frame luminance distribution, blank/pure-color frames,
overall contrast and border-edge density. It cannot judge per-element font
size, text bounding boxes or real readability — those stay UNVERIFIABLE and
are checked by looking at the thumbnails plus an independent visual review.

Usage:
  python frame_verify.py <image> [<image> ...]
Prints a JSON array (one object per image) to stdout, UTF-8.
"""
import json
import sys

from PIL import Image, ImageFilter

# Empirical, adjustable proxy thresholds. Not aesthetic hard rules.
THRESHOLDS = {
    "blank_std": 2.0,          # luma std below this -> blank / pure-color frame
    "low_contrast_std": 8.0,   # overall luma std below this -> low contrast
    "dark_mean": 18.0,
    "bright_mean": 240.0,
    "border_edge_density": 0.35,
    "edge_pixel": 60,          # FIND_EDGES response counted as an edge
    "border_band_ratio": 0.015,  # border band width as a ratio of the short side
}


def _pct(hist, total, p):
    target = total * p
    acc = 0
    for value, count in enumerate(hist):
        acc += count
        if acc >= target:
            return value
    return 255


def measure(path):
    with Image.open(path) as src:
        image = src.convert("RGB")
    width, height = image.size
    gray = image.convert("L")
    hist = gray.histogram()
    total = width * height

    mean = sum(i * c for i, c in enumerate(hist)) / total
    variance = sum(((i - mean) ** 2) * c for i, c in enumerate(hist)) / total
    std = variance ** 0.5
    p05 = _pct(hist, total, 0.05)
    p95 = _pct(hist, total, 0.95)
    near_mean = sum(c for i, c in enumerate(hist) if abs(i - mean) <= 6) / total

    edges = gray.filter(ImageFilter.FIND_EDGES)
    edge_hist = edges.histogram()
    edge_total = sum(c for i, c in enumerate(edge_hist) if i > THRESHOLDS["edge_pixel"])
    edge_density = edge_total / total

    band = max(2, int(round(min(width, height) * THRESHOLDS["border_band_ratio"])))
    border_total = 0
    border_edges = 0
    edge_data = edges.load()
    for y in range(height):
        for x in range(width):
            if x < band or y < band or x >= width - band or y >= height - band:
                border_total += 1
                if edge_data[x, y] > THRESHOLDS["edge_pixel"]:
                    border_edges += 1
    border_edge_density = border_edges / border_total if border_total else 0.0

    signals = []
    if std < THRESHOLDS["blank_std"]:
        signals.append("blank-or-pure-color")
    elif std < THRESHOLDS["low_contrast_std"]:
        signals.append("low-overall-contrast")
    if mean < THRESHOLDS["dark_mean"]:
        signals.append("very-dark-frame")
    if mean > THRESHOLDS["bright_mean"]:
        signals.append("very-bright-frame")
    if border_edge_density > THRESHOLDS["border_edge_density"]:
        signals.append("border-edge-density-high")

    notes = []
    if (width, height) != (960, 540):
        notes.append("not-960x540 (resize the thumbnail to 960x540 for the intended proxy)")

    return {
        "image": path,
        "width": width,
        "height": height,
        "meanLuma": round(mean, 2),
        "stdLuma": round(std, 2),
        "p05": p05,
        "p95": p95,
        "nearMeanRatio": round(near_mean, 4),
        "edgeDensity": round(edge_density, 4),
        "borderEdgeDensity": round(border_edge_density, 4),
        "signals": signals,
        "notes": notes,
        "proxy": True,
        "perElement": False,
        "thresholds": THRESHOLDS,
    }


def main(argv):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if len(argv) < 2:
        print("usage: python frame_verify.py <image> [<image> ...]", file=sys.stderr)
        return 2
    results = []
    for path in argv[1:]:
        results.append(measure(path))
    print(json.dumps(results, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except ImportError as exc:
        print(f"PILLOW_MISSING: {exc}", file=sys.stderr)
        sys.exit(3)
