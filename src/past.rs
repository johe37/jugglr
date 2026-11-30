//! Earlier Claude sessions in a directory, read from the transcripts Claude Code keeps.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::UNIX_EPOCH;

use serde_json::Value;

use crate::transcript::{flatten, prompt_text};

const LIMIT: usize = 200;
const TEXT: usize = 300;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Past {
    pub id: String,
    pub file: String,
    pub cwd: String,
    pub title: Option<String>,
    pub first_prompt: Option<String>,
    pub last_prompt: Option<String>,
    pub branch: Option<String>,
    pub model: Option<String>,
    pub turns: u32,
    /// The first record's time, as written in the transcript.
    pub started: Option<String>,
    /// Seconds since the epoch.
    pub modified: u64,
    pub size: u64,
}

type Key = (u64, u64);

static CACHE: LazyLock<Mutex<HashMap<PathBuf, (Key, Past)>>> = LazyLock::new(Mutex::default);

fn projects() -> PathBuf {
    crate::config::home().join(".claude/projects")
}

fn clip(s: String) -> String {
    if s.chars().count() <= TEXT { s } else { s.chars().take(TEXT).collect::<String>() + "…" }
}

/// Inside dir, or dir itself.
fn within(cwd: &str, dir: &str) -> bool {
    let dir = dir.trim_end_matches('/');
    cwd == dir || cwd.strip_prefix(dir).is_some_and(|rest| rest.starts_with('/'))
}

fn summarize(path: &Path) -> Option<Past> {
    let id = path.file_stem()?.to_str()?.to_string();
    let mut p = Past { id, file: path.display().to_string(), ..Past::default() };
    for line in BufReader::new(std::fs::File::open(path).ok()?).split(b'\n') {
        let Ok(line) = line else { break };
        let Ok(text) = std::str::from_utf8(&line) else { continue };
        // Replies and tool results are most of a transcript; parsing only what is needed keeps a first look fast.
        if text.contains(r#""type":"assistant""#) {
            if let Some(m) = model_in(text) {
                p.model = Some(m);
            }
            continue;
        }
        let wanted = text.contains(r#""type":"ai-title""#) || (text.contains(r#""type":"user""#) && !text.contains(r#""tool_use_id""#));
        if !wanted && p.started.is_some() {
            continue;
        }
        let Ok(r) = serde_json::from_str::<Value>(text) else { continue };
        if p.cwd.is_empty() {
            if let Some(cwd) = r["cwd"].as_str() {
                p.cwd = cwd.to_string();
            }
        }
        if let Some(b) = r["gitBranch"].as_str().filter(|b| !b.is_empty() && *b != "HEAD") {
            p.branch = Some(b.to_string());
        }
        if p.started.is_none() {
            p.started = r["timestamp"].as_str().map(String::from);
        }
        match r["type"].as_str() {
            Some("ai-title") => {
                if let Some(t) = r["aiTitle"].as_str().filter(|t| !t.is_empty()) {
                    p.title = Some(clip(flatten(t)));
                }
            }
            Some("user") => {
                if let Some(text) = prompt_text(&r) {
                    let text = clip(text);
                    p.first_prompt.get_or_insert_with(|| text.clone());
                    p.last_prompt = Some(text);
                    p.turns += 1;
                }
            }
            _ => {}
        }
    }
    Some(p)
}

/// The model of a reply, without parsing it. Errors and interrupts come from "<synthetic>".
fn model_in(line: &str) -> Option<String> {
    let rest = &line[line.find(r#""model":""#)? + 9..];
    let m = &rest[..rest.find('"')?];
    (!m.is_empty() && !m.starts_with('<')).then(|| m.to_string())
}

/// Cached on size and mtime: a transcript is only parsed again when it changed.
fn cached(path: &Path, key: Key) -> Option<Past> {
    if let Some((k, p)) = CACHE.lock().unwrap().get(path) {
        if *k == key {
            return Some(p.clone());
        }
    }
    let p = summarize(path)?;
    CACHE.lock().unwrap().insert(path.to_path_buf(), (key, p.clone()));
    Some(p)
}

/// The sessions started in dir or below it, newest first. Sessions without a prompt are left out.
pub fn list(dir: &str) -> Vec<Past> {
    list_in(&projects(), dir)
}

fn list_in(projects: &Path, dir: &str) -> Vec<Past> {
    let own = crate::state::project_dir(dir.trim_end_matches('/'));
    // A subdirectory's name starts with dir's; so does a sibling such as dir-old, which the cwd check drops.
    let Ok(entries) = std::fs::read_dir(projects) else { return vec![] };
    let mut files: Vec<(PathBuf, Key)> = entries
        .flatten()
        .filter(|d| d.file_name().to_str().is_some_and(|n| n == own || n.strip_prefix(own.as_str()).is_some_and(|r| r.starts_with('-'))))
        .filter_map(|d| std::fs::read_dir(d.path()).ok())
        .flat_map(|e| e.flatten())
        .filter(|f| f.path().extension().is_some_and(|x| x == "jsonl"))
        .filter_map(|f| {
            let m = f.metadata().ok()?;
            let mtime = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs();
            Some((f.path(), (m.len(), mtime)))
        })
        .collect();
    files.sort_by(|a, b| b.1.1.cmp(&a.1.1));
    files
        .into_iter()
        .filter_map(|(path, key)| {
            let mut p = cached(&path, key)?;
            p.modified = key.1;
            p.size = key.0;
            (p.turns > 0 && within(&p.cwd, dir)).then_some(p)
        })
        .take(LIMIT)
        .collect()
}

/// The session id's summary, when it was started in dir.
pub fn find(dir: &str, id: &str) -> Option<Past> {
    if !crate::hooks::valid_id(id) {
        return None;
    }
    list(dir).into_iter().find(|p| p.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_a_dir_and_its_subdirs_only() {
        assert!(within("/r/app", "/r/app"));
        assert!(within("/r/app/src", "/r/app/"));
        assert!(!within("/r/app-old", "/r/app"));
        assert!(!within("/r", "/r/app"));
    }

    #[test]
    fn lists_sessions_newest_first() {
        let root = std::env::temp_dir().join(format!("jugglr-past-{}", std::process::id()));
        let line = |v: Value| format!("{v}\n");
        let write = |dir: &str, id: &str, cwd: &str, prompt: Option<&str>| {
            let d = root.join(dir);
            std::fs::create_dir_all(&d).unwrap();
            let mut s = line(json!({"type": "ai-title", "aiTitle": format!("Title {id}")}));
            if let Some(p) = prompt {
                s += &line(json!({"type": "user", "cwd": cwd, "gitBranch": "main", "timestamp": "2026-01-01T00:00:00Z", "message": {"content": p}}));
                s += &line(json!({"type": "assistant", "message": {"model": "claude-x", "content": []}}));
            }
            std::fs::write(d.join(format!("{id}.jsonl")), s).unwrap();
        };
        write("-r-app", "a", "/r/app", Some("first"));
        write("-r-app-src", "b", "/r/app/src", Some("second"));
        write("-r-app-old", "c", "/r/app-old", Some("other repo"));
        write("-r-app", "d", "/r/app", None);
        let past = list_in(&root, "/r/app");
        let mut ids: Vec<&str> = past.iter().map(|p| p.id.as_str()).collect();
        ids.sort();
        assert_eq!(ids, ["a", "b"]);
        let a = past.iter().find(|p| p.id == "a").unwrap();
        assert_eq!(a.title.as_deref(), Some("Title a"));
        assert_eq!(a.first_prompt.as_deref(), Some("first"));
        assert_eq!(a.branch.as_deref(), Some("main"));
        assert_eq!(a.model.as_deref(), Some("claude-x"));
        assert_eq!(a.turns, 1);
        std::fs::remove_dir_all(root).unwrap();
    }
}
