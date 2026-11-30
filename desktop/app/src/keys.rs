//! keybindings.json: the user's shortcuts, the same for every host. The page parses it; the app
//! hands it over when a host window loads and again whenever the file changes.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use tauri::{AppHandle, Manager, WebviewWindow};

const TEMPLATE: &str = r#"// jugglr keyboard shortcuts, for every host. Saved changes apply at once.
//
// Bind a key to a command, or to null to remove a default. ⌘/ in a host window lists every
// command with its name and keys. Keys are cmd, ctrl, alt and shift, then one key:
// "cmd+k", "cmd+shift+]", "ctrl+tab", "cmd+alt+left", "f5".
{
  // "cmd+w": null,
  // "cmd+alt+w": "window.close",
}
"#;

pub struct Keys {
    path: PathBuf,
    text: Mutex<String>,
}

impl Keys {
    pub fn new(config_dir: PathBuf) -> Keys {
        let path = config_dir.join("keybindings.json");
        if !path.exists() {
            let _ = std::fs::create_dir_all(&config_dir);
            let _ = std::fs::write(&path, TEMPLATE);
        }
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        Keys { path, text: Mutex::new(text) }
    }

    pub fn path(&self) -> &PathBuf {
        &self.path
    }

    /// Runs before the page's own scripts, so the first key press already has the user's keys.
    pub fn init_script(&self) -> String {
        format!("window.__JUGGLR_DESKTOP__ = {{ keys: {} }};", json_string(&self.text.lock().unwrap()))
    }

    /// A reload runs the script the window was built with; this gives it the file as it is now.
    pub fn send(&self, window: &WebviewWindow) {
        let js = format!("window.__jugglrSetKeys && window.__jugglrSetKeys({})", json_string(&self.text.lock().unwrap()));
        let _ = window.eval(js);
    }
}

fn json_string(s: &str) -> String {
    serde_json::Value::String(s.to_string()).to_string()
}

fn modified(path: &PathBuf) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// Editors save in many ways (rename, truncate, write); the modification time catches them all.
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let keys = app.state::<crate::AppState>().keys.path().clone();
        let mut seen = modified(&keys);
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let now = modified(&keys);
            if now == seen {
                continue;
            }
            seen = now;
            let state = app.state::<crate::AppState>();
            *state.keys.text.lock().unwrap() = std::fs::read_to_string(&keys).unwrap_or_default();
            for (label, window) in app.webview_windows() {
                if label.starts_with("host-") {
                    state.keys.send(&window);
                }
            }
        }
    });
}
