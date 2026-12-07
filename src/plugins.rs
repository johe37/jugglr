//! The web app's plugins: parts not every user has, such as GitLab. Each needs a tool, and is off until the user turns it on.

use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// Plugin id, the tool it needs, and the arguments that print the tool's version.
const PLUGINS: [(&str, &str, &[&str]); 3] = [("gitlab", "glab", &["--version"]), ("github", "gh", &["--version"]), ("glci", "glci", &["version"])];

/// The `plugins` key of config.toml's `[web]` table: a comma-separated list of the plugins that are on.
pub fn on(id: &str) -> bool {
    crate::config::current().web.get("plugins").and_then(|v| v.as_str()).is_some_and(|s| s.split(',').any(|x| x.trim() == id))
}

#[derive(Clone)]
struct Probe {
    at: Instant,
    found: bool,
    version: Option<String>,
}

static PROBES: LazyLock<Mutex<HashMap<&'static str, Probe>>> = LazyLock::new(Default::default);
static BUSY: LazyLock<Mutex<Vec<&'static str>>> = LazyLock::new(Default::default);

/// The tool's state, checked again in the background now and then, so installing it needs no restart.
fn probe(tool: &'static str, args: &'static [&'static str]) -> Option<Probe> {
    let cached = PROBES.lock().unwrap().get(tool).cloned();
    if cached.as_ref().is_none_or(|p| p.at.elapsed() > Duration::from_secs(60)) {
        let mut busy = BUSY.lock().unwrap();
        if !busy.contains(&tool) {
            busy.push(tool);
            std::thread::spawn(move || {
                let bin = if tool == "glci" { crate::ci::program().map(|p| p.to_string_lossy().into_owned()) } else { Some(tool.to_string()) };
                let out = bin.and_then(|b| std::process::Command::new("timeout").arg("5").arg(b).args(args).stdin(std::process::Stdio::null()).output().ok());
                // timeout exits 127 when it cannot find the program.
                let found = out.as_ref().is_some_and(|o| o.status.code() != Some(127));
                // glci prints its version on stderr.
                let version = out.filter(|o| o.status.success()).and_then(|o| {
                    let text = format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
                    text.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ").trim_end_matches(" ()").to_string()).find(|l| !l.is_empty())
                });
                PROBES.lock().unwrap().insert(tool, Probe { at: Instant::now(), found, version });
                BUSY.lock().unwrap().retain(|t| *t != tool);
            });
        }
    }
    cached
}

pub fn state() -> Value {
    PLUGINS
        .iter()
        .map(|(id, tool, args)| {
            let p = probe(tool, args);
            (id.to_string(), json!({"on": on(id), "tool": tool, "checked": p.is_some(), "found": p.as_ref().is_some_and(|p| p.found), "version": p.and_then(|p| p.version)}))
        })
        .collect::<serde_json::Map<_, _>>()
        .into()
}
