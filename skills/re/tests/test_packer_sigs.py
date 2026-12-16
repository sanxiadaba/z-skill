"""P1-6：壳签名表。签名只加权，需 ≥2 条独立信号才定性；UPX/ASPack/Themida 覆盖。"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import detect  # noqa: E402
from pwre.detect import FileInfo  # noqa: E402


def info(sections, entry_section="", entry_bytes=b""):
    return FileInfo(
        Path("x.exe"), 1024, "pe", "PE32",
        extra={"sections": sections, "entry_section": entry_section,
               "entry_bytes": entry_bytes},
    )


def section(name, raw=1, vsize=1, entropy=0.0):
    return {"name": name, "raw": raw, "vsize": vsize, "entropy": entropy}


class PackerSignatureTests(unittest.TestCase):
    def test_upx_by_two_section_names(self):
        i = info([section("UPX0"), section("UPX1"), section(".rsrc")])
        self.assertEqual(detect.packer_name(i), "UPX")
        self.assertIn("节名:UPX0", detect.packer_signals(i)["UPX"])

    def test_upx_by_section_plus_entry_bytes(self):
        # 单个 UPX0 节 + UPX 入口桩 pushad;mov esi → 2 条信号
        i = info([section("UPX0")], entry_bytes=b"\x60\xbe\x00\x00")
        self.assertEqual(detect.packer_name(i), "UPX")
        sigs = detect.packer_signals(i)["UPX"]
        self.assertTrue(any(s.startswith("节名:") for s in sigs))
        self.assertIn("入口字节", sigs)

    def test_aspack_by_section_plus_entropy(self):
        # .aspack 节名 + 高熵节 + 入口在无原始数据节 → 定性
        i = info([section(".aspack", raw=0, vsize=4096, entropy=7.9),
                  section(".adata", raw=100, entropy=7.8)],
                 entry_section=".aspack")
        self.assertEqual(detect.packer_name(i), "ASPack")

    def test_themida_by_section_plus_entry(self):
        i = info([section(".themida", raw=100, entropy=7.6)],
                 entry_bytes=b"\x55\x8b\xec\x83\xec\x20")
        self.assertEqual(detect.packer_name(i), "Themida")

    def test_single_signature_does_not_qualify(self):
        # 只有一个节名信号、没有入口字节/熵信号 → 不定性
        i = info([section(".petite")])
        self.assertEqual(detect.packer_name(i), "")
        self.assertIn(".petite", str(detect.packer_signals(i)))

    def test_plain_pe_no_packer(self):
        i = info([section(".text", entropy=3.0), section(".data", entropy=2.0)])
        self.assertEqual(detect.packer_name(i), "")
        self.assertEqual(detect.packer_signals(i), {})

    def test_non_pe_returns_empty(self):
        i = FileInfo(Path("a.bin"), 10, "elf", "ELF")
        self.assertEqual(detect.packer_name(i), "")
        self.assertEqual(detect.packer_signals(i), {})


if __name__ == "__main__":
    unittest.main()
