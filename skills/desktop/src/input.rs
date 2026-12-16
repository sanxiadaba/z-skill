//! 后台输入：把鼠标/键盘消息直接投递到目标窗口。
//!
//! 这一层的意义：不移动真实光标、不抢前台、不依赖屏幕坐标命中，
//! 所以用户可以在前台干别的，动作照样落到目标窗口上。
//!
//! 用 SendMessageTimeout 而不是 PostMessage：保证顺序，也不会因为目标卡住
//! 把调用方一起拖死（超时返回 SMTO_ABORTIFHUNG 错误）。

use crate::error::{DeskError, Result};
use crate::win::screen_to_client;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    MAPVK_VK_TO_VSC, MapVirtualKeyW, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_SHIFT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    PostMessageW, SMTO_ABORTIFHUNG, SMTO_BLOCK, SendMessageTimeoutW, WM_CHAR, WM_KEYDOWN, WM_KEYUP,
    WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_RBUTTONUP,
    WM_SYSKEYDOWN, WM_SYSKEYUP,
};

const TIMEOUT_MS: u32 = 2000;
const MK_LBUTTON: usize = 0x0001;
const MK_RBUTTON: usize = 0x0002;

fn lparam_xy(x: i32, y: i32) -> LPARAM {
    // 消息里的坐标是 16 位有符号；超出范围说明调用方算错了，截断只会点错地方。
    let lo = (x as i16 as u16) as isize;
    let hi = ((y as i16 as u16) as isize) << 16;
    LPARAM(lo | hi)
}

fn check_xy(x: i32, y: i32) -> Result<()> {
    if !(-32768..=32767).contains(&x) || !(-32768..=32767).contains(&y) {
        return Err(DeskError::new(
            "BAD_ARGS",
            format!("坐标超出消息范围（{x},{y}），屏幕坐标必须在 -32768..32767 之间"),
        ));
    }
    Ok(())
}

fn send(hwnd: HWND, msg: u32, wparam: usize, lparam: LPARAM) -> bool {
    let mut out: usize = 0;
    let ok = unsafe {
        SendMessageTimeoutW(
            hwnd,
            msg,
            WPARAM(wparam),
            lparam,
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            TIMEOUT_MS,
            Some(&mut out as *mut usize),
        )
    };
    ok.0 != 0
}

pub fn post(hwnd: HWND, msg: u32, wparam: usize, lparam: LPARAM) -> bool {
    unsafe { PostMessageW(Some(hwnd), msg, WPARAM(wparam), lparam).is_ok() }
}

/// 屏幕坐标点击（左键）。窗口可以先不在前台。
pub fn click_screen(hwnd: HWND, sx: i32, sy: i32, button: Button) -> Result<()> {
    let target = deepest_child(hwnd, sx, sy);
    let (cx, cy) = screen_to_client(target, sx, sy);
    click_client(target, cx, cy, button)
}

/// 前台被抢占后的三态结果。
/// 旧代码只有一个 bool，把"没人抢"和"抢了但还原失败"混成了 false，
/// 调用方无法区分"没副作用"和"副作用没收拾干净"。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ForegroundState {
    /// 动作前后前台一致（或原本就没有前台窗口）：没有发生抢占。
    None,
    /// 发生抢占，且已还原到原来的前台。
    Restored,
    /// 发生抢占，但 SetForegroundWindow 被拒绝/失败，前台没能还原。
    Unrestored,
}

impl ForegroundState {
    pub fn stolen(self) -> bool {
        matches!(self, Self::Restored | Self::Unrestored)
    }
    pub fn restored(self) -> bool {
        matches!(self, Self::Restored)
    }
    /// 两次动作（语义 + 兜底回退）合并：只要有一次没还原成功就是 Unrestored。
    pub fn combine(self, other: Self) -> Self {
        if self == Self::Unrestored || other == Self::Unrestored {
            Self::Unrestored
        } else if self == Self::Restored || other == Self::Restored {
            Self::Restored
        } else {
            Self::None
        }
    }
    pub fn to_json(self) -> serde_json::Value {
        serde_json::json!({"stolen": self.stolen(), "restored": self.restored()})
    }
}

/// 纯判定：给定动作前/后的前台窗口和"还原是否成功"，得出三态。
/// `restore_ok` 只在 `before != after` 且 before 非空时有意义。
pub(crate) fn classify_foreground(before: HWND, after: HWND, restore_ok: bool) -> ForegroundState {
    if before.0.is_null() || before == after {
        ForegroundState::None
    } else if restore_ok {
        ForegroundState::Restored
    } else {
        ForegroundState::Unrestored
    }
}

// 记录本进程最近一次 foreground guard 的状态，供顶层 side_effects 复用同一判定。
static LAST_FOREGROUND: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

fn encode(state: ForegroundState) -> u8 {
    match state {
        ForegroundState::None => 0,
        ForegroundState::Restored => 1,
        ForegroundState::Unrestored => 2,
    }
}

/// 顶层命令收尾时读取：动作内部已经处理过的抢占也算进 side_effects。
pub fn last_foreground_state() -> ForegroundState {
    match LAST_FOREGROUND.load(std::sync::atomic::Ordering::SeqCst) {
        1 => ForegroundState::Restored,
        2 => ForegroundState::Unrestored,
        _ => ForegroundState::None,
    }
}

/// 执行一个后台动作，并保证它不改变前台窗口。
///
/// 有些程序（Qt 尤其）收到点击会自己 SetActiveWindow，把窗口顶到最前。
/// 这里在动作前后对比前台窗口，一旦被换走就立刻还回原来的前台。
/// 返回 (动作结果, 前台三态)。
pub fn with_foreground_guard<T>(f: impl FnOnce() -> T) -> (T, ForegroundState) {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};
    let before = unsafe { GetForegroundWindow() };
    let out = f();
    let after = unsafe { GetForegroundWindow() };
    let state = if before.0.is_null() || before == after {
        ForegroundState::None
    } else {
        unsafe {
            let _ = SetForegroundWindow(before);
        }
        std::thread::sleep(std::time::Duration::from_millis(30));
        let now = unsafe { GetForegroundWindow() };
        classify_foreground(before, now, now == before)
    };
    LAST_FOREGROUND.store(encode(state), std::sync::atomic::Ordering::SeqCst);
    (out, state)
}

/// 坐标下面真正该收消息的那个 HWND。
///
/// 很多程序把界面拆成子窗口（比如 Win32 的 SysTabControl32 页签控件）：
/// 把消息投给顶层窗口，对话框过程不会转发给子控件，点了等于没点。
/// 这里取该坐标下最深的、且属于目标窗口的 HWND；被别的程序挡住时退回顶层窗口。
fn deepest_child(root: HWND, sx: i32, sy: i32) -> HWND {
    use windows::Win32::UI::WindowsAndMessaging::{CWP_SKIPINVISIBLE, ChildWindowFromPointEx};
    // 逐层往下找包含该点的子窗口。用 ChildWindowFromPointEx 而不是 WindowFromPoint：
    // 目标窗口被别的程序挡住时，WindowFromPoint 会给出挡住它的窗口，导致消息投错地方。
    let mut cur = root;
    for _ in 0..8 {
        let (cx, cy) = screen_to_client(cur, sx, sy);
        let p = windows::Win32::Foundation::POINT { x: cx, y: cy };
        let child = unsafe { ChildWindowFromPointEx(cur, p, CWP_SKIPINVISIBLE) };
        if child.0.is_null() || child == cur {
            break;
        }
        cur = child;
    }
    cur
}

pub fn click_client(hwnd: HWND, cx: i32, cy: i32, button: Button) -> Result<()> {
    check_xy(cx, cy)?;
    let (down, up, mk) = match button {
        Button::Left => (WM_LBUTTONDOWN, WM_LBUTTONUP, MK_LBUTTON),
        Button::Right => (WM_RBUTTONDOWN, WM_RBUTTONUP, MK_RBUTTON),
    };
    let lp = lparam_xy(cx, cy);
    // 先发一次移动：让目标更新悬停/命中位置（Qt、Win32 都靠它）。
    let _ = send(hwnd, WM_MOUSEMOVE, 0, lp);
    if !send(hwnd, down, mk, lp) {
        return Err(DeskError::new(
            "BG_DELIVER_FAILED",
            "投递鼠标按下消息失败：目标窗口可能已挂起或拒绝消息",
        )
        .with_suggestion("先用 `desk status` 确认窗口还在、进程没挂起")
        .delivered());
    }
    std::thread::sleep(std::time::Duration::from_millis(20));
    if !send(hwnd, up, 0, lp) {
        return Err(DeskError::new(
            "BG_DELIVER_FAILED",
            "投递鼠标松开消息失败（按下已送达，目标可能处于按下状态）",
        )
        .delivered());
    }
    Ok(())
}

#[derive(Clone, Copy)]
pub enum Button {
    Left,
    Right,
}

/// WM_MOUSEWHEEL 的 lParam 编码：LOWORD=屏幕 x，HIWORD=屏幕 y，按 16 位有符号解释。
/// 副屏在主键左侧/上方时坐标为负，u32 截断再取低 16 位正好得到补码，
/// 接收方用 GET_X_LPARAM/GET_Y_LPARAM（sign-extend i16）能还原原值。
pub(crate) fn wheel_lparam(sx: i32, sy: i32) -> LPARAM {
    let lo = (sx as u32 & 0xffff) as isize;
    let hi = ((sy as u32 & 0xffff) as isize) << 16;
    LPARAM(lo | hi)
}

/// 解码 wheel_lparam，按 Windows GET_X_LPARAM/GET_Y_LPARAM 语义（测试用）。
#[cfg(test)]
pub(crate) fn decode_wheel_lparam(lp: LPARAM) -> (i32, i32) {
    let x = (lp.0 & 0xffff) as u16 as i16 as i32;
    let y = ((lp.0 >> 16) & 0xffff) as u16 as i16 as i32;
    (x, y)
}

/// 滚轮：`delta` 正数向上，负数向下（一格 120）。
pub fn wheel_screen(hwnd: HWND, sx: i32, sy: i32, delta: i32) -> Result<()> {
    // 滚轮必须投给坐标下最深的子窗口：WM_MOUSEWHEEL 不会被子控件收到，
    // 投给顶层窗口时列表/编辑框会"滚不动"。
    let hwnd = deepest_child(hwnd, sx, sy);
    // WM_MOUSEWHEEL 的坐标是屏幕坐标，不是客户区坐标。
    let lp = wheel_lparam(sx, sy);
    let wp = ((delta as u32) << 16) as usize;
    if !post(hwnd, WM_MOUSEWHEEL, wp, lp) {
        return Err(DeskError::new("BG_DELIVER_FAILED", "投递滚轮消息失败").delivered());
    }
    Ok(())
}

/// 拖拽：按下 → 若干移动 → 松开，全部走客户区坐标。
pub fn drag_client(hwnd: HWND, from: (i32, i32), to: (i32, i32), steps: u32) -> Result<()> {
    check_xy(from.0, from.1)?;
    check_xy(to.0, to.1)?;
    let steps = steps.max(4);
    let lp0 = lparam_xy(from.0, from.1);
    let _ = send(hwnd, WM_MOUSEMOVE, 0, lp0);
    if !send(hwnd, WM_LBUTTONDOWN, MK_LBUTTON, lp0) {
        return Err(DeskError::new("BG_DELIVER_FAILED", "拖拽：按下失败").delivered());
    }
    for i in 1..=steps {
        let x = from.0 + (to.0 - from.0) * i as i32 / steps as i32;
        let y = from.1 + (to.1 - from.1) * i as i32 / steps as i32;
        let _ = send(hwnd, WM_MOUSEMOVE, MK_LBUTTON, lparam_xy(x, y));
        std::thread::sleep(std::time::Duration::from_millis(12));
    }
    if !send(hwnd, WM_LBUTTONUP, 0, lparam_xy(to.0, to.1)) {
        return Err(DeskError::new("BG_DELIVER_FAILED", "拖拽：松开失败").delivered());
    }
    Ok(())
}

pub fn key_combo(hwnd: HWND, combo: &str) -> Result<()> {
    let (mods, vk) = parse_combo(combo)?;
    let alt = mods.iter().any(|m| m.0 == VK_MENU.0);
    let (down_msg, up_msg) = if alt {
        (WM_SYSKEYDOWN, WM_SYSKEYUP)
    } else {
        (WM_KEYDOWN, WM_KEYUP)
    };
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as usize;

    // 用 Post 而不是 Send：消息进目标线程队列，让它的消息循环还有机会跑
    // TranslateAccelerator / IsDialogMessage；Send 会直接调用窗口过程，绕开这些。
    let mut ok = true;
    for m in &mods {
        ok &= post(hwnd, down_msg, m.0 as usize, LPARAM(0x0001_0001));
    }
    ok &= post(
        hwnd,
        down_msg,
        vk as usize,
        LPARAM((0x0001 | (scan << 16)) as isize),
    );
    std::thread::sleep(std::time::Duration::from_millis(20));
    ok &= post(
        hwnd,
        up_msg,
        vk as usize,
        LPARAM((0x0001 | (scan << 16) | 0xC000_0000u32 as usize) as isize),
    );
    for m in mods.iter().rev() {
        ok &= post(
            hwnd,
            up_msg,
            m.0 as usize,
            LPARAM((0x0001_0001 | 0xC000_0000u32 as usize) as isize),
        );
    }
    if !ok {
        return Err(
            DeskError::new("BG_DELIVER_FAILED", "组合键投递失败：目标窗口没有接收消息")
                .with_suggestion("先用 `desk status` 确认窗口还在、进程没挂起")
                .delivered(),
        );
    }
    Ok(())
}

/// 屏幕坐标双击：投给该点下最深的子窗口（与点击一致）。
pub fn double_click_screen(hwnd: HWND, sx: i32, sy: i32) -> Result<()> {
    let target = deepest_child(hwnd, sx, sy);
    let (cx, cy) = screen_to_client(target, sx, sy);
    double_click_client(target, cx, cy)
}

/// 屏幕坐标拖拽：按下点决定投给哪个子窗口。
pub fn drag_screen(hwnd: HWND, from: (i32, i32), to: (i32, i32), steps: u32) -> Result<()> {
    let target = deepest_child(hwnd, from.0, from.1);
    let (x0, y0) = screen_to_client(target, from.0, from.1);
    let (x1, y1) = screen_to_client(target, to.0, to.1);
    drag_client(target, (x0, y0), (x1, y1), steps)
}

/// 双击：系统平时靠真实输入生成 WM_LBUTTONDBLCLK，投递时得自己补上。
pub fn double_click_client(hwnd: HWND, cx: i32, cy: i32) -> Result<()> {
    const WM_LBUTTONDBLCLK: u32 = 0x0203;
    let lp = lparam_xy(cx, cy);
    let _ = send(hwnd, WM_MOUSEMOVE, 0, lp);
    if !send(hwnd, WM_LBUTTONDOWN, MK_LBUTTON, lp) {
        return Err(DeskError::new("BG_DELIVER_FAILED", "双击：第一次按下失败").delivered());
    }
    let _ = send(hwnd, WM_LBUTTONUP, 0, lp);
    std::thread::sleep(std::time::Duration::from_millis(40));
    if !send(hwnd, WM_LBUTTONDBLCLK, MK_LBUTTON, lp) {
        return Err(DeskError::new("BG_DELIVER_FAILED", "双击：DBLCLK 消息投递失败").delivered());
    }
    let _ = send(hwnd, WM_LBUTTONUP, 0, lp);
    Ok(())
}

/// 把剪贴板内容粘贴到目标窗口：优先 WM_PASTE，不行再发 Ctrl+V。
/// 中文优先用 WM_CHAR（`type` 默认路径），它绕过输入法；这条只在目标不认 WM_CHAR 时用。
pub fn paste(hwnd: HWND) -> Result<()> {
    const WM_PASTE: u32 = 0x0302;
    if send(hwnd, WM_PASTE, 0, LPARAM(0)) {
        return Ok(());
    }
    key_combo(hwnd, "ctrl+v")
}
/// WM_CHAR 是按 UTF-16 code unit 逐个投递的，所以"发了几个字符"必须数 code unit，
/// 不能用 `text.chars().count()`（emoji 等 BMP 外字符会占 2 个 code unit）。
pub(crate) fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// 逐字符投递 WM_CHAR。ASCII 和大部分 BMP 字符可用；中文输入法文本建议走粘贴。
pub fn type_text(hwnd: HWND, text: &str) -> Result<()> {
    for ch in text.encode_utf16() {
        if !send(hwnd, WM_CHAR, ch as usize, LPARAM(1)) {
            return Err(DeskError::new("BG_DELIVER_FAILED", "投递 WM_CHAR 失败").delivered());
        }
    }
    Ok(())
}

pub fn parse_combo(combo: &str) -> Result<(Vec<VIRTUAL_KEY>, u16)> {
    let mut mods = Vec::new();
    let mut key: Option<u16> = None;
    for part in combo.split('+').map(|s| s.trim().to_ascii_lowercase()) {
        match part.as_str() {
            "ctrl" | "control" => mods.push(VK_CONTROL),
            "shift" => mods.push(VK_SHIFT),
            "alt" => mods.push(VK_MENU),
            "win" | "meta" => mods.push(VK_LWIN),
            _ => {
                if key.is_some() {
                    return Err(DeskError::new(
                        "BAD_ARGS",
                        format!("组合键里出现多个主键：{combo}"),
                    ));
                }
                key = Some(parse_key(&part)?);
            }
        }
    }
    let vk = key.ok_or_else(|| DeskError::new("BAD_ARGS", format!("组合键缺少主键：{combo}")))?;
    Ok((mods, vk))
}

pub fn parse_key(name: &str) -> Result<u16> {
    let vk = match name {
        "enter" | "return" => 0x0D,
        "tab" => 0x09,
        "esc" | "escape" => 0x1B,
        "space" => 0x20,
        "backspace" => 0x08,
        "delete" | "del" => 0x2E,
        "insert" => 0x2D,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" | "pgup" => 0x21,
        "pagedown" | "pgdn" => 0x22,
        "left" => 0x25,
        "up" => 0x26,
        "right" => 0x27,
        "down" => 0x28,
        "f1" => 0x70,
        "f2" => 0x71,
        "f3" => 0x72,
        "f4" => 0x73,
        "f5" => 0x74,
        "f6" => 0x75,
        "f7" => 0x76,
        "f8" => 0x77,
        "f9" => 0x78,
        "f10" => 0x79,
        "f11" => 0x7A,
        "f12" => 0x7B,
        _ => {
            let mut chars = name.chars();
            match (chars.next(), chars.next()) {
                (Some(c), None) => {
                    let up = c.to_ascii_uppercase();
                    if up.is_ascii_alphanumeric() {
                        up as u16
                    } else {
                        return Err(DeskError::new("BAD_ARGS", format!("不认识的按键：{name}")));
                    }
                }
                _ => return Err(DeskError::new("BAD_ARGS", format!("不认识的按键：{name}"))),
            }
        }
    };
    Ok(vk)
}
