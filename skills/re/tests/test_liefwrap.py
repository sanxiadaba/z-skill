"""P1-5：可选 LIEF 集成。用 mock 顶掉 lief 模块，验证 API 对齐与 roundtrip 逻辑。

缺依赖时报 code=3 + 安装提示；不破坏现有功能（不 import 时主流程无感）。
"""

import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import liefwrap  # noqa: E402
from pwre.errors import ReError  # noqa: E402


class FakeBinary:
    def __init__(self, rpath="/old/lib"):
        self._rpath = rpath
        self.runpath = ""
        self.soname = "libdemo.so"
        self.libraries = ["libc.so.6", "libm.so.6"]
        self.dynamic_symbols = [object(), object(), object()]
        self.written = None

    def set_rpath(self, value):
        self._rpath = value

    @property
    def rpath(self):
        return self._rpath

    def write(self, path):
        self.written = path
        Path(path).write_bytes(b"\x7fELF-mocked")


def _fake_lief(binary):
    mod = types.ModuleType("lief")
    mod.parse = mock.Mock(return_value=binary)
    mod.ELF = types.SimpleNamespace(DynamicEntryRpath=object)
    return mod


class LiefWrapTests(unittest.TestCase):
    def test_missing_lief_is_reerror_code3(self):
        with mock.patch.dict("sys.modules", {"lief": None}):
            with self.assertRaises(ReError) as ctx:
                liefwrap._lief()
        self.assertEqual(ctx.exception.code, 3)
        self.assertIn("lief", str(ctx.exception))
        self.assertIn("安装", ctx.exception.hint or "")

    def test_read_report_alignment(self):
        binary = FakeBinary(rpath="/old/lib")
        with mock.patch.dict("sys.modules", {"lief": _fake_lief(binary)}):
            report = liefwrap.read_report("x.so")
        self.assertEqual(report["rpath"], "/old/lib")
        self.assertEqual(report["soname"], "libdemo.so")
        self.assertEqual(report["needed"], ["libc.so.6", "libm.so.6"])
        self.assertEqual(report["symbols"], 3)
        # 键名与 native.elf_report 对齐
        for key in ("rpath", "runpath", "soname", "needed", "symbols"):
            self.assertIn(key, report)

    def test_set_rpath_roundtrip(self):
        binary = FakeBinary(rpath="/old/lib")
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "lib.so"
            target.write_bytes(b"x")
            with mock.patch.dict("sys.modules", {"lief": _fake_lief(binary)}):
                result = liefwrap.set_rpath(target, "$ORIGIN/../lib", out=target)
                # roundtrip：同一个 mock 二进制再读回
                report = liefwrap.read_report(target)
            self.assertEqual(result["rpath"], "$ORIGIN/../lib")
            self.assertEqual(result["out"], str(target))
            self.assertEqual(report["rpath"], "$ORIGIN/../lib")
            self.assertEqual(binary.written, str(target))

    def test_parse_failure_is_reerror(self):
        mod = _fake_lief(FakeBinary())
        mod.parse = mock.Mock(return_value=None)
        with mock.patch.dict("sys.modules", {"lief": mod}):
            with self.assertRaises(ReError):
                liefwrap.read_report("bad.so")

    def test_bad_rpath_type_is_reerror(self):
        with mock.patch.dict("sys.modules", {"lief": _fake_lief(FakeBinary())}):
            with self.assertRaises(ReError):
                liefwrap.set_rpath("x.so", 123)


if __name__ == "__main__":
    unittest.main()
