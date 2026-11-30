//! One-time move from the old name, claude-hub, to jugglr.
//!
//! Each old path becomes a symlink to the new one, so a running claude-hub engine, its agents
//! (whose $TMUX names the old socket), old hooks and git worktrees under the cache keep working.

use std::path::{Path, PathBuf};

use crate::config::{cache_dir, config_dir, state_dir};

const OLD: &str = "claude-hub";

pub fn run() {
    for new in [state_dir(), cache_dir(), config_dir()] {
        if let Some(parent) = new.parent() {
            move_and_link(&parent.join(OLD), &new);
        }
    }
    let socket = PathBuf::from(crate::tmux::socket_path());
    if let Some(dir) = socket.parent() {
        move_and_link(&dir.join(OLD), &dir.join(crate::tmux::SOCKET_NAME));
    }
    remove_old_events(&state_dir());
}

/// Hook events used to sit directly in the state directory, as <session id>.json; they are under events/ now.
fn remove_old_events(dir: &Path) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for path in rd.flatten().map(|e| e.path()) {
        let old = path.extension().is_some_and(|e| e == "json") && path.file_stem().and_then(|s| s.to_str()).is_some_and(is_uuid);
        if old && path.is_file() {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn is_uuid(s: &str) -> bool {
    let groups: Vec<&str> = s.split('-').collect();
    groups.iter().map(|g| g.len()).eq([8, 4, 4, 4, 12]) && groups.iter().all(|g| g.chars().all(|c| c.is_ascii_hexdigit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_only_uuid_named_events_in_the_root() {
        let dir = std::env::temp_dir().join(format!("jugglr-migrate-{}", std::process::id()));
        let id = "06929186-d24f-4c32-922e-02ea10919f10.json";
        std::fs::create_dir_all(dir.join("events")).unwrap();
        for f in [id, "closed.json", "06929186.json"] {
            std::fs::write(dir.join(f), "{}").unwrap();
        }
        std::fs::write(dir.join("events").join(id), "{}").unwrap();
        remove_old_events(&dir);
        assert!(!dir.join(id).exists());
        assert!(dir.join("closed.json").exists() && dir.join("06929186.json").exists() && dir.join("events").join(id).exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}

fn move_and_link(old: &Path, new: &Path) {
    let Ok(meta) = std::fs::symlink_metadata(old) else { return };
    if meta.file_type().is_symlink() || std::fs::symlink_metadata(new).is_ok() {
        return;
    }
    if std::fs::rename(old, new).is_ok() {
        let _ = std::os::unix::fs::symlink(new, old);
    }
}
