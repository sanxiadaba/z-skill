"""模拟执行：用 Unicorn 跑一段代码，回答"这个函数返回什么"。

Unicorn 是可选依赖，缺了不碰现有功能——调用时才 import，缺则报 code=3 并给安装
命令。默认 x86-64，可用 --arch 指定 x86/arm/arm64。代码从文件读入并映射到
base 地址，PC 从 --at 开始，跑到 ret（陷阱页）或 --steps 条指令后停下，报告关键寄存器。

注意：Unicorn 2.x 在 Windows 上 mem_map 时会向 stderr 打 "Windows fatal exception:
access violation"，是其 C 库探测内存的无害噪音，不影响结果与退出码（0=成功）。
"""

from __future__ import annotations

from pathlib import Path

from .errors import ReError
from .fread import read_limited

DEFAULT_BASE = 0x1000
STACK_BASE = 0x70000000
STACK_SIZE = 0x10000
TRAP_ADDR = 0x60000000  # ret 落到这里就停（可选陷阱页）

ARCHES = {
    "x86": ("UC_ARCH_X86", "UC_MODE_32"),
    "x64": ("UC_ARCH_X86", "UC_MODE_64"),
    "arm": ("UC_ARCH_ARM", "UC_MODE_ARM"),
    "arm64": ("UC_ARCH_ARM64", "UC_MODE_LITTLE_ENDIAN"),
}


def _uc():
    try:
        import unicorn
    except ImportError:
        raise ReError(
            "缺可选依赖 unicorn（re emu 模拟执行需要）",
            hint="安装方式：在本技能目录执行 .venv\\Scripts\\pip install unicorn 后重试；"
                 "不用这个功能就完全不需要装",
            code=3,
        ) from None
    return unicorn


def _arch_bits(arch: str):
    if arch not in ARCHES:
        raise ReError(f"不支持的架构 {arch}", hint="用 x86 / x64 / arm / arm64")
    uc = _uc()
    arch_name, mode_name = ARCHES[arch]
    return getattr(uc, arch_name), getattr(uc, mode_name)


def _registers(uc, mu, arch: str) -> dict:
    """按架构读一组关键寄存器。"""
    regs = {}
    if arch == "x64":
        import unicorn.x86_const as x
        mapping = {"rax": x.UC_X86_REG_RAX, "rip": x.UC_X86_REG_RIP,
                   "rsp": x.UC_X86_REG_RSP, "rbp": x.UC_X86_REG_RBP}
    elif arch == "x86":
        import unicorn.x86_const as x
        mapping = {"eax": x.UC_X86_REG_EAX, "eip": x.UC_X86_REG_EIP,
                   "esp": x.UC_X86_REG_ESP}
    elif arch == "arm64":
        import unicorn.arm64_const as a
        mapping = {"x0": a.UC_ARM64_REG_X0, "pc": a.UC_ARM64_REG_PC,
                   "sp": a.UC_ARM64_REG_SP}
    else:
        import unicorn.arm_const as a
        mapping = {"r0": a.UC_ARM_REG_R0, "pc": a.UC_ARM_REG_PC}
    for name, reg in mapping.items():
        try:
            regs[name] = int(mu.reg_read(reg))
        except Exception:
            pass
    return regs


def emulate(path, at: int, steps: int = 10, arch: str = "x64",
            base: int = DEFAULT_BASE, timeout: int = 0) -> dict:
    """模拟执行 path 里 at 地址开始的代码，返回关键寄存器与步数。

    steps 是最大指令数；跑到 ret 时如果栈里有陷阱地址会自然停在那里。
    """
    uc = _uc()
    arch_id, mode = _arch_bits(arch)
    if steps < 1 or steps > 100000:
        raise ReError("--steps 要在 1..100000 之间", hint="给个合理值，例如 --steps 20")
    data = read_limited(path)
    if not data:
        raise ReError("文件是空的，没法模拟", hint="先 re id 看清楚")
    if at < 0 or at >= len(data):
        raise ReError(f"--at {at:#x} 超出文件长度 {len(data):#x}", hint="先 re hex 看文件结构")

    try:
        mu = uc.Uc(arch_id, mode)
        # 映射代码页（至少一页，覆盖整个文件）
        page = 0x1000
        code_size = ((len(data) + base % page + page - 1) // page + 1) * page
        mu.mem_map(base - base % page, code_size)
        mu.mem_write(base, bytes(data))
        # 栈与陷阱页
        mu.mem_map(STACK_BASE, STACK_SIZE)
        # 陷阱页写 HLT/UD2，作为 ret 之后的落点；emu_start 的 until=TRAP_ADDR
        # 会在 ret 弹栈到陷阱地址时干净停下，不会走进全 0 页触发无映射读。
        mu.mem_map(TRAP_ADDR, page)
        trap_insn = {
            "x64": b"\xf4", "x86": b"\xf4",       # HLT
            "arm64": b"\x00\x00\x20\xd4",          # BRK #0
            "arm": b"\x70\x00\x20\xe3",            # UDF 未定义指令陷阱（until 先停，不会真执行）
        }[arch]
        mu.mem_write(TRAP_ADDR, trap_insn * (page // len(trap_insn)))
        if arch == "x64":
            import unicorn.x86_const as x
            mu.reg_write(x.UC_X86_REG_RSP, STACK_BASE + STACK_SIZE // 2)
            mu.mem_write(STACK_BASE + STACK_SIZE // 2, trap_addr_bytes(TRAP_ADDR, 8))
        elif arch == "x86":
            import unicorn.x86_const as x
            mu.reg_write(x.UC_X86_REG_ESP, STACK_BASE + STACK_SIZE // 2)
            mu.mem_write(STACK_BASE + STACK_SIZE // 2, trap_addr_bytes(TRAP_ADDR, 4))
        elif arch == "arm64":
            import unicorn.arm64_const as a
            mu.reg_write(a.UC_ARM64_REG_SP, STACK_BASE + STACK_SIZE // 2)
            # ARM64 的 ret 用 X30(LR)，不是栈：把返回地址设成陷阱页，ret 才能干净停下。
            mu.reg_write(a.UC_ARM64_REG_LR, TRAP_ADDR)
        else:
            import unicorn.arm_const as a
            mu.reg_write(a.UC_ARM_REG_SP, STACK_BASE + STACK_SIZE // 2)
            mu.reg_write(a.UC_ARM_REG_LR, TRAP_ADDR)
        # until=TRAP_ADDR：ret 弹到陷阱地址即停（steps 只需是上限，不必恰好等于指令数）。
        mu.emu_start(base + at, TRAP_ADDR, timeout=timeout, count=steps)
    except Exception as exc:
        # 保留原始异常文本（如 UC_ERR_READ_UNMAPPED），给可操作的定位提示，不泛化甩锅给"系统调用"。
        raise ReError(
            f"模拟执行失败：{exc}",
            hint="先用 re dis --at 看清指令；常见原因是 --arch/--at/--base 不对，或代码读写了未映射地址",
        ) from exc

    regs = _registers(uc, mu, arch)
    ret = None
    for key in ("rax", "eax", "x0", "r0"):
        if key in regs:
            ret = regs[key]
            break
    return {
        "path": str(path), "arch": arch, "at": at, "base": base,
        "steps": steps, "registers": regs, "return_value": ret,
        "note": "ret 值来自返回寄存器（x64:rax / x86:eax / arm64:x0 / arm:r0）",
    }


def trap_addr_bytes(value: int, width: int) -> bytes:
    return value.to_bytes(width, "little")
