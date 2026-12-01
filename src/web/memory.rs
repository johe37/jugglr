//! The instruction files Claude Code loads for a directory: CLAUDE.md and its kin, and rules.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

const NAMES: [&str; 5] = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md", ".claude/AGENTS.md"];

/// Every instruction file for dir in load order, the more specific later, with its scope.
/// The user's and the directory's CLAUDE.md are listed even when missing, so they can be made.
pub fn files(dir: &str) -> Vec<(PathBuf, &'static str)> {
    let home = crate::config::home();
    let dir = Path::new(dir);
    let mut out = vec![(PathBuf::from("/etc/claude-code/CLAUDE.md"), "Managed"), (home.join(".claude/CLAUDE.md"), "User")];
    rules(&home.join(".claude/rules"), "User rule", &mut out);
    let mut up: Vec<&Path> = dir.ancestors().collect();
    up.reverse();
    for d in up {
        let scope = if d == dir { "Project" } else { "Parent" };
        out.extend(NAMES.iter().map(|n| (d.join(n), scope)));
    }
    let root = super::model::toplevel(&dir.to_string_lossy()).map_or_else(|| dir.to_path_buf(), PathBuf::from);
    rules(&root.join(".claude/rules"), "Project rule", &mut out);
    let keep = [home.join(".claude/CLAUDE.md"), dir.join("CLAUDE.md")];
    let mut seen = std::collections::HashSet::new();
    out.retain(|(p, _)| (p.is_file() || keep.contains(p)) && seen.insert(p.clone()));
    out
}

fn rules(dir: &Path, scope: &'static str, out: &mut Vec<(PathBuf, &'static str)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for p in paths {
        if p.is_dir() {
            rules(&p, scope, out);
        } else if p.extension().is_some_and(|e| e == "md") {
            out.push((p, scope));
        }
    }
}

/// A rule with `paths:` in its front matter loads only when Claude works on matching files.
fn conditional(text: &str) -> bool {
    text.strip_prefix("---\n").and_then(|t| t.split_once("\n---")).is_some_and(|(front, _)| front.lines().any(|l| l.starts_with("paths:")))
}

pub fn list(dir: &str) -> Value {
    let items: Vec<Value> = files(dir)
        .into_iter()
        .map(|(p, scope)| {
            let text = std::fs::read_to_string(&p).ok();
            json!({
                "path": p.to_string_lossy(),
                "scope": scope,
                "exists": text.is_some(),
                "conditional": text.as_deref().is_some_and(conditional),
                "text": text.unwrap_or_default(),
            })
        })
        .collect();
    json!({ "files": items })
}

/// Only a file listed for dir can be written, so the page cannot write anywhere else.
/// `old` is the text the page loaded; a file changed since is not overwritten.
pub fn save(dir: &str, file: &str, old: &str, text: &str) -> Result<(), String> {
    let path = PathBuf::from(file);
    if !files(dir).iter().any(|(p, _)| *p == path) {
        return Err(format!("{file} is not an instruction file here"));
    }
    if std::fs::read_to_string(&path).unwrap_or_default() != old {
        return Err("The file changed since you opened it; reload it first".into());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("md.jugglr");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

pub fn listed(dir: &str, file: &str) -> bool {
    files(dir).iter().any(|(p, _)| p.as_os_str() == file)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_the_chain_and_saves_only_listed_files() {
        let root = std::env::temp_dir().join(format!("jugglr-memory-{}", std::process::id()));
        let dir = root.join("repo");
        std::fs::create_dir_all(dir.join(".claude/rules/sub")).unwrap();
        std::fs::write(root.join("AGENTS.md"), "parent").unwrap();
        std::fs::write(dir.join("CLAUDE.local.md"), "local").unwrap();
        std::fs::write(dir.join(".claude/rules/sub/api.md"), "---\npaths: src/**\n---\nrule").unwrap();
        let d = dir.to_string_lossy().to_string();
        let found: Vec<(String, &str)> = files(&d).into_iter().filter(|(p, _)| p.starts_with(&root)).map(|(p, s)| (p.strip_prefix(&root).unwrap().to_string_lossy().into(), s)).collect();
        assert_eq!(
            found,
            [("AGENTS.md".into(), "Parent"), ("repo/CLAUDE.md".into(), "Project"), ("repo/CLAUDE.local.md".into(), "Project"), ("repo/.claude/rules/sub/api.md".into(), "Project rule")]
        );
        assert!(list(&d)["files"].as_array().unwrap().iter().any(|f| f["conditional"] == true));

        let claude = dir.join("CLAUDE.md").to_string_lossy().to_string();
        save(&d, &claude, "", "hello").unwrap();
        assert_eq!(std::fs::read_to_string(&claude).unwrap(), "hello");
        assert!(save(&d, &claude, "stale", "x").is_err());
        assert!(save(&d, &dir.join("other.md").to_string_lossy(), "", "x").is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
