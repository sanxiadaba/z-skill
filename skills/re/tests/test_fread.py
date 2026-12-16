"""有界读入（B3）回归测试：用户可控大文件明确报错，绝不 OOM / 截断。

- 真·5 GB sparse 文件只建一次，断言读之前就拒绝、内存几乎不涨。
- diff / scan / cli 的流式路径用 mock 断言超限错误能一路冒泡。
- 全字节分析（diff）验证尾部差异不会被截掉。
"""

import sys
import tempfile
import tracemalloc
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from pwre import cli, diff, fread, scan  # noqa: E402
from pwre.errors import ReError  # noqa: E402


class BoundedReadTests(unittest.TestCase):
    def test_small_file_is_read_fully(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.bin"
            payload = bytes(range(256)) * 4
            path.write_bytes(payload)
            self.assertEqual(fread.read_limited(path), payload)

    def test_custom_limit_errors(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.bin"
            path.write_bytes(b"a" * 200)
            with self.assertRaises(ReError) as ctx:
                fread.read_limited(path, limit=100)
            self.assertIn("上限", str(ctx.exception))

    def test_sparse_5gb_errors_without_memory_growth(self):
        """5 GB sparse：stat 阶段就秒拒，tracemalloc 峰值远低于文件逻辑大小。"""
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "huge.bin"
            with path.open("wb") as fh:
                fh.truncate(5 << 30)  # 逻辑 5 GiB，sparse 不占盘
            self.assertEqual(path.stat().st_size, 5 << 30)
            tracemalloc.start()
            try:
                with self.assertRaises(ReError) as ctx:
                    fread.read_limited(path)
                _, peak = tracemalloc.get_traced_memory()
            finally:
                tracemalloc.stop()
            self.assertIn("太大", str(ctx.exception))
            self.assertLess(peak, 8 << 20, f"内存峰值 {peak:,} 字节，曾经整读过 5 GB")

    def test_read_tail_only_reads_the_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.bin"
            path.write_bytes(b"HEAD" + b"middle" * 1000 + b"TAIL")
            self.assertEqual(fread.read_tail(path, 4), b"TAIL")
            # 文件比 count 短时返回整份，不报错
            small = Path(tmp) / "s.bin"
            small.write_bytes(b"abc")
            self.assertEqual(fread.read_tail(small, 8), b"abc")

    def test_full_byte_diff_keeps_tail_difference(self):
        """尾部追加字节必须被判为差异——截断会静默漏报。"""
        with tempfile.TemporaryDirectory() as tmp:
            a = Path(tmp) / "a.bin"
            b = Path(tmp) / "b.bin"
            a.write_bytes(b"A" * (4096 * 2))
            b.write_bytes(b"A" * (4096 * 2) + b"X")
            ranges = diff._blocks(fread.read_limited(a), fread.read_limited(b))
            self.assertEqual(ranges, [(8192, 8193)])


class StreamPathTests(unittest.TestCase):
    """超限错误必须从各入口冒泡，而不是被吞掉或截断。"""

    def test_scan_file_oversized_errors(self):
        with mock.patch("pwre.scan.read_limited", side_effect=ReError("太大")):
            with self.assertRaises(ReError):
                scan.scan_file("anything.bin")

    def test_diff_compare_oversized_errors(self):
        with tempfile.TemporaryDirectory() as tmp:
            a, b = Path(tmp) / "a", Path(tmp) / "b"
            a.write_bytes(b"a")
            b.write_bytes(b"b")
            with mock.patch("pwre.diff.read_limited", side_effect=ReError("太大")):
                with self.assertRaises(ReError):
                    diff.compare(a, b)

    def test_cli_proto_oversized_errors(self):
        args = mock.Mock(path="huge.bin", frame=16, max=8, json=False)
        with mock.patch.object(cli, "sniff", return_value=mock.Mock(kind="unknown")), \
             mock.patch.object(cli, "read_limited", side_effect=ReError("太大")):
            with self.assertRaises(ReError):
                cli.cmd_proto(args)

    def test_cli_blob_oversized_errors(self):
        args = mock.Mock(path="huge.bin", json=False)
        with mock.patch.object(cli, "read_limited", side_effect=ReError("太大")):
            with self.assertRaises(ReError):
                cli.cmd_blob(args)


if __name__ == "__main__":
    unittest.main()
