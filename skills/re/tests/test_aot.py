"""AOT/blutter 调用层回归：不触发真实 Dart VM 构建，用假进程验证命令、输入门和产物校验。"""

import sys
import types
import zipfile
from pathlib import Path

import pytest

from pwre import aot, engines
from pwre.errors import ReError


def _apk(path: Path, names: tuple[str, ...]) -> Path:
    with zipfile.ZipFile(path, "w") as zf:
        for name in names:
            zf.writestr(name, b"x")
    return path


def test_aot_requires_blutter(tmp_path, monkeypatch):
    monkeypatch.setattr(aot.engines, "blutter_path", lambda: None)
    apk = _apk(tmp_path / "app.apk", ("lib/arm64-v8a/libapp.so", "lib/arm64-v8a/libflutter.so"))
    with pytest.raises(ReError) as caught:
        aot.run(apk)
    assert caught.value.code == 3
    assert "re setup --blutter" in (caught.value.hint or "")


def test_aot_rejects_non_arm64_apk(tmp_path, monkeypatch):
    monkeypatch.setattr(aot.engines, "blutter_path", lambda: str(tmp_path / "blutter.py"))
    apk = _apk(tmp_path / "app.apk", ("lib/armeabi-v7a/libapp.so",))
    with pytest.raises(ReError) as caught:
        aot.run(apk)
    assert caught.value.code == 2
    assert "Android arm64" in caught.value.message


def test_aot_builds_command_and_validates_outputs(tmp_path, monkeypatch):
    monkeypatch.setattr(aot.engines, "blutter_path", lambda: str(tmp_path / "blutter.py"))
    monkeypatch.setattr(aot, "_vcvars64", lambda: None)
    source = _apk(tmp_path / "app.apk", ("lib/arm64-v8a/libapp.so", "lib/arm64-v8a/libflutter.so"))
    out = tmp_path / "out"
    seen = {}
    def fake_run(command, timeout=120, cwd=None, env=None):
        seen["command"] = list(command)
        seen["timeout"] = timeout
        (out / "asm").mkdir(parents=True)
        (out / "asm" / "x.dart").write_text("// x\n", encoding="utf-8")
        (out / "objs.txt").write_text("objects\n", encoding="utf-8")
        (out / "pp.txt").write_text("pool\n", encoding="utf-8")
        (out / "blutter_frida.js").write_text("// frida\n", encoding="utf-8")
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")
    monkeypatch.setattr(aot.engines, "run", fake_run)
    result = aot.run(source, out)
    assert result["out"] == str(out)
    assert seen["command"][:3] == [sys.executable, str(tmp_path / "blutter.py"), str(source)]
    assert "--no-analysis" not in seen["command"]
    assert result["artifacts"] == ["asm", "objs.txt", "pp.txt", "blutter_frida.js"]


def test_aot_resolves_relative_input_and_output(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(aot.engines, "blutter_path", lambda: str(tmp_path / "blutter.py"))
    monkeypatch.setattr(aot, "_vcvars64", lambda: None)
    source = _apk(Path("app.apk"), ("lib/arm64-v8a/libapp.so", "lib/arm64-v8a/libflutter.so"))
    expected_out = tmp_path / "out"
    seen = {}
    def fake_run(command, timeout=120, cwd=None, env=None):
        seen["command"] = list(command)
        (expected_out / "asm").mkdir(parents=True)
        (expected_out / "asm" / "x.dart").write_text("// x\n", encoding="utf-8")
        for name in ("objs.txt", "pp.txt", "blutter_frida.js"):
            (expected_out / name).write_text("x\n", encoding="utf-8")
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")
    monkeypatch.setattr(aot.engines, "run", fake_run)
    result = aot.run("app.apk", "out")
    assert seen["command"][2] == str(source.resolve())
    assert seen["command"][3] == str(expected_out.resolve())
    assert result["out"] == str(expected_out.resolve())


def test_install_blutter_checks_out_pinned_commit(tmp_path, monkeypatch):
    monkeypatch.setattr(engines, "tools_dir", lambda: tmp_path)
    monkeypatch.setattr(engines.shutil, "which", lambda name: "git" if name == "git" else None)
    monkeypatch.setattr(engines, "os", types.SimpleNamespace(name="posix"))
    calls = []
    def fake_run(command, timeout=120, cwd=None, env=None):
        calls.append(list(command))
        if "clone" in command:
            target = Path(command[-1])
            target.mkdir(parents=True, exist_ok=True)
            (target / "blutter.py").write_text("// fake\n", encoding="utf-8")
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")
    monkeypatch.setattr(engines, "run", fake_run)
    target = engines.install_blutter()
    assert (target / "blutter.py").is_file()
    checkout = [c for c in calls if "checkout" in c]
    assert checkout and checkout[0][-1] == engines.BLUTTER_COMMIT


def test_install_blutter_repairs_wrong_existing_head(tmp_path, monkeypatch):
    monkeypatch.setattr(engines, "tools_dir", lambda: tmp_path)
    monkeypatch.setattr(engines.shutil, "which", lambda name: "git" if name == "git" else None)
    monkeypatch.setattr(engines, "os", types.SimpleNamespace(name="posix"))
    target = tmp_path / "blutter"
    target.mkdir()
    (target / "blutter.py").write_text("// existing\n", encoding="utf-8")
    calls = []
    def fake_run(command, timeout=120, cwd=None, env=None):
        calls.append(list(command))
        if "rev-parse" in command:
            return types.SimpleNamespace(returncode=0, stdout="deadbeef\n", stderr="")
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")
    monkeypatch.setattr(engines, "run", fake_run)
    assert engines.install_blutter() == target
    assert any("checkout" in call and call[-1] == engines.BLUTTER_COMMIT for call in calls)
