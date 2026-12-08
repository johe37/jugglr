//! Scheduled agents: a task that starts an agent at set times. Each run gets its own worktree and branch,
//! so it never touches the checkout you work in.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::Hub;
use crate::config::shorten;

/// When a schedule runs, in the hub machine's local time. Times are "HH:MM".
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum When {
    Daily { time: String },
    Weekdays { time: String },
    /// day: 0 is Sunday.
    Weekly { day: u8, time: String },
    /// date: "YYYY-MM-DD".
    Once { date: String, time: String },
    Cron { cron: String },
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Schedule {
    pub id: String,
    /// The repo the runs branch off.
    pub path: String,
    pub prompt: String,
    pub when: When,
    #[serde(default)]
    pub permission: Permission,
    #[serde(default)]
    pub model: String,
    /// Passed to Claude's --allowedTools, such as `Bash(cargo test:*) Edit`.
    #[serde(default)]
    pub tools: String,
    pub enabled: bool,
    /// Slots up to this time are handled: saving or resuming a schedule never runs the slots that passed before.
    pub done_until: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Permission {
    /// Claude edits files without asking; other tools still ask.
    #[default]
    AcceptEdits,
    Ask,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Run {
    pub id: String,
    pub schedule: Option<String>,
    pub prompt: String,
    pub path: String,
    pub started: u64,
    /// The slot this run was due at, when the hub was not running then.
    #[serde(default)]
    pub late_for: Option<u64>,
    #[serde(default)]
    pub dir: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub base: Option<String>,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    /// What merging it said, such as "Merged 2 commits from … into master".
    #[serde(default)]
    pub merged: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct Store {
    #[serde(default)]
    schedules: Vec<Schedule>,
    #[serde(default)]
    runs: Vec<Run>,
}

/// The page's form: a new schedule without id.
#[derive(Deserialize)]
pub struct Draft {
    #[serde(default)]
    pub id: Option<String>,
    pub path: String,
    pub prompt: String,
    pub when: When,
    #[serde(default)]
    pub permission: Permission,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub tools: String,
}

const KEEP_RUNS: usize = 100;

static LOCK: Mutex<()> = Mutex::new(());

fn file() -> PathBuf {
    crate::config::state_dir().join("schedules.json")
}

fn load() -> Store {
    std::fs::read(file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Change the store under the lock, and save it when f succeeds.
fn edit<T>(f: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load();
    let out = f(&mut store)?;
    let path = file();
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_vec_pretty(&store).map_err(|e| e.to_string())?;
    let _ = std::fs::create_dir_all(crate::config::state_dir());
    std::fs::write(&tmp, text).and_then(|()| std::fs::rename(&tmp, &path)).map_err(|e| format!("Could not save the schedules: {e}"))?;
    Ok(out)
}

fn now() -> u64 {
    crate::state::now()
}

fn new_id() -> String {
    static N: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    format!("{:x}{:x}", now(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed) % 4096)
}

// ---- Time

fn local(t: i64) -> libc::tm {
    // SAFETY: localtime_r only writes the tm we give it.
    unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        libc::localtime_r(&t, &mut tm);
        tm
    }
}

/// The local time with these fields; mktime moves a day past the month's end into the next month.
fn make(year: i32, mon: i32, mday: i32, hour: i32, min: i32) -> i64 {
    // SAFETY: mktime only reads and normalises the tm we give it.
    unsafe {
        let mut tm: libc::tm = std::mem::zeroed();
        tm.tm_year = year;
        tm.tm_mon = mon;
        tm.tm_mday = mday;
        tm.tm_hour = hour;
        tm.tm_min = min;
        tm.tm_isdst = -1;
        libc::mktime(&mut tm) as i64
    }
}

fn hhmm(s: &str) -> Result<(u32, u32), String> {
    let bad = || format!("'{s}' is not a time like 06:00");
    let (h, m) = s.trim().split_once(':').ok_or_else(bad)?;
    let (h, m): (u32, u32) = (h.parse().map_err(|_| bad())?, m.parse().map_err(|_| bad())?);
    if h > 23 || m > 59 {
        return Err(bad());
    }
    Ok((h, m))
}

/// A five-field cron line: minute, hour, day of month, month, day of week.
#[derive(Debug, PartialEq)]
struct Cron {
    minutes: u64,
    hours: u64,
    days: u64,
    months: u64,
    weekdays: u64,
    any_day: bool,
    any_weekday: bool,
}

fn field(text: &str, min: u32, max: u32, name: &str) -> Result<u64, String> {
    let bad = || format!("The {name} field '{text}' is not valid");
    let mut mask = 0u64;
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((r, s)) => (r, s.parse::<u32>().ok().filter(|s| *s > 0).ok_or_else(bad)?),
            None => (part, 1),
        };
        let (lo, hi) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            (a.parse().map_err(|_| bad())?, b.parse().map_err(|_| bad())?)
        } else {
            let n: u32 = range.parse().map_err(|_| bad())?;
            // "5/10" means from 5 to the end, in steps of 10.
            (n, if part.contains('/') { max } else { n })
        };
        if lo < min || hi > max || lo > hi {
            return Err(bad());
        }
        for n in (lo..=hi).step_by(step as usize) {
            mask |= 1 << n;
        }
    }
    Ok(mask)
}

impl Cron {
    fn parse(line: &str) -> Result<Cron, String> {
        let f: Vec<&str> = line.split_whitespace().collect();
        let [mi, h, dom, mon, dow] = f[..] else {
            return Err("A cron line has five fields: minute hour day month weekday".into());
        };
        let mut weekdays = field(dow, 0, 7, "weekday")?;
        // Both 0 and 7 are Sunday.
        if weekdays & (1 << 7) != 0 {
            weekdays = (weekdays | 1) & !(1 << 7);
        }
        Ok(Cron {
            minutes: field(mi, 0, 59, "minute")?,
            hours: field(h, 0, 23, "hour")?,
            days: field(dom, 1, 31, "day")?,
            months: field(mon, 1, 12, "month")?,
            weekdays,
            any_day: dom == "*",
            any_weekday: dow == "*",
        })
    }

    fn day_ok(&self, tm: &libc::tm) -> bool {
        if self.months & (1 << (tm.tm_mon + 1)) == 0 {
            return false;
        }
        let dom = self.days & (1 << tm.tm_mday) != 0;
        let dow = self.weekdays & (1 << tm.tm_wday) != 0;
        // As in cron: when both are set, either one will do.
        match (self.any_day, self.any_weekday) {
            (true, true) => true,
            (true, false) => dow,
            (false, true) => dom,
            (false, false) => dom || dow,
        }
    }

    /// The first time after t that the line matches, within about a year.
    fn next_after(&self, t: u64) -> Option<u64> {
        let first = local(t as i64);
        for i in 0..400 {
            let day = local(make(first.tm_year, first.tm_mon, first.tm_mday + i, 12, 0));
            if !self.day_ok(&day) {
                continue;
            }
            for h in (0..24).filter(|h| self.hours & (1 << h) != 0) {
                for m in (0..60).filter(|m| self.minutes & (1 << m) != 0) {
                    let at = make(day.tm_year, day.tm_mon, day.tm_mday, h, m);
                    if at > t as i64 {
                        return Some(at as u64);
                    }
                }
            }
        }
        None
    }
}

enum Spec {
    Cron(Cron),
    At(u64),
}

fn spec(w: &When) -> Result<Spec, String> {
    let at = |t: &str, days: &str| hhmm(t).map(|(h, m)| format!("{m} {h} * * {days}"));
    let line = match w {
        When::Daily { time } => at(time, "*")?,
        When::Weekdays { time } => at(time, "1-5")?,
        When::Weekly { day, time } if *day < 7 => at(time, &day.to_string())?,
        When::Weekly { .. } => return Err("Pick a day of the week".into()),
        When::Cron { cron } => cron.clone(),
        When::Once { date, time } => {
            let (h, m) = hhmm(time)?;
            let bad = || format!("'{date}' is not a date like 2026-12-24");
            let p: Vec<i32> = date.trim().split('-').map(|x| x.parse().map_err(|_| bad())).collect::<Result<_, _>>()?;
            let [y, mo, d] = p[..] else { return Err(bad()) };
            if !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
                return Err(bad());
            }
            return Ok(Spec::At(make(y - 1900, mo - 1, d, h as i32, m as i32).max(0) as u64));
        }
    };
    Cron::parse(&line).map(Spec::Cron)
}

/// The first slot of w after t.
fn next_slot(w: &When, t: u64) -> Option<u64> {
    match spec(w).ok()? {
        Spec::Cron(c) => c.next_after(t),
        Spec::At(at) => (at > t).then_some(at),
    }
}

/// When the schedule runs next; a slot that passed while the hub was down counts, as it runs at once.
fn next_run(s: &Schedule) -> Option<u64> {
    s.enabled.then(|| next_slot(&s.when, s.done_until)).flatten()
}

/// For the form: when a schedule with this timing would run first, or why it never would.
pub fn preview(when: &str) -> Value {
    let w: When = match serde_json::from_str(when) {
        Ok(w) => w,
        Err(e) => return json!({"next": null, "error": format!("Bad timing: {e}")}),
    };
    match spec(&w) {
        Err(e) => json!({"next": null, "error": e}),
        Ok(_) => match next_slot(&w, now()) {
            Some(n) => json!({"next": n, "error": null}),
            None if matches!(w, When::Once { .. }) => json!({"next": null, "error": "That time has passed"}),
            None => json!({"next": null, "error": "This never runs"}),
        },
    }
}

// ---- Running

/// A branch name part from the task: the skill's name, or its first words.
fn slug(prompt: &str) -> String {
    let p = prompt.trim();
    let words: String = match p.strip_prefix('/') {
        Some(rest) => rest.split_whitespace().next().unwrap_or_default().replace(':', "-"),
        None => p.split_whitespace().take(4).collect::<Vec<_>>().join("-"),
    };
    let s: String = words.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let s = s.split('-').filter(|x| !x.is_empty()).collect::<Vec<_>>().join("-");
    let s: String = s.chars().take(32).collect();
    if s.is_empty() { "task".into() } else { s.trim_end_matches('-').to_string() }
}

fn stamp(t: u64) -> String {
    let tm = local(t as i64);
    format!("{:04}{:02}{:02}-{:02}{:02}", tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min)
}

/// The command line that starts Claude on the task, unattended.
fn command_line(d: &Draft) -> String {
    let mut line = format!("{} {}", crate::agent::command(), crate::tmux::shell_quote(d.prompt.trim()));
    if d.permission == Permission::AcceptEdits {
        line.push_str(" --permission-mode acceptEdits");
    }
    if !d.model.trim().is_empty() {
        line.push_str(&format!(" --model {}", crate::tmux::shell_quote(d.model.trim())));
    }
    if !d.tools.trim().is_empty() {
        line.push_str(&format!(" --allowedTools {}", crate::tmux::shell_quote(d.tools.trim())));
    }
    line
}

fn check(d: &Draft) -> Result<(), String> {
    if d.prompt.trim().is_empty() {
        return Err("Write what the agent should do".into());
    }
    if !Path::new(&d.path).is_dir() {
        return Err(format!("{} is not a directory", shorten(&d.path)));
    }
    crate::git::run(&d.path, 5, "git", &["rev-parse", "--show-toplevel"]).map_err(|_| format!("{} is not a git repository", shorten(&d.path)))?;
    spec(&d.when).map(|_| ())
}

/// Start the task now in a new worktree, and remember the run, also when it fails to start.
pub fn start(hub: &Hub, d: &Draft, schedule: Option<String>, late_for: Option<u64>) -> Result<Run, String> {
    let started = now();
    let mut run = Run { id: new_id(), schedule, prompt: d.prompt.trim().into(), path: d.path.clone(), started, late_for, dir: None, branch: None, base: None, workspace: None, error: None, merged: None };
    let made = (|| -> Result<(String, String, String, String), String> {
        if !crate::agent::is_claude() {
            return Err("Scheduled runs need Claude Code as the agent".into());
        }
        crate::agent::require(Some(&crate::agent::command()))?;
        check(d)?;
        let name = format!("scheduled/{}-{}", slug(&d.prompt), stamp(started));
        let mut branch = name.clone();
        for n in 2.. {
            let taken = crate::git::run(&d.path, 5, "git", &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok();
            if !taken {
                break;
            }
            branch = format!("{name}-{n}");
        }
        let (dir, base) = crate::git::start_branch(&d.path, &branch, &crate::config::worktree_dir())?;
        let dir = crate::tmux::canonical(&dir);
        match super::actions::new_workspace(&dir, &crate::agent::name(), Some(&command_line(d))) {
            Ok((session, _)) => Ok((dir, branch, base, session)),
            Err(e) => {
                // Nothing ran in the new worktree, so it and its branch go.
                let _ = remove_worktree(&d.path, &dir, &branch);
                Err(e)
            }
        }
    })();
    match made {
        Ok((dir, branch, base, session)) => {
            run.dir = Some(dir);
            run.branch = Some(branch);
            run.base = Some(base);
            run.workspace = Some(session);
        }
        Err(e) => run.error = Some(e),
    }
    let saved = run.clone();
    edit(|s| {
        s.runs.insert(0, saved);
        s.runs.truncate(KEEP_RUNS);
        Ok(())
    })?;
    hub.refresh();
    Ok(run)
}

/// Run the schedules that are due. A slot missed while the hub was down runs once, however many passed.
fn tick(hub: &Hub) {
    let t = now();
    let any = load().schedules.iter().any(|s| s.enabled && next_slot(&s.when, s.done_until).is_some_and(|n| n <= t));
    if !any {
        return;
    }
    let due: Vec<(Schedule, u64)> = match edit(|store| {
        let mut due = vec![];
        for s in store.schedules.iter_mut().filter(|s| s.enabled) {
            let Some(first) = next_slot(&s.when, s.done_until).filter(|n| *n <= t) else { continue };
            let mut last = first;
            while let Some(n) = next_slot(&s.when, last).filter(|n| *n <= t) {
                last = n;
            }
            s.done_until = t;
            due.push((s.clone(), last));
        }
        Ok(due)
    }) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("jugglr: {e}");
            return;
        }
    };
    for (s, slot) in due {
        let d = Draft { id: Some(s.id.clone()), path: s.path, prompt: s.prompt, when: s.when, permission: s.permission, model: s.model, tools: s.tools };
        // Two minutes late is still on time: the check runs every 20 seconds.
        let late = (t.saturating_sub(slot) > 120).then_some(slot);
        let text = match start(hub, &d, Some(s.id), late) {
            Ok(r) => match r.error {
                None => (format!("Started the scheduled run {}", short_prompt(&r.prompt)), false),
                Some(e) => (format!("The scheduled run {} could not start: {e}", short_prompt(&r.prompt)), true),
            },
            Err(e) => (e, true),
        };
        let _ = hub.events.send(Arc::from(json!({"type": "notice", "text": text.0, "error": text.1}).to_string()));
    }
}

fn short_prompt(p: &str) -> String {
    let line = p.lines().next().unwrap_or_default();
    if line.chars().count() > 40 { format!("{}…", line.chars().take(40).collect::<String>()) } else { line.to_string() }
}

pub fn spawn(hub: Arc<Hub>) {
    std::thread::spawn(move || {
        loop {
            tick(&hub);
            std::thread::sleep(Duration::from_secs(20));
        }
    });
}

// ---- What the page asks

pub fn save(d: Draft) -> Result<String, String> {
    check(&d)?;
    let t = now();
    edit(|store| {
        let path = crate::tmux::canonical(&d.path);
        match d.id.as_deref().and_then(|id| store.schedules.iter_mut().find(|s| s.id == id)) {
            Some(s) => {
                s.path = path;
                s.prompt = d.prompt.trim().into();
                s.when = d.when;
                s.permission = d.permission;
                s.model = d.model.trim().into();
                s.tools = d.tools.trim().into();
                s.done_until = t;
                Ok("Saved the schedule".into())
            }
            None => {
                let s = Schedule { id: new_id(), path, prompt: d.prompt.trim().into(), when: d.when, permission: d.permission, model: d.model.trim().into(), tools: d.tools.trim().into(), enabled: true, done_until: t };
                store.schedules.push(s);
                Ok("Scheduled".into())
            }
        }
    })
}

pub fn set_enabled(id: &str, on: bool) -> Result<String, String> {
    edit(|store| {
        let s = store.schedules.iter_mut().find(|s| s.id == id).ok_or("This schedule is gone")?;
        s.enabled = on;
        // Resuming starts from now: the slots that passed while paused do not run.
        s.done_until = now();
        Ok(if on { "Resumed the schedule" } else { "Paused the schedule" }.into())
    })
}

pub fn delete(id: &str) -> Result<String, String> {
    edit(|store| {
        let n = store.schedules.len();
        store.schedules.retain(|s| s.id != id);
        if store.schedules.len() == n {
            return Err("This schedule is gone".into());
        }
        Ok("Deleted the schedule. Its runs stay.".into())
    })
}

fn find_run(id: &str) -> Result<Run, String> {
    load().runs.into_iter().find(|r| r.id == id).ok_or_else(|| "This run is gone".to_string())
}

/// The run's tmux session, wherever the workspace was renamed to.
fn session_of(hub: &Hub, r: &Run) -> Option<String> {
    let dir = r.dir.as_deref()?;
    hub.snapshot().workspaces.iter().find(|w| crate::tmux::canonical(&w.path) == dir).map(|w| w.name.clone())
}

/// Put the run's commits on its base branch, then remove its workspace, worktree and branch.
pub fn merge(hub: &Hub, id: &str) -> Result<String, String> {
    let r = find_run(id)?;
    let dir = r.dir.clone().ok_or("This run has no branch")?;
    let working = hub.snapshot().agents.iter().any(|a| crate::tmux::canonical(&a.path) == dir && a.status == crate::state::Status::Working);
    if working {
        return Err("The agent is still working. Merge when it is done.".into());
    }
    let merged = crate::git::merge_back(&dir)?;
    if let Some(s) = session_of(hub, &r) {
        let _ = crate::tmux::kill_session(&s);
    }
    let cleaned = crate::git::remove_branch(&dir);
    edit(|store| {
        if let Some(x) = store.runs.iter_mut().find(|x| x.id == id) {
            x.merged = Some(merged.clone());
        }
        Ok(())
    })?;
    hub.refresh();
    Ok(match cleaned {
        Ok(_) => merged,
        Err(e) => format!("{merged}. The worktree stays: {e}"),
    })
}

/// Throw the run away: its workspace, worktree with any changes, and branch.
pub fn discard(hub: &Hub, id: &str) -> Result<String, String> {
    let r = find_run(id)?;
    if let Some(s) = session_of(hub, &r) {
        let _ = crate::tmux::kill_session(&s);
    }
    if let (Some(dir), Some(branch)) = (&r.dir, &r.branch) {
        remove_worktree(&r.path, dir, branch)?;
    }
    edit(|store| {
        store.runs.retain(|x| x.id != id);
        Ok(())
    })?;
    hub.refresh();
    Ok("Discarded the run".into())
}

/// Remove the worktree with any changes in it, and the branch, with or without commits.
fn remove_worktree(repo: &str, dir: &str, branch: &str) -> Result<(), String> {
    if Path::new(dir).exists() {
        crate::git::run(repo, 60, "git", &["worktree", "remove", "--force", dir])?;
        // The repo's folder of worktrees goes with its last one; remove_dir refuses while others are in it.
        if let Some(parent) = Path::new(dir).parent() {
            let _ = std::fs::remove_dir(parent);
        }
    }
    let exists = crate::git::run(repo, 5, "git", &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok();
    if exists {
        crate::git::run(repo, 5, "git", &["branch", "-q", "-D", branch])?;
    }
    Ok(())
}

/// Take a run off the list that has nothing left to throw away.
pub fn dismiss(id: &str) -> Result<String, String> {
    edit(|store| {
        store.runs.retain(|x| x.id != id);
        Ok(String::new())
    })
}

pub fn state() -> Value {
    let store = load();
    let name = |p: &str| Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    json!({
        "schedules": store.schedules.iter().map(|s| json!({
            "id": s.id,
            "path": s.path,
            "short_path": shorten(&s.path),
            "repo": name(&s.path),
            "prompt": s.prompt,
            "when": s.when,
            "permission": s.permission,
            "model": s.model,
            "tools": s.tools,
            "enabled": s.enabled,
            "next": next_run(s),
            "last": store.runs.iter().find(|r| r.schedule.as_deref() == Some(&s.id)).map(|r| r.started),
        })).collect::<Vec<_>>(),
        "runs": store.runs.iter().map(|r| json!({
            "id": r.id,
            "schedule": r.schedule,
            "prompt": r.prompt,
            "path": r.path,
            "repo": name(&r.path),
            "started": r.started,
            "late_for": r.late_for,
            "dir": r.dir,
            "branch": r.branch,
            "base": r.base,
            "workspace": r.workspace,
            "error": r.error,
            "merged": r.merged,
            "gone": r.merged.is_none() && r.dir.as_deref().is_some_and(|d| !Path::new(d).exists()),
        })).collect::<Vec<_>>(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cron_fields() {
        let c = Cron::parse("0,30 6 * * 1-5").unwrap();
        assert_eq!(c.minutes, 1 | 1 << 30);
        assert_eq!(c.hours, 1 << 6);
        assert_eq!(c.weekdays, 0b111110);
        assert!(c.any_day && !c.any_weekday);
        assert_eq!(Cron::parse("*/15 * * * 7").unwrap().minutes, 1 | 1 << 15 | 1 << 30 | 1 << 45);
        assert_eq!(Cron::parse("* * * * 7").unwrap().weekdays, 1, "7 is Sunday");
        assert_eq!(Cron::parse("5/20 * * * *").unwrap().minutes, 1 << 5 | 1 << 25 | 1 << 45);
        assert!(Cron::parse("60 * * * *").is_err());
        assert!(Cron::parse("* * *").is_err());
        assert!(Cron::parse("1-x * * * *").is_err());
    }

    #[test]
    fn finds_the_next_weekday_slot() {
        let w = When::Weekdays { time: "06:00".into() };
        let mut t = now();
        for _ in 0..10 {
            let n = next_slot(&w, t).unwrap();
            let tm = local(n as i64);
            assert!((1..=5).contains(&tm.tm_wday), "a weekday");
            assert_eq!((tm.tm_hour, tm.tm_min), (6, 0));
            assert!(n > t && n - t <= 4 * 86400, "at most a long weekend away");
            t = n;
        }
    }

    #[test]
    fn runs_once_only_in_the_future() {
        let past = When::Once { date: "2001-01-01".into(), time: "06:00".into() };
        assert_eq!(next_slot(&past, now()), None);
        let future = When::Once { date: "2999-12-24".into(), time: "18:30".into() };
        let tm = local(next_slot(&future, now()).unwrap() as i64);
        assert_eq!((tm.tm_year + 1900, tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min), (2999, 12, 24, 18, 30));
        assert!(spec(&When::Once { date: "24/12".into(), time: "06:00".into() }).is_err());
        assert!(spec(&When::Daily { time: "25:00".into() }).is_err());
    }

    #[test]
    fn names_branches_after_the_task() {
        assert_eq!(slug("/deps-update minor only"), "deps-update");
        assert_eq!(slug("/git:sync"), "git-sync");
        assert_eq!(slug("Fix the flaky tests, please"), "fix-the-flaky-tests");
        assert_eq!(slug("  "), "task");
    }

    #[test]
    fn reads_the_timing_the_page_sends() {
        let w: When = serde_json::from_str(r#"{"kind":"weekly","day":1,"time":"05:00"}"#).unwrap();
        assert_eq!(w, When::Weekly { day: 1, time: "05:00".into() });
        assert_eq!(preview(r#"{"kind":"cron","cron":"nope"}"#)["error"], "A cron line has five fields: minute hour day month weekday");
    }
}
