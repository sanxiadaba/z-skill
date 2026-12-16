"""pwntools 风格的小助手：pack / unpack / cyclic / find_cyclic。

不依赖 pwntools——那东西又大又难装。这里只实现逆向现场最常用的几个纯函数：

- ``pack(value, size, endian)`` / ``unpack(data, endian)``：整数与字节互转
- ``cyclic(length)``：de Bruijn 序列，任意连续 4 字节子串唯一，用来定位偏移
- ``find_cyclic(value)``：给一个覆盖值（比如崩溃时的 0x61616166），查出偏移

这些函数是纯 Python，无可选依赖；不打网络、不碰进程。
"""

from __future__ import annotations

_ALPHABET = "abcdefghijklmnopqrstuvwxyz"
_cyclic_cache: bytes | None = None


def pack(value: int, size: int = 4, endian: str = "little") -> bytes:
    """把整数打成定长字节。size 必须是 1/2/4/8（常见指针宽度）。"""
    if size not in (1, 2, 4, 8):
        raise ValueError(f"size 只能是 1/2/4/8，收到 {size}")
    if endian not in ("little", "big"):
        raise ValueError(f"endian 只能是 little/big，收到 {endian}")
    return int(value).to_bytes(size, endian)


def unpack(data: bytes, endian: str = "little") -> int:
    """把 1/2/4/8 字节解成整数（按长度自动判断）。"""
    if len(data) not in (1, 2, 4, 8):
        raise ValueError(f"长度只能是 1/2/4/8 字节，收到 {len(data)}")
    if endian not in ("little", "big"):
        raise ValueError(f"endian 只能是 little/big，收到 {endian}")
    return int.from_bytes(data, endian)


def _debruijn() -> bytes:
    """生成 B(26,4) de Bruijn 序列（45.7 万字节，约 20ms），全局缓存。"""
    global _cyclic_cache
    if _cyclic_cache is not None:
        return _cyclic_cache
    k, n = 26, 4
    a = [0] * (k * n)
    out = bytearray()

    def recurse(t: int, p: int) -> None:
        if t > n:
            if n % p == 0:
                out.extend(a[1:p + 1])
            return
        a[t] = a[t - p]
        recurse(t + 1, p)
        for j in range(a[t - p] + 1, k):
            a[t] = j
            recurse(t + 1, t)

    recurse(1, 1)
    _cyclic_cache = bytes(ord(_ALPHABET[value]) for value in out)
    return _cyclic_cache


def cyclic(length: int) -> bytes:
    """生成 length 字节的循环模式，任意连续 4 字节子串唯一。

    用 B(26,4) de Bruijn 序列：覆盖全部 26^4 个 4 字节组合，任意窗口只出现一次，
    查偏移不会撞车。第一次调用生成约 0.5 MB（~20ms），之后走缓存。
    """
    if length < 0:
        raise ValueError("length 不能为负")
    return _debruijn()[:length]


def find_cyclic(value: int | bytes, max_len: int = 0x10000) -> int:
    """从覆盖值反查它在 cyclic() 序列里的偏移。

    ``value`` 可以是整数（小端读取的 4 字节，如 0x61616166）或原始字节串。
    找不到返回 -1。在 de Bruijn 序列中线性查找；max_len 只是兼容参数上限。
    """
    if isinstance(value, int):
        needle = value.to_bytes(4, "little")
    elif isinstance(value, (bytes, bytearray)):
        needle = bytes(value)
    else:
        raise TypeError("value 要是 int 或 bytes")
    if not needle:
        return -1
    haystack = _debruijn()
    limit = min(len(needle), len(haystack))
    index = haystack.find(needle[:limit])
    return index if index >= 0 else -1
