"""Synthesize narration with edge-tts (concurrent, incremental, hash-cached).

`|` splits a line into sequential subtitle cues; each segment is synthesized
separately and the clips are joined with a short pause, so the spoken break
matches the cue split. Word boundaries are re-timed to the joined clip.

Reads:  project.json (voice), src/data/narration.json
Writes: public/audio/vo/<id>.wav (48 kHz mono, trimmed), src/data/vo.json
"""
import argparse
import asyncio
import hashlib
import json
import subprocess
import sys
import wave
from _ffmpeg import ffmpeg_bin
from pathlib import Path

import numpy as np

SR = 48000
SEGMENT_PAUSE = 0.20  # seconds of silence inserted at each `|`
TTS_VERSION = 2  # bump when the synthesis/assembly algorithm changes


def split_read(read: str):
    """Split the TTS script on `|`; each non-empty part is synthesized separately."""
    return [p.strip() for p in str(read).split("|") if p.strip()]


def voice_key(voice: str, rate: str, read: str) -> str:
    """Voice cache key; the raw `read` (with `|`) keeps cue layout in the key.

    Must stay identical to `_util.mjs` `voiceKey()`. Moving a `|` changes the
    segmented synthesis and subtitle cut, so the cached clip must be rebuilt
    even when the flattened text is unchanged.
    """
    return hashlib.sha1(f"{voice}|{rate}|{read}".encode("utf-8")).hexdigest()[:16]


def compose_segments(segments, pause_s: float = SEGMENT_PAUSE, sr: int = SR):
    """Join per-segment audio with silence and re-time word boundaries.

    `segments` is a list of `(samples, words)` with word times relative to that
    segment's audio. Returns `(joined_samples, words)` with word times relative
    to the joined audio.
    """
    if not segments:
        return np.zeros(0, dtype=np.float64), []
    pause = int(round(pause_s * sr))
    total = sum(len(seg) for seg, _ in segments) + pause * (len(segments) - 1)
    out = np.zeros(total, dtype=np.float64)
    words = []
    pos = 0
    for i, (seg, seg_words) in enumerate(segments):
        if i:
            pos += pause
        out[pos : pos + len(seg)] = seg
        offset = pos / sr
        for w in seg_words:
            words.append({"t": round(w["t"] + offset, 3), "d": w.get("d", 0), "text": w["text"]})
        pos += len(seg)
    return out, words


def decode_to_float(path: Path) -> np.ndarray:
    raw = subprocess.run(
        [ffmpeg_bin(), "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
        check=True,
        capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype="<f4").astype(np.float64)


def speech_bounds(x: np.ndarray):
    hop = int(SR * 0.005)
    n = len(x) // hop
    rms = np.sqrt(np.mean(x[: n * hop].reshape(n, hop) ** 2, axis=1) + 1e-12)
    db = 20 * np.log10(rms + 1e-9)
    idx = np.where(db > db.max() - 42.0)[0]
    if len(idx) == 0:
        return 0, len(x)
    return int(idx[0] * hop), int((idx[-1] + 1) * hop)


def write_wav(path: Path, x: np.ndarray):
    pcm = np.clip(x * 32767.0, -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


async def synth(text: str, voice: str, rate: str, mp3_path: Path, sem: asyncio.Semaphore):
    import edge_tts

    async with sem:
        for attempt in range(5):
            try:
                com = edge_tts.Communicate(text, voice, rate=rate, boundary="WordBoundary")
                words = []
                with open(mp3_path, "wb") as f:
                    async for chunk in com.stream():
                        if chunk["type"] == "audio":
                            f.write(chunk["data"])
                        elif chunk["type"] == "WordBoundary":
                            words.append({"t": chunk["offset"] / 1e7, "d": chunk["duration"] / 1e7, "text": chunk["text"]})
                if mp3_path.stat().st_size > 1000:
                    return words
            except Exception as e:  # network hiccup: retry
                print(f"  retry {mp3_path.stem} ({attempt + 1}): {e}")
                await asyncio.sleep(1.5 * (attempt + 1))
        raise RuntimeError(f"TTS failed for {mp3_path.stem}")


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", default=".")
    ap.add_argument("--concurrency", type=int, default=5)
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    root = Path(args.project).resolve()
    pj = json.loads((root / "project.json").read_text(encoding="utf-8"))
    voice_cfg = pj.get("voice", {})
    voice = voice_cfg.get("name", "zh-CN-XiaoxiaoNeural")
    rate = voice_cfg.get("rate", "+0%")
    lines = json.loads((root / "src/data/narration.json").read_text(encoding="utf-8"))
    out_dir = root / "public/audio/vo"
    tmp_dir = root / ".cache/tts"
    out_dir.mkdir(parents=True, exist_ok=True)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    vo_path = root / "src/data/vo.json"
    result = json.loads(vo_path.read_text(encoding="utf-8")) if vo_path.exists() else {}
    sem = asyncio.Semaphore(max(1, args.concurrency))
    todo = []
    for ln in lines:
        lid = ln["id"]
        key = voice_key(voice, rate, str(ln["read"]))
        cached = (
            lid in result
            and result[lid].get("key") == key
            and result[lid].get("tts_version") == TTS_VERSION
            and (out_dir / f"{lid}.wav").exists()
        )
        if cached and not args.force:
            continue
        todo.append((ln, key))
    print(f"tts: {len(lines)} lines, {len(todo)} to synthesize, voice={voice} rate={rate}")
    if todo:
        async def synth_line(ln):
            parts = split_read(ln["read"])
            if not parts:
                raise RuntimeError(f"tts: {ln['id']} has empty read text")
            jobs = [synth(part, voice, rate, tmp_dir / f"{ln['id']}.{i}.mp3", sem) for i, part in enumerate(parts)]
            return await asyncio.gather(*jobs)

        words_list = await asyncio.gather(*(synth_line(ln) for ln, _ in todo))
        lead = int(0.03 * SR)
        tail = int(0.16 * SR)
        fade = int(0.008 * SR)
        for (ln, key), seg_words_list in zip(todo, words_list):
            lid = ln["id"]
            segments = []
            for i, words in enumerate(seg_words_list):
                x = decode_to_float(tmp_dir / f"{lid}.{i}.mp3")
                s, e = speech_bounds(x)
                seg = x[s:e].copy()
                off = s / SR
                adj_seg = [
                    {"t": round(max(0.0, w["t"] - off), 3), "d": round(w["d"], 3), "text": w["text"]}
                    for w in words
                ]
                segments.append((seg, adj_seg))
            joined, words = compose_segments(segments)
            y = np.concatenate([np.zeros(lead), joined, np.zeros(tail)])
            y[:fade] *= np.linspace(0, 1, fade)
            y[-fade:] *= np.linspace(1, 0, fade)
            write_wav(out_dir / f"{lid}.wav", y)
            adj = [
                {"t": round(max(0.0, w["t"] + lead / SR), 3), "d": round(w["d"], 3), "text": w["text"]}
                for w in words
            ]
            result[lid] = {
                "key": key,
                "tts_version": TTS_VERSION,
                "dur": round(len(y) / SR, 3),
                "words": adj,
                "text": ln["text"],
                "read": ln["read"],
            }
            print(f"  {lid}  {len(y) / SR:5.2f}s  {ln['text'].replace('|', '')}")
    ids = {ln["id"] for ln in lines}
    result = {k: v for k, v in result.items() if k in ids}
    vo_path.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    total = sum(result[i]["dur"] for i in ids if i in result)
    print(f"tts done: {len(result)} clips, speech total {total:.1f}s")


if __name__ == "__main__":
    asyncio.run(main())
