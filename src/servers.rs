//! Dev servers: the TCP ports that the user's processes listen on, with each process's directory,
//! so a workspace can list the servers started in it. Linux reads /proc; macOS asks lsof.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

const TTL: Duration = Duration::from_secs(3);

#[derive(Clone, Debug, PartialEq)]
pub struct Server {
    pub port: u16,
    pub pid: u32,
    pub name: String,
    pub cwd: String,
    /// Only reachable from this machine.
    pub local: bool,
}

static CACHE: LazyLock<Mutex<(Option<Instant>, Vec<Server>)>> = LazyLock::new(Default::default);

/// Every listening port of the user's processes, apart from the hub's own.
pub fn all() -> Vec<Server> {
    let mut c = CACHE.lock().unwrap();
    if c.0.is_none_or(|at| at.elapsed() > TTL) {
        let me = std::process::id();
        let mut found = if cfg!(target_os = "linux") { linux() } else { lsof() };
        // Claude Code listens for editors; that is no server to open.
        found.retain(|s| s.pid != me && s.name != "claude");
        found.sort_by_key(|s| (s.port, s.pid));
        // A server that forks shares its socket with the children; the first process is the one to show.
        found.dedup_by_key(|s| s.port);
        *c = (Some(Instant::now()), found);
    }
    c.1.clone()
}

/// The servers whose process runs in path or below it, unless a deeper workspace in others holds them.
pub fn in_dir<'a>(all: &'a [Server], path: &str, others: &[&str]) -> Vec<&'a Server> {
    let inside = |cwd: &str, dir: &str| cwd == dir || cwd.starts_with(&format!("{}/", dir.trim_end_matches('/')));
    all.iter()
        .filter(|s| inside(&s.cwd, path))
        .filter(|s| !others.iter().any(|o| o.len() > path.len() && inside(&s.cwd, o)))
        .collect()
}

/// The path in paths that holds the server, the deepest one when they nest.
pub fn owner<'a>(s: &Server, paths: &[&'a str]) -> Option<&'a str> {
    paths.iter().copied().filter(|p| !in_dir(std::slice::from_ref(s), p, &[]).is_empty()).max_by_key(|p| p.len())
}

/// The listening sockets in a /proc/net/tcp file: inode → (port, only loopback).
fn listening(text: &str) -> HashMap<u64, (u16, bool)> {
    let mut out = HashMap::new();
    for line in text.lines().skip(1) {
        let f: Vec<&str> = line.split_whitespace().collect();
        // st 0A is LISTEN.
        if f.len() < 10 || f[3] != "0A" {
            continue;
        }
        let Some((addr, port)) = f[1].split_once(':') else { continue };
        let (Ok(port), Ok(inode)) = (u16::from_str_radix(port, 16), f[9].parse::<u64>()) else { continue };
        // 127.0.0.1 is 0100007F; ::1 ends in 01000000 after the zeros.
        let local = addr == "0100007F" || addr == "00000000000000000000000001000000";
        out.insert(inode, (port, local));
    }
    out
}

fn linux() -> Vec<Server> {
    let mut sockets = HashMap::new();
    for f in ["/proc/net/tcp", "/proc/net/tcp6"] {
        sockets.extend(listening(&std::fs::read_to_string(f).unwrap_or_default()));
    }
    if sockets.is_empty() {
        return vec![];
    }
    let uid = crate::procs::uid();
    let mut out = vec![];
    let Ok(dir) = std::fs::read_dir("/proc") else { return out };
    for e in dir.flatten() {
        let Some(pid) = e.file_name().to_str().and_then(|s| s.parse::<u32>().ok()) else { continue };
        use std::os::unix::fs::MetadataExt;
        if e.metadata().map(|m| m.uid()).ok() != Some(uid) {
            continue;
        }
        let Ok(fds) = std::fs::read_dir(e.path().join("fd")) else { continue };
        let mut cwd = None;
        for fd in fds.flatten() {
            let Ok(link) = std::fs::read_link(fd.path()) else { continue };
            let Some(inode) = link.to_str().and_then(|l| l.strip_prefix("socket:[")).and_then(|l| l.strip_suffix(']')).and_then(|n| n.parse::<u64>().ok()) else { continue };
            let Some(&(port, local)) = sockets.get(&inode) else { continue };
            let cwd = cwd.get_or_insert_with(|| std::fs::read_link(e.path().join("cwd")).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default());
            out.push(Server { port, pid, name: crate::procs::name(pid).unwrap_or_default(), cwd: cwd.clone(), local });
        }
    }
    out
}

fn lsof() -> Vec<Server> {
    let uid = crate::procs::uid().to_string();
    let Ok(out) = crate::git::run("/", 5, "lsof", &["-nP", "-a", "-u", &uid, "-iTCP", "-sTCP:LISTEN", "-Fpcn"]) else { return vec![] };
    let mut found = vec![];
    let (mut pid, mut name) = (0, String::new());
    for line in out.lines() {
        match line.split_at_checked(1) {
            Some(("p", v)) => pid = v.parse().unwrap_or(0),
            Some(("c", v)) => name = v.into(),
            Some(("n", v)) => {
                if let Some((addr, port)) = v.rsplit_once(':')
                    && let Ok(port) = port.parse()
                {
                    found.push(Server { port, pid, name: name.clone(), cwd: String::new(), local: addr == "127.0.0.1" || addr == "[::1]" });
                }
            }
            _ => {}
        }
    }
    let pids: Vec<String> = found.iter().map(|s| s.pid.to_string()).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
    if pids.is_empty() {
        return found;
    }
    let cwds = crate::git::run("/", 5, "lsof", &["-a", "-d", "cwd", "-p", &pids.join(","), "-Fpn"]).unwrap_or_default();
    let mut by_pid = HashMap::new();
    let mut at = 0;
    for line in cwds.lines() {
        match line.split_at_checked(1) {
            Some(("p", v)) => at = v.parse().unwrap_or(0),
            Some(("n", v)) => _ = by_pid.insert(at, v.to_string()),
            _ => {}
        }
    }
    for s in &mut found {
        s.cwd = by_pid.get(&s.pid).cloned().unwrap_or_default();
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_listening_sockets() {
        let text = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
            0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0 100 0 0 10 0\n\
            1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1 0 100 0 0 10 0\n\
            2: 0100007F:9C40 0100007F:1435 01 00000000:00000000 00:00000000 00000000  1000        0 333 1 0 100 0 0 10 0\n";
        let l = listening(text);
        assert_eq!(l.get(&111), Some(&(5173, true)));
        assert_eq!(l.get(&222), Some(&(8080, false)));
        assert_eq!(l.get(&333), None);
    }

    #[test]
    fn a_deeper_workspace_keeps_its_own_servers() {
        let s = |port, cwd: &str| Server { port, pid: 1, name: "node".into(), cwd: cwd.into(), local: true };
        let all = [s(1, "/r/app"), s(2, "/r/app/web"), s(3, "/r/app-wt"), s(4, "/r/app/.wt/x")];
        let ports = |v: Vec<&Server>| v.iter().map(|s| s.port).collect::<Vec<_>>();
        assert_eq!(ports(in_dir(&all, "/r/app", &["/r/app/.wt/x"])), [1, 2]);
        assert_eq!(ports(in_dir(&all, "/r/app/.wt/x", &["/r/app"])), [4]);
        assert_eq!(owner(&all[3], &["/r/app", "/r/app/.wt/x"]), Some("/r/app/.wt/x"));
        assert_eq!(owner(&all[2], &["/r/app"]), None);
    }
}
