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

const MERGE_REQUEST: &str = "Review merge request !{iid} in {project}: \"{title}\" by {author}. Its code is checked out in this directory; see the change with `glab mr diff {iid} -R {project}`. Look for bugs, risky changes and missing tests. Don't post anything on GitLab.";

const COMMIT: &str = "Review commit {short} \"{title}\" by {author}. See the change with `git show {sha}`. Look for bugs, risky changes and missing tests. Do not change any files: the working tree may hold my own uncommitted work.";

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
    fn defaults_use_only_their_placeholders() {
        for k in KINDS {
            let vars: Vec<(&str, &str)> = k.placeholders().iter().map(|p| (*p, "")).collect();
            assert!(!fill(k.default_text(), &vars).contains('{'), "{}", k.id());
        }
    }

    #[test]
    fn names_are_safe_file_names() {
        assert!(valid_name("security") && valid_name("Quick look_2"));
        assert!(!valid_name("") && !valid_name("../x") && !valid_name(" x") && !valid_name("a.md") && !valid_name(&"x".repeat(41)));
    }
}
