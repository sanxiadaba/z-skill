//! UIA 读取与语义动作。
//!
//! 设计要点：
//! - 属性统一走 CacheRequest：一个元素只回一次跨进程调用，整棵树在百毫秒级完成。
//! - 快照是扁平的（带 depth），比嵌套树省一半 token。
//! - 元素身份 = 路径 + (角色, 名字, automation_id)，快路径再校验矩形；同名控件靠路径和
//!   矩形区分，所以"窗口里有两个同名按钮"不再是死路。矩形只在快路径（按路径取元素）
//!   校验；locate 兜底仍按身份唯一命中 + 矩形重叠消歧，避免窗口整体移动后 ref 全失效。

use crate::error::{DeskError, Result};
use crate::win::Rect;
use serde::{Deserialize, Serialize};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationCacheRequest, IUIAutomationElement,
    IUIAutomationExpandCollapsePattern, IUIAutomationGridItemPattern, IUIAutomationGridPattern,
    IUIAutomationInvokePattern, IUIAutomationLegacyIAccessiblePattern,
    IUIAutomationRangeValuePattern, IUIAutomationScrollItemPattern, IUIAutomationScrollPattern,
    IUIAutomationSelectionItemPattern, IUIAutomationSelectionPattern,
    IUIAutomationStructureChangedEventHandler, IUIAutomationStructureChangedEventHandler_Impl,
    IUIAutomationTogglePattern, IUIAutomationTreeWalker, IUIAutomationValuePattern,
    IUIAutomationVirtualizedItemPattern, StructureChangeType, TreeScope_Subtree,
    UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId, UIA_ClassNamePropertyId,
    UIA_ControlTypePropertyId, UIA_ExpandCollapsePatternId, UIA_GridItemPatternId,
    UIA_GridPatternId, UIA_HasKeyboardFocusPropertyId, UIA_InvokePatternId,
    UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId, UIA_LegacyIAccessiblePatternId,
    UIA_NamePropertyId, UIA_RangeValuePatternId, UIA_ScrollItemPatternId, UIA_ScrollPatternId,
    UIA_SelectionItemIsSelectedPropertyId, UIA_SelectionItemPatternId, UIA_SelectionPatternId,
    UIA_TogglePatternId, UIA_ToggleToggleStatePropertyId, UIA_ValuePatternId,
    UIA_ValueValuePropertyId, UIA_VirtualizedItemPatternId,
};
use windows::core::implement;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Node {
    pub ref_id: String,
    pub role: String,
    pub name: String,
    pub automation_id: String,
    pub class_name: String,
    pub rect: Rect,
    pub actions: Vec<String>,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub checked: Option<bool>,
    #[serde(default)]
    pub selected: Option<bool>,
    pub enabled: bool,
    pub offscreen: bool,
    pub focused: bool,
    pub depth: usize,
    pub path: Vec<u32>,
    pub children: usize,
}

impl Node {
    pub fn label(&self) -> String {
        if self.name.is_empty() {
            self.role.clone()
        } else {
            format!("{}:{}", self.role, self.name)
        }
    }
}

fn rect_from(r: RECT) -> Rect {
    Rect {
        x: r.left,
        y: r.top,
        width: r.right - r.left,
        height: r.bottom - r.top,
    }
}

pub(crate) fn overlap_ratio(a: &Rect, b: &Rect) -> f32 {
    let x = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
    let y = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
    if x <= 0 || y <= 0 {
        return 0.0;
    }
    let inter = (x * y) as f32;
    let area_a = (a.width.max(1) * a.height.max(1)) as f32;
    let area_b = (b.width.max(1) * b.height.max(1)) as f32;
    inter / area_a.min(area_b)
}

/// 快路径矩形匹配阈值：中心距离容差（像素），以及矩形重叠比例下限。
/// 二者取"或"：窗口整体平移时中心距会超但重叠接近 1，控件尺寸大变时相反。
pub(crate) const RECT_CENTER_TOLERANCE_PX: i64 = 8;
pub(crate) const RECT_OVERLAP_MIN: f32 = 0.5;

/// 快照矩形与实时矩形是否指向同一个元素（纯函数，便于单测标定阈值）。
/// 任一边矩形为空都无法比较，直接判否——调用方会退回 locate 兜底。
pub(crate) fn rect_matches(snapshot: &Rect, fresh: &Rect) -> bool {
    if snapshot.is_empty() || fresh.is_empty() {
        return false;
    }
    let (sx, sy) = snapshot.center();
    let (fx, fy) = fresh.center();
    let dx = (sx - fx) as i64;
    let dy = (sy - fy) as i64;
    if dx * dx + dy * dy <= RECT_CENTER_TOLERANCE_PX * RECT_CENTER_TOLERANCE_PX {
        return true;
    }
    overlap_ratio(snapshot, fresh) > RECT_OVERLAP_MIN
}

/// 身份判定（纯函数）：角色 + automation_id/名字，快路径可选加矩形校验。
///
/// `fresh_rect=None` 有两种含义：候选元素取不到矩形，或快照节点本身没有矩形。
/// 后者由调用方通过 `check_rect && !node.rect.is_empty()` 排除，因此这里只需
/// 在 check_rect 为真且快照有矩形时要求 fresh 存在且匹配。
pub(crate) fn identity_ok_for(
    candidate_role: &str,
    candidate_name: &str,
    candidate_auto: &str,
    node: &Node,
    fresh_rect: Option<&Rect>,
    check_rect: bool,
) -> bool {
    if candidate_role != node.role {
        return false;
    }
    let identity = if !node.automation_id.is_empty() {
        candidate_auto == node.automation_id
    } else {
        candidate_name == node.name
    };
    if !identity {
        return false;
    }
    if check_rect && !node.rect.is_empty() {
        return fresh_rect.is_some_and(|r| rect_matches(&node.rect, r));
    }
    true
}

/// RangeValue 数值转字符串：整数不带小数点，非整数保留最多 6 位。
/// 供 `value_matches` 回读比对，避免 1.0 / "1" 这种假不一致。
/// 扩展 Pattern 的 token 名（纯函数，便于单测与文档对齐）。
pub(crate) fn pattern_tokens(
    range: bool,
    selection: bool,
    realize: bool,
    grid: bool,
    grid_item: bool,
) -> Vec<String> {
    let mut out = Vec::new();
    for (present, token) in [
        (range, "range"),
        (selection, "selection"),
        (realize, "realize"),
        (grid, "grid"),
        (grid_item, "griditem"),
    ] {
        if present {
            out.push(token.to_string());
        }
    }
    out
}

pub(crate) fn format_range_value(v: f64) -> String {
    if v.is_finite() && v.fract() == 0.0 {
        format!("{}", v as i64)
    } else {
        let s = format!("{v:.6}");
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

pub fn role_name(control_type: i32) -> &'static str {
    match control_type {
        50000 => "button",
        50001 => "calendar",
        50002 => "checkbox",
        50003 => "combobox",
        50004 => "edit",
        50005 => "link",
        50006 => "image",
        50007 => "listitem",
        50008 => "list",
        50009 => "menu",
        50010 => "menubar",
        50011 => "menuitem",
        50012 => "progressbar",
        50013 => "radio",
        50014 => "scrollbar",
        50015 => "slider",
        50016 => "spinner",
        50017 => "statusbar",
        50018 => "tab",
        50019 => "tabitem",
        50020 => "text",
        50021 => "toolbar",
        50022 => "tooltip",
        50023 => "tree",
        50024 => "treeitem",
        50025 => "custom",
        50026 => "group",
        50027 => "thumb",
        50028 => "datagrid",
        50029 => "dataitem",
        50030 => "document",
        50031 => "splitbutton",
        50032 => "window",
        50033 => "pane",
        50034 => "header",
        50035 => "headeritem",
        50036 => "table",
        50037 => "titlebar",
        50038 => "separator",
        50039 => "semanticzoom",
        50040 => "appbar",
        _ => "unknown",
    }
}

pub struct Uia {
    automation: IUIAutomation,
    cache: IUIAutomationCacheRequest,
}

pub struct WalkOptions {
    pub max_depth: usize,
    pub limit: usize,
    pub raw_view: bool,
}

impl Default for WalkOptions {
    fn default() -> Self {
        Self {
            max_depth: 16,
            limit: 1200,
            raw_view: false,
        }
    }
}

impl Uia {
    pub fn new() -> Result<Self> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(|e| {
                    DeskError::new("UIA_INIT", format!("初始化 UIA 失败：{e}"))
                        .with_suggestion("确认当前会话是可交互桌面（不是服务、锁屏或 Session 0）")
                })?;
            let cache = automation
                .CreateCacheRequest()
                .map_err(|e| DeskError::new("UIA_INIT", format!("创建缓存请求失败：{e}")))?;
            for id in [
                UIA_NamePropertyId,
                UIA_AutomationIdPropertyId,
                UIA_ClassNamePropertyId,
                UIA_ControlTypePropertyId,
                UIA_IsEnabledPropertyId,
                UIA_IsOffscreenPropertyId,
                UIA_BoundingRectanglePropertyId,
                UIA_HasKeyboardFocusPropertyId,
                UIA_ValueValuePropertyId,
                UIA_SelectionItemIsSelectedPropertyId,
                UIA_ToggleToggleStatePropertyId,
            ] {
                let _ = cache.AddProperty(id);
            }
            for id in [
                UIA_InvokePatternId,
                UIA_SelectionItemPatternId,
                UIA_TogglePatternId,
                UIA_ValuePatternId,
                UIA_ExpandCollapsePatternId,
                UIA_ScrollPatternId,
                UIA_ScrollItemPatternId,
                UIA_LegacyIAccessiblePatternId,
                UIA_RangeValuePatternId,
                UIA_SelectionPatternId,
                UIA_VirtualizedItemPatternId,
                UIA_GridPatternId,
                UIA_GridItemPatternId,
            ] {
                let _ = cache.AddPattern(id);
            }
            Ok(Self { automation, cache })
        }
    }

    pub fn walker(&self, raw: bool) -> Result<IUIAutomationTreeWalker> {
        let w = unsafe {
            if raw {
                self.automation.RawViewWalker()
            } else {
                self.automation.ControlViewWalker()
            }
        };
        w.map_err(|e| DeskError::new("UIA_FAILED", format!("取树遍历器失败：{e}")))
    }

    pub fn element_from_handle(&self, hwnd: HWND) -> Result<IUIAutomationElement> {
        unsafe {
            self.automation
                .ElementFromHandleBuildCache(hwnd, &self.cache)
        }
        .map_err(|e| DeskError::new("UIA_FAILED", format!("读取窗口 UIA 根节点失败：{e}")))
    }

    /// 整棵树的扁平快照，ref 形如 `@<sid>:eN`。
    pub fn snapshot(&self, hwnd: HWND, sid: &str, opts: &WalkOptions) -> Result<Vec<Node>> {
        let root = self.element_from_handle(hwnd)?;
        let walker = self.walker(opts.raw_view)?;
        let mut out = Vec::new();
        let mut path = Vec::new();
        self.walk(&walker, &root, 0, &mut path, sid, opts, &mut out);
        Ok(out)
    }

    // 遍历要同时带 walker、路径、sid、选项和输出，参数多是刻意的。
    #[allow(clippy::too_many_arguments)]
    fn walk(
        &self,
        walker: &IUIAutomationTreeWalker,
        parent: &IUIAutomationElement,
        depth: usize,
        path: &mut Vec<u32>,
        sid: &str,
        opts: &WalkOptions,
        out: &mut Vec<Node>,
    ) -> usize {
        if depth >= opts.max_depth || out.len() >= opts.limit {
            return 0;
        }
        let mut seen = 0usize;
        let mut child = unsafe { walker.GetFirstChildElementBuildCache(parent, &self.cache) };
        while let Ok(el) = child {
            if out.len() >= opts.limit {
                break;
            }
            let index = seen as u32;
            seen += 1;
            path.push(index);
            let node = self.describe(&el, depth + 1, path.clone(), out.len(), sid);
            let slot = out.len();
            out.push(node);
            let kids = self.walk(walker, &el, depth + 1, path, sid, opts, out);
            if let Some(n) = out.get_mut(slot) {
                n.children = kids;
            }
            path.pop();
            child = unsafe { walker.GetNextSiblingElementBuildCache(&el, &self.cache) };
        }
        seen
    }

    fn describe(
        &self,
        el: &IUIAutomationElement,
        depth: usize,
        path: Vec<u32>,
        seq: usize,
        sid: &str,
    ) -> Node {
        let control_type = unsafe { el.CachedControlType() }.map(|t| t.0).unwrap_or(0);
        let name = unsafe { el.CachedName() }
            .map(|b| b.to_string())
            .unwrap_or_default();
        let automation_id = unsafe { el.CachedAutomationId() }
            .map(|b| b.to_string())
            .unwrap_or_default();
        let class_name = unsafe { el.CachedClassName() }
            .map(|b| b.to_string())
            .unwrap_or_default();
        let rect = unsafe { el.CachedBoundingRectangle() }
            .map(rect_from)
            .unwrap_or(Rect {
                x: 0,
                y: 0,
                width: 0,
                height: 0,
            });
        let enabled = unsafe { el.CachedIsEnabled() }
            .map(|b| b.as_bool())
            .unwrap_or(true);
        let offscreen = unsafe { el.CachedIsOffscreen() }
            .map(|b| b.as_bool())
            .unwrap_or(false);
        let focused = unsafe { el.CachedHasKeyboardFocus() }
            .map(|b| b.as_bool())
            .unwrap_or(false);

        let (actions, value, checked, selected) = self.patterns(el);
        Node {
            ref_id: format!("@{sid}:e{}", seq + 1),
            role: role_name(control_type).to_string(),
            name,
            automation_id,
            class_name,
            rect,
            actions,
            value,
            checked,
            selected,
            enabled,
            offscreen,
            focused,
            depth,
            path,
            children: 0,
        }
    }

    fn patterns(
        &self,
        el: &IUIAutomationElement,
    ) -> (Vec<String>, Option<String>, Option<bool>, Option<bool>) {
        let mut out = Vec::new();
        let mut value = None;
        let mut checked = None;
        let mut selected = None;
        unsafe {
            if el
                .GetCachedPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                .is_ok()
            {
                out.push("click".to_string());
            }
            if let Ok(p) = el
                .GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
            {
                out.push("select".to_string());
                selected = el
                    .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                        UIA_SelectionItemPatternId,
                    )
                    .ok()
                    .and_then(|live| live.CurrentIsSelected().ok())
                    .map(|b| b.as_bool());
                let _ = &p;
            }
            if let Ok(p) = el.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
            {
                out.push("toggle".to_string());
                checked = el
                    .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                    .ok()
                    .and_then(|live| live.CurrentToggleState().ok())
                    .map(|s| s.0 == 1);
                let _ = &p;
            }
            if el
                .GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .is_ok()
            {
                out.push("set".to_string());
                // 值也读实时：切页后缓存值会变成空的。
                value = el
                    .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                    .ok()
                    .and_then(|live| live.CurrentValue().ok())
                    .map(|b| b.to_string());
            }
            if el
                .GetCachedPatternAs::<IUIAutomationExpandCollapsePattern>(
                    UIA_ExpandCollapsePatternId,
                )
                .is_ok()
            {
                out.push("expand".to_string());
            }
            if el
                .GetCachedPatternAs::<IUIAutomationScrollPattern>(UIA_ScrollPatternId)
                .is_ok()
            {
                out.push("scroll".to_string());
            }
            if el
                .GetCachedPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId)
                .is_ok()
            {
                out.push("scrollitem".to_string());
            }
            if el
                .GetCachedPatternAs::<IUIAutomationLegacyIAccessiblePattern>(
                    UIA_LegacyIAccessiblePatternId,
                )
                .is_ok()
            {
                out.push("legacy".to_string());
            }
            // 扩展模式：只登记 token，读操作走 Current* 实时接口（缓存值会过期）。
            out.extend(pattern_tokens(
                el.GetCachedPatternAs::<IUIAutomationRangeValuePattern>(UIA_RangeValuePatternId)
                    .is_ok(),
                el.GetCachedPatternAs::<IUIAutomationSelectionPattern>(UIA_SelectionPatternId)
                    .is_ok(),
                el.GetCachedPatternAs::<IUIAutomationVirtualizedItemPattern>(
                    UIA_VirtualizedItemPatternId,
                )
                .is_ok(),
                el.GetCachedPatternAs::<IUIAutomationGridPattern>(UIA_GridPatternId)
                    .is_ok(),
                el.GetCachedPatternAs::<IUIAutomationGridItemPattern>(UIA_GridItemPatternId)
                    .is_ok(),
            ));
        }
        (out, value, checked, selected)
    }

    /// 按快照路径取元素；身份对不上就返回 None（由调用方回退到 locate）。
    pub fn element_at_path_cached(
        &self,
        hwnd: HWND,
        node: &Node,
        raw_view: bool,
    ) -> Option<IUIAutomationElement> {
        let root = self.element_from_handle(hwnd).ok()?;
        let walker = self.walker(raw_view).ok()?;
        let mut cur = root;
        for step in &node.path {
            let mut child = unsafe { walker.GetFirstChildElement(&cur) }.ok()?;
            let mut i = 0u32;
            while i < *step {
                child = unsafe { walker.GetNextSiblingElement(&child) }.ok()?;
                i += 1;
            }
            cur = child;
        }
        if self.identity_ok(&cur, node, true) {
            Some(cur)
        } else {
            None
        }
    }

    /// check_rect=true 只用于快路径：矩形对不上就拒绝，交给 locate 重新定位。
    /// check_rect=false 用于 locate 的 collect，保持原有身份匹配不变。
    fn identity_ok(&self, el: &IUIAutomationElement, node: &Node, check_rect: bool) -> bool {
        let role = self.role_of(el);
        // 只在需要的字段上做跨进程调用：collect 阶段不为每个元素多读一次矩形。
        let (name, auto) = if node.automation_id.is_empty() {
            (self.name_of(el), String::new())
        } else {
            (String::new(), self.automation_id_of(el))
        };
        let fresh = if check_rect && !node.rect.is_empty() {
            self.rect_of(el)
        } else {
            None
        };
        identity_ok_for(&role, &name, &auto, node, fresh.as_ref(), check_rect)
    }

    pub fn role_of(&self, el: &IUIAutomationElement) -> String {
        unsafe { el.CurrentControlType() }
            .map(|t| role_name(t.0).to_string())
            .unwrap_or_else(|_| "unknown".to_string())
    }

    pub fn name_of(&self, el: &IUIAutomationElement) -> String {
        unsafe { el.CurrentName() }
            .map(|b| b.to_string())
            .unwrap_or_default()
    }

    pub fn automation_id_of(&self, el: &IUIAutomationElement) -> String {
        unsafe { el.CurrentAutomationId() }
            .map(|b| b.to_string())
            .unwrap_or_default()
    }

    /// 元素当前的屏幕矩形（拿不到就 None）。
    pub fn rect_of(&self, el: &IUIAutomationElement) -> Option<crate::win::Rect> {
        unsafe { el.CurrentBoundingRectangle() }
            .ok()
            .map(rect_from)
            .filter(|r| !r.is_empty())
    }

    pub fn value_of(&self, el: &IUIAutomationElement) -> Option<String> {
        unsafe {
            if let Ok(p) = el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) {
                return p.CurrentValue().ok().map(|b| b.to_string());
            }
            // RangeValue（滑杆 / 数字框）没有 ValuePattern，数值就是它的 value。
            let p = el
                .GetCurrentPatternAs::<IUIAutomationRangeValuePattern>(UIA_RangeValuePatternId)
                .ok()?;
            p.CurrentValue().ok().map(format_range_value)
        }
    }

    /// RangeValue 的 (当前值, 最小, 最大, 只读)。
    pub fn range_info(&self, el: &IUIAutomationElement) -> Option<(f64, f64, f64, bool)> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationRangeValuePattern>(UIA_RangeValuePatternId)
                .ok()?;
            Some((
                p.CurrentValue().ok()?,
                p.CurrentMinimum().ok()?,
                p.CurrentMaximum().ok()?,
                p.CurrentIsReadOnly().ok()?.as_bool(),
            ))
        }
    }

    pub fn set_range(&self, el: &IUIAutomationElement, value: f64) -> Result<()> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationRangeValuePattern>(UIA_RangeValuePatternId)
                .map_err(|e| DeskError::new("NO_PATTERN", format!("该元素不支持 range：{e}")))?;
            if p.CurrentIsReadOnly().map(|b| b.as_bool()).unwrap_or(false) {
                return Err(DeskError::new(
                    "NO_PATTERN",
                    "该 range 元素只读，无法设置数值",
                ));
            }
            p.SetValue(value)
                .map_err(|e| DeskError::new("ACTION_FAILED", format!("SetValue(range) 失败：{e}")))
        }
    }

    /// Selection 容器：(可多选, 必须选中, 当前选中数)。
    pub fn selection_info(&self, el: &IUIAutomationElement) -> Option<(bool, bool, usize)> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationSelectionPattern>(UIA_SelectionPatternId)
                .ok()?;
            let count = p.GetCurrentSelection().ok()?.Length().ok()?;
            Some((
                p.CurrentCanSelectMultiple().ok()?.as_bool(),
                p.CurrentIsSelectionRequired().ok()?.as_bool(),
                count.max(0) as usize,
            ))
        }
    }

    /// 把虚拟化列表项实体化（配合 scrollitem）。
    pub fn realize(&self, el: &IUIAutomationElement) -> Result<()> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationVirtualizedItemPattern>(
                    UIA_VirtualizedItemPatternId,
                )
                .map_err(|e| DeskError::new("NO_PATTERN", format!("该元素不支持 realize：{e}")))?;
            p.Realize()
                .map_err(|e| DeskError::new("ACTION_FAILED", format!("Realize 失败：{e}")))
        }
    }

    /// Grid 容器：(行数, 列数)。
    pub fn grid_info(&self, el: &IUIAutomationElement) -> Option<(i32, i32)> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationGridPattern>(UIA_GridPatternId)
                .ok()?;
            Some((p.CurrentRowCount().ok()?, p.CurrentColumnCount().ok()?))
        }
    }

    /// GridItem 单元格：(行, 列)。
    pub fn grid_item_info(&self, el: &IUIAutomationElement) -> Option<(i32, i32)> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationGridItemPattern>(UIA_GridItemPatternId)
                .ok()?;
            Some((p.CurrentRow().ok()?, p.CurrentColumn().ok()?))
        }
    }

    /// 界面变了以后按 (角色, automation_id/名字, 矩形重叠) 重新定位，要求唯一。
    pub fn locate(&self, hwnd: HWND, node: &Node, raw_view: bool) -> Result<IUIAutomationElement> {
        let root = self.element_from_handle(hwnd)?;
        let walker = self.walker(raw_view)?;
        let mut hits: Vec<(IUIAutomationElement, Rect)> = Vec::new();
        self.collect(&walker, &root, node, &mut hits, 0);
        match hits.len() {
            1 => Ok(hits.remove(0).0),
            0 => Err(DeskError::new(
                "STALE_REF",
                format!("界面已变化，找不到 {} 这个元素了", node.label()),
            )
            .with_suggestion("重新 `desk snap` 再操作")),
            _ => {
                let near: Vec<_> = hits
                    .iter()
                    .filter(|(_, r)| overlap_ratio(r, &node.rect) > 0.3)
                    .collect();
                if near.len() == 1 {
                    Ok(near[0].0.clone())
                } else {
                    Err(DeskError::new(
                        "AMBIGUOUS_TARGET",
                        format!(
                            "窗口里有 {} 个同名元素，无法确定是哪一个（{}）",
                            hits.len(),
                            node.label()
                        ),
                    )
                    .with_suggestion("重新 `desk snap`，用新的 ref 精确指定"))
                }
            }
        }
    }

    fn collect(
        &self,
        walker: &IUIAutomationTreeWalker,
        parent: &IUIAutomationElement,
        want: &Node,
        out: &mut Vec<(IUIAutomationElement, Rect)>,
        depth: usize,
    ) {
        if depth > 32 || out.len() > 8 {
            return;
        }
        let mut child = unsafe { walker.GetFirstChildElement(parent) };
        while let Ok(el) = child {
            if self.identity_ok(&el, want, false) {
                let rect = unsafe { el.CurrentBoundingRectangle() }
                    .map(rect_from)
                    .unwrap_or(Rect {
                        x: 0,
                        y: 0,
                        width: 0,
                        height: 0,
                    });
                out.push((el.clone(), rect));
            }
            self.collect(walker, &el, want, out, depth + 1);
            child = unsafe { walker.GetNextSiblingElement(&el) };
        }
    }

    /// 元素当前是否被选中（列表项、页签、单选）。拿不到就返回 None。
    pub fn is_selected(&self, el: &IUIAutomationElement) -> Option<bool> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                    UIA_SelectionItemPatternId,
                )
                .ok()?;
            p.CurrentIsSelected().ok().map(|b| b.as_bool())
        }
    }

    /// 元素当前是否被切换（勾选框）。拿不到就返回 None。
    pub fn is_toggled(&self, el: &IUIAutomationElement) -> Option<bool> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                .ok()?;
            p.CurrentToggleState().ok().map(|s| s.0 == 1)
        }
    }

    pub fn invoke(&self, el: &IUIAutomationElement) -> Result<()> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
                .map_err(|e| DeskError::new("NO_PATTERN", format!("该元素不支持 click：{e}")))?;
            p.Invoke()
                .map_err(|e| DeskError::new("ACTION_FAILED", format!("Invoke 失败：{e}")))
        }
    }

    pub fn select(&self, el: &IUIAutomationElement) -> Result<()> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(
                    UIA_SelectionItemPatternId,
                )
                .map_err(|e| DeskError::new("NO_PATTERN", format!("该元素不支持 select：{e}")))?;
            p.Select()
                .map_err(|e| DeskError::new("ACTION_FAILED", format!("Select 失败：{e}")))
        }
    }

    pub fn toggle(&self, el: &IUIAutomationElement) -> Result<()> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId)
                .map_err(|e| DeskError::new("NO_PATTERN", format!("该元素不支持 toggle：{e}")))?;
            p.Toggle()
                .map_err(|e| DeskError::new("ACTION_FAILED", format!("Toggle 失败：{e}")))
        }
    }

    pub fn set_value(&self, el: &IUIAutomationElement, value: &str) -> Result<()> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                .map_err(|e| DeskError::new("NO_PATTERN", format!("该元素不支持 set：{e}")))?;
            p.SetValue(&windows::core::BSTR::from(value))
                .map_err(|e| DeskError::new("ACTION_FAILED", format!("SetValue 失败：{e}")))
        }
    }

    /// 适合接收键盘输入的子控件：优先可聚焦的 edit/document，
    /// 找不到就返回 None（由调用方退回顶层窗口）。
    pub fn typing_target(&self, hwnd: HWND) -> Option<HWND> {
        let root = self.element_from_handle(hwnd).ok()?;
        let walker = self.walker(false).ok()?;
        let mut best: Option<HWND> = None;
        self.find_typing(&walker, &root, 0, &mut best);
        best
    }

    fn find_typing(
        &self,
        walker: &IUIAutomationTreeWalker,
        el: &IUIAutomationElement,
        depth: usize,
        best: &mut Option<HWND>,
    ) {
        if depth > 24 || best.is_some() {
            return;
        }
        let role = self.role_of(el);
        let focusable = unsafe { el.CurrentIsKeyboardFocusable() }
            .map(|b| b.as_bool())
            .unwrap_or(false);
        if focusable
            && (role == "edit" || role == "document")
            && let Ok(h) = unsafe { el.CurrentNativeWindowHandle() }
            && !h.0.is_null()
        {
            *best = Some(h);
            return;
        }
        let mut child = unsafe { walker.GetFirstChildElement(el) };
        while let Ok(c) = child {
            self.find_typing(walker, &c, depth + 1, best);
            if best.is_some() {
                return;
            }
            child = unsafe { walker.GetNextSiblingElement(&c) };
        }
    }

    pub fn scroll_into_view(&self, el: &IUIAutomationElement) -> Result<()> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId)
                .map_err(|e| DeskError::new("NO_PATTERN", format!("该元素不支持滚入视野：{e}")))?;
            p.ScrollIntoView()
                .map_err(|e| DeskError::new("ACTION_FAILED", format!("滚入视野失败：{e}")))
        }
    }

    pub fn expand(&self, el: &IUIAutomationElement, open: bool) -> Result<()> {
        unsafe {
            let p = el
                .GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(
                    UIA_ExpandCollapsePatternId,
                )
                .map_err(|e| DeskError::new("NO_PATTERN", format!("该元素不支持展开/折叠：{e}")))?;
            let r = if open { p.Expand() } else { p.Collapse() };
            r.map_err(|e| DeskError::new("ACTION_FAILED", format!("展开/折叠失败：{e}")))
        }
    }
}

// ---- UIA 事件订阅（watch --uia）----

/// 结构变化事件的 kind，纯映射便于单测。
pub(crate) fn structure_change_kind(code: i32) -> &'static str {
    match code {
        0 => "child-added",
        1 => "child-removed",
        2 => "children-invalidated",
        3 => "children-bulk-added",
        4 => "children-bulk-removed",
        5 => "children-reordered",
        _ => "structure-changed",
    }
}

#[implement(IUIAutomationStructureChangedEventHandler)]
struct StructureSink {
    tx: std::sync::Mutex<std::sync::mpsc::Sender<serde_json::Value>>,
}

impl IUIAutomationStructureChangedEventHandler_Impl for StructureSink_Impl {
    fn HandleStructureChangedEvent(
        &self,
        sender: windows::core::Ref<'_, IUIAutomationElement>,
        changetype: StructureChangeType,
        _runtimeid: *const windows::Win32::System::Com::SAFEARRAY,
    ) -> windows::core::Result<()> {
        let name = sender
            .as_ref()
            .and_then(|el| unsafe { el.CurrentName() }.ok())
            .map(|b| b.to_string())
            .unwrap_or_default();
        let event = serde_json::json!({
            "kind": structure_change_kind(changetype.0),
            "name": name,
            "t_ms": std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0),
        });
        let _ = self.tx.lock().map(|g| g.send(event));
        Ok(())
    }
}

/// 订阅目标窗口子树的 UIA 结构变化事件，收集 duration 内的事件。
/// COM 事件回调发生在 UIA 自己的线程，主线程只做 recv_timeout 等待，不在 MTA 里跑消息泵。
pub fn watch_uia_events(
    hwnd: HWND,
    duration: std::time::Duration,
) -> Result<Vec<serde_json::Value>> {
    // UIA 事件路径不经 Uia::new()，必须自己初始化 COM（MTA：回调在 UIA 线程，
    // 主线程只 recv_timeout 不泵消息泵，STA 会让事件永远不触发）。
    unsafe {
        windows::Win32::System::Com::CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(|e| DeskError::new("UIA_INIT", format!("初始化 COM 失败：{e}")))?;
    }
    let result = watch_uia_events_inner(hwnd, duration);
    unsafe { windows::Win32::System::Com::CoUninitialize() };
    result
}

fn watch_uia_events_inner(
    hwnd: HWND,
    duration: std::time::Duration,
) -> Result<Vec<serde_json::Value>> {
    let automation = unsafe {
        windows::Win32::System::Com::CoCreateInstance::<_, IUIAutomation>(
            &windows::Win32::UI::Accessibility::CUIAutomation,
            None,
            windows::Win32::System::Com::CLSCTX_INPROC_SERVER,
        )
    }
    .map_err(|e| DeskError::new("UIA_INIT", format!("初始化 UIA 事件失败：{e}")))?;
    let root = unsafe { automation.ElementFromHandle(hwnd) }
        .map_err(|e| DeskError::new("UIA_FAILED", format!("读取窗口 UIA 根节点失败：{e}")))?;
    let (tx, rx) = std::sync::mpsc::channel::<serde_json::Value>();
    let sink: windows::core::ComObject<StructureSink> =
        windows::core::ComObject::new(StructureSink {
            tx: std::sync::Mutex::new(tx),
        });
    let handler: IUIAutomationStructureChangedEventHandler = sink
        .cast()
        .map_err(|e| DeskError::new("UIA_FAILED", format!("转换 UIA 事件处理器失败：{e}")))?;
    unsafe { automation.AddStructureChangedEventHandler(&root, TreeScope_Subtree, None, &handler) }
        .map_err(|e| DeskError::new("UIA_FAILED", format!("注册 UIA 事件失败：{e}")))?;

    let started_epoch = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let deadline = std::time::Instant::now() + duration;
    let mut events = Vec::new();
    loop {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() {
            break;
        }
        match rx.recv_timeout(left) {
            Ok(ev) => events.push(ev),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    unsafe {
        let _ = automation.RemoveStructureChangedEventHandler(&root, &handler);
    }
    // 回调里的 t_ms 是绝对 epoch；改成相对采样开始，和标准 watch 的 t_ms 语义一致。
    for ev in &mut events {
        if let Some(abs) = ev.get("t_ms").and_then(|v| v.as_u64()) {
            ev["t_ms"] = serde_json::json!(abs.saturating_sub(started_epoch));
        }
    }
    Ok(events)
}
