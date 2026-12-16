"""格式识别：先看字节，不看扩展名。"""

import hashlib
import json
import math
import struct
from dataclasses import dataclass, field
from functools import cached_property
from pathlib import Path

PE_MACHINES = {
    0x014C: "x86",
    0x8664: "x86-64",
    0x01C0: "ARM",
    0x01C4: "ARM Thumb-2",
    0xAA64: "ARM64",
    0x0200: "IA-64",
    0x0166: "MIPS",
    0x01A2: "SH",
    0x01F0: "PowerPC",
    0x0EBC: "EFI bytecode",
}

PE_SUBSYSTEMS = {
    1: "native",
    2: "GUI",
    3: "CUI",
    5: "OS/2 CUI",
    7: "POSIX CUI",
    9: "Windows CE",
    10: "EFI 应用",
    11: "EFI 驱动",
    12: "EFI 运行时驱动",
    14: "Xbox",
    16: "Windows 引导",
}

ELF_MACHINES = {
    3: "x86",
    8: "MIPS",
    20: "PowerPC",
    21: "PowerPC64",
    40: "ARM",
    62: "x86-64",
    183: "AArch64",
    243: "RISC-V",
    22: "S390",
    2: "SPARC",
    50: "IA-64",
    94: "Xtensa",
}

ELF_TYPES = {1: "可重定位", 2: "可执行", 3: "共享库", 4: "核心转储"}

MACHO_CPUS = {
    7: "x86",
    0x01000007: "x86-64",
    12: "ARM",
    0x0100000C: "ARM64",
    18: "PowerPC",
    0x01000012: "PowerPC64",
}


@dataclass
class FileInfo:
    path: Path
    size: int
    kind: str
    label: str
    arch: str = ""
    bits: int = 0
    endian: str = ""
    entry: int | None = None
    extra: dict = field(default_factory=dict)

    @cached_property
    def sha256(self) -> str:
        digest = hashlib.sha256()
        with open(self.path, "rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                digest.update(chunk)
        return digest.hexdigest()


def entropy(data: bytes) -> float:
    if not data:
        return 0.0
    counts = [0] * 256
    for byte in data:
        counts[byte] += 1
    total = len(data)
    return max(0.0, -sum((c / total) * math.log2(c / total) for c in counts if c))


def looks_text(data: bytes) -> bool:
    """粗判文本：ASCII 可打印比例要高，且高位字节得能按 UTF-8 解出来。

    以前把 b>=0x80 全算可打印，0xFF 填满的二进制会被当成文本，`re dis` 就再也
    不肯反汇编它了。
    """
    sample = data[:4096]
    if not sample:
        return False
    control = sum(1 for b in sample if b < 9 or 13 < b < 32)
    if control / len(sample) > 0.05:
        return False
    try:
        sample.decode("utf-8")
        return True
    except UnicodeDecodeError:
        pass
    ascii_ok = sum(1 for b in sample if 9 <= b <= 13 or 32 <= b <= 126)
    if ascii_ok / len(sample) < 0.75:
        return False
    try:
        sample.decode("utf-8")
        return True
    except UnicodeDecodeError:
        # 中文 Windows 程序的 GBK 文本解不出 UTF-8，按"高位字节占比不高"放行
        high = sum(1 for b in sample if b >= 0x80)
        return high / len(sample) < 0.5


def sniff(path: Path) -> FileInfo:
    path = Path(path)
    if not path.is_file():
        from .errors import ReError

        raise ReError(f"不是文件：{path}")
    size = path.stat().st_size
    with open(path, "rb") as fh:
        head = fh.read(4096)

    if head[:2] == b"MZ":
        return _pe(path, size, head)
    if head[:4] == b"\x7fELF":
        return _elf(path, size, head)
    if head[:4] in (b"\xfe\xed\xfa\xce", b"\xfe\xed\xfa\xcf", b"\xce\xfa\xed\xfe", b"\xcf\xfa\xed\xfe"):
        return _macho(path, size, head)
    if head[:4] == b"\xca\xfe\xba\xbe":
        # Java .class 同 magic，靠 nfat_arch 区分：合理范围才是 fat Mach-O
        nfat = int.from_bytes(head[4:8], "big") if len(head) >= 8 else 0
        if 1 <= nfat <= 32:
            return FileInfo(path, size, "macho-fat", "Mach-O 通用二进制（多架构）", endian="big")
        return FileInfo(path, size, "java-class", "Java class 字节码")
    if head[:4] == b"\x00asm":
        return FileInfo(path, size, "wasm", "WebAssembly 模块", arch="wasm", bits=32, endian="little")
    if head[:8] == b"SQLite f":
        return FileInfo(path, size, "sqlite", "SQLite 数据库")
    if head[:4] == b"dex\n":
        return FileInfo(path, size, "dex", "Android DEX 字节码", arch="dalvik", endian="little")
    if head[:4] in (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"):
        return _zip(path, size)
    if head[:4] == b"MSCF":
        return FileInfo(path, size, "cab", "Windows Cabinet 安装包")
    if head[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        return FileInfo(path, size, "ole", "OLE 复合文档（MSI / Office 旧格式）")
    if head[:4] == b"%PDF":
        return FileInfo(path, size, "pdf", "PDF 文档")
    if head[:2] == b"\x1f\x8b":
        return FileInfo(path, size, "gzip", "gzip 压缩流")
    if head[:6] == b"\xfd7zXZ\x00":
        return FileInfo(path, size, "xz", "xz 压缩流")
    if head[:3] == b"BZh":
        return FileInfo(path, size, "bzip2", "bzip2 压缩流")
    if head[:4] == b"\x28\xb5\x2f\xfd":
        return FileInfo(path, size, "zstd", "zstd 压缩流")
    if head[:6] == b"7z\xbc\xaf\x27\x1c":
        return FileInfo(path, size, "7z", "7-Zip 压缩包")
    if head[:4] == b"Rar!":
        return FileInfo(path, size, "rar", "RAR 压缩包")
    if head[:2] == b"\x89P":
        return FileInfo(path, size, "png", "PNG 图片")
    if head[:3] == b"\xff\xd8\xff":
        return FileInfo(path, size, "jpeg", "JPEG 图片")
    if len(head) > 265 and head[257:262] == b"ustar":
        return FileInfo(path, size, "tar", "tar 归档")
    asar = _try_asar(path)
    if asar:
        return asar
    if looks_text(head):
        # BOM 会让首字符判断失效：HEX 文件带 BOM 时别被当成"未知格式"
        probe = head[3:] if head[:3] == b"\xef\xbb\xbf" else head
        text = probe.lstrip()
        if text[:1] == b":":
            return FileInfo(path, size, "ihex", "Intel HEX 固件镜像")
        if text[:2] in (b"S0", b"S1", b"S2", b"S3", b"S5", b"S7", b"S8", b"S9"):
            return FileInfo(path, size, "srec", "Motorola S-record 固件镜像")
        if probe[:4] == b"\xef\xbb\xbf{" or text[:1] == b"{":
            try:
                # 认格式只读头 4096；JSON 探测不能把 5 GB 文本整读进内存。
                # 超过 1 MiB 就不当 JSON（回落 text），探测是尽力而为，不报错。
                from .fread import read_limited
                from .errors import ReError as _ReError
                candidate = read_limited(path, limit=1 << 20).decode("utf-8-sig")
                json.loads(candidate)
                return FileInfo(path, size, "json", "JSON 文本")
            except (ValueError, UnicodeDecodeError, _ReError):
                pass
        first = text.split(b"\n", 1)[0][:80].decode("utf-8", "replace").rstrip()
        return FileInfo(path, size, "text", f"文本（首行：{first}）")

    return FileInfo(
        path,
        size,
        "unknown",
        f"未知格式（magic {head[:8].hex(' ')}）",
        extra={"entropy": round(entropy(head), 2)},
    )


def _try_asar(path: Path):
    """asar 头：Chromium pickle 双层（真实布局）或早期单层都认。"""
    with open(path, "rb") as fh:
        head = fh.read(16)
        if len(head) < 16:
            return None
        first, second, _third, _fourth = struct.unpack("<IIII", head)
        if first == 4 and 8 < second <= 64 << 20:
            fh.seek(0)
            raw = fh.read(8 + second)
        elif head[8:9] == b"{" and 8 < second <= 64 << 20:
            fh.seek(8)
            raw = head[:8] + fh.read(second)
        else:
            return None
    from .unpack import asar_header

    try:
        header, _start = asar_header(raw)
    except Exception:
        return None

    def count(node: dict) -> int:
        total = 0
        for item in (node.get("files") or {}).values():
            total += count(item) if "files" in item else 1
        return total

    return FileInfo(path, path.stat().st_size, "asar", "Electron asar 归档",
                    extra={"header": header, "entries": count(header)})


def packed_reasons(info: FileInfo) -> list[str]:
    """加壳/保护的可验证迹象。空列表表示没看出异常。"""
    if info.kind not in ("pe", "dll"):
        return []
    sections = info.extra.get("sections") or []
    empty = [section["name"] for section in sections if section["vsize"] and not section["raw"]]
    hot = [section for section in sections if section["raw"] and section["entropy"] > 7.2]
    entry_section = info.extra.get("entry_section", "")
    reasons = []
    if empty:
        reasons.append(f"{'/'.join(dict.fromkeys(empty))} 在文件里没有原始数据")
    if entry_section and entry_section in empty:
        reasons.append(f"入口落在 {entry_section}")
    if hot:
        section = max(hot, key=lambda item: item["entropy"])
        reasons.append(f"{section['name']} 熵 {section['entropy']}")
    return reasons if len(reasons) >= 2 else []


# 节名 → 壳名。比"疑似加壳"有用得多：知道是 UPX 就能直接脱。
PACKER_SECTIONS = {
    "UPX0": "UPX", "UPX1": "UPX", "UPX2": "UPX", "UPX3": "UPX", "UPX!": "UPX",
    ".aspack": "ASPack", ".adata": "ASPack", ".aspr": "ASProtect",
    ".MPRESS1": "MPRESS", ".MPRESS2": "MPRESS", ".MPRESS3": "MPRESS",
    ".vmp0": "VMProtect", ".vmp1": "VMProtect", ".vmp2": "VMProtect",
    ".themida": "Themida", ".winlice": "Themida", ".enigma1": "Enigma", ".enigma2": "Enigma",
    ".petite": "Petite", ".neolite": "Neolite", ".neolit": "Neolite",
    ".pklstb": "PKLite", ".charmve": "Armadillo", ".perplex": "Perplex",
    ".ccg": "CCG", ".pec1": "PECompact", ".pec2": "PECompact",
}


# 入口字节模式：壳的入口桩常见开头（pushad / push ebp 等）。只作加权信号，
# 不单独定性——正常程序也可能以这些字节开头。
PACKER_ENTRY_BYTES = {
    "UPX": [b"\x60\xbe", b"\x60\xe8", b"\x60\x68", b"\x60\xac"],
    "ASPack": [b"\x60\xe8", b"\x60\x66\x81", b"\x60\x8b"],
    "Themida": [b"\x55\x8b\xec\x83\xec", b"\x64\xa1\x00\x00\x00\x00"],
}

# 壳通常有一个高熵节（>7.2）且入口落在没有原始数据的节里；这两条已在
# packed_reasons 里计入。这里把它们作为壳名的加权信号。


def packer_signals(info: FileInfo) -> dict[str, list[str]]:
    """按壳名收集信号（节名 / 入口字节 / 熵）。签名只加权重，不单独定性。"""
    result: dict[str, list[str]] = {}
    if info.kind not in ("pe", "dll"):
        return result
    sections = info.extra.get("sections") or []
    names = [section["name"] for section in sections]

    def add(shell: str, signal: str) -> None:
        result.setdefault(shell, [])
        if signal not in result[shell]:
            result[shell].append(signal)

    for name in names:
        if name in PACKER_SECTIONS:
            add(PACKER_SECTIONS[name], f"节名:{name}")
        elif name.upper().startswith("UPX"):
            add("UPX", f"节名:{name}")

    entry_bytes = info.extra.get("entry_bytes") or b""
    for shell, patterns in PACKER_ENTRY_BYTES.items():
        if any(entry_bytes.startswith(p) for p in patterns):
            add(shell, "入口字节")

    hot = [s for s in sections if s.get("raw") and s.get("entropy", 0) > 7.2]
    empty = [s["name"] for s in sections if s.get("vsize") and not s.get("raw")]
    entry_section = info.extra.get("entry_section", "")
    for shell in list(result):
        if hot:
            add(shell, "高熵节")
        if entry_section and entry_section in empty:
            add(shell, "入口在无原始数据节")
    return result


def packer_name(info: FileInfo) -> str:
    """认出具体的壳；签名要凑够 ≥2 条独立信号才定性，避免误判。"""
    signals = packer_signals(info)
    qualified = {shell: sigs for shell, sigs in signals.items() if len(sigs) >= 2}
    if not qualified:
        return ""
    if len(qualified) == 1:
        return next(iter(qualified))
    return "/".join(sorted(qualified))


def _pe(path: Path, size: int, head: bytes) -> FileInfo:
    try:
        import pefile

        pe = pefile.PE(str(path), fast_load=True)
    except Exception as exc:  # 损坏的 PE 也要能报出来
        return FileInfo(path, size, "pe-broken", f"PE 但解析失败：{exc}")
    machine = pe.FILE_HEADER.Machine
    subsystem = pe.OPTIONAL_HEADER.Subsystem
    bits = 64 if pe.PE_TYPE == pefile.OPTIONAL_HEADER_MAGIC_PE_PLUS else 32
    is_dll = bool(pe.FILE_HEADER.Characteristics & 0x2000)
    kind = "dll" if is_dll else "pe"
    label = f"PE{bits} {'DLL' if is_dll else '可执行文件'}"
    if subsystem in PE_SUBSYSTEMS:
        label += f"（{PE_SUBSYSTEMS[subsystem]}）"
    try:
        extra = {
            "machine": machine,
            "subsystem": subsystem,
            "dll": is_dll,
            "linker": f"{pe.OPTIONAL_HEADER.MajorLinkerVersion}.{pe.OPTIONAL_HEADER.MinorLinkerVersion}",
            "timestamp": pe.FILE_HEADER.TimeDateStamp,
            "sections": _pe_sections(pe),
            "characteristics": pe.FILE_HEADER.Characteristics,
            "entry_rva": pe.OPTIONAL_HEADER.AddressOfEntryPoint,
            "image_base": pe.OPTIONAL_HEADER.ImageBase,
        }
        # 入口前 16 字节：壳签名表要用（读不到就空着，不影响其它识别）
        try:
            entry_rva = pe.OPTIONAL_HEADER.AddressOfEntryPoint
            offset = pe.get_offset_from_rva(entry_rva)
            with open(path, "rb") as fh:
                fh.seek(offset)
                extra["entry_bytes"] = fh.read(16)
        except (OSError, ValueError, OverflowError):
            extra["entry_bytes"] = b""
        entry = pe.OPTIONAL_HEADER.AddressOfEntryPoint + pe.OPTIONAL_HEADER.ImageBase
    finally:
        pe.close()
    extra["entry_section"] = _section_at(extra["sections"], extra["entry_rva"])
    return FileInfo(
        path,
        size,
        kind,
        label,
        arch=PE_MACHINES.get(machine, f"machine 0x{machine:04x}"),
        bits=bits,
        endian="little",
        entry=entry,
        extra=extra,
    )


def _pe_sections(pe) -> list[dict]:
    rows = []
    for section in pe.sections:
        rows.append(
            {
                "name": section.Name.rstrip(b"\x00").decode("latin-1"),
                "rva": section.VirtualAddress,
                "vsize": section.Misc_VirtualSize,
                "raw": section.SizeOfRawData,
                "ptr": section.PointerToRawData,
                "flags": section.Characteristics,
                "entropy": round(section.get_entropy(), 2),
            }
        )
    return rows


def _section_at(sections: list[dict], rva: int) -> str:
    for section in sections:
        span = max(section["vsize"], section["raw"])
        if section["rva"] <= rva < section["rva"] + span:
            return section["name"]
    return ""


def _elf(path: Path, size: int, head: bytes) -> FileInfo:
    if len(head) < 16:
        return FileInfo(path, size, "elf-broken", "ELF 头被截断（不到 16 字节）")
    bits = 64 if head[4] == 2 else 32
    endian = "little" if head[5] == 1 else "big"
    try:
        from elftools.elf.elffile import ELFFile

        with open(path, "rb") as fh:
            elf = ELFFile(fh)
            machine = elf.header["e_machine"]
            etype = elf.header["e_type"]
            entry = elf.header["e_entry"]
            extra = {
                "type": ELF_TYPES.get(etype, str(etype)),
                "machine": machine,
                "sections": [
                    {
                        "name": s.name,
                        "rva": s["sh_addr"],
                        "size": s["sh_size"],
                        "type": s["sh_type"],
                    }
                    for s in elf.iter_sections()
                ],
            }
    except Exception as exc:
        return FileInfo(path, size, "elf-broken", f"ELF 但解析失败：{exc}")
    label = f"ELF{bits} {ELF_TYPES.get(etype, '')}".strip()
    return FileInfo(
        path,
        size,
        "elf",
        label,
        arch=ELF_MACHINES.get(machine) or (str(machine).replace("EM_", "").lower() if isinstance(machine, str) else f"machine {machine}"),
        bits=bits,
        endian=endian,
        entry=entry,
        extra=extra,
    )


def _macho(path: Path, size: int, head: bytes) -> FileInfo:
    if len(head) < 8:
        return FileInfo(path, size, "macho-broken", "Mach-O 头被截断")
    magic = head[:4]
    endian = "big" if magic in (b"\xfe\xed\xfa\xce", b"\xfe\xed\xfa\xcf") else "little"
    fmt = ">" if endian == "big" else "<"
    cputype = struct.unpack(fmt + "i", head[4:8])[0] & 0xFFFFFFFF
    bits = 64 if magic in (b"\xfe\xed\xfa\xcf", b"\xcf\xfa\xed\xfe") else 32
    return FileInfo(
        path,
        size,
        "macho",
        f"Mach-O {bits} 位",
        arch=MACHO_CPUS.get(cputype, f"cputype 0x{cputype:x}"),
        bits=bits,
        endian=endian,
    )


def _zip(path: Path, size: int) -> FileInfo:
    import zipfile

    try:
        with zipfile.ZipFile(path) as zf:
            names = zf.namelist()
    except zipfile.BadZipFile:
        return FileInfo(path, size, "zip-broken", "ZIP 但中央目录损坏（可能是自解压包或截断）")
    top = {n.split("/")[0] for n in names}
    if "AndroidManifest.xml" in names:
        return FileInfo(path, size, "apk", "Android APK", extra={"entries": names})
    if "[Content_Types].xml" in names:
        suffix = path.suffix.lower()
        kind = {".docx": "docx", ".xlsx": "xlsx", ".pptx": "pptx"}.get(suffix, "ooxml")
        return FileInfo(path, size, kind, f"OOXML 文档（{kind}）", extra={"entries": names})
    if "META-INF/MANIFEST.MF" in names:
        return FileInfo(path, size, "jar", "Java JAR", extra={"entries": names})
    return FileInfo(path, size, "zip", f"ZIP 归档（{len(names)} 个条目）", extra={"entries": names})
