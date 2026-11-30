//! Connect to a jugglr hub on another machine over ssh, the way VS Code Remote-SSH does:
//! one master connection, the jugglr binary copied over when it is missing or old, the server
//! started there, and a local port forwarded to its socket. Only ssh has to be set up on the host.

mod ports;
mod ssh_config;

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::Value;

pub use ports::Ports;
pub use ssh_config::hosts;

/// Where the app keeps jugglr on the host. Hooks in ~/.claude/settings.json point here, so it must not move.
const REMOTE_BIN: &str = "$HOME/.jugglr/bin/jugglr";

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// A step of connecting, for the user to watch.
    Step(String),
    /// Open this URL; it logs the page in.
    Connected { url: String, version: String },
    /// Claude Code on the host has no jugglr hooks, so agents show no status. `install_hooks` adds them.
    NoHooks,
    /// The connection broke; the next attempt comes after the delay.
    Lost { error: String, retry_in: Duration },
    /// Connecting failed before it ever worked. Nothing more happens.
    Failed(String),
    Stopped,
}

/// The Linux binaries this app ships: `VERSION` and `jugglr-<arch>-linux.tar.gz` from scripts/build-linux.sh.
#[derive(Debug, Clone)]
pub struct Dist {
    pub dir: PathBuf,
}

impl Dist {
    fn version(&self) -> Result<String, String> {
        std::fs::read_to_string(self.dir.join("VERSION"))
            .map(|v| v.trim().to_string())
            .map_err(|e| format!("this app has no jugglr for Linux ({}/VERSION: {e})", self.dir.display()))
    }

    fn archive(&self, arch: &str) -> Result<PathBuf, String> {
        let arch = match arch {
            "x86_64" | "amd64" => "x86_64",
            "aarch64" | "arm64" => "aarch64",
            other => return Err(format!("jugglr does not run on {other} hosts")),
        };
        let path = self.dir.join(format!("jugglr-{arch}-linux.tar.gz"));
        path.exists().then_some(path.clone()).ok_or_else(|| format!("missing {}", path.display()))
    }
}

pub struct Options {
    pub host: String,
    /// The local port. Keep it the same for a host: the page's storage belongs to the port.
    pub port: u16,
    pub dist: Dist,
    pub ssh: PathBuf,
    /// Short: control sockets must fit in about 100 bytes.
    pub control_dir: PathBuf,
}

/// A connection that keeps itself up until `stop`.
pub struct Connection {
    stop: Arc<AtomicBool>,
    master: Arc<Mutex<Option<Child>>>,
    ssh: Ssh,
}

impl Connection {
    pub fn open(opts: Options, on_event: impl Fn(Event) + Send + 'static) -> Connection {
        let ssh = Ssh { bin: opts.ssh.clone(), host: opts.host.clone(), control: opts.control_dir.join(format!("{}", opts.port)) };
        let conn = Connection { stop: Arc::default(), master: Arc::default(), ssh: ssh.clone() };
        let (stop, master) = (Arc::clone(&conn.stop), Arc::clone(&conn.master));
        std::thread::spawn(move || keep_up(&opts, &ssh, &stop, &master, &on_event));
        conn
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = self.ssh.control("exit");
        if let Some(mut child) = self.master.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    pub fn install_hooks(&self) -> Result<(), String> {
        let out = self.ssh.run(&format!("{REMOTE_BIN} install-hooks -y"), None)?;
        check(&out, "install-hooks")
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Clone)]
struct Ssh {
    bin: PathBuf,
    host: String,
    control: PathBuf,
}

impl Ssh {
    fn cmd(&self) -> Command {
        let mut c = Command::new(&self.bin);
        c.arg("-S").arg(&self.control).args(["-o", "BatchMode=yes"]);
        c
    }

    /// The connection that all else goes through, so the user authenticates once.
    fn master(&self) -> Result<Child, String> {
        let _ = std::fs::remove_file(&self.control);
        self.cmd()
            .args(["-M", "-N", "-o", "ControlPersist=no", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"])
            .args(["-o", "ConnectTimeout=15", "-o", "ExitOnForwardFailure=yes"])
            .arg(&self.host)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("cannot run {}: {e}", self.bin.display()))
    }

    fn control(&self, op: &str) -> Result<Output, String> {
        self.cmd().args(["-O", op]).arg(&self.host).stdin(Stdio::null()).output().map_err(|e| e.to_string())
    }

    /// The host's shell runs `script` with sh, whatever the user's login shell is.
    fn run(&self, script: &str, input: Option<&Path>) -> Result<Output, String> {
        let mut child = self
            .cmd()
            .arg(&self.host)
            .arg(format!("sh -c {}", quote(script)))
            .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let (Some(path), Some(mut stdin)) = (input, child.stdin.take()) {
            let mut file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
            std::io::copy(&mut file, &mut stdin).map_err(|e| format!("copying jugglr to the host: {e}"))?;
            stdin.flush().ok();
        }
        child.wait_with_output().map_err(|e| e.to_string())
    }

    fn forward(&self, port: u16, socket: &str) -> Result<(), String> {
        let out = self
            .cmd()
            .args(["-O", "forward", "-L"])
            .arg(format!("127.0.0.1:{port}:{socket}"))
            .arg(&self.host)
            .stdin(Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        check(&out, "port forward")
    }
}

fn check(out: &Output, what: &str) -> Result<(), String> {
    if out.status.success() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&out.stderr);
    Err(format!("{what} failed: {}", err.trim()))
}

fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

fn keep_up(opts: &Options, ssh: &Ssh, stop: &AtomicBool, master: &Mutex<Option<Child>>, on_event: &dyn Fn(Event)) {
    let mut worked = false;
    let mut delay = Duration::from_secs(1);
    let mut asked_hooks = false;
    while !stop.load(Ordering::SeqCst) {
        match connect(opts, ssh, master, on_event) {
            Ok(setup) => {
                worked = true;
                delay = Duration::from_secs(1);
                on_event(Event::Connected { url: setup.url, version: setup.version });
                if !setup.hooks && !asked_hooks {
                    asked_hooks = true;
                    on_event(Event::NoHooks);
                }
                let error = wait_master(master, stop);
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                on_event(Event::Lost { error, retry_in: delay });
            }
            Err(_) if stop.load(Ordering::SeqCst) => break,
            Err(e) if !worked => {
                if let Some(mut child) = master.lock().unwrap().take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                on_event(Event::Failed(e));
                return;
            }
            Err(e) => on_event(Event::Lost { error: e, retry_in: delay }),
        }
        if let Some(mut child) = master.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        sleep_unless(stop, delay);
        delay = (delay * 2).min(Duration::from_secs(30));
    }
    on_event(Event::Stopped);
}

struct Setup {
    url: String,
    version: String,
    hooks: bool,
}

fn connect(opts: &Options, ssh: &Ssh, master: &Mutex<Option<Child>>, on_event: &dyn Fn(Event)) -> Result<Setup, String> {
    on_event(Event::Step(format!("Connecting to {}", opts.host)));
    let child = ssh.master()?;
    *master.lock().unwrap() = Some(child);
    wait_ready(ssh, master)?;

    on_event(Event::Step("Checking jugglr on the host".into()));
    let probe = ssh.run(
        &format!(
            "uname -m; {REMOTE_BIN} --version 2>/dev/null || echo none; \
             grep -Eqs \"jugglr'? report\" \"$HOME/.claude/settings.json\" && echo hooks || echo nohooks"
        ),
        None,
    )?;
    check(&probe, "checking the host")?;
    let probe = String::from_utf8_lossy(&probe.stdout).into_owned();
    let mut lines = probe.lines();
    let (arch, installed, hooks) = (lines.next().unwrap_or(""), lines.next().unwrap_or(""), lines.next() == Some("hooks"));

    let want = opts.dist.version()?;
    if installed.strip_prefix("jugglr ") != Some(want.as_str()) {
        on_event(Event::Step(format!("Installing jugglr {want} on the host")));
        let archive = opts.dist.archive(arch.trim())?;
        // tar first unpacks beside the binary: a running server keeps its old file, and a broken copy replaces nothing.
        let out = ssh.run(
            "d=\"$HOME/.jugglr\"; mkdir -p \"$d/bin\" \"$d/new\" && tar -xzf - -C \"$d/new\" && mv -f \"$d/new/jugglr\" \"$d/bin/jugglr\"",
            Some(&archive),
        )?;
        check(&out, "installing jugglr")?;
    }

    on_event(Event::Step("Starting the jugglr server".into()));
    // A login shell gives the server the PATH the user has in a terminal: it runs tmux, claude, git and glab.
    let out = ssh.run(&format!("exec \"${{SHELL:-sh}}\" -l -c \"exec {REMOTE_BIN} server\""), None)?;
    check(&out, "starting the server")?;
    let info = server_line(&String::from_utf8_lossy(&out.stdout))?;
    let (Some(socket), Some(token)) = (info["socket"].as_str(), info["token"].as_str()) else {
        return Err("the server gave no socket or token".into());
    };
    ssh.forward(opts.port, socket)?;
    Ok(Setup {
        url: format!("http://127.0.0.1:{}/?token={token}", opts.port),
        version: info["version"].as_str().unwrap_or_default().to_string(),
        hooks,
    })
}

/// The JSON line of `jugglr server`. Login shells can print other lines first.
fn server_line(stdout: &str) -> Result<Value, String> {
    stdout
        .lines()
        .rev()
        .find_map(|l| serde_json::from_str::<Value>(l.trim()).ok().filter(Value::is_object))
        .ok_or_else(|| format!("the server answered no status line: {}", stdout.trim()))
}

fn wait_ready(ssh: &Ssh, master: &Mutex<Option<Child>>) -> Result<(), String> {
    let start = Instant::now();
    loop {
        if let Some(error) = master_exited(master) {
            return Err(error);
        }
        if ssh.control("check").is_ok_and(|o| o.status.success()) {
            return Ok(());
        }
        if start.elapsed() > Duration::from_secs(60) {
            return Err("ssh did not connect within a minute".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The master's error when it exited.
fn master_exited(master: &Mutex<Option<Child>>) -> Option<String> {
    let mut guard = master.lock().unwrap();
    let child = guard.as_mut()?;
    let status = child.try_wait().ok()??;
    let mut err = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        use std::io::Read;
        let _ = stderr.read_to_string(&mut err);
    }
    let err = err.trim();
    Some(if err.is_empty() { format!("ssh exited ({status})") } else { err.to_string() })
}

fn wait_master(master: &Mutex<Option<Child>>, stop: &AtomicBool) -> String {
    loop {
        if let Some(error) = master_exited(master) {
            return error;
        }
        if stop.load(Ordering::SeqCst) || master.lock().unwrap().is_none() {
            return String::new();
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn sleep_unless(stop: &AtomicBool, delay: Duration) {
    let end = Instant::now() + delay;
    while Instant::now() < end && !stop.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(100));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_for_sh() {
        assert_eq!(quote("echo 'a b'"), r"'echo '\''a b'\'''");
    }

    #[test]
    fn finds_the_status_line_after_shell_noise() {
        let v = server_line("Welcome to devbox\n{not json\n{\"socket\":\"/s\",\"token\":\"t\"}\n").unwrap();
        assert_eq!(v["socket"], "/s");
        assert!(server_line("motd only\n").is_err());
    }

    #[test]
    fn picks_the_archive_for_the_arch() {
        let dir = std::env::temp_dir().join(format!("jugglr-dist-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("jugglr-aarch64-linux.tar.gz"), "").unwrap();
        let dist = Dist { dir: dir.clone() };
        assert!(dist.archive("arm64").is_ok());
        assert!(dist.archive("x86_64").unwrap_err().starts_with("missing"));
        assert!(dist.archive("riscv64").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
