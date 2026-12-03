//! What jugglr reads about other processes. Linux has it in /proc; macOS has no /proc, so there
//! `ps` answers. The ps side builds on Linux too, so a Linux build checks it.

use std::process::Command;

/// The program that opens a URL in the user's browser.
pub const OPENER: &str = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };

pub fn uid() -> u32 {
    // SAFETY: getuid has no preconditions and cannot fail.
    unsafe { libc::getuid() }
}

pub fn alive(pid: u32) -> bool {
    let Ok(pid) = i32::try_from(pid) else { return false };
    // SAFETY: signal 0 only checks that the process exists and that we may signal it.
    let sent = unsafe { libc::kill(pid, 0) == 0 };
    sent || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// The executable's file name, without its directory.
pub fn name(pid: u32) -> Option<String> {
    if cfg!(target_os = "linux") { linux::name(pid) } else { ps::name(pid) }
}

/// The environment as `NAME=value` entries. On macOS a value with spaces comes back cut.
pub fn env(pid: u32) -> Vec<String> {
    if cfg!(target_os = "linux") { linux::env(pid) } else { ps::env(pid) }
}

/// The variable from `env`; the last entry wins, as ps prints the arguments first.
pub fn var(env: &[String], name: &str) -> Option<String> {
    let prefix = format!("{name}=");
    env.iter().rev().find_map(|kv| kv.strip_prefix(&prefix)).map(String::from)
}

/// The foreground process group of the process's terminal.
pub fn tpgid(pid: u32) -> Option<u32> {
    if cfg!(target_os = "linux") { linux::tpgid(pid) } else { ps::tpgid(pid) }
}

/// The command line. On macOS it is split at spaces, quoted or not.
pub fn args(pid: u32) -> Vec<String> {
    if cfg!(target_os = "linux") { linux::args(pid) } else { ps::args(pid) }
}

mod linux {
    fn nul_split(raw: &[u8]) -> Vec<String> {
        raw.split(|&b| b == 0).filter(|a| !a.is_empty()).map(|a| String::from_utf8_lossy(a).into_owned()).collect()
    }

    pub fn name(pid: u32) -> Option<String> {
        std::fs::read_to_string(format!("/proc/{pid}/comm")).ok().map(|s| s.trim().to_string())
    }

    pub fn env(pid: u32) -> Vec<String> {
        nul_split(&std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default())
    }

    pub fn tpgid(pid: u32) -> Option<u32> {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        super::stat_tpgid(&stat)
    }

    pub fn args(pid: u32) -> Vec<String> {
        nul_split(&std::fs::read(format!("/proc/{pid}/cmdline")).unwrap_or_default())
    }
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
mod ps {
    use super::Command;

    fn ps(pid: u32, args: &[&str]) -> Option<String> {
        let out = Command::new("ps").args(args).args(["-p", &pid.to_string()]).output().ok()?;
        out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string()).filter(|s| !s.is_empty())
    }

    pub fn name(pid: u32) -> Option<String> {
        ps(pid, &["-o", "comm="]).map(|c| super::base_name(&c))
    }

    pub fn env(pid: u32) -> Vec<String> {
        ps(pid, &["-E", "-ww", "-o", "command="]).map(|out| super::ps_env(&out)).unwrap_or_default()
    }

    pub fn tpgid(pid: u32) -> Option<u32> {
        ps(pid, &["-o", "tpgid="])?.parse().ok()
    }

    pub fn args(pid: u32) -> Vec<String> {
        ps(pid, &["-ww", "-o", "args="]).map(|a| a.split_whitespace().map(String::from).collect()).unwrap_or_default()
    }
}

fn base_name(path: &str) -> String {
    path.rsplit('/').next().unwrap_or(path).to_string()
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
fn ps_env(out: &str) -> Vec<String> {
    out.split_whitespace().filter(|w| w.contains('=')).map(String::from).collect()
}

/// Fields after the command name, which is in parentheses and can hold spaces: state is first, tpgid sixth.
fn stat_tpgid(stat: &str) -> Option<u32> {
    stat.rsplit_once(')')?.1.split_whitespace().nth(5)?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_this_process() {
        let me = std::process::id();
        assert!(alive(me));
        assert!(!alive(u32::MAX));
        assert!(name(me).is_some());
        assert!(!args(me).is_empty());
        assert!(var(&env(me), "PATH").is_some() || std::env::var_os("PATH").is_none());
    }

    #[test]
    fn reads_the_ps_side() {
        let me = std::process::id();
        assert_eq!(ps::name(me), name(me));
        assert_eq!(ps::tpgid(me), tpgid(me));
        assert!(!ps::args(me).is_empty());
    }

    #[test]
    fn takes_the_last_variable() {
        let env = ps_env("claude --x TMUX=a,1,0 HOME=/h TMUX_PANE=%3 TMUX=/tmp/tmux-501/default,4,0");
        assert_eq!(var(&env, "TMUX").as_deref(), Some("/tmp/tmux-501/default,4,0"));
        assert_eq!(var(&env, "TMUX_PANE").as_deref(), Some("%3"));
        assert_eq!(var(&env, "NOPE"), None);
    }

    #[test]
    fn parses_stat() {
        assert_eq!(stat_tpgid("12 (zsh (x)) S 1 12 12 34816 99 4194304"), Some(99));
    }
}
