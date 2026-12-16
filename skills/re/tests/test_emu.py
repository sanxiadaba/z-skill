"""P2-1：Unicorn 模拟执行。用真实 Unicorn 跑合成指令，验证返回寄存器。

缺依赖时报 code=3 + 安装提示（用 mock 模拟缺依赖场景）。
"""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import emu  # noqa: E402
from pwre.errors import ReError  # noqa: E402


class EmulateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def _code(self, data, name="code.bin"):
        path = self.root / name
        path.write_bytes(data)
        return path

    def test_x64_mov_eax_returns_42(self):
        path = self._code(b"\xb8\x2a\x00\x00\x00\xc3")  # mov eax,42; ret
        # steps 远大于函数长度：必须在 ret 处干净停下，而不是撞陷阱页失败。
        result = emu.emulate(path, 0, steps=10, arch="x64")
        self.assertEqual(result["return_value"], 42)
        self.assertEqual(result["registers"]["rax"], 42)
        self.assertEqual(result["arch"], "x64")

    def test_x64_add_function(self):
        # mov eax, 1; add eax, 2; ret —— 步数 2，返回 3
        path = self._code(b"\xb8\x01\x00\x00\x00\x83\xc0\x02\xc3")
        result = emu.emulate(path, 0, steps=10, arch="x64")
        self.assertEqual(result["return_value"], 3)

    def test_x86_eax(self):
        path = self._code(b"\xb8\x07\x00\x00\x00\xc3")  # mov eax,7
        result = emu.emulate(path, 0, steps=10, arch="x86")
        self.assertEqual(result["return_value"], 7)

    def test_arm64_mov_w0(self):
        # mov w0, #1; ret —— keystone 汇编（可选），这里直接给字节
        path = self._code(b"\x20\x00\x80\x52\xc0\x03\x5f\xd6")
        result = emu.emulate(path, 0, steps=10, arch="arm64")
        self.assertEqual(result["return_value"], 1)

    def test_bad_arch_is_reerror(self):
        path = self._code(b"\x90")
        with self.assertRaises(ReError):
            emu.emulate(path, 0, steps=1, arch="mips")

    def test_bad_at_is_reerror(self):
        path = self._code(b"\x90")
        with self.assertRaises(ReError):
            emu.emulate(path, 9999, steps=1)

    def test_bad_steps_is_reerror(self):
        path = self._code(b"\x90")
        with self.assertRaises(ReError):
            emu.emulate(path, 0, steps=0)

    def test_missing_unicorn_is_reerror_code3(self):
        with mock.patch.dict("sys.modules", {"unicorn": None}):
            with self.assertRaises(ReError) as ctx:
                emu._uc()
        self.assertEqual(ctx.exception.code, 3)
        self.assertIn("安装", ctx.exception.hint or "")

    def test_cli_emu(self):
        path = self._code(b"\xb8\x2a\x00\x00\x00\xc3")
        env = dict(os.environ)
        env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1] / "src")
        # 中文 Windows 上 text=True 会用系统 locale（GBK）解码；子进程 stderr 的
        # Unicorn 噪音字节可能不是合法 GBK，导致 stdout 读取失败。显式 UTF-8+replace。
        done = subprocess.run([sys.executable, "-m", "pwre", "emu", str(path),
                               "--arch", "x64", "--steps", "10", "--json"],
                              capture_output=True, text=True, env=env,
                              encoding="utf-8", errors="replace")
        self.assertEqual(done.returncode, 0, done.stderr)
        import json
        payload = json.loads(done.stdout)
        self.assertEqual(payload["return_value"], 42)


if __name__ == "__main__":
    unittest.main()
