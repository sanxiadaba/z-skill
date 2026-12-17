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
