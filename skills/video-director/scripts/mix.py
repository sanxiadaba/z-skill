"""Mix narration + sound effects + optional BGM into out/audio.wav (48 kHz stereo), then
normalise loudness / true peak. One output file only.

Reads:  project.json, src/data/timeline.json, src/data/audio-plan.json (optional), public/audio/**
Writes: out/audio.wav, out/audio-report.json
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from _ffmpeg import ffmpeg_bin

SR = 48000


def load(path):
    raw = subprocess.run(
        [ffmpeg_bin(), "-v", "error", "-i", str(path), "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"],
        check=True,
        capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype="<f4").reshape(-1, 2).astype(np.float64)


def measure(path):
    r = subprocess.run(
        [ffmpeg_bin(), "-hide_banner", "-nostats", "-i", str(path), "-af", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True,
        text=True,
    )
    txt = r.stderr
    i = re.findall(r"I:\s+(-?[0-9.]+)\s+LUFS", txt.split("Integrated loudness:")[-1])
    tp = re.findall(r"Peak:\s+(-?[0-9.]+)\s+dBFS", txt.split("True peak:")[-1])
    if not i or not tp:
        return None, None
    return float(i[-1]), float(tp[-1])


def loop_to(clip, n, xf_sec):
    if len(clip) >= n:
        return clip[:n].copy()
    xf = min(int(xf_sec * SR), len(clip) // 3)
    if xf <= 0:
        return np.tile(clip, (int(np.ceil(n / len(clip))), 1))[:n]
    out = clip.copy()
    k = np.linspace(0, 1, xf)[:, None]
    while len(out) < n:
        tail = out[-xf:] * np.cos(k * np.pi / 2)
        head = clip[:xf] * np.sin(k * np.pi / 2)
        out = np.concatenate([out[:-xf], tail + head, clip[xf:]])
    return out[:n]


def norm(s):
    return re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]", "", s)


def word_frames(line, word):
    """Frames where `word` is spoken, in spoken order.

    Use one normalized stream over every token. Preferring an exact token first
    would reorder occurrences when TTS splits a word across tokens (e.g. a
    two-character word spoken as "对数" + "组"). The template cues.ts and
    check.mjs use the same rule.
    """
    words = line.get("words") or []
    target = norm(word)
    if not target:
        return []
    toks = [norm(w["text"]) for w in words]
    starts, acc = [], 0
    for t in toks:
        starts.append(acc)
        acc += len(t)
    joined = "".join(toks)
    res, frm = [], 0
    while True:
        i = joined.find(target, frm)
        if i < 0:
            break
        wi = next((j for j, t in enumerate(toks) if t and starts[j] <= i < starts[j] + len(t)), -1)
        if wi < 0:
            frm = i + max(1, len(target))
            continue
        off = i - starts[wi]
        tlen = len(toks[wi])
        frame = line["start"] + words[wi]["f"]
        if off > 0 and words[wi].get("d"):
            frame += (int(words[wi]["d"]) * off) // tlen
        res.append(frame)
        frm = i + max(1, len(target))
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", default=".")
    args = ap.parse_args()
    root = Path(args.project).resolve()
    pj = json.loads((root / "project.json").read_text(encoding="utf-8"))
    tl = json.loads((root / "src/data/timeline.json").read_text(encoding="utf-8"))
    fps = int(pj.get("fps", 30))
    total_frames = int(tl["totalFrames"])
    n_total = int(round(total_frames / fps * SR))
    mix = pj.get("mix", {})
    vo_vol = float(mix.get("voVolume", 1.5))
    sfx_vol = float(mix.get("sfxVolume", 1.0))
    loud = pj.get("loudness", {})
    target = float(loud.get("targetLufs", -16.0))
    max_tp = float(loud.get("maxTruePeakDb", -1.0))

    # ---- narration ----
    vo_track = np.zeros((n_total, 2))
    for l in tl["lines"]:
        p = root / "public/audio/vo" / f"{l['id']}.wav"
        if not p.exists():
            raise SystemExit(f"mix: missing voice clip {p} (run tts.py)")
        clip = load(p)
        at = int(round(l["start"] / fps * SR))
        end = min(n_total, at + len(clip))
        if end > at:
            vo_track[at:end] += clip[: end - at] * vo_vol

    # ---- sound effects (audio-plan.json entries) ----
    sfx_track = np.zeros((n_total, 2))
    plan_path = root / "src/data/audio-plan.json"
    plan = json.loads(plan_path.read_text(encoding="utf-8")) if plan_path.exists() else []
    errors = []
    for idx, e in enumerate(plan):
        try:
            if "at" in e:
                at = float(e["at"])
            elif "cue" in e:
                l = next((x for x in tl["lines"] if x["id"] == e["cue"]), None)
                if l is None:
                    raise ValueError(f"unknown cue {e['cue']}")
                if e.get("word"):
                    frames = word_frames(l, e["word"])
                    k = int(e.get("nth", 0))
                    if k >= len(frames):
                        raise ValueError(f"word '{e['word']}' #{k} not spoken in {e['cue']}")
                    at = frames[k]
                else:
                    at = l["start"]
                at += float(e.get("offset", 0))
            else:
                raise ValueError('needs "at" or "cue"')
            f = e.get("file") or e.get("src")
            if not f:
                raise ValueError('needs "file" (relative to public/)')
            p = root / "public" / f
            if not p.exists():
                raise FileNotFoundError(f"public/{f}")
            clip = load(p)
            # Optional trim (durationFrames/durationInFrames; duration is seconds).
            frames = e.get("durationFrames", e.get("durationInFrames"))
            if frames is not None:
                n = int(round(float(frames) / fps * SR))
                if n > 0:
                    clip = clip[:n]
            elif e.get("duration") is not None:
                n = int(round(float(e["duration"]) * SR))
                if n > 0:
                    clip = clip[:n]
            pos = max(0, int(round(at / fps * SR)))
            end = min(n_total, pos + len(clip))
            if end > pos:
                volume = float(e.get("vol", e.get("volume", 1.0)))
                sfx_track[pos:end] += clip[: end - pos] * volume * sfx_vol
        except Exception as err:  # noqa: BLE001 - collect and report
            errors.append(f"audio-plan[{idx}]: {err}")
    if errors:
        for msg in errors:
            print(msg, file=sys.stderr)
        raise SystemExit("mix: audio-plan has errors")

    # ---- optional BGM (ducked under the voice) ----
    bgm_track = None
    if mix.get("bgmFile"):
        p = root / "public" / mix["bgmFile"]
        if not p.exists():
            raise SystemExit(f"mix: missing BGM file {p}")
        clip = load(p)
        bgm_track = loop_to(clip, n_total, float(mix.get("bgmLoopCrossfade", 2.5))) * float(mix.get("bgmVolume", 0.08))
        fi = int(float(mix.get("fadeIn", 1.2)) * SR)
        fo = int(float(mix.get("fadeOut", 3.0)) * SR)
        if fi > 0:
            bgm_track[:fi] *= np.linspace(0, 1, fi)[:, None]
        if fo > 0:
            bgm_track[-fo:] *= np.linspace(1, 0, fo)[:, None]
        mono = vo_track.mean(axis=1)
        hop = int(SR * 0.01)
        nb = len(mono) // hop
        rms = np.sqrt(np.mean(mono[: nb * hop].reshape(nb, hop) ** 2, axis=1) + 1e-12)
        env = np.clip(rms / (np.percentile(rms, 95) + 1e-9), 0, 1)
        env = np.convolve(env, np.ones(15) / 15, mode="same")
        g = np.repeat(env, hop)
        g = np.concatenate([g, np.full(max(0, n_total - len(g)), g[-1] if len(g) else 0)])[:n_total]
        bgm_track *= np.clip(1.0 - float(mix.get("duck", 0.55)) * g, 0, 1)[:, None]

    audio = vo_track + sfx_track + (bgm_track if bgm_track is not None else 0.0)
    out = root / "out"
    out.mkdir(parents=True, exist_ok=True)
    premix = out / "_premix.wav"
    wavfile.write(str(premix), SR, audio.astype(np.float32))

    pre_i, pre_tp = measure(premix)
    if pre_i is None or pre_tp is None:
        raise SystemExit("mix: loudness measurement failed")
    gain = min(target - pre_i, max_tp - pre_tp)
    limit_lin = 10 ** (max_tp / 20)
    dest = out / "audio.wav"
    final_i, final_tp = pre_i, pre_tp
    for _ in range(3):
        af = f"volume={gain:.2f}dB,alimiter=limit={limit_lin:.4f}:level=false:latency=true"
        subprocess.run(
            [ffmpeg_bin(), "-y", "-v", "error", "-i", str(premix), "-af", af, "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s16le", str(dest)],
            check=True,
        )
        final_i, final_tp = measure(dest)
        if final_i is None or final_tp is None:
            raise SystemExit("mix: post-mix measurement failed")
        if abs(final_i - target) <= 0.4 or max_tp - final_tp <= 0.05:
            break
        gain += max(-2.0, min(max_tp - final_tp, target - final_i))
    premix.unlink(missing_ok=True)
    samples = wavfile.read(str(dest))[1].astype(np.float64) / 32768.0
    clipped = int((np.abs(samples) >= 0.999).sum())
    report = {
        "lufs": final_i,
        "truePeakDb": final_tp,
        "gainDb": round(gain, 2),
        "clippedSamples": clipped,
        "lengthSeconds": round(n_total / SR, 3),
        "bgm": bool(mix.get("bgmFile")),
        "sfxEvents": len(plan),
    }
    (out / "audio-report.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
    print(
        f"mix: {report['lufs']:.1f} LUFS, true peak {report['truePeakDb']:.1f} dBFS, gain {report['gainDb']} dB, "
        f"clipped {clipped}, {len(plan)} sfx, bgm={'yes' if report['bgm'] else 'no'} -> out/audio.wav"
    )
    if clipped > 0 or final_tp > max_tp + 0.15:
        raise SystemExit("mix: true-peak/clipping limit exceeded")
    if abs(final_i - target) > 1.5:
        print(f"mix WARNING: loudness {final_i:.1f} LUFS deviates from target {target} LUFS (peak-limited)")


if __name__ == "__main__":
    main()
