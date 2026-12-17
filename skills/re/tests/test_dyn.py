"""dyn 插桩层单测：全程 mock，不依赖 frida、不依赖真设备。"""
import lzma
import sys
import types
from unittest.mock import MagicMock
import pytest
from pwre import dyn
from pwre.errors import ReError
EXPECTED = ["emulator_bypass.js", "inline_hook.js", "root_bypass.js", "rpc_template.js", "ssl_unpinning.js", "stalker_coverage.js", "trace_methods.js"]
def test_scripts_resolve_and_server_path(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_RE_DATA", str(tmp_path))
    assert [p.name for p in dyn.scripts()] == EXPECTED
    custom = tmp_path / "custom.js"; custom.write_text("// x\n", encoding="utf-8")
    assert dyn._resolve_script(str(custom)) == custom and dyn._resolve_script("ssl_unpinning").name == "ssl_unpinning.js"
    with pytest.raises(ReError) as caught:
        dyn._resolve_script("nope")
    assert caught.value.code == 2
    base = tmp_path / "tools" / "frida-server" / "16.1.0"; base.mkdir(parents=True)
    local = base / "frida-server-16.1.0-android-x86_64"; arm = base / "frida-server-16.1.0-android-arm64"
    local.write_bytes(b"elf"); arm.write_bytes(b"elf")
    assert dyn.server_path("16.1.0", "x86_64") == local and dyn.server_path("16.1.0", "arm64-v8a") == arm
    with pytest.raises(ReError) as caught:
        dyn.server_path("16.0.0", "x86_64")
    assert caught.value.code == 3 and "github.com/frida/frida/releases" in caught.value.hint
def test_missing_frida_and_version_check(tmp_path, monkeypatch):
    monkeypatch.setitem(sys.modules, "frida", None)
    with pytest.raises(ReError) as caught:
        dyn._frida()
    assert caught.value.code == 3 and "frida==16.7.19" in caught.value.hint
    monkeypatch.setenv("DSH_RE_DATA", str(tmp_path))
    monkeypatch.setattr(dyn, "_frida", lambda: types.SimpleNamespace(__version__="16.1.0"))
    # 旧版本目录不影响当前客户端版本；server 由 ensure_server 按精确版本/ABI 获取。
    (tmp_path / "tools" / "frida-server" / "16.0.0").mkdir(parents=True)
    assert dyn.ensure_frida() == ("16.1.0", "16.1.0")
    monkeypatch.setattr(dyn, "_frida", lambda: types.SimpleNamespace(__version__="17.0.0"))
    with pytest.raises(ReError) as caught:
        dyn.ensure_frida()
    assert caught.value.code == 3


def _fake_elf(abi: str) -> bytes:
    classic, machine = dyn._ELF_MACHINES[abi]
    blob = bytearray(64)
    blob[:4] = b"\x7fELF"
    blob[4] = classic
    blob[5] = 1
    blob[18:20] = machine.to_bytes(2, "little")
    return bytes(blob)


def test_ensure_server_downloads_and_validates_elf(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_RE_DATA", str(tmp_path))
    monkeypatch.setattr(dyn.engines, "tools_dir", lambda: tmp_path / "tools")
    def fake_download(url, dest, label, retries=5):
        assert "/16.1.0/frida-server-16.1.0-android-x86_64.xz" in url
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(lzma.compress(_fake_elf("x86_64")))
        return dest
    monkeypatch.setattr(dyn.engines, "download", fake_download)
    path = dyn.ensure_server("16.1.0", "x86_64")
    assert path.read_bytes() == _fake_elf("x86_64")
    assert path.name == "frida-server-16.1.0-android-x86_64"
    assert not path.with_name(path.name + ".xz").exists()


def test_ensure_server_re_downloads_bad_existing(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_RE_DATA", str(tmp_path))
    monkeypatch.setattr(dyn.engines, "tools_dir", lambda: tmp_path / "tools")
    path = tmp_path / "tools" / "frida-server" / "16.1.0" / "frida-server-16.1.0-android-x86_64"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"broken")
    def fake_download(url, dest, label, retries=5):
        dest.write_bytes(lzma.compress(_fake_elf("x86_64")))
        return dest
    monkeypatch.setattr(dyn.engines, "download", fake_download)
    assert dyn.ensure_server("16.1.0", "x86_64").read_bytes() == _fake_elf("x86_64")


def test_server_files_ignores_partial_and_bad_targets(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_RE_DATA", str(tmp_path))
    monkeypatch.setattr(dyn.engines, "tools_dir", lambda: tmp_path / "tools")
    base = tmp_path / "tools" / "frida-server" / "16.1.0"
    base.mkdir(parents=True)
    (base / "frida-server-16.1.0-android-x86_64.xz.part").write_bytes(b"part")
    (base / "frida-server-16.1.0-android-arm64").write_bytes(b"broken")
    assert dyn.server_files("16.1.0") == []
    good = base / "frida-server-16.1.0-android-x86_64"
    good.write_bytes(_fake_elf("x86_64"))
    assert dyn.server_files("16.1.0") == [good]


def test_ensure_server_rejects_broken_xz(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_RE_DATA", str(tmp_path))
    monkeypatch.setattr(dyn.engines, "tools_dir", lambda: tmp_path / "tools")
    def fake_download(url, dest, label, retries=5):
        dest.write_bytes(b"not an xz file")
        return dest
    monkeypatch.setattr(dyn.engines, "download", fake_download)
    with pytest.raises(ReError) as caught:
        dyn.ensure_server("16.1.0", "x86_64")
    assert caught.value.code == 3


def test_ensure_server_rejects_wrong_abi_elf(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_RE_DATA", str(tmp_path))
    monkeypatch.setattr(dyn.engines, "tools_dir", lambda: tmp_path / "tools")
    def fake_download(url, dest, label, retries=5):
        dest.write_bytes(lzma.compress(_fake_elf("x86_64")))
        return dest
    monkeypatch.setattr(dyn.engines, "download", fake_download)
    with pytest.raises(ReError) as caught:
        dyn.ensure_server("16.1.0", "arm64")
    assert caught.value.code == 1
def test_deploy_push_forward_and_version_mismatch(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_RE_DATA", str(tmp_path))
    local = tmp_path / "tools" / "frida-server" / "16.1.0" / "frida-server-16.1.0-android-x86_64"
    local.parent.mkdir(parents=True)
    local.write_bytes(_fake_elf("x86_64"))
    monkeypatch.setattr(dyn, "ensure_frida", lambda: ("16.1.0", "16.1.0"))
    monkeypatch.setattr(dyn, "_wait_port", lambda timeout=8.0: None)
    dev = MagicMock(abi=MagicMock(return_value="x86_64"), booted=MagicMock(return_value=True),
                    serial="emulator-5554")
    dev.adb.side_effect = lambda args, **kw: types.SimpleNamespace(stdout="16.1.0\n" if args[-1] == "--version" else "", stderr="")
    assert dyn.deploy(dev) == dyn.REMOTE
    calls = [call.args[0] for call in dev.adb.call_args_list]
    assert ["push", str(local), dyn.REMOTE] in calls and any("nohup" in " ".join(call) for call in calls)
    assert dev.forward.call_args.args == (27042, 27042)
    dev.adb.side_effect = lambda args, **kw: types.SimpleNamespace(stdout="16.0.0\n", stderr="")
    with pytest.raises(ReError) as caught:
        dyn.deploy(dev)
    assert caught.value.code == 1 and "16.0.0" in caught.value.message


def test_deploy_refuses_physical_without_opt_in(monkeypatch):
    monkeypatch.setattr(dyn, "ensure_frida", lambda: ("16.1.0", "16.1.0"))
    monkeypatch.delenv("RE_ALLOW_DEVICE_DEPLOY", raising=False)
    dev = MagicMock(serial="R58M1234", abi=MagicMock(return_value="arm64"), booted=MagicMock(return_value=True))
    with pytest.raises(ReError) as caught:
        dyn.deploy(dev)
    assert caught.value.code == 1
    assert "RE_ALLOW_DEVICE_DEPLOY" in (caught.value.hint or "")
def _frida_device():
    script = MagicMock()
    script.exports_sync = types.SimpleNamespace(call=lambda *a: {"echo": list(a)})
    script.list_exports_sync.return_value = ["call"]
    session = MagicMock(pid=321)
    session.create_script.return_value = script
    device = MagicMock(spawn=MagicMock(return_value=321), attach=MagicMock(return_value=session))
    return device, session, script
def test_run_spawn_and_attach(tmp_path, monkeypatch):
    path = tmp_path / "probe.js"
    path.write_text("// probe\n", encoding="utf-8")
    device, session, script = _frida_device()
    def fake_load():
        handler = script.on.call_args[0][1]
        handler({"type": "send", "payload": {"hook": "ok"}}, None)
        handler({"type": "send", "payload": {"blob": True}}, b"xx")
    script.load.side_effect = fake_load
    monkeypatch.setattr(dyn, "connect", lambda dev: device)
    monkeypatch.setattr(dyn, "_hold", lambda stay: None)
    payload = dyn.run(None, "com.app", path, spawn=True, args={"class": "X"})
    device.spawn.assert_called_once_with(["com.app"])
    device.resume.assert_called_once_with(321)
    assert payload["pid"] == 321 and payload["messages"][0] == {"type": "send", "payload": {"hook": "ok"}} and payload["messages"][1]["data_len"] == 2
    assert session.create_script.call_args[0][0].startswith('var __RE_ARGS__ = {"class": "X"};')
    session.pid = 4321
    assert dyn.run(None, "4321", path)["pid"] == 4321
    device.attach.assert_called_with(4321)
def test_rpc_calls_exported_method(tmp_path, monkeypatch):
    path = tmp_path / "rpc.js"
    path.write_text("// rpc\n", encoding="utf-8")
    device, session, script = _frida_device()
    session.pid = 777
    monkeypatch.setattr(dyn, "connect", lambda dev: device)
    payload = dyn.rpc(None, "com.app", path, "call", [1, "x"])
    assert payload["result"] == {"echo": [1, "x"]} and payload["pid"] == 777
    with pytest.raises(ReError) as caught:
        dyn.rpc(None, "com.app", path, "missing")
    assert caught.value.code == 2
def test_parser_and_cli(monkeypatch):
    import contextlib, io
    from pwre.cli import build_parser, main
    args = build_parser().parse_args(["dyn", "spawn", "a", "p", "--script", "ssl_unpinning", "--arg", "k=v", "--stay", "2"])
    assert args.func is dyn.cmd_dyn and args.dyn_cmd == "spawn" and args.arg == ["k=v"] and args.stay == 2.0
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        assert main(["dyn", "scripts"]) == 0
        monkeypatch.setitem(sys.modules, "frida", None)
        assert main(["dyn", "ps", "re-api35"]) == 3
    assert all(name in out.getvalue() for name in EXPECTED)
    assert "frida==16.7.19" in err.getvalue() and "尚未实现" not in err.getvalue()
