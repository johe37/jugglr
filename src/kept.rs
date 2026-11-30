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
    let mut list = list();
    let new: Vec<&(String, String)> = live.iter().filter(|(n, _)| !list.iter().any(|k| k.name == *n)).collect();
    if new.is_empty() {
        return list;
    }
    // Checked again just before the write, so a workspace closed meanwhile is not brought back.
    let sessions = crate::tmux::list_sessions();
    let before = list.len();
    list.extend(new.into_iter().filter(|(n, _)| sessions.contains(n)).map(|(name, path)| Kept { name: name.clone(), path: path.clone() }));
    if list.len() != before {
        write(&file(), &list);
    }
    list
}

pub fn forget(name: &str) {
    let mut list = list();
    let before = list.len();
    list.retain(|k| k.name != name);
    if list.len() != before {
        write(&file(), &list);
    }
}

pub fn rename(from: &str, to: &str) {
    let mut list = list();
    if let Some(k) = list.iter_mut().find(|k| k.name == from) {
        k.name = to.to_string();
        write(&file(), &list);
    }
}
