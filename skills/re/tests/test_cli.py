"""CLI 冒烟测试：这些路径以前只在手测里跑，坏了没人发现。"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def run(*args, cwd=None):
    env = dict(os.environ)
    env["PYTHONPATH"] = str(ROOT / "src")
    env["PYTHONUTF8"] = "1"
    return subprocess.run(
        [sys.executable, "-m", "pwre", *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace", env=env, cwd=cwd,
    )


class CliTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.blob = self.dir / "fw.bin"
        self.blob.write_bytes(bytes([0x00, 0x10, 0x00, 0x20, 0x01, 0x01, 0x08, 0x00]))
        self.text = self.dir / "notes.txt"
        self.text.write_text("hello world, this is text\n", encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def test_id_on_unknown_binary_does_not_crash(self):
        done = run("id", str(self.blob))
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("SHA256", done.stdout)
        self.assertNotIn("Traceback", done.stderr)

    def test_dis_refuses_text(self):
        done = run("dis", str(self.text))
        self.assertEqual(done.returncode, 1)
        self.assertIn("不是可反汇编的代码", done.stderr)

    def test_dis_refuses_raw_binary_without_base(self):
        done = run("dis", str(self.blob))
        self.assertEqual(done.returncode, 1)
        self.assertIn("加载地址", done.stderr)

    def test_dis_prints_file_offset_column(self):
        import argparse
        import contextlib
        import io
        from unittest import mock

        from pwre import cli

        args = argparse.Namespace(
            path=str(self.blob), at=0, sym=None, count=1, arch=None, bits=None,
            base=None, json=False,
        )
        row = {"addr": 0x140001000, "file_offset": 0x200, "bytes": "90", "disasm": "nop"}
        with mock.patch.object(cli.disasm, "dis", return_value=[row]):
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(cli.cmd_dis(args), 0)
        text = out.getvalue()
        self.assertIn("文件偏移", text)
        self.assertIn("0x00000200", text)

    def test_gate_cli_is_triage_not_single_verdict(self):
        done = run("gate", str(self.blob))
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("分诊", done.stdout)
        self.assertNotIn("判定：", done.stdout)

    def test_xref_funcs_and_decompile_print_file_offsets(self):
        import argparse
        import contextlib
        import io
        from unittest import mock

        from pwre import cli

        pe = Path(__file__).resolve().parent / "fixtures" / "peinject" / "min_pe64.exe"
        xargs = argparse.Namespace(
            path=str(pe), at=0x140001000, arch=None, bits=None, deep=False, force=False,
            base=None, timeout=None, json=False,
        )
        rows = [{"from": 0x140001000, "from_file_offset": 0x200, "type": "call", "opcode": "bl"}]
        with mock.patch.object(cli.disasm, "xrefs", return_value=rows):
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(cli.cmd_xref(xargs), 0)
        self.assertIn("0x00000200", out.getvalue())

        fargs = argparse.Namespace(
            path=str(pe), limit=10, arch=None, bits=None, deep=False, force=False,
            base=None, timeout=None, json=False,
        )
        rows = [{"name": "f", "offset": 0x140001000, "file_offset": 0x200, "size": 6,
                 "nbbs": 1, "name_source": "推断"}]
        with mock.patch.object(cli.disasm, "functions", return_value=(rows, 1)):
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(cli.cmd_funcs(fargs), 0)
        self.assertIn("0x00000200", out.getvalue())

        dargs = argparse.Namespace(
            path=str(pe), at=0x140001000, sym=None, base=None, timeout=30,
            no_cache=True, json=False,
        )
        result = {"name": "f", "entry": "140001000", "c": "int f(void) { return 0; }"}
        with mock.patch.object(cli.decompile, "decompile", return_value=result):
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(cli.cmd_decompile(dargs), 0)
        self.assertIn("文件偏移 0x00000200", out.getvalue())

        aargs = argparse.Namespace(
            path=str(pe), out=str(self.dir / "all.c"), base=None, timeout=30,
            force=True, json=False,
        )
        Path(aargs.out).write_text("// === f @ 140001000 size=6\nint f(void) { return 0; }\n",
                                   encoding="utf-8")
        stat = {"ok": 1, "total": 1, "failures": []}
        with mock.patch.object(cli.decompile, "decompile_all", return_value=stat):
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(cli.cmd_decompile_all(aargs), 0)
        sidecar = Path(aargs.out).with_name("all.c.offsets.tsv")
        self.assertIn("文件偏移", out.getvalue() + sidecar.read_text(encoding="utf-8").replace("file_offset", "文件偏移"))
        self.assertIn("0x200", sidecar.read_text(encoding="utf-8"))

    def test_decompile_unmappable_still_reports_null_file_offset(self):
        import argparse
        import contextlib
        import io
        from unittest import mock

        from pwre import cli

        args = argparse.Namespace(
            path=str(self.text), at=0x1000, sym=None, base=None, timeout=30,
            no_cache=True, json=True,
        )
        result = {"name": "f", "entry": "140001000", "c": "int f(void) { return 0; }"}
        with mock.patch.object(cli.decompile, "decompile", return_value=result):
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(cli.cmd_decompile(args), 0)
        payload = json.loads(out.getvalue())
        self.assertIn("file_offset", payload)
        self.assertIsNone(payload["file_offset"])

    def test_decompile_sym_uses_ghidra_entry_for_file_offset(self):
        import argparse
        import contextlib
        import io
        from unittest import mock

        from pwre import cli

        pe = Path(__file__).resolve().parent / "fixtures" / "peinject" / "min_pe64.exe"
        args = argparse.Namespace(
            path=str(pe), at=None, sym="entry", base=None, timeout=30,
            no_cache=True, json=True,
        )
        result = {"name": "entry", "entry": "140001000", "c": "int entry(void) { return 0; }"}
        with mock.patch.object(cli.decompile, "decompile", return_value=result):
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(cli.cmd_decompile(args), 0)
        payload = json.loads(out.getvalue())
        self.assertEqual(payload["file_offset"], 0x200)
        self.assertEqual(payload["name_source"], "确认")

    def test_json_after_subcommand(self):
        done = run("id", str(self.blob), "--json")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(json.loads(done.stdout)["path"], str(self.blob))

    def test_fw_on_plain_binary_asks_for_a_base(self):
        done = run("fw", str(self.blob))
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("--base", done.stderr)

    def test_proto_on_sparse_huge_file_errors_not_oom(self):
        """B3：用户可控裸帧文件超上限要明确报错（exit 2），不整读 OOM。"""
        huge = self.dir / "huge.bin"
        with huge.open("wb") as fh:
            fh.truncate(3 << 30)  # 逻辑 3 GiB > MAX_INPUT(2 GiB)，sparse 不占盘
        done = run("proto", str(huge), "--frame", "16")
        self.assertEqual(done.returncode, 2, done.stderr)
        self.assertIn("太大", done.stderr)
        self.assertNotIn("Traceback", done.stderr)

    def test_hex_to_ihex_roundtrip(self):
        """P2-5：hex -> ihex -> 再读回，段内容逐字节一致；也验证 bin 中转。"""
        sys.path.insert(0, str(ROOT / "src"))
        from pwre import firmware, hexfile
        from pwre.image import Image, Segment

        src_hex = self.dir / "src.hex"
        image = Image([Segment(0x08000000, b"\x01\x02\x03\x04"),
                       Segment(0x08000010, b"\xaa\xbb\xcc\xdd")])
        src_hex.write_text(hexfile.write_ihex(image), encoding="utf-8")
        img0 = firmware.load(src_hex)
        self.assertEqual(img0.errors, [])

        out_hex = self.dir / "out.hex"
        done = run("hex", str(src_hex), "--to", "ihex", "--out", str(out_hex))
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(out_hex.is_file())
        img1 = firmware.load(out_hex)
        self.assertEqual(img1.errors, [])
        self.assertEqual([(s.addr, s.data) for s in img1.segments],
                         [(s.addr, s.data) for s in img0.segments])

        # bin 中转：hex -> bin -> ihex
        bin_out = self.dir / "mid.bin"
        done = run("hex", str(src_hex), "--to", "bin", "--out", str(bin_out))
        self.assertEqual(done.returncode, 0, done.stderr)
        bin_hex = self.dir / "frombin.hex"
        done = run("hex", str(bin_out), "--base", "0x08000000",
                   "--to", "ihex", "--out", str(bin_hex))
        self.assertEqual(done.returncode, 0, done.stderr)
        img2 = firmware.load(bin_hex)
        self.assertEqual(img2.errors, [])
        self.assertEqual(img2.segments[0].addr, 0x08000000)
        self.assertEqual(img2.segments[0].data[:4], b"\x01\x02\x03\x04")


if __name__ == "__main__":
    unittest.main()
