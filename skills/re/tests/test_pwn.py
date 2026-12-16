"""pwn 助手单测：pack/unpack 与 cyclic 偏移定位。纯 Python，无可选依赖。"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import pwn  # noqa: E402


class PackTests(unittest.TestCase):
    def test_pack_little_and_big(self):
        self.assertEqual(pwn.pack(0x41424344, 4, "little"), b"DCBA")
        self.assertEqual(pwn.pack(0x41424344, 4, "big"), b"ABCD")
        self.assertEqual(pwn.pack(1, 1), b"\x01")
        self.assertEqual(pwn.pack(0x1122, 2, "big"), b"\x11\x22")

    def test_unpack_roundtrip(self):
        for size in (1, 2, 4, 8):
            value = 0x1234 % (1 << (8 * size))
            self.assertEqual(pwn.unpack(pwn.pack(value, size)), value)
            self.assertEqual(pwn.unpack(pwn.pack(value, size, "big"), "big"), value)

    def test_pack_bad_params(self):
        with self.assertRaises(ValueError):
            pwn.pack(1, 3)
        with self.assertRaises(ValueError):
            pwn.pack(1, 4, "middle")
        with self.assertRaises(ValueError):
            pwn.unpack(b"abc")
        with self.assertRaises(ValueError):
            pwn.unpack(b"\x01", "middle")


class CyclicTests(unittest.TestCase):
    def test_cyclic_known_pattern(self):
        self.assertEqual(pwn.cyclic(20), b"aaaabaaacaaadaaaeaaa")

    def test_all_windows_unique(self):
        data = pwn.cyclic(2000)
        windows = [data[i:i + 4] for i in range(len(data) - 3)]
        self.assertEqual(len(set(windows)), len(windows))

    def test_find_cyclic_offset(self):
        data = pwn.cyclic(200)
        for i in (0, 1, 4, 20, 40, 96, 196):
            self.assertEqual(pwn.find_cyclic(data[i:i + 4]), i)

    def test_find_cyclic_int_value(self):
        # 0x61616166 小端 → b'faaa'，在 cyclic 序列里偏移 20
        self.assertEqual(pwn.find_cyclic(0x61616166), 20)

    def test_find_cyclic_not_found(self):
        self.assertEqual(pwn.find_cyclic(b"!!!!", max_len=256), -1)

    def test_find_cyclic_bad_input(self):
        with self.assertRaises(TypeError):
            pwn.find_cyclic(123.5)
        self.assertEqual(pwn.find_cyclic(b""), -1)


if __name__ == "__main__":
    unittest.main()
