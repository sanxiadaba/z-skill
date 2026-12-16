//! 快照存储：`~/.dsh/desk/snapshots/<sid>.json`。
//!
//! 每次 snap 落一个文件；ref 里带 sid，所以旧 ref 不会串到新快照。
//!
//! 安全约束（这几个都不是可选的）：
//! - sid 必须是 `s` + 小写字母数字，挡掉 `@..\..\x:e1` 这类路径穿越和 UNC；
//! - 读取时 `canonicalize` 一次，确认仍在快照目录内；
//! - 文件大小设上限，junction 指向超大文件也读不爆内存；
//! - 写入走"临时文件 + rename"，避免读到半截文件；
//! - 清理只删本工具自己的 `s*.json`。

use crate::error::{DeskError, Result};
use crate::uia::Node;
use crate::win::Rect;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const MAX_SNAPSHOT_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
pub struct SnapshotFile {
    pub id: String,
    pub window_id: String,
    pub title: String,
    pub created_ms: u64,
    pub nodes: Vec<Node>,
    /// 生成这棵树时用的是 RawView 还是 ControlView。解析 ref 必须用同一种。
    #[serde(default)]
    pub raw_view: bool,
    /// 生成快照时的遍历上限；动作后 diff 必须用同一组上限，否则会把"没截到"误报成"消失了"。
    #[serde(default = "default_limit")]
    pub limit: usize,
    #[serde(default = "default_depth")]
    pub depth: usize,
    /// 快照时的窗口矩形。快路径校验元素矩形前用它把快照矩形按窗口位移平移，
    /// 区分"窗口整体移动"和"窗口内元素换位"。旧快照没有该字段，按空矩形处理
    /// （退化为绝对坐标比较，不改变既有行为）。
    #[serde(default = "default_window_rect")]
    pub window_rect: Rect,
}

fn default_window_rect() -> Rect {
    Rect {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
    }
}

fn default_limit() -> usize {
    300
}
fn default_depth() -> usize {
    16
}

impl SnapshotFile {
    pub fn find(&self, ref_id: &str) -> Option<&Node> {
        self.nodes.iter().find(|n| n.ref_id == ref_id)
    }
}

pub fn snapshots_dir() -> PathBuf {
    crate::state_dir().join("snapshots")
}

/// sid 只允许 `s` + 1~24 位小写字母数字。
pub fn is_valid_sid(sid: &str) -> bool {
    sid.len() >= 2
        && sid.len() <= 25
        && sid.starts_with('s')
        && sid[1..]
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

pub fn new_id() -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};
    static SEQ: AtomicU32 = AtomicU32::new(0);

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    // 同一进程内靠 seq 保证唯一；跨进程靠 nanos^pid 的低位 tail 区分。
    let mix =
        (now.subsec_nanos() as u64) ^ ((std::process::id() as u64) << 8) ^ ((seq as u64) << 1);
    let mut n = now.as_millis() as u64;
    let mut s = String::new();
    while n > 0 {
        let d = (n % 36) as u8;
        s.push(if d < 10 {
            (b'0' + d) as char
        } else {
            (b'a' + d - 10) as char
        });
        n /= 36;
    }
    let mut tail = String::new();
    let mut m = mix;
    for _ in 0..5 {
        let d = (m % 36) as u8;
        tail.push(if d < 10 {
            (b'0' + d) as char
        } else {
            (b'a' + d - 10) as char
        });
        m /= 36;
    }
    format!("s{}{}{:x}", s.chars().rev().collect::<String>(), tail, seq)
}

/// 跨进程互斥：多个 agent / desk 进程可能同时 snap。用 create_new 抢一个锁文件，
/// 超时或残留锁（>30s）就清理重试，保证同一时刻只有一个进程在做 save+prune。
pub(crate) struct StoreLock(std::path::PathBuf);

impl Drop for StoreLock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[cfg(test)]
pub fn acquire_store_lock_for_test() -> StoreLock {
    acquire_store_lock().expect("测试环境应能获取快照锁")
}

fn acquire_store_lock() -> Result<StoreLock> {
    let dir = snapshots_dir();
    std::fs::create_dir_all(&dir)
        .map_err(|e| DeskError::new("STORE_FAILED", format!("创建快照目录失败：{e}")))?;
    let path = dir.join(".store.lock");
    for _ in 0..50 {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut f) => {
                // 锁文件写持有者 PID：陈旧判断看进程是否真死了，而不是只看年龄
                // （持有者被挂起 30s 仍活着，不能误删它的锁导致双持有者）。
                use std::io::Write;
                let _ = f.write_all(std::process::id().to_string().as_bytes());
                let _ = f.flush();
                return Ok(StoreLock(path));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                let owner = std::fs::read_to_string(&path)
                    .ok()
                    .and_then(|s| s.trim().parse::<u32>().ok());
                let owner_dead = owner
                    .map(|pid| !crate::win::process_alive(pid))
                    .unwrap_or(false);
                let old = std::fs::metadata(&path)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|d| d > std::time::Duration::from_secs(30));
                // 只有"持有进程已死"或"PID 读不出且锁很旧"才算陈旧可清。
                if owner_dead || (owner.is_none() && old) {
                    let _ = std::fs::remove_file(&path);
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Err(e) => {
                return Err(DeskError::new(
                    "STORE_FAILED",
                    format!("获取快照锁失败：{e}"),
                ));
            }
        }
    }
    Err(DeskError::new(
        "STORE_FAILED",
        "快照目录被其它进程占用超过 1 秒，请稍后重试",
    ))
}

pub fn save(snap: &SnapshotFile) -> Result<PathBuf> {
    let dir = snapshots_dir();
    let _lock = acquire_store_lock()?;
    let path = dir.join(format!("{}.json", snap.id));
    let text = serde_json::to_string(snap)
        .map_err(|e| DeskError::new("STORE_FAILED", format!("序列化快照失败：{e}")))?;
    // 临时文件 + rename：别的进程不会读到半截 JSON。
    let tmp = dir.join(format!("{}.json.tmp", snap.id));
    std::fs::write(&tmp, text)
        .map_err(|e| DeskError::new("STORE_FAILED", format!("写快照失败：{e}")))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        DeskError::new("STORE_FAILED", format!("提交快照失败：{e}"))
    })?;
    prune(30);
    Ok(path)
}

pub fn load(sid: &str) -> Result<SnapshotFile> {
    if !is_valid_sid(sid) {
        return Err(DeskError::new("BAD_REF", format!("快照 id 不合法：{sid}"))
            .with_suggestion("ref 必须来自 `desk snap` 的输出"));
    }
    let dir = snapshots_dir();
    let path = dir.join(format!("{sid}.json"));
    ensure_inside(&dir, &path)?;
    if let Ok(meta) = std::fs::metadata(&path)
        && meta.len() > MAX_SNAPSHOT_BYTES
    {
        return Err(DeskError::new(
            "STORE_FAILED",
            format!("快照文件过大（{} 字节），拒绝读取", meta.len()),
        ));
    }
    let text = std::fs::read_to_string(&path).map_err(|_| {
        DeskError::new("SNAPSHOT_NOT_FOUND", format!("快照不存在：{sid}"))
            .with_suggestion("重新运行 `desk snap`；快照只保留最近 30 份")
    })?;
    serde_json::from_str(&text)
        .map_err(|e| DeskError::new("STORE_FAILED", format!("快照损坏：{e}")))
}

/// 找某个窗口最近一次落盘的快照（observe-diff 用同一组遍历上限）。
pub fn latest_for_window(window_id: &str) -> Option<SnapshotFile> {
    let dir = snapshots_dir();
    let mut best: Option<(std::time::SystemTime, SnapshotFile)> = None;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let Some(sid) = name.strip_suffix(".json") else {
            continue;
        };
        if !is_valid_sid(sid) {
            continue;
        }
        let meta = entry.metadata().ok()?;
        if meta.len() > MAX_SNAPSHOT_BYTES {
            continue;
        }
        let modified = meta.modified().ok()?;
        let Ok(text) = std::fs::read_to_string(entry.path()) else {
            continue;
        };
        let Ok(snap) = serde_json::from_str::<SnapshotFile>(&text) else {
            continue;
        };
        if snap.window_id != window_id {
            continue;
        }
        if best.as_ref().map(|(t, _)| modified > *t).unwrap_or(true) {
            best = Some((modified, snap));
        }
    }
    best.map(|(_, snap)| snap)
}

/// 解析后必须仍落在快照目录内：挡住 `..\..\x`、junction 重定向与 UNC。
fn ensure_inside(dir: &Path, path: &Path) -> Result<()> {
    let Ok(dir_canon) = std::fs::canonicalize(dir) else {
        return Ok(());
    };
    let Ok(file_canon) = std::fs::canonicalize(path) else {
        return Ok(());
    };
    if !file_canon.starts_with(&dir_canon) {
        return Err(DeskError::new(
            "STORE_FAILED",
            "快照路径越出了快照目录，已拒绝读取",
        ));
    }
    Ok(())
}

fn prune(keep: usize) {
    let Ok(entries) = std::fs::read_dir(snapshots_dir()) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            // 只删自己的快照：s + 字母数字 + .json
            name.strip_suffix(".json")
                .map(is_valid_sid)
                .unwrap_or(false)
        })
        .filter_map(|e| {
            let t = e.metadata().ok()?.modified().ok()?;
            Some((t, e.path()))
        })
        .collect();
    if files.len() <= keep {
        return;
    }
    files.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
    for (_, p) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(p);
    }
}
