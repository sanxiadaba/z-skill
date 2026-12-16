"""报文分析：把一段抓包按帧切开，逐字节看"哪些位恒定、哪些位在变"。

这是猜字段最快的一步：恒定位是协议头/固定参数，变化位才是载荷。
"""

from dataclasses import dataclass


@dataclass
class ByteStat:
    offset: int
    values: list[int]
    constant: bool

    @property
    def sample(self) -> int:
        return self.values[0] if self.values else 0


def split(data: bytes, frame_len: int) -> list[bytes]:
    if frame_len <= 0:
        raise ValueError("frame_len 必须大于 0")
    return [data[offset: offset + frame_len] for offset in range(0, len(data) - frame_len + 1, frame_len)]


def split_by_magic(data: bytes, magic: bytes) -> list[bytes]:
    """按同步字切帧：每帧以 magic 开头，到下一个 magic（或数据末尾）为止。

    同步字之前的前导噪声直接丢弃；没有同步字返回空列表（不猜帧）。
    magic 不能为空——空串会把每个字节都当边界，结果毫无意义。
    """
    if not magic:
        raise ValueError("magic 不能为空")
    starts = []
    pos = 0
    while True:
        index = data.find(magic, pos)
        if index < 0:
            break
        starts.append(index)
        pos = index + len(magic)
    if not starts:
        return []
    frames = []
    for i, start in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else len(data)
        frames.append(data[start:end])
    return frames


def split_varlen(data: bytes, header_size: int, length_offset: int,
                 length_size: int = 1, byteorder: str = "little") -> list[bytes]:
    """按长度字段切帧：每帧头部 header_size 字节，length_offset 处 length_size
    字节给出 payload 长度；帧总长 = header_size + payload_len。

    长度字段本身算在 header 里，所以要求 length_offset + length_size <= header_size。
    返回整帧（含头部）。长度非法（0 或让帧越界）时停止并返回已切出的帧——
    半截流不猜，交给调用方报告"尾部不足一帧"。
    """
    if header_size <= 0:
        raise ValueError("header_size 必须大于 0")
    if length_offset < 0 or length_size <= 0 or length_offset + length_size > header_size:
        raise ValueError("length_offset/length_size 超出 header")
    if byteorder not in ("little", "big"):
        raise ValueError("byteorder 只能是 little 或 big")
    frames = []
    pos = 0
    while pos + header_size <= len(data):
        start = pos + length_offset
        payload = int.from_bytes(data[start:start + length_size], byteorder)
        total = header_size + payload
        if total <= 0 or pos + total > len(data):
            break
        frames.append(data[pos:pos + total])
        pos += total
    return frames


def analyze(frames: list[bytes]) -> list[ByteStat]:
    if not frames:
        return []
    width = min(len(frame) for frame in frames)
    stats = []
    for offset in range(width):
        values = sorted({frame[offset] for frame in frames})
        stats.append(ByteStat(offset, values, len(values) == 1))
    return stats


def ranges(stats: list[ByteStat], constant: bool) -> list[tuple[int, int]]:
    """把连续的恒定/变化字节压成区间。"""
    out = []
    start = None
    for stat in stats:
        if stat.constant == constant and start is None:
            start = stat.offset
        elif stat.constant != constant and start is not None:
            out.append((start, stat.offset))
            start = None
    if start is not None:
        out.append((start, len(stats)))
    return out


def hexdump(frame: bytes, limit: int = 16) -> list[str]:
    lines = []
    for offset in range(0, min(len(frame), limit * 16), 16):
        chunk = frame[offset: offset + 16]
        text = "".join(chr(b) if 32 <= b < 127 else "." for b in chunk)
        lines.append(f"  {offset:04x}  {chunk.hex(' '):<47}  {text}")
    return lines
