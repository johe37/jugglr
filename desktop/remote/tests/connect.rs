//! The whole connection against this machine as the host, through tests/fake_ssh.py.

mod common;

use std::sync::mpsc::channel;

use common::{Host, connected, get, log_in, next};
use jugglr_remote::{Connection, Dist, Event, Options, Ports, Target};

#[test]
fn installs_starts_forwards_and_reconnects() {
    let Some(host) = Host::new("ssh") else { return };
    let ctl = host.root.join("ctl");
    std::fs::create_dir_all(&ctl).unwrap();

    let ssh = host.root.join("ssh");
    std::fs::write(
        &ssh,
        format!(
            "#!/bin/sh\nexec env -u TMUX -u TMUX_PANE -u XDG_STATE_HOME -u XDG_CONFIG_HOME -u XDG_CACHE_HOME \
             HOME={} TMUX_TMPDIR={} SHELL=/bin/sh python3 {} \"$@\"\n",
            host.home.display(),
            host.tmux.display(),
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fake_ssh.py").display()
        ),
    )
    .unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();

    let port = Ports::new(host.root.join("ports.json")).port("devbox").unwrap();
    let (tx, rx) = channel();
    let tx = std::sync::Mutex::new(tx);
    let conn = Connection::open(
        Options {
            target: Target::Ssh { host: "devbox".into(), ssh, control_dir: ctl.clone() },
            port,
            client: "test".into(),
            dist: Dist { dir: host.dist.clone() },
        },
        move |e| {
            let _ = tx.lock().unwrap().send(e);
        },
    );

    let url = connected(&rx);
    assert_eq!(next(&rx), Event::NoHooks);
    assert!(host.home.join(".jugglr/bin/jugglr").exists());
    let cookie = log_in(port, &url);

    // A dropped connection: the master dies, and the connection comes back on the same port.
    let pid = std::fs::read_to_string(ctl.join(format!("{port}.pid"))).unwrap();
    std::process::Command::new("kill").arg(pid.trim()).status().unwrap();
    assert!(matches!(next(&rx), Event::Lost { .. }));
    assert_eq!(connected(&rx), url);
    assert!(get(port, "/", Some(&cookie)).starts_with("HTTP/1.1 200"));

    conn.install_hooks().unwrap();
    assert!(host.hooks().contains(".jugglr/bin/jugglr report"));

    conn.stop();
    assert_eq!(next(&rx), Event::Stopped);
}
