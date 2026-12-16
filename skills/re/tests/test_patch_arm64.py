"""P1-3：ARM64 detour。合成 AArch64 ELF + capstone 回读验证 B/BL 跳板与 ADRP+ADD 重定位。"""

import struct
import tempfile
import unittest
from pathlib import Path

from capstone import Cs, CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN

from pwre import patch
from pwre.errors import ReError

BASE = 0x400000
CODE_OFF = 64 + 56  # ELF64 header + 1 phdr


def build_arm64_elf(code: bytes) -> bytes:
    """最小 AArch64 ELF64，一个 PT_LOAD 覆盖整个文件。"""
    ehsize, phentsize, phnum = 64, 56, 1
    ident = b"\x7fELF" + bytes([2, 1, 1, 0]) + b"\x00" * 8
    eh = ident + struct.pack("<HHIQQQIHHHHHH", 2, 183, 1, BASE, ehsize, 0, 0,
                            ehsize, phentsize, phnum, 64, 0, 0)
    filesz = ehsize + phentsize + len(code)
    ph = struct.pack("<IIQQQQQQ", 1, 5, 0, BASE, BASE, filesz, filesz, 0x1000)
    return eh + ph + code


def disasm(data: bytes, va: int):
    md = Cs(CS_ARCH_ARM64, CS_MODE_LITTLE_ENDIAN)
    return [(i.mnemonic, i.op_str, i.address) for i in md.disasm(data, va)]


class Arm64BranchTests(unittest.TestCase):
    def test_b_encoding_and_range(self):
        insn = patch._arm64_branch(0x1000, 0x1010)
        self.assertEqual(insn.hex(), "04000014")
        self.assertEqual(disasm(insn, 0x1000)[0][:2], ("b", "#0x1010"))
        bl = patch._arm64_branch(0x1000, 0x1000, link=True)
        self.assertEqual(disasm(bl, 0x1000)[0][0], "bl")

    def test_out_of_range_rejected(self):
        with self.assertRaises(ReError) as ctx:
            patch._arm64_branch(0x1000, 0x1000 + (200 << 20))
        self.assertIn("128MB", str(ctx.exception))

    def test_misaligned_rejected(self):
        with self.assertRaises(ReError):
            patch._arm64_branch(0x1000, 0x1003)


class Arm64DetourTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def _target(self, code, name="a64.elf"):
        path = self.root / name
        path.write_bytes(build_arm64_elf(code))
        return path

    def test_detour_site_is_b_to_cave(self):
        # mov w0,#1; ret; nop... —— detour 点就是函数入口
        code = bytes.fromhex("20008052c0035fd6") + b"\x1f\x20\x03\xd5" * 6
        path = self._target(code)
        at = BASE + CODE_OFF
        result = patch.patch_file(path, [{
            "kind": "detour", "at": hex(at),
            "bytes": "20008052c0035fd6",  # mov w0,#1;ret
        }])
        self.assertTrue(result["ok"], result.get("errors"))
        site = next(c for c in result["changes"] if c["label"] == "detour.site")
        cave_va = site["cave_va"]
        # 站点第一条应是 B，目标 = cave_va
        site_offset = site["offset"]
        raw = path.read_bytes()
        first = raw[site_offset:site_offset + 4]
        rows = disasm(first, at)
        self.assertEqual(rows[0][0], "b")
        self.assertEqual(int(rows[0][1].lstrip("#"), 16), cave_va)

    def test_detour_cave_has_code_and_back_branch(self):
        code = bytes.fromhex("20008052c0035fd6") + b"\x1f\x20\x03\xd5" * 6
        path = self._target(code)
        at = BASE + CODE_OFF
        result = patch.patch_file(path, [{"kind": "detour", "at": hex(at),
                                          "bytes": "20008052c0035fd6"}])
        cave = next(c for c in result["changes"] if c["label"] == "detour.cave")
        stub = bytes.fromhex(cave["after"])
        self.assertTrue(stub.startswith(bytes.fromhex("20008052c0035fd6")))
        # 最后一条是 B 回跳
        last = stub[-4:]
        rows = disasm(last, 0)
        self.assertEqual(rows[0][0], "b")

    def test_adrp_add_relocation(self):
        # adrp x0, page; add x0, x0, #off; ret —— 搬到洞里后仍指向同一绝对地址
        target_addr = BASE + 0x2000
        page = target_addr & ~0xFFF
        delta_page = (page - (BASE + CODE_OFF)) & ~0xFFF
        immhi = (delta_page >> 12) & 0x7FFFF
        adrp = struct.pack("<I", 0x90000000 | (immhi << 5) | 0)
        add = struct.pack("<I", 0x91000000 | ((target_addr & 0xFFF) << 10) | 0)
        code = adrp + add + bytes.fromhex("c0035fd6") + b"\x1f\x20\x03\xd5" * 4
        path = self._target(code)
        at = BASE + CODE_OFF
        result = patch.patch_file(path, [{"kind": "detour", "at": hex(at),
                                          "bytes": "c0035fd6"}])
        self.assertTrue(result["ok"], result.get("errors"))
        cave = next(c for c in result["changes"] if c["label"] == "detour.cave")
        stub = bytes.fromhex(cave["after"])
        # 洞里前两条应是重定位后的 adrp + add（我们只放 ret，所以洞里是 ret + 搬运的 adrp/add + B）
        rows = disasm(stub[:12], 0)
        self.assertEqual(rows[0][0], "ret")  # 补丁代码
        self.assertEqual(rows[1][0], "adrp")
        self.assertEqual(rows[2][0], "add")

    def test_detour_cave_is_mapped_by_pt_load(self):
        """加载视角：补丁后的 PT_LOAD 必须覆盖代码洞，否则运行时 SIGSEGV。"""
        import io
        from elftools.elf.elffile import ELFFile

        code = bytes.fromhex("20008052c0035fd6") + b"\x1f\x20\x03\xd5" * 6
        path = self._target(code)
        at = BASE + CODE_OFF
        result = patch.patch_file(path, [{"kind": "detour", "at": hex(at),
                                          "bytes": "20008052c0035fd6"}])
        self.assertTrue(result["ok"], result.get("errors"))
        cave = next(c for c in result["changes"] if c["label"] == "detour.cave")
        raw = path.read_bytes()
        with ELFFile(io.BytesIO(raw)) as elf:
            seg = max((s for s in elf.iter_segments() if s["p_type"] == "PT_LOAD"),
                      key=lambda s: int(s["p_offset"]) + int(s["p_filesz"]))
            p_offset, p_filesz = int(seg["p_offset"]), int(seg["p_filesz"])
            p_memsz, p_vaddr = int(seg["p_memsz"]), int(seg["p_vaddr"])
        # 洞的文件范围与 VA 范围都必须在 PT_LOAD 内（loader 会映射并保留字节）。
        self.assertGreaterEqual(p_offset + p_filesz, len(raw))
        cave_va = cave["cave_va"]
        self.assertLessEqual(cave_va, p_vaddr + p_filesz - 4)
        self.assertLessEqual(cave_va, p_vaddr + p_memsz - 4)
        ext = cave["load_extension"]
        self.assertEqual(ext["p_filesz"]["after"], p_filesz)
        self.assertGreater(ext["p_filesz"]["after"], ext["p_filesz"]["before"])

    def test_detour_rejected_for_non_arm64_elf(self):
        # 造一个 x86-64 ELF（e_machine=62）
        ehsize, phnum = 64, 0
        ident = b"\x7fELF" + bytes([2, 1, 1, 0]) + b"\x00" * 8
        eh = ident + struct.pack("<HHIQQQIHHHHHH", 2, 62, 1, BASE, ehsize, 0, 0,
                                ehsize, 56, phnum, 64, 0, 0)
        path = self.root / "x64.elf"
        path.write_bytes(eh + b"\x90" * 16)
        with self.assertRaises(ReError) as ctx:
            patch.patch_file(path, [{"kind": "detour", "at": hex(BASE), "bytes": "c3"}])
        self.assertIn("ARM64", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
