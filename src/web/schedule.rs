//! Scheduled agents: a task that starts an agent at set times. Each schedule has its own folder that jugglr
//! picks, as for chats. The task says which repos it works on; the agent may reach the configured roots.
//! The agents run in a hidden tmux session, so they show in the Scheduled view and not as workspaces.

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
    /// The folder every run of this schedule starts in, so the agent can keep notes there between runs.
    #[serde(default)]
    pub dir: String,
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
    pub started: u64,
    /// The slot this run was due at, when the hub was not running then.
    #[serde(default)]
    pub late_for: Option<u64>,
    #[serde(default)]
    pub dir: Option<String>,
    /// The tmux window and pane of the run's agent, in the hidden session.
    #[serde(default)]
    pub window: Option<String>,
    #[serde(default)]
    pub pane: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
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
    format!("{:x}-{:03x}", now(), N.fetch_add(1, std::sync::atomic::Ordering::Relaxed) % 4096)
}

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

/// A folder name from the task: the skill's name, or its first words.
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

/// Where the schedules' folders are: in the chat folder, since they are agents outside any repo too.
fn base() -> PathBuf {
    Path::new(&crate::config::expand(&crate::config::current().chat_dir)).join("scheduled")
}

/// A folder for a new schedule that no other schedule has. A folder left by a deleted schedule is
/// skipped too, but not one a test run of a draft made: the saved schedule keeps that one.
fn new_folder(prompt: &str, taken: &[&str], drafts: &[&str]) -> String {
    let name = slug(prompt);
    let mut dir = base().join(&name);
    for n in 2.. {
        let d = dir.display().to_string();
        if !taken.contains(&d.as_str()) && (!dir.exists() || drafts.contains(&d.as_str())) {
            break;
        }
        dir = base().join(format!("{name}-{n}"));
    }
    dir.display().to_string()
}

fn draft_folder(store: &Store, prompt: &str) -> String {
    let taken: Vec<&str> = store.schedules.iter().map(|s| s.dir.as_str()).collect();
    let drafts: Vec<&str> = store.runs.iter().filter(|r| r.schedule.is_none()).filter_map(|r| r.dir.as_deref()).collect();
    new_folder(prompt, &taken, &drafts)
}

/// The folder a new schedule with this task gets.
pub fn folder_for(prompt: &str) -> String {
    shorten(&draft_folder(&load(), prompt))
}

/// The roots from config.toml that exist, and whether Claude trusts them.
fn all_roots() -> Vec<(String, bool)> {
    let cfg = crate::config::current();
    let roots = cfg.roots.iter().map(|r| crate::config::expand(r)).filter(|r| Path::new(r).is_dir());
    roots.map(|r| (r.clone(), crate::state::trusted(&r))).collect()
}

/// The roots the agent may read and edit the repos under. An untrusted one is left out: with --add-dir,
/// Claude asks about it before it starts, and its default answer exits.
fn roots() -> Vec<String> {
    all_roots().into_iter().filter(|(_, t)| *t).map(|(r, _)| r).collect()
}

/// The command line that starts Claude on the task, unattended.
fn command_line(d: &Draft) -> String {
    let q = crate::tmux::shell_quote;
    let mut line = format!("{} {}", crate::agent::command(), q(d.prompt.trim()));
    if d.permission == Permission::AcceptEdits {
        line.push_str(" --permission-mode acceptEdits");
    }
    for r in roots() {
        line.push_str(&format!(" --add-dir {}", q(&r)));
    }
    if !d.model.trim().is_empty() {
        line.push_str(&format!(" --model {}", q(d.model.trim())));
    }
    // Last: it takes all the words after it.
    if !d.tools.trim().is_empty() {
        line.push_str(&format!(" --allowedTools {}", q(d.tools.trim())));
    }
    line
}

fn check(d: &Draft) -> Result<(), String> {
    if d.prompt.trim().is_empty() {
        return Err("Write what the agent should do".into());
    }
    spec(&d.when).map(|_| ())
}

const SESSION: &str = "_scheduled";

/// A window in the hidden session that runs command in dir; its window and pane ids.
fn spawn_window(dir: &str, name: &str, command: &str) -> Result<(String, String), String> {
    let (dir, name) = (crate::tmux::literal(dir), crate::tmux::literal(name));
    let tail = ["-P", "-F", "#{window_id} #{pane_id}", "-c", &dir, "-n", &name, command];
    let target = format!("={SESSION}:");
    // The session goes away with its last window, so it is made when missing.
    let out = crate::tmux::call(&[&["new-window", "-d", "-t", &target][..], &tail].concat())
        .or_else(|_| crate::tmux::call(&[&["new-session", "-d", "-s", SESSION][..], &tail].concat()))?;
    let (w, p) = out.trim().split_once(' ').ok_or("tmux did not say which window it made")?;
    Ok((w.to_string(), p.to_string()))
}

/// Start the task now in its schedule's folder, and remember the run, also when it fails to start.
pub fn start(hub: &Hub, d: &Draft, late_for: Option<u64>) -> Result<Run, String> {
    let started = now();
    let store = load();
    let saved = d.id.as_deref().and_then(|id| store.schedules.iter().find(|s| s.id == id));
    let dir = match saved {
        Some(s) if !s.dir.is_empty() => s.dir.clone(),
        // A test run of a draft shares the folder its task would get.
        _ => draft_folder(&store, &d.prompt),
    };
    let mut run = Run { id: new_id(), schedule: saved.map(|s| s.id.clone()), prompt: d.prompt.trim().into(), started, late_for, dir: Some(dir.clone()), window: None, pane: None, error: None };
    let made = (|| -> Result<(String, String), String> {
        if !crate::agent::is_claude() {
            return Err("Scheduled runs need Claude Code as the agent".into());
        }
        crate::agent::require(Some(&crate::agent::command()))?;
        check(d)?;
        std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", shorten(&dir)))?;
        spawn_window(&crate::tmux::canonical(&dir), &crate::agent::name(), &command_line(d))
    })();
    match made {
        Ok((window, pane)) => {
            run.window = Some(window);
            run.pane = Some(pane);
        }
        Err(e) => run.error = Some(e),
    }
    let keep = run.clone();
    edit(|s| {
        s.runs.insert(0, keep);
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
        let d = Draft { id: Some(s.id), prompt: s.prompt, when: s.when, permission: s.permission, model: s.model, tools: s.tools };
        // Two minutes late is still on time: the check runs every 20 seconds.
        let late = (t.saturating_sub(slot) > 120).then_some(slot);
        let text = match start(hub, &d, late) {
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

pub fn save(d: Draft) -> Result<String, String> {
    check(&d)?;
    let t = now();
    if matches!(d.when, When::Once { .. }) && next_slot(&d.when, t).is_none() {
        return Err("That time has passed".into());
    }
    edit(|store| {
        let dir = draft_folder(store, &d.prompt);
        match d.id.as_deref().and_then(|id| store.schedules.iter_mut().find(|s| s.id == id)) {
            Some(s) => {
                if s.dir.is_empty() {
                    s.dir = dir;
                }
                s.prompt = d.prompt.trim().into();
                s.when = d.when;
                s.permission = d.permission;
                s.model = d.model.trim().into();
                s.tools = d.tools.trim().into();
                s.done_until = t;
                Ok("Saved the schedule".into())
            }
            None => {
                let s = Schedule { id: new_id(), dir, prompt: d.prompt.trim().into(), when: d.when, permission: d.permission, model: d.model.trim().into(), tools: d.tools.trim().into(), enabled: true, done_until: t };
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
        Ok("Deleted the schedule. Its folder and runs stay.".into())
    })
}

fn find_run(id: &str) -> Result<Run, String> {
    load().runs.into_iter().find(|r| r.id == id).ok_or_else(|| "This run is gone".to_string())
}

/// The run's pane, while its window is open.
fn live_pane(r: &Run) -> Option<String> {
    let pane = r.pane.as_deref()?;
    crate::tmux::list_all_panes().iter().any(|p| p.pane_id == pane).then(|| pane.to_string())
}

fn agent_in<'a>(snap: &'a crate::snapshot::Snapshot, pane: &str) -> Option<&'a crate::snapshot::Agent> {
    let hub = crate::tmux::socket_path();
    snap.agents.iter().find(|a| a.target.as_ref().is_some_and(|(s, p)| p == pane && crate::tmux::canonical(s) == hub))
}

/// Take a run off the list, and close its agent's window when it is still open.
pub fn dismiss(hub: &Hub, id: &str) -> Result<String, String> {
    let run = find_run(id)?;
    let pane = live_pane(&run);
    if let Some(p) = &pane {
        if agent_in(&hub.snapshot(), p).is_some_and(|a| a.status == crate::state::Status::Working) {
            return Err("The agent is still working. Open it to stop it first.".into());
        }
        let _ = crate::tmux::kill_window(run.window.as_deref().unwrap_or(p));
    }
    edit(|store| {
        store.runs.retain(|x| x.id != id);
        Ok(())
    })?;
    hub.refresh();
    Ok(if pane.is_some() { "Closed the run".into() } else { String::new() })
}

/// Answer Claude's question whether it may trust the run's folder. Claude runs no hooks before, so no agent shows it.
pub fn trust(id: &str) -> Result<String, String> {
    let run = find_run(id)?;
    let pane = live_pane(&run).ok_or("This run's window is closed")?;
    // Enter takes the highlighted "Yes, proceed".
    crate::tmux::send_key(&crate::tmux::socket_path(), &pane, "Enter")?;
    Ok(format!("Trusted {}", shorten(run.dir.as_deref().unwrap_or_default())))
}

pub fn state(snap: &crate::snapshot::Snapshot) -> Value {
    let store = load();
    let panes: Vec<String> = if store.runs.iter().any(|r| r.pane.is_some()) { crate::tmux::list_all_panes().into_iter().map(|p| p.pane_id).collect() } else { vec![] };
    json!({
        "folder": shorten(&base().display().to_string()),
        "roots": roots().iter().map(|r| shorten(r)).collect::<Vec<_>>(),
        "untrusted_roots": all_roots().iter().filter(|(_, t)| !t).map(|(r, _)| shorten(r)).collect::<Vec<_>>(),
        "schedules": store.schedules.iter().map(|s| json!({
            "id": s.id,
            "dir": s.dir,
            "short_dir": shorten(&s.dir),
            "prompt": s.prompt,
            "when": s.when,
            "permission": s.permission,
            "model": s.model,
            "tools": s.tools,
            "enabled": s.enabled,
            "next": next_run(s),
            "last": store.runs.iter().find(|r| r.schedule.as_deref() == Some(&s.id)).map(|r| r.started),
        })).collect::<Vec<_>>(),
        "runs": store.runs.iter().map(|r| {
            let pane = r.pane.as_deref().filter(|p| panes.iter().any(|x| x == p));
            let agent = pane.and_then(|p| agent_in(snap, p));
            json!({
                "id": r.id,
                "schedule": r.schedule,
                "prompt": r.prompt,
                "started": r.started,
                "late_for": r.late_for,
                "dir": r.dir,
                "open": pane.is_some(),
                "agent": agent.map(|a| &a.key),
                // Before trust, Claude runs no hooks, so the hub sees no agent in the pane yet.
                "needs_trust": pane.is_some() && agent.is_none() && r.dir.as_deref().is_some_and(|d| !crate::state::trusted(d)),
                "error": r.error,
            })
        }).collect::<Vec<_>>(),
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
    fn names_folders_after_the_task() {
        assert_eq!(slug("/deps-update minor only"), "deps-update");
        assert_eq!(slug("/git:sync"), "git-sync");
        assert_eq!(slug("Fix the flaky tests, please"), "fix-the-flaky-tests");
        assert_eq!(slug("  "), "task");
    }

    #[test]
    fn picks_a_folder_no_schedule_has() {
        let first = base().join("deps-update").display().to_string();
        let taken = [first.as_str()];
        assert!(new_folder("/deps-update", &taken, &[]).ends_with("/scheduled/deps-update-2"));
    }

    #[test]
    fn reads_the_timing_the_page_sends() {
        let w: When = serde_json::from_str(r#"{"kind":"weekly","day":1,"time":"05:00"}"#).unwrap();
        assert_eq!(w, When::Weekly { day: 1, time: "05:00".into() });
        assert_eq!(preview(r#"{"kind":"cron","cron":"nope"}"#)["error"], "A cron line has five fields: minute hour day month weekday");
    }
}
