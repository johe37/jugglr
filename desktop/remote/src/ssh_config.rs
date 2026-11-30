//! The hosts to offer: every `Host` alias in ~/.ssh/config and the files it includes.

use std::path::{Path, PathBuf};

pub fn hosts(home: &Path) -> Vec<String> {
    let mut out = Vec::new();
    read(&home.join(".ssh/config"), home, &mut out, 0);
    out
}

fn read(path: &Path, home: &Path, out: &mut Vec<String>, depth: u8) {
    // Include can point back at a file that includes it.
    if depth > 8 {
        return;
    }
    let Ok(text) = std::fs::read_to_string(path) else { return };
    for line in text.lines() {
        let line = line.trim();
        let Some((key, rest)) = line.split_once(|c: char| c.is_whitespace() || c == '=') else { continue };
        let words = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '=').split_whitespace();
        if key.eq_ignore_ascii_case("host") {
            for name in words {
                if !name.contains(['*', '?', '!']) && !out.iter().any(|h| h == name) {
                    out.push(name.to_string());
                }
            }
        } else if key.eq_ignore_ascii_case("include") {
            for pattern in words {
                for file in expand(pattern, home) {
                    read(&file, home, out, depth + 1);
                }
            }
        }
    }
}

/// Relative paths are in ~/.ssh. Only a `*` in the file name is expanded, which covers `config.d/*`.
fn expand(pattern: &str, home: &Path) -> Vec<PathBuf> {
    let path = match pattern.strip_prefix("~/") {
        Some(rest) => home.join(rest),
        None if pattern.starts_with('/') => PathBuf::from(pattern),
        None => home.join(".ssh").join(pattern),
    };
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let Some((prefix, suffix)) = name.split_once('*') else { return vec![path] };
    let Some(dir) = path.parent() else { return vec![] };
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok())
                .filter(|e| {
                    let n = e.file_name().to_string_lossy().into_owned();
                    n.len() >= prefix.len() + suffix.len() && n.starts_with(prefix) && n.ends_with(suffix)
                })
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_aliases_and_follows_includes() {
        let home = std::env::temp_dir().join(format!("jugglr-ssh-config-{}", std::process::id()));
        let ssh = home.join(".ssh");
        std::fs::create_dir_all(ssh.join("config.d")).unwrap();
        std::fs::write(
            ssh.join("config"),
            "Include config.d/*\n\nHost devbox devbox-2\n  HostName 10.0.0.1\nHost *.corp !bad\nhost=gpu\nMatch all\n",
        )
        .unwrap();
        std::fs::write(ssh.join("config.d/work"), "Host build\n  User me\nInclude ~/.ssh/config\n").unwrap();
        assert_eq!(hosts(&home), ["build", "devbox", "devbox-2", "gpu"]);
        std::fs::remove_dir_all(&home).unwrap();
    }
}
