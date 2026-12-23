import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import tts  # noqa: E402


class SplitReadTests(unittest.TestCase):
    def test_split_keeps_parts(self):
        self.assertEqual(tts.split_read("第一段，|第二段。"), ["第一段，", "第二段。"])
        self.assertEqual(tts.split_read("没有停顿"), ["没有停顿"])

    def test_empty_parts_are_dropped(self):
        self.assertEqual(tts.split_read("a||b"), ["a", "b"])


class ComposeTests(unittest.TestCase):
    def test_inserts_pause_and_offsets_words(self):
        sr = 100
        seg1 = np.ones(200)
        seg2 = np.ones(300) * 2
        joined, words = tts.compose_segments(
            [
                (seg1, [{"t": 0.1, "d": 0.5, "text": "甲"}]),
                (seg2, [{"t": 0.0, "d": 0.4, "text": "乙"}]),
            ],
            pause_s=0.2,
            sr=sr,
        )
        # 200 + 300 samples of speech plus a 0.2 s (20 sample) pause.
        self.assertEqual(len(joined), 520)
        self.assertTrue(np.all(joined[200:220] == 0))
        self.assertEqual(words[0]["t"], 0.1)
        self.assertEqual(words[1]["t"], round(2.0 + 0.2, 3))
        self.assertEqual(words[1]["d"], 0.4)

    def test_single_segment_has_no_pause(self):
        joined, words = tts.compose_segments(
            [(np.ones(100), [{"t": 0.0, "d": 0.1, "text": "甲"}])],
            sr=100,
        )
        self.assertEqual(len(joined), 100)
        self.assertEqual(words[0]["t"], 0.0)

    def test_empty(self):
        joined, words = tts.compose_segments([])
        self.assertEqual(len(joined), 0)
        self.assertEqual(words, [])


class VoiceKeyTests(unittest.TestCase):
    def test_key_includes_pipe_layout(self):
        a = tts.voice_key("v", "r", "甲|乙")
        b = tts.voice_key("v", "r", "甲乙")
        self.assertNotEqual(a, b)
        self.assertEqual(a, "246c47ffd744c2d3")
        self.assertEqual(b, "b2c8b71d16e068d6")

    def test_moving_only_the_pipe_changes_the_key(self):
        a = tts.voice_key("zh-CN-XiaoxiaoNeural", "+0%", "第一段。|第二段。")
        b = tts.voice_key("zh-CN-XiaoxiaoNeural", "+0%", "第一段|。第二段。")
        self.assertNotEqual(a, b)


if __name__ == "__main__":
    unittest.main()
