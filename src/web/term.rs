//! A live terminal in the page: a tmux client in a pty, bridged to a WebSocket.
//! Each page terminal attaches to its own grouped session, so it can show another window
//! than your terminal client shows, and closing it never closes the workspace.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use serde::Deserialize;

use super::Hub;
use crate::tmux;

static NEXT: AtomicU32 = AtomicU32::new(1);
const PING_EVERY: std::time::Duration = std::time::Duration::from_secs(30);
const SILENT_MAX: std::time::Duration = std::time::Duration::from_secs(90);

pub async fn upgrade(ws: WebSocketUpgrade, State(hub): State<Arc<Hub>>, Query(q): Query<HashMap<String, String>>) -> Response {
    let Some(window) = q.get("window").cloned() else { return (StatusCode::BAD_REQUEST, "window missing").into_response() };
    let size = |k: &str, d: u16| q.get(k).and_then(|v| v.parse::<u16>().ok()).unwrap_or(d).clamp(4, 1000);
    let (cols, rows) = (size("cols", 120), size("rows", 32));
    let session = hub.snapshot().workspaces.iter().find(|w| w.windows.iter().any(|x| x.window_id == window)).map(|w| w.name.clone());
    let Some(session) = session else { return (StatusCode::NOT_FOUND, "This window is gone").into_response() };
    ws.on_upgrade(move |socket| async move {
        if let Err(e) = serve(&hub, socket, &session, &window, cols, rows).await {
            eprintln!("jugglr: terminal {window}: {e}");
        }
    })
}

#[derive(Deserialize)]
struct Control {
    cols: u16,
    rows: u16,
}

/// Kill the page terminals' sessions a hub left behind when it was killed or crashed.
pub fn sweep() {
    let Ok(list) = tmux::call(&["list-sessions", "-F", "#{session_name}"]) else { return };
    for name in list.lines() {
        let Some(pid) = name.strip_prefix("_web").and_then(|r| r.split_once('-')).and_then(|(p, _)| p.parse::<u32>().ok()) else { continue };
        if pid != std::process::id() && !std::path::Path::new(&format!("/proc/{pid}")).exists() {
            let _ = tmux::call(&["kill-session", "-t", &format!("={name}")]);
        }
    }
}

struct Grouped(String);

impl Drop for Grouped {
    fn drop(&mut self) {
        let name = std::mem::take(&mut self.0);
        tokio::task::spawn_blocking(move || {
            let _ = tmux::call(&["kill-session", "-t", &format!("={name}")]);
        });
    }
}

/// The hub has only two async workers, and a busy tmux would stall them all.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

async fn serve(hub: &Hub, socket: WebSocket, session: &str, window: &str, cols: u16, rows: u16) -> Result<(), String> {
    let name = format!("_web{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
    let (n, s) = (name.clone(), session.to_string());
    blocking(move || tmux::call(&["new-session", "-d", "-s", &n, "-t", &format!("={s}")])).await?;
    let grouped = Grouped(name.clone());
    let (n, w) = (name.clone(), window.to_string());
    blocking(move || {
        // The page has its own window tabs; tmux's bar would only repeat them.
        tmux::call(&["set-option", "-t", &format!("={n}:"), "status", "off"])?;
        tmux::call(&["select-window", "-t", &format!("={n}:{w}")])?;
        // When the window closes, tmux would show the next one of the session here; end instead.
        let gone = format!("if -F '#{{m:*|{w}|*,|#{{W:#{{window_id}}|}}}}' '' 'detach-client -s ={n}'");
        let _ = tmux::call(&["set-hook", "-t", &format!("={n}:"), "session-window-changed", &gone]);
        Ok(())
    })
    .await?;

    let pty = native_pty_system();
    let pair = pty.openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new("tmux");
    // Set only once attached: tmux destroys an unattached session with it right away.
    // It closes the session when the hub dies without running Grouped's drop.
    cmd.args(["-L", tmux::SOCKET_NAME, "attach-session", "-t", &format!("={name}"), ";", "set-option", "-t", &format!("={name}:"), "destroy-unattached", "on"]);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env_remove("TMUX");
    cmd.cwd(crate::config::home());
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let master = pair.master;
    let mut reader = master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = master.take_writer().map_err(|e| e.to_string())?;

    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(64);
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 32 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => return,
                Ok(n) => {
                    if out_tx.blocking_send(buf[..n].to_vec()).is_err() {
                        return;
                    }
                }
            }
        }
    });
    // Writes can block while tmux is busy; keep them off the async workers.
    let (in_tx, in_rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(256);
    std::thread::spawn(move || {
        for data in in_rx {
            if writer.write_all(&data).and_then(|_| writer.flush()).is_err() {
                return;
            }
        }
    });

    let (mut ws_tx, mut ws_rx) = socket.split();
    // A page that went away without closing, e.g. a laptop that slept, would keep the tmux client forever.
    let mut ping = tokio::time::interval(PING_EVERY);
    ping.tick().await;
    let mut heard = tokio::time::Instant::now();
    loop {
        tokio::select! {
            _ = ping.tick() => {
                if heard.elapsed() >= SILENT_MAX || ws_tx.send(Message::Ping(Default::default())).await.is_err() {
                    break;
                }
            }
            out = out_rx.recv() => match out {
                Some(data) => {
                    if ws_tx.send(Message::Binary(data.into())).await.is_err() {
                        break;
                    }
                }
                // tmux exited: the window or the workspace closed. The page should hear that from the state too, now.
                None => {
                    hub.refresh();
                    let _ = ws_tx.send(Message::Close(None)).await;
                    break;
                }
            },
            msg = ws_rx.next() => match msg {
                Some(Ok(Message::Binary(data))) => {
                    heard = tokio::time::Instant::now();
                    // Full only while the writer thread is stuck on a hung tmux; the keys are dropped then.
                    let _ = in_tx.try_send(data.to_vec());
                }
                Some(Ok(Message::Text(text))) => {
                    heard = tokio::time::Instant::now();
                    if let Ok(c) = serde_json::from_str::<Control>(text.as_str()) {
                        let _ = master.resize(PtySize { rows: c.rows.clamp(4, 1000), cols: c.cols.clamp(4, 1000), pixel_width: 0, pixel_height: 0 });
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => heard = tokio::time::Instant::now(),
            },
        }
    }
    let _ = child.kill();
    tokio::task::spawn_blocking(move || {
        let _ = child.wait();
        drop(grouped);
    });
    Ok(())
}
