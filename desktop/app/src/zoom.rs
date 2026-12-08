//! Zoom for the host windows, as in VS Code: each step is 20 %, the level is kept in
//! settings.json, and every host window has the same level. Host windows have no IPC, so the
//! page asks for a step by navigating to `/__jugglr/zoom/<in|out|reset>`, which the app cancels.

use tauri::{AppHandle, Manager, Url, WebviewWindow};

const MIN: i64 = -5;
const MAX: i64 = 8;

fn level(app: &AppHandle) -> i64 {
    crate::read_settings(&app.state::<crate::AppState>().settings)["zoom_level"].as_i64().unwrap_or(0).clamp(MIN, MAX)
}

pub fn apply(app: &AppHandle, window: &WebviewWindow) {
    let _ = window.set_zoom(1.2f64.powi(level(app) as i32));
}

pub fn step(app: &AppHandle, how: &str) {
    let next = match how {
        "in" => level(app) + 1,
        "out" => level(app) - 1,
        "reset" => 0,
        _ => return,
    }
    .clamp(MIN, MAX);
    let path = &app.state::<crate::AppState>().settings;
    let mut settings = crate::read_settings(path);
    settings["zoom_level"] = next.into();
    let _ = std::fs::write(path, settings.to_string());
    for (label, window) in app.webview_windows() {
        if label.starts_with("host-") {
            apply(app, &window);
        }
    }
}

/// The step a page navigation asks for, if it is a zoom request.
pub fn request(url: &Url) -> Option<String> {
    url.path().strip_prefix("/__jugglr/zoom/").map(str::to_string)
}
