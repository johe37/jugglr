//! The skills and slash commands Claude Code finds for a directory: the user's, the project's,
//! the enabled plugins' and the ones synced from claude.ai.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

#[derive(Debug, Default, PartialEq)]
struct Front {
    name: Option<String>,
    description: String,
    hint: String,
    /// `user-invocable: false` hides a skill from the / menu; Claude can still load it.
    hidden: bool,
}

/// The YAML front matter's few keys we show, without a YAML parser: plain, quoted and folded values.
fn front(text: &str) -> Front {
    let mut f = Front::default();
    let Some(head) = text.strip_prefix("---\n").and_then(|t| t.split_once("\n---")).map(|(h, _)| h) else {
        f.description = first_line(text);
        return f;
    };
    let lines: Vec<&str> = head.lines().collect();
    let mut i = 0;
    while i < lines.len() {
        let line = lines[i];
        i += 1;
        let Some((key, value)) = line.split_once(':').filter(|_| !line.starts_with([' ', '\t'])) else { continue };
        let mut value = value.trim().to_string();
        if value.is_empty() || value.starts_with(['>', '|']) {
            let mut more = vec![];
            while i < lines.len() && (lines[i].starts_with([' ', '\t']) || lines[i].trim().is_empty()) {
                more.push(lines[i].trim());
                i += 1;
            }
            value = more.join(" ").trim().to_string();
        }
        let value = unquote(&value);
        match key.trim() {
            "name" => f.name = Some(value),
            "description" => f.description = value,
            "argument-hint" => f.hint = value,
            "user-invocable" => f.hidden = value == "false",
            _ => {}
        }
    }
    f
}

fn unquote(v: &str) -> String {
    for q in ['"', '\''] {
        if let Some(inner) = v.strip_prefix(q).and_then(|s| s.strip_suffix(q)) {
            return if q == '"' { inner.replace("\\\"", "\"") } else { inner.replace("''", "'") };
        }
    }
    v.to_string()
}

/// A command file without front matter describes itself in its first line of text.
fn first_line(text: &str) -> String {
    text.lines().map(|l| l.trim().trim_start_matches('#').trim()).find(|l| !l.is_empty()).unwrap_or_default().chars().take(200).collect()
}

struct Found {
    command: String,
    path: PathBuf,
    scope: String,
    kind: &'static str,
    front: Front,
}

/// Each `<dir>/<name>/SKILL.md`, run as `/<prefix><name>`.
fn skills(dir: &Path, prefix: &str, scope: &str, out: &mut Vec<Found>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.join("SKILL.md").is_file()).collect();
    dirs.sort();
    for d in dirs {
        let path = d.join("SKILL.md");
        let front = front(&std::fs::read_to_string(&path).unwrap_or_default());
        let name = front.name.clone().unwrap_or_else(|| d.file_name().unwrap_or_default().to_string_lossy().into_owned());
        out.push(Found { command: format!("{prefix}{name}"), path, scope: scope.into(), kind: "skill", front });
    }
}

/// Each `<dir>/**/<name>.md`; a subfolder adds `folder:` to the name.
fn commands(dir: &Path, prefix: &str, scope: &str, out: &mut Vec<Found>) {
    fn walk(dir: &Path, base: &Path, prefix: &str, scope: &str, out: &mut Vec<Found>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        paths.sort();
        for p in paths {
            if p.is_dir() {
                walk(&p, base, prefix, scope, out);
            } else if p.extension().is_some_and(|e| e == "md") {
                let rel = p.strip_prefix(base).unwrap_or(&p).with_extension("");
                let name = rel.to_string_lossy().replace('/', ":");
                let front = front(&std::fs::read_to_string(&p).unwrap_or_default());
                out.push(Found { command: format!("{prefix}{name}"), path: p, scope: scope.into(), kind: "command", front });
            }
        }
    }
    walk(dir, dir, prefix, scope, out);
}

/// The plugins that settings files turn on, as `name@marketplace`.
fn enabled_plugins(settings: &[PathBuf]) -> Vec<String> {
    let mut on = std::collections::BTreeMap::new();
    for s in settings {
        let Some(v) = std::fs::read_to_string(s).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { continue };
        if let Some(m) = v.get("enabledPlugins").and_then(Value::as_object) {
            for (k, v) in m {
                on.insert(k.clone(), v.as_bool().unwrap_or(false));
            }
        }
    }
    on.into_iter().filter(|(_, v)| *v).map(|(k, _)| k).collect()
}

/// The newest cached version of a plugin.
fn plugin_dir(cache: &Path, id: &str) -> Option<PathBuf> {
    let (name, market) = id.split_once('@')?;
    let versions = std::fs::read_dir(cache.join(market).join(name)).ok()?;
    let key = |p: &PathBuf| p.file_name().unwrap_or_default().to_string_lossy().split('.').map(|n| n.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    versions.flatten().map(|e| e.path()).filter(|p| p.is_dir()).max_by_key(key)
}

fn find(dir: &str) -> Vec<Found> {
    let home = crate::config::home();
    let claude = home.join(".claude");
    let mut out = vec![];
    // The project's own, from dir up to the home folder, or up to the repo root outside it;
    // the nearest one wins a name. HOME can be a symlink to the canonical path dir has.
    let homes = [home.clone(), home.canonicalize().unwrap_or_else(|_| home.clone())];
    let top = super::model::toplevel(dir).map(PathBuf::from);
    let mut settings = vec![claude.join("settings.json")];
    for d in Path::new(dir).ancestors() {
        if homes.iter().any(|h| d == h) {
            break;
        }
        skills(&d.join(".claude/skills"), "", "Project", &mut out);
        commands(&d.join(".claude/commands"), "", "Project", &mut out);
        settings.push(d.join(".claude/settings.json"));
        settings.push(d.join(".claude/settings.local.json"));
        if top.as_deref() == Some(d) && !homes.iter().any(|h| d.starts_with(h)) {
            break;
        }
    }
    skills(&claude.join("skills"), "", "User", &mut out);
    commands(&claude.join("commands"), "", "User", &mut out);
    let cache = claude.join("plugins/cache");
    for id in enabled_plugins(&settings) {
        let Some(p) = plugin_dir(&cache, &id) else { continue };
        let name = id.split('@').next().unwrap_or_default();
        let scope = format!("Plugin {name}");
        skills(&p.join("skills"), &format!("{name}:"), &scope, &mut out);
        commands(&p.join("commands"), &format!("{name}:"), &scope, &mut out);
    }
    if let Ok(buckets) = std::fs::read_dir(claude.join("skills/synced")) {
        for b in buckets.flatten().filter(|b| !b.file_name().to_string_lossy().starts_with('.')) {
            skills(&b.path(), "anthropic-skills:", "Claude.ai", &mut out);
        }
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|f| seen.insert(f.command.clone()));
    out
}

/// The skills Claude has in every folder: your own, the plugins' your settings turn on, and claude.ai's.
/// Then each repo's own, which Claude finds only when it starts in that repo.
fn find_all(repos: &[String]) -> Vec<(Found, Option<String>)> {
    // From the home folder, no folder's own skills are found: only the ones Claude has everywhere.
    let mut out: Vec<(Found, Option<String>)> = find(&crate::config::home().to_string_lossy()).into_iter().map(|f| (f, None)).collect();
    for repo in repos {
        let mut found = vec![];
        skills(&Path::new(repo).join(".claude/skills"), "", "Project", &mut found);
        commands(&Path::new(repo).join(".claude/commands"), "", "Project", &mut found);
        out.extend(found.into_iter().map(|f| (f, Some(repo.clone()))));
    }
    out
}

fn item(f: &Found, repo: Option<&str>) -> Value {
    json!({
        "command": f.command,
        "description": f.front.description,
        "hint": f.front.hint,
        "scope": f.scope,
        "kind": f.kind,
        "path": crate::config::shorten(&f.path.to_string_lossy()),
        "file": f.path.to_string_lossy(),
        "editable": editable(&f.scope),
        "text": std::fs::read_to_string(&f.path).unwrap_or_default(),
        "repo": repo,
        "repo_name": repo.and_then(|r| Path::new(r).file_name()).map(|n| n.to_string_lossy()),
    })
}

pub fn list(dir: &str) -> Value {
    let items: Vec<Value> = find(dir).iter().filter(|f| !f.front.hidden).map(|f| item(f, None)).collect();
    json!({ "skills": items })
}

/// Every skill, apart from any workspace: the ones Claude has everywhere, and each repo's own with its repo.
pub fn list_all(repos: &[String]) -> Value {
    let items: Vec<Value> = find_all(repos).iter().filter(|(f, _)| !f.front.hidden).map(|(f, r)| item(f, r.as_deref())).collect();
    json!({ "skills": items })
}

// A plugin's or claude.ai's skills come back on their next update, so only your own are written.
fn editable(scope: &str) -> bool {
    scope == "Project" || scope == "User"
}

/// Where a new skill goes: the project's repo root, or the user's skills.
fn skills_dir(dir: &str, scope: &str) -> Result<PathBuf, String> {
    match scope {
        "project" => Ok(PathBuf::from(super::model::toplevel(dir).unwrap_or_else(|| dir.to_string())).join(".claude/skills")),
        "user" => Ok(crate::config::home().join(".claude/skills")),
        _ => Err(format!("No skills scope {scope}")),
    }
}

fn valid_name(name: &str) -> bool {
    (1..=64).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') && !name.starts_with('-')
}

fn skill_text(name: &str, description: &str, body: &str) -> String {
    let description = description.split_whitespace().collect::<Vec<_>>().join(" ").replace('\\', "\\\\").replace('"', "\\\"");
    format!("---\nname: {name}\ndescription: \"{description}\"\n---\n\n{}\n", body.trim())
}

/// Write a new SKILL.md; an existing skill of that name is left alone.
pub fn create(dir: &str, scope: &str, name: &str, description: &str, body: &str) -> Result<PathBuf, String> {
    if !valid_name(name) {
        return Err("A skill name has only lowercase letters, digits and hyphens".into());
    }
    if description.trim().is_empty() {
        return Err("Say what the skill does, so Claude knows when to use it".into());
    }
    let folder = skills_dir(dir, scope)?.join(name);
    let path = folder.join("SKILL.md");
    if path.exists() {
        return Err(format!("{} exists already", crate::config::shorten(&path.to_string_lossy())));
    }
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    std::fs::write(&path, skill_text(name, description, body)).map_err(|e| e.to_string())?;
    Ok(path)
}

/// Only your own skills listed for dir, or among every repo's without dir, can be written.
/// `old` is the text the page loaded; a file changed since is not overwritten.
pub fn save(dir: Option<&str>, repos: &[String], file: &str, old: &str, text: &str) -> Result<(), String> {
    let path = PathBuf::from(file);
    let listed = match dir {
        Some(d) => find(d).iter().any(|f| f.path == path && editable(&f.scope)),
        None => find_all(repos).iter().any(|(f, _)| f.path == path && editable(&f.scope)),
    };
    if !listed {
        return Err(format!("{} is not one of your skills here", crate::config::shorten(file)));
    }
    if std::fs::read_to_string(&path).unwrap_or_default() != old {
        return Err("The skill changed since you opened it; reload it first".into());
    }
    let tmp = path.with_extension("md.jugglr");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_front_matter() {
        let f = front("---\nname: deploy\ndescription: \"Ship it: to prod\"\nargument-hint: [env]\n---\nBody");
        assert_eq!(f, Front { name: Some("deploy".into()), description: "Ship it: to prod".into(), hint: "[env]".into(), hidden: false });
        let f = front("---\ndescription: >\n  Two\n  lines\nuser-invocable: false\n---\n");
        assert_eq!((f.description.as_str(), f.hidden), ("Two lines", true));
        assert_eq!(front("# Review the diff\n\nMore").description, "Review the diff");
    }

    #[test]
    fn writes_front_matter_that_reads_back() {
        let t = skill_text("deploy", "Ship \"it\"\n  to prod", "Run the deploy.\n");
        assert_eq!(front(&t), Front { name: Some("deploy".into()), description: "Ship \"it\" to prod".into(), hint: String::new(), hidden: false });
        assert!(t.ends_with("---\n\nRun the deploy.\n"));
        assert!(valid_name("my-skill2") && !valid_name("My skill") && !valid_name("../x") && !valid_name("-x"));
    }

    #[test]
    fn finds_project_skills_and_commands() {
        let root = std::env::temp_dir().join(format!("jugglr-skills-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join(".claude/skills/deploy")).unwrap();
        std::fs::create_dir_all(root.join(".claude/commands/git")).unwrap();
        std::fs::write(root.join(".claude/skills/deploy/SKILL.md"), "---\ndescription: Deploy\n---\n").unwrap();
        std::fs::write(root.join(".claude/commands/git/sync.md"), "Sync the branch").unwrap();
        let mut out = vec![];
        skills(&root.join(".claude/skills"), "", "Project", &mut out);
        commands(&root.join(".claude/commands"), "", "Project", &mut out);
        let got: Vec<(&str, &str)> = out.iter().map(|f| (f.command.as_str(), f.front.description.as_str())).collect();
        assert_eq!(got, [("deploy", "Deploy"), ("git:sync", "Sync the branch")]);
        let repo = root.display().to_string();
        let all = find_all(std::slice::from_ref(&repo));
        let mine: Vec<&str> = all.iter().filter(|(_, r)| r.as_ref() == Some(&repo)).map(|(f, _)| f.command.as_str()).collect();
        assert_eq!(mine, ["deploy", "git:sync"], "a repo's own skills come with their repo");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
