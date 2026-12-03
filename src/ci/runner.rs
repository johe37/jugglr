//! The runner profile: variables and files that every local pipeline gets, as a GitLab runner's
//! config.toml gives them to every job. glci takes only plain values with --env, so a file goes
//! in a directory that glci's runner mounts in each job container, through a config template.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

/// Where the jobs see jugglr's files.
const MOUNT: &str = "/jugglr-files";
const TEMPLATE: &str = "glci-runner.toml.tpl";
/// Files of single runs are kept this long, so a retried pipeline still finds them.
const KEEP_RUN_FILES: Duration = Duration::from_secs(30 * 24 * 3600);

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
pub struct Profile {
    #[serde(default, rename = "variable")]
    pub variables: Vec<Variable>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct Variable {
    pub key: String,
    /// The value, or for a file its content.
    pub value: String,
    pub file: bool,
    /// A file only: where the jobs see it. Empty puts it under MOUNT.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub path: String,
}

fn path() -> PathBuf {
    crate::config::config_dir().join("runner.toml")
}

fn files_dir() -> PathBuf {
    crate::config::state_dir().join("ci-files")
}

pub fn load() -> Profile {
    std::fs::read_to_string(path()).ok().and_then(|s| toml::from_str(&s).ok()).unwrap_or_default()
}

fn valid_key(k: &str) -> bool {
    !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// A path in the job container. It goes into a `host:container:mode` volume and a Go template.
fn valid_mount(p: &str) -> bool {
    p.starts_with('/') && !p.ends_with('/') && !p.contains([':', ',', '"', '{', '}', '\\']) && !p.contains("/../") && p != MOUNT && !p.starts_with(&format!("{MOUNT}/"))
}

impl Profile {
    fn check(&self) -> Result<(), String> {
        let mut keys = std::collections::HashSet::new();
        for v in &self.variables {
            if v.key.is_empty() && !(v.file && !v.path.is_empty()) {
                return Err("A variable needs a key. A file needs a key, a path, or both".into());
            }
            if !v.key.is_empty() && !valid_key(&v.key) {
                return Err(format!("{} is not a variable name", v.key));
            }
            if !v.key.is_empty() && !keys.insert(v.key.as_str()) {
                return Err(format!("{} is in the profile twice", v.key));
            }
            if v.file && !v.path.is_empty() && !valid_mount(&v.path) {
                return Err(format!("{} is not a path jugglr can mount a file at. Use an absolute path such as /etc/ssl/certs/ca.pem", v.path));
            }
        }
        Ok(())
    }

    fn files(&self) -> impl Iterator<Item = (usize, &Variable)> {
        self.variables.iter().enumerate().filter(|(_, v)| v.file)
    }

    /// The name of a profile file on the host, under files_dir()/profile.
    fn file_name(i: usize, v: &Variable) -> String {
        if v.key.is_empty() { format!("file-{i}") } else { v.key.clone() }
    }

    fn container_path(i: usize, v: &Variable) -> String {
        if v.path.is_empty() { format!("{MOUNT}/profile/{}", Self::file_name(i, v)) } else { v.path.clone() }
    }
}

pub fn save(p: Profile) -> Result<(), String> {
    let p = Profile { variables: p.variables.into_iter().map(|v| Variable { key: v.key.trim().into(), path: if v.file { v.path.trim().into() } else { String::new() }, ..v }).collect() };
    p.check()?;
    let text = format!("# The runner profile of local pipelines. jugglr's settings write this file.\n\n{}", toml::to_string(&p).map_err(|e| e.to_string())?);
    let dir = crate::config::config_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(path(), text).map_err(|e| format!("Could not write {}: {e}", path().display()))?;
    if p.files().next().is_some() { mount(&p) } else { unmount() }
}

/// The text of the runner config template: glci's own volumes, and jugglr's.
fn template(p: &Profile, dir: &Path) -> String {
    // SELinux keeps a container from reading a host file that has no container label; z gives it one.
    let mode = if cfg!(target_os = "linux") { "ro,z" } else { "ro" };
    let q = |s: String| toml::Value::String(s).to_string();
    let mut volumes = vec![q(format!("{}:{MOUNT}:{mode}", dir.display()))];
    for (i, v) in p.files().filter(|(_, v)| !v.path.is_empty()) {
        volumes.push(q(format!("{}:{}:{mode}", dir.join("profile").join(Profile::file_name(i, v)).display(), v.path)));
    }
    // A template's list replaces glci's, so it names glci's volumes as its default template does.
    format!(
        "# jugglr writes this file from its runner profile.\n[[runners]]\n  [runners.docker]\n    volumes = [\"{{{{.CacheDir}}}}\", \"{{{{.CertsVolume}}}}\"{{{{range .ExtraVolumes}}}}, \"{{{{.}}}}\"{{{{end}}}}, {}]\n",
        volumes.join(", ")
    )
}

fn template_path() -> PathBuf {
    crate::config::config_dir().join(TEMPLATE)
}

fn glci_config() -> PathBuf {
    super::home().join("config.toml")
}

fn write_file(path: &Path, content: &str) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, content).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    // A job that runs as a user other than root reads it too.
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o644)).map_err(|e| e.to_string())
}

fn make_dir(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(path).map_err(|e| format!("Could not make {}: {e}", path.display()))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())
}

/// Write the profile's files and the template, and point glci's runner at the template.
fn mount(p: &Profile) -> Result<(), String> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = files_dir();
    let profile = dir.join("profile");
    make_dir(&dir)?;
    make_dir(&profile)?;
    make_dir(&dir.join("run"))?;
    // Running jobs read these files, so a file stays in place unless its content changed.
    let names: Vec<String> = p.files().map(|(i, v)| Profile::file_name(i, v)).collect();
    for e in std::fs::read_dir(&profile).into_iter().flatten().flatten() {
        if !names.iter().any(|n| e.file_name() == n.as_str()) {
            let _ = std::fs::remove_file(e.path());
        }
    }
    for (i, v) in p.files() {
        let f = profile.join(Profile::file_name(i, v));
        if std::fs::read_to_string(&f).ok().as_deref() != Some(v.value.as_str()) {
            write_file(&f, &v.value)?;
        }
    }
    let tpl = template_path();
    let text = template(p, &dir);
    if std::fs::read_to_string(&tpl).ok().as_deref() != Some(text.as_str()) {
        std::fs::write(&tpl, text).map_err(|e| format!("Could not write {}: {e}", tpl.display()))?;
    }
    set_glci_template(Some(&tpl))
}

/// Take jugglr's template out of glci's config, when the profile has no files.
fn unmount() -> Result<(), String> {
    let _ = std::fs::remove_dir_all(files_dir().join("profile"));
    let tpl = template_path();
    let _ = std::fs::remove_file(&tpl);
    set_glci_template(None)
}

/// Set or remove `[runner] config_template_file` in glci's config. Another template there is the user's, and jugglr leaves it.
fn set_glci_template(tpl: Option<&Path>) -> Result<(), String> {
    let file = glci_config();
    let text = std::fs::read_to_string(&file).unwrap_or_default();
    let table: toml::Table = text.parse().map_err(|e| format!("{} is not valid TOML: {e}", file.display()))?;
    let runner = table.get("runner").and_then(|r| r.as_table());
    let ours = template_path().display().to_string();
    let current = runner.and_then(|r| r.get("config_template_file")).and_then(|v| v.as_str());
    let theirs = runner.is_some_and(|r| r.contains_key("config_template")) || current.is_some_and(|c| c != ours);
    if theirs {
        return match tpl {
            Some(_) => Err(format!(
                "{} already has a [runner] template, so jugglr cannot add its files to the jobs. Add this volume to that template: \"{}:{MOUNT}:ro\"",
                file.display(),
                files_dir().display()
            )),
            None => Ok(()),
        };
    }
    let want = tpl.map(|t| toml::Value::String(t.display().to_string()));
    if current.map(|c| toml::Value::String(c.into())) == want {
        return Ok(());
    }
    let new = crate::config::with_key(&text, Some("runner"), "config_template_file", want.as_ref());
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&file, new).map_err(|e| format!("Could not write {}: {e}", file.display()))
}

/// A short, stable name for a file's content, so a run of the same content uses the same file.
fn digest(s: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h = (h ^ b as u64).wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

fn forget_old_runs(run: &Path) {
    let now = SystemTime::now();
    for e in std::fs::read_dir(run).into_iter().flatten().flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| now.duration_since(t).ok()).is_some_and(|age| age > KEEP_RUN_FILES);
        if old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// The variables of a run: the profile's first, then the run's own, which win. A file's value is its path in the job.
/// With write, the files are put where the jobs find them; without, only the paths are known, which is enough to plan the jobs.
pub fn env(p: &Profile, env: &[(String, String)], files: &[(String, String)], write: bool) -> Result<Vec<(String, String)>, String> {
    let mut out: Vec<(String, String)> = vec![];
    let mut set = |k: &str, v: String| {
        out.retain(|(o, _)| o != k);
        out.push((k.to_string(), v));
    };
    for (i, v) in p.variables.iter().enumerate().filter(|(_, v)| !v.key.is_empty()) {
        set(&v.key, if v.file { Profile::container_path(i, v) } else { v.value.clone() });
    }
    for (k, v) in env.iter().map(|(k, v)| (k.trim(), v)).filter(|(k, _)| !k.is_empty()) {
        if !valid_key(k) {
            return Err(format!("{k} is not a variable name"));
        }
        set(k, v.clone());
    }
    let files: Vec<(&str, &String)> = files.iter().map(|(k, v)| (k.trim(), v)).filter(|(k, _)| !k.is_empty()).collect();
    for &(k, content) in &files {
        if !valid_key(k) {
            return Err(format!("{k} is not a variable name"));
        }
        set(k, format!("{MOUNT}/run/{}/{k}", digest(content)));
    }
    if write && (!files.is_empty() || p.files().next().is_some()) {
        mount(p)?;
        let run = files_dir().join("run");
        forget_old_runs(&run);
        for (k, content) in files {
            let dir = run.join(digest(content));
            make_dir(&dir)?;
            write_file(&dir.join(k), content)?;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn var(key: &str, value: &str) -> Variable {
        Variable { key: key.into(), value: value.into(), ..Default::default() }
    }

    fn file(key: &str, value: &str, path: &str) -> Variable {
        Variable { key: key.into(), value: value.into(), file: true, path: path.into() }
    }

    #[test]
    fn run_values_win_and_files_become_paths() {
        let p = Profile { variables: vec![var("A", "1"), file("CA", "pem", ""), file("B", "x", "/etc/b.pem"), file("", "y", "/etc/c.pem")] };
        let got = env(&p, &[("A".into(), "2".into())], &[("F".into(), "data".into())], false).unwrap();
        let d = digest("data");
        assert_eq!(
            got,
            [("CA".into(), "/jugglr-files/profile/CA".into()), ("B".into(), "/etc/b.pem".into()), ("A".into(), "2".into()), ("F".into(), format!("/jugglr-files/run/{d}/F"))]
        );
        assert!(env(&p, &[("A-B".into(), "1".into())], &[], false).is_err());
    }

    #[test]
    fn checks_keys_and_paths() {
        let ok = |v: Vec<Variable>| Profile { variables: v }.check().is_ok();
        assert!(ok(vec![var("A", "1"), file("", "x", "/etc/x.pem")]));
        assert!(!ok(vec![var("", "1")]));
        assert!(!ok(vec![var("A", "1"), var("A", "2")]));
        assert!(!ok(vec![file("A", "x", "relative.pem")]));
        assert!(!ok(vec![file("A", "x", "/a:/b")]));
        assert!(!ok(vec![file("A", "x", "/jugglr-files/x")]));
    }

    #[test]
    fn template_keeps_glci_volumes() {
        let p = Profile { variables: vec![file("CA", "pem", "/etc/ssl/ca.pem"), file("B", "x", "")] };
        let t = template(&p, Path::new("/s/ci-files"));
        let mode = if cfg!(target_os = "linux") { "ro,z" } else { "ro" };
        assert!(t.contains(r#"volumes = ["{{.CacheDir}}", "{{.CertsVolume}}"{{range .ExtraVolumes}}, "{{.}}"{{end}}, "/s/ci-files:/jugglr-files:"#), "{t}");
        assert!(t.contains(&format!("\"/s/ci-files/profile/CA:/etc/ssl/ca.pem:{mode}\"]")), "{t}");
        assert!(!t.contains("profile/B:"));
    }

    #[test]
    fn profile_round_trips() {
        let p = Profile { variables: vec![var("A", "1"), file("CA", "-----BEGIN-----\nx\n", "/etc/ca.pem")] };
        let text = toml::to_string(&p).unwrap();
        assert_eq!(toml::from_str::<Profile>(&text).unwrap(), p);
    }
}
