"""内存层单测：用 mock 顶掉 ctypes Win32，验证平台门、大小门、读与落盘。

不碰真实进程，也不在 Linux 上导入 ctypes.wintypes。
"""

import ctypes
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import mem  # noqa: E402
from pwre.errors import ReError  # noqa: E402


class MemGateTests(unittest.TestCase):
    def test_non_windows_is_rejected(self):
        with mock.patch.object(mem.sys, "platform", "linux"):
            with self.assertRaises(ReError) as ctx:
                mem._require_windows()
        self.assertIn("Windows", str(ctx.exception))

    def test_read_size_gate(self):
        with self.assertRaises(ReError):
            mem.read(1234, 0x401000, 0)
        with self.assertRaises(ReError):
            mem.read(1234, 0x401000, mem.MAX_READ + 1)


class MemReadTests(unittest.TestCase):
    def _fake_kernel32(self, payload: bytes):
        k32 = mock.Mock()
        k32.OpenProcess.return_value = mock.Mock()  # truthy handle
        k32.CloseHandle.return_value = None

        def read_pm(handle, addr, buffer, size, read_count):
            ctypes.memmove(buffer, payload, min(len(payload), size))
            read_count._obj.value = min(len(payload), size)
            return 1

        k32.ReadProcessMemory.side_effect = read_pm
        return k32

    def test_read_returns_bytes_and_closes_handle(self):
        k32 = self._fake_kernel32(b"\xde\xad\xbe\xef")
        with mock.patch.object(mem, "_kernel32", return_value=k32):
            data = mem.read(4242, 0x401000, 4)
        self.assertEqual(data, b"\xde\xad\xbe\xef")
        k32.OpenProcess.assert_called_once()
        k32.CloseHandle.assert_called_once()

    def test_read_failure_is_reerror(self):
        k32 = self._fake_kernel32(b"")
        k32.ReadProcessMemory.side_effect = None
        k32.ReadProcessMemory.return_value = 0
        with mock.patch.object(mem, "_kernel32", return_value=k32):
            with self.assertRaises(ReError) as ctx:
                mem.read(4242, 0x401000, 4)
        self.assertIn("失败", str(ctx.exception))
        k32.CloseHandle.assert_called_once()

    def test_dump_writes_to_disk(self):
        k32 = self._fake_kernel32(b"abcdef")
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "dump.bin"
            with mock.patch.object(mem, "_kernel32", return_value=k32):
                count = mem.dump(4242, 0x401000, 6, out)
            self.assertEqual(count, 6)
            self.assertEqual(out.read_bytes(), b"abcdef")


if __name__ == "__main__":
    unittest.main()
