//! Connect the desktop app to a jugglr hub: on another machine over ssh, the way VS Code
//! Remote-SSH does, or on this one. Over ssh there is one master connection, the jugglr binary
//! copied over when it is missing or old, the server started there, and a local port forwarded to
//! its socket. Only ssh has to be set up on the host. Here the same steps run without ssh, and a
//! small proxy takes the forward's place.

mod forward;
mod ports;
mod proxy;
mod ssh_config;

use std::io::Write;
use std::os::unix::net::UnixStream;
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

/// The jugglr binaries this app ships: `VERSION`, `jugglr-<arch>-linux.tar.gz` from
/// scripts/build-linux.sh and `jugglr-macos.tar.gz` from scripts/build-macos.sh.
#[derive(Debug, Clone)]
pub struct Dist {
    pub dir: PathBuf,
}

impl Dist {
    fn version(&self) -> Result<String, String> {
        std::fs::read_to_string(self.dir.join("VERSION"))
            .map(|v| v.trim().to_string())
            .map_err(|e| format!("this app has no jugglr to install ({}/VERSION: {e})", self.dir.display()))
    }

    /// For the output of `uname -s` and `uname -m`.
    fn archive(&self, os: &str, arch: &str) -> Result<PathBuf, String> {
        let name = match (os, arch) {
            ("Darwin", _) => "jugglr-macos.tar.gz".to_string(),
            ("Linux", "x86_64" | "amd64") => "jugglr-x86_64-linux.tar.gz".to_string(),
            ("Linux", "aarch64" | "arm64") => "jugglr-aarch64-linux.tar.gz".to_string(),
            ("Linux", other) => return Err(format!("jugglr does not run on {other} hosts")),
            (other, _) => return Err(format!("jugglr does not run on {other}")),
        };
        let path = self.dir.join(name);
        path.exists().then_some(path.clone()).ok_or_else(|| format!("missing {}", path.display()))
    }
}

pub enum Target {
    Ssh {
        host: String,
        ssh: PathBuf,
        /// Short: control sockets must fit in about 100 bytes.
        control_dir: PathBuf,
    },
    /// This machine.
    Local,
}

pub struct Options {
    pub target: Target,
    /// The local port. Keep it the same for a host: the page's storage belongs to the port.
    pub port: u16,
    /// Names this app's forwards to the host, so its page finds them among other clients'.
    pub client: String,
    pub dist: Dist,
}

/// A connection that keeps itself up until `stop`.
pub struct Connection {
    stop: Arc<AtomicBool>,
    link: Arc<Link>,
}

impl Connection {
    pub fn open(opts: Options, on_event: impl Fn(Event) + Send + 'static) -> Connection {
        let link = Arc::new(match &opts.target {
            Target::Ssh { host, ssh, control_dir } => Link::Ssh(Ssh {
                bin: ssh.clone(),
                host: host.clone(),
                control: control_dir.join(format!("{}", opts.port)),
                master: Mutex::default(),
                dropped: Mutex::default(),
            }),
            Target::Local => Link::Local(Local::default()),
        });
        let conn = Connection { stop: Arc::default(), link: Arc::clone(&link) };
        let stop = Arc::clone(&conn.stop);
        std::thread::spawn(move || keep_up(&opts, &link, &stop, &on_event));
        conn
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
        self.link.stop();
    }

    /// The computer woke from sleep. An ssh connection from before is likely dead but can take
    /// ServerAlive's 45 s to show it, so it starts again now.
    pub fn wake(&self) {
        if let Link::Ssh(ssh) = &*self.link {
            ssh.drop_master("the computer woke from sleep");
        }
    }

    /// Stops the server and connects again, which starts a new one.
    pub fn restart_server(&self) -> Result<(), String> {
        let out = self.link.run(&server_cmd("stop"), None)?;
        check(&out, "stopping the server")?;
        // Over ssh the master outlives the server; locally `wait_lost` sees the socket go.
        if let Link::Ssh(ssh) = &*self.link {
            ssh.drop_master("the server restarts");
        }
        Ok(())
    }

    /// Stops the server and this connection. Workspaces and agents keep running.
    pub fn stop_server(&self) -> Result<(), String> {
        // First, or the connection starts the server again when it sees it go.
        self.stop.store(true, Ordering::SeqCst);
        let out = self.link.run(&server_cmd("stop"), None);
        self.link.stop();
        check(&out?, "stopping the server")
    }

    pub fn install_hooks(&self) -> Result<(), String> {
        let out = self.link.run(&format!("{REMOTE_BIN} install-hooks -y"), None)?;
        check(&out, "install-hooks")
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Whether a server runs on this machine, with or without the app.
pub fn local_server_running() -> bool {
    let state = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/state")));
    state.is_some_and(|d| UnixStream::connect(d.join("jugglr/web.sock")).is_ok())
}

/// Stops the server on this machine when the app has no connection to it.
pub fn stop_local_server() -> Result<(), String> {
    let out = Link::Local(Local::default()).run(&server_cmd("stop"), None)?;
    check(&out, "stopping the server")
}

enum Link {
    Ssh(Ssh),
    Local(Local),
}

impl Link {
    /// Where jugglr runs, for the steps the user watches.
    fn place(&self) -> &'static str {
        match self {
            Link::Ssh(_) => "the host",
            Link::Local(_) => "this computer",
        }
    }

    fn open(&self, on_event: &dyn Fn(Event)) -> Result<(), String> {
        match self {
            Link::Ssh(ssh) => {
                on_event(Event::Step(format!("Connecting to {}", ssh.host)));
                *ssh.master.lock().unwrap() = Some(ssh.master()?);
                ssh.wait_ready()
            }
            Link::Local(_) => Ok(()),
        }
    }

    /// sh runs `script`, whatever the user's login shell is.
    fn run(&self, script: &str, input: Option<&Path>) -> Result<Output, String> {
        let mut cmd = match self {
            Link::Ssh(ssh) => {
                let mut c = ssh.cmd();
                c.arg(&ssh.host).arg(format!("sh -c {}", quote(script)));
                c
            }
            Link::Local(_) => {
                let mut c = Command::new("/bin/sh");
                // The app can run inside tmux; the server must not take that session for its own.
                c.arg("-c").arg(script).env_remove("TMUX").env_remove("TMUX_PANE");
                c
            }
        };
        let mut child = cmd
            .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let (Some(path), Some(mut stdin)) = (input, child.stdin.take()) {
            let mut file = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
            std::io::copy(&mut file, &mut stdin).map_err(|e| format!("copying jugglr to {}: {e}", self.place()))?;
            stdin.flush().ok();
        }
        child.wait_with_output().map_err(|e| e.to_string())
    }

    fn forward(&self, port: u16, socket: &str) -> Result<(), String> {
        match self {
            Link::Ssh(ssh) => ssh.forward(port, socket),
            Link::Local(local) => {
                *local.socket.lock().unwrap() = Some(socket.into());
                let mut proxy = local.proxy.lock().unwrap();
                match proxy.as_ref() {
                    Some(p) => p.set_socket(socket.into()),
                    None => *proxy = Some(proxy::Proxy::start(port, socket.into())?),
                }
                Ok(())
            }
        }
    }

    /// Blocks while the connection works, and returns why it broke.
    fn wait_lost(&self, stop: &AtomicBool) -> String {
        match self {
            Link::Ssh(ssh) => ssh.wait_master(stop),
            Link::Local(local) => {
                let Some(socket) = local.socket.lock().unwrap().clone() else { return String::new() };
                while !stop.load(Ordering::SeqCst) {
                    if UnixStream::connect(&socket).is_err() {
                        return "the jugglr server stopped".into();
                    }
                    sleep_unless(stop, Duration::from_secs(2));
                }
                String::new()
            }
        }
    }

    /// Ends this attempt. The local proxy stays, so the port stays ours.
    fn close(&self) {
        if let Link::Ssh(ssh) = self {
            ssh.kill_master();
        }
    }

    fn stop(&self) {
        match self {
            Link::Ssh(ssh) => {
                let _ = ssh.control("exit");
                ssh.kill_master();
            }
            Link::Local(local) => {
                local.proxy.lock().unwrap().take();
            }
        }
    }
}

#[derive(Default)]
struct Local {
    proxy: Mutex<Option<proxy::Proxy>>,
    socket: Mutex<Option<PathBuf>>,
}

struct Ssh {
    bin: PathBuf,
    host: String,
    control: PathBuf,
    master: Mutex<Option<Child>>,
    /// Why `drop_master` ended a working master, for the user.
    dropped: Mutex<Option<String>>,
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

    fn kill_master(&self) {
        if let Some(mut child) = self.master.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn drop_master(&self, why: &str) {
        *self.dropped.lock().unwrap() = Some(why.into());
        self.kill_master();
    }

    fn control(&self, op: &str) -> Result<Output, String> {
        self.cmd().args(["-O", op]).arg(&self.host).stdin(Stdio::null()).output().map_err(|e| e.to_string())
    }

    fn run_cmd(&self, script: &str) -> Command {
        let mut c = self.cmd();
        c.arg(&self.host).arg(format!("sh -c {}", quote(script))).stdin(Stdio::null());
        c
    }

    /// sh runs `script` on the host, over the master, until `done`: over a dead connection ssh can hang for minutes.
    fn run_until(&self, script: &str, done: &dyn Fn() -> bool) -> Result<Output, String> {
        output_until(self.run_cmd(script), done)
    }

    /// `op` is forward or cancel; cancel takes the same spec that forward got.
    fn tcp_forward(&self, op: &str, local: u16, remote: u16, done: &dyn Fn() -> bool) -> Result<(), String> {
        let mut c = self.cmd();
        c.args(["-O", op, "-L"]).arg(format!("localhost:{local}:localhost:{remote}")).arg(&self.host).stdin(Stdio::null());
        check(&output_until(c, done)?, &format!("forwarding port {remote}"))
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

    fn wait_ready(&self) -> Result<(), String> {
        let start = Instant::now();
        loop {
            if let Some(error) = self.master_exited() {
                return Err(error);
            }
            if self.control("check").is_ok_and(|o| o.status.success()) {
                return Ok(());
            }
            if start.elapsed() > Duration::from_secs(60) {
                return Err("ssh did not connect within a minute".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// The master's error when it exited.
    fn master_exited(&self) -> Option<String> {
        let mut guard = self.master.lock().unwrap();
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

    fn wait_master(&self, stop: &AtomicBool) -> String {
        loop {
            if let Some(error) = self.master_exited() {
                return error;
            }
            if stop.load(Ordering::SeqCst) {
                return String::new();
            }
            if self.master.lock().unwrap().is_none() {
                return self.dropped.lock().unwrap().take().unwrap_or_else(|| "the connection dropped".into());
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }
}

/// The command's output, or an error once `done` while it still runs. Its output must fit the pipe buffers.
fn output_until(mut c: Command, done: &dyn Fn() -> bool) -> Result<Output, String> {
    let mut child = c.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    loop {
        if child.try_wait().map_err(|e| e.to_string())?.is_some() {
            return child.wait_with_output().map_err(|e| e.to_string());
        }
        if done() {
            let _ = child.kill();
            let _ = child.wait();
            return Err("stopped".into());
        }
        std::thread::sleep(Duration::from_millis(100));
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

fn keep_up(opts: &Options, link: &Link, stop: &AtomicBool, on_event: &dyn Fn(Event)) {
    let mut worked = false;
    let mut delay = Duration::from_secs(1);
    let mut asked_hooks = false;
    while !stop.load(Ordering::SeqCst) {
        match connect(opts, link, on_event) {
            Ok(setup) => {
                worked = true;
                delay = Duration::from_secs(1);
                on_event(Event::Connected { url: setup.url, version: setup.version });
                if !setup.hooks && !asked_hooks {
                    asked_hooks = true;
                    on_event(Event::NoHooks);
                }
                let error = match link {
                    // The dev servers are forwarded while the connection lasts.
                    Link::Ssh(ssh) => {
                        let lost = AtomicBool::new(false);
                        std::thread::scope(|s| {
                        s.spawn(|| forward::keep(ssh, &opts.client, &|| stop.load(Ordering::SeqCst) || lost.load(Ordering::SeqCst)));
                        let error = link.wait_lost(stop);
                        lost.store(true, Ordering::SeqCst);
                        error
                        })
                    }
                    Link::Local(_) => link.wait_lost(stop),
                };
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                on_event(Event::Lost { error, retry_in: delay });
            }
            Err(_) if stop.load(Ordering::SeqCst) => break,
            Err(e) if !worked => {
                link.stop();
                on_event(Event::Failed(e));
                return;
            }
            Err(e) => on_event(Event::Lost { error: e, retry_in: delay }),
        }
        link.close();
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

fn connect(opts: &Options, link: &Link, on_event: &dyn Fn(Event)) -> Result<Setup, String> {
    link.open(on_event)?;
    let place = link.place();

    on_event(Event::Step(format!("Checking jugglr on {place}")));
    let probe = link.run(
        &format!(
            "uname -s; uname -m; {REMOTE_BIN} --version 2>/dev/null || echo none; \
             grep -Eqs \"jugglr'? report\" \"$HOME/.claude/settings.json\" && echo hooks || echo nohooks"
        ),
        None,
    )?;
    check(&probe, &format!("checking {place}"))?;
    let probe = String::from_utf8_lossy(&probe.stdout).into_owned();
    let mut lines = probe.lines().map(str::trim);
    let (os, arch) = (lines.next().unwrap_or(""), lines.next().unwrap_or(""));
    let (installed, hooks) = (lines.next().unwrap_or(""), lines.next() == Some("hooks"));

    let want = opts.dist.version()?;
    if installed.strip_prefix("jugglr ") != Some(want.as_str()) {
        on_event(Event::Step(format!("Installing jugglr {want} on {place}")));
        let archive = opts.dist.archive(os, arch)?;
        // tar first unpacks beside the binary: a running server keeps its old file, and a broken copy replaces nothing.
        let out = link.run(
            "d=\"$HOME/.jugglr\"; mkdir -p \"$d/bin\" \"$d/new\" && tar -xzf - -C \"$d/new\" && mv -f \"$d/new/jugglr\" \"$d/bin/jugglr\"",
            Some(&archive),
        )?;
        check(&out, "installing jugglr")?;
    }

    on_event(Event::Step("Starting the jugglr server".into()));
    // A login shell gives the server the PATH the user has in a terminal: it runs tmux, claude, git and glab.
    // A Mac app started from the Dock has only a short PATH of its own.
    let out = link.run(&server_cmd(""), None)?;
    check(&out, "starting the server")?;
    let info = server_line(&String::from_utf8_lossy(&out.stdout))?;
    let (Some(socket), Some(token)) = (info["socket"].as_str(), info["token"].as_str()) else {
        return Err("the server gave no socket or token".into());
    };
    link.forward(opts.port, socket)?;
    Ok(Setup {
        url: format!("http://127.0.0.1:{}/?token={token}", opts.port),
        version: info["version"].as_str().unwrap_or_default().to_string(),
        hooks,
    })
}

/// A login shell gives the server the PATH and XDG directories the user has in a terminal.
fn server_cmd(arg: &str) -> String {
    format!("exec \"${{SHELL:-sh}}\" -l -c \"exec {REMOTE_BIN} server {arg}\"")
}

/// The JSON line of `jugglr server`. Login shells can print other lines first.
fn server_line(stdout: &str) -> Result<Value, String> {
    stdout
        .lines()
        .rev()
        .find_map(|l| serde_json::from_str::<Value>(l.trim()).ok().filter(Value::is_object))
        .ok_or_else(|| format!("the server answered no status line: {}", stdout.trim()))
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
    fn picks_the_archive_for_the_system() {
        let dir = std::env::temp_dir().join(format!("jugglr-dist-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("jugglr-aarch64-linux.tar.gz"), "").unwrap();
        let dist = Dist { dir: dir.clone() };
        assert!(dist.archive("Linux", "arm64").is_ok());
        assert!(dist.archive("Linux", "x86_64").unwrap_err().starts_with("missing"));
        assert!(dist.archive("Linux", "riscv64").is_err());
        assert!(dist.archive("Darwin", "arm64").unwrap_err().starts_with("missing"));
        assert!(dist.archive("FreeBSD", "amd64").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
