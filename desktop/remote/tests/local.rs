//! The hub on this machine, without ssh. A test binary of its own: it changes the environment.

mod common;

use std::sync::mpsc::channel;

use common::{Host, connected, get, log_in, next};
use jugglr_remote::{Connection, Dist, Event, Options, Ports, Target};

#[test]
fn installs_starts_proxies_and_restarts() {
    let Some(host) = Host::new("local") else { return };
    // SAFETY: the only test in this binary, before any thread of ours starts.
    unsafe {
        std::env::set_var("HOME", &host.home);
        std::env::set_var("TMUX_TMPDIR", &host.tmux);
        std::env::set_var("SHELL", "/bin/sh");
        for v in ["XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME"] {
            std::env::remove_var(v);
        }
    }

    let port = Ports::new(host.root.join("ports.json")).port("local").unwrap();
    let (tx, rx) = channel();
    let tx = std::sync::Mutex::new(tx);
    let conn = Connection::open(Options { target: Target::Local, port, client: "test".into(), dist: Dist { dir: host.dist.clone() } }, move |e| {
        let _ = tx.lock().unwrap().send(e);
    });

    let url = connected(&rx);
    assert_eq!(next(&rx), Event::NoHooks);
    assert!(host.home.join(".jugglr/bin/jugglr").exists());
    let cookie = log_in(port, &url);

    // The server dies; the connection starts it again behind the same port.
    let info = std::fs::read_to_string(host.home.join(".local/state/jugglr/web-server.json")).unwrap();
    let pid = serde_json::from_str::<serde_json::Value>(&info).unwrap()["pid"].as_u64().unwrap();
    std::process::Command::new("kill").arg(pid.to_string()).status().unwrap();
    assert!(matches!(next(&rx), Event::Lost { .. }));
    assert_eq!(connected(&rx), url);
    assert!(get(port, "/", Some(&cookie)).starts_with("HTTP/1.1 200"));

    conn.install_hooks().unwrap();
    assert!(host.hooks().contains(".jugglr/bin/jugglr report"));

    conn.stop();
    assert_eq!(next(&rx), Event::Stopped);
    assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_ok());
}
