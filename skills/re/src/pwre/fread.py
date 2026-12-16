"""用户可控输入文件的有界读入。

Path.read_bytes() 在大文件（尤其 sparse 文件）上会一次性申请整文件大小的内存，
直接 OOM。这里统一：先 stat 看逻辑大小，超限立即拒绝（5 GB sparse 也秒拒、内存
不涨）；再分块读，读的过程中再次校验，防止 stat 之后文件被换成更大的。

超限一律明确报错，绝不静默截断——diff / proto / blob / strings 这类分析一旦截断，
会给出看似正常、实则错误的结论。需要整份内存镜像的操作（patch/repack/firmware）
可以传更大的 limit，但同样走这里，不会绕过上限。
"""

from pathlib import Path

from .errors import ReError

CHUNK = 1 << 20
# 单点显式上限：与 unpack.MAX_UNPACK 同为 2 GiB，覆盖最大的合理输入；
# 超限明确报错而不是 OOM。固件摊平另有 image.MAX_FLAT(64 MiB) 约束。
MAX_INPUT = 2 << 30


def read_limited(path, limit: int = MAX_INPUT, *, label: str | None = None) -> bytes:
    """分块读入 path 的全部字节；超过 limit 明确报错，绝不截断。"""
    path = Path(path)
    name = label or path.name
    try:
        size = path.stat().st_size
    except OSError as exc:
        raise ReError(f"读不了 {name}：{exc}", code=2) from exc
    if size > limit:
        raise ReError(
            f"{name} 太大（{size:,} 字节 > 上限 {limit:,} 字节），拒绝整读",
            hint="把文件拆开处理，或只取需要的部分；这里不会截断——截断会给出错误结论",
            code=2,
        )
    chunks: list[bytes] = []
    total = 0
    try:
        with path.open("rb") as fh:
            while True:
                chunk = fh.read(CHUNK)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise ReError(
                        f"{name} 在读的过程中变大了（已读 {total:,} 字节 > 上限 {limit:,}）",
                        hint="文件是不是正在被写入？等它写完再重试",
                        code=2,
                    )
                chunks.append(chunk)
    except OSError as exc:
        raise ReError(f"读不了 {name}：{exc}", code=2) from exc
    return b"".join(chunks)


def read_tail(path, count: int) -> bytes:
    """只读文件尾部 count 字节（seek 定位，不整读）。用于 PE 尾部 cookie 探测。"""
    path = Path(path)
    try:
        with path.open("rb") as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - count))
            return fh.read()
    except OSError as exc:
        raise ReError(f"读不了 {path.name} 的尾部：{exc}", code=2) from exc
