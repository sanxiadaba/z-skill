"""P1-1：patch 计划的 asm 字段（keystone 可选依赖）。

断言 asm 与等价 bytes 产出逐字节一致；缺依赖时报 code=3 且有安装提示。
"""

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from pwre import patch
from pwre.errors import ReError

from test_patch import build_pe, text_data, section_of, SITE, CAVE_CODE

try:
    import keystone  # noqa: F401
    HAS_KS = True
except ImportError:
    HAS_KS = False


@unittest.skipUnless(HAS_KS, "keystone-engine 未安装")
class AsmEquivalenceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def _write_pe(self, name="a.exe", bits=64):
        path = self.root / name
        path.write_bytes(build_pe(bits=bits, sections=[
            {"name": ".text", "data": text_data()},
        ]))
        return path

    def test_patch_asm_equals_bytes(self):
        """asm 与手抄 bytes 必须逐字节一致。"""
        a, b = self._write_pe("a.exe"), self._write_pe("b.exe")
        payload_hex = "b8 2a 00 00 00 c3"
        r1 = patch.patch_file(a, [{"kind": "patch", "offset": SITE, "asm": "mov eax, 42; ret"}])
        r2 = patch.patch_file(b, [{"kind": "patch", "offset": SITE, "bytes": payload_hex}])
        self.assertTrue(r1["ok"] and r2["ok"])
        self.assertEqual(a.read_bytes()[SITE:SITE + 6], b.read_bytes()[SITE:SITE + 6])
        self.assertEqual(r1["changes"][0]["after"], r2["changes"][0]["after"])

    def test_add_section_asm_equals_bytes(self):
        a, b = self._write_pe("a.exe"), self._write_pe("b.exe")
        r1 = patch.patch_file(a, [{"kind": "add_section", "name": ".zjj",
                                   "asm": "mov eax, 42; ret"}])
        r2 = patch.patch_file(b, [{"kind": "add_section", "name": ".zjj",
                                   "bytes": CAVE_CODE.hex(" ")}])
        self.assertTrue(r1["ok"] and r2["ok"])
        self.assertEqual(a.stat().st_size, b.stat().st_size)

    def test_detour_asm_equals_bytes(self):
        a, b = self._write_pe("a.exe"), self._write_pe("b.exe")
        va = section_of(a, ".text")["va"] + SITE
        r1 = patch.patch_file(a, [{"kind": "detour", "at": hex(va),
                                   "asm": "mov eax, 42; ret"}])
        r2 = patch.patch_file(b, [{"kind": "detour", "at": hex(va),
                                   "bytes": CAVE_CODE.hex(" ")}])
        self.assertTrue(r1["ok"] and r2["ok"])
        self.assertEqual(a.read_bytes(), b.read_bytes())

    def test_asm_takes_precedence_over_bytes_with_warning(self):
        path = self._write_pe()
        r = patch.patch_file(path, [{"kind": "patch", "offset": SITE,
                                     "asm": "mov eax, 42; ret",
                                     "bytes": "90"}])
        self.assertTrue(any("asm" in w for w in r["warnings"]))
        self.assertEqual(r["changes"][0]["after"], CAVE_CODE.hex())

    def test_bad_asm_is_reerror(self):
        path = self._write_pe()
        with self.assertRaises(ReError) as ctx:
            patch.patch_file(path, [{"kind": "patch", "offset": SITE, "asm": "not an instruction!!"}])
        self.assertIn("汇编失败", str(ctx.exception))


class AsmMissingDepTests(unittest.TestCase):
    def test_missing_keystone_is_reerror_code3(self):
        """模拟 keystone 缺失：必须 code=3 + 安装提示，不静默降级。"""
        with mock.patch.dict("sys.modules", {"keystone": None}):
            with self.assertRaises(ReError) as ctx:
                patch._asm_bytes("mov eax, 1", 3, 8, "test.asm")
        self.assertEqual(ctx.exception.code, 3)
        self.assertIn("keystone-engine", str(ctx.exception))
        self.assertIn("安装", ctx.exception.hint or "")


if __name__ == "__main__":
    unittest.main()
