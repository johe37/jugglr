//! The whole connection against this machine as the host, through tests/fake_ssh.py.
//! Needs python3, tar, tmux and the jugglr binary from `cargo build` in the repository root.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, channel};
use std::time::Duration;

use jugglr_remote::{Connection, Dist, Event, Options, Ports};

fn get(port: u16, path: &str, cookie: Option<&str>) -> String {
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    let cookie = cookie.map(|c| format!("Cookie: {c}\r\n")).unwrap_or_default();
    write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n{cookie}Connection: close\r\n\r\n").unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    out
}

fn next(rx: &Receiver<Event>) -> Event {
    loop {
        match rx.recv_timeout(Duration::from_secs(60)).expect("no event within a minute") {
            Event::Step(_) => continue,
            e => return e,
        }
    }
}

fn connected(rx: &Receiver<Event>) -> String {
    match next(rx) {
        Event::Connected { url, .. } => url,
        e => panic!("expected Connected, got {e:?}"),
    }
}

struct Cleanup(PathBuf);

impl Drop for Cleanup {
    fn drop(&mut self) {
        let state = self.0.join("home/.local/state/jugglr/web-server.json");
        if let Some(pid) = std::fs::read_to_string(state).ok().and_then(|s| {
            let v: serde_json::Value = serde_json::from_str(&s).ok()?;
            v["pid"].as_u64()
        }) {
            let _ = std::process::Command::new("kill").args(["-TERM", &pid.to_string()]).status();
        }
        let _ = std::process::Command::new("tmux").env("TMUX_TMPDIR", self.0.join("tmux")).args(["-L", "jugglr", "kill-server"]).output();
        std::thread::sleep(Duration::from_millis(500));
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn installs_starts_forwards_and_reconnects() {
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
    let jugglr = manifest.join("../../target/debug/jugglr");
    if !jugglr.exists() {
        eprintln!("skipped: build jugglr in the repository root first");
        return;
    }
    // Short: the tmux, control and web sockets live in here.
    let base = std::env::var("XDG_RUNTIME_DIR").map(PathBuf::from).unwrap_or_else(|_| "/tmp".into());
    let root = base.join(format!("jr-{}", std::process::id()));
    let _cleanup = Cleanup(root.clone());
    let (home, dist, ctl, tmux) = (root.join("home"), root.join("dist"), root.join("ctl"), root.join("tmux"));
    for d in [&home, &dist, &ctl, &tmux] {
        std::fs::create_dir_all(d).unwrap();
    }
    std::fs::create_dir_all(home.join(".config/jugglr")).unwrap();
    std::fs::write(home.join(".config/jugglr/config.toml"), "prewarm = false\nprewarm_claude = false\n").unwrap();
    std::fs::create_dir_all(home.join(".claude")).unwrap();
    std::fs::write(home.join(".claude/settings.json"), "{}").unwrap();

    let arch = String::from_utf8(std::process::Command::new("uname").arg("-m").output().unwrap().stdout).unwrap();
    let st = std::process::Command::new("tar")
        .arg("-czf")
        .arg(dist.join(format!("jugglr-{}-linux.tar.gz", arch.trim())))
        .arg("-C")
        .arg(jugglr.parent().unwrap())
        .arg("jugglr")
        .status()
        .unwrap();
    assert!(st.success());
    std::fs::write(dist.join("VERSION"), env!("CARGO_PKG_VERSION")).unwrap();

    let ssh = root.join("ssh");
    std::fs::write(
        &ssh,
        format!(
            "#!/bin/sh\nexec env -u TMUX -u TMUX_PANE -u XDG_STATE_HOME -u XDG_CONFIG_HOME -u XDG_CACHE_HOME \
             HOME={} TMUX_TMPDIR={} SHELL=/bin/sh python3 {} \"$@\"\n",
            home.display(),
            tmux.display(),
            manifest.join("tests/fake_ssh.py").display()
        ),
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();

    let port = Ports::new(root.join("ports.json")).port("devbox").unwrap();
    let (tx, rx) = channel();
    let tx = std::sync::Mutex::new(tx);
    let conn = Connection::open(
        Options { host: "devbox".into(), port, dist: Dist { dir: dist }, ssh, control_dir: ctl.clone() },
        move |e| {
            let _ = tx.lock().unwrap().send(e);
        },
    );

    let url = connected(&rx);
    assert_eq!(next(&rx), Event::NoHooks);
    assert!(home.join(".jugglr/bin/jugglr").exists());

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

    // A dropped connection: the master dies, and the connection comes back on the same port.
    let pid = std::fs::read_to_string(ctl.join(format!("{port}.pid"))).unwrap();
    std::process::Command::new("kill").arg(pid.trim()).status().unwrap();
    assert!(matches!(next(&rx), Event::Lost { .. }));
    assert_eq!(connected(&rx), url);
    assert!(get(port, "/", Some(&cookie)).starts_with("HTTP/1.1 200"));

    conn.install_hooks().unwrap();
    assert!(std::fs::read_to_string(home.join(".claude/settings.json")).unwrap().contains(".jugglr/bin/jugglr report"));

    conn.stop();
    assert_eq!(next(&rx), Event::Stopped);
}
