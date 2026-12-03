//! A host for the tests: a home, tmux and jugglr binaries in a directory of their own, on this machine.
//! Needs python3, tar, tmux and the jugglr binary from `cargo build` in the repository root.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::time::Duration;

use jugglr_remote::Event;

pub fn get(port: u16, path: &str, cookie: Option<&str>) -> String {
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    let cookie = cookie.map(|c| format!("Cookie: {c}\r\n")).unwrap_or_default();
    write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{cookie}Connection: close\r\n\r\n").unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    out
}

pub fn next(rx: &Receiver<Event>) -> Event {
    loop {
        match rx.recv_timeout(Duration::from_secs(60)).expect("no event within a minute") {
            Event::Step(_) => continue,
            e => return e,
        }
    }
}

pub fn connected(rx: &Receiver<Event>) -> String {
    match next(rx) {
        Event::Connected { url, .. } => url,
        e => panic!("expected Connected, got {e:?}"),
    }
}

/// Logs in with the URL from `Connected` and returns the cookie.
pub fn log_in(port: u16, url: &str) -> String {
    let path = url.strip_prefix(&format!("http://127.0.0.1:{port}")).unwrap();
    let login = get(port, path, None);
    assert!(login.starts_with("HTTP/1.1 303"), "{login}");
    let cookie = login
        .lines()
        .find_map(|l| l.strip_prefix("set-cookie: "))
        .and_then(|c| c.split(';').next())
        .expect("no cookie")
        .to_string();
    assert!(cookie.starts_with(&format!("jugglr_{port}=")), "{cookie}");
    assert!(get(port, "/", Some(&cookie)).starts_with("HTTP/1.1 200"));
    assert!(get(port, "/", None).starts_with("HTTP/1.1 401"));
    cookie
}

pub struct Host {
    pub root: PathBuf,
    pub home: PathBuf,
    pub dist: PathBuf,
    pub tmux: PathBuf,
}

impl Host {
    /// None when jugglr is not built.
    pub fn new(name: &str) -> Option<Host> {
        let jugglr = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/debug/jugglr");
        if !jugglr.exists() {
            eprintln!("skipped: build jugglr in the repository root first");
            return None;
        }
        // Short: the tmux, control and web sockets live in here.
        let base = std::env::var("XDG_RUNTIME_DIR").map(PathBuf::from).unwrap_or_else(|_| "/tmp".into());
        let root = base.join(format!("jr-{name}-{}", std::process::id()));
        let host = Host { home: root.join("home"), dist: root.join("dist"), tmux: root.join("tmux"), root };
        for d in [&host.home, &host.dist, &host.tmux] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::create_dir_all(host.home.join(".config/jugglr")).unwrap();
        std::fs::write(host.home.join(".config/jugglr/config.toml"), "prewarm = false\nprewarm_claude = false\n").unwrap();
        std::fs::create_dir_all(host.home.join(".claude")).unwrap();
        std::fs::write(host.home.join(".claude/settings.json"), "{}").unwrap();

        let uname = |a| String::from_utf8(std::process::Command::new("uname").arg(a).output().unwrap().stdout).unwrap();
        let archive = match uname("-s").trim() {
            "Darwin" => "jugglr-macos.tar.gz".to_string(),
            _ => format!("jugglr-{}-linux.tar.gz", uname("-m").trim()),
        };
        let st = std::process::Command::new("tar")
            .arg("-czf")
            .arg(host.dist.join(archive))
            .arg("-C")
            .arg(jugglr.parent().unwrap())
            .arg("jugglr")
            .status()
            .unwrap();
        assert!(st.success());
        std::fs::write(host.dist.join("VERSION"), env!("CARGO_PKG_VERSION")).unwrap();
        Some(host)
    }

    pub fn hooks(&self) -> String {
        std::fs::read_to_string(self.home.join(".claude/settings.json")).unwrap()
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        let state = self.home.join(".local/state/jugglr/web-server.json");
        if let Some(pid) = std::fs::read_to_string(state).ok().and_then(|s| {
            let v: serde_json::Value = serde_json::from_str(&s).ok()?;
            v["pid"].as_u64()
        }) {
            let _ = std::process::Command::new("kill").args(["-TERM", &pid.to_string()]).status();
        }
        let _ = std::process::Command::new("tmux").env("TMUX_TMPDIR", &self.tmux).args(["-L", "jugglr", "kill-server"]).output();
        std::thread::sleep(Duration::from_millis(500));
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
