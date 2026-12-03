//! `jugglr server`: start the web app behind a Unix socket, detached, for a client that comes over ssh.
//! The client forwards a local port to the socket (`ssh -L 7420:<socket> host`) and reads the line we print.

use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::config::state_dir;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Raise when a client must change to talk to this server.
pub const PROTOCOL: u32 = 1;

/// In the state dir, not $XDG_RUNTIME_DIR: logind removes that when the last ssh session ends.
pub fn socket_path() -> PathBuf {
    state_dir().join("web.sock")
}

fn info_path() -> PathBuf {
    state_dir().join("web-server.json")
}

fn log_path() -> PathBuf {
    state_dir().join("web.log")
}

fn alive(socket: &Path) -> bool {
    UnixStream::connect(socket).is_ok()
}

/// Bind the socket for `jugglr web --socket`, readable only by us.
pub fn bind(path: &Path) -> Result<tokio::net::UnixListener, String> {
    if alive(path) {
        return Err(format!("a server already listens on {}", path.display()));
    }
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::remove_file(path);
    let listener = tokio::net::UnixListener::bind(path).map_err(|e| format!("cannot listen on {}: {e}", path.display()))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).map_err(|e| format!("{}: {e}", path.display()))?;
    let info = json!({"pid": std::process::id(), "version": VERSION, "socket": path});
    let _ = std::fs::write(info_path(), info.to_string());
    Ok(listener)
}

/// Remove what `bind` left, unless a newer server took the socket over already.
pub fn forget(path: &Path) {
    if read_info().is_some_and(|i| i["pid"] == std::process::id()) {
        let _ = std::fs::remove_file(info_path());
        let _ = std::fs::remove_file(path);
    }
}

fn read_info() -> Option<Value> {
    serde_json::from_slice(&std::fs::read(info_path()).ok()?).ok()
}

pub fn run(args: &[String]) -> ExitCode {
    if args.first().map(String::as_str) == Some("stop") {
        return stop();
    }
    match ensure() {
        Ok(line) => {
            println!("{line}");
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("jugglr: {e}");
            ExitCode::FAILURE
        }
    }
}

fn ensure() -> Result<Value, String> {
    let socket = socket_path();
    let running = alive(&socket).then(read_info).flatten();
    let pid = match running {
        Some(info) if info["version"] == VERSION => info["pid"].as_u64().unwrap_or(0),
        old => {
            // A server from an older binary would serve the old page and actions.
            if let Some(pid) = old.and_then(|i| i["pid"].as_u64()) {
                stop_pid(pid, &socket)?;
            }
            start(&socket)?
        }
    };
    Ok(json!({"version": VERSION, "protocol": PROTOCOL, "socket": socket, "token": super::token()?, "pid": pid}))
}

fn stop() -> ExitCode {
    let socket = socket_path();
    let Some(pid) = alive(&socket).then(read_info).flatten().and_then(|i| i["pid"].as_u64()) else {
        println!("The server is not running.");
        return ExitCode::SUCCESS;
    };
    match stop_pid(pid, &socket) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("jugglr: {e}");
            ExitCode::FAILURE
        }
    }
}

fn stop_pid(pid: u64, socket: &Path) -> Result<(), String> {
    let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).status();
    wait(Duration::from_secs(5), || !alive(socket)).then_some(()).ok_or_else(|| format!("the server (pid {pid}) does not stop"))
}

fn start(socket: &Path) -> Result<u64, String> {
    let _ = std::fs::create_dir_all(state_dir());
    let log = std::fs::File::create(log_path()).map_err(|e| format!("{}: {e}", log_path().display()))?;
    let err = log.try_clone().map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // Nothing of ours on the ssh pipes, or ssh waits for the server to exit. Its own process group:
    // no signal meant for the ssh session reaches it.
    let child = Command::new(exe)
        .args(["web", "--no-open", "--socket"])
        .arg(socket)
        .stdin(Stdio::null())
        .stdout(log)
        .stderr(err)
        .process_group(0)
        .spawn()
        .map_err(|e| format!("cannot start the server: {e}"))?;
    if wait(Duration::from_secs(15), || alive(socket)) {
        return Ok(child.id().into());
    }
    let log = std::fs::read_to_string(log_path()).unwrap_or_default();
    Err(format!("the server did not start:\n{}", log.trim()))
}

fn wait(limit: Duration, done: impl Fn() -> bool) -> bool {
    let start = Instant::now();
    while start.elapsed() < limit {
        if done() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    done()
}
