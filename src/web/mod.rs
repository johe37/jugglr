//! `jugglr web`: the hub as a web app on localhost.

mod actions;
mod ci;
mod compose;
mod conversation;
mod memory;
pub mod daemon;
mod model;
mod now;
mod review;
mod schedule;
mod skills;
mod term;

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::mpsc::Sender;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, Uri, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Json, Response};
use axum::routing::{get, post};
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use rust_embed::Embed;
use serde_json::{Value, json};
use tokio::sync::{broadcast, watch};

use crate::config::{Config, state_dir};
use crate::snapshot::{Cmd, Snapshot};

#[derive(Embed)]
#[folder = "web/dist"]
struct Assets;

const COOKIE: &str = "jugglr";

type Parts = Vec<(String, Arc<str>)>;

pub struct Hub {
    snap: RwLock<Snapshot>,
    cmd: Mutex<Sender<Cmd>>,
    token: String,
    /// None behind a Unix socket: the tunnel to it may use any local port.
    port: Option<u16>,
    /// The state's top-level fields as JSON, so a page gets only the fields that changed.
    state: watch::Sender<Arc<Parts>>,
    /// Toasts for every open page: notices from background jobs.
    events: broadcast::Sender<Arc<str>>,
    asked: AtomicU64,
    /// The RefreshFor number the published state answers.
    served: watch::Sender<u64>,
    /// Open /api/events sockets: the collector slows down without any.
    viewers: Mutex<usize>,
}

impl Hub {
    fn refresh(&self) {
        let _ = self.cmd.lock().unwrap().send(Cmd::Refresh);
    }

    /// Wait until the page has state that shows everything done so far, or a second passed.
    async fn fresh(&self) {
        let n = self.asked.fetch_add(1, Ordering::Relaxed) + 1;
        let mut served = self.served.subscribe();
        let _ = self.cmd.lock().unwrap().send(Cmd::RefreshFor(n));
        let _ = tokio::time::timeout(Duration::from_secs(1), served.wait_for(|s| *s >= n)).await;
    }

    /// Tell the pages where a long action is; key is the one the page waits on, such as `checkout:<mr>`.
    fn progress(&self, key: &str, step: &str, pct: Option<u8>) {
        let _ = self.events.send(Arc::from(json!({"type": "progress", "key": key, "step": step, "pct": pct}).to_string()));
    }

    fn snapshot(&self) -> std::sync::RwLockReadGuard<'_, Snapshot> {
        self.snap.read().unwrap()
    }

    fn viewer(self: &Arc<Self>) -> Viewer {
        let mut n = self.viewers.lock().unwrap();
        *n += 1;
        if *n == 1 {
            let _ = self.cmd.lock().unwrap().send(Cmd::Viewed(true));
        }
        Viewer(Arc::clone(self))
    }
}

/// One open page; dropped when its socket closes.
struct Viewer(Arc<Hub>);

impl Drop for Viewer {
    fn drop(&mut self) {
        let mut n = self.0.viewers.lock().unwrap();
        *n -= 1;
        if *n == 0 {
            let _ = self.0.cmd.lock().unwrap().send(Cmd::Viewed(false));
        }
    }
}

/// The token stays the same across restarts, so a bookmarked link keeps working.
pub(crate) fn token() -> Result<String, String> {
    let path = state_dir().join("web-token");
    if let Ok(t) = std::fs::read_to_string(&path) {
        let t = t.trim();
        if t.len() >= 32 && t.chars().all(|c| c.is_ascii_hexdigit()) {
            return Ok(t.to_string());
        }
    }
    let mut bytes = [0u8; 24];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| {
            use std::io::Read;
            f.read_exact(&mut bytes)
        })
        .map_err(|e| format!("cannot make a token from /dev/urandom: {e}"))?;
    let t: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let _ = std::fs::create_dir_all(state_dir());
    use std::os::unix::fs::OpenOptionsExt;
    if let Ok(mut f) = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&path) {
        use std::io::Write;
        let _ = f.write_all(t.as_bytes());
    }
    Ok(t)
}

pub enum Listen {
    Tcp(u16),
    Socket(PathBuf),
}

pub fn run(mut cfg: Config, listen: Listen, open: bool) -> ExitCode {
    let token = match token() {
        Ok(t) => t,
        Err(e) => {
            eprintln!("jugglr: {e}");
            return ExitCode::FAILURE;
        }
    };
    cfg.passive = true;
    term::sweep();
    let screens = Arc::default();
    let (cmd, snaps) = crate::snapshot::spawn(cfg.clone(), screens);
    let (state_tx, _) = watch::channel::<Arc<Parts>>(Arc::default());
    let (events, _) = broadcast::channel(64);

    let rt = match tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("jugglr: {e}");
            return ExitCode::FAILURE;
        }
    };
    rt.block_on(async move {
        let listener = match bind(&listen).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("jugglr: {e}");
                return ExitCode::FAILURE;
            }
        };
        let port = match &listener {
            Listener::Tcp(l) => l.local_addr().ok().map(|a| a.port()),
            Listener::Socket(_) => None,
        };
        let hub = Arc::new(Hub { snap: RwLock::default(), cmd: Mutex::new(cmd), token, port, state: state_tx, events, asked: AtomicU64::new(0), served: watch::channel(0).0, viewers: Mutex::new(0) });

        crate::machine::start();
        schedule::spawn(Arc::clone(&hub));
        let bridge = Arc::clone(&hub);
        std::thread::spawn(move || {
            for snap in snaps {
                let state = model::state(&snap, &cfg);
                for (text, error) in &snap.notices {
                    let _ = bridge.events.send(Arc::from(json!({"type": "notice", "text": text, "error": error}).to_string()));
                }
                let served = snap.served;
                *bridge.snap.write().unwrap() = snap;
                let Value::Object(fields) = state else { continue };
                let parts: Parts = fields.into_iter().map(|(k, v)| (k, Arc::from(v.to_string()))).collect();
                bridge.state.send_if_modified(|cur| {
                    let changed = **cur != parts;
                    if changed {
                        *cur = Arc::new(parts);
                    }
                    changed
                });
                bridge.served.send_replace(served);
            }
            // The collector only stops when it panicked; the page would show frozen state.
            eprintln!("jugglr: the state collector stopped");
            std::process::exit(1);
        });

        let url = match (port, &listen) {
            (Some(port), _) => format!("http://127.0.0.1:{port}/?token={}", hub.token),
            (None, Listen::Socket(path)) => format!("unix:{}", path.display()),
            (None, Listen::Tcp(_)) => unreachable!(),
        };
        println!("jugglr runs at {url}");
        println!("Press Ctrl+C to stop. Workspaces and agents keep running.");
        if open && port.is_some() {
            let _ = std::process::Command::new(crate::procs::OPENER).arg(&url).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn();
        }

        let app = Router::new()
            .route("/api/events", get(events_ws))
            .route("/api/action", post(action))
            .route("/api/dirs", get(dirs))
            .route("/api/conversation", get(conversation))
            .route("/api/sessions", get(sessions))
            .route("/api/complete", get(compose::complete))
            .route("/api/complete/dir", get(compose::entries))
            .route("/api/upload", post(compose::upload).layer(DefaultBodyLimit::max(20 * 1024 * 1024)))
            .route("/api/diff", get(diff))
            .route("/api/commits", get(commits))
            .route("/api/commits/files", get(commit_files))
            .route("/api/branches", get(branches))
            .route("/api/prompts", get(prompts))
            .route("/api/commits/review_prompt", get(commit_review_prompt))
            .route("/api/files", get(files))
            .route("/api/file", get(file))
            .route("/api/memory", get(memory))
            .route("/api/skills", get(skills_list))
            .route("/api/schedule/next", get(schedule_next))
            .route("/api/timeline", get(timeline))
            .route("/api/insights", get(insights))
            .route("/api/now", get(now::now))
            .route("/api/host-history", get(now::history))
            .route("/api/mr/changes", get(review::mr_changes))
            .route("/api/mr/drafts", get(review::mr_drafts))
            .route("/api/mr/review_prompt", get(review::mr_review_prompt))
            .route("/api/mr/job", get(review::mr_job))
            .route("/api/mr/pipelines", get(review::mr_pipelines))
            .route("/api/mr/pipeline", get(review::mr_pipeline))
            .route("/api/term", get(term::upgrade))
            .route("/api/ci/pipelines", get(ci::pipelines))
            .route("/api/ci/pipeline", get(ci::pipeline))
            .route("/api/ci/log", get(ci::log))
            .route("/api/ci/preview", post(ci::preview))
            .route("/api/ci/presets", get(ci::presets))
            .route("/api/ci/doctor", get(ci::doctor))
            .route("/api/ci/runner", get(ci::runner))
            .route("/api/ci/lint", get(ci::lint))
            .route("/api/ci/artifacts", get(ci::artifacts))
            .route("/api/ci/artifacts/download", get(ci::download))
            .fallback(asset)
            .layer(middleware::from_fn_with_state(Arc::clone(&hub), guard))
            .with_state(hub);
        let served = match listener {
            Listener::Tcp(l) => axum::serve(l, app).with_graceful_shutdown(shutdown()).await,
            Listener::Socket(l) => {
                let served = axum::serve(l, app).with_graceful_shutdown(shutdown()).await;
                if let Listen::Socket(path) = &listen {
                    daemon::forget(path);
                }
                served
            }
        };
        if let Err(e) = served {
            eprintln!("jugglr: {e}");
            return ExitCode::FAILURE;
        }
        ExitCode::SUCCESS
    })
}

enum Listener {
    Tcp(tokio::net::TcpListener),
    Socket(tokio::net::UnixListener),
}

async fn bind(listen: &Listen) -> Result<Listener, String> {
    match listen {
        Listen::Tcp(port) => tokio::net::TcpListener::bind(("127.0.0.1", *port))
            .await
            .map(Listener::Tcp)
            .map_err(|e| format!("cannot listen on 127.0.0.1:{port}: {e}")),
        Listen::Socket(path) => daemon::bind(path).map(Listener::Socket),
    }
}

/// SIGTERM too: `jugglr server` stops an old server that way after an update.
async fn shutdown() {
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).ok();
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = async { if let Some(t) = term.as_mut() { t.recv().await; } else { std::future::pending::<()>().await } } => {}
    }
}

/// Browsers share cookies across ports. Behind a socket, each tunnel has its own port, so the name holds it:
/// two hosts open in one browser keep their own tokens.
fn cookie_name(host: &str, port: Option<u16>) -> String {
    match (port, host.rsplit_once(':')) {
        (None, Some((_, p))) => format!("{COOKIE}_{p}"),
        _ => COOKIE.to_string(),
    }
}

fn cookie_token<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|kv| kv.trim().strip_prefix(name)?.strip_prefix('='))
}

fn same_token(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Every request must name this server as its host (against DNS rebinding) and carry the token cookie.
/// The link with ?token= sets the cookie. API writes also need a custom header, which a cross-site form cannot send.
async fn guard(State(hub): State<Arc<Hub>>, req: Request, next: Next) -> Response {
    let headers = req.headers();
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    if !host_allowed(host, hub.port) {
        return (StatusCode::FORBIDDEN, "Unknown host").into_response();
    }
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok()) {
        if origin != format!("http://{host}") {
            return (StatusCode::FORBIDDEN, "Cross-origin request").into_response();
        }
    }
    // Chrome fetches the manifest and its icons without cookies when it installs the app. They hold no secrets.
    if is_install_asset(req.uri().path()) {
        return next.run(req).await;
    }
    let name = cookie_name(host, hub.port);
    let query: HashMap<String, String> = req.uri().query().map(|q| url_decode_query(q)).unwrap_or_default();
    if let Some(t) = query.get("token") {
        if !same_token(t, &hub.token) {
            return (StatusCode::UNAUTHORIZED, "Wrong token").into_response();
        }
        let cookie = format!("{name}={}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000", hub.token);
        return Response::builder()
            .status(StatusCode::SEE_OTHER)
            .header(header::LOCATION, local_path(req.uri().path()))
            .header(header::SET_COOKIE, cookie)
            .body(Body::empty())
            .unwrap();
    }
    if !cookie_token(headers, &name).is_some_and(|t| same_token(t, &hub.token)) {
        return (StatusCode::UNAUTHORIZED, [(header::CONTENT_TYPE, "text/html; charset=utf-8")], LOCKED).into_response();
    }
    if req.method() == axum::http::Method::POST && headers.get("x-jugglr").is_none() {
        return (StatusCode::FORBIDDEN, "Missing header").into_response();
    }
    next.run(req).await
}

/// The path as a redirect target on this server: `//host` would leave it.
fn local_path(path: &str) -> String {
    format!("/{}", path.trim_start_matches(['/', '\\']))
}

/// A loopback name with our port. Behind a socket any port will do: the tunnel picks it on the client.
fn host_allowed(host: &str, port: Option<u16>) -> bool {
    let Some((name, p)) = host.rsplit_once(':') else { return false };
    let Ok(p) = p.parse::<u16>() else { return false };
    matches!(name, "127.0.0.1" | "localhost" | "[::1]") && port.is_none_or(|port| port == p)
}

fn is_install_asset(path: &str) -> bool {
    let public = path == "/manifest.webmanifest" || path.strip_prefix("/icons/").is_some_and(|f| !f.is_empty() && !f.contains('/'));
    // Unknown paths fall back to index.html, which must stay behind the token.
    public && Assets::get(&path[1..]).is_some()
}

const LOCKED: &str = "<!doctype html><meta charset=utf-8><title>jugglr</title><body style=\"font:15px system-ui;background:#0b0d12;color:#c9d1e0;display:grid;place-items:center;height:100vh;margin:0\"><div style=\"max-width:28rem;text-align:center\"><h1 style=\"font-size:18px;color:#fff\">jugglr is locked</h1><p>Open the link that <code>jugglr web</code> printed in your terminal. It holds the key to this page.</p></div>";

fn url_decode_query(q: &str) -> HashMap<String, String> {
    q.split('&')
        .filter_map(|kv| kv.split_once('=').or(Some((kv, ""))))
        .map(|(k, v)| (decode(k), decode(v)))
        .collect()
}

fn decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match (bytes[i], hex) {
            (b'+', _) => out.push(b' '),
            (b'%', Some(b)) => {
                out.push(b);
                i += 2;
            }
            (b, _) => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Markdown from transcripts and GitLab goes into the page as HTML; this keeps any script it slips in from running.
/// data: is for the favicon drawn with a badge, inline styles for xterm and Solid.
const CSP: &str = "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'; worker-src 'self' blob:";

async fn asset(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let (file, path) = match Assets::get(path) {
        Some(f) if !path.is_empty() => (f, path),
        // Client-side routes all load the app.
        _ => match Assets::get("index.html") {
            Some(f) => (f, "index.html"),
            None => return (StatusCode::NOT_FOUND, "The web app was not built into this binary").into_response(),
        },
    };
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    // Vite puts a content hash in every asset name.
    let cache = if path.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    let mut res = Response::builder()
        .header(header::CONTENT_TYPE, HeaderValue::from_str(mime.as_ref()).unwrap())
        .header(header::CACHE_CONTROL, cache)
        .header("x-content-type-options", "nosniff")
        .header("referrer-policy", "no-referrer");
    if mime == mime_guess::mime::TEXT_HTML {
        res = res.header(header::CONTENT_SECURITY_POLICY, CSP);
    }
    res.body(Body::from(file.data.into_owned())).unwrap()
}

async fn events_ws(ws: WebSocketUpgrade, State(hub): State<Arc<Hub>>) -> Response {
    ws.on_upgrade(move |socket| stream_events(socket, hub))
}

async fn stream_events(socket: WebSocket, hub: Arc<Hub>) {
    let _viewer = hub.viewer();
    let (mut tx, mut rx) = socket.split();
    let mut state = hub.state.subscribe();
    let mut events = hub.events.subscribe();
    let mut sent = HashMap::new();
    let first = state.borrow_and_update().clone();
    if let Some(text) = state_message(&first, &mut sent) {
        if tx.send(Message::Text(text.into())).await.is_err() {
            return;
        }
    }
    // The page reconnects when it hears nothing for a while, e.g. after the laptop slept.
    let mut ping = tokio::time::interval(Duration::from_secs(20));
    ping.tick().await;
    loop {
        tokio::select! {
            _ = ping.tick() => {
                if tx.send(Message::Text(r#"{"type":"ping"}"#.into())).await.is_err() {
                    return;
                }
            }
            changed = state.changed() => {
                if changed.is_err() {
                    return;
                }
                let parts = state.borrow_and_update().clone();
                let Some(text) = state_message(&parts, &mut sent) else { continue };
                if tx.send(Message::Text(text.into())).await.is_err() {
                    return;
                }
            }
            ev = events.recv() => {
                if let Ok(text) = ev {
                    if tx.send(Message::Text((*text).into())).await.is_err() {
                        return;
                    }
                }
            }
            msg = rx.next() => {
                match msg {
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return,
                    // The page asks for a fresh look, e.g. when it becomes visible again.
                    Some(Ok(Message::Text(t))) if t.as_str() == "refresh" => hub.refresh(),
                    // The directory the page shows, so the hub UI keeps a Claude ready there.
                    Some(Ok(Message::Text(t))) if t.starts_with("focus:") => {
                        let path = t["focus:".len()..].to_string();
                        tokio::task::spawn_blocking(move || {
                            if std::path::Path::new(&path).is_dir() {
                                crate::snapshot::set_web_focus(&path);
                            }
                        });
                    }
                    _ => {}
                }
            }
        }
    }
}

/// The fields that differ from what this page got last; the first message has them all.
fn state_message(parts: &Parts, sent: &mut HashMap<String, Arc<str>>) -> Option<String> {
    let mut out = String::from(r#"{"type":"state","data":{"#);
    let mut any = false;
    for (k, v) in parts {
        if sent.get(k).is_some_and(|s| s == v) {
            continue;
        }
        if any {
            out.push(',');
        }
        any = true;
        out.push_str(&Value::from(k.as_str()).to_string());
        out.push(':');
        out.push_str(v);
        sent.insert(k.clone(), Arc::clone(v));
    }
    any.then(|| out + "}}")
}

async fn action(State(hub): State<Arc<Hub>>, Json(body): Json<Value>) -> Response {
    let parsed: Result<actions::Action, _> = serde_json::from_value(body);
    let act = match parsed {
        Ok(a) => a,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({"ok": false, "error": format!("Bad action: {e}")}))).into_response(),
    };
    let h = Arc::clone(&hub);
    // Keys typed into an agent change nothing the state shows, so the page need not wait for a new snapshot.
    let typed = matches!(act, actions::Action::Reply { .. } | actions::Action::Type { .. } | actions::Action::Interrupt { .. });
    let result = tokio::task::spawn_blocking(move || actions::run(&h, act)).await;
    // The page goes to what the action made as soon as it has the answer, so the state must show it by then.
    if !typed {
        hub.fresh().await;
    }
    match result {
        Ok(Ok(done)) => Json(json!({"ok": true, "message": done.message, "workspace": done.workspace, "window": done.window, "path": done.path, "pipeline": done.pipeline})).into_response(),
        Ok(Err(e)) => (StatusCode::UNPROCESSABLE_ENTITY, Json(json!({"ok": false, "error": e}))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"ok": false, "error": e.to_string()}))).into_response(),
    }
}

async fn dirs(State(hub): State<Arc<Hub>>) -> Json<Value> {
    let snap = hub.snapshot();
    let dirs: Vec<Value> = snap.dirs.iter().map(|(p, repo)| json!([p, repo])).collect();
    // A review checkout is deleted when its workspace closes, but stays among the recent ones.
    let recent: Vec<&String> = snap.recent_dirs.iter().filter(|p| std::path::Path::new(p).is_dir()).collect();
    Json(json!({"dirs": dirs, "recent": recent, "home": crate::config::home()}))
}

async fn conversation(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    // An earlier session, by its id and the workspace it was started in.
    if let Some(id) = q.get("session").cloned() {
        let dir = match known_path(&hub, &q) {
            Ok(p) => p,
            Err(r) => return r,
        };
        let r = tokio::task::spawn_blocking(move || crate::past::find(&dir, &id).map(|p| conversation::read(&p.file, None))).await.ok().flatten();
        return Json(r.unwrap_or_else(|| json!({"items": [], "missing": true}))).into_response();
    }
    let path = {
        let snap = hub.snapshot();
        q.get("agent").and_then(|k| snap.agents.iter().find(|a| &a.key == k)).and_then(|a| a.transcript_file().map(String::from))
    };
    let Some(path) = path else { return Json(json!({"items": [], "missing": true})).into_response() };
    let after = q.get("after").and_then(|a| a.parse().ok());
    let r = tokio::task::spawn_blocking(move || conversation::read(&path, after)).await.unwrap_or_default();
    Json(r).into_response()
}

async fn sessions(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let dir = match known_path(&hub, &q) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let past = tokio::task::spawn_blocking(move || crate::past::list(&dir)).await.unwrap_or_default();
    let snap = hub.snapshot();
    let list: Vec<Value> = past
        .iter()
        .map(|p| {
            let live = snap.agents.iter().find(|a| a.session_id() == Some(p.id.as_str()) && a.status.alive());
            json!({
                "id": p.id,
                "cwd": p.cwd,
                "short_cwd": crate::config::shorten(&p.cwd),
                "title": p.title,
                "first_prompt": p.first_prompt,
                "last_prompt": p.last_prompt,
                "branch": p.branch,
                "model": p.model,
                "turns": p.turns,
                "started": p.started,
                "modified": p.modified,
                "size": p.size,
                "agent": live.map(|a| a.key.clone()),
            })
        })
        .collect();
    Json(json!({"sessions": list})).into_response()
}

/// The path in the query, when it is a directory the hub shows: the page cannot read any repo on the machine.
fn known_path(hub: &Hub, q: &HashMap<String, String>) -> Result<String, Response> {
    let Some(path) = q.get("path").cloned() else { return Err((StatusCode::BAD_REQUEST, "path missing").into_response()) };
    let snap = hub.snapshot();
    if snap.workspaces.iter().any(|w| w.path == path) || snap.agents.iter().any(|a| a.path == path) {
        Ok(path)
    } else {
        Err((StatusCode::NOT_FOUND, "Unknown directory").into_response())
    }
}

async fn diff(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let path = match known_path(&hub, &q) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let file = q.get("file").cloned();
    let commit = q.get("commit").cloned();
    if commit.as_deref().is_some_and(|c| !review::is_sha(c)) {
        return (StatusCode::BAD_REQUEST, "Not a commit").into_response();
    }
    let side = match q.get("stage").map(String::as_str) {
        Some("staged") => model::Side::Staged,
        Some("unstaged") => model::Side::Unstaged,
        _ => model::Side::All,
    };
    let text = tokio::task::spawn_blocking(move || model::diff(&path, file.as_deref(), commit.as_deref(), side)).await.unwrap_or_default();
    Json(json!({"diff": text})).into_response()
}

async fn commits(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let path = match known_path(&hub, &q) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let num = |k: &str, d: usize| q.get(k).and_then(|v| v.parse().ok()).unwrap_or(d);
    let (skip, limit) = (num("skip", 0), num("limit", 50).clamp(1, 500));
    let r = tokio::task::spawn_blocking(move || {
        let lq = model::LogQuery { rev: q.get("rev").map(String::as_str), behind: q.get("behind").is_some_and(|v| v == "1"), search: q.get("q").map(String::as_str), skip, limit };
        model::commits(&path, &lq)
    });
    Json(r.await.unwrap_or_default()).into_response()
}

async fn commit_files(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let path = match known_path(&hub, &q) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let Some(sha) = q.get("sha").filter(|s| review::is_sha(s)).cloned() else { return (StatusCode::BAD_REQUEST, "Not a commit").into_response() };
    Json(tokio::task::spawn_blocking(move || model::commit_files(&path, &sha)).await.unwrap_or_default()).into_response()
}

async fn branches(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let path = match known_path(&hub, &q) {
        Ok(p) => p,
        Err(r) => return r,
    };
    Json(tokio::task::spawn_blocking(move || model::branches(&path)).await.unwrap_or_default()).into_response()
}

async fn commit_review_prompt(Query(q): Query<HashMap<String, String>>) -> Response {
    let var = |k: &str| q.get(k).map(String::as_str).unwrap_or("");
    let vars = ["sha", "short", "title", "author"].map(|k| (k, var(k)));
    Json(serde_json::json!({"prompt": crate::prompts::Kind::Commit.render(q.get("prompt").map(String::as_str), &vars)})).into_response()
}

async fn prompts() -> Response {
    let list: Vec<serde_json::Value> = crate::prompts::KINDS
        .into_iter()
        .map(|k| {
            serde_json::json!({
                "kind": k.id(),
                "label": k.label(),
                "default": k.default_text(),
                "placeholders": k.placeholders(),
                "dir": crate::config::shorten(&k.dir().display().to_string()),
                "variants": k.variants().into_iter().map(|v| serde_json::json!({"name": v.name, "text": v.text, "custom": v.custom})).collect::<Vec<_>>(),
            })
        })
        .collect();
    Json(list).into_response()
}

async fn files(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let path = match known_path(&hub, &q) {
        Ok(p) => p,
        Err(r) => return r,
    };
    Json(tokio::task::spawn_blocking(move || model::files(&path)).await.unwrap_or_default()).into_response()
}

async fn memory(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let path = match known_path(&hub, &q) {
        Ok(p) => p,
        Err(r) => return r,
    };
    Json(tokio::task::spawn_blocking(move || memory::list(&path)).await.unwrap_or_default()).into_response()
}

async fn skills_list(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    if !q.contains_key("path") {
        let repos = known_repos(&hub);
        return Json(tokio::task::spawn_blocking(move || skills::list_all(&repos)).await.unwrap_or_default()).into_response();
    }
    let path = match known_path(&hub, &q) {
        Ok(p) => p,
        Err(r) => return r,
    };
    Json(tokio::task::spawn_blocking(move || skills::list(&path)).await.unwrap_or_default()).into_response()
}

/// The repos under the roots and those of the open workspaces, each once.
fn known_repos(hub: &Hub) -> Vec<String> {
    let snap = hub.snapshot();
    let mut repos: Vec<String> = snap.dirs.iter().filter(|(_, repo)| *repo).map(|(p, _)| p.clone()).collect();
    repos.extend(snap.workspaces.iter().filter(|w| w.git.is_some()).map(|w| w.path.clone()));
    let mut seen = std::collections::HashSet::new();
    repos.retain(|r| seen.insert(crate::tmux::canonical(r)));
    repos
}

async fn schedule_next(Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let mut out = schedule::preview(q.get("when").map_or("", String::as_str));
    out["folder"] = q.get("prompt").map(|p| schedule::folder_for(p)).into();
    Json(out)
}

async fn file(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let path = match known_path(&hub, &q) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let Some(name) = q.get("file").cloned() else { return (StatusCode::BAD_REQUEST, "file missing").into_response() };
    match tokio::task::spawn_blocking(move || model::file(&path, &name)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => (StatusCode::NOT_FOUND, e).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn timeline(State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let hours = q.get("hours").and_then(|h| h.parse::<u64>().ok()).unwrap_or(8).clamp(1, 31 * 24);
    let until = crate::state::now();
    let from = until - hours * 3600;
    let logs = tokio::task::spawn_blocking(move || crate::history::load(from)).await.unwrap_or_default();
    let snap = hub.snapshot();
    let mut lanes: Vec<Value> = logs
        .iter()
        .filter_map(|(id, changes)| {
            let agent = snap.agents.iter().find(|a| a.session_id() == Some(id));
            let alive = agent.is_some_and(|a| a.status.alive());
            let spans = crate::history::spans(changes, from, until, alive);
            let first = spans.first()?.0;
            Some(json!({
                "id": id,
                "agent": agent.map(|a| a.key.clone()),
                "title": agent.map_or_else(|| "Claude".to_string(), |a| a.title()),
                "name": agent.map(|a| a.name()),
                "status": agent.map(|a| model::status(a.status)),
                "first": first,
                "spans": spans.iter().map(|(s, e, st)| json!([s, e, model::status(*st)])).collect::<Vec<_>>(),
            }))
        })
        .collect();
    lanes.sort_by_key(|l| l["first"].as_u64());
    Json(json!({"from": from, "until": until, "lanes": lanes}))
}

async fn insights(Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let days = q.get("days").and_then(|d| d.parse::<u64>().ok()).unwrap_or(30).clamp(1, 3660);
    let from = crate::state::now().saturating_sub(days * 86400);
    Json(
        tokio::task::spawn_blocking(move || {
            let mut r = crate::insights::report(from);
            r["limits"] = json!(crate::usage::history(from));
            r
        })
        .await
        .unwrap_or_default(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_query_values() {
        let q = url_decode_query("window=%4012&cols=80&name=a+b&bad=%zz");
        assert_eq!(q["window"], "@12");
        assert_eq!(q["name"], "a b");
        assert_eq!(q["bad"], "%zz");
    }

    #[test]
    fn finds_the_token_among_cookies() {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_static("other=1; jugglr=abc; x=y"));
        assert_eq!(cookie_token(&h, "jugglr"), Some("abc"));
        h.insert(header::COOKIE, HeaderValue::from_static("jugglrx=abc"));
        assert_eq!(cookie_token(&h, "jugglr"), None);
        h.insert(header::COOKIE, HeaderValue::from_static("jugglr=old; jugglr_7421=abc"));
        assert_eq!(cookie_token(&h, "jugglr_7421"), Some("abc"));
    }

    #[test]
    fn names_the_cookie_by_port_behind_a_socket() {
        assert_eq!(cookie_name("127.0.0.1:7420", Some(7420)), "jugglr");
        assert_eq!(cookie_name("127.0.0.1:7421", None), "jugglr_7421");
    }

    #[test]
    fn opens_only_install_assets() {
        assert!(!is_install_asset("/"));
        assert!(!is_install_asset("/api/events"));
        assert!(!is_install_asset("/icons/"));
        assert!(!is_install_asset("/icons/missing.png"));
        assert!(!is_install_asset("/icons/../index.html"));
        assert_eq!(mime_guess::from_path("manifest.webmanifest").first_or_octet_stream(), "application/manifest+json");
    }

    #[test]
    fn sends_only_changed_fields() {
        let parts = |a: &str, b: &str| vec![("a".to_string(), Arc::from(a)), ("b".to_string(), Arc::from(b))];
        let mut sent = HashMap::new();
        assert_eq!(state_message(&parts("1", "[]"), &mut sent).as_deref(), Some(r#"{"type":"state","data":{"a":1,"b":[]}}"#));
        assert_eq!(state_message(&parts("1", "[]"), &mut sent), None);
        assert_eq!(state_message(&parts("1", "[2]"), &mut sent).as_deref(), Some(r#"{"type":"state","data":{"b":[2]}}"#));
    }

    #[test]
    fn redirects_only_on_this_server() {
        assert_eq!(local_path("/"), "/");
        assert_eq!(local_path("/agents"), "/agents");
        assert_eq!(local_path("//evil.example"), "/evil.example");
        assert_eq!(local_path("/\\evil.example"), "/evil.example");
    }

    #[test]
    fn allows_only_loopback_hosts() {
        assert!(host_allowed("127.0.0.1:7420", Some(7420)));
        assert!(host_allowed("[::1]:7420", Some(7420)));
        assert!(!host_allowed("127.0.0.1:7421", Some(7420)));
        assert!(!host_allowed("127.0.0.1", Some(7420)));
        assert!(!host_allowed("evil.com:7420", Some(7420)));
        assert!(host_allowed("localhost:51234", None));
        assert!(!host_allowed("evil.com:51234", None));
        assert!(!host_allowed("127.0.0.1.evil.com:80", None));
    }

    #[test]
    fn compares_tokens_fully() {
        assert!(same_token("abc", "abc"));
        assert!(!same_token("abc", "abd"));
        assert!(!same_token("abc", "ab"));
    }
}
