"""Flutter/Dart AOT 分析：调用 blutter（外部 C++/Python 工具）。

首个 Dart 版本会由 blutter 自动构建 Dart VM 与 blutter 可执行文件，耗时长且需要
CMake/Ninja/编译器；本模块只负责定位、调用和产物校验，不把 blutter 伪装成内置引擎。
"""

from __future__ import annotations

import os
import sys
import tempfile
import zipfile
from pathlib import Path

from . import engines
from .errors import ReError


def _preflight(path: Path, dart_version: str | None) -> None:
    if not path.exists():
        raise ReError(f"输入不存在：{path}", hint="给 APK，或同时含 libapp.so/libflutter.so 的 Android arm64 目录", code=2)
    if dart_version is not None:
        if path.is_dir() or path.suffix.lower() == ".apk":
            raise ReError("--dart-version 需要 libapp.so 文件（此时不读 libflutter.so/APK）",
                          hint="给 libapp.so 文件，或用含 libapp.so+libflutter.so 的 APK/目录", code=2)
        if not path.is_file():
            raise ReError(f"输入不是 libapp.so：{path}", code=2)
        return
    if path.is_file() and path.suffix.lower() == ".apk":
        try:
            with zipfile.ZipFile(path) as bundle:
                names = set(bundle.namelist())
        except (OSError, zipfile.BadZipFile) as exc:
            raise ReError(f"APK 打不开：{exc}", hint="确认是完整 APK，不是 split/无法读取的包", code=2) from exc
        need = ("lib/arm64-v8a/libapp.so", "lib/arm64-v8a/libflutter.so")
        missing = [name for name in need if name not in names]
        if missing:
            raise ReError("blutter 只支持 Android arm64 的 libapp.so/libflutter.so；缺：" + "、".join(missing),
                          hint="换含 arm64 native 的完整 APK；split APK 需要先合并", code=2)
        return
    if not path.is_dir():
        raise ReError("输入既不是 APK，也不是 lib/arm64-v8a 目录", hint=str(path), code=2)
    need = ["libapp.so", "libflutter.so"]
    missing = [name for name in need if not (path / name).is_file()]
    if missing:
        raise ReError("blutter 目录输入缺：" + "、".join(missing),
                      hint="给同时含 libapp.so 与 libflutter.so 的 Android arm64 目录；或用 --dart-version", code=2)


def _vcvars64() -> str | None:
    if os.name != "nt":
        return None
    candidates = []
    program_files_x86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    vswhere = Path(program_files_x86) / "Microsoft Visual Studio" / "Installer" / "vswhere.exe"
    if vswhere.is_file():
        try:
            result = engines.run(
                [str(vswhere), "-latest", "-products", "*", "-requires",
                 "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"],
                timeout=30,
            )
            candidates.extend(line.strip() for line in (result.stdout or "").splitlines() if line.strip())
        except Exception:
            pass
    candidates.extend([
        r"C:\Program Files\Microsoft Visual Studio\2022\Community",
        r"C:\Program Files\Microsoft Visual Studio\2022\Professional",
        r"C:\Program Files\Microsoft Visual Studio\2022\Enterprise",
        r"C:\Program Files\Microsoft Visual Studio\2022\BuildTools",
    ])
    for base in candidates:
        candidate = Path(base) / "VC" / "Auxiliary" / "Build" / "vcvars64.bat"
        if candidate.is_file():
            return str(candidate)
    return None


def _visual_studio_env(vcvars: str) -> dict:
    """执行 vcvars64.bat 并捕获它设置的环境，避免把整条构建命令拼进 cmd 引号。"""
    handle, name = tempfile.mkstemp(prefix="re-vcvars-", suffix=".cmd", dir=str(engines.data_dir()))
    os.close(handle)
    wrapper = Path(name)
    try:
        wrapper.write_text(f'@echo off\r\ncall "{vcvars}" >nul\r\nset\r\n', encoding="utf-8")
        result = engines.run([str(wrapper)], timeout=30)
        env = {}
        for line in (result.stdout or "").splitlines():
            if "=" in line:
                key, value = line.split("=", 1)
                if key:
                    env[key] = value
        if not env:
            raise ReError("vcvars64.bat 没产出环境",
                          hint=f"手工运行 call \"{vcvars}\" 检查 Visual Studio C++ 工具", code=3)
        return env
    finally:
        wrapper.unlink(missing_ok=True)


def run(indir, outdir=None, *, rebuild: bool = False, no_analysis: bool = False,
        dart_version: str | None = None, timeout: int = 3600) -> dict:
    source = Path(indir).expanduser().resolve()
    out = (Path(outdir).expanduser().resolve() if outdir
           else source.with_name(source.stem + "_aot").resolve())
    blutter = engines.blutter_path()
    if not blutter:
        raise ReError("没有 blutter（re aot 需要）",
                      hint="先运行 `re setup --blutter`（首次按目标 Dart 版本构建可能很慢）", code=3)
    _preflight(source, dart_version)
    command = [sys.executable, blutter, str(source), str(out)]
    if rebuild:
        command.append("--rebuild")
    if no_analysis:
        command.append("--no-analysis")
    if dart_version:
        command += ["--dart-version", dart_version]
    env = None
    if os.name == "nt":
        vcvars = _vcvars64()
        if vcvars:
            env = _visual_studio_env(vcvars)
    result = engines.run(command, timeout=timeout, cwd=str(Path(blutter).parent), env=env)
    if result.returncode != 0:
        tail = "\n".join(((result.stdout or "") + "\n" + (result.stderr or "")).strip().splitlines()[-12:])
        raise ReError(f"blutter 失败（退出码 {result.returncode}）：{tail[:800]}",
                      hint="看上面的编译/产物错误；可加 --rebuild 或确认 CMake/Ninja/C++ 工具与 Dart VM 构建网络", code=1)
    missing = []
    for name in ("asm", "objs.txt", "pp.txt", "blutter_frida.js"):
        target = out / name
        if name == "asm":
            if not (target.is_dir() and any(p.is_file() and p.stat().st_size > 0
                                           for p in target.rglob("*"))):
                missing.append(name)
        elif not (target.is_file() and target.stat().st_size > 0):
            missing.append(name)
    if missing:
        raise ReError("blutter 退出成功但产物不完整，缺：" + "、".join(missing),
                      hint=f"检查 {out}；可能是输入/版本不匹配或构建被截断", code=1)
    return {"blutter": blutter, "source": str(source), "out": str(out),
            "artifacts": ["asm", "objs.txt", "pp.txt", "blutter_frida.js"]}
