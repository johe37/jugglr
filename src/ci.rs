//! Local GitLab CI pipelines, run with glci: https://gitlab.com/gitlab-org/ci-cd/runner-tools/glci
//! glci keeps the pipelines, their logs and artifacts; this module only asks it.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

pub mod runner;

pub const CONFIG: &str = ".gitlab-ci.yml";

/// How long a latest-pipeline status stays fresh, while a pipeline runs and otherwise.
const RUNNING_TTL: Duration = Duration::from_secs(2);
const TTL: Duration = Duration::from_secs(30);
const PS_TTL: Duration = Duration::from_millis(1500);
/// Preparing a pipeline can pull images and start the daemon first.
const START_SECS: u64 = 600;

pub fn has_config(root: &str) -> bool {
    Path::new(root).join(CONFIG).is_file()
}

/// glci in PATH, or where its install script puts it.
pub fn program() -> Option<PathBuf> {
    static FOUND: LazyLock<Mutex<(Option<Instant>, Option<PathBuf>)>> = LazyLock::new(Default::default);
    let mut f = FOUND.lock().unwrap();
    // Looked up again now and then, so installing glci needs no hub restart.
    if f.0.is_none_or(|at| at.elapsed() > Duration::from_secs(30)) {
        use std::os::unix::fs::PermissionsExt;
        let runnable = |p: &Path| p.metadata().is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0);
        let home = crate::config::home();
        let path = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default();
        let dirs = path.into_iter().chain([home.join(".local/bin"), home.join("go/bin"), PathBuf::from("/usr/local/bin"), PathBuf::from("/opt/homebrew/bin")]);
        *f = (Some(Instant::now()), dirs.map(|d| d.join("glci")).find(|p| runnable(p)));
    }
    f.1.clone()
}

pub fn installed() -> bool {
    program().is_some()
}

fn home() -> PathBuf {
    std::env::var_os("GLCI_HOME").map(PathBuf::from).unwrap_or_else(|| crate::config::home().join(".glci"))
}

struct Output {
    stdout: String,
    stderr: String,
    /// None when it was stopped at the time limit.
    code: Option<i32>,
}

/// Run glci in root. At the time limit it is killed, and what it wrote so far is kept: `glci log` of a running job never ends.
fn glci(root: &str, args: &[String], secs: u64) -> Result<Output, String> {
    let Some(bin) = program() else { return Err(NOT_INSTALLED.into()) };
    let mut child = Command::new(bin)
        .args(args)
        .current_dir(root)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("glci: {e}"))?;
    let mut out = child.stdout.take().unwrap();
    let mut err = child.stderr.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut s = Vec::new();
        let _ = out.read_to_end(&mut s);
        s
    });
    let err_reader = std::thread::spawn(move || {
        let mut s = Vec::new();
        let _ = err.read_to_end(&mut s);
        s
    });
    let deadline = Instant::now() + Duration::from_secs(secs);
    let code = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st.code(),
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(30)),
            Err(e) => return Err(format!("glci: {e}")),
        }
    };
    let stdout = String::from_utf8_lossy(&reader.join().unwrap_or_default()).into_owned();
    let stderr = String::from_utf8_lossy(&err_reader.join().unwrap_or_default()).into_owned();
    Ok(Output { stdout, stderr, code })
}

const NOT_INSTALLED: &str = "glci is not installed. See https://gitlab.com/gitlab-org/ci-cd/runner-tools/glci#install";

/// glci's own words on stderr, without its progress lines.
fn complaint(o: &Output) -> String {
    let lines: Vec<&str> = o
        .stderr
        .lines()
        .map(str::trim_end)
        .filter(|l| !l.trim().is_empty())
        .filter(|l| !l.starts_with("glci: starting daemon") && !l.starts_with("glci: daemon ready") && !l.starts_with("glci: no --context given"))
        .collect();
    if lines.is_empty() {
        return match o.code {
            None => "glci timed out".into(),
            Some(c) => format!("glci failed (exit {c})"),
        };
    }
    if lines[0].starts_with("unknown flag") || lines[0].starts_with("unknown command") {
        return format!("glci is too old for jugglr ({}); install the latest main, see docs/ci.md", lines[0]);
    }
    lines.iter().take(12).copied().collect::<Vec<_>>().join("\n")
}

fn json_out(root: &str, args: &[&str], secs: u64) -> Result<Value, String> {
    let args: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let o = glci(root, &args, secs)?;
    if o.code != Some(0) {
        return Err(complaint(&o));
    }
    serde_json::from_str(&o.stdout).map_err(|e| format!("glci gave no JSON: {e}"))
}

/// The note glci writes when it picked the context itself, like `assuming branch=main (checked-out branch)`.
fn assumed(stderr: &str) -> Option<String> {
    stderr.lines().find_map(|l| l.strip_prefix("glci: no --context given, ").map(|s| s.trim().to_string()))
}

/// A glci status in GitLab's words, so the page draws local and GitLab pipelines alike.
/// An empty status is a job that never reported one: still to come while the pipeline runs.
pub fn status(s: &str, allow_failure: bool, pipeline_live: bool) -> &'static str {
    match s {
        "passed" | "success" | "reused" => "success",
        "failed" if allow_failure => "warning",
        "failed" => "failed",
        "running" | "retrying" => "running",
        "manual" => "manual",
        "skipped" => "skipped",
        "canceled" | "cancelled" => "canceled",
        "created" | "pending" | "" if pipeline_live => "pending",
        _ => "skipped",
    }
}

fn live(s: &str) -> bool {
    matches!(s, "running" | "pending" | "created")
}

#[derive(Clone, Default)]
struct Ps {
    daemon: bool,
    /// (canonical work dir, pipeline id) → (status, job → status)
    pipelines: HashMap<(PathBuf, u64), (String, HashMap<String, String>)>,
}

/// What `glci ps` says runs now, shared by all workspaces.
fn ps() -> Ps {
    static PS: LazyLock<Mutex<Option<(Instant, Ps)>>> = LazyLock::new(Default::default);
    if let Some((at, ps)) = PS.lock().unwrap().as_ref()
        && at.elapsed() < PS_TTL
    {
        return ps.clone();
    }
    let home = crate::config::home().display().to_string();
    let mut ps = json_out(&home, &["ps", "--json"], 10).map(|v| parse_ps(&v)).unwrap_or_default();
    // `glci ps` keeps every job "pending" until the pipeline ends; its record has the jobs' real status.
    for ((dir, id), (_, jobs)) in ps.pipelines.iter_mut() {
        let Some(dir) = dir.to_str() else { continue };
        let Ok(p) = json_out(dir, &["history", "show", &id.to_string(), "--json"], 10) else { continue };
        for j in p["jobs"].as_array().into_iter().flatten() {
            if let (Some(name), Some(s)) = (j["name"].as_str(), j["status"].as_str().filter(|s| !s.is_empty())) {
                jobs.insert(name.to_string(), s.to_string());
            }
        }
    }
    *PS.lock().unwrap() = Some((Instant::now(), ps.clone()));
    ps
}

/// Pipelines that run now in any work dir: (work dir, id, job → status).
pub fn running() -> Vec<(PathBuf, u64, HashMap<String, String>)> {
    if !installed() {
        return vec![];
    }
    ps().pipelines.into_iter().filter(|(_, (s, _))| live(s)).map(|((dir, id), (_, jobs))| (dir, id, jobs)).collect()
}

fn parse_ps(v: &Value) -> Ps {
    let mut out = Ps { daemon: v["daemon_running"] == true, ..Default::default() };
    for p in v["pipelines"].as_array().into_iter().flatten() {
        let (Some(id), Some(dir)) = (p["pipeline_id"].as_u64(), p["work_dir"].as_str()) else { continue };
        let jobs = p["jobs"].as_object().map(|m| m.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string())).collect()).unwrap_or_default();
        out.pipelines.insert((canonical(dir), id), (p["status"].as_str().unwrap_or("running").to_string(), jobs));
    }
    out
}

fn canonical(p: &str) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| PathBuf::from(p))
}

/// A recorded pipeline's status as it is now. A pipeline the daemon no longer has did not finish:
/// the daemon stopped or crashed while it ran.
fn now_status(ps: &Ps, root: &Path, id: u64, recorded: &str) -> (&'static str, Option<HashMap<String, String>>) {
    let running = matches!(recorded, "running" | "pending" | "created" | "");
    match ps.pipelines.get(&(root.to_path_buf(), id)) {
        Some((s, jobs)) => (status(s, false, true), Some(jobs.clone())),
        None if running => ("canceled", None),
        None => (status(recorded, false, false), None),
    }
}

fn secs_between(a: Option<u64>, b: Option<u64>) -> Option<u64> {
    Some(b?.saturating_sub(a?))
}

fn time(v: &Value) -> Option<u64> {
    v.as_str().and_then(crate::gitlab::epoch)
}

/// One record of `glci history --json`, for the page.
fn pipeline_json(p: &Value, ps: &Ps, root: &Path) -> Option<Value> {
    let id = p["id"].as_u64()?;
    let (status, jobs) = now_status(ps, root, id, p["status"].as_str().unwrap_or_default());
    let started = time(&p["started_at"]);
    let finished = time(&p["finished_at"]);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let running = jobs.as_ref().map(|j| j.values().filter(|s| matches!(s.as_str(), "running" | "retrying")).count());
    Some(json!({
        "id": id,
        "status": status,
        "ref": p["git_ref"],
        "sha": p["git_sha"].as_str().map(|s| &s[..s.len().min(8)]),
        "started": started,
        "duration": if live(status) { secs_between(started, Some(now)) } else { secs_between(started, finished) },
        "stages": p["stages"],
        "job_count": p["job_count"],
        "context": p["context"],
        "mr_source": p["mr_source"],
        "mr_target": p["mr_target"],
        "preset": p["pipeline"],
        "simulate": p["simulate"] == true,
        "inputs": p["requested_inputs"],
        "parent": p["parent_pipeline_id"],
        "parent_job": p["parent_job_name"],
        "failure": p["failure_reason"],
        "errors": p["errors"],
        "running_jobs": running,
    }))
}

pub fn pipelines(root: &str, limit: usize) -> Result<Value, String> {
    let list = json_out(root, &["history", "--json", "--limit", &limit.to_string()], 20)?;
    let ps = ps();
    let dir = canonical(root);
    let out: Vec<Value> = list.as_array().into_iter().flatten().filter_map(|p| pipeline_json(p, &ps, &dir)).collect();
    Ok(json!({"pipelines": out, "daemon": ps.daemon}))
}

/// The jobs a pipeline started with, from its `pipeline_start` event, for a pipeline whose record has none yet.
static STARTED: LazyLock<Mutex<HashMap<(PathBuf, u64), Vec<Value>>>> = LazyLock::new(Default::default);

pub fn pipeline(root: &str, id: u64) -> Result<Value, String> {
    let p = json_out(root, &["history", "show", &id.to_string(), "--json"], 20)?;
    let ps = ps();
    let dir = canonical(root);
    let mut out = pipeline_json(&p, &ps, &dir).ok_or("glci gave a pipeline without an id")?;
    let pipeline_status = out["status"].as_str().unwrap_or_default().to_string();
    let is_live = live(&pipeline_status);
    let (_, now) = now_status(&ps, &dir, id, p["status"].as_str().unwrap_or_default());
    let mut recorded: Vec<Value> = p["jobs"].as_array().cloned().unwrap_or_default();
    if recorded.is_empty() {
        recorded = STARTED.lock().unwrap().get(&(dir.clone(), id)).cloned().unwrap_or_default();
    }
    recorded.sort_by_key(|j| j["order_index"].as_u64().unwrap_or(u64::MAX));
    let jobs: Vec<Value> = recorded
        .iter()
        .enumerate()
        .filter_map(|(i, j)| {
            let name = j["name"].as_str()?;
            let allow = j["allow_failure"] == true;
            let raw = now.as_ref().and_then(|m| m.get(name)).map(String::as_str).or(j["status"].as_str()).unwrap_or_default();
            // A job without its own status in a manual-only stage is a manual job waiting.
            let raw = if raw.is_empty() && j["when"] == "manual" && !is_live { "manual" } else { raw };
            let st = status(raw, allow, is_live);
            let started = time(&j["started_at"]);
            let finished = time(&j["finished_at"]);
            Some(json!({
                "key": i,
                "id": i,
                "name": name,
                "stage": j["stage"],
                "status": st,
                "duration": if st == "running" { None } else { secs_between(started, finished) },
                "started": started,
                "exit_code": j["exit_code"],
                "image": j["image"],
                "needs": j["needs"],
                "when": j["when"],
                "allow_failure": allow,
                "retry": j["retry_attempt"],
                "child": j["child_pipeline_id"],
                "url": "",
            }))
        })
        .collect();
    out["jobs"] = Value::Array(jobs);
    out["file"] = p["file"].clone();
    Ok(out)
}

#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub struct RunOptions {
    /// A context (`branch=main`, `merge_request`, `tag=v1`, `env=prod`) or a `[contexts]` preset name. None is the pipeline pushing HEAD makes.
    pub context: Option<String>,
    pub mr_source: Option<String>,
    pub mr_target: Option<String>,
    /// A `[pipelines]` preset of .glciconfig.toml.
    pub preset: Option<String>,
    pub env: Vec<(String, String)>,
    /// File variables of this run: a key and the file's content.
    pub files: Vec<(String, String)>,
    pub inputs: Vec<(String, String)>,
    pub stage: Option<String>,
    /// Only these jobs, with the jobs they need.
    pub jobs: Vec<String>,
    /// Run the committed code only, without the uncommitted changes.
    pub committed: bool,
    pub manual_all: bool,
    pub simulate: bool,
}

fn some(s: &Option<String>) -> Option<&str> {
    s.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

impl RunOptions {
    /// The flags that decide which jobs the pipeline has; `glci jobs` takes these too.
    /// With write, the run's files are put where the jobs find them.
    fn plan_args(&self, profile: &runner::Profile, write: bool) -> Result<Vec<String>, String> {
        let env = runner::env(profile, &self.env, &self.files, write)?;
        let mut a = vec![];
        let mut flag = |name: &str, v: &str| {
            a.push(format!("--{name}"));
            a.push(v.to_string());
        };
        if let Some(c) = some(&self.context) {
            flag("context", c);
        }
        if let Some(s) = some(&self.mr_source) {
            flag("mr-source", s);
        }
        if let Some(t) = some(&self.mr_target) {
            flag("mr-target", t);
        }
        if let Some(p) = some(&self.preset) {
            flag("pipeline", p);
        }
        for (k, v) in &env {
            flag("env", &format!("{k}={v}"));
        }
        for (k, v) in &self.inputs {
            let k = k.trim();
            if !k.is_empty() {
                flag("input", &format!("{k}={v}"));
            }
        }
        if let Some(s) = some(&self.stage) {
            flag("stage", s);
        }
        Ok(a)
    }
}

/// The jobs a pipeline with these options would have, without running it.
pub fn preview(root: &str, o: &RunOptions) -> Result<Value, String> {
    let mut args = vec!["jobs".to_string(), "--json".into()];
    args.extend(o.plan_args(&runner::load(), false)?);
    let out = glci(root, &args, 60)?;
    if out.code != Some(0) {
        return Err(complaint(&out));
    }
    // A pipeline the workflow rules reject prints nothing.
    let jobs = if out.stdout.trim().is_empty() { json!([]) } else { serde_json::from_str(&out.stdout).map_err(|e| format!("glci gave no JSON: {e}"))? };
    Ok(json!({"jobs": jobs, "assumed": assumed(&out.stderr)}))
}

/// Start a pipeline in glci's daemon and return its id. The daemon runs it on, whatever happens to the hub.
pub fn run(root: &str, o: &RunOptions) -> Result<u64, String> {
    let mut args = vec!["run".to_string(), "--json".into(), "--detached".into()];
    args.extend(o.plan_args(&runner::load(), true)?);
    if o.committed {
        args.push("--no-dirty".into());
    }
    if o.manual_all {
        args.push("--manual-all".into());
    }
    if o.simulate {
        args.push("--simulate".into());
    }
    let jobs: Vec<&String> = o.jobs.iter().filter(|j| !j.trim().is_empty()).collect();
    if !jobs.is_empty() {
        args.push("--".into());
        args.extend(jobs.into_iter().cloned());
    }
    let out = glci(root, &args, START_SECS)?;
    let start = out.stdout.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).find(|e| e["type"] == "pipeline_start");
    match start {
        Some(e) if out.code == Some(0) => {
            let id = e["pipeline_id"].as_u64().ok_or("glci gave no pipeline id")?;
            let jobs: Vec<Value> = e["jobs"].as_array().into_iter().flatten().enumerate().map(|(i, j)| json!({"name": j["name"], "stage": j["stage"], "when": j["when"], "allow_failure": j["allow_failure"], "needs": j["needs"], "order_index": i})).collect();
            STARTED.lock().unwrap().insert((canonical(root), id), jobs);
            Ok(id)
        }
        _ => Err(complaint(&out)),
    }
}

fn job_flag(job: Option<&str>) -> Vec<String> {
    job.map(|j| vec!["--job".to_string(), j.to_string()]).unwrap_or_default()
}

pub fn stop(root: &str, id: u64, job: Option<&str>) -> Result<String, String> {
    let mut args = vec!["stop".to_string(), id.to_string()];
    args.extend(job_flag(job));
    let out = glci(root, &args, 60)?;
    if out.code != Some(0) {
        return Err(complaint(&out));
    }
    Ok(match job {
        Some(j) => format!("Stopped {j} in pipeline #{id}"),
        None => format!("Stopped pipeline #{id}"),
    })
}

/// Delete the repo's pipelines with their logs and artifacts, all but the newest `keep`.
pub fn clean(root: &str, keep: u32) -> Result<(), String> {
    let out = glci(root, &["history".into(), "clean".into(), "--keep".into(), keep.to_string()], 60)?;
    if out.code != Some(0) {
        return Err(complaint(&out));
    }
    Ok(())
}

/// Delete one finished pipeline with its logs and artifacts. glci has no command for that, so
/// this removes its directory in glci's store, `projects/<hash>/pipelines/<id>/`.
pub fn delete(root: &str, id: u64) -> Result<(), String> {
    let dir = canonical(root);
    if ps().pipelines.contains_key(&(dir.clone(), id)) {
        return Err(format!("Stop pipeline #{id} before you delete it"));
    }
    let pipelines = project_dir(root).ok_or("glci has no pipelines for this repo")?.join("pipelines");
    let target = pipelines.join(id.to_string());
    if !target.join("pipeline.json").is_file() {
        return Err(format!("Pipeline #{id} is not where jugglr expects it in glci's store"));
    }
    let child_of = |p: &Path| -> Option<u64> {
        let v: Value = serde_json::from_str(&std::fs::read_to_string(p.join("pipeline.json")).ok()?).ok()?;
        v["parent_pipeline_id"].as_u64()
    };
    if std::fs::read_dir(&pipelines).into_iter().flatten().flatten().any(|e| child_of(&e.path()) == Some(id)) {
        return Err(format!("Pipeline #{id} has child pipelines. Delete them first"));
    }
    std::fs::remove_dir_all(&target).map_err(|e| format!("Could not delete pipeline #{id}: {e}"))
}

/// Retry the failed jobs, or one job, in a new pipeline. Returns the new pipeline's id when glci names it.
pub fn retry(root: &str, id: u64, job: Option<&str>) -> Result<Option<u64>, String> {
    let mut args = vec!["retry".to_string(), id.to_string()];
    args.extend(job_flag(job));
    let out = glci(root, &args, START_SECS)?;
    if out.code != Some(0) {
        return Err(complaint(&out));
    }
    Ok(new_id(&format!("{}\n{}", out.stdout, out.stderr), id))
}

/// The first `#<n>` other than the retried pipeline's own.
fn new_id(text: &str, old: u64) -> Option<u64> {
    text.split('#').skip(1).filter_map(|s| s.chars().take_while(char::is_ascii_digit).collect::<String>().parse::<u64>().ok()).find(|&n| n != old)
}

/// glci's store of a project: the directory whose project.json names root.
fn project_dir(root: &str) -> Option<PathBuf> {
    static DIRS: LazyLock<Mutex<HashMap<PathBuf, PathBuf>>> = LazyLock::new(Default::default);
    let want = canonical(root);
    if let Some(d) = DIRS.lock().unwrap().get(&want).filter(|d| d.is_dir()) {
        return Some(d.clone());
    }
    let found = std::fs::read_dir(home().join("projects")).ok()?.flatten().map(|e| e.path()).find(|d| {
        std::fs::read_to_string(d.join("project.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v["path"].as_str().map(canonical))
            .is_some_and(|p| p == want)
    })?;
    DIRS.lock().unwrap().insert(want, found.clone());
    Some(found)
}

/// The end of a job's log, at most max bytes, and whether the start was cut.
/// Read from glci's store, which grows while the job runs; `glci log` when the file is not where it is expected.
pub fn log(root: &str, id: u64, job: &str, max: usize) -> Result<(String, bool), String> {
    let file = project_dir(root).map(|d| d.join("pipelines").join(id.to_string()).join("jobs").join(format!("{job}.log")));
    let bytes = match file.filter(|f| !job.contains('/') && f.is_file()) {
        Some(f) => std::fs::read(f).map_err(|e| e.to_string())?,
        None => {
            let out = glci(root, &["log".to_string(), id.to_string(), job.to_string()], 4)?;
            if out.code.is_some_and(|c| c != 0) && out.stdout.is_empty() {
                return Err(complaint(&out));
            }
            out.stdout.into_bytes()
        }
    };
    let cut = bytes.len() > max;
    let tail = &bytes[bytes.len().saturating_sub(max)..];
    Ok((String::from_utf8_lossy(tail).into_owned(), cut))
}

/// The files in a job's artifacts, as glci lists them.
pub fn artifacts(root: &str, id: u64, job: &str) -> Result<String, String> {
    let out = glci(root, &["artifacts".into(), "inspect".into(), id.to_string(), job.to_string()], 30)?;
    if out.code != Some(0) {
        return Err(complaint(&out));
    }
    Ok(out.stdout)
}

/// Save a job's artifacts archive to dest.
pub fn download(root: &str, id: u64, job: &str, dest: &Path) -> Result<(), String> {
    let out = glci(root, &["artifacts".into(), "download".into(), id.to_string(), job.to_string(), "--output".into(), dest.display().to_string()], 300)?;
    if out.code != Some(0) {
        return Err(complaint(&out));
    }
    Ok(())
}

pub fn doctor(root: &str) -> Result<Value, String> {
    let out = glci(root, &["doctor".into(), "--json".into()], 60)?;
    // doctor exits 1 when a check fails, with the report on stdout all the same.
    serde_json::from_str(&out.stdout).map_err(|_| complaint(&out))
}

pub fn lint(root: &str) -> Result<Value, String> {
    lint_report(&glci(root, &["lint".into()], 120)?)
}

/// glci lint's verdict: exit 0 is valid. Its own notes ("glci: assuming …") are kept apart.
fn lint_report(o: &Output) -> Result<Value, String> {
    let Some(code) = o.code else { return Err("glci timed out".into()) };
    let (mut lines, mut notes) = (vec![], vec![]);
    for l in o.stdout.lines().chain(o.stderr.lines()).map(str::trim_end).filter(|l| !l.trim().is_empty()) {
        match l.strip_prefix("glci: ") {
            Some(n) if !n.starts_with("starting daemon") && !n.starts_with("daemon ready") => notes.push(n.to_string()),
            Some(_) => {}
            None => lines.push(l.to_string()),
        }
    }
    Ok(json!({"valid": code == 0, "lines": lines, "notes": notes}))
}

/// The pipeline and context presets of the project's .glciconfig.toml and the global config.
pub fn presets(root: &str) -> Value {
    let read = |p: PathBuf| std::fs::read_to_string(p).ok().and_then(|s| s.parse::<toml::Table>().ok()).unwrap_or_default();
    let global = read(home().join("config.toml"));
    let project = read(Path::new(root).join(".glciconfig.toml"));
    let names = |key: &str, field: &str| -> Vec<Value> {
        let mut seen = HashSet::new();
        let mut out = vec![];
        for t in [&project, &global] {
            for (name, v) in t.get(key).and_then(|x| x.as_table()).into_iter().flatten() {
                if seen.insert(name.clone()) {
                    out.push(json!({"name": name, "context": v.get(field).and_then(|c| c.as_str()), "description": v.get("description").and_then(|c| c.as_str())}));
                }
            }
        }
        out
    };
    json!({"pipelines": names("pipelines", "context"), "contexts": names("contexts", "context")})
}

/// A workspace whose repo has a CI config.
#[derive(Clone)]
pub struct State {
    /// The repo root, where glci runs.
    pub root: String,
    pub latest: Option<Latest>,
}

/// A workspace's latest local pipeline, for its row in the sidebar.
#[derive(Clone, PartialEq)]
pub struct Latest {
    pub id: u64,
    pub status: String,
}

#[derive(Default)]
pub struct Cache {
    items: Mutex<HashMap<String, (Instant, Option<Latest>)>>,
    busy: Mutex<HashSet<String>>,
}

impl Cache {
    /// The cached latest pipeline of the repo at root. Fetched again in the background when stale.
    pub fn get(self: &Arc<Self>, root: &str) -> Option<Latest> {
        let cached = self.items.lock().unwrap().get(root).cloned();
        let stale = |(at, l): &(Instant, Option<Latest>)| at.elapsed() > if l.as_ref().is_some_and(|l| live(&l.status)) { RUNNING_TTL } else { TTL };
        if cached.as_ref().is_none_or(stale) && installed() && self.busy.lock().unwrap().insert(root.to_string()) {
            let me = Arc::clone(self);
            let root = root.to_string();
            std::thread::spawn(move || {
                let latest = latest(&root);
                let mut items = me.items.lock().unwrap();
                let keep = items.get(&root).and_then(|(_, l)| l.clone());
                items.insert(root.clone(), (Instant::now(), latest.unwrap_or(keep)));
                me.busy.lock().unwrap().remove(&root);
            });
        }
        cached.and_then(|(_, l)| l)
    }

    /// Look again on the next get, after the page started or stopped a pipeline.
    pub fn forget(&self, root: &str) {
        self.items.lock().unwrap().remove(root);
    }
}

fn latest(root: &str) -> Result<Option<Latest>, String> {
    let list = json_out(root, &["history", "--json", "--limit", "1"], 20)?;
    let Some(p) = list.as_array().and_then(|l| l.first()) else { return Ok(None) };
    let Some(id) = p["id"].as_u64() else { return Ok(None) };
    let (status, _) = now_status(&ps(), &canonical(root), id, p["status"].as_str().unwrap_or_default());
    Ok(Some(Latest { id, status: status.to_string() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_lint_verdicts() {
        let out = |stdout: &str, stderr: &str, code| Output { stdout: stdout.into(), stderr: stderr.into(), code };
        let ok = lint_report(&out("CI configuration is valid: 59 jobs, 18 stages\n", "glci: assuming branch=main (checked-out branch)\n", Some(0))).unwrap();
        assert_eq!(ok, json!({"valid": true, "lines": ["CI configuration is valid: 59 jobs, 18 stages"], "notes": ["assuming branch=main (checked-out branch)"]}));
        let bad = lint_report(&out("", "CI configuration is invalid:\n  jobs other config should implement the script:, run:, or trigger: keyword\n\n", Some(1))).unwrap();
        assert_eq!(bad["valid"], false);
        assert_eq!(bad["lines"], json!(["CI configuration is invalid:", "  jobs other config should implement the script:, run:, or trigger: keyword"]));
        assert!(lint_report(&out("", "", None)).is_err());
    }

    #[test]
    fn maps_glci_statuses_to_gitlab_ones() {
        assert_eq!(status("passed", false, false), "success");
        assert_eq!(status("reused", false, false), "success");
        assert_eq!(status("failed", true, false), "warning");
        assert_eq!(status("failed", false, false), "failed");
        assert_eq!(status("retrying", false, true), "running");
        assert_eq!(status("", false, true), "pending");
        assert_eq!(status("", false, false), "skipped");
    }

    #[test]
    fn a_running_pipeline_the_daemon_lost_is_canceled() {
        let mut ps = Ps::default();
        let root = PathBuf::from("/r");
        ps.pipelines.insert((root.clone(), 4), ("running".into(), HashMap::from([("build".into(), "passed".into())])));
        assert_eq!(now_status(&ps, &root, 4, "running").0, "running");
        assert_eq!(now_status(&ps, &root, 4, "running").1.unwrap()["build"], "passed");
        assert_eq!(now_status(&ps, &root, 3, "running").0, "canceled");
        assert_eq!(now_status(&ps, &root, 2, "passed").0, "success");
    }

    #[test]
    fn reads_ps() {
        let v = json!({"daemon_running": true, "pipelines": [{"pipeline_id": 4, "status": "running", "work_dir": "/nowhere/p", "jobs": {"build": "passed", "test": "running"}}]});
        let ps = parse_ps(&v);
        assert!(ps.daemon);
        let (s, jobs) = &ps.pipelines[&(PathBuf::from("/nowhere/p"), 4)];
        assert_eq!(s, "running");
        assert_eq!(jobs["test"], "running");
    }

    #[test]
    fn builds_the_flags_of_a_run() {
        let o = RunOptions {
            context: Some("merge_request".into()),
            mr_target: Some("main".into()),
            mr_source: Some(" ".into()),
            env: vec![("DEPLOY".into(), "a b".into()), ("".into(), "x".into())],
            inputs: vec![("version".into(), "1".into())],
            ..Default::default()
        };
        assert_eq!(o.plan_args(&Default::default(), false).unwrap(), ["--context", "merge_request", "--mr-target", "main", "--env", "DEPLOY=a b", "--input", "version=1"]);
        let bad = RunOptions { env: vec![("A-B".into(), "1".into())], ..Default::default() };
        assert!(bad.plan_args(&Default::default(), false).is_err());
    }

    #[test]
    fn finds_the_new_pipeline_of_a_retry() {
        assert_eq!(new_id("Retrying pipeline #4 (branch=main)\nStarted pipeline #7", 4), Some(7));
        assert_eq!(new_id("nothing", 4), None);
    }

    #[test]
    fn reads_the_assumed_context() {
        assert_eq!(assumed("glci: no --context given, assuming branch=main (checked-out branch)\n").as_deref(), Some("assuming branch=main (checked-out branch)"));
    }

    #[test]
    fn shows_a_history_record() {
        let p = json!({"id": 3, "status": "failed", "git_ref": "main", "git_sha": "0ed733d75837bf9f", "started_at": "2026-12-01T13:37:52.5+01:00", "finished_at": "2026-12-01T13:38:52.5+01:00", "job_count": 4, "stages": ["build"], "context": "tag=v1"});
        let v = pipeline_json(&p, &Ps::default(), Path::new("/r")).unwrap();
        assert_eq!(v["status"], "failed");
        assert_eq!(v["duration"], 60);
        assert_eq!(v["sha"], "0ed733d7");
        assert_eq!(v["context"], "tag=v1");
    }
}
