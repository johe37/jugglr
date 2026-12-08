//! The host's dev servers on this computer, as VS Code's Ports panel has them: each one forwarded
//! over the ssh master to the same port here, or to a free one near it when that port is taken.
//! The host's jugglr says which ports to forward and keeps what we forward for the page.

use std::collections::{BTreeMap, BTreeSet};
use std::net::TcpListener;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

use crate::{REMOTE_BIN, Ssh, quote};

const EVERY: Duration = Duration::from_secs(3);

/// Forwards until `done`. The forwards go with the master, so a lost connection needs no cleanup.
pub(crate) fn keep(ssh: &Ssh, client: &str, done: &dyn Fn() -> bool) {
    // Host port → local port.
    let mut forwarded: BTreeMap<u16, u16> = BTreeMap::new();
    while !done() {
        let report = json!(forwarded.iter().map(|(r, l)| (r.to_string(), *l)).collect::<BTreeMap<_, _>>()).to_string();
        let script = format!("{REMOTE_BIN} ports {} {}", quote(client), quote(&report));
        if let Some(want) = ssh.run_until(&script, done).ok().filter(|o| o.status.success()).and_then(|o| wanted(&o.stdout)) {
            let gone: Vec<(u16, u16)> = forwarded.iter().filter(|(r, _)| !want.contains(r)).map(|(r, l)| (*r, *l)).collect();
            for (remote, local) in gone {
                let _ = ssh.tcp_forward("cancel", local, remote, done);
                forwarded.remove(&remote);
            }
            for remote in want {
                if forwarded.contains_key(&remote) || done() {
                    continue;
                }
                let taken: Vec<u16> = forwarded.values().copied().collect();
                if let Some(local) = free_near(remote, &taken)
                    && ssh.tcp_forward("forward", local, remote, done).is_ok()
                {
                    forwarded.insert(remote, local);
                }
            }
        }
        let end = Instant::now() + EVERY;
        while Instant::now() < end && !done() {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

fn wanted(stdout: &[u8]) -> Option<BTreeSet<u16>> {
    let v: Value = serde_json::from_slice(stdout).ok()?;
    Some(v.get("ports")?.as_array()?.iter().filter_map(|p| u16::try_from(p.as_u64()?).ok()).collect())
}

/// Free on both loopback addresses, as the browser can take localhost for either.
fn free(port: u16) -> bool {
    let v6 = match TcpListener::bind(("::1", port)) {
        Ok(_) => true,
        // A computer without IPv6 has no ::1 to clash with.
        Err(e) => e.kind() == std::io::ErrorKind::AddrNotAvailable,
    };
    v6 && TcpListener::bind(("127.0.0.1", port)).is_ok()
}

/// The same port when it is free here, else the next free one, else any.
fn free_near(port: u16, taken: &[u16]) -> Option<u16> {
    let near = (port..=port.saturating_add(20)).filter(|p| *p >= 1024 && !taken.contains(p)).find(|p| free(*p));
    near.or_else(|| (0..20).filter_map(|_| TcpListener::bind(("127.0.0.1", 0)).ok()?.local_addr().ok().map(|a| a.port())).find(|p| !taken.contains(p) && free(*p)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_ports_to_forward() {
        assert_eq!(wanted(br#"{"ports":[5173,8080]}"#), Some(BTreeSet::from([5173, 8080])));
        assert_eq!(wanted(b"jugglr: unknown command"), None);
    }

    #[test]
    fn moves_off_a_taken_port() {
        let busy = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = busy.local_addr().unwrap().port();
        let got = free_near(port, &[]).unwrap();
        assert_ne!(got, port);
        assert!(got != port + 1 || free(port + 1));
        assert_ne!(free_near(port, &[port + 1]), Some(port + 1));
    }
}
