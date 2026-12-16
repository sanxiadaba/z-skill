"""可选 LIEF 集成：ELF 的 RPATH/RUNPATH 读取与修改。

LIEF 是可选依赖，缺了不碰现有功能——调用时才 import，缺则报 code=3 并给安装
命令。覆盖两件事：

- ``read_report(path)``：与 ``native.elf_report`` 对齐的精简版（RPATH/SONAME/
  DT_NEEDED/符号数），用来交叉验证 pyelftools 的结果。
- ``set_rpath(path, value, out)``：改 RPATH 并写回，支持 roundtrip（改完再读回
  应当一致）。按 LIEF 版本的 API 差异做兼容：优先 set_rpath，退回 dynamic_entries。
"""

from __future__ import annotations

from pathlib import Path

from .errors import ReError


def _lief():
    """延迟导入 LIEF；缺依赖报 code=3，不静默降级。"""
    try:
        import lief
    except ImportError:
        raise ReError(
            "缺可选依赖 lief（ELF RPATH 读写需要）",
            hint="安装方式：在本技能目录执行 .venv\\Scripts\\pip install lief 后重试；"
                 "不用这个功能就完全不需要装",
            code=3,
        ) from None
    return lief


def _parse(path, lief):
    binary = lief.parse(str(path))
    if binary is None:
        raise ReError(f"LIEF 解析不了 ELF：{path}", hint="确认文件是完整 ELF；re id 先看格式")
    return binary


def read_report(path) -> dict:
    """读 ELF 的 RPATH/RUNPATH/SONAME/DT_NEEDED/符号数，键名与 native.elf_report 对齐。"""
    lief = _lief()
    binary = _parse(path, lief)
    rpath = getattr(binary, "rpath", "") or ""
    runpath = getattr(binary, "runpath", "") or ""
    needed = []
    try:
        needed = [str(name) for name in binary.libraries]
    except (AttributeError, TypeError):
        pass
    soname = ""
    try:
        soname = str(getattr(binary, "soname", "") or "")
    except Exception:
        pass
    symbols = 0
    try:
        symbols = len(binary.dynamic_symbols)
    except (AttributeError, TypeError):
        pass
    return {
        "path": str(path),
        "rpath": rpath,
        "runpath": runpath,
        "soname": soname,
        "needed": needed,
        "symbols": symbols,
    }


def set_rpath(path, value: str, out=None) -> dict:
    """把 ELF 的 RPATH 改成 value，写到 out（默认覆盖原文件）。

    返回 ``{"path", "rpath", "out"}``；调用方可再用 read_report(out) 验证 roundtrip。
    """
    lief = _lief()
    binary = _parse(path, lief)
    if not isinstance(value, str):
        raise ReError("RPATH 要是字符串", hint="例如 \"$ORIGIN/../lib\"")
    changed = False
    setter = getattr(binary, "set_rpath", None)
    if callable(setter):
        try:
            setter(value)
            changed = True
        except Exception:
            changed = False
    if not changed:
        # 退回 dynamic_entries：删掉旧的 DT_RPATH/DT_RUNPATH 再加一条
        try:
            entries = binary.dynamic_entries
            for entry in list(entries):
                if entry.tag in (lief.ELF.DynamicEntry.TAG.RPATH,
                                 lief.ELF.DynamicEntry.TAG.RUNPATH):
                    binary.remove(entry)
            rpath_cls = getattr(lief.ELF, "DynamicEntryRpath", None)
            if rpath_cls is None:
                raise ReError("当前 LIEF 版本不支持改 RPATH", hint="装新版 lief 后重试")
            binary.add(rpath_cls(str(value)))
            changed = True
        except ReError:
            raise
        except Exception as exc:
            raise ReError(f"LIEF 改 RPATH 失败：{exc}", hint="确认 ELF 完整；必要时用 patchelf") from exc
    target = Path(out) if out else Path(path)
    try:
        binary.write(str(target))
    except Exception as exc:
        raise ReError(f"LIEF 写回失败：{exc}", hint="确认目标目录可写") from exc
    return {"path": str(path), "rpath": value, "out": str(target)}
