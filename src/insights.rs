//! Tokens, prompts and tool calls over time, summed from the Claude Code transcripts.
//!
//! Claude Code removes old transcripts, so the sums are kept per hour in a file of their own.
//! Each scan reads only what the transcripts got since the last one.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, Once};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::config::{home, state_dir};
use crate::state::now;

const RESCAN: Duration = Duration::from_secs(10);
/// Long enough to cover every transcript Claude Code keeps by default (30 days).
const SEEN_DAYS: u64 = 40;
/// 1: shell commands counted. An older file gets them from the transcripts still there.
const VERSION: u32 = 1;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    #[serde(default)]
    pub replies: u64,
}

impl Tokens {
    fn add(&mut self, o: &Tokens) {
        self.input += o.input;
        self.output += o.output;
        self.cache_read += o.cache_read;
        self.cache_write += o.cache_write;
        self.replies += o.replies;
    }
}

#[derive(Debug, PartialEq)]
enum Record {
    Reply { id: String, session: String, ts: u64, cwd: String, model: String, tokens: Tokens, tools: Vec<String>, commands: Vec<String> },
    Prompt { id: String, session: String, ts: u64, cwd: String },
}

#[derive(Default, Serialize, Deserialize)]
struct Saved {
    offsets: Vec<(String, u64)>,
    seen: Vec<(String, u64, u64)>,
    tokens: Vec<(u64, String, String, Tokens)>,
    prompts: Vec<(u64, String, u64)>,
    tools: Vec<(u64, String, u64)>,
    sessions: Vec<(String, String, u64, u64)>,
    #[serde(default)]
    dirs: Vec<(u64, String, Tokens)>,
    #[serde(default)]
    commands: Vec<(u64, String, String, u64)>,
    #[serde(default)]
    version: u32,
}

#[derive(Default)]
struct Sums {
    offsets: HashMap<String, u64>,
    /// Ids already counted, with their time and the file they came from. A reply is written once per
    /// content block, and a resumed session can copy earlier replies into a new file.
    seen: HashMap<String, (u64, u64)>,
    /// By (hour, repo, model).
    tokens: HashMap<(u64, String, String), Tokens>,
    /// By (hour, repo).
    prompts: HashMap<(u64, String), u64>,
    /// By (hour, tool).
    tools: HashMap<(u64, String), u64>,
    /// Session id to (repo, first, last).
    sessions: HashMap<String, (String, u64, u64)>,
    /// By (hour, top directory of the checkout), so a worktree counts on its own.
    dirs: HashMap<(u64, String), Tokens>,
    /// Programs run by the Bash tool, by (hour, repo, program).
    commands: HashMap<(u64, String, String), u64>,
    version: u32,
    loaded: bool,
    scanned: bool,
    /// in_dir's answers by (dir, hour) since the sums last changed: the web hub asks for every workspace in every snapshot.
    in_dir: HashMap<(String, u64), Tokens>,
}

static SUMS: LazyLock<Mutex<Sums>> = LazyLock::new(Default::default);
static START: Once = Once::new();

fn path() -> PathBuf {
    state_dir().join("insights.json")
}

fn start() {
    START.call_once(|| {
        std::thread::spawn(|| {
            let mut repos = Places::new();
            loop {
                scan(&mut repos);
                std::thread::sleep(RESCAN);
            }
        });
    });
}

/// Tokens spent since `start`, or None while the first scan runs. The first call starts the scans.
pub fn since(start_at: u64) -> Option<Tokens> {
    start();
    let s = SUMS.lock().unwrap();
    if !s.scanned {
        return None;
    }
    let mut sum = Tokens::default();
    for ((hour, ..), t) in &s.tokens {
        if hour * 3600 >= start_at {
            sum.add(t);
        }
    }
    Some(sum)
}

/// Tokens spent in the checkout at `dir` from the hour of `start_at` on, or None while the first scan runs.
pub fn in_dir(dir: &str, start_at: u64) -> Option<Tokens> {
    start();
    let key = (dir.to_string(), start_at / 3600);
    if let Some(t) = SUMS.lock().unwrap().in_dir.get(&key) {
        return Some(*t);
    }
    let top = top_of(dir);
    let mut s = SUMS.lock().unwrap();
    if !s.scanned {
        return None;
    }
    let mut sum = Tokens::default();
    for ((hour, d), t) in &s.dirs {
        if *hour >= key.1 && *d == top {
            sum.add(t);
        }
    }
    s.in_dir.insert(key, sum);
    Some(sum)
}

/// Everything since `from`, by hour, for the insights page.
pub fn report(from: u64) -> Value {
    start();
    let s = SUMS.lock().unwrap();
    let h = from / 3600;
    let mut tokens: Vec<_> = s.tokens.iter().filter(|((hr, ..), _)| *hr >= h).collect();
    tokens.sort_by_key(|((hr, ..), _)| *hr);
    json!({
        "ready": s.scanned,
        "tokens": tokens.iter().map(|((hr, repo, model), t)| json!([hr * 3600, repo, model, t.input, t.output, t.cache_read, t.cache_write, t.replies])).collect::<Vec<_>>(),
        "prompts": s.prompts.iter().filter(|((hr, _), _)| *hr >= h).map(|((hr, repo), n)| json!([hr * 3600, repo, n])).collect::<Vec<_>>(),
        "tools": s.tools.iter().filter(|((hr, _), _)| *hr >= h).map(|((hr, tool), n)| json!([hr * 3600, tool, n])).collect::<Vec<_>>(),
        "commands": s.commands.iter().filter(|((hr, ..), _)| *hr >= h).map(|((hr, repo, c), n)| json!([hr * 3600, repo, c, n])).collect::<Vec<_>>(),
        "sessions": s.sessions.values().filter(|(_, _, last)| *last >= from).map(|(repo, first, last)| json!([repo, first, last])).collect::<Vec<_>>(),
    })
}

fn load(s: &mut Sums) {
    let Some(saved) = std::fs::read_to_string(path()).ok().and_then(|t| serde_json::from_str::<Saved>(&t).ok()) else { return };
    s.offsets = saved.offsets.into_iter().collect();
    s.seen = saved.seen.into_iter().map(|(id, t, f)| (id, (t, f))).collect();
    s.tokens = saved.tokens.into_iter().map(|(h, r, m, t)| ((h, r, m), t)).collect();
    s.prompts = saved.prompts.into_iter().map(|(h, r, n)| ((h, r), n)).collect();
    s.tools = saved.tools.into_iter().map(|(h, t, n)| ((h, t), n)).collect();
    s.sessions = saved.sessions.into_iter().map(|(id, r, a, b)| (id, (r, a, b))).collect();
    s.dirs = saved.dirs.into_iter().map(|(h, d, t)| ((h, d), t)).collect();
    s.commands = saved.commands.into_iter().map(|(h, r, c, n)| ((h, r, c), n)).collect();
    s.version = saved.version;
}

fn to_save(s: &Sums) -> Saved {
    Saved {
        offsets: s.offsets.iter().map(|(k, v)| (k.clone(), *v)).collect(),
        seen: s.seen.iter().map(|(k, (t, f))| (k.clone(), *t, *f)).collect(),
        tokens: s.tokens.iter().map(|((h, r, m), t)| (*h, r.clone(), m.clone(), *t)).collect(),
        prompts: s.prompts.iter().map(|((h, r), n)| (*h, r.clone(), *n)).collect(),
        tools: s.tools.iter().map(|((h, t), n)| (*h, t.clone(), *n)).collect(),
        sessions: s.sessions.iter().map(|(id, (r, a, b))| (id.clone(), r.clone(), *a, *b)).collect(),
        dirs: s.dirs.iter().map(|((h, d), t)| (*h, d.clone(), *t)).collect(),
        commands: s.commands.iter().map(|((h, r, c), n)| (*h, r.clone(), c.clone(), *n)).collect(),
        version: s.version,
    }
}

fn save(saved: &Saved) {
    let dir = state_dir();
    let _ = std::fs::create_dir_all(&dir);
    let tmp = dir.join(format!(".insights.{}", std::process::id()));
    if std::fs::write(&tmp, serde_json::to_string(saved).unwrap()).is_ok() {
        let _ = std::fs::rename(&tmp, path());
    }
}

/// Repository and top directory, by cwd.
type Places = HashMap<String, (String, String)>;

fn scan(repos: &mut Places) {
    let (offsets, version) = {
        let mut s = SUMS.lock().unwrap();
        if !s.loaded {
            s.loaded = true;
            load(&mut s);
        }
        (s.offsets.clone(), s.version)
    };
    let mut old = vec![];
    if version < VERSION {
        for (key, &end) in &offsets {
            read_from(Path::new(key), 0, end, &mut old);
        }
    }
    let mut files = vec![];
    walk(&home().join(".claude/projects"), &mut files);
    let mut found = vec![];
    let mut new_offsets = HashMap::new();
    for (path, len) in files {
        let key = path.to_string_lossy().into_owned();
        // A file that shrank was rewritten: read it again; the ids keep replies from counting twice.
        let from = offsets.get(&key).copied().filter(|&o| o <= len).unwrap_or(0);
        let read = if from < len { read_from(&path, from, u64::MAX, &mut found) } else { 0 };
        new_offsets.insert(key, from + read);
    }

    let mut s = SUMS.lock().unwrap();
    let changed = !found.is_empty() || new_offsets.len() != s.offsets.len() || version < VERSION;
    if version < VERSION {
        add_commands(&mut s, old, repos);
        s.version = VERSION;
    }
    s.offsets = new_offsets;
    for (file, r) in found {
        apply(&mut s, file, r, repos);
    }
    let cutoff = now().saturating_sub(SEEN_DAYS * 86400);
    s.seen.retain(|_, (t, _)| *t >= cutoff);
    s.scanned = true;
    if changed {
        s.in_dir.clear();
        let saved = to_save(&s);
        drop(s);
        save(&saved);
    }
}

/// Counts the commands in records read before the hub counted commands; the rest of them is in the sums already.
fn add_commands(s: &mut Sums, records: Vec<(u64, Record)>, repos: &mut Places) {
    s.commands.clear();
    let mut seen: HashMap<String, u64> = HashMap::new();
    for (file, r) in records {
        let Record::Reply { id, session, ts, cwd, commands, .. } = r else { continue };
        if commands.is_empty() || *seen.entry(id).or_insert(file) != file {
            continue;
        }
        let repo = match s.sessions.get(&session) {
            Some((repo, ..)) => repo.clone(),
            None => repos.entry(cwd).or_insert_with_key(|c| (repo_of(c), top_of(c))).0.clone(),
        };
        for c in commands {
            *s.commands.entry((ts / 3600, repo.clone(), c)).or_default() += 1;
        }
    }
}

fn apply(s: &mut Sums, file: u64, r: Record, repos: &mut Places) {
    let (id, session, ts, cwd) = match &r {
        Record::Reply { id, session, ts, cwd, .. } | Record::Prompt { id, session, ts, cwd } => (id.clone(), session.clone(), *ts, cwd.clone()),
    };
    let first = match s.seen.get(&id) {
        Some((_, f)) if *f != file => return,
        Some(_) => false,
        None => true,
    };
    if first {
        s.seen.insert(id, (ts, file));
    }
    let (cwd_repo, dir) = repos.entry(cwd).or_insert_with_key(|c| (repo_of(c), top_of(c))).clone();
    // A session belongs to the repository it started in, also after a cd, or once its directory is gone.
    let repo = match s.sessions.get(&session) {
        Some((repo, ..)) => repo.clone(),
        None => cwd_repo,
    };
    let hour = ts / 3600;
    match r {
        Record::Reply { model, tokens, tools, commands, .. } => {
            if first {
                s.tokens.entry((hour, repo.clone(), model)).or_default().add(&tokens);
                s.dirs.entry((hour, dir)).or_default().add(&tokens);
            }
            // Each line of a reply holds its own content blocks.
            for t in tools {
                *s.tools.entry((hour, t)).or_default() += 1;
            }
            for c in commands {
                *s.commands.entry((hour, repo.clone(), c)).or_default() += 1;
            }
        }
        Record::Prompt { .. } => *s.prompts.entry((hour, repo.clone())).or_default() += 1,
    }
    if !session.is_empty() {
        let e = s.sessions.entry(session).or_insert((repo, ts, ts));
        e.1 = e.1.min(ts);
        e.2 = e.2.max(ts);
    }
}

/// The top directory of the checkout that holds `cwd`, a worktree's own; `cwd` itself outside one.
fn top_of(cwd: &str) -> String {
    let cwd = crate::tmux::canonical(cwd);
    let found = Path::ancestors(Path::new(&cwd)).find(|d| d.join(".git").exists()).map(|d| d.to_string_lossy().into_owned());
    found.unwrap_or(cwd)
}

/// The repository a directory belongs to; worktrees count as their main repository.
fn repo_of(cwd: &str) -> String {
    let mut dir = Path::new(cwd);
    loop {
        let git = dir.join(".git");
        if git.is_dir() {
            return dir.to_string_lossy().into_owned();
        }
        if git.is_file() {
            let text = std::fs::read_to_string(&git).unwrap_or_default();
            // "gitdir: /path/to/repo/.git/worktrees/<name>"
            if let Some(main) = text.trim().strip_prefix("gitdir: ").and_then(|g| g.split_once("/.git/worktrees/")) {
                return main.0.to_string();
            }
            return dir.to_string_lossy().into_owned();
        }
        match dir.parent() {
            Some(p) => dir = p,
            None => break,
        }
    }
    // A worktree that is gone still names its repository in jugglr's worktree_dir.
    let template = crate::config::expand(&crate::config::worktree_dir());
    if let Some(prefix) = template.split_once("{repo}").map(|(p, _)| p).filter(|p| !p.is_empty())
        && let Some(name) = cwd.strip_prefix(prefix).and_then(|rest| rest.split('/').next()).filter(|n| !n.is_empty())
    {
        return format!("{prefix}{name}");
    }
    cwd.to_string()
}

fn walk(dir: &Path, out: &mut Vec<(PathBuf, u64)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        let path = e.path();
        if meta.is_dir() {
            walk(&path, out);
        } else if path.extension().is_some_and(|x| x == "jsonl") {
            out.push((path, meta.len()));
        }
    }
}

/// FNV-1a: unlike the std hasher, the same in every build, so saved ids keep matching their files.
fn hash(s: &str) -> u64 {
    s.bytes().fold(0xcbf29ce484222325, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3))
}

/// Reads whole lines from `from` up to `until` and returns the bytes read; a line still being written waits for the next scan.
fn read_from(path: &Path, from: u64, until: u64, out: &mut Vec<(u64, Record)>) -> u64 {
    let Ok(mut f) = std::fs::File::open(path) else { return 0 };
    let mut buf = vec![];
    if f.seek(SeekFrom::Start(from)).is_err() || f.take(until.saturating_sub(from)).read_to_end(&mut buf).is_err() {
        return 0;
    }
    let Some(end) = buf.iter().rposition(|&b| b == b'\n') else { return 0 };
    let file = hash(&path.to_string_lossy());
    for line in buf[..end].split(|&b| b == b'\n') {
        let Ok(line) = std::str::from_utf8(line) else { continue };
        // Most lines are tool results; skip them before parsing.
        let reply = line.contains("\"usage\"");
        if !reply && !(line.contains("\"type\":\"user\"") && !line.contains("\"tool_use_id\"")) {
            continue;
        }
        if let Some(r) = serde_json::from_str::<Value>(line).ok().as_ref().and_then(record) {
            out.push((file, r));
        }
    }
    end as u64 + 1
}

fn record(r: &Value) -> Option<Record> {
    let ts = timestamp(r["timestamp"].as_str()?)?;
    let session = r["sessionId"].as_str().unwrap_or("").to_string();
    let cwd = r["cwd"].as_str().unwrap_or("").to_string();
    match r["type"].as_str()? {
        "assistant" => {
            let m = &r["message"];
            let model = m["model"].as_str()?;
            // Errors and interrupts are written as replies from "<synthetic>".
            if model.starts_with('<') {
                return None;
            }
            let u = &m["usage"];
            let n = |k: &str| u[k].as_u64().unwrap_or(0);
            let tokens = Tokens { input: n("input_tokens"), output: n("output_tokens"), cache_read: n("cache_read_input_tokens"), cache_write: n("cache_creation_input_tokens"), replies: 1 };
            let uses: Vec<&Value> = m["content"].as_array().into_iter().flatten().filter(|b| b["type"] == "tool_use").collect();
            let tools = uses.iter().filter_map(|b| b["name"].as_str().map(String::from)).collect();
            let commands = uses.iter().filter(|b| b["name"] == "Bash").filter_map(|b| b["input"]["command"].as_str()).flat_map(crate::shell::programs).collect();
            Some(Record::Reply { id: m["id"].as_str()?.to_string(), session, ts, cwd, model: model.to_string(), tokens, tools, commands })
        }
        "user" => {
            crate::transcript::prompt_text(r)?;
            Some(Record::Prompt { id: r["uuid"].as_str()?.to_string(), session, ts, cwd })
        }
        _ => None,
    }
}

/// Unix seconds from an RFC 3339 UTC time such as "2026-11-28T10:04:05.123Z".
fn timestamp(s: &str) -> Option<u64> {
    let num = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (h, mi, sec) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    // Days from civil, by Howard Hinnant.
    let y = if mo <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if mo > 2 { mo - 3 } else { mo + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    u64::try_from(days * 86400 + h * 3600 + mi * 60 + sec).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(id: &str, ts: &str, tools: &[&str]) -> Value {
        let content: Vec<Value> = tools.iter().map(|t| json!({"type": "tool_use", "name": t, "input": {"command": "cargo test && rg x"}})).collect();
        json!({"type": "assistant", "timestamp": ts, "sessionId": "s1", "cwd": "/nowhere/repo", "message": {"id": id, "model": "claude-opus-5-5", "content": content,
            "usage": {"input_tokens": 2, "output_tokens": 50, "cache_read_input_tokens": 70, "cache_creation_input_tokens": 3}}})
    }

    #[test]
    fn parses_timestamps() {
        assert_eq!(timestamp("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(timestamp("2026-11-28T10:04:05.123Z"), Some(1795860245));
        assert_eq!(timestamp("2024-02-29T12:00:00Z"), Some(1709208000));
        assert_eq!(timestamp("junk"), None);
    }

    #[test]
    fn reads_records() {
        let Some(Record::Reply { id, ts, tokens, tools, commands, .. }) = record(&reply("m1", "1970-01-01T01:00:00Z", &["Bash"])) else { panic!() };
        assert_eq!((id.as_str(), ts, tools), ("m1", 3600, vec!["Bash".to_string()]));
        assert_eq!(commands, ["cargo test", "rg"]);
        assert_eq!(tokens, Tokens { input: 2, output: 50, cache_read: 70, cache_write: 3, replies: 1 });
        let synthetic = json!({"type": "assistant", "timestamp": "1970-01-01T00:01:00Z", "message": {"id": "m2", "model": "<synthetic>", "usage": {}}});
        assert_eq!(record(&synthetic), None);
        let prompt = json!({"type": "user", "uuid": "u1", "timestamp": "1970-01-01T00:01:00Z", "message": {"content": "fix it"}});
        assert!(matches!(record(&prompt), Some(Record::Prompt { .. })));
        let meta = json!({"type": "user", "uuid": "u2", "timestamp": "1970-01-01T00:01:00Z", "message": {"content": "<command-name>"}});
        assert_eq!(record(&meta), None);
    }

    #[test]
    fn counts_each_reply_once() {
        let mut s = Sums::default();
        let mut repos = HashMap::new();
        let rec = |id, tools: &[&str]| record(&reply(id, "1970-01-01T01:00:00Z", tools)).unwrap();
        apply(&mut s, 1, rec("m1", &["Bash"]), &mut repos);
        // The same reply's next content block, then a copy of it in a resumed session's file.
        apply(&mut s, 1, rec("m1", &["Edit"]), &mut repos);
        apply(&mut s, 2, rec("m1", &["Bash"]), &mut repos);
        let t: Vec<_> = s.tokens.values().collect();
        assert_eq!(t, vec![&Tokens { input: 2, output: 50, cache_read: 70, cache_write: 3, replies: 1 }]);
        assert_eq!(s.tools.values().sum::<u64>(), 2);
        assert_eq!(s.commands.values().sum::<u64>(), 2);
        assert_eq!(s.sessions["s1"], ("/nowhere/repo".into(), 3600, 3600));
        assert_eq!(s.dirs.values().map(|t| t.output).sum::<u64>(), 50);
    }

    #[test]
    fn leaves_partial_lines() {
        let dir = std::env::temp_dir().join(format!("jugglr-insights-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");
        let line = r#"{"type":"assistant","timestamp":"1970-01-01T00:01:00Z","message":{"id":"m1","model":"claude","usage":{"output_tokens":5}}}"#;
        std::fs::write(&path, format!("{line}\n{{\"type\":\"assis")).unwrap();
        let mut out = vec![];
        assert_eq!(read_from(&path, 0, u64::MAX, &mut out), line.len() as u64 + 1);
        assert_eq!(out.len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn finds_the_main_repo_of_a_worktree() {
        let dir = std::env::temp_dir().join(format!("jugglr-repo-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("main/.git")).unwrap();
        std::fs::create_dir_all(dir.join("wt/sub")).unwrap();
        std::fs::write(dir.join("wt/.git"), format!("gitdir: {}/main/.git/worktrees/wt\n", dir.display())).unwrap();
        assert_eq!(repo_of(&dir.join("wt/sub").to_string_lossy()), dir.join("main").to_string_lossy());
        assert_eq!(repo_of(&dir.join("main").to_string_lossy()), dir.join("main").to_string_lossy());
        assert_eq!(top_of(&dir.join("wt/sub").to_string_lossy()), crate::tmux::canonical(&dir.join("wt").to_string_lossy()));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
