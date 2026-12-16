"""PE 补丁计划：改字节、加节、装跳板，全部数据化成可重放的 JSON。

一次 apply 只做三步：

1. 在一块内存镜像上按 ops 顺序执行；任何一条失败就整体放弃——绝不写半个文件；
2. 原子替换落盘；
3. 重新读回文件，逐条比对写入的字节，返回 verify。

计划是纯数据，所以能存盘、能 review、能重放，也能 ``dry_run=True`` 只看会改哪儿。
detour 支持两种：x86/x64 的 PE 用 ``E9 rel32`` 跳板；ARM64 ELF 用 4 字节 B/BL
跳板（±128MB）并重定位 ADRP+ADD 字面量池。字节字段也可写成 ``asm``（可选 keystone）。

计划 schema（JSON）：:

    {
      "file": "target.exe",                  # 必需；相对路径按计划文件所在目录解析
      "ops": [
        # 二选一：offset（文件偏移）或 va（内存地址）；两个都给时按 offset
        {"kind": "patch", "offset": "0x43f766", "bytes": "ba 6a 57 00 00", "note": "改立即数"},
        {"kind": "patch", "va": "0x14001ebe0", "bytes": "b8 01 00 00 00 c3"},

        # bytes 与 file 二选一；characteristics 省略时用 0x60000020
        {"kind": "add_section", "name": ".zjj", "file": "cave.bin",
         "characteristics": "0x60000020"},

        # section 省略时自动建 .pwre 节；code 省略时只搬运原始指令再跳回
        {"kind": "detour", "at": "0x47986c", "section": ".zjj",
         "code": "53 50 52 51 ... c3", "note": "装 5 字节 E9 跳板"}
      ]
    }
"""

from __future__ import annotations

import json
import os
import re
import struct
import subprocess
from pathlib import Path

import pefile
from capstone import CS_ARCH_X86, CS_MODE_32, CS_MODE_64, Cs
from capstone.x86 import X86_OP_MEM, X86_REG_RIP

from .errors import ReError

JUMP_SIZE = 5                     # E9 rel32
MAX_RELOC = 16                    # 找指令边界时最多看多少字节
SECTION_HEADER_SIZE = 40
DEFAULT_CHARACTERISTICS = 0x60000020  # CODE | EXECUTE | READ
DEFAULT_CAVE = ".pwre"
MEM_EXECUTE = 0x20000000

# 节表项（40 字节定长）里几个要用到的字段偏移
SEC_VIRTUAL_SIZE = 8
SEC_RAW_SIZE = 16

_HEX_SEP = re.compile(r"[\s,_:;\-]")
_HEX_PREFIX = re.compile(r"(?:0[xX]|\\(?:x|X))")


# --------------------------------------------------------------------------
# 小工具
# --------------------------------------------------------------------------

def _align(value: int, alignment: int) -> int:
    if alignment <= 0:
        return value
    return (value + alignment - 1) // alignment * alignment


def _int(value, what: str) -> int:
    """接受 JSON 里的数字，也接受 "0x43f766" 这种字符串。"""
    if isinstance(value, bool):
        raise ReError(
            f"{what} 要整数，收到布尔值",
            hint="地址/偏移写成十进制或 0x 十六进制，例如 \"0x14001ebe0\"",
        )
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        try:
            return int(value.strip(), 0)
        except ValueError:
            raise ReError(
                f"{what} 不是整数：{value!r}",
                hint="地址/偏移写成十进制或 0x 十六进制，例如 \"0x14001ebe0\"",
            ) from None
    raise ReError(
        f"{what} 要整数，收到 {type(value).__name__}",
        hint="地址/偏移写成十进制或 0x 十六进制，例如 \"0x14001ebe0\"",
    )


def _hex_bytes(value, what: str) -> bytes:
    """解析十六进制串：允许空格/逗号/冒号分隔，也允许 0x / \\x 前缀。"""
    if isinstance(value, (bytes, bytearray)):
        return bytes(value)
    if value is None:
        return b""
    if not isinstance(value, str):
        raise ReError(
            f"{what} 要十六进制字符串，收到 {type(value).__name__}",
            hint="写成 \"ba 6a 57 00 00\" 或 \"b801000000c3\"",
        )
    text = _HEX_PREFIX.sub("", _HEX_SEP.sub("", value))
    if not text:
        return b""
    if len(text) % 2:
        raise ReError(
            f"{what} 的十六进制长度不符：{len(text)} 个字符（奇数）",
            hint="每个字节两位十六进制，例如 \"ba 6a 57 00 00\"",
        )
    try:
        return bytes.fromhex(text)
    except ValueError:
        raise ReError(
            f"{what} 里有非十六进制字符：{value.strip()[:60]!r}",
            hint="只接受 0-9 a-f；分隔符只能用空格/逗号；别把注释写进 bytes",
        ) from None


def _asm_bytes(value, arch: int, mode: int, what: str) -> bytes:
    """把汇编文本汇编成字节（可选依赖 keystone-engine）。

    缺依赖时报 code=3 并给出确切安装命令，绝不静默降级成"忽略 asm"。
    """
    if not isinstance(value, str) or not value.strip():
        raise ReError(
            f"{what} 要是非空汇编文本",
            hint='写成 "asm": "mov eax, 1; ret"',
        )
    try:
        import keystone as ks
    except ImportError:
        raise ReError(
            f"{what} 用了 asm 字段，但缺 keystone-engine",
            hint="这是可选依赖：在本技能目录执行 .venv\\Scripts\\pip install keystone-engine 安装后重试；"
                 "也可以把汇编结果手抄进 bytes 字段",
            code=3,
        ) from None
    try:
        engine = ks.Ks(arch, mode)
        encoding, _ = engine.asm(value)
    except Exception as exc:
        raise ReError(
            f"{what} 汇编失败：{exc}",
            hint="检查语法与架构（x86/x64/ARM64）；也可以把结果手抄进 bytes 字段",
        ) from None
    if not encoding:
        raise ReError(f"{what} 汇编结果为空", hint="给一条真实指令，例如 \"mov eax, 1; ret\"")
    return bytes(encoding)


def _asm_mode_from_bits(bits: int) -> tuple[int, int]:
    """PE 的位数 → keystone (arch, mode)。"""
    import keystone as ks

    return (ks.KS_ARCH_X86, ks.KS_MODE_64 if bits == 64 else ks.KS_MODE_32)


def _asm_mode_from_elf(raw: bytes) -> tuple[int, int]:
    """从 ELF e_machine 推 keystone (arch, mode)；不支持的架构报错。"""
    import keystone as ks

    if len(raw) < 20 or raw[:4] != b"\x7fELF":
        raise ReError("不是 ELF，无法从 asm 推架构", hint="确认文件是 ELF；或直接用 bytes 字段")
    little = raw[5] == 1
    machine = int.from_bytes(raw[18:20], "little" if little else "big")
    endian = ks.KS_MODE_LITTLE_ENDIAN if little else ks.KS_MODE_BIG_ENDIAN
    table = {
        3: (ks.KS_ARCH_X86, ks.KS_MODE_32),
        62: (ks.KS_ARCH_X86, ks.KS_MODE_64),
        40: (ks.KS_ARCH_ARM, ks.KS_MODE_ARM | endian),
        183: (ks.KS_ARCH_ARM64, endian),
    }
    if machine not in table:
        raise ReError(
            f"ELF 架构 {machine:#x} 不支持 asm 汇编",
            hint="目前支持 x86/x64/ARM/ARM64；其它架构请把汇编结果手抄进 bytes 字段",
        )
    return table[machine]


def _payload_bytes(op: dict, state, what: str, key: str = "bytes") -> bytes:
    """读 op 的 bytes/asm 字段：asm 优先，两者都给时按 asm 并告警。"""
    asm = op.get("asm")
    if asm is not None:
        if op.get(key) is not None and state is not None:
            state.warn(f"{what} 同时给了 asm 和 {key}，按 asm 处理")
        bits = getattr(state.image, "bits", 64) if state is not None else 64
        arch, mode = _asm_mode_from_bits(bits)
        return _asm_bytes(asm, arch, mode, f"{what}.asm")
    return _hex_bytes(op.get(key), f"{what}.{key}")


def _section_name(value, where: str) -> bytes:
    if not isinstance(value, str) or not value.strip():
        raise ReError(
            f"{where}.name 要一个非空节名",
            hint="节名最长 8 字节，例如 .zjj",
        )
    raw = value.encode("utf-8")
    if len(raw) > 8:
        raise ReError(
            f"{where}.name 太长：{len(raw)} 字节，PE 节名最多 8 字节",
            hint="换成短名字，例如 .zjj / .pwre",
        )
    return raw.ljust(8, b"\0")


def _change(kind, label, offset, before, after, note="", **extra) -> dict:
    row = {
        "kind": kind,
        "label": label,
        "offset": int(offset),
        "length": len(after),
        "before": bytes(before).hex(),
        "after": bytes(after).hex(),
        "note": note or "",
    }
    row.update(extra)
    return row


# --------------------------------------------------------------------------
# PE 视图：所有写入都落在一块 bytearray 上，结构性改动后重新解析
# --------------------------------------------------------------------------

def _parse_pe(data: bytes) -> pefile.PE:
    try:
        return pefile.PE(data=data, fast_load=True)
    except pefile.PEFormatError as exc:
        raise ReError(
            f"不是可解析的 PE：{exc}",
            hint="先用 re id 确认格式；ELF/固件/脚本没有 PE 节表，改不了",
        ) from exc
    except (ValueError, IndexError, KeyError, struct.error) as exc:
        raise ReError(
            f"PE 头解析失败（{type(exc).__name__}: {exc}）",
            hint="文件可能被截断或花过了头；换一份干净的原始文件再试",
        ) from exc


class _Image:
    """正在被改写的 PE：一张字节镜像 + 从镜像重新解析出来的 pefile 视图。"""

    def __init__(self, data: bytes):
        self.data = bytearray(data)
        self.pe = _parse_pe(bytes(self.data))

    def boundary_set(self, section) -> set[int]:
        """这一节里所有指令起始 VA。

        先用 rizin 把函数区间分析出来（aa; aflj），再在每个函数内部用 capstone
        线性解码——函数起点是可靠锚点，避免整节盲扫在数据岛处失步（curl.exe 的
        .text 就是这种）。rizin 不可用或没分析出函数时退回整节线性扫。
        """
        cache = getattr(self, "_bounds_cache", None)
        if cache is None:
            cache = self._bounds_cache = {}
        key = section["name"]
        if key in cache:
            return cache[key]

        lo = section["va"]
        hi = lo + max(section["vsize"], section["raw_size"])
        md = Cs(CS_ARCH_X86, CS_MODE_64 if self.bits == 64 else CS_MODE_32)
        starts: set[int] = set()

        source = getattr(self, "source_path", None)
        if source:
            for fva, fsize in _rizin_function_ranges(Path(str(source))):
                if not (lo <= fva < hi):
                    continue
                offset = self.va_to_offset(fva, 1)
                chunk = bytes(self.data[offset:offset + min(fsize, hi - fva)])
                starts.update(insn.address for insn in md.disasm(chunk, fva))

        if not starts:
            size = min(section["vsize"], section["raw_size"]) or section["vsize"]
            chunk = bytes(self.data[section["raw_offset"]:section["raw_offset"] + size])
            starts = {insn.address for insn in md.disasm(chunk, lo)}

        cache[key] = starts
        return starts

    # ---- 基本信息 ------------------------------------------------------
    def refresh(self) -> None:
        self.pe = _parse_pe(bytes(self.data))

    @property
    def bits(self) -> int:
        return 64 if self.pe.OPTIONAL_HEADER.Magic == 0x20B else 32

    @property
    def image_base(self) -> int:
        return self.pe.OPTIONAL_HEADER.ImageBase

    @property
    def section_alignment(self) -> int:
        return self.pe.OPTIONAL_HEADER.SectionAlignment

    @property
    def file_alignment(self) -> int:
        return self.pe.OPTIONAL_HEADER.FileAlignment

    @property
    def size_of_headers(self) -> int:
        return self.pe.OPTIONAL_HEADER.SizeOfHeaders

    @property
    def size_of_image(self) -> int:
        return self.pe.OPTIONAL_HEADER.SizeOfImage

    @property
    def size_of_image_offset(self) -> int:
        return self.pe.OPTIONAL_HEADER.get_field_absolute_offset("SizeOfImage")

    @property
    def number_of_sections_offset(self) -> int:
        return self.pe.FILE_HEADER.get_field_absolute_offset("NumberOfSections")

    @property
    def section_table_offset(self) -> int:
        return self.pe.OPTIONAL_HEADER.get_file_offset() + self.pe.FILE_HEADER.SizeOfOptionalHeader

    def sections(self) -> list[dict]:
        rows = []
        for index, section in enumerate(self.pe.sections):
            rows.append({
                "index": index,
                "name": section.Name.rstrip(b"\0").decode("utf-8", "replace"),
                "va": self.image_base + section.VirtualAddress,
                "rva": section.VirtualAddress,
                "vsize": section.Misc_VirtualSize,
                "raw_offset": section.PointerToRawData,
                "raw_size": section.SizeOfRawData,
                "characteristics": section.Characteristics,
                "header_offset": section.get_file_offset(),
            })
        return rows

    def section(self, name: str) -> dict | None:
        for row in self.sections():
            if row["name"] == name:
                return row
        return None

    def section_by_va(self, va: int) -> dict | None:
        for row in self.sections():
            span = max(row["vsize"], row["raw_size"])
            if row["va"] <= va < row["va"] + span:
                return row
        return None

    # ---- VA -> 文件偏移 ------------------------------------------------
    def va_to_offset(self, va: int, length: int = 1) -> int:
        """VA 换算成文件偏移。换算本身交给 pefile，边界由节表把关。"""
        base = self.image_base
        if va < base:
            raise ReError(
                f"VA {va:#x} 比映像基址 {base:#x} 还小",
                hint="VA 是内存地址（ImageBase + RVA）；想按文件偏移改请用 offset",
            )
        rva = va - base
        section = self.pe.get_section_by_rva(rva)
        if section is None:
            raise ReError(
                f"VA {va:#x}（RVA {rva:#x}）不在任何节内",
                hint="用 re id 看节表；检查 --plan 里的 VA 是否落在 .text 内",
            )
        row = self.section(section.Name.rstrip(b"\0").decode("utf-8", "replace"))
        delta = rva - section.VirtualAddress
        # 节的末尾可能只有虚拟空间（VirtualSize > SizeOfRawData），那里没有字节可改
        limit = max(0, min(row["vsize"], row["raw_size"])) if row["vsize"] else row["raw_size"]
        if delta + length > limit:
            raise ReError(
                f"VA {va:#x} 的写入越出 {row['name']} 的已初始化数据："
                f"节内可用 {limit:#x} 字节，请求写到 {delta + length:#x}",
                hint="检查 VA 和字节数；补丁不能跨节，也不能写进只占虚拟空间的尾巴",
            )
        offset = self.pe.get_offset_from_rva(rva)
        if offset is None or offset < 0 or offset + length > len(self.data):
            raise ReError(
                f"VA {va:#x} 换算出的文件偏移 {offset} 落在文件外",
                hint="节表可能被改坏了；用 pefile 单独解析一遍核对 PointerToRawData",
            )
        return offset

    # ---- 写入与记录 ----------------------------------------------------
    def put(self, offset: int, payload: bytes) -> None:
        self.data[offset:offset + len(payload)] = payload

    def set_u16(self, offset: int, value: int, label: str, state: "_State", note: str = "") -> dict:
        before = bytes(self.data[offset:offset + 2])
        after = struct.pack("<H", value)
        self.put(offset, after)
        row = _change("header", label, offset, before, after, note)
        state.changes.append(row)
        return row

    def set_u32(self, offset: int, value: int, label: str, state: "_State", note: str = "") -> dict:
        before = bytes(self.data[offset:offset + 4])
        after = struct.pack("<I", value)
        self.put(offset, after)
        row = _change("header", label, offset, before, after, note)
        state.changes.append(row)
        return row

    # ---- 布局计算 ------------------------------------------------------
    def _next_va(self) -> int:
        end = self.image_base + _align(self.size_of_headers, self.section_alignment)
        for row in self.sections():
            span = max(row["vsize"], row["raw_size"])
            end = max(end, row["va"] + _align(span, self.section_alignment))
        return _align(end, self.section_alignment)

    def plan_section(self, name: bytes, payload: bytes, characteristics: int,
                     vsize: int | None = None, where: str = "add_section") -> dict:
        """算好新节的落点，不动文件。返回一个可以直接交给 commit_section 的布局。"""
        fa = self.file_alignment
        sa = self.section_alignment
        raw_size = _align(len(payload), fa)
        virtual_size = len(payload) if vsize is None else vsize
        raw_offset = _align(len(self.data), fa)
        va = self._next_va()
        entry = self.section_table_offset + len(self.pe.sections) * SECTION_HEADER_SIZE
        if entry + SECTION_HEADER_SIZE > self.size_of_headers:
            raise ReError(
                f"节表放不下第 {len(self.pe.sections) + 1} 个节：表项要写到 {entry + SECTION_HEADER_SIZE:#x}，"
                f"但 SizeOfHeaders 只有 {self.size_of_headers:#x}",
                hint="这个 PE 的头部空间不够；先减小 SizeOfHeaders 之前的对齐，或者用 patch 改现有节而不是加节",
            )
        if entry + SECTION_HEADER_SIZE > raw_offset:
            raise ReError(
                f"节表要写到 {entry + SECTION_HEADER_SIZE:#x}，会和第一个节的原始数据（{raw_offset:#x}）重叠",
                hint="文件头太挤；改用 patch，或先把 SizeOfHeaders 调大再重排节",
            )
        header = struct.pack(
            "<8sIIIIIIHHI",
            name, virtual_size, va - self.image_base, raw_size, raw_offset,
            0, 0, 0, 0, characteristics,
        )
        # SizeOfImage 是 RVA 口径，不能拿绝对 VA 去算
        size_of_image = max(self.size_of_image,
                            _align(va - self.image_base + virtual_size, sa))
        return {
            "name": name.rstrip(b"\0").decode("utf-8", "replace"),
            "va": va,
            "rva": va - self.image_base,
            "vsize": virtual_size,
            "raw_offset": raw_offset,
            "raw_size": raw_size,
            "characteristics": characteristics,
            "payload": payload,
            "header": header,
            "entry_offset": entry,
            "size_of_image": size_of_image,
            "where": where,
        }

    def commit_section(self, layout: dict, state: "_State", status: str = "added") -> dict:
        """把 plan_section 的布局真正写进镜像，并同步头部计数。"""
        need = layout["raw_offset"] + layout["raw_size"]
        if len(self.data) < need:
            self.data.extend(b"\0" * (need - len(self.data)))
        self.put(layout["raw_offset"], layout["payload"])
        before = bytes(self.data[layout["entry_offset"]:layout["entry_offset"] + SECTION_HEADER_SIZE])
        self.put(layout["entry_offset"], layout["header"])
        state.changes.append(_change(
            "add_section", f"section[{layout['name']}]", layout["entry_offset"],
            before, layout["header"],
            f"VA {layout['va']:#x} / raw {layout['raw_offset']:#x} / vsize {layout['vsize']:#x}",
            va=layout["va"],
        ))
        count = len(self.pe.sections) + 1
        self.set_u16(self.number_of_sections_offset, count, "NumberOfSections", state,
                     f"{count - 1} -> {count}")
        if layout["size_of_image"] != self.size_of_image:
            self.set_u32(self.size_of_image_offset, layout["size_of_image"], "SizeOfImage", state,
                         f"{self.size_of_image:#x} -> {layout['size_of_image']:#x}")
        self.refresh()
        row = {
            "name": layout["name"],
            "index": count - 1,
            "va": layout["va"],
            "vsize": layout["vsize"],
            "raw_offset": layout["raw_offset"],
            "raw_size": layout["raw_size"],
            "characteristics": layout["characteristics"],
            "status": status,
            "grew": False,
        }
        state.sections.append(row)
        return row

    # ---- 代码洞 --------------------------------------------------------
    def _extend_section(self, row: dict, end_needed: int, state: "_State") -> None:
        """把节在文件尾部的原始数据往后长（只允许长在文件末尾的那一节）。"""
        others = [r for r in self.sections()
                  if r["index"] != row["index"] and r["raw_offset"] > row["raw_offset"]]
        if others:
            raise ReError(
                f"节 {row['name']} 后面还有 {others[0]['name']} 的原始数据，没法就地加长",
                hint="把补丁节放到文件最后（先 add_section 建一个足够大的节），再让 detour 指过去",
            )
        tail = row["raw_offset"] + row["raw_size"]
        if tail < len(self.data):
            raise ReError(
                f"节 {row['name']} 之后还有 {len(self.data) - tail:#x} 字节附加数据（overlay），"
                "直接加长会把那段盖掉",
                hint="先把 overlay 挪到别处，或者用 add_section 在文件末尾新建一个节当代码洞",
            )
        if row["raw_size"] and end_needed <= row["raw_size"]:
            return
        new_raw = _align(end_needed, self.file_alignment)
        if new_raw < row["raw_size"]:
            new_raw = row["raw_size"]
        need = row["raw_offset"] + new_raw
        if len(self.data) < need:
            self.data.extend(b"\0" * (need - len(self.data)))
        self.set_u32(row["header_offset"] + SEC_RAW_SIZE, new_raw,
                     f"{row['name']}.SizeOfRawData", state,
                     f"{row['raw_size']:#x} -> {new_raw:#x}")

    def reserve_cave(self, name: str, need: int, state: "_State", where: str) -> dict:
        """在指定节里预留 need 字节的代码洞，返回 {va, offset, section, status}。"""
        row = self.section(name)
        if row is None:
            layout = self.plan_section(
                _section_name(name, where),
                b"\0" * _align(need, self.file_alignment),
                DEFAULT_CHARACTERISTICS,
                vsize=need,
                where=where,
            )
            self.commit_section(layout, state, status="added")
            return {"va": layout["va"], "offset": layout["raw_offset"],
                    "section": name, "status": "created"}

        if row["raw_size"] == 0 or row["raw_offset"] == 0:
            raise ReError(
                f"节 {name} 没有原始数据（PointerToRawData/SizeOfRawData 为 0），当不了代码洞",
                hint="用 add_section 新建一个带数据的节来放跳板",
            )
        if row["vsize"] > row["raw_size"]:
            raise ReError(
                f"节 {name} 的 VirtualSize（{row['vsize']:#x}）比 SizeOfRawData（{row['raw_size']:#x}）大，"
                "末尾没有落盘字节可以当代码洞",
                hint="换一个节名，或者用 add_section 新建一个节来放跳板",
            )
        used = row["vsize"] if 0 < row["vsize"] <= row["raw_size"] else row["raw_size"]
        if row["raw_size"] and used > row["raw_size"]:
            used = row["raw_size"]
        end_needed = used + need
        if end_needed > row["raw_size"]:
            self._extend_section(row, end_needed, state)
            row = self.section(name) or row
        new_vsize = max(row["vsize"], end_needed)
        if new_vsize != row["vsize"]:
            self.set_u32(row["header_offset"] + SEC_VIRTUAL_SIZE, new_vsize,
                         f"{name}.VirtualSize", state,
                         f"{row['vsize']:#x} -> {new_vsize:#x}")
        size_of_image = max(
            self.size_of_image,
            _align(row["va"] - self.image_base + new_vsize, self.section_alignment),
        )
        if size_of_image != self.size_of_image:
            self.set_u32(self.size_of_image_offset, size_of_image, "SizeOfImage", state,
                         f"{self.size_of_image:#x} -> {size_of_image:#x}")
        self.refresh()
        row = self.section(name) or row
        record = {
            "name": name,
            "index": row["index"],
            "va": row["va"],
            "vsize": new_vsize,
            "raw_offset": row["raw_offset"],
            "raw_size": row["raw_size"],
            "characteristics": row["characteristics"],
            "status": "grown",
            "grew": True,
        }
        # 同一份计划里先 add_section 再往里塞跳板：合成一行，别在报告里出现两次
        for existing in state.sections:
            if existing["name"] == name and existing["index"] == row["index"]:
                existing.update({key: value for key, value in record.items() if key != "status"})
                break
        else:
            state.sections.append(record)
        return {"va": row["va"] + used, "offset": row["raw_offset"] + used,
                "section": name, "status": "grown"}


# --------------------------------------------------------------------------
# 单条操作的实现
# --------------------------------------------------------------------------

class _State:
    def __init__(self, image: _Image):
        self.image = image
        self.changes: list[dict] = []
        self.sections: list[dict] = []
        self.warnings: list[str] = []

    def warn(self, text: str) -> None:
        if text not in self.warnings:
            self.warnings.append(text)


def _op_patch(state: _State, op: dict, where: str) -> None:
    image = state.image
    data = _payload_bytes(op, state, where)
    if not data:
        raise ReError(
            f"{where}.bytes 是空的",
            hint="至少写一个字节，例如 \"90\"；空补丁没有意义",
        )
    note = str(op.get("note") or "")
    va = None
    if op.get("offset") is not None:
        offset = _int(op["offset"], f"{where}.offset")
        if op.get("va") is not None:
            state.warn(f"{where} 同时给了 offset 和 va，按 offset 处理（偏移优先）")
        if offset < 0 or offset + len(data) > len(image.data):
            raise ReError(
                f"{where} 越界：offset {offset:#x} + {len(data)} 字节超出文件大小 {len(image.data):#x}",
                hint="检查 offset 是否落在文件内；要在尾部加代码请用 add_section",
            )
    elif op.get("va") is not None:
        va = _int(op["va"], f"{where}.va")
        offset = image.va_to_offset(va, len(data))
        section = image.section_by_va(va)
        if section and not section["characteristics"] & MEM_EXECUTE:
            state.warn(f"{where} 的 VA {va:#x} 落在不可执行的节 {section['name']} 里")
    else:
        raise ReError(
            f"{where} 需要 offset 或 va 之一",
            hint="按文件偏移改写 \"offset\": \"0x43f766\"；按内存地址改写 \"va\": \"0x14001ebe0\"",
        )
    before = bytes(image.data[offset:offset + len(data)])
    image.put(offset, data)
    state.changes.append(_change("patch", "patch", offset, before, data, note, va=va))


def _section_payload(op: dict, where: str, state: _State) -> bytes:
    if op.get("bytes") is not None:
        if op.get("file") is not None:
            state.warn(f"{where} 同时给了 bytes 和 file，按 bytes 处理")
        payload = _payload_bytes(op, state, where)
    elif op.get("asm") is not None:
        payload = _payload_bytes(op, state, where)
    elif op.get("file") is not None:
        source = Path(str(op["file"]))
        try:
            # patch 操作要整份洞代码写进二进制（豁免流式/截断），有上限由计划文件约束
            payload = source.read_bytes()
        except FileNotFoundError:
            raise ReError(
                f"{where}.file 不存在：{source}",
                hint="路径写错了；相对路径按计划文件所在目录解析，先确认 cave.bin 在哪",
            ) from None
        except OSError as exc:
            raise ReError(
                f"{where}.file 读不了：{exc}",
                hint="确认文件权限，或者把内容直接写进 bytes",
            ) from None
    else:
        raise ReError(
            f"{where} 需要 bytes 或 file 之一",
            hint="内容短就直接写 \"bytes\": \"...\"；长一点就放文件里用 \"file\": \"cave.bin\"",
        )
    if not payload:
        raise ReError(
            f"{where} 的内容是空的",
            hint="新节至少要有一个字节，否则加载器会当成空节",
        )
    return payload


def _op_add_section(state: _State, op: dict, where: str) -> None:
    image = state.image
    name = op.get("name")
    name_bytes = _section_name(name, where)
    text = name_bytes.rstrip(b"\0").decode("utf-8", "replace")
    if image.section(text):
        raise ReError(
            f"{where} 要加的节 {text} 已经存在",
            hint="节名重复会让加载器行为不确定；换一个名字，或者用 detour 往现有节里塞",
        )
    payload = _section_payload(op, where, state)
    characteristics = DEFAULT_CHARACTERISTICS
    raw_flags = op.get("characteristics")
    if raw_flags is None:
        raw_flags = op.get("section_characteristics")
    if raw_flags is not None:
        characteristics = _int(raw_flags, f"{where}.characteristics")
        if not 0 <= characteristics <= 0xFFFFFFFF:
            raise ReError(
                f"{where}.characteristics 超出 32 位：{characteristics}",
                hint="照规范写 0x60000020（代码可执行可读）之类的 32 位值",
            )
    if not characteristics & MEM_EXECUTE:
        state.warn(f"{where} 新建的节 {text} 没有执行权限（0x{characteristics:08x}），放代码不会被执行")
    layout = image.plan_section(name_bytes, payload, characteristics, where=where)
    image.commit_section(layout, state)


_RIZIN_FUNC_CACHE: dict[str, list[tuple[int, int]]] = {}


def _rizin_function_ranges(path: Path) -> list[tuple[int, int]]:
    """用 rizin 分析函数区间 [(vaddr, size)]；失败返回空，让调用方退回盲扫。"""
    key = str(path)
    if key in _RIZIN_FUNC_CACHE:
        return _RIZIN_FUNC_CACHE[key]
    ranges: list[tuple[int, int]] = []
    try:
        from . import engines

        rizin = engines.rizin_path()
        if rizin:
            # 小文件用 aaa（深分析，函数覆盖才够），大文件退回 aa 免得等太久
            try:
                big = Path(key).stat().st_size > 8 * 1024 * 1024
            except OSError:
                big = True
            script = "aa; aflj" if big else "aaa; aflj"
            proc = subprocess.run(
                [rizin, "-q", "-e", "scr.color=0", "-c", script, key],
                capture_output=True, text=True, timeout=300,
            )
            for row in json.loads(proc.stdout or "[]"):
                offset = int(row.get("offset") or row.get("vaddr") or 0)
                size = int(row.get("size") or 0)
                if offset > 0 and size > 0:
                    ranges.append((offset, size))
    except Exception:
        ranges = []
    _RIZIN_FUNC_CACHE[key] = ranges
    return ranges


def _is_instruction_boundary(image: _Image, at_offset: int, at_va: int) -> bool:
    """at 是不是真实指令边界。

    做法：从 at-1..at-4 各解一条指令，只要有一条指令跨过 at（起点 < at < 起点+长度），
    就判"不是边界"——宁可让用户显式加 allow_unaligned，也不要静默产出会崩的二进制。
    """
    section = image.section_by_va(at_va)
    if not section:
        return False                         # 不在任何节里，不能当代码落点
    return at_va in image.boundary_set(section)


def _reloc_len(image: _Image, at_offset: int, at_va: int) -> tuple[int, list]:
    """从 at 开始找第一条使覆盖长度 ≥5 的指令边界，返回 (N, 指令列表)。"""
    chunk = bytes(image.data[at_offset:at_offset + MAX_RELOC])
    md = Cs(CS_ARCH_X86, CS_MODE_64 if image.bits == 64 else CS_MODE_32)
    md.detail = True
    total = 0
    insns = []
    for insn in md.disasm(chunk, at_va):
        insns.append(insn)
        total += insn.size
        if total >= JUMP_SIZE:
            break
    if total < JUMP_SIZE:
        raise ReError(
            f"{at_va:#x} 起 {MAX_RELOC} 字节内凑不出 {JUMP_SIZE} 字节的完整指令边界"
            f"（capstone 只认出 {total} 字节完整指令）",
            hint="换一个函数入口/指令边界当 detour 点；或者确认 at 是代码而不是数据",
        )
    return total, insns


def _rel32(instr_va: int, target_va: int, what: str) -> bytes:
    delta = target_va - (instr_va + JUMP_SIZE)
    if not -(1 << 31) <= delta < (1 << 31):
        raise ReError(
            f"{what} 的距离 {delta} 超出 rel32 范围",
            hint="跳板离得太远；把补丁节放在代码节附近，或改成两跳（先跳到中间洞再绝对跳）",
        )
    return struct.pack("<i", delta)


# --------------------------------------------------------------------------
# ARM64：4 字节定长指令，B/BL 相对跳转 ±128MB，ADRP+ADD 字面量池重定位
# --------------------------------------------------------------------------

ARM64_WORD = 4
ARM64_BRANCH_RANGE = 128 << 20  # imm26 有符号 ×4 = ±128 MiB


def _arm64_branch(instr_va: int, target_va: int, link: bool = False, what: str = "ARM64 跳转") -> bytes:
    """编码一条 B（link=False）或 BL（link=True）指令，超 ±128MB 明确拒绝。"""
    delta = target_va - instr_va
    if delta % 4:
        raise ReError(f"{what} 的目标 {target_va:#x} 不是 4 字节对齐", hint="ARM64 指令必须 4 字节对齐")
    if not -ARM64_BRANCH_RANGE <= delta < ARM64_BRANCH_RANGE:
        raise ReError(
            f"{what} 的距离 {delta:#x} 超出 ±{ARM64_BRANCH_RANGE >> 20}MB（ARM64 B/BL 范围）",
            hint="把代码洞放得离 detour 点更近（128MB 内）",
        )
    imm26 = (delta // 4) & 0x03FFFFFF
    opcode = 0x94000000 if link else 0x14000000
    return struct.pack("<I", opcode | imm26)


def _arm64_decode(raw: bytes, va: int):
    """用 capstone 解码 ARM64 指令；需要 detail 才能拿到 imm/寄存器。"""
    from capstone import CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN, Cs

    md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
    md.detail = True
    return list(md.disasm(raw, va))


def _arm64_insn_boundary(raw: bytes, va: int) -> int:
    """从 va 开始线性解码，返回要覆盖的完整指令字节数（≥4，ADRP+ADD 成对覆盖）。"""
    import capstone.arm64_const as a

    insns = _arm64_decode(raw[:64], va)
    if not insns:
        raise ReError(f"ARM64 detour 点 {va:#x} 解不出指令", hint="确认 at 是代码、4 字节对齐")
    total = 0
    for i, insn in enumerate(insns):
        total += insn.size
        if total < ARM64_WORD:
            continue
        # 刚覆盖的这条是 ADRP 且下一条是 ADD → 成对覆盖，否则字面量引用被 B 截断
        if insn.id == a.ARM64_INS_ADRP and i + 1 < len(insns) and insns[i + 1].id == a.ARM64_INS_ADD:
            total += insns[i + 1].size
        break
    return total


def _arm64_relocate(insns, old_va: int, new_va: int, where: str) -> bytes:
    """搬运 ARM64 指令并重定位 ADRP+ADD 字面量池引用。

    ADRP 取页基址、紧随的 ADD 加页内偏移；两者合起来指向一个绝对地址。
    搬到新位置后，重新算页基址（ADRP 的 imm21，±4GB）与页内偏移（ADD 的 imm12），
    超范围明确拒绝。B/BL 也按新位置重算相对位移。
    """
    import capstone.arm64_const as a

    out = bytearray()
    i = 0
    while i < len(insns):
        insn = insns[i]
        raw = bytearray(insn.bytes)
        new_insn_va = new_va + (insn.address - old_va)

        if insn.id == a.ARM64_INS_ADRP and i + 1 < len(insns):
            nxt = insns[i + 1]
            if nxt.id == a.ARM64_INS_ADD and len(nxt.operands) >= 3:
                # ADRP 的目标页 + ADD 的页内偏移 = 实际引用地址
                page = insn.operands[1].imm
                low = nxt.operands[2].imm
                target = page + low
                # 新位置：ADRP 页对齐 + ADD 低 12 位
                new_page = target & ~0xFFF
                new_low = target & 0xFFF
                adrp_delta = new_page - (new_insn_va & ~0xFFF)
                if not -(1 << 31) <= adrp_delta < (1 << 31):
                    raise ReError(
                        f"{where} 的 ADRP+ADD 字面量 {target:#x} 搬到 {new_insn_va:#x} 后超 ±4GB",
                        hint="把代码洞放得离原代码更近",
                    )
                immhi = (adrp_delta >> 12) & 0x7FFFF
                rd = insn.operands[0].reg
                raw[:] = struct.pack("<I", 0x90000000 | (immhi << 5) | (rd & 0x1F))
                out += raw
                # 下一个 ADD：重算 imm12（低 12 位直接放，不移位）
                nxt_raw = bytearray(nxt.bytes)
                add_rd = nxt.operands[0].reg
                add_rn = nxt.operands[1].reg
                nxt_raw[:] = struct.pack("<I", 0x91000000 | ((new_low & 0xFFF) << 10) |
                                        ((add_rn & 0x1F) << 5) | (add_rd & 0x1F))
                out += nxt_raw
                i += 2
                continue

        if insn.id in (a.ARM64_INS_B, a.ARM64_INS_BL):
            target = insn.operands[0].imm
            out += _arm64_branch(new_insn_va, target, insn.id == a.ARM64_INS_BL,
                                 f"{where} 的 {insn.mnemonic}")
            i += 1
            continue

        out += raw
        i += 1
    return bytes(out)


def _rel_branch(raw: bytearray):
    """识别 x86 相对分支，返回 (宽度, 字段偏移, 类别)。"""
    if not raw:
        return None
    op = raw[0]
    if op in (0xE8, 0xE9):
        return (4, 1, "call" if op == 0xE8 else "jmp")
    if op == 0xEB or 0x70 <= op <= 0x7F:
        return (1, 1, "jmp" if op == 0xEB else "jcc")
    if 0xE0 <= op <= 0xE3:
        return (1, 1, "loop")
    if op == 0x0F and len(raw) >= 2 and 0x80 <= raw[1] <= 0x8F:
        return (4, 2, "jcc")
    return None


def _relocate(insns, dest_va: int, where: str, allow_unaligned: bool, final: bool = True) -> bytes:
    """按新地址重写要搬运的指令。

    - call/jmp rel32：重算位移
    - jcc/jmp rel8：放宽成 rel32（0F 8x / E9），否则搬远了必错
    - loop/jrcxz rel8：没有宽编码，直接拒绝
    - RIP 相对内存操作数：按新地址重算 disp32

    final=False 时只算长度（位移写 0），给"先定洞地址再定稿"的两趟流程用。
    """
    out = bytearray()
    for insn in insns:
        raw = bytearray(insn.bytes)
        new_va = dest_va + len(out)

        rip = next((o for o in insn.operands
                    if o.type == X86_OP_MEM and o.mem.base == X86_REG_RIP), None)
        if rip is not None:
            target = insn.address + insn.size + rip.mem.disp
            delta = (target - (new_va + insn.size)) if final else 0
            if not -(1 << 31) <= delta < (1 << 31):
                raise ReError(
                    f"{where} 要搬的 {insn.address:#x}（{insn.mnemonic}）是 RIP 相对寻址，"
                    f"搬到代码洞后位移 {delta} 超出 32 位",
                    hint="把补丁节放得离代码更近，或换一个落点",
                )
            raw[-4:] = struct.pack("<i", delta)
            out += raw
            continue

        spec = _rel_branch(raw)
        if spec is None:
            out += raw
            continue
        width, field_off, kind = spec

        if width == 1 and kind == "loop":
            raise ReError(
                f"{where} 要搬的 {insn.address:#x}（{insn.mnemonic}）是 loop/jrcxz 短跳，"
                "没有放宽编码，搬到代码洞后会跳错",
                hint="换一个 detour 点，避开这条指令",
            )

        old_rel = int.from_bytes(raw[field_off:field_off + width], "little", signed=True)
        target = insn.address + insn.size + old_rel

        if width == 1:                       # rel8 -> rel32
            head = b"\xe9" if kind == "jmp" else bytes([0x0F, raw[0] + 0x10])
            delta = (target - (new_va + len(head) + 4)) if final else 0
            if not -(1 << 31) <= delta < (1 << 31):
                raise ReError(
                    f"{where} 要搬的 {insn.address:#x}（{insn.mnemonic}）放宽成 rel32 后仍超范围",
                    hint="把补丁节放得离代码更近",
                )
            out += head + struct.pack("<i", delta)
            continue

        new_rel = (target - (new_va + insn.size)) if final else 0
        if not -(1 << 31) <= new_rel < (1 << 31):
            raise ReError(
                f"{where} 要搬的 {insn.address:#x}（{insn.mnemonic}）重定位后位移 {new_rel} 超出 rel32",
                hint="把补丁节放得离代码更近，或换一个落点",
            )
        raw[field_off:field_off + width] = new_rel.to_bytes(width, "little", signed=True)
        out += raw
    return bytes(out)


def _op_detour(state: _State, op: dict, where: str) -> None:
    image = state.image
    at = _int(op.get("at"), f"{where}.at")
    raw_code = op.get("code")
    if raw_code is None:
        raw_code = op.get("bytes")       # 允许把补丁代码写成 bytes
    if op.get("asm") is not None:
        bits = image.bits
        arch, mode = _asm_mode_from_bits(bits)
        code = _asm_bytes(op["asm"], arch, mode, f"{where}.asm")
    else:
        code = _hex_bytes(raw_code, f"{where}.code")
    note = str(op.get("note") or "")
    allow_unaligned = bool(op.get("allow_unaligned"))
    at_offset = image.va_to_offset(at, JUMP_SIZE)
    section = image.section_by_va(at)
    if section and not section["characteristics"] & MEM_EXECUTE:
        state.warn(f"{where} 的 at {at:#x} 落在不可执行的节 {section['name']} 里，跳板写进去也不会被执行")
    boundary_ok = _is_instruction_boundary(image, at_offset, at)
    verified = bool(op.get("verified_boundary"))
    if not boundary_ok and not verified and not allow_unaligned:
        raise ReError(
            f"{where} 的 at {at:#x} 没有被识别成指令边界（本节线性反汇编里没有它）",
            hint="先用 `re dis 文件 --at 0x… -n 5` 确认这是指令起始地址；"
                 "确认无误后在 op 里加 \"verified_boundary\": true；"
                 "确实要打在指令中间就加 \"allow_unaligned\": true（会警告，产物可能崩）",
        )
    if allow_unaligned and not boundary_ok:
        state.warn(
            f"{where}：at {at:#x} 落在指令中间（已按要求放行）；产物很可能在运行时崩溃，跑之前先备份"
        )
    elif verified and not boundary_ok:
        state.warn(
            f"{where}：at {at:#x} 是人工确认过的边界（自动判定不认它）；改完务必用 re dis 复核"
        )
    n, insns = _reloc_len(image, at_offset, at)
    image.va_to_offset(at, n)      # 按实际覆盖长度再验一次：不能写穿节尾/文件尾
    original = bytes(image.data[at_offset:at_offset + n])

    cave_name = op.get("section") or DEFAULT_CAVE
    cave_name = str(cave_name)
    moved_len = len(_relocate(insns, 0, where, allow_unaligned, final=False))
    stub_size = len(code) + moved_len + JUMP_SIZE
    slot = image.reserve_cave(cave_name, stub_size, state, where)
    cave_va = slot["va"]
    back_va = at + n
    moved = _relocate(insns, cave_va + len(code), where, allow_unaligned, final=True)
    back_instr = cave_va + len(code) + len(moved)
    stub = code + moved + b"\xe9" + _rel32(back_instr, back_va, f"{where} 的回跳")

    if slot["offset"] < at_offset + n and at_offset < slot["offset"] + len(stub):
        raise ReError(
            f"{where} 的代码洞（{cave_va:#x}）和 detour 点（{at:#x}）重叠",
            hint="换一个补丁节，或者把 at 放到代码洞之前的别处",
        )

    before_stub = bytes(image.data[slot["offset"]:slot["offset"] + len(stub)])
    image.put(slot["offset"], stub)
    state.changes.append(_change(
        "detour", "detour.cave", slot["offset"], before_stub, stub,
        f"跳板：{len(code)} 字节补丁代码 + {len(moved)} 字节原始指令 + E9 回跳 {back_va:#x}",
        va=cave_va, cave_va=cave_va, n=n,
    ))

    if allow_unaligned:
        for insn in insns:
            if any(operand.type == X86_OP_MEM and operand.mem.base == X86_REG_RIP
                   for operand in insn.operands):
                state.warn(
                    f"{where}：{insn.address:#x} 的 {insn.mnemonic} 用了 RIP 相对寻址，"
                    f"搬到 {cave_va:#x} 后语义会变；建议换 detour 点或手动修正这条指令"
                )

    before_at = bytes(image.data[at_offset:at_offset + n])
    jump = b"\xe9" + _rel32(at, cave_va, f"{where} 的前跳") + b"\x90" * (n - JUMP_SIZE)
    image.put(at_offset, jump)
    state.changes.append(_change(
        "detour", "detour.site", at_offset, before_at, jump,
        f"E9 跳到 {cave_va:#x}，at+5..at+{n} 填 NOP（N={n}）",
        va=at, cave_va=cave_va, n=n, target=back_va,
    ))


# --------------------------------------------------------------------------
# 计划与落盘
# --------------------------------------------------------------------------

def _plan_parts(plan) -> tuple[Path, list]:
    if not isinstance(plan, dict):
        raise ReError(
            "补丁计划要是一个 JSON 对象",
            hint='形如 {"file": "target.exe", "ops": [...]}',
        )
    target = plan.get("file")
    if not target:
        raise ReError(
            "计划里缺 file",
            hint='加一行 "file": "target.exe"；相对路径按计划文件所在目录解析',
        )
    ops = plan.get("ops")
    if ops is None:
        raise ReError(
            "计划里缺 ops",
            hint='加一行 "ops": [...]；空数组表示什么都不做',
        )
    if not isinstance(ops, list):
        raise ReError(
            f"ops 要数组，收到 {type(ops).__name__}",
            hint='写成 "ops": [{"kind": "patch", ...}]',
        )
    return Path(str(target)), ops


def _read_target(target: Path) -> bytes:
    if not target.exists():
        raise ReError(
            f"目标文件不存在：{target}",
            hint="检查 --plan 里的 file 路径；相对路径按计划文件所在目录解析",
        )
    if target.is_dir():
        raise ReError(
            f"目标是目录，不是文件：{target}",
            hint="指向具体的 exe/dll，不要指目录",
        )
    try:
        # patch 要整份目标做内存镜像并原子写回（豁免流式/截断）
        raw = target.read_bytes()
    except OSError as exc:
        raise ReError(
            f"读不了目标文件：{exc}",
            hint="确认权限；被调试器/杀软占用时先关掉",
        ) from exc
    if len(raw) < 0x40:
        raise ReError(
            f"{target.name} 只有 {len(raw)} 字节，连 DOS 头都不够",
            hint="先用 re id 认格式；这不是 PE",
        )
    return raw


def _write_atomic(target: Path, payload: bytes) -> None:
    tmp = target.with_name(target.name + ".pwre-tmp")
    try:
        tmp.write_bytes(payload)
        os.replace(tmp, target)
    except OSError as exc:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise ReError(
            f"写回失败：{exc}",
            hint="确认文件没被调试器/杀软占用；改一份副本更稳妥",
        ) from exc


def _verify(target: Path, expected: bytes, changes: list[dict]) -> tuple[bool, list[str]]:
    """重新读回文件，逐条断言写入的字节确实落地。"""
    try:
        # 自检要整份回读与内存镜像逐字节比对（豁免流式/截断）
        actual = target.read_bytes()
    except OSError as exc:
        return False, [f"自检读不回 {target}：{exc}"]
    problems: list[str] = []
    if actual != expected:
        problems.append(
            f"回读的文件与内存镜像不一致（磁盘 {len(actual)} 字节 / 预期 {len(expected)} 字节）"
        )
    for row in changes:
        offset = row["offset"]
        after = bytes.fromhex(row["after"])
        if expected[offset:offset + len(after)] != after:
            # 被后面的操作覆盖了：按最终镜像算，不拿它当失败
            row["superseded"] = True
            continue
        if actual[offset:offset + len(after)] != after:
            problems.append(f"{row['label']} @ {offset:#x} 写进去的字节和预期不符")
    return not problems, problems


def load_plan(path: Path) -> dict:
    """读一份补丁计划；相对路径按计划文件所在目录解析成绝对路径。"""
    source = Path(path)
    try:
        text = source.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        raise ReError(
            f"计划文件不存在：{source}",
            hint="先写一个 plan.json；内容形如 {\"file\": \"target.exe\", \"ops\": [...]}",
        ) from None
    except OSError as exc:
        raise ReError(
            f"读不了计划文件：{exc}",
            hint="确认路径和读权限",
        ) from None
    try:
        plan = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ReError(
            f"计划不是合法 JSON：第 {exc.lineno} 行 {exc.msg}",
            hint="JSON 不允许注释和尾逗号；用 python -m json.tool 验一遍",
        ) from None
    if not isinstance(plan, dict):
        raise ReError(
            "计划要是一个 JSON 对象",
            hint='形如 {"file": "target.exe", "ops": [...]}',
        )
    base = source.parent
    plan = dict(plan)
    if plan.get("file"):
        plan["file"] = str(_resolve(base, plan["file"]))
    ops = plan.get("ops")
    if isinstance(ops, list):
        plan["ops"] = [
            _resolve_op(base, op) if isinstance(op, dict) else op
            for op in ops
        ]
    return plan


def _resolve(base: Path, value) -> Path:
    candidate = Path(str(value))
    if candidate.is_absolute():
        return candidate
    return base / candidate


def _resolve_op(base: Path, op: dict) -> dict:
    if op.get("file"):
        row = dict(op)
        row["file"] = str(_resolve(base, row["file"]))
        return row
    return op


def _elf_va_to_offset(raw: bytes, va: int, size: int) -> int:
    """ELF 的 VA → 文件偏移（按 PT_LOAD 的 p_vaddr/p_filesz/p_offset 映射）。"""
    import io

    from elftools.elf.elffile import ELFFile

    with ELFFile(io.BytesIO(raw)) as elf:
        for segment in elf.iter_segments():
            if segment["p_type"] != "PT_LOAD":
                continue
            start = int(segment["p_vaddr"])
            if start <= va and va + size <= start + int(segment["p_filesz"]):
                return int(segment["p_offset"]) + (va - start)
    raise ReError(
        f"VA {va:#x}（{size} 字节）不在任何 PT_LOAD 段里",
        hint="ELF 的地址要落在有文件内容的段内；先 re elf 看段的 vaddr/file size，"
             "或者干脆用 offset（文件偏移）写",
    )


def _elf_is_arm64(raw: bytes) -> bool:
    """看 ELF e_machine 是不是 AArch64（183）。"""
    if len(raw) < 20 or raw[:4] != b"\x7fELF":
        return False
    little = raw[5] == 1
    machine = int.from_bytes(raw[18:20], "little" if little else "big")
    return machine == 183


def _elf_cave_va(raw: bytes, cave_offset: int) -> int:
    """把追加到文件尾的 cave 偏移映射成 VA（按最后一个 PT_LOAD）。"""
    import io

    from elftools.elf.elffile import ELFFile

    with ELFFile(io.BytesIO(raw)) as elf:
        segments = [s for s in elf.iter_segments() if s["p_type"] == "PT_LOAD"]
    if not segments:
        raise ReError("ELF 没有 PT_LOAD 段，装不了 ARM64 detour", hint="先 re elf 看段表")
    seg = max(segments, key=lambda s: int(s["p_offset"]) + int(s["p_filesz"]))
    va = int(seg["p_vaddr"]) + (cave_offset - int(seg["p_offset"]))
    if va < 0 or va & 3:
        raise ReError(f"cave VA {va:#x} 不合法（负数或非 4 字节对齐）", hint="检查 ELF 段布局")
    return va


def _elf_extend_load_for_cave(data: bytearray, raw: bytes, cave_offset: int,
                              cave_len: int) -> tuple[int, dict]:
    """扩展最后一个 PT_LOAD 的 p_filesz/p_memsz 覆盖追加的代码洞。

    否则 loader 不会映射洞所在 VA，B 跳板会跳进未映射/被清零内存而 SIGSEGV。
    返回 (段索引, 描述变更的 extra)。
    """
    import io

    from elftools.elf.elffile import ELFFile

    with ELFFile(io.BytesIO(raw)) as elf:
        segs = [(i, s) for i, s in enumerate(elf.iter_segments())
                if s["p_type"] == "PT_LOAD"]
    if not segs:
        raise ReError("ELF 没有 PT_LOAD 段，无法扩展代码洞映射", hint="先 re elf 看段表")
    idx, seg = max(segs, key=lambda is_: int(is_[1]["p_offset"]) + int(is_[1]["p_filesz"]))
    p_offset = int(seg["p_offset"])
    p_filesz = int(seg["p_filesz"])
    p_memsz = int(seg["p_memsz"])
    end = cave_offset + cave_len
    new_filesz = max(p_filesz, end - p_offset)
    new_memsz = max(p_memsz, new_filesz)

    # ELF 头：e_ident[4]=class(1=32/2=64), [5]=data(1=LE/2=BE)。
    is64 = len(raw) > 4 and raw[4] == 2
    endian = "little" if (len(raw) > 5 and raw[5] == 1) else "big"
    e_phoff_off, e_phoff_size = (32, 8) if is64 else (28, 4)
    e_phentsize_off = 54 if is64 else 42
    phoff = int.from_bytes(raw[e_phoff_off:e_phoff_off + e_phoff_size], endian)
    phentsize = int.from_bytes(raw[e_phentsize_off:e_phentsize_off + 2], endian)
    phdr = phoff + idx * phentsize
    fs_off, ms_off, fs_size = (32, 40, 8) if is64 else (16, 20, 4)
    data[phdr + fs_off:phdr + fs_off + fs_size] = new_filesz.to_bytes(fs_size, endian)
    data[phdr + ms_off:phdr + ms_off + fs_size] = new_memsz.to_bytes(fs_size, endian)
    return idx, {
        "load_segment": idx,
        "p_filesz": {"before": p_filesz, "after": new_filesz},
        "p_memsz": {"before": p_memsz, "after": new_memsz},
    }


def _op_elf_arm64_detour(data: bytearray, raw: bytes, op: dict, where: str,
                         changes: list, warnings: list) -> None:
    """ARM64 ELF 的 detour：B 跳到文件尾代码洞，洞里重定位原指令后 B 回来。"""
    at = _int(op.get("at"), f"{where}.at")
    if at & 3:
        raise ReError(f"{where}.at {at:#x} 不是 4 字节对齐", hint="ARM64 指令地址必须 4 对齐")
    at_offset = _elf_va_to_offset(bytes(data), at, ARM64_WORD)
    n = _arm64_insn_boundary(bytes(data[at_offset:at_offset + 64]), at)
    original = bytes(data[at_offset:at_offset + n])
    insns = _arm64_decode(original, at)

    if op.get("asm") is not None:
        arch, mode = _asm_mode_from_elf(raw)
        code = _asm_bytes(op["asm"], arch, mode, f"{where}.asm")
    else:
        raw_code = op.get("code") if op.get("code") is not None else op.get("bytes")
        code = _hex_bytes(raw_code, f"{where}.code")
    if not code:
        raise ReError(f"{where} 的补丁代码是空的", hint="至少给 4 字节 ARM64 指令")

    # 追加到文件尾，4 字节对齐
    while len(data) & 3:
        data.append(0)
    cave_offset = len(data)
    cave_va = _elf_cave_va(raw, cave_offset)
    moved = _arm64_relocate(insns, at, cave_va + len(code), where)
    back_from = cave_va + len(code) + len(moved)
    stub = code + moved + _arm64_branch(back_from, at + n, False, f"{where} 回跳")

    data.extend(stub)
    # 关键：把代码洞纳入最后一个 PT_LOAD 的映射，否则 loader 不会映射该 VA，
    # B 跳板跳过去就是未映射/被清零内存 → 运行时 SIGSEGV。
    _, load_ext = _elf_extend_load_for_cave(data, raw, cave_offset, len(stub))
    changes.append(_change(
        "detour", "detour.cave", cave_offset, b"", stub,
        f"ARM64 代码洞：{len(code)} 字节补丁 + {len(moved)} 字节重定位原指令 + B 回跳 {at + n:#x}",
        va=cave_va, cave_va=cave_va, n=n, load_extension=load_ext,
    ))
    jump = _arm64_branch(at, cave_va, False, f"{where} 前跳")
    before_at = bytes(data[at_offset:at_offset + n])
    data[at_offset:at_offset + n] = jump + b"\x1f\x20\x03\xd5" * ((n - 4) // 4)  # NOP 填充
    changes.append(_change(
        "detour", "detour.site", at_offset, before_at, bytes(data[at_offset:at_offset + n]),
        f"ARM64 B 跳到 {cave_va:#x}，其余字节 NOP",
        va=at, cave_va=cave_va, n=n, target=at + n,
    ))


def _apply_elf(target: Path, raw: bytes, ops: list, dry_run: bool) -> dict:
    """ELF（含 Android 的 .so）只支持按 offset/va 改字节。

    APK 里的补丁绝大多数是这种：在 libapp.so / libxxx.so 里把某个函数改成
    mov w0,#1; ret（ARM64 是 `20 00 80 52 c0 03 5f d6`）。PE 那套加节/跳板对
    ELF 不适用——没有节表、也不能随便挪段。
    """
    data = bytearray(raw)
    changes: list[dict] = []
    warnings: list[str] = []
    for index, op in enumerate(ops):
        where = f"ops[{index}]"
        if not isinstance(op, dict):
            raise ReError(
                f"{where} 不是对象",
                hint='每条操作是一个 JSON 对象，形如 {"kind": "patch", "offset": "0x100", "bytes": "90"}',
            )
        kind = op.get("kind")
        if kind == "detour":
            if not _elf_is_arm64(raw):
                raise ReError(
                    f"{where} 的 detour 只支持 ARM64 ELF（当前不是 AArch64）",
                    hint="x86/x64 用 PE detour；ARM64 ELF 才能装 B/BL 跳板",
                )
            _op_elf_arm64_detour(data, raw, op, where, changes, warnings)
            continue
        if kind != "patch":
            raise ReError(
                f"{where} 的 kind 是 {kind!r}，ELF 只支持 patch",
                hint="ARM64 ELF 还支持 detour（B/BL 跳板）；x86/x64 用 PE 的 add_section/detour",
            )
        if op.get("asm") is not None:
            arch, mode = _asm_mode_from_elf(raw)
            payload = _asm_bytes(op["asm"], arch, mode, f"{where}.asm")
        else:
            payload = _hex_bytes(op.get("bytes"), f"{where}.bytes")
        if not payload:
            raise ReError(
                f"{where}.bytes 是空的",
                hint="至少写一个字节，例如 \"c0035fd6\"（ret）",
            )
        va = None
        if op.get("offset") is not None:
            offset = _int(op["offset"], f"{where}.offset")
            if op.get("va") is not None:
                warnings.append(f"{where} 同时给了 offset 和 va，按 offset 处理（偏移优先）")
        elif op.get("va") is not None:
            va = _int(op["va"], f"{where}.va")
            offset = _elf_va_to_offset(raw, va, len(payload))
        else:
            raise ReError(
                f"{where} 需要 offset 或 va 之一",
                hint="写文件偏移用 \"offset\"；写虚拟地址用 \"va\"（先 re elf 看段表）",
            )
        if offset < 0 or offset + len(payload) > len(data):
            raise ReError(
                f"{where} 越界：offset {offset:#x} + {len(payload)} 字节超出文件大小 {len(data):#x}",
                hint="检查 offset：ELF 的文件偏移和虚拟地址通常不相等（差一个段偏移）",
            )
        before = bytes(data[offset:offset + len(payload)])
        data[offset:offset + len(payload)] = payload
        changes.append(_change("patch", "patch", offset, before, payload,
                               str(op.get("note") or ""), va=va))

    result = {
        "ok": True,
        "file": str(target),
        "dry_run": bool(dry_run),
        "format": "elf",
        "size_before": len(raw),
        "size_after": len(data),
        "changes": changes,
        "sections": [],
        "warnings": warnings,
        "verify": True,
    }
    if dry_run:
        return result
    _write_atomic(target, bytes(data))
    verify, problems = _verify(target, bytes(data), changes)
    result["verify"] = verify
    result["ok"] = verify
    if not verify:
        result["errors"] = problems
        result["hint"] = "文件已写入但自检不一致：先用备份恢复，再逐条查 plan"
    return result


def _int_of(value) -> int:
    """报告里的字段可能是 int，也可能是 {"rva":..} / {"va":..} 这样的字典。"""
    if isinstance(value, dict):
        for key in ("va", "rva", "offset", "value"):
            if isinstance(value.get(key), int):
                return value[key]
        return 0
    return int(value)


def _stub_bytes(report: dict) -> bytes:
    stub = report.get("stub")
    if isinstance(stub, dict):
        raw = stub.get("bytes")
        return bytes.fromhex(raw) if isinstance(raw, str) else bytes(raw or b"")
    return bytes(stub or b"")


def _after_va(report: dict) -> int:
    entry = report.get("entry")
    if isinstance(entry, dict):
        return int(entry.get("after_va") or entry.get("after_rva") or 0)
    return int(entry or 0)


def _jump_va(report: dict) -> int:
    jump = report.get("jump")
    if isinstance(jump, dict):
        return int(jump.get("target_va") or 0)
    return 0


def _apply_inject_ops(raw: bytes, inject_ops: list) -> tuple[bytes, list, list]:
    """先把"导入注入"类操作跑在原始字节上，再交给 _Image 继续处理其余操作。

    这类操作只追加节、改入口点，**不移动已有字节**，所以计划里其它 op 的
    offset 语义不受影响。
    """
    from . import peinject

    memo: dict = {}
    changes, warnings = [], []
    for index, op in enumerate(inject_ops):
        where = f"ops[{index}]"
        kind = op.get("kind")
        if kind == "add_import":
            dll, func = op.get("dll"), op.get("func")
            if not dll or not func:
                raise ReError(f"{where} 缺 dll / func", hint='形如 {"kind":"add_import","dll":"Gate.dll","func":"GateEntry"}')
            raw, report = peinject.add_import(raw, dll, func, op.get("section", ".licgate"))
            memo["iat_va"] = report["iat_va"]
            memo["dll"] = dll
            changes.append(_change(
                "add_import", f"{dll}!{func}",
                int(report["import_directory"].get("rva", 0)) if isinstance(report["import_directory"], dict) else int(report["import_directory"]), b"", b"",
                note=f"IAT VA {report['iat_va']:#x}；新节 {report['section']['name'] if isinstance(report.get('section'), dict) else op.get('section', '.licgate')}",
                **{"iat_va": report["iat_va"], "iat_rva": report["iat_rva"]},
            ))
            warnings.extend(report.get("warnings") or [])
        elif kind == "entry_stub":
            iat_va = op.get("iat_va", memo.get("iat_va"))
            if isinstance(iat_va, str):
                iat_va = int(iat_va, 0)
            if not iat_va:
                raise ReError(f"{where} 没有 iat_va", hint="前面先放一条 add_import，或在 op 里显式给 iat_va（VA）")
            raw, report = peinject.install_entry_stub(raw, int(iat_va), op.get("oep"),
                                                      bool(op.get("extra_align", True)), op.get("section"))
            changes.append(_change(
                "entry_stub", "入口桩",
                int(report["stub"].get("file_offset", 0)) if isinstance(report["stub"], dict) else 0,
                b"", _stub_bytes(report), 
                note=f"EP {_after_va(report):#x} -> jmp {_jump_va(report):#x}；{report.get('va_assertion', '')}",
                **{"entry": _after_va(report), "iat_va": report["iat_va"]},
            ))
        else:
            raise ReError(f"{where} 的 kind 不认识：{kind!r}")
    return raw, changes, warnings


def apply_plan(plan: dict, dry_run: bool = False) -> dict:
    """执行一份补丁计划。

    ``dry_run=True`` 时只算不写，返回的 changes 就是"将要做什么"。

    返回 ``{"ok", "file", "dry_run", "changes", "sections", "warnings", "verify", ...}``；
    计划本身有问题一律抛 ReError，不会留下改了一半的文件。
    """
    target, ops = _plan_parts(plan)
    raw = _read_target(target)
    size_before = len(raw)
    if raw[:4] == b"\x7fELF":
        return _apply_elf(target, raw, ops, dry_run)
    inject_kinds = ("add_import", "entry_stub")
    inject_ops = [op for op in ops if isinstance(op, dict) and op.get("kind") in inject_kinds]
    rest_ops = [op for op in ops if not (isinstance(op, dict) and op.get("kind") in inject_kinds)]
    inject_changes, inject_warnings = [], []
    if inject_ops:
        raw, inject_changes, inject_warnings = _apply_inject_ops(raw, inject_ops)
        ops = rest_ops

    image = _Image(raw)
    image.source_path = target
    state = _State(image)
    state.changes.extend(inject_changes)
    state.warnings.extend(inject_warnings)
    for index, op in enumerate(ops):
        where = f"ops[{index}]"
        if not isinstance(op, dict):
            raise ReError(
                f"{where} 不是对象",
                hint='每条操作是一个 JSON 对象，形如 {"kind": "patch", "offset": "0x100", "bytes": "90"}',
            )
        kind = op.get("kind")
        if kind == "patch":
            _op_patch(state, op, where)
        elif kind == "add_section":
            _op_add_section(state, op, where)
        elif kind == "detour":
            _op_detour(state, op, where)
        else:
            raise ReError(
                f"{where} 的 kind 不认识：{kind!r}",
                hint="支持 patch / add_section / detour / add_import / entry_stub",
            )

    result = {
        "ok": True,
        "file": str(target),
        "dry_run": bool(dry_run),
        "size_before": size_before,
        "size_after": len(image.data),
        "changes": state.changes,
        "sections": state.sections,
        "warnings": state.warnings,
        "verify": True,
    }
    if dry_run:
        return result
    _write_atomic(target, bytes(image.data))
    verify, problems = _verify(target, bytes(image.data), state.changes)
    result["verify"] = verify
    result["ok"] = verify
    if not verify:
        result["errors"] = problems
        result["hint"] = "文件已写入但自检不一致：先用备份恢复，再逐条查 plan"
    return result


def patch_file(target: Path, ops: list, dry_run: bool = False) -> dict:
    """便捷入口：直接给目标文件和 ops 列表。"""
    if not isinstance(ops, list):
        raise ReError(
            f"ops 要数组，收到 {type(ops).__name__}",
            hint='写成 [{"kind": "patch", "offset": "0x100", "bytes": "90"}]',
        )
    return apply_plan({"file": str(target), "ops": ops}, dry_run=dry_run)
