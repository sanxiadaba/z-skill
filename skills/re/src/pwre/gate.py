"""分诊：包里有哪些线索，下一步先验什么。

这里不做"客户端可改 / 服务端权威"的判决。静态线索只能分三类：
  - 可改性（patchability）：壳、自校验、框架落点；只影响改动成本，不决定结果由谁计算；
  - 闸门线索（reading）：本地判定痕迹、服务端/验签线索；都只是假设；
  - 线索（leads）：支付/付费墙字段、接口主机、探测结果；只用来决定先看哪里。
真正的结论只能按 references/gate.md，从受保护结果的调用点/输入来源走到行为验证。
输出里的 weight 仅是历史兼容的展示/排序字段，不参与聚合，也不表示客户端或服务端归属。
"""

from __future__ import annotations

import json
import re
import zipfile
import zlib
from pathlib import Path
from urllib import error as urlerror
from urllib import request as urlrequest
from urllib.parse import urlsplit

try:  # 复用 APK 模块的壳库表；单独拷一份迟早会漂
    from .apk import PACKERS as _APK_PACKERS
except Exception:  # pragma: no cover - 只在 apk 模块被拆走时走到
    _APK_PACKERS = {}

# apk.py 不可用时的兜底，覆盖国内常见加固壳
_FALLBACK_PACKERS = {
    "libjiagu.so": "360 加固",
    "libjiagu_art.so": "360 加固",
    "libsgmain.so": "阿里聚安全",
    "libshell.so": "腾讯乐固",
    "libDexHelper.so": "梆梆加固",
    "libnesec.so": "网易易盾",
    "libexec.so": "爱加密",
    "libmobisec.so": "阿里加固",
    "libbaiduprotect.so": "百度加固",
    "libprotectClass.so": "盛大加固",
}
PACKERS = dict(_APK_PACKERS) if _APK_PACKERS else dict(_FALLBACK_PACKERS)

FRAMEWORKS = (
    ("Flutter（Dart AOT）", ("libflutter.so", "libapp.so"), "Dart AOT 快照随包，逻辑主要在 libapp.so"),
    ("React Native（JS bundle）", ("libreactnativejni.so", "assets/index.android.bundle"),
     "JS bundle 随包，可读取/分析；是否有权限闸门需看调用点"),
    ("Unity（IL2CPP/Mono）", ("libunity.so", "assets/bin/Data/"),
     "托管逻辑/资源随包，可分析；是否有权限闸门需看调用点"),
)

INTEGRITY_MARKERS = (
    "getPackageInfo",
    "signatures",
    "getApkContentsSigners",
    "nativeVerifyIntegrity",
    "ensureVerified",
    "isTampered",
    "integrity",
)
PAYWALL_MARKERS = (
    "paywall",
    "isVip",
    "vipLevel",
    "is_vip",
    "need_pay",
    "buy_vip",
    "subscribe",
    "entitlement",
)
PAYMENT_MARKERS = ("alipay", "wechatpay", "/order", "/pay", "/vip/")

LICENSE_MARKERS = (
    "license",
    "activation",
    "activation code",
    "serial",
    "trial",
    "rsa_public_decrypt",
    "begin public key",
    "rsa public key",
)
VERIFY_MARKERS = (
    "rsa_public_decrypt",
    "evp_digestverify",
    "cryptverifysignature",
    "verify_signature",
    "verify_license",
    "verifylicense",
    "validatelicense",
    "check_license",
    "checklicense",
)
LOCAL_FLAG_MARKERS = (
    "islicensed",
    "is_licensed",
    "isactivated",
    "is_activated",
    "registered",
    "licensed",
    "trial_days",
    "trialdays",
    "activationstatus",
    "licensestatus",
    "expired",
)

_APK_ENTRY_LIMIT = 8 << 20
_APK_TOTAL_LIMIT = 24 << 20
_BINARY_LIMIT = 8 << 20
_PROBE_LIMIT = 4096
_PROBE_ACCEPT = "application/json"

_ASCII_STRINGS = re.compile(rb"[\x20-\x7e]{4,}")
_UTF16LE_STRINGS = re.compile(rb"(?:[\x20-\x7e]\x00){4,}")
_UTF16BE_STRINGS = re.compile(rb"(?:\x00[\x20-\x7e]){4,}")
_URL_RE = re.compile(r"https?://[A-Za-z0-9._~:%\[\]@!$&'()*+,;=/?-]+", re.IGNORECASE)
_LONG_B64_RE = re.compile(r"[A-Za-z0-9+/]{200,}={0,2}")
_HASH_TRUE_RE = re.compile(r'"hash"\s*:\s*true', re.IGNORECASE)

# 这些条目里不会有代码字符串，读了只会挤占扫描预算
_SCAN_SKIP_SUFFIXES = {
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico",
    ".mp3", ".mp4", ".m4a", ".aac", ".ogg", ".wav", ".flac",
    ".ttf", ".otf", ".woff", ".woff2",
    ".zip", ".gz", ".xz", ".bz2", ".7z", ".rar", ".apk", ".jar",
}
_ZIP_MAGIC = (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08")


def _signal(name: str, weight: int, evidence: str) -> dict:
    return {"name": name, "weight": int(weight), "evidence": evidence}


def _matched(blob: str, markers: tuple[str, ...]) -> list[str]:
    # 子串命中要去重：'islicensed' 会同时命中 'licensed'，否则"只有一处"的判断会失真。
    spans: list[tuple[int, int, str]] = []
    for marker in markers:
        low = marker.lower()
        start = blob.find(low)
        if start != -1:
            spans.append((start, start + len(low), marker))
    spans.sort(key=lambda item: (item[0], -(item[1] - item[0])))
    kept: list[tuple[int, int, str]] = []
    for start, end, marker in spans:
        if any(k_start <= start and end <= k_end for k_start, k_end, _ in kept):
            continue
        kept.append((start, end, marker))
    return [marker for _, _, marker in kept]


def _found_text(found: list[str], limit: int = 6) -> str:
    shown = "、".join(found[:limit])
    if len(found) > limit:
        shown += f" …（共 {len(found)} 个）"
    return shown


def _strings(data: bytes) -> list[str]:
    """ASCII / UTF-16LE / UTF-16BE 的粗字符串，够匹配英文标识符即可。"""
    out = [m.group().decode("ascii", "replace") for m in _ASCII_STRINGS.finditer(data)]
    out.extend(m.group().decode("utf-16-le", "replace") for m in _UTF16LE_STRINGS.finditer(data))
    out.extend(m.group().decode("utf-16-be", "replace") for m in _UTF16BE_STRINGS.finditer(data))
    return out


def _kind(path: Path) -> str:
    with open(path, "rb") as fh:
        head = fh.read(8)
    if head[:4] == b"\x7fELF":
        return "elf"
    if head[:2] == b"MZ":
        return "pe"
    if head[:4] in _ZIP_MAGIC:
        try:
            with zipfile.ZipFile(path) as zf:
                names = set(zf.namelist())
        except (OSError, zipfile.BadZipFile):
            return "zip"
        # 自制/截断的样本可能没带 manifest，扩展名兜底仍按 APK 分析
        if "AndroidManifest.xml" in names or path.suffix.lower() == ".apk":
            return "apk"
        return "zip"
    return "unknown"


def _wants_apk_entry(name: str) -> bool:
    if name.startswith("META-INF/"):  # 证书/签名块，不参与代码字符串判定
        return False
    return Path(name).suffix.lower() not in _SCAN_SKIP_SUFFIXES


def _apk_priority(name: str) -> int:
    suffix = Path(name).suffix.lower()
    if name.startswith("classes") and suffix == ".dex":
        return 0
    if name == "AndroidManifest.xml":
        return 1
    if name.startswith("lib/") and suffix == ".so":
        return 2
    if name.startswith("assets/"):
        return 3
    if name == "resources.arsc":
        return 4
    return 5


def _apk_material(path: Path) -> tuple[set[str], str, list[str]]:
    with zipfile.ZipFile(path) as zf:
        names = {info.filename for info in zf.infolist() if not info.is_dir()}
        strings: list[str] = []
        budget = _APK_TOTAL_LIMIT
        for name in sorted(names, key=lambda item: (_apk_priority(item), item)):
            if budget <= 0:
                break
            if not _wants_apk_entry(name):
                continue
            try:
                with zf.open(name) as fh:
                    data = fh.read(min(_APK_ENTRY_LIMIT, budget))
            except (OSError, zipfile.BadZipFile, RuntimeError, NotImplementedError,
                    EOFError, zlib.error):
                # 单个条目坏不该让整条分诊崩：跳过，继续收集其它线索
                continue
            budget -= len(data)
            strings.extend(_strings(data))
    return names, "\n".join(strings).lower(), strings


def _api_hosts(strings: list[str]) -> list[str]:
    hosts: list[str] = []
    seen: set[str] = set()
    for text in strings:
        for match in _URL_RE.finditer(text):
            raw = match.group().rstrip(".,;:)]}\"'")
            try:
                parts = urlsplit(raw)
            except ValueError:
                continue
            if not parts.hostname:
                continue
            host = f"{parts.scheme.lower()}://{parts.netloc.lower()}"
            if host not in seen:
                seen.add(host)
                hosts.append(host)
            if len(hosts) >= 10:
                return hosts
    return hosts


def _apk_signals(path: Path) -> list[dict]:
    names, blob, strings = _apk_material(path)
    signals = []

    basenames = {Path(name).name for name in names}
    lib_basenames = {Path(name).name for name in names if name.startswith("lib/")}
    packed = [(lib, label) for lib, label in PACKERS.items() if lib in lib_basenames]
    if packed:
        detail = "、".join(f"{lib}（{label}）" for lib, label in packed[:4])
        signals.append(_signal(
            "packer",
            3,
            f"命中加固/壳：{detail}；这是改动客户端的前置障碍（可改性），"
            "不能证明结果由服务端计算",
        ))

    frameworks = []
    for label, marks, why in FRAMEWORKS:
        hit = None
        for mark in marks:
            if mark.endswith("/"):
                if any(name.startswith(mark) for name in names):
                    hit = mark
                    break
            elif mark in names or mark in basenames:
                hit = mark
                break
        if hit:
            frameworks.append((label, hit, why))
    if frameworks:
        detail = "；".join(f"{label}（{hit}）：{why}" for label, hit, why in frameworks)
        signals.append(_signal(
            "framework",
            -2,
            f"命中可改框架：{detail}。逻辑/资源随包下发，客户端有落点；"
            "有落点不等于闸门就在本地",
        ))

    integrity = _matched(blob, INTEGRITY_MARKERS)
    if integrity:
        signals.append(_signal(
            "local_integrity",
            2,
            f"命中本地完整性/签名校验串：{_found_text(integrity)}；改包可能被客户端自己发现"
            "（signatures 也可能只是权限声明，需结合调用点确认）；"
            "这是补丁的前置障碍，不决定权限归属",
        ))

    paywall = _matched(blob, PAYWALL_MARKERS)
    if paywall:
        signals.append(_signal(
            "paywall_model",
            0,
            f"命中付费墙/会员模型字段：{_found_text(paywall)}；只是线索——"
            "这些字段可能是服务端响应的镜像，也可能是本地判定，要到调用点确认",
        ))

    payment = _matched(blob, PAYMENT_MARKERS)
    if payment:
        signals.append(_signal(
            "payment_surface",
            0,
            f"命中支付/订单串：{_found_text(payment)}；只能说明存在交易链路，"
            "不能说明权限闸门在服务端，也不决定权益由谁计算",
        ))

    hosts = _api_hosts(strings)
    if hosts:
        signals.append(_signal(
            "api_hosts",
            0,
            f"明文 API 主机（去重，最多 10 个）：{', '.join(hosts)}；下一步优先 probe 这些主机",
        ))
    return signals


def _binary_blob(path: Path) -> str:
    with open(path, "rb") as fh:
        data = fh.read(_BINARY_LIMIT)
    return "\n".join(_strings(data)).lower()


def _binary_signals(path: Path) -> list[dict]:
    blob = _binary_blob(path)
    signals = []

    license_hits = _matched(blob, LICENSE_MARKERS)
    verify_hits = _matched(blob, VERIFY_MARKERS)
    local_hits = _matched(blob, LOCAL_FLAG_MARKERS)
    has_key = "begin public key" in blob or "rsa public key" in blob

    if has_key and verify_hits:
        signals.append(_signal(
            "signed_license_check",
            3,
            "有硬编码公钥且命中验签函数（"
            f"{_found_text(verify_hits)}）：说明存在离线验签链路；授权结果由谁消费、落在哪一层，"
            "还要追到调用点",
        ))
    elif has_key:
        signals.append(_signal(
            "hardcoded_public_key",
            1,
            "有硬编码公钥/证书串，但没找到明确验签函数名（可能内联或间接调用）：需跟到调用点",
        ))
    elif verify_hits:
        signals.append(_signal(
            "license_verifier",
            2,
            f"命中授权/验签函数串：{_found_text(verify_hits)}；只是授权链路线索，结果落点需追",
        ))
    elif license_hits:
        signals.append(_signal(
            "license_strings",
            1,
            f"命中授权/许可痕迹：{_found_text(license_hits)}；可能联网校验，也可能只是本地判断",
        ))

    weak_local = False
    if local_hits:
        # 只命中一处时多半是无关字符串（libcurl 里就有 "not registered"、
        # "SEC_E_CERT_EXPIRED" 这种），不能当"本地授权标志位"的铁证。
        weak_local = len(local_hits) < 2
        signals.append(_signal(
            "local_flag_hint" if weak_local else "local_flag_check",
            -1 if weak_local else -3,
            f"命中本地授权标志位比较痕迹：{_found_text(local_hits)}；"
            + ("只有一处，可能是无关字符串，需要 xref/反编译确认"
               if weak_local
               else "这是可疑的本地标志位线索；必须追到比较点、调用点和资源/服务端约束，不能据此判定可绕过"),
        ))

    # 验签 + 多处本地标志位同时存在：二者可能是同一条链的不同环节，也可能是独立功能。
    # 这只是需要优先验证的假设，不能直接推出"改标志即可绕过"。
    if has_key and verify_hits and local_hits and not weak_local:
        signals.append(_signal(
            "flag_overrides_signature",
            -2,
            "既有验签又有本地标志位：可能同链、也可能独立；必须追验签结果的落点与被谁消费，"
            "不能仅据此判定可绕过",
        ))
    return signals


def _probe_signals(status: int | None, content_type: str, body: bytes) -> list[dict]:
    if status in (401, 403):
        return [_signal(
            "probe_auth_required",
            2,
            f"HTTP {status}：接口需要鉴权；只能说明该接口有身份/权限校验，授权判定位置仍需追",
        )]

    text = body.decode("utf-8", "replace")
    parsed = None
    try:
        parsed = json.loads(text)
    except (ValueError, UnicodeDecodeError):
        parsed = None
    is_json = "json" in (content_type or "").lower() or parsed is not None

    encrypted_hits = []
    if is_json:
        if _HASH_TRUE_RE.search(text):
            encrypted_hits.append('"hash": true')
        if '"encrypted"' in text:
            encrypted_hits.append('"encrypted" 字段')
        if _LONG_B64_RE.search(text):
            encrypted_hits.append("200+ 字符的 base64 块")
    if encrypted_hits:
        return [_signal(
            "probe_encrypted_envelope",
            3,
            "响应是 JSON 且像加密信封：命中 " + "、".join(encrypted_hits)
            + "；内容不是直接可读；加密本身不说明本地没有判定",
        )]

    if isinstance(parsed, dict):
        list_keys = [key for key in ("items", "data") if isinstance(parsed.get(key), list)]
        if list_keys:
            return [_signal(
                "probe_plaintext_json",
                -2,
                "响应是明文 JSON，含 " + "/".join(list_keys)
                + " 列表：内容可直接读；权益字段是否服务端下发、闸门在哪里仍需确认",
            )]

    if is_json:
        return [_signal(
            "probe_json_no_verdict",
            0,
            "响应是 JSON，但既没有加密信封特征，也没有 items/data 列表，证据不足",
        )]
    return [_signal(
        "probe_non_json",
        0,
        f"响应 Content-Type={content_type or '未知'}，不是 JSON，未按接口语义加分",
    )]


def _safe_probe_signals(status: int | None, content_type: str, body: bytes) -> list[dict]:
    try:
        return _probe_signals(status, content_type, body)
    except Exception as exc:  # 解析异常也不能把 gate 拖崩
        return [_signal(
            "probe_parse_error",
            0,
            f"响应解析失败（{type(exc).__name__}: {exc}）：未加分，仅保留静态线索",
        )]


class _NoRedirect(urlrequest.HTTPRedirectHandler):
    """探测只发一次请求：3xx 交给 HTTPError 记录，不自动跟下去。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _probe(url: str, timeout: float) -> dict:
    result = {
        "url": url,
        "ok": False,
        "status": None,
        "content_type": "",
        "error": None,
        "bytes": 0,
        "note": "",
        "signals": [],
        "weight": 0,
    }
    try:
        request = urlrequest.Request(url, headers={"Accept": _PROBE_ACCEPT}, method="GET")
        opener = urlrequest.build_opener(_NoRedirect)
        with opener.open(request, timeout=timeout) as response:
            body = response.read(_PROBE_LIMIT)
            result.update(
                ok=200 <= int(getattr(response, "status", 0) or 0) < 300,
                status=getattr(response, "status", None),
                content_type=response.headers.get("Content-Type", ""),
                bytes=len(body),
            )
            result["signals"] = _safe_probe_signals(result["status"], result["content_type"], body)
            result["note"] = f"GET 成功，读入 {len(body)} 字节（上限 {_PROBE_LIMIT}）"
    except urlerror.HTTPError as exc:
        body = b""
        try:
            body = exc.read(_PROBE_LIMIT)
        except Exception:
            pass
        result.update(
            status=exc.code,
            content_type=(exc.headers.get("Content-Type", "") if exc.headers else ""),
            bytes=len(body),
            note=f"HTTP {exc.code}，按响应状态/响应体判断（不跟随 3xx）",
        )
        result["signals"] = _safe_probe_signals(exc.code, result["content_type"], body)
    except Exception as exc:  # 探测失败绝不能把整个 gate 拖崩
        result["error"] = f"{type(exc).__name__}: {exc}"
        result["note"] = "请求没发出去或没收到响应，未加分；只探这一次，不重试"
        result["signals"] = [_signal(
            "probe_unreachable",
            0,
            f"探测失败（{result['error']}）：未加分，仅保留静态线索",
        )]
    result["weight"] = sum(item["weight"] for item in result["signals"])
    return result


def _next_steps(patchability: dict, reading: dict, probe: dict | None) -> list[str]:
    steps = ["按 references/gate.md：先找到受保护结果的渲染/放行点，再往上追输入来源，"
             "最后用最小改动做行为验证"]
    steps.append("先复现用户看到的具体提示/页面（原文、入口、触发步骤），把提示文案/按钮映射到代码路径，"
                 "避免只改到相近的 getter 或另一个入口")
    if patchability["obstacles"]:
        steps.append("可改性障碍（壳/自校验/完整性）：先定位校验结果的比较点与被谁消费，"
                     "把过校验和改逻辑分开验证；不要因为加壳就断定结果在服务端")
    if reading["client_hints"]:
        steps.append("有本地判定线索：列出所有判定层（状态字段、业务函数、渲染分支），"
                     "改前查调用点，优先改判定/渲染点而不是通用助手")
    if reading["server_hints"]:
        steps.append("有验签/许可校验线索：确认校验结果最终落在本地标志还是服务端字段，"
                     "再决定改本地还是走服务端链路")
    if probe is not None:
        steps.append("probe 只说明这个接口的响应形态，不能单独决定闸门归属；"
                     "对业务接口的多条路径分别取证据")
    steps.append("验证矩阵覆盖同类入口/内容类型；没有行为证据就停在“未验证”")
    return steps


def gate(path: Path, probe_url: str | None = None, timeout: float = 8.0) -> dict:
    """分诊：返回可改性、闸门线索、信号与下一步；不做判决。

    probe_url 非空时只发一次 GET，结果作为线索保留，不参与定性。
    """
    path = Path(path)
    size = path.stat().st_size
    kind = _kind(path)

    signals: list[dict] = []
    if kind == "apk":
        signals = _apk_signals(path)
    elif kind in ("pe", "elf"):
        signals = _binary_signals(path)

    probe = None
    if probe_url:
        probe = _probe(probe_url, timeout)
        signals.extend(probe["signals"])

    names = [item["name"] for item in signals]
    obstacles = [name for name in names if name in ("packer", "local_integrity")]
    surfaces = [name for name in names if name == "framework"]
    client_hints = [name for name in names if name in ("local_flag_check", "flag_overrides_signature")]
    server_hints = [name for name in names if name in ("signed_license_check", "license_verifier")]
    leads = [name for name in names if name in (
        "paywall_model", "payment_surface", "api_hosts", "hardcoded_public_key", "license_strings",
        "local_flag_hint", "probe_encrypted_envelope", "probe_plaintext_json", "probe_auth_required",
        "probe_json_no_verdict", "probe_non_json", "probe_unreachable", "probe_parse_error",
    )]
    patchability = {
        "obstacles": obstacles,
        "surfaces": surfaces,
        "note": "可改性是前置障碍/客户端落点，不代表结果由谁计算",
    }
    reading = {
        "client_hints": client_hints,
        "server_hints": server_hints,
        "leads": leads,
        "note": "线索/假设，不是结论；按 next_steps 验证，不能靠分数或字符串定性",
    }
    return {
        "target": {"kind": kind, "path": str(path), "size": size},
        "signals": signals,
        "probe": probe,
        "patchability": patchability,
        "reading": reading,
        "next_steps": _next_steps(patchability, reading, probe),
        "caveat": "静态线索只用于分诊；结论必须来自调用点/数据来源与行为验证；"
                  "weight 仅为历史兼容展示，不参与判定",
    }
