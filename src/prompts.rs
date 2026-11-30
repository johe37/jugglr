//! The prompts that start a review. Each kind has named variants, one file each in the config dir.
//! The `default` variant has a built-in text; its file, when there is one, replaces it.

use std::path::PathBuf;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    MergeRequest,
    Commit,
}

pub const KINDS: [Kind; 2] = [Kind::MergeRequest, Kind::Commit];

pub const DEFAULT: &str = "default";

const MERGE_REQUEST: &str = "Review merge request !{iid} in {project}: \"{title}\" by {author}. Its code is checked out in this directory. Look for bugs, risky changes and missing tests. Don't post anything on GitLab.";

const COMMIT: &str = "Review commit {short} \"{title}\" by {author}. See the change with `git show {sha}`. Look for bugs, risky changes and missing tests. Do not change any files: the working tree may hold my own uncommitted work.";

const MR_TLDR: &str = "Give me a quick summary of merge request !{iid} in {project}: \"{title}\" by {author}. Its code is checked out in this directory. In at most five bullet points, say what it changes, why, and what a reviewer should look at first. Report only serious problems. Skip style and small details. Don't post anything on GitLab.";

const MR_SECURITY: &str = "Do a security review of merge request !{iid} in {project}: \"{title}\" by {author}. Its code is checked out in this directory. Look for injection (SQL, shell, path, template), missing authentication or authorization checks, secrets in code or logs, unsafe deserialization, weak or misused crypto, unvalidated input at trust boundaries, SSRF, insecure defaults, and new dependencies with known risks. For each problem, say how an attacker could use it and how to fix it. Skip issues that are not about security. Don't post anything on GitLab.";

const MR_THOROUGH: &str = "Review merge request !{iid} in {project}: \"{title}\" by {author} with great care. Its code is checked out in this directory. Read every changed file in full, and the code that calls the changed code or that it calls. Check correctness and edge cases (empty, null, large and concurrent input), error handling, resource leaks, race conditions, performance, backward compatibility, changes to APIs and config, security, and tests that are missing or do not test what they claim. Verify each finding against the code before you report it. Leave out what you cannot confirm. Don't post anything on GitLab.";

const COMMIT_TLDR: &str = "Give me a quick summary of commit {short} \"{title}\" by {author}. See the change with `git show {sha}`. In at most five bullet points, say what it changes, why, and what a reviewer should look at first. Report only serious problems. Skip style and small details. Do not change any files: the working tree may hold my own uncommitted work.";

const COMMIT_SECURITY: &str = "Do a security review of commit {short} \"{title}\" by {author}. See the change with `git show {sha}`. Look for injection (SQL, shell, path, template), missing authentication or authorization checks, secrets in code or logs, unsafe deserialization, weak or misused crypto, unvalidated input at trust boundaries, SSRF, insecure defaults, and new dependencies with known risks. For each problem, say how an attacker could use it and how to fix it. Skip issues that are not about security. Do not change any files: the working tree may hold my own uncommitted work.";

const COMMIT_THOROUGH: &str = "Review commit {short} \"{title}\" by {author} with great care. See the change with `git show {sha}`. Read every changed file in full, and the code that calls the changed code or that it calls. Check correctness and edge cases (empty, null, large and concurrent input), error handling, resource leaks, race conditions, performance, backward compatibility, changes to APIs and config, security, and tests that are missing or do not test what they claim. Verify each finding against the code before you report it. Leave out what you cannot confirm. Do not change any files: the working tree may hold my own uncommitted work.";

pub struct Variant {
    pub name: String,
    pub text: String,
    /// From a file, not the built-in default.
    pub custom: bool,
}

impl Kind {
    pub fn id(self) -> &'static str {
        match self {
            Kind::MergeRequest => "merge-request",
            Kind::Commit => "commit",
        }
    }

    pub fn from_id(id: &str) -> Option<Kind> {
        KINDS.into_iter().find(|k| k.id() == id)
    }

    pub fn label(self) -> &'static str {
        match self {
            Kind::MergeRequest => "Merge request review",
            Kind::Commit => "Commit review",
        }
    }

    pub fn placeholders(self) -> &'static [&'static str] {
        match self {
            Kind::MergeRequest => &["iid", "project", "title", "author"],
            Kind::Commit => &["sha", "short", "title", "author"],
        }
    }

    pub fn default_text(self) -> &'static str {
        match self {
            Kind::MergeRequest => MERGE_REQUEST,
            Kind::Commit => COMMIT,
        }
    }

    /// Written as files the first time, so they can be edited and removed like your own.
    fn starters(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Kind::MergeRequest => &[("tldr", MR_TLDR), ("security", MR_SECURITY), ("thorough", MR_THOROUGH)],
            Kind::Commit => &[("tldr", COMMIT_TLDR), ("security", COMMIT_SECURITY), ("thorough", COMMIT_THOROUGH)],
        }
    }

    /// Write each starter variant once. `.seeded` lists the ones written, so a removed starter stays removed,
    /// and starters added in a later version still arrive.
    fn seed(self) {
        let dir = self.dir();
        let list = dir.join(".seeded");
        let seeded = std::fs::read_to_string(&list).unwrap_or_default();
        let new: Vec<&str> = self.starters().iter().map(|(n, _)| *n).filter(|n| !seeded.lines().any(|l| l == *n)).collect();
        if new.is_empty() || std::fs::create_dir_all(&dir).is_err() {
            return;
        }
        for (name, text) in self.starters().iter().filter(|(n, _)| new.contains(n)) {
            let path = self.path(name);
            if !path.exists() {
                let _ = std::fs::write(path, format!("{text}\n"));
            }
        }
        let _ = std::fs::write(&list, new.iter().fold(seeded, |acc, n| format!("{acc}{n}\n")));
    }

    pub fn dir(self) -> PathBuf {
        crate::config::config_dir().join("prompts").join(format!("review-{}", self.id()))
    }

    fn path(self, name: &str) -> PathBuf {
        self.dir().join(format!("{name}.md"))
    }

    fn read(self, name: &str) -> Option<String> {
        let text = std::fs::read_to_string(self.path(name)).ok()?;
        let text = text.trim();
        (!text.is_empty()).then(|| text.to_string())
    }

    /// The default first, then the others by name.
    pub fn variants(self) -> Vec<Variant> {
        self.seed();
        let custom = self.read(DEFAULT);
        let mut out = vec![Variant { name: DEFAULT.into(), custom: custom.is_some(), text: custom.unwrap_or_else(|| self.default_text().into()) }];
        let mut names: Vec<String> = std::fs::read_dir(self.dir())
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| e.file_name().to_str()?.strip_suffix(".md").map(String::from))
            .filter(|n| n != DEFAULT && valid_name(n))
            .collect();
        names.sort_by_key(|n| n.to_lowercase());
        out.extend(names.into_iter().filter_map(|name| Some(Variant { text: self.read(&name)?, name, custom: true })));
        out
    }

    /// The variant's text with each `{name}` filled in. A missing or unknown variant gives the default.
    pub fn render(self, name: Option<&str>, vars: &[(&str, &str)]) -> String {
        self.seed();
        let text = name.filter(|n| valid_name(n)).and_then(|n| self.read(n)).or_else(|| self.read(DEFAULT)).unwrap_or_else(|| self.default_text().into());
        fill(&text, vars)
    }

    /// Save text as the variant name. Empty text removes it; for the default, it goes back to the built-in text.
    pub fn set(self, name: &str, text: &str) -> Result<(), String> {
        let name = name.trim();
        if !valid_name(name) {
            return Err("A prompt name has letters, digits, spaces, - and _, at most 40".into());
        }
        let path = self.path(name);
        let text = text.trim();
        if text.is_empty() || (name == DEFAULT && text == self.default_text()) {
            return match std::fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Could not remove {}: {e}", path.display())),
                _ => Ok(()),
            };
        }
        let dir = self.dir();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let tmp = dir.join(format!(".{name}.{}", std::process::id()));
        std::fs::write(&tmp, format!("{text}\n")).and_then(|_| std::fs::rename(&tmp, &path)).map_err(|e| format!("Could not write {}: {e}", path.display()))
    }
}

/// Safe as a file name, and short enough for a button.
fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 40 && name.trim() == name && name.chars().all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_'))
}

fn fill(template: &str, vars: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(i) = rest.find('{') {
        out.push_str(&rest[..i]);
        let after = &rest[i + 1..];
        match after.find('}').and_then(|j| vars.iter().find(|(k, _)| *k == &after[..j]).map(|(_, v)| (j, v))) {
            Some((j, v)) => {
                out.push_str(v);
                rest = &after[j + 1..];
            }
            None => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fills_known_names_only() {
        let vars = [("sha", "abc"), ("title", "Fix {sha}")];
        assert_eq!(fill("Review {sha}: {title}", &vars), "Review abc: Fix {sha}");
        assert_eq!(fill("JSON like {\"a\": 1} and {nope} {sha", &vars), "JSON like {\"a\": 1} and {nope} {sha");
    }

    #[test]
    fn built_in_prompts_use_only_their_placeholders() {
        for k in KINDS {
            let vars: Vec<(&str, &str)> = k.placeholders().iter().map(|p| (*p, "")).collect();
            assert!(!fill(k.default_text(), &vars).contains('{'), "{}", k.id());
            for (name, text) in k.starters() {
                assert!(valid_name(name) && *name != DEFAULT);
                assert!(!fill(text, &vars).contains('{'), "{} {name}", k.id());
            }
        }
    }

    #[test]
    fn names_are_safe_file_names() {
        assert!(valid_name("security") && valid_name("Quick look_2"));
        assert!(!valid_name("") && !valid_name("../x") && !valid_name(" x") && !valid_name("a.md") && !valid_name(&"x".repeat(41)));
    }
}
