"""proto 报文分析单测：定长分帧、恒定位/变化位、hexdump。纯函数，无外部依赖。"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import proto  # noqa: E402


class ProtoTests(unittest.TestCase):
    def test_split_fixed_frames(self):
        data = bytes(range(10))
        self.assertEqual(proto.split(data, 4), [b"\x00\x01\x02\x03", b"\x04\x05\x06\x07"])
        self.assertEqual(proto.split(b"abc", 4), [])

    def test_split_rejects_bad_frame_len(self):
        with self.assertRaises(ValueError):
            proto.split(b"abc", 0)
        with self.assertRaises(ValueError):
            proto.split(b"abc", -1)

    def test_analyze_marks_constant_and_varying(self):
        frames = [b"\x01\xaa\x10", b"\x01\xbb\x20", b"\x01\xcc\x30"]
        stats = proto.analyze(frames)
        self.assertEqual([s.offset for s in stats], [0, 1, 2])
        self.assertTrue(stats[0].constant)
        self.assertFalse(stats[1].constant)
        self.assertFalse(stats[2].constant)
        self.assertEqual(stats[0].values, [1])
        self.assertEqual(stats[1].values, [0xAA, 0xBB, 0xCC])

    def test_analyze_empty(self):
        self.assertEqual(proto.analyze([]), [])

    def test_ranges_compress_runs(self):
        stats = proto.analyze([b"\x01\x02\x03\x04", b"\x01\xff\x03\x05"])
        self.assertEqual(proto.ranges(stats, True), [(0, 1), (2, 3)])
        self.assertEqual(proto.ranges(stats, False), [(1, 2), (3, 4)])

    def test_hexdump(self):
        rows = proto.hexdump(b"hello world", limit=1)
        self.assertEqual(len(rows), 1)
        self.assertIn("hello", rows[0])
        self.assertEqual(proto.hexdump(b""), [])

    def test_sample_on_empty_stat(self):
        self.assertEqual(proto.ByteStat(0, [], True).sample, 0)


class VarlenFramingTests(unittest.TestCase):
    def test_split_by_magic_aa55(self):
        data = (b"\x00\x01noise" + b"\xaa\x55\x01\x10\xaa\x55\x02\x20"
                + b"\xaa\x55\x03\x30")
        frames = proto.split_by_magic(data, b"\xaa\x55")
        self.assertEqual(frames, [b"\xaa\x55\x01\x10",
                                  b"\xaa\x55\x02\x20",
                                  b"\xaa\x55\x03\x30"])

    def test_split_by_magic_no_match(self):
        self.assertEqual(proto.split_by_magic(b"abc", b"\xaa\x55"), [])

    def test_split_by_magic_rejects_empty(self):
        with self.assertRaises(ValueError):
            proto.split_by_magic(b"abc", b"")

    def test_split_varlen_length_at_offset(self):
        # 帧头 3 字节：0xAA 同步 + 1 字节长度（偏移 1）+ 1 字节 seq；payload 长度 = 2
        data = (b"\xaa\x02\x01" + b"AB" +
                b"\xaa\x03\x02" + b"XYZ")
        frames = proto.split_varlen(data, header_size=3, length_offset=1,
                                    length_size=1, byteorder="big")
        self.assertEqual(frames, [b"\xaa\x02\x01AB", b"\xaa\x03\x02XYZ"])

    def test_split_varlen_little_endian(self):
        data = b"\x03\x00" + b"abc" + b"\x01\x00" + b"z"
        frames = proto.split_varlen(data, header_size=2, length_offset=0,
                                    length_size=2, byteorder="little")
        self.assertEqual(frames, [b"\x03\x00abc", b"\x01\x00z"])

    def test_split_varlen_bad_params(self):
        with self.assertRaises(ValueError):
            proto.split_varlen(b"abc", 0, 0)
        with self.assertRaises(ValueError):
            proto.split_varlen(b"abc", 2, 2)  # length 超出 header
        with self.assertRaises(ValueError):
            proto.split_varlen(b"abc", 2, 0, 1, "middle")

    def test_cli_magic_mode(self):
        import subprocess
        import sys as _sys
        import tempfile
        from pathlib import Path as _Path
        root = _Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            p = _Path(tmp) / "cap.bin"
            p.write_bytes(b"noise" + b"\xaa\x55\x01\x02" + b"\xaa\x55\x03\x04")
            env = __import__("os").environ.copy()
            env["PYTHONPATH"] = str(root / "src")
            done = subprocess.run([_sys.executable, "-m", "pwre", "proto", str(p),
                                   "--magic", "aa55", "--json"],
                                  capture_output=True, text=True, env=env)
            self.assertEqual(done.returncode, 0, done.stderr)
            payload = __import__("json").loads(done.stdout)
            self.assertEqual(payload["frames"], 2)
            self.assertIn("magic:aa55", payload["mode"])


if __name__ == "__main__":
    unittest.main()
