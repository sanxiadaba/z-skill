"""P2-4：递归固件提取（可选 binwalk/unblob）。用 mock 顶掉工具探测与子进程。

不依赖本机是否装了 binwalk/unblob；缺工具时报 code=3 + 安装提示，不破坏现有功能。
"""

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from pwre import unpack
from pwre.errors import ReError


class RecursiveUnpackTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.target = self.root / "firmware.bin"
        self.target.write_bytes(b"\x00" * 16)
        self.dest = self.root / "out"

    def tearDown(self):
        self.tmp.cleanup()

    def test_missing_tools_is_reerror_code3(self):
        with mock.patch.object(unpack.shutil, "which", return_value=None):
            with self.assertRaises(ReError) as ctx:
                unpack.extract_recursive(self.target, self.dest)
        self.assertEqual(ctx.exception.code, 3)
        self.assertIn("binwalk", str(ctx.exception))
        self.assertIn("安装", ctx.exception.hint or "")

    def test_binwalk_command(self):
        def which(name):
            return "/usr/bin/binwalk" if name == "binwalk" else None

        with mock.patch.object(unpack.shutil, "which", side_effect=which), \
             mock.patch.object(unpack.engines, "run_plain", return_value=mock.Mock(returncode=0, stderr="")) as run:
            items = unpack.extract_recursive(self.target, self.dest, tool="binwalk")
        argv = run.call_args.args[0]
        self.assertEqual(argv[0], "/usr/bin/binwalk")
        self.assertIn("-e", argv)
        self.assertIn(str(self.dest), argv)
        self.assertTrue(self.dest.is_dir())

    def test_unblob_command(self):
        def which(name):
            return "/usr/bin/unblob" if name == "unblob" else None

        with mock.patch.object(unpack.shutil, "which", side_effect=which), \
             mock.patch.object(unpack.engines, "run_plain", return_value=mock.Mock(returncode=0, stderr="")) as run:
            unpack.extract_recursive(self.target, self.dest)
        argv = run.call_args.args[0]
        self.assertEqual(argv[0], "/usr/bin/unblob")
        self.assertIn("-d", argv)

    def test_nonzero_returncode_is_reerror(self):
        with mock.patch.object(unpack.shutil, "which", return_value="/usr/bin/binwalk"), \
             mock.patch.object(unpack.engines, "run_plain",
                               return_value=mock.Mock(returncode=1, stderr="bad squashfs")):
            with self.assertRaises(ReError) as ctx:
                unpack.extract_recursive(self.target, self.dest, tool="binwalk")
        self.assertIn("失败", str(ctx.exception))
        self.assertIn("bad squashfs", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
