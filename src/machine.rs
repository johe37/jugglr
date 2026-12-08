//! What the machine does now: CPU, memory, load and every process, sampled a few seconds apart.
//! Linux has it in /proc. macOS has no /proc, so there ps, sysctl, vm_stat and lsof answer.
//! The macOS parsers build on Linux too, so a Linux build checks them.

use std::collections::{HashMap, VecDeque};
use std::process::Command;
use std::sync::{LazyLock, Mutex, Once};
use std::time::{Duration, Instant};

use crate::state::now;

/// Samples while someone looks at them, and seldom otherwise, as ps costs a process on macOS.
const WATCHED: Duration = Duration::from_secs(2);
const UNWATCHED: Duration = Duration::from_secs(30);
const WATCH_FOR: Duration = Duration::from_secs(120);
/// Ten minutes of samples, two seconds apart.
const KEEP: usize = 300;
const PORTS_TTL: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    /// Percent of one core since the sample before.
    pub cpu: f64,
    pub rss: u64,
    /// Seconds since the process started.
    pub age: u64,
    pub cpu_secs: f64,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Sample {
    pub at: u64,
    /// Percent of the whole machine.
    pub cpu: f64,
    pub mem_used: u64,
    pub load: f64,
}

#[derive(Clone, Debug, Default)]
pub struct Host {
    pub name: String,
    pub os: String,
    pub arch: &'static str,
    pub cores: usize,
}

#[derive(Clone, Debug, Default)]
pub struct Machine {
    pub host: Host,
    pub boot: u64,
    pub mem_total: u64,
    pub load: [f64; 3],
    /// (total, free) bytes on the file system that holds the home directory.
    pub disk: Option<(u64, u64)>,
    pub procs: Vec<Proc>,
    pub history: Vec<Sample>,
}

#[derive(Default)]
struct Sampler {
    host: Host,
    prev: Option<(Instant, HashMap<u32, f64>, Option<(u64, u64)>)>,
    procs: Vec<Proc>,
    history: VecDeque<Sample>,
    boot: u64,
    mem_total: u64,
    load: [f64; 3],
    disk: Option<(u64, u64)>,
    watched: Option<Instant>,
    sampled: bool,
    minute: crate::hostlog::Bucket,
}

static SAMPLER: LazyLock<Mutex<Sampler>> = LazyLock::new(Default::default);
static START: Once = Once::new();

/// Starts the sampler, which also records the load over time.
pub fn start() {
    START.call_once(|| {
        SAMPLER.lock().unwrap().host = host();
        std::thread::spawn(|| {
            sample();
            std::thread::sleep(Duration::from_millis(500));
            loop {
                sample();
                let watched = SAMPLER.lock().unwrap().watched.is_some_and(|at| at.elapsed() < WATCH_FOR);
                std::thread::sleep(if watched { WATCHED } else { UNWATCHED });
            }
        });
    });
}

/// The latest sample, or None before the first two: CPU use needs two.
pub fn current() -> Option<Machine> {
    start();
    let mut s = SAMPLER.lock().unwrap();
    s.watched = Some(Instant::now());
    s.sampled.then(|| Machine {
        host: s.host.clone(),
        boot: s.boot,
        mem_total: s.mem_total,
        load: s.load,
        disk: s.disk,
        procs: s.procs.clone(),
        history: s.history.iter().copied().collect(),
    })
}

fn sample() {
    let started = Instant::now();
    let mut procs = if cfg!(target_os = "linux") { linux::procs() } else { ps::procs() };
    let stat = if cfg!(target_os = "linux") { linux::cpu_times() } else { None };
    let (mem_total, mem_used) = if cfg!(target_os = "linux") { linux::memory() } else { ps::memory() };
    let (load, boot) = if cfg!(target_os = "linux") { linux::load_and_boot() } else { ps::load_and_boot() };
    let disk = disk(&crate::config::home());
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());

    let mut s = SAMPLER.lock().unwrap();
    if let Some((at, before, prev_stat)) = &s.prev {
        let wall = started.duration_since(*at).as_secs_f64().max(0.001);
        for p in &mut procs {
            if let Some(b) = before.get(&p.pid) {
                p.cpu = ((p.cpu_secs - b) / wall * 100.0).max(0.0);
            }
        }
        let cpu = match (prev_stat, stat) {
            (Some((t0, i0)), Some((t1, i1))) if t1 > *t0 => (1.0 - (i1.saturating_sub(*i0)) as f64 / (t1 - t0) as f64) * 100.0,
            // Without the kernel's own sums, the processes' sum is close enough.
            _ => procs.iter().map(|p| p.cpu).sum::<f64>() / cores as f64,
        }
        .clamp(0.0, 100.0);
        let at = now();
        s.history.push_back(Sample { at, cpu, mem_used, load: load[0] });
        if let Some(m) = s.minute.add(at, cpu, mem_used, load[0], mem_total, &procs) {
            crate::hostlog::append(&m);
        }
        while s.history.len() > KEEP {
            s.history.pop_front();
        }
        s.sampled = true;
    }
    s.prev = Some((started, procs.iter().map(|p| (p.pid, p.cpu_secs)).collect(), stat));
    s.procs = procs;
    s.mem_total = mem_total;
    s.load = load;
    s.boot = boot;
    s.disk = disk;
}

pub fn hostname() -> String {
    let mut buf = [0u8; 256];
    // SAFETY: the buffer is valid for its length; gethostname writes at most that much.
    if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0 {
        String::from_utf8_lossy(&buf[..buf.iter().position(|&b| b == 0).unwrap_or(buf.len())]).into_owned()
    } else {
        String::new()
    }
}

fn host() -> Host {
    let name = hostname();
    let os = if cfg!(target_os = "linux") {
        std::fs::read_to_string("/etc/os-release").ok().and_then(|t| os_release(&t)).unwrap_or_else(|| "Linux".into())
    } else {
        output("sw_vers", &["-productVersion"]).map_or_else(|| "macOS".into(), |v| format!("macOS {}", v.trim()))
    };
    Host { name, os, arch: std::env::consts::ARCH, cores: std::thread::available_parallelism().map_or(1, |n| n.get()) }
}

fn os_release(text: &str) -> Option<String> {
    let v = text.lines().find_map(|l| l.strip_prefix("PRETTY_NAME="))?;
    Some(v.trim_matches('"').to_string()).filter(|v| !v.is_empty())
}

#[allow(clippy::unnecessary_cast)]
fn disk(path: &std::path::Path) -> Option<(u64, u64)> {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    // SAFETY: zeroed is a valid statvfs, and statvfs only writes into it.
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: c is a valid C string and st a valid statvfs.
    if unsafe { libc::statvfs(c.as_ptr(), &mut st) } != 0 {
        return None;
    }
    let unit = st.f_frsize as u64;
    Some((st.f_blocks as u64 * unit, st.f_bavail as u64 * unit))
}

fn output(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program).args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The command lines of some processes, cut to a sensible length.
pub fn args(pids: &[u32]) -> HashMap<u32, String> {
    if pids.is_empty() {
        return HashMap::new();
    }
    let all: HashMap<u32, String> = if cfg!(target_os = "linux") {
        pids.iter().map(|&p| (p, crate::procs::args(p).join(" "))).collect()
    } else {
        let list = pids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
        output("ps", &["-ww", "-o", "pid=,args=", "-p", &list]).map(|o| ps::pid_lines(&o)).unwrap_or_default()
    };
    all.into_iter().filter(|(_, a)| !a.is_empty()).map(|(p, a)| (p, cut(&a, 160))).collect()
}

fn cut(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Port {
    pub port: u16,
    pub pid: u32,
    pub name: String,
    /// Reachable from other machines, not only from this one.
    pub public: bool,
    pub cwd: Option<String>,
}

/// The TCP ports this user's processes listen on.
pub fn ports() -> Vec<Port> {
    static CACHE: LazyLock<Mutex<Option<(Instant, Vec<Port>)>>> = LazyLock::new(Default::default);
    if let Some((at, p)) = CACHE.lock().unwrap().as_ref()
        && at.elapsed() < PORTS_TTL
    {
        return p.clone();
    }
    let mut ports = if cfg!(target_os = "linux") { linux::ports() } else { ps::ports() };
    ports.sort_by_key(|p| (p.port, p.pid));
    ports.dedup_by_key(|p| (p.port, p.pid));
    *CACHE.lock().unwrap() = Some((Instant::now(), ports.clone()));
    ports
}

mod linux {
    use std::collections::HashMap;

    use super::{Port, Proc};

    fn sysconf(name: libc::c_int, fallback: u64) -> u64 {
        // SAFETY: sysconf has no preconditions.
        let v = unsafe { libc::sysconf(name) };
        if v > 0 { v as u64 } else { fallback }
    }

    fn uptime() -> f64 {
        std::fs::read_to_string("/proc/uptime").ok().and_then(|t| t.split_whitespace().next()?.parse().ok()).unwrap_or(0.0)
    }

    pub fn procs() -> Vec<Proc> {
        let tick = sysconf(libc::_SC_CLK_TCK, 100) as f64;
        let page = sysconf(libc::_SC_PAGESIZE, 4096);
        let up = uptime();
        let Ok(dir) = std::fs::read_dir("/proc") else { return vec![] };
        dir.flatten()
            .filter_map(|e| {
                let pid: u32 = e.file_name().to_str()?.parse().ok()?;
                let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
                parse_stat(pid, &stat, tick, page, up)
            })
            .collect()
    }

    /// The fields after the name, which is in parentheses and can hold spaces: state is 0, ppid 1,
    /// utime 11, stime 12, starttime 19 and rss 21.
    pub fn parse_stat(pid: u32, stat: &str, tick: f64, page: u64, uptime: f64) -> Option<Proc> {
        let (head, rest) = stat.rsplit_once(')')?;
        let name = head.split_once('(')?.1.to_string();
        let f: Vec<&str> = rest.split_whitespace().collect();
        let num = |i: usize| f.get(i).and_then(|v| v.parse::<u64>().ok());
        let start = num(19)? as f64 / tick;
        Some(Proc {
            pid,
            ppid: num(1)? as u32,
            name,
            cpu: 0.0,
            rss: num(21)? * page,
            age: (uptime - start).max(0.0) as u64,
            cpu_secs: (num(11)? + num(12)?) as f64 / tick,
        })
    }

    /// (all, idle) ticks since boot, from the first line of /proc/stat.
    pub fn cpu_times() -> Option<(u64, u64)> {
        let text = std::fs::read_to_string("/proc/stat").ok()?;
        parse_cpu(text.lines().next()?)
    }

    pub fn parse_cpu(line: &str) -> Option<(u64, u64)> {
        let v: Vec<u64> = line.strip_prefix("cpu ")?.split_whitespace().filter_map(|n| n.parse().ok()).collect();
        // user nice system idle iowait irq softirq steal; guest time is already in user.
        let all: u64 = v.iter().take(8).sum();
        Some((all, v.get(3)? + v.get(4).unwrap_or(&0)))
    }

    pub fn memory() -> (u64, u64) {
        parse_meminfo(&std::fs::read_to_string("/proc/meminfo").unwrap_or_default())
    }

    pub fn parse_meminfo(text: &str) -> (u64, u64) {
        let kb = |key: &str| {
            text.lines().find_map(|l| l.strip_prefix(key)?.trim().trim_end_matches("kB").trim().parse::<u64>().ok()).unwrap_or(0) * 1024
        };
        let total = kb("MemTotal:");
        (total, total.saturating_sub(kb("MemAvailable:")))
    }

    pub fn load_and_boot() -> ([f64; 3], u64) {
        let text = std::fs::read_to_string("/proc/loadavg").unwrap_or_default();
        let mut it = text.split_whitespace().map(|v| v.parse().unwrap_or(0.0));
        let load = [it.next().unwrap_or(0.0), it.next().unwrap_or(0.0), it.next().unwrap_or(0.0)];
        (load, crate::state::now().saturating_sub(uptime() as u64))
    }

    /// inode → (port, public) for listening sockets in a /proc/net/tcp or tcp6 table.
    pub fn parse_tcp(text: &str, out: &mut HashMap<u64, (u16, bool)>) {
        for l in text.lines().skip(1) {
            let f: Vec<&str> = l.split_whitespace().collect();
            if f.len() < 10 || f[3] != "0A" {
                continue;
            }
            let Some((addr, port)) = f[1].split_once(':') else { continue };
            let (Ok(port), Ok(inode)) = (u16::from_str_radix(port, 16), f[9].parse::<u64>()) else { continue };
            // The address is in the kernel's byte order: 127.0.0.1 is 0100007F, ::1 ends in 01000000.
            let loopback = addr.ends_with("7F") || addr == "00000000000000000000000001000000";
            out.insert(inode, (port, !loopback));
        }
    }

    pub fn ports() -> Vec<Port> {
        let mut sockets = HashMap::new();
        for t in ["/proc/net/tcp", "/proc/net/tcp6"] {
            parse_tcp(&std::fs::read_to_string(t).unwrap_or_default(), &mut sockets);
        }
        if sockets.is_empty() {
            return vec![];
        }
        let me = crate::procs::uid();
        let mut out = vec![];
        let Ok(dir) = std::fs::read_dir("/proc") else { return out };
        for e in dir.flatten() {
            let Some(pid) = e.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
            use std::os::unix::fs::MetadataExt;
            if e.metadata().ok().map(|m| m.uid()) != Some(me) || pid == std::process::id() {
                continue;
            }
            let Ok(fds) = std::fs::read_dir(format!("/proc/{pid}/fd")) else { continue };
            for fd in fds.flatten() {
                let Ok(link) = std::fs::read_link(fd.path()) else { continue };
                let Some(inode) = link.to_str().and_then(|l| l.strip_prefix("socket:[")?.strip_suffix(']')?.parse::<u64>().ok()) else { continue };
                if let Some(&(port, public)) = sockets.get(&inode) {
                    out.push(Port {
                        port,
                        pid,
                        name: crate::procs::name(pid).unwrap_or_default(),
                        public,
                        cwd: std::fs::read_link(format!("/proc/{pid}/cwd")).ok().map(|p| p.display().to_string()),
                    });
                }
            }
        }
        out
    }
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
mod ps {
    use std::collections::HashMap;

    use super::{Port, Proc, output};

    pub fn procs() -> Vec<Proc> {
        output("ps", &["-A", "-o", "pid=,ppid=,time=,rss=,etime=,comm="]).map(|o| parse_ps(&o)).unwrap_or_default()
    }

    pub fn parse_ps(text: &str) -> Vec<Proc> {
        text.lines()
            .filter_map(|l| {
                let mut f = l.split_whitespace();
                let pid = f.next()?.parse().ok()?;
                let ppid = f.next()?.parse().ok()?;
                let cpu_secs = clock(f.next()?)?;
                let rss = f.next()?.parse::<u64>().ok()? * 1024;
                let age = clock(f.next()?)? as u64;
                // The command is last and can hold spaces, in an app's path for one.
                let comm = f.collect::<Vec<_>>().join(" ");
                Some(Proc { pid, ppid, name: comm.rsplit('/').next().unwrap_or(&comm).to_string(), cpu: 0.0, rss, age, cpu_secs })
            })
            .collect()
    }

    /// `[dd-][hh:]mm:ss[.cc]`, as ps prints the CPU time and the elapsed time.
    pub fn clock(v: &str) -> Option<f64> {
        let (days, rest) = match v.split_once('-') {
            Some((d, r)) => (d.parse::<f64>().ok()?, r),
            None => (0.0, v),
        };
        let mut secs = 0.0;
        for part in rest.split(':') {
            secs = secs * 60.0 + part.parse::<f64>().ok()?;
        }
        Some(days * 86400.0 + secs)
    }

    pub fn pid_lines(text: &str) -> HashMap<u32, String> {
        text.lines()
            .filter_map(|l| {
                let (pid, rest) = l.trim_start().split_once(char::is_whitespace)?;
                Some((pid.parse().ok()?, rest.trim().to_string()))
            })
            .collect()
    }

    pub fn memory() -> (u64, u64) {
        let total = output("sysctl", &["-n", "hw.memsize"]).and_then(|t| t.trim().parse().ok()).unwrap_or(0);
        (total, output("vm_stat", &[]).map_or(0, |t| parse_vm_stat(&t)))
    }

    /// Used as Activity Monitor counts it, about: active, wired and compressed pages.
    pub fn parse_vm_stat(text: &str) -> u64 {
        let page = text.split("page size of ").nth(1).and_then(|r| r.split_whitespace().next()?.parse().ok()).unwrap_or(4096u64);
        let pages = |key: &str| text.lines().find_map(|l| l.strip_prefix(key)?.trim().trim_end_matches('.').parse::<u64>().ok()).unwrap_or(0);
        (pages("Pages active:") + pages("Pages wired down:") + pages("Pages occupied by compressor:")) * page
    }

    pub fn load_and_boot() -> ([f64; 3], u64) {
        parse_sysctl(&output("sysctl", &["-n", "vm.loadavg", "kern.boottime"]).unwrap_or_default())
    }

    /// `{ 1.52 1.61 1.70 }` and `{ sec = 1764750000, usec = 0 } Wed Dec 3 …`, one per line.
    pub fn parse_sysctl(text: &str) -> ([f64; 3], u64) {
        let mut lines = text.lines();
        let mut load = [0.0; 3];
        let nums = lines.next().unwrap_or_default().split_whitespace().filter_map(|v| v.parse().ok());
        for (slot, v) in load.iter_mut().zip(nums) {
            *slot = v;
        }
        let boot = lines.next().and_then(|l| l.split("sec = ").nth(1)?.split(',').next()?.trim().parse().ok()).unwrap_or(0);
        (load, boot)
    }

    pub fn ports() -> Vec<Port> {
        let mut ports = output("lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]).map(|o| parse_lsof(&o)).unwrap_or_default();
        ports.retain(|p| p.pid != std::process::id());
        let pids: Vec<String> = ports.iter().map(|p| p.pid.to_string()).collect();
        if !pids.is_empty() {
            let cwds = output("lsof", &["-a", "-d", "cwd", "-p", &pids.join(","), "-Fpn"]).map(|o| parse_cwds(&o)).unwrap_or_default();
            for p in &mut ports {
                p.cwd = cwds.get(&p.pid).cloned();
            }
        }
        ports
    }

    /// lsof's field output: a `p` line starts a process, `c` names it, `n` is an address like `*:5173`.
    pub fn parse_lsof(text: &str) -> Vec<Port> {
        let (mut pid, mut name, mut out) = (0, String::new(), vec![]);
        for l in text.lines() {
            match l.split_at_checked(1) {
                Some(("p", v)) => pid = v.parse().unwrap_or(0),
                Some(("c", v)) => name = v.to_string(),
                Some(("n", v)) => {
                    let Some((host, port)) = v.rsplit_once(':') else { continue };
                    let Ok(port) = port.parse() else { continue };
                    let loopback = host.starts_with("127.") || host == "[::1]" || host == "localhost";
                    out.push(Port { port, pid, name: name.clone(), public: !loopback, cwd: None });
                }
                _ => {}
            }
        }
        out
    }

    pub fn parse_cwds(text: &str) -> HashMap<u32, String> {
        let (mut pid, mut out) = (0, HashMap::new());
        for l in text.lines() {
            match l.split_at_checked(1) {
                Some(("p", v)) => pid = v.parse().unwrap_or(0),
                Some(("n", v)) => {
                    out.insert(pid, v.to_string());
                }
                _ => {}
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_proc_stat() {
        let stat = "42 (tmux: server (x)) S 1 42 42 0 -1 4194560 100 0 0 0 250 50 0 0 20 0 1 0 1000 1000000 300 18446744073709551615";
        let p = linux::parse_stat(42, stat, 100.0, 4096, 110.0).unwrap();
        assert_eq!((p.ppid, p.name.as_str(), p.rss, p.age, p.cpu_secs), (1, "tmux: server (x)", 300 * 4096, 100, 3.0));
    }

    #[test]
    fn parses_cpu_and_memory() {
        assert_eq!(linux::parse_cpu("cpu  10 0 5 80 5 0 0 0 0 0"), Some((100, 85)));
        let (total, used) = linux::parse_meminfo("MemTotal:       16000 kB\nMemFree:  1 kB\nMemAvailable:    4000 kB\n");
        assert_eq!((total, used), (16000 * 1024, 12000 * 1024));
    }

    #[test]
    fn parses_listening_sockets() {
        let t = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
                 0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1\n\
                 1: 00000000:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 222 1\n\
                 2: 0100007F:9C40 0100007F:1F90 01 00000000:00000000 00:00000000 00000000  1000        0 333 1\n";
        let mut out = HashMap::new();
        linux::parse_tcp(t, &mut out);
        assert_eq!(out, HashMap::from([(111, (8080, false)), (222, (5173, true))]));
    }

    #[test]
    fn parses_ps() {
        let procs = ps::parse_ps("    1     0   1:02.50  2048 1-02:00:00 /sbin/launchd\n  512     1   0:00.03  1024    05:10 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n");
        assert_eq!(procs.len(), 2);
        assert_eq!((procs[0].cpu_secs, procs[0].age, procs[0].rss), (62.5, 93600, 2048 * 1024));
        assert_eq!((procs[1].name.as_str(), procs[1].age), ("Google Chrome", 310));
        assert_eq!(ps::clock("01:02:03"), Some(3723.0));
    }

    #[test]
    fn reads_the_ps_side() {
        let me = std::process::id();
        let procs = ps::procs();
        assert!(procs.iter().any(|p| p.pid == me && p.ppid > 0));
        assert!(args(&[me]).get(&me).is_some_and(|a| !a.is_empty()));
    }

    #[test]
    fn parses_macos_memory_and_load() {
        let vm = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:      100.\nPages active:    10.\nPages wired down:  5.\nPages occupied by compressor:  1.\n";
        assert_eq!(ps::parse_vm_stat(vm), 16 * 16384);
        let (load, boot) = ps::parse_sysctl("{ 1.52 1.61 1.70 }\n{ sec = 1764750000, usec = 12 } Wed Dec  3 09:00:00 2025\n");
        assert_eq!((load, boot), ([1.52, 1.61, 1.70], 1764750000));
    }

    #[test]
    fn parses_lsof() {
        let ports = ps::parse_lsof("p100\ncnode\nf20\nn*:5173\nf21\nn[::1]:5174\np200\ncpostgres\nf5\nn127.0.0.1:5432\n");
        let short: Vec<_> = ports.iter().map(|p| (p.pid, p.name.as_str(), p.port, p.public)).collect();
        assert_eq!(short, [(100, "node", 5173, true), (100, "node", 5174, false), (200, "postgres", 5432, false)]);
        assert_eq!(ps::parse_cwds("p100\nfcwd\nn/Users/me/app\n"), HashMap::from([(100, "/Users/me/app".to_string())]));
    }

    #[test]
    fn reads_this_machine() {
        assert!(disk(&crate::config::home()).is_some_and(|(total, free)| total >= free && total > 0));
        let h = host();
        assert!(h.cores > 0 && !h.os.is_empty());
        let procs = if cfg!(target_os = "linux") { linux::procs() } else { ps::procs() };
        assert!(procs.iter().any(|p| p.pid == std::process::id()));
    }
}
