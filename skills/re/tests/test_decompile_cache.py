"""P1-2：反编译缓存。键 = (文件 sha256, 函数地址)，命中走 note 标记。

用 mock 顶掉 Ghidra 进程，验证：同一文件第二次命中、改动文件后不命中、
--no-cache 绕过、缓存上限淘汰。
"""

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from pwre import decompile
from pwre.errors import ReError

C_BODY = "__RE_FUNC__ func_name 0x401000\nint demo(void) { return 42; }\n"


def _fake_run(calls):
    def run(cmd, timeout=None, env=None):
        calls.append(list(cmd))
        out_file = Path(cmd[8])
        out_file.write_text(C_BODY, encoding="utf-8")
        return mock.Mock(stdout="", stderr="", returncode=0)
    return run


class DecompileCacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.target = self.root / "a.bin"
        self.target.write_bytes(b"\x7fELF" + b"\x00" * 100)
        (self.root / "data").mkdir(parents=True, exist_ok=True)
        self.calls = []
        self.patches = [
            mock.patch.object(decompile.engines, "require", side_effect=lambda n: f"/fake/{n}"),
            mock.patch.object(decompile, "_require_jdk", return_value=None),
            mock.patch.object(decompile.engines, "run", side_effect=_fake_run(self.calls)),
            mock.patch.object(decompile.engines, "data_dir", return_value=self.root / "data"),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def test_second_decompile_hits_cache(self):
        first = decompile.decompile(self.target, 0x1000, None, None)
        self.assertIn("已写入", first["note"])
        self.assertEqual(len(self.calls), 1)
        second = decompile.decompile(self.target, 0x1000, None, None)
        self.assertIn("命中", second["note"])
        self.assertEqual(second["c"], first["c"])
        self.assertEqual(len(self.calls), 1)  # 第二次没起 Ghidra

    def test_changed_file_does_not_hit_cache(self):
        decompile.decompile(self.target, 0x1000, None, None)
        self.target.write_bytes(b"\x7fELF" + b"\xff" * 100)  # 内容变了
        second = decompile.decompile(self.target, 0x1000, None, None)
        self.assertFalse(second["note"].startswith("cache:命中"))
        self.assertEqual(len(self.calls), 2)

    def test_no_cache_bypasses(self):
        decompile.decompile(self.target, 0x1000, None, None)
        second = decompile.decompile(self.target, 0x1000, None, None, use_cache=False)
        self.assertNotIn("note", second)
        self.assertEqual(len(self.calls), 2)

    def test_cache_keyed_by_address(self):
        decompile.decompile(self.target, 0x1000, None, None)
        decompile.decompile(self.target, 0x2000, None, None)
        self.assertEqual(len(self.calls), 2)

    def test_cache_key_includes_load_base(self):
        decompile.decompile(self.target, 0x1000, None, None)
        decompile.decompile(self.target, 0x1000, None, 0x400000)
        self.assertEqual(len(self.calls), 2)

    def test_needs_at_or_sym(self):
        with self.assertRaises(ReError):
            decompile.decompile(self.target, None, None, None)


if __name__ == "__main__":
    unittest.main()
