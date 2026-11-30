//! Workspaces stay listed after their last window closes, until they are closed on purpose.
//! tmux drops a session with its last window, so the names and paths are kept here.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Kept {
    pub name: String,
    pub path: String,
}

fn file() -> PathBuf {
    crate::config::state_dir().join("workspaces.json")
}

fn read(path: &Path) -> Vec<Kept> {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write(path: &Path, list: &[Kept]) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    if let Ok(bytes) = serde_json::to_vec_pretty(list)
        && std::fs::write(&tmp, bytes).is_ok()
    {
        let _ = std::fs::rename(&tmp, path);
    }
}

pub fn list() -> Vec<Kept> {
    read(&file())
}

pub fn path_of(name: &str) -> Option<String> {
    list().into_iter().find(|k| k.name == name).map(|k| k.path)
}

/// Add the live workspaces that are not kept yet. Returns the full list.
pub fn remember(live: &[(String, String)]) -> Vec<Kept> {
    let list = list();
    if live.iter().all(|(n, _)| list.iter().any(|k| k.name == *n)) {
        return list;
    }
    let _lock = crate::hooks::lock(&file());
    // Both checked again under the lock, so a workspace closed or forgotten meanwhile is not brought back.
    let sessions = crate::tmux::list_sessions();
    let mut list = self::list();
    let before = list.len();
    for (name, path) in live {
        if sessions.contains(name) && !list.iter().any(|k| k.name == *name) {
            list.push(Kept { name: name.clone(), path: path.clone() });
        }
    }
    if list.len() != before {
        write(&file(), &list);
    }
    list
}

pub fn forget(name: &str) {
    let _lock = crate::hooks::lock(&file());
    let mut list = list();
    let before = list.len();
    list.retain(|k| k.name != name);
    if list.len() != before {
        write(&file(), &list);
    }
}

pub fn rename(from: &str, to: &str) {
    let _lock = crate::hooks::lock(&file());
    let mut list = list();
    if let Some(k) = list.iter_mut().find(|k| k.name == from) {
        k.name = to.to_string();
        write(&file(), &list);
    }
}
