//! The jugglr desktop app: a launcher that lists this machine and the ssh hosts, and one window
//! per connected host with the hub's web app in it. The connection itself is in jugglr-remote.

mod keys;
// Built everywhere so a Linux build checks it; only macOS shows it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod menu;
mod zoom;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use jugglr_remote::{Connection, Dist, Event, Options, Ports, Target};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_opener::OpenerExt;

struct Live {
    conn: Arc<Connection>,
    port: u16,
    status: &'static str,
    text: String,
}

struct AppState {
    keys: keys::Keys,
    live: Mutex<HashMap<String, Live>>,
    last_host_window: Mutex<Option<String>>,
    ports: Ports,
    dist: Dist,
    control_dir: PathBuf,
    /// Holds `open_at_start` (connect to this machine when the app starts) and `zoom_level`.
    settings: PathBuf,
    /// This run of the app, for the hub to tell its forwards from another app's.
    instance: String,
}

fn client_id(app: &AppHandle, port: u16) -> String {
    format!("{}-{port}", app.state::<AppState>().instance)
}

#[derive(Clone, Serialize)]
struct HostView {
    name: String,
    status: &'static str,
    text: String,
    window: bool,
    local: bool,
    /// A server runs here although the app has no connection to it.
    server: bool,
}

/// This machine's entry in the host list. The space keeps it apart from any ssh host name.
const LOCAL: &str = if cfg!(target_os = "macos") { "This Mac" } else { "This computer" };

fn window_label(port: u16) -> String {
    format!("host-{port}")
}

fn host_list(app: &AppHandle) -> Vec<HostView> {
    let state = app.state::<AppState>();
    let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let live = state.live.lock().unwrap();
    let mut names = vec![LOCAL.to_string()];
    for name in jugglr_remote::hosts(&home).into_iter().chain(state.ports.hosts()).chain(live.keys().cloned()) {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
        .into_iter()
        .map(|name| {
            let local = name == LOCAL;
            match live.get(&name) {
                Some(l) => {
                    let window = app.get_webview_window(&window_label(l.port)).is_some();
                    HostView { status: l.status, text: l.text.clone(), window, local, server: false, name }
                }
                None => {
                    let server = local && jugglr_remote::local_server_running();
                    let text = if server { "The server runs, without a window".into() } else { String::new() };
                    HostView { name, status: "idle", text, window: false, local, server }
                }
            }
        })
        .collect()
}

fn publish(app: &AppHandle) {
    let _ = app.emit_to("main", "hosts", host_list(app));
}

fn bring_forward(w: &WebviewWindow) {
    let _ = w.show();
    let _ = w.unminimize();
    let _ = w.set_focus();
}

fn show_launcher(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        bring_forward(&w);
    }
}

/// A click on the Dock icon goes to the host window last used, and to the launcher only when
/// no host window is open.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn reopen(app: &AppHandle) {
    let last = app.state::<AppState>().last_host_window.lock().unwrap().clone();
    let host = last
        .and_then(|label| app.get_webview_window(&label))
        .or_else(|| app.webview_windows().into_values().find(|w| w.label().starts_with("host-")));
    match host {
        Some(w) => bring_forward(&w),
        None => show_launcher(app),
    }
}

fn set_status(app: &AppHandle, host: &str, status: &'static str, text: String) {
    if let Some(l) = app.state::<AppState>().live.lock().unwrap().get_mut(host) {
        l.status = status;
        l.text = text;
    }
    publish(app);
}

fn on_event(app: &AppHandle, host: &str, port: u16, event: Event) {
    let window = app.get_webview_window(&window_label(port));
    match event {
        Event::Step(text) => set_status(app, host, "connecting", text),
        Event::Connected { url, version } => {
            set_status(app, host, "connected", format!("jugglr {version}"));
            match window {
                // Loading the page again would drop what is typed in it; it only opens its sockets again.
                Some(w) => {
                    let _ = w.set_title(&format!("{host} — jugglr"));
                    nudge(&w);
                }
                None => open_window(app, host, port, &url),
            }
        }
        Event::NoHooks => {
            let _ = app.emit_to("main", "no-hooks", host);
            show_launcher(app);
        }
        Event::Lost { error, retry_in } => {
            set_status(app, host, "reconnecting", format!("{error} — again in {} s", retry_in.as_secs()));
            if let Some(w) = window {
                let _ = w.set_title(&format!("{host} — reconnecting…"));
            }
        }
        Event::Failed(error) => {
            set_status(app, host, "failed", error);
            show_launcher(app);
        }
        Event::Stopped => {}
    }
}

/// Makes the page open its sockets again now, not after its backoff or silence check.
fn nudge(w: &WebviewWindow) {
    let _ = w.eval("window.dispatchEvent(new Event('jugglr-wake'))");
}

/// Instant stops while the computer sleeps and SystemTime does not, on macOS and on Linux.
fn watch_sleep(app: AppHandle) {
    std::thread::spawn(move || loop {
        let (mono, wall) = (Instant::now(), SystemTime::now());
        std::thread::sleep(Duration::from_secs(5));
        let slept = wall.elapsed().unwrap_or_default().saturating_sub(mono.elapsed());
        if slept > Duration::from_secs(10) {
            on_wake(&app);
        }
    });
}

fn on_wake(app: &AppHandle) {
    let state = app.state::<AppState>();
    let ports: Vec<u16> = {
        let live = state.live.lock().unwrap();
        live.values().for_each(|l| l.conn.wake());
        live.values().map(|l| l.port).collect()
    };
    for port in ports {
        if let Some(w) = app.get_webview_window(&window_label(port)) {
            nudge(&w);
        }
    }
}

fn open_window(app: &AppHandle, host: &str, port: u16, url: &str) {
    let Ok(url) = Url::parse(url) else { return };
    let opener = app.clone();
    let links = app.clone();
    let mut keys = app.state::<AppState>().keys.init_script();
    // Over ssh the page links dev servers to the ports this app forwards for it.
    if host != LOCAL {
        keys.push_str(&format!("window.__JUGGLR_CLIENT__ = {:?};", client_id(app, port)));
    }
    let built = WebviewWindowBuilder::new(app, window_label(port), WebviewUrl::External(url))
        .title(format!("{host} — jugglr"))
        .inner_size(1400.0, 900.0)
        .initialization_script(keys)
        .on_page_load(|w, load| {
            if load.event() == tauri::webview::PageLoadEvent::Finished {
                w.app_handle().state::<AppState>().keys.send(&w);
            }
        })
        // The window shows only its hub; links to GitLab and the like go to the browser.
        .on_navigation(move |url| {
            let ours = url.host_str() == Some("127.0.0.1") && url.port() == Some(port);
            if let (true, Some(how)) = (ours, zoom::request(url)) {
                zoom::step(&opener, &how);
                return false;
            }
            if !ours && url.scheme() != "about" {
                let _ = opener.opener().open_url(url.as_str(), None::<&str>);
            }
            ours || url.scheme() == "about"
        })
        .on_new_window(move |url, _| {
            let _ = links.opener().open_url(url.as_str(), None::<&str>);
            tauri::webview::NewWindowResponse::Deny
        })
        .build();
    match built {
        Ok(w) => {
            zoom::apply(app, &w);
            publish(app);
            // Else the launcher comes forward with the host window each time the app is activated.
            // Only macOS can bring it back: from the Dock or the menu.
            if let (true, Some(main)) = (cfg!(target_os = "macos"), app.get_webview_window("main")) {
                let _ = main.hide();
            }
            let app = app.clone();
            let host = host.to_string();
            w.on_window_event(move |e| {
                if matches!(e, WindowEvent::Destroyed) {
                    disconnect_host(&app, &host);
                }
            });
        }
        Err(e) => set_status(app, host, "failed", format!("cannot open a window: {e}")),
    }
}

fn disconnect_host(app: &AppHandle, host: &str) {
    let live = app.state::<AppState>().live.lock().unwrap().remove(host);
    if let Some(l) = live {
        // Stopping waits for ssh; the window must not wait for it.
        std::thread::spawn(move || l.conn.stop());
        if let Some(w) = app.get_webview_window(&window_label(l.port)) {
            let _ = w.destroy();
        }
    }
    publish(app);
}

#[tauri::command]
fn hosts(app: AppHandle) -> Vec<HostView> {
    host_list(&app)
}

#[tauri::command]
fn connect(app: AppHandle, host: String) -> Result<(), String> {
    let host = host.trim().to_string();
    if host != LOCAL && (host.is_empty() || host.starts_with('-') || host.contains(char::is_whitespace)) {
        return Err("Write a host name from ~/.ssh/config or user@host".into());
    }
    let state = app.state::<AppState>();
    {
        let live = state.live.lock().unwrap();
        if let Some(l) = live.get(&host).filter(|l| l.status != "failed") {
            show_window(&app, l.port);
            return Ok(());
        }
    }
    let port = state.ports.port(&host)?;
    let handle = app.clone();
    let name = host.clone();
    let target = match host.as_str() {
        LOCAL => Target::Local,
        _ => Target::Ssh { host: host.clone(), ssh: ssh_binary(), control_dir: state.control_dir.clone() },
    };
    let conn = Arc::new(Connection::open(
        Options {
            target,
            port,
            client: client_id(&app, port),
            dist: state.dist.clone(),
        },
        move |e| on_event(&handle, &name, port, e),
    ));
    let old = state.live.lock().unwrap().insert(host, Live { conn, port, status: "connecting", text: String::new() });
    if let Some(old) = old {
        std::thread::spawn(move || old.conn.stop());
    }
    publish(&app);
    Ok(())
}

fn show_window(app: &AppHandle, port: u16) {
    if let Some(w) = app.get_webview_window(&window_label(port)) {
        bring_forward(&w);
    }
}

#[tauri::command]
fn show(app: AppHandle, host: String) {
    let port = app.state::<AppState>().live.lock().unwrap().get(&host).map(|l| l.port);
    if let Some(port) = port {
        show_window(&app, port);
    }
}

#[tauri::command]
fn disconnect(app: AppHandle, host: String) {
    disconnect_host(&app, &host);
}

/// The host that a host window shows.
fn host_of_window(app: &AppHandle, label: &str) -> Option<String> {
    let state = app.state::<AppState>();
    let live = state.live.lock().unwrap();
    live.iter().find(|(_, l)| window_label(l.port) == label).map(|(h, _)| h.clone())
}

fn live_conn(app: &AppHandle, host: &str) -> Option<Arc<Connection>> {
    app.state::<AppState>().live.lock().unwrap().get(host).map(|l| Arc::clone(&l.conn))
}

#[tauri::command]
async fn restart_server(app: AppHandle, host: String) -> Result<(), String> {
    let conn = live_conn(&app, &host).ok_or("not connected")?;
    set_status(&app, &host, "reconnecting", "Restarting the server".into());
    conn.restart_server()
}

/// Workspaces and agents keep running; only the web server stops.
#[tauri::command]
async fn stop_server(app: AppHandle, host: String) -> Result<(), String> {
    let result = match live_conn(&app, &host) {
        Some(conn) => {
            let result = conn.stop_server();
            disconnect_host(&app, &host);
            result
        }
        None if host == LOCAL => jugglr_remote::stop_local_server(),
        None => Err("not connected".into()),
    };
    publish(&app);
    result
}

#[tauri::command]
async fn install_hooks(app: AppHandle, host: String) -> Result<(), String> {
    live_conn(&app, &host).ok_or("not connected")?.install_hooks()
}

fn read_settings(path: &PathBuf) -> serde_json::Value {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_else(|| serde_json::json!({}))
}

#[tauri::command]
fn open_at_start(app: AppHandle) -> bool {
    read_settings(&app.state::<AppState>().settings)["open_at_start"].as_bool().unwrap_or(false)
}

#[tauri::command]
fn set_open_at_start(app: AppHandle, on: bool) -> Result<(), String> {
    let path = &app.state::<AppState>().settings;
    let mut settings = read_settings(path);
    settings["open_at_start"] = on.into();
    std::fs::write(path, settings.to_string()).map_err(|e| format!("{}: {e}", path.display()))
}

/// A Mac app started from the Dock gets a short PATH; ssh is always in /usr/bin there.
fn ssh_binary() -> PathBuf {
    let system = PathBuf::from("/usr/bin/ssh");
    if system.exists() { system } else { PathBuf::from("ssh") }
}

/// Short and private: ssh's control sockets must fit in about 100 bytes.
fn control_dir() -> PathBuf {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};
    let uid = std::env::var_os("HOME").and_then(|h| std::fs::metadata(h).ok()).map(|m| m.uid()).unwrap_or(0);
    let dir = PathBuf::from(format!("/tmp/jugglr-app-{uid}"));
    let _ = std::fs::DirBuilder::new().mode(0o700).create(&dir);
    dir
}

/// The jugglr binaries to install, here or on hosts. A dev build takes them from the output of
/// scripts/build-linux.sh and scripts/build-macos.sh.
fn dist_dir(app: &AppHandle) -> PathBuf {
    if let Some(dir) = std::env::var_os("JUGGLR_DIST") {
        return dir.into();
    }
    if cfg!(debug_assertions) {
        return PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/dist");
    }
    app.path().resource_dir().map(|d| d.join("dist")).unwrap_or_default()
}

fn main() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build).on_menu_event(menu::on_event);
    let app = builder
        .setup(|app| {
            let config = app.path().app_config_dir()?;
            app.manage(AppState {
                settings: config.join("settings.json"),
                keys: keys::Keys::new(config.clone()),
                live: Mutex::default(),
                last_host_window: Mutex::default(),
                ports: Ports::new(config.join("ports.json")),
                dist: Dist { dir: dist_dir(app.handle()) },
                control_dir: control_dir(),
                instance: format!("{:x}", SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default().as_nanos() as u64 ^ u64::from(std::process::id())),
            });
            keys::watch(app.handle().clone());
            watch_sleep(app.handle().clone());
            if open_at_start(app.handle().clone()) {
                // A failure shows in the launcher.
                let _ = connect(app.handle().clone(), LOCAL.into());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let (true, WindowEvent::Focused(true)) = (window.label().starts_with("host-"), event) {
                *window.state::<AppState>().last_host_window.lock().unwrap() = Some(window.label().to_string());
            }
            // On macOS the app lives on without windows; the Dock icon or ⌘⇧H brings the launcher back.
            if let (true, "main", WindowEvent::CloseRequested { api, .. }) = (cfg!(target_os = "macos"), window.label(), event) {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![hosts, connect, show, disconnect, restart_server, stop_server, install_hooks, open_at_start, set_open_at_start])
        .build(tauri::generate_context!())
        .expect("cannot start jugglr");
    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => reopen(app),
        RunEvent::Exit => {
            let state = app.state::<AppState>();
            for (_, l) in state.live.lock().unwrap().drain() {
                l.conn.stop();
            }
        }
        _ => {}
    });
}
