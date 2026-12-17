"""disasm 回归测试：rizin JSON 提取。

核心不变量：日志里就算有一堆 '['，也不能 O(n²)，更不能把嵌套 dict 当成
函数/反汇编数组交出去（cli 里 row["offset"] 会崩）。
"""

import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import disasm  # noqa: E402
from pwre.errors import ReError  # noqa: E402


class RizinJsonTests(unittest.TestCase):
    def test_empty_output_is_allowed_only_when_requested(self):
        with mock.patch.object(disasm, "_rizin", return_value=""):
            with self.assertRaises(ReError):
                disasm._rizin_json(["x"])
            self.assertEqual(disasm._rizin_json(["x"], allow_empty=True), [])

    def test_many_log_brackets_still_parses_with_bounded_work(self):
        """日志前缀含大量 '['（>8）时仍解析出 list，且累计解码工作量受预算约束。"""
        rows = [{"offset": i, "disasm": "nop"} for i in range(4)]
        payload = json.dumps(rows)
        # 前缀 5000 个 '['，后缀也有日志——保证不会提前 break，必经预算路径
        text = "[LOG] " * 5000 + payload + "[TRAILER] tail text"
        original = json.JSONDecoder.raw_decode
        work = {"total": 0}

        def counting(self, s, idx=0):
            try:
                obj, end = original(self, s, idx)
                work["total"] += max(0, end - idx)
                return obj, end
            except json.JSONDecodeError as exc:
                work["total"] += max(1, exc.pos - idx)
                raise

        with mock.patch.object(disasm, "_rizin", return_value=text), \
             mock.patch.object(json.JSONDecoder, "raw_decode", counting):
            result = disasm._rizin_json(["pdj", "4"])

        self.assertIsInstance(result, list)
        self.assertEqual([row["offset"] for row in result], [0, 1, 2, 3])
        # 预算 = max(4*len(text), 1<<16)；允许最后一次越界
        budget = max(len(text) * 4, 1 << 16)
        self.assertLessEqual(work["total"], budget + len(text),
                             f"解码工作量 {work['total']} 超预算 {budget}")

    def test_backward_scan_does_not_mistake_nested_object(self):
        """从后扫描先命中嵌套 dict 时不误判，必须交出 list（否则 cli 会崩）。"""
        payload = '[{"offset": 4096, "bytes": [1, 2], "disasm": "mov"}]'
        text = "[warn] " + payload + " [done]"
        with mock.patch.object(disasm, "_rizin", return_value=text):
            result = disasm._rizin_json(["pdj", "1"])
        self.assertIsInstance(result, list)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["offset"], 4096)

    def test_no_json_raises_without_allow_empty(self):
        with mock.patch.object(disasm, "_rizin", return_value="[LOG] no json here"):
            with self.assertRaises(ReError):
                disasm._rizin_json(["pdj", "4"])

    def test_no_json_returns_empty_with_allow_empty(self):
        with mock.patch.object(disasm, "_rizin", return_value="[LOG] no json here"):
            self.assertEqual(disasm._rizin_json(["pdj", "4"], allow_empty=True), [])

    def test_empty_array_rejected_without_allow_empty(self):
        with mock.patch.object(disasm, "_rizin", return_value="[LOG] [] [tail]"):
            with self.assertRaises(ReError):
                disasm._rizin_json(["aflj"])

    def test_empty_array_accepted_with_allow_empty(self):
        with mock.patch.object(disasm, "_rizin", return_value="[LOG] [] [tail]"):
            self.assertEqual(disasm._rizin_json(["pdj", "4"], allow_empty=True), [])


class AddressFileOffsetTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_pe_address_maps_to_file_offset(self):
        pe = Path(__file__).resolve().parent / "fixtures" / "peinject" / "min_pe64.exe"
        # min_pe64 的 .text/入口在 VA 0x140001000；re dis 已确认它对应文件偏移 0x200。
        self.assertEqual(
            disasm._address_file_offsets(pe, [0x140001000]),
            {0x140001000: 0x200},
        )

    def test_elf_pt_load_maps_vaddr_to_file_offset(self):
        path = self.root / "tiny.elf"
        ident = b"\x7fELF" + bytes([2, 1, 1, 0]) + b"\x00" * 8
        header = struct.pack(
            "<16sHHIQQQIHHHHHH",
            ident, 2, 62, 1, 0, 64, 0, 0, 64, 56, 1, 0, 0, 0,
        )
        phdr = struct.pack(
            "<IIQQQQQQ",
            1, 5, 0x1000, 0x400000, 0x400000, 0x100, 0x100, 0x1000,
        )
        path.write_bytes(header + phdr + b"\x00" * (0x1000 - len(header) - len(phdr)) + b"\x90" * 0x100)

        self.assertEqual(
            disasm._address_file_offsets(path, [0x400010, 0x4000ff, 0x400100, 0x300000]),
            {0x400010: 0x1010, 0x4000FF: 0x10FF},
        )

    def test_raw_bin_with_base_maps_to_file_offset(self):
        path = self.root / "raw.bin"
        path.write_bytes(b"\x90" * 8)
        self.assertEqual(
            disasm._address_file_offsets(
                path, [0x2000, 0x2007, 0x2008], kind="unknown", base=0x2000
            ),
            {0x2000: 0, 0x2007: 7},
        )

    def test_hex_srec_does_not_pretend_file_offset(self):
        path = self.root / "fw.hex"
        path.write_text(":00000001FF\n", encoding="ascii")
        self.assertEqual(
            disasm._address_file_offsets(path, [0x08000000], kind="ihex", base=0x08000000),
            {},
        )

    def test_dis_row_carries_file_offset(self):
        pe = Path(__file__).resolve().parent / "fixtures" / "peinject" / "min_pe64.exe"
        row = {"offset": 0x140001000, "bytes": "b82a000000", "disasm": "mov eax, 0x2a"}
        with mock.patch.object(disasm, "_rizin_json", return_value=[row]):
            rows = disasm.dis(pe, 0x140001000, None, 1, None, None, None)
        self.assertEqual(rows[0]["file_offset"], 0x200)

    def test_xref_and_function_rows_carry_file_offsets(self):
        pe = Path(__file__).resolve().parent / "fixtures" / "peinject" / "min_pe64.exe"
        func_rows = [{"name": "fcn.140001000", "offset": 0x140001000, "size": 6, "nbbs": 1}]
        with mock.patch.object(disasm, "_rizin_json", return_value=func_rows):
            rows, total = disasm.functions(pe, limit=10, arch=None, bits=None, deep=False,
                                           force=False, base=None, timeout=None)
        self.assertEqual(total, 1)
        self.assertEqual(rows[0]["file_offset"], 0x200)
        xref_rows = [{"from": 0x140001000, "to": 0x140001005, "type": "call", "opcode": "bl"}]
        with mock.patch.object(disasm, "_rizin_json", return_value=xref_rows):
            rows = disasm.xrefs(pe, 0x140001000)
        self.assertEqual(rows[0]["from_file_offset"], 0x200)
        self.assertEqual(rows[0]["to_file_offset"], 0x205)

    def test_pe_base_is_rejected_to_avoid_mixed_address_semantics(self):
        pe = Path(__file__).resolve().parent / "fixtures" / "peinject" / "min_pe64.exe"
        with self.assertRaises(ReError) as caught:
            disasm.functions(pe, base=0x10000000)
        self.assertEqual(caught.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
