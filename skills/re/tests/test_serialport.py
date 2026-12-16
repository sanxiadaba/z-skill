"""串口层单测：用 mock 顶掉 pyserial，验证解码、环回判定、监听上限与缺依赖门。"""

import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import serialport  # noqa: E402
from pwre.errors import ReError  # noqa: E402


class SerialDecodeTests(unittest.TestCase):
    def test_text_prefix(self):
        self.assertEqual(serialport._decode("text:hello"), b"hello")
        self.assertEqual(serialport._decode("plain"), b"plain")

    def test_hex_prefix(self):
        self.assertEqual(serialport._decode("hex:01 03,00 00"), b"\x01\x03\x00\x00")

    def test_bad_hex_is_reerror(self):
        with self.assertRaises(ReError):
            serialport._decode("hex:zz")


class SerialPortTests(unittest.TestCase):
    def test_missing_pyserial_is_reerror(self):
        with mock.patch.object(serialport, "_serial", side_effect=ReError("缺少 pyserial")):
            with self.assertRaises(ReError):
                serialport.ports()

    def test_ports_shape(self):
        item = mock.Mock(device="COM11", description="USB Serial", hwid="USB\\VID_1234")
        fake_list_ports = mock.Mock(comports=mock.Mock(return_value=[item]))
        with mock.patch.object(serialport, "_serial", return_value=(mock.Mock(), fake_list_ports)):
            rows = serialport.ports()
        self.assertEqual(rows, [{"device": "COM11", "description": "USB Serial", "hwid": "USB\\VID_1234"}])

    def test_loopback_echo(self):
        handle = mock.Mock()
        handle.read.return_value = b"re-probe-0123456789\r\n"
        with mock.patch.object(serialport, "_open", return_value=handle):
            result = serialport.loopback("COM11", 115200, probe=b"re-probe-0123456789\r\n", wait=0)
        self.assertTrue(result["echo"])
        handle.write.assert_called_once_with(b"re-probe-0123456789\r\n")
        handle.close.assert_called_once()

    def test_loopback_wrong_line_detected(self):
        handle = mock.Mock()
        handle.read.return_value = b"garbage"
        with mock.patch.object(serialport, "_open", return_value=handle):
            result = serialport.loopback("COM11", 9600, probe=b"probe", wait=0)
        self.assertFalse(result["echo"])

    def test_exchange_rejects_empty_payload(self):
        with self.assertRaises(ReError):
            serialport.exchange("COM11", 9600, "text:")

    def test_listen_stops_at_limit(self):
        handle = mock.Mock()
        # 每次最多返回请求的长度，真实串口就是这个语义
        handle.read.side_effect = lambda n: b"ab"[:n]
        with mock.patch.object(serialport, "_open", return_value=handle):
            data = serialport.listen("COM11", 9600, seconds=0.01, limit=3)
        self.assertEqual(data, b"aba")  # read(3)→ab, read(1)→a，到 3 字节即停

    def test_hexdump_truncation_note(self):
        rows = serialport.hexdump(b"x" * 20, limit=1)
        self.assertEqual(len(rows), 2)
        self.assertIn("共", rows[-1])


if __name__ == "__main__":
    unittest.main()
