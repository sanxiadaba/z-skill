"""native 层单测：节标志位、版本信息提取、pe_report 结构（mock pefile）。"""

import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import native  # noqa: E402


class FlagsTests(unittest.TestCase):
    def test_empty_and_common_flags(self):
        self.assertEqual(native._flags(0), "-")
        self.assertEqual(native._flags(0x60000020), "XRc")  # 可执行/读/代码
        self.assertEqual(native._flags(0x40000040), "Rd")
        self.assertEqual(native._flags(0x02000080), "us")


class VersionInfoTests(unittest.TestCase):
    def test_extracts_first_value_per_key(self):
        table = mock.Mock()
        table.entries = {b"ProductName": b"Demo App", b"FileVersion": b"1.0"}
        entry = mock.Mock()
        entry.StringTable = [table]
        pe = mock.Mock()
        pe.FileInfo = [[entry]]
        info = native.version_info(pe)
        self.assertEqual(info["ProductName"], "Demo App")

    def test_broken_pe_returns_empty(self):
        pe = mock.Mock()
        type(pe).FileInfo = mock.PropertyMock(side_effect=RuntimeError("bad"))
        self.assertEqual(native.version_info(pe), {})


class PeReportTests(unittest.TestCase):
    def test_pe_report_shape_with_mock_pe(self):
        section = mock.Mock()
        section.Name = b".text\x00\x00\x00"
        section.VirtualAddress = 0x1000
        section.Misc_VirtualSize = 0x200
        section.SizeOfRawData = 0x400
        section.Characteristics = 0x60000020
        section.get_entropy.return_value = 4.25

        imp = mock.Mock(ordinal=0)
        imp.name = b"CreateFileA"
        dll_entry = mock.Mock(dll=b"kernel32.dll", imports=[imp])
        imp_entry = mock.Mock(ordinal=0)
        imp_entry.name = b"GetProcAddress"
        ord_only = mock.Mock(ordinal=12)
        ord_only.name = None  # 纯序数导入
        ord_entry = mock.Mock(dll=b"user32.dll", imports=[ord_only])

        security = mock.Mock(Size=0, VirtualAddress=0)
        opthdr = mock.Mock()
        opthdr.DATA_DIRECTORY = [security]
        pe = mock.Mock(sections=[section], OPTIONAL_HEADER=opthdr)
        pe.DIRECTORY_ENTRY_IMPORT = [dll_entry, ord_entry]
        for attr in ("DIRECTORY_ENTRY_EXPORT", "DIRECTORY_ENTRY_RESOURCE"):
            try:
                delattr(pe, attr)
            except AttributeError:
                pass

        with mock.patch("pefile.PE", return_value=pe), \
             mock.patch("pefile.DIRECTORY_ENTRY", {"IMAGE_DIRECTORY_ENTRY_SECURITY": 0}):
            lines, payload = native.pe_report(Path("dummy.exe"))

        self.assertIn(".text", "\n".join(lines))
        text_section = next(s for s in payload["sections"] if s["name"] == ".text")
        self.assertEqual(text_section["entropy"], 4.25)
        self.assertEqual(payload["imports"]["kernel32.dll"], ["CreateFileA"])
        self.assertEqual(payload["imports"]["user32.dll"], ["#12"])
        self.assertEqual(payload["signed"], False)


if __name__ == "__main__":
    unittest.main()
