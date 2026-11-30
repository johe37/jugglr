use std::path::PathBuf;

use serde::Deserialize;

pub fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| "/".into())
}

fn xdg(var: &str, fallback: &str) -> PathBuf {
    std::env::var_os(var).map(PathBuf::from).unwrap_or_else(|| home().join(fallback))
}

pub fn state_dir() -> PathBuf {
    xdg("XDG_STATE_HOME", ".local/state").join("jugglr")
}

pub fn cache_dir() -> PathBuf {
    xdg("XDG_CACHE_HOME", ".cache").join("jugglr")
}

pub fn config_dir() -> PathBuf {
    xdg("XDG_CONFIG_HOME", ".config").join("jugglr")
}

pub fn config_path() -> PathBuf {
    config_dir().join("config.toml")
}

pub fn expand(path: &str) -> String {
    match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{}{rest}", home().display()),
        _ => path.to_string(),
    }
}

/// `~/x` for paths under home.
pub fn shorten(path: &str) -> String {
    let home = home().display().to_string();
    match path.strip_prefix(&home) {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("~{rest}"),
        _ => path.to_string(),
    }
}

/// A section of the hub's list. The GitLab sections are named for their host, so GitHub can join later.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Section {
    Workspaces,
    GitlabReviews,
    GitlabMergeRequests,
    GitlabAssignedMergeRequests,
    GitlabIssues,
    /// Not a section of the hub's list: the web app's To-Do tab, fetched whenever any GitLab section is on.
    GitlabTodos,
    OtherSessions,
    ClosedSessions,
}

impl Section {
    /// The name without its host, in capitals: `gitlab-issues` is ISSUES.
    pub const fn title(self) -> &'static str {
        match self {
            Section::Workspaces => "WORKSPACES",
            Section::GitlabReviews => "REVIEWS",
            Section::GitlabMergeRequests => "MERGE REQUESTS",
            Section::GitlabAssignedMergeRequests => "ASSIGNED MERGE REQUESTS",
            Section::GitlabIssues => "ISSUES",
            Section::GitlabTodos => "TO-DO",
            Section::OtherSessions => "OTHER SESSIONS",
            Section::ClosedSessions => "CLOSED SESSIONS",
        }
    }

    pub fn gitlab(self) -> bool {
        matches!(self, Section::GitlabReviews | Section::GitlabMergeRequests | Section::GitlabAssignedMergeRequests | Section::GitlabIssues | Section::GitlabTodos)
    }
}

#[derive(Deserialize, Clone)]
#[serde(default)]
pub struct Config {
    pub roots: Vec<String>,
    pub mouse: bool,
    pub refresh_seconds: f64,
    pub stale_minutes: f64,
    pub prewarm: bool,
    pub prewarm_claude: bool,
    pub hub_key: String,
    pub theme: String,
    pub web_theme: String,
    pub chat_dir: String,
    /// The web app's settings, shared by every browser. The web app checks the values.
    pub web: toml::Table,
    /// Where new worktree branches go; `{repo}` is the main checkout's name and `{branch}` the branch.
    pub worktree_dir: String,
    /// The sections to show, in this order.
    #[serde(skip)]
    pub sections: Vec<Section>,
    /// Problems in the config file, for the hub to show.
    #[serde(skip)]
    pub warnings: Vec<String>,
    /// Only read state; leave pools and pane logs to the hub UI. Set by the web server.
    #[serde(skip)]
    pub passive: bool,
}

const SECTIONS: [(&str, Section); 7] = [
    ("workspaces", Section::Workspaces),
    ("gitlab-reviews", Section::GitlabReviews),
    ("gitlab-merge-requests", Section::GitlabMergeRequests),
    ("gitlab-assigned-merge-requests", Section::GitlabAssignedMergeRequests),
    ("gitlab-issues", Section::GitlabIssues),
    ("other-sessions", Section::OtherSessions),
    ("closed-sessions", Section::ClosedSessions),
];

/// Must match the theme ids in web/src/themes.ts. `jugglr` follows the system's light or dark mode.
pub const WEB_THEMES: [&str; 9] = ["jugglr", "jugglr-light", "jugglr-dark", "dark-modern", "light-modern", "catppuccin", "gruvbox", "tokyo-night", "oxocarbon"];

impl Config {
    pub fn gitlab(&self) -> bool {
        self.sections.iter().any(|s| s.gitlab())
    }
}

impl Default for Config {
    fn default() -> Self {
        Config {
            roots: vec!["~/repos".into()],
            mouse: true,
            refresh_seconds: 2.0,
            stale_minutes: 60.0,
            prewarm: true,
            prewarm_claude: true,
            hub_key: "M-q".into(),
            theme: "dark-modern".into(),
            web_theme: "jugglr".into(),
            chat_dir: "~/chats".into(),
            web: toml::Table::new(),
            worktree_dir: "~/worktrees/{repo}/{branch}".into(),
            sections: SECTIONS.iter().map(|(_, s)| *s).collect(),
            warnings: vec![],
            passive: false,
        }
    }
}

static WORKTREE_DIR: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// The `worktree_dir` template of the config that was loaded first.
pub fn worktree_dir() -> String {
    WORKTREE_DIR.get().cloned().unwrap_or_else(|| Config::default().worktree_dir)
}

pub fn load() -> Config {
    let mut cfg = match std::fs::read_to_string(config_path()) {
        Ok(text) => parse(&text),
        Err(_) => Config::default(),
    };
    cfg.roots = cfg.roots.iter().map(|r| expand(r)).collect();
    cfg.chat_dir = expand(&cfg.chat_dir);
    let _ = WORKTREE_DIR.set(cfg.worktree_dir.clone());
    cfg.refresh_seconds = cfg.refresh_seconds.max(0.2);
    if let Err(e) = crate::theme::select(&cfg.theme) {
        cfg.warnings.push(e);
    }
    cfg
}

static CURRENT: std::sync::Mutex<Option<(Option<std::time::SystemTime>, Config)>> = std::sync::Mutex::new(None);

/// The config as the file is now, read again only when the file changes.
pub fn current() -> Config {
    let mtime = std::fs::metadata(config_path()).and_then(|m| m.modified()).ok();
    let mut cache = CURRENT.lock().unwrap();
    if let Some((at, cfg)) = cache.as_ref()
        && *at == mtime
    {
        return cfg.clone();
    }
    let cfg = load();
    *cache = Some((mtime, cfg.clone()));
    cfg
}

/// Save a web app setting in config.toml, or remove it with `None`, keeping the rest of the file as it is.
/// `theme` is the top-level `web_theme`; the others go in the `[web]` table.
pub fn set_web(key: &str, value: Option<toml::Value>) -> Result<(), String> {
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') {
        return Err(format!("Bad setting name {key}"));
    }
    if let Some(v) = &value
        && !matches!(v, toml::Value::Boolean(_) | toml::Value::Integer(_) | toml::Value::String(_))
    {
        return Err(format!("Bad value for {key}"));
    }
    let (table, key) = if key == "theme" { (None, "web_theme") } else { (Some("web"), key) };
    if let Some(theme) = value.as_ref().and_then(|v| v.as_str()).filter(|t| table.is_none() && !WEB_THEMES.contains(t)) {
        return Err(format!("Unknown theme {theme}"));
    }
    update(|text| {
        let new = with_key(text, table, key, value.as_ref());
        let saved = new.parse::<toml::Table>().ok().and_then(|t| match table {
            None => t.get(key).cloned(),
            Some(name) => t.get(name).and_then(|w| w.get(key)).cloned(),
        });
        if saved != value {
            return Err(format!("Could not set {key} in {}", config_path().display()));
        }
        Ok(new)
    })
}

static UPDATE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Change config.toml's text with f. Web actions run in parallel, and two changes at once must not drop one.
pub fn update(f: impl FnOnce(&str) -> Result<String, String>) -> Result<(), String> {
    let _lock = UPDATE.lock().unwrap_or_else(|e| e.into_inner());
    let text = std::fs::read_to_string(config_path()).unwrap_or_default();
    write(&f(&text)?)
}

/// Write config.toml through a temporary file, so a reader never sees half of it.
pub fn write(text: &str) -> Result<(), String> {
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let (dir, path) = (config_dir(), config_path());
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!(".config.toml.{}.{n}", std::process::id()));
    std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &path)).map_err(|e| format!("Could not write {}: {e}", path.display()))
}

/// The text with `key` set to `value`, or without it for `None`: a top-level key for no table, else a key in `[table]`.
pub fn with_key(text: &str, table: Option<&str>, key: &str, value: Option<&toml::Value>) -> String {
    let mut lines: Vec<String> = text.lines().map(String::from).collect();
    let header = |l: &String| l.trim_start().starts_with('[');
    let named = |l: &String, name: &str| l.split('#').next().unwrap_or("").trim() == format!("[{name}]");
    let (start, end) = match table {
        None => (0, lines.iter().position(header).unwrap_or(lines.len())),
        Some(name) => match lines.iter().position(|l| named(l, name)) {
            Some(i) => (i + 1, lines[i + 1..].iter().position(header).map_or(lines.len(), |j| i + 1 + j)),
            None => {
                let Some(v) = value else { return text.to_string() };
                while lines.last().is_some_and(|l| l.trim().is_empty()) {
                    lines.pop();
                }
                if !lines.is_empty() {
                    lines.push(String::new());
                }
                lines.push(format!("[{name}]"));
                lines.push(format!("{key} = {v}"));
                return lines.join("\n") + "\n";
            }
        },
    };
    let is_key = |l: &String| l.trim_start().strip_prefix(key).is_some_and(|r| r.trim_start().starts_with('='));
    let at = lines[start..end].iter().position(is_key).map(|i| start + i);
    match (at, value) {
        (Some(i), Some(v)) => lines[i] = format!("{key} = {v}"),
        (Some(i), None) => {
            lines.remove(i);
        }
        (None, Some(v)) if table.is_none() => lines.insert(0, format!("{key} = {v}")),
        (None, Some(v)) => {
            let last = lines[start..end].iter().rposition(|l| !l.trim().is_empty()).map_or(start, |i| start + i + 1);
            lines.insert(last, format!("{key} = {v}"));
        }
        (None, None) => return text.to_string(),
    }
    lines.join("\n") + "\n"
}

/// The config in text. A bad `sections` entry is skipped on its own, so a typo there keeps the other keys.
fn parse(text: &str) -> Config {
    let file = config_path().display().to_string();
    let mut table: toml::Table = match text.parse() {
        Ok(t) => t,
        Err(e) => return Config { warnings: vec![format!("Ignoring invalid {file}: {e}")], ..Config::default() },
    };
    let sections = table.remove("sections");
    let mut cfg: Config = toml::Value::Table(table).try_into().unwrap_or_else(|e| Config { warnings: vec![format!("Ignoring invalid {file}: {e}")], ..Config::default() });
    if !WEB_THEMES.contains(&cfg.web_theme.as_str()) {
        cfg.warnings.push(format!("Unknown web_theme '{}' in {file}. Use one of: {}", cfg.web_theme, WEB_THEMES.join(", ")));
        cfg.web_theme = Config::default().web_theme;
    }
    if let Some(v) = sections {
        let Some(list) = v.as_array() else {
            cfg.warnings.push("`sections` must be a list of names".into());
            return cfg;
        };
        cfg.sections = vec![];
        for item in list {
            match SECTIONS.iter().find(|(n, _)| Some(*n) == item.as_str()) {
                Some((_, s)) => cfg.sections.push(*s),
                None => {
                    let names: Vec<&str> = SECTIONS.iter().map(|(n, _)| *n).collect();
                    cfg.warnings.push(format!("Unknown section {item} in {file}. Use one of: {}", names.join(", ")));
                }
            }
        }
    }
    cfg
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sections_in_order() {
        let cfg = parse(r#"sections = ["gitlab-reviews", "workspaces"]"#);
        assert_eq!(cfg.sections, [Section::GitlabReviews, Section::Workspaces]);
        assert!(cfg.gitlab() && cfg.warnings.is_empty());
        assert!(!parse(r#"sections = ["workspaces"]"#).gitlab());
    }

    #[test]
    fn titles_follow_the_names() {
        for (name, section) in SECTIONS {
            let name = name.strip_prefix("gitlab-").unwrap_or(name);
            assert_eq!(section.title(), name.to_uppercase().replace('-', " "));
        }
    }

    #[test]
    fn skips_an_unknown_section_but_keeps_the_rest() {
        let cfg = parse("mouse = false\nsections = [\"reviews\", \"workspaces\"]");
        assert!(!cfg.mouse);
        assert_eq!(cfg.sections, [Section::Workspaces]);
        assert_eq!(cfg.warnings.len(), 1);
        assert!(cfg.warnings[0].contains("\"reviews\""));
    }

    #[test]
    fn sets_and_removes_keys() {
        let t = |s: &str| toml::Value::String(s.into());
        let text = "roots = [\"~/code\"]\n\n[gitlab]\nhost = \"x\"\n";
        let with = with_key(text, Some("web"), "tabs_mode", Some(&t("tree")));
        assert_eq!(with, "roots = [\"~/code\"]\n\n[gitlab]\nhost = \"x\"\n\n[web]\ntabs_mode = \"tree\"\n");
        let with = with_key(&with, Some("web"), "notify_sound", Some(&toml::Value::Boolean(false)));
        assert!(with.ends_with("[web]\ntabs_mode = \"tree\"\nnotify_sound = false\n"));
        let with = with_key(&with, Some("web"), "tabs_mode", None);
        assert!(with.ends_with("[web]\nnotify_sound = false\n"));
        let with = with_key(&with, None, "web_theme", Some(&t("gruvbox")));
        assert!(with.starts_with("web_theme = \"gruvbox\"\nroots"));
        assert_eq!(parse(&with).web.get("notify_sound"), Some(&toml::Value::Boolean(false)));
        assert_eq!(with_key(&with, Some("other"), "x", None), with);
    }

    #[test]
    fn adds_to_the_web_table_before_the_next_one() {
        let text = "[web]\ntabs_mode = \"tree\"\n\n[gitlab]\nhost = \"x\"\n";
        let with = with_key(text, Some("web"), "show_tokens", Some(&toml::Value::Boolean(true)));
        assert_eq!(with, "[web]\ntabs_mode = \"tree\"\nshow_tokens = true\n\n[gitlab]\nhost = \"x\"\n");
    }

    #[test]
    fn falls_back_on_an_unknown_web_theme() {
        assert_eq!(parse(r#"web_theme = "gruvbox""#).web_theme, "gruvbox");
        let cfg = parse(r#"web_theme = "solarized""#);
        assert_eq!(cfg.web_theme, "jugglr");
        assert_eq!(cfg.warnings.len(), 1);
    }
}
