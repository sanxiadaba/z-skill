"""P2-3：Frida 脚本自检。所有 frida_scripts/*.js 必须语法正确（node --check），
新增的 Stalker coverage / inline hook 模板必须导出 rpc.exports。
"""

import shutil
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "src" / "pwre" / "frida_scripts"


class FridaScriptTests(unittest.TestCase):
    def test_all_scripts_syntax(self):
        """有 node 就真做语法检查；没有 node 就做结构检查（括号配平），不 skip。"""
        node = shutil.which("node")
        scripts = sorted(SCRIPTS.glob("*.js"))
        self.assertGreaterEqual(len(scripts), 7)
        for script in scripts:
            text = script.read_text(encoding="utf-8")
            if node:
                done = subprocess.run([node, "--check", str(script)],
                                      capture_output=True, text=True)
                self.assertEqual(done.returncode, 0,
                                 f"{script.name} 语法错：{done.stderr[:300]}")
            else:
                self.assertEqual(text.count("{"), text.count("}"),
                                 f"{script.name} 大括号不配平")
                self.assertEqual(text.count("("), text.count(")"),
                                 f"{script.name} 小括号不配平")

    def test_new_scripts_export_rpc(self):
        for name in ("stalker_coverage.js", "inline_hook.js"):
            text = (SCRIPTS / name).read_text(encoding="utf-8")
            self.assertIn("rpc.exports", text)
            self.assertIn("'use strict'", text)

    def test_stalker_has_start_stop(self):
        text = (SCRIPTS / "stalker_coverage.js").read_text(encoding="utf-8")
        self.assertIn("Stalker.new", text)
        self.assertIn("onReceive", text)

    def test_inline_hook_uses_interceptor(self):
        text = (SCRIPTS / "inline_hook.js").read_text(encoding="utf-8")
        self.assertIn("Interceptor.attach", text)
        self.assertIn("onEnter", text)
        self.assertIn("onLeave", text)


if __name__ == "__main__":
    unittest.main()
