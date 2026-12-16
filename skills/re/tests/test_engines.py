"""engines 进程封装回归测试：run() 的 .bat 包装与 run_plain() 的超时杀树。

用 mock 拦截 Popen / subprocess.run，不真起进程，也不真 taskkill。
"""

import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import engines  # noqa: E402
from pwre.errors import ReError  # noqa: E402


class EngineRunTests(unittest.TestCase):
    def test_run_plain_uses_raw_argv_no_bat_wrapper(self):
        """run_plain 必须把参数原样交给 Popen，不套 cmd.exe/.cmd 包装。"""
        with mock.patch.object(engines, "_batch_wrapper") as wrapper, \
             mock.patch.object(engines.subprocess, "Popen") as popen:
            proc = popen.return_value
            proc.communicate.return_value = ("ok", "")
            proc.returncode = 0
            done = engines.run_plain(["expand", "-F:*", "a b.zip", "out dir"], timeout=7)

        wrapper.assert_not_called()
        argv = popen.call_args.args[0]
        self.assertEqual(argv, ["expand", "-F:*", "a b.zip", "out dir"])
        self.assertEqual(done.stdout, "ok")
        self.assertEqual(done.returncode, 0)

    def test_run_still_wraps_bat(self):
        """run() 对普通命令仍走 _batch_wrapper（Ghidra 等 .bat 需要）。"""
        with mock.patch.object(engines, "_batch_wrapper", return_value=(["wrapped.cmd"], None)) as wrapper, \
             mock.patch.object(engines.subprocess, "Popen") as popen:
            proc = popen.return_value
            proc.communicate.return_value = ("", "")
            proc.returncode = 0
            engines.run(["analyzeHeadless.bat", "x"], timeout=3)
        wrapper.assert_called_once()

    def test_run_plain_timeout_calls_taskkill(self):
        """超时后必须 taskkill 杀进程树，并抛 ReError（不吞掉）。"""
        proc = mock.Mock()
        proc.pid = 4242
        proc.communicate.side_effect = [subprocess.TimeoutExpired("expand", 5), ("", "")]
        proc.returncode = 1
        with mock.patch.object(engines.subprocess, "Popen", return_value=proc), \
             mock.patch.object(engines.subprocess, "run") as kill_run, \
             mock.patch.object(engines.os, "name", "nt"):
            with self.assertRaises(ReError) as ctx:
                engines.run_plain(["expand", "-F:*"], timeout=5)

        self.assertIn("超时", str(ctx.exception))
        kill_run.assert_called_once()
        argv = kill_run.call_args.args[0]
        self.assertEqual(argv[:2], ["taskkill", "/F"])
        self.assertIn("4242", argv)

    def test_run_plain_start_error_is_reerror(self):
        with mock.patch.object(engines.subprocess, "Popen", side_effect=OSError("no such tool")):
            with self.assertRaises(ReError) as ctx:
                engines.run_plain(["missing.exe"], timeout=5)
        self.assertIn("启动不了", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
