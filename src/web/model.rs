//! The JSON the page renders, built from a Snapshot.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::process::{Command, Stdio};

use serde_json::{Value, json};

use crate::config::{Config, shorten};
use crate::git::GitStatus;
use crate::gitlab::{Issue, Job, Mr, Todo};
use crate::snapshot::{Agent, Snapshot, Workspace};
use crate::state::Status;

pub fn status(s: Status) -> &'static str {
    crate::history::name(s)
}

fn git(g: &GitStatus) -> Value {
    json!({
        "branch": g.branch,
        "commit": g.commit.as_deref().map(|c| &c[..c.len().min(8)]),
        "dirty": g.dirty,
        "ahead": g.ahead,
        "behind": g.behind,
        "upstream": g.upstream,
        "base": g.base,
        "base_ahead": g.base_ahead,
        "base_behind": g.base_behind,
        "remotes": g.remotes,
        "on_remote": g.on_remote,
        "push_remote": g.push_remote(),
        "added": g.added,
        "removed": g.removed,
        // An object with a key, so the page's reconcile matches each file to its own row.
        "files": g.files.iter().map(|(code, path)| json!({"key": path, "code": code, "path": path})).collect::<Vec<_>>(),
        "stashes": g.stashes.iter().map(|s| json!({"key": s.sha, "sha": s.sha, "short": &s.sha[..s.sha.len().min(8)], "branch": s.branch(), "message": s.message(), "from_commit": s.from_commit(), "created": s.created})).collect::<Vec<_>>(),
    })
}

/// The key the page knows an MR by: unique across projects.
pub fn job_json(j: &Job) -> Value {
    json!({"key": j.id, "id": j.id, "name": j.name, "stage": j.stage, "status": j.status, "duration": j.duration, "url": j.url})
}

pub fn mr_key(m: &Mr) -> String {
    format!("{}!{}", m.project_id, m.iid)
}

pub fn issue_key(i: &Issue) -> String {
    format!("{}#{}", i.project, i.iid)
}

/// The workspace that works on the MR: it has the MR's branch, or is its review or branch checkout.
pub fn mr_workspace<'a>(m: &Mr, snap: &'a Snapshot) -> Option<&'a Workspace> {
    mr_workspace_in(m, snap, &canonical_dirs(snap))
}

/// The workspaces by their canonical path.
fn canonical_dirs(snap: &Snapshot) -> HashMap<String, &str> {
    snap.workspaces.iter().map(|w| (crate::tmux::canonical(&w.path), w.name.as_str())).collect()
}

fn mr_workspace_in<'a>(m: &Mr, snap: &'a Snapshot, by_dir: &HashMap<String, &str>) -> Option<&'a Workspace> {
    snap.workspaces.iter().find(|w| w.mr.as_ref().is_some_and(|wm| wm.project_id == m.project_id && wm.iid == m.iid)).or_else(|| {
        let name = [m.review_dir(), m.branch_dir()].iter().find_map(|d| by_dir.get(&crate::tmux::canonical(&d.display().to_string())))?;
        snap.workspaces.iter().find(|w| w.name == *name)
    })
}

fn mr(m: &Mr, ws: Option<&Workspace>) -> Value {
    let threads: Vec<Value> = m
        .threads
        .iter()
        .map(|t| {
            json!({
                "key": t.id,
                "id": t.id,
                "place": t.place(),
                "path": t.path,
                "line": t.line,
                "old_line": t.old_line,
                "notes": t.notes.iter().map(|n| json!({"id": n.id, "author": n.author, "body": n.body})).collect::<Vec<_>>(),
                "prompt": t.as_prompt(m),
            })
        })
        .collect();
    let jobs: Vec<Value> = m.jobs.iter().map(job_json).collect();
    json!({
        "key": mr_key(m),
        "project_id": m.project_id,
        "iid": m.iid,
        "title": m.title,
        "url": m.url,
        "state": m.state,
        "pipeline": m.pipeline,
        "pipeline_url": m.pipeline_url,
        "merge_status": m.merge_status,
        "draft": m.draft,
        "author": m.author,
        "project": m.project,
        "branch": m.branch,
        "updated": m.updated,
        "description": m.description,
        "approved": m.approved,
        "approved_by": m.approved_by,
        "threads": threads,
        "jobs": jobs,
        "review_prompt": m.review_prompt(),
        "workspace": ws.map(|w| w.name.clone()),
    })
}

/// A list's MR, with the fresher copy a workspace keeps of it when there is one. Only the list has approvals.
fn listed_mr(m: &Mr, snap: &Snapshot, by_dir: &HashMap<String, &str>) -> Value {
    let ws = mr_workspace_in(m, snap, by_dir);
    match ws.and_then(|w| w.mr.as_ref()).filter(|wm| wm.iid == m.iid && wm.project_id == m.project_id) {
        Some(fresh) => mr(&Mr { approved_by: m.approved_by.clone(), approved: m.approved, ..fresh.clone() }, ws),
        None => mr(m, ws),
    }
}

fn issue(i: &Issue) -> Value {
    json!({
        "key": issue_key(i),
        "iid": i.iid,
        "title": i.title,
        "url": i.url,
        "project": i.project,
        "labels": i.labels,
        "milestone": i.milestone,
        "author": i.author,
        "updated": i.updated,
        "description": i.description,
        "prompt": i.prompt(),
    })
}

fn todo(t: &Todo) -> Value {
    // The key of the MR or issue it is about, as the page knows them.
    let target = match (t.target_type.as_str(), t.project_id, t.iid) {
        ("MergeRequest", Some(p), Some(iid)) => Some(format!("{p}!{iid}")),
        ("Issue", _, Some(iid)) => Some(format!("{}#{iid}", t.project)),
        _ => None,
    };
    json!({
        "key": format!("todo:{}", t.id),
        "id": t.id,
        "action": t.action,
        "target_type": t.target_type,
        "target": target,
        "iid": t.iid,
        "project": t.project,
        "title": t.title,
        "url": t.url,
        "author": t.author,
        "body": t.body,
        "created": t.created,
    })
}

/// The command line of what runs in the foreground of a shell's terminal, when it is not the shell itself.
fn running(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    let tpgid = crate::procs::tpgid(pid)?;
    if tpgid == 0 || tpgid == pid {
        return None;
    }
    let mut args = crate::procs::args(tpgid).into_iter();
    let program = args.next()?;
    let program = program.rsplit('/').next().unwrap_or(&program).to_string();
    let line = std::iter::once(program).chain(args).collect::<Vec<_>>().join(" ");
    Some(if line.chars().count() > 60 { format!("{}…", line.chars().take(60).collect::<String>()) } else { line })
}

/// What a workspace gets from outside its git repo: its dev servers, and the other workspaces' paths that may hold some of them.
struct Extra<'a> {
    servers: &'a [crate::servers::Server],
    paths: Vec<&'a str>,
    github: bool,
}

fn workspace(ws: &Workspace, snap: &Snapshot, by_dir: &HashMap<String, &str>, x: &Extra) -> Value {
    let windows: Vec<Value> = ws
        .windows
        .iter()
        .map(|w| {
            let agent = snap.agents.iter().find(|a| a.window_id.as_deref() == Some(&w.window_id)).map(|a| a.key.clone());
            json!({
                "key": w.window_id,
                "id": w.window_id,
                "index": w.index,
                "name": w.name,
                "pane": w.pane_id,
                "command": w.command,
                "kind": w.kind(),
                "running": (w.kind() != "agent").then(|| running(w.pid)).flatten(),
                "agent": agent,
            })
        })
        .collect();
    let forge = ws.git.as_ref().and_then(|g| g.remote_url()).map(crate::github::forge);
    let pr = ws.git.as_ref().filter(|g| g.on_remote && x.github && forge.as_ref().is_some_and(|f| f.0 == "github")).and_then(|g| {
        let repos = g.remote_urls.iter().filter_map(|u| crate::github::forge(u).1).collect();
        crate::github::pr(&ws.path, g.branch.as_deref()?, repos)
    });
    json!({
        "key": ws.name,
        "name": ws.name,
        "path": ws.path,
        "short_path": shorten(&ws.path),
        // The workspace where this worktree branch's base is checked out.
        "parent": ws.git.as_ref().and_then(|g| by_dir.get(g.base_dir.as_deref()?)).filter(|&&n| n != ws.name),
        "git": ws.git.as_ref().map(git),
        "mr": ws.mr.as_ref().map(|m| mr(m, Some(ws))),
        "forge": forge.map(|(kind, repo)| json!({"kind": kind, "repo": repo})),
        "pr": pr.map(|p| p.json()),
        "servers": crate::servers::in_dir(x.servers, &ws.path, &x.paths).iter().map(|s| json!({"port": s.port, "pid": s.pid, "name": s.name, "local": s.local})).collect::<Vec<_>>(),
        "ci": ws.ci.as_ref().map(|c| json!({"root": c.root, "latest": c.latest.as_ref().map(|l| json!({"id": l.id, "status": l.status}))})),
        "windows": windows,
    })
}

/// Last change of the transcript in milliseconds, so the page knows when to load the conversation again.
fn activity(a: &Agent) -> u64 {
    a.transcript_file()
        .and_then(|p| std::fs::metadata(p).and_then(|m| m.modified()).ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

fn agent(a: &Agent) -> Value {
    let s = a.session.as_ref();
    let t = a.transcript.as_ref();
    let home = format!("{}/", crate::config::home().display());
    let tool = s.and_then(|s| s.tool.clone()).or_else(|| t.and_then(|t| t.last_tool.clone())).map(|t| t.replace(&home, "~/"));
    json!({
        "key": a.key,
        "id": a.session_id(),
        "title": a.title(),
        "name": a.name(),
        "status": status(a.status),
        "workspace": a.workspace,
        "window": a.window_id,
        "path": a.path,
        "short_path": shorten(&a.path),
        "branch": a.git.as_ref().and_then(|g| g.branch.clone()),
        "dirty": a.git.as_ref().map_or(0, |g| g.dirty),
        "timestamp": a.timestamp(),
        "message": s.and_then(|s| s.message.clone()).or_else(|| a.untrusted.then(|| "Claude asks if you trust this folder".to_string())),
        "notification": s.and_then(|s| s.notification_type.clone()),
        "permission_mode": s.and_then(|s| s.permission_mode.clone()),
        "pending_tool": s.and_then(|s| s.pending_tool.clone()),
        "needs_permission": a.needs_permission(),
        "needs_trust": a.untrusted,
        "tool": tool,
        "prompt": t.and_then(|t| t.last_prompt.clone()),
        "reply": t.and_then(|t| t.last_text.clone()),
        "model": t.and_then(|t| t.model.clone()),
        "turns": t.map_or(0, |t| t.turns),
        "cost": t.and_then(|t| t.cost_usd),
        "context": t.and_then(|t| t.context_tokens),
        "context_limit": t.and_then(|t| t.context_tokens.map(|n| crate::transcript::context_limit(t.model.as_deref(), n))),
        "background": a.background,
        "reachable": a.target.is_some(),
        "adoptable": a.workspace.is_none() && a.status.alive() && a.pid.is_some() && !a.background,
    })
}

pub fn state(snap: &Snapshot, cfg: &Config) -> Value {
    // The web settings and the problems follow the file, so a change shows without a restart.
    let live = crate::config::current();
    // A window starts its length before it resets.
    let window = |w: Option<crate::usage::Window>, len: u64| {
        w.map(|w| json!({"used": w.used, "resets_at": w.resets_at, "tokens": crate::insights::since(w.resets_at.saturating_sub(len))}))
    };
    let usage = snap.usage.as_ref().map(|u| json!({"five_hour": window(u.five_hour, 5 * 3600), "seven_day": window(u.seven_day, 7 * 24 * 3600)}));
    // Canonical, like base_dir, since a session's path can go through a symlink such as /home.
    let by_dir = canonical_dirs(snap);
    let servers = crate::servers::all();
    let github = crate::plugins::on("github");
    let extra = Extra { servers: &servers, paths: snap.workspaces.iter().map(|w| w.path.as_str()).collect(), github };
    json!({
        "workspaces": snap.workspaces.iter().map(|w| workspace(w, snap, &by_dir, &extra)).collect::<Vec<_>>(),
        "agents": snap.agents.iter().map(agent).collect::<Vec<_>>(),
        // Apart from the lists above, since they change often and the page gets a whole field again on any change.
        "activity": snap.agents.iter().map(|a| (a.key.clone(), json!(activity(a)))).collect::<serde_json::Map<_, _>>(),
        "ws_tokens": snap.workspaces.iter().map(|w| (w.name.clone(), json!(crate::insights::in_dir(&w.path, w.created)))).collect::<serde_json::Map<_, _>>(),
        "usage": usage,
        "agent": {
            "command": crate::agent::command(),
            "name": crate::agent::name(),
            "label": crate::agent::label(),
            "claude": crate::agent::is_claude(),
            "installed": snap.agent_installed,
            "known": crate::agent::KNOWN,
        },
        "gitlab": {
            "enabled": cfg.gitlab() && crate::plugins::on("gitlab"),
            "loading": snap.inbox_loading,
            "errors": snap.inbox_errors.iter().map(|(s, e)| json!([s.title(), e])).collect::<Vec<_>>(),
            "reviews": snap.reviews.iter().map(|m| listed_mr(m, snap, &by_dir)).collect::<Vec<_>>(),
            "authored": snap.authored.iter().map(|m| listed_mr(m, snap, &by_dir)).collect::<Vec<_>>(),
            "assigned": snap.assigned.iter().map(|m| listed_mr(m, snap, &by_dir)).collect::<Vec<_>>(),
            "issues": snap.issues.iter().map(issue).collect::<Vec<_>>(),
            "todos": snap.todos.iter().map(todo).collect::<Vec<_>>(),
        },
        // Every dev server, also those outside any workspace, for the Dev servers view.
        "servers": servers.iter().map(|s| json!({
            "port": s.port, "pid": s.pid, "name": s.name, "local": s.local, "dir": shorten(&s.cwd),
            "workspace": crate::servers::owner(s, &extra.paths).and_then(|p| snap.workspaces.iter().find(|w| w.path == p)).map(|w| &w.name),
        })).collect::<Vec<_>>(),
        "forwards": crate::servers::forwards(),
        "hostname": crate::machine::hostname(),
        "plugins": crate::plugins::state(),
        "github": github.then(crate::github::state),
        "schedules": super::schedule::state(snap),
        "closed": crate::closed::list().iter().map(|c| json!({
            "key": c.id,
            "id": c.id,
            "name": c.name,
            "path": c.path,
            "short_path": shorten(&c.path),
            "closed_at": c.closed_at,
            "windows": c.windows.iter().map(|w| json!({"kind": w.kind, "name": w.name, "resume": w.session_id.is_some()})).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "chat_dir": crate::tmux::canonical(&cfg.chat_dir),
        "web_theme": live.web_theme,
        "web": live.web,
        "home": crate::config::home(),
        "warnings": live.warnings,
        "version": env!("CARGO_PKG_VERSION"),
        "commit": env!("JUGGLR_COMMIT"),
    })
}

const MAX_DIFF: usize = 1024 * 1024;

fn git_out(cwd: &str, args: &[&str]) -> Option<String> {
    // quotePath=false: callers use the printed names as paths, and git would quote "räka.txt".
    let out = Command::new("timeout").args(["5", "git", "-c", "core.quotePath=false", "-C", cwd]).args(args).output().ok()?;
    // `git diff --no-index` exits 1 when the files differ.
    matches!(out.status.code(), Some(0 | 1)).then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

fn spawn_git(cwd: &str, secs: &str, args: &[&str]) -> Option<std::process::Child> {
    Command::new("timeout")
        .args([secs, "git", "-c", "core.quotePath=false", "-C", cwd])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}

/// Stop git once it printed more than we use: closing the pipe ends git with SIGPIPE.
fn stop(mut child: std::process::Child, out: impl Read) {
    drop(out);
    let _ = child.kill();
    let _ = child.wait();
}

/// Like git_out, but reads at most MAX_DIFF + 1 bytes, so a huge diff is not read whole only to be cut.
fn git_diff_out(cwd: &str, args: &[&str]) -> Option<String> {
    let mut child = spawn_git(cwd, "5", args)?;
    let mut out = child.stdout.take()?.take(MAX_DIFF as u64 + 1);
    let mut buf = Vec::new();
    let _ = out.read_to_end(&mut buf);
    if buf.len() > MAX_DIFF {
        stop(child, out);
        return Some(String::from_utf8_lossy(&buf).into_owned());
    }
    let status = child.wait().ok()?;
    matches!(status.code(), Some(0 | 1)).then(|| String::from_utf8_lossy(&buf).into_owned())
}

/// Pass each record of git's output, split at \x1e, to f until it returns false. Err when git ran out of time first.
fn git_records(cwd: &str, args: &[&str], mut f: impl FnMut(&str) -> bool) -> Result<(), String> {
    use std::io::BufRead;
    let mut child = spawn_git(cwd, "10", args).ok_or("Could not run git")?;
    let mut out = std::io::BufReader::new(child.stdout.take().ok_or("Could not run git")?);
    let mut rec = Vec::new();
    loop {
        rec.clear();
        if !matches!(out.read_until(0x1e, &mut rec), Ok(1..)) {
            break;
        }
        if !f(&String::from_utf8_lossy(rec.strip_suffix(&[0x1e]).unwrap_or(&rec))) {
            stop(child, out);
            return Ok(());
        }
    }
    match child.wait() {
        // timeout's code when it stopped git.
        Ok(s) if s.code() == Some(124) => Err("git took more than 10 s; showing what it found by then".into()),
        _ => Ok(()),
    }
}

pub(super) fn toplevel(path: &str) -> Option<String> {
    git_out(path, &["rev-parse", "--show-toplevel"]).map(|r| r.trim().to_string()).filter(|r| !r.is_empty())
}

pub struct LogQuery<'a> {
    pub rev: Option<&'a str>,
    /// The default branch's commits that the branch lacks, instead of the branch's history.
    pub behind: bool,
    pub search: Option<&'a str>,
    pub skip: usize,
    pub limit: usize,
}

/// The branch that a branch's own commits are counted from: the one it was started from in jugglr, else the default branch.
/// Upstream first: in a fork, that is the repo the branch is meant for.
fn base_branch(root: &str, rev: &str) -> Option<String> {
    let branch = if rev == "HEAD" { git_out(root, &["branch", "--show-current"]).map(|b| b.trim().to_string()) } else { Some(rev.to_string()) };
    if let Some(base) = branch.filter(|b| !b.is_empty()).and_then(|b| crate::git::base_of(root, &b)) {
        return Some(base);
    }
    ["upstream/HEAD", "upstream/main", "upstream/master", "origin/HEAD", "origin/main", "origin/master", "main", "master"]
        .into_iter()
        .find(|b| is_rev(root, b))
        .map(String::from)
}

fn is_rev(root: &str, rev: &str) -> bool {
    !rev.starts_with('-') && git_out(root, &["rev-parse", "--verify", "--quiet", &format!("{rev}^{{commit}}")]).is_some_and(|s| !s.trim().is_empty())
}

/// The branches and tags in a `%D` decoration, as [kind, name]: head, local, remote or tag.
fn decorations(d: &str) -> Vec<Value> {
    d.split(", ")
        .filter_map(|r| {
            let (r, head) = r.strip_prefix("HEAD -> ").map_or((r, false), |b| (b, true));
            let (kind, name) = if r == "HEAD" {
                ("head", "HEAD")
            } else if let Some(t) = r.strip_prefix("tag: refs/tags/") {
                ("tag", t)
            } else if let Some(b) = r.strip_prefix("refs/heads/") {
                (if head { "head" } else { "local" }, b)
            } else {
                let b = r.strip_prefix("refs/remotes/")?;
                if b.ends_with("/HEAD") {
                    return None;
                }
                ("remote", b)
            };
            Some(json!([kind, name]))
        })
        .collect()
}

/// A page of a branch's commits, newest first: all of them in topological order, or a search or the commits behind on the first-parent line.
pub fn commits(path: &str, q: &LogQuery) -> Value {
    let Some(root) = toplevel(path) else { return json!({"commits": [], "more": false}) };
    let rev = q.rev.unwrap_or("HEAD");
    if !is_rev(&root, rev) {
        return json!({"commits": [], "more": false, "error": "Unknown branch"});
    }
    // git ANDs --grep with --author, so a search filters here: in the message, the author or the sha.
    let search = q.search.map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty());
    let log = |range: &str| {
        // Topological order keeps a parent below all its children, so the page draws its graph lanes in one pass.
        let order = if search.is_some() || q.behind { "--first-parent" } else { "--topo-order" };
        let mut args = vec!["log", "--no-color", order, "--decorate=full", "--format=%x1e%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ct%x1f%D%x1f%P"];
        let (skip, n) = (format!("--skip={}", q.skip), format!("-n{}", q.limit + 1));
        if search.is_none() {
            args.extend([skip.as_str(), n.as_str()]);
        }
        args.extend(["--end-of-options", range]);
        let parse = |rec: &str| {
            let f: Vec<&str> = rec.split('\x1f').collect();
            let [sha, short, title, body, author, ct, refs, parents] = f[..] else { return None };
            if let Some(s) = &search {
                if ![title, body, author].iter().any(|t| t.to_lowercase().contains(s.as_str())) && !sha.starts_with(s.as_str()) {
                    return None;
                }
            }
            Some(json!({"sha": sha, "short": short, "title": title, "message": body.trim(), "author": author, "created": ct.parse::<u64>().unwrap_or(0), "refs": decorations(refs.trim()), "parents": parents.split_whitespace().collect::<Vec<_>>()}))
        };
        // A search reads the history only until it has the page and one more.
        let mut skip = if search.is_some() { q.skip } else { 0 };
        let mut list = vec![];
        let r = git_records(&root, &args, |rec| {
            let Some(c) = parse(rec) else { return true };
            if skip > 0 {
                skip -= 1;
                return true;
            }
            list.push(c);
            list.len() <= q.limit
        });
        let more = list.len() > q.limit;
        list.truncate(q.limit);
        (list, more, r.err())
    };
    // Counted on the first-parent line: on the default branch, a merged MR is one commit.
    let base = base_branch(&root, rev);
    let base = base.as_deref();
    let shas = |range: &str| git_out(&root, &["rev-list", "--first-parent", "-n", "1000", "--end-of-options", range]).unwrap_or_default();
    let count = |range: &str| git_out(&root, &["rev-list", "--first-parent", "--count", "--end-of-options", range]).and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(0);
    if q.behind {
        let Some(b) = base else { return json!({"commits": [], "more": false}) };
        let (list, more, error) = log(&format!("{rev}..{b}"));
        return json!({"commits": list, "more": more, "base": b, "error": error});
    }
    let (mut list, more, error) = log(rev);
    let own = base.map(|b| shas(&format!("{b}..{rev}"))).unwrap_or_default();
    let own: HashSet<&str> = own.lines().collect();
    let unpushed = git_out(&root, &["rev-list", "-n", "1000", "--end-of-options", &format!("{rev}@{{upstream}}..{rev}")]).unwrap_or_default();
    let unpushed: HashSet<&str> = unpushed.lines().collect();
    for c in &mut list {
        let sha = c["sha"].as_str().unwrap_or_default().to_string();
        c["own"] = json!(own.contains(sha.as_str()));
        c["unpushed"] = json!(unpushed.contains(sha.as_str()));
    }
    let (ahead, behind) = base.map_or((0, 0), |b| (count(&format!("{b}..{rev}")), count(&format!("{rev}..{b}"))));
    json!({"commits": list, "more": more, "base": base, "ahead": ahead, "behind": behind, "error": error})
}

/// The untracked files of a stash made with them sit in a third parent, a commit of their own.
fn stash_untracked(root: &str, sha: &str) -> Option<String> {
    let third = format!("{sha}^3");
    git_out(root, &["log", "-1", "--format=%s", &third]).filter(|s| s.starts_with("untracked files on ")).map(|_| third)
}

/// The files one commit changes, as [status letter, path], against its first parent.
pub fn commit_files(path: &str, sha: &str) -> Value {
    let Some(root) = toplevel(path) else { return json!([]) };
    let mut out = git_out(&root, &["show", "--no-color", "--format=", "--name-status", "--first-parent", sha]).unwrap_or_default();
    if let Some(u) = stash_untracked(&root, sha) {
        out.push_str(&git_out(&root, &["show", "--no-color", "--format=", "--name-status", &u]).unwrap_or_default());
    }
    // "M\tpath", or "R100\told\tnew" for a rename.
    out.lines()
        .filter_map(|l| l.split_once('\t'))
        .map(|(code, p)| json!([&code[..1], p.rsplit('\t').next().unwrap_or(p)]))
        .collect()
}

/// Local and remote branches as [kind, name, full ref], most recently committed first.
pub fn branches(path: &str) -> Value {
    let Some(root) = toplevel(path) else { return json!({"current": null, "branches": []}) };
    let out = git_out(&root, &["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(worktreepath)", "refs/heads", "refs/remotes"]).unwrap_or_default();
    let list: Vec<Value> = out
        .lines()
        .filter_map(|l| {
            let (r, worktree) = l.split_once('\t').unwrap_or((l, ""));
            if r.ends_with("/HEAD") {
                return None;
            }
            let (kind, name) = r.strip_prefix("refs/heads/").map(|n| ("local", n)).or_else(|| r.strip_prefix("refs/remotes/").map(|n| ("remote", n)))?;
            Some(json!([kind, name, r, (!worktree.is_empty()).then_some(worktree)]))
        })
        .collect();
    let current = git_out(&root, &["symbolic-ref", "-q", "HEAD"]).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    json!({"current": current, "branches": list})
}

/// Which side of the index a working-tree diff shows.
#[derive(Clone, Copy, PartialEq)]
pub enum Side {
    /// HEAD against the working tree.
    All,
    /// HEAD against the index.
    Staged,
    /// The index against the working tree, with untracked files.
    Unstaged,
}

/// The change of one file, or of the whole checkout, on one side of the index, or what one commit changed. New files show in full.
pub fn diff(path: &str, file: Option<&str>, commit: Option<&str>, side: Side) -> String {
    let Some(root) = toplevel(path) else {
        return String::new();
    };
    let base: &[&str] = match side {
        Side::All => &["diff", "HEAD", "--no-color"],
        Side::Staged => &["diff", "--cached", "--no-color"],
        Side::Unstaged => &["diff", "--no-color"],
    };
    let new_file = |f: &str| {
        // A big untracked file, such as a log or a dump, would only be cut off.
        let size = std::fs::symlink_metadata(std::path::Path::new(&root).join(f)).map_or(0, |m| m.len());
        if size > MAX_DIFF as u64 {
            return String::new();
        }
        git_diff_out(&root, &["diff", "--no-color", "--no-index", "--", "/dev/null", f]).unwrap_or_default()
    };
    let mut text = match (commit, file) {
        (Some(sha), f) => {
            let show = |rev: &str, first: bool| {
                let mut args = vec!["show", "--no-color", "--format="];
                args.extend(first.then_some("--first-parent"));
                args.push(rev);
                args.extend(f.map(|f| ["--", f]).into_iter().flatten());
                git_diff_out(&root, &args).unwrap_or_default()
            };
            let mut text = show(sha, true);
            if let Some(u) = stash_untracked(&root, sha) {
                text.push_str(&show(&u, false));
            }
            text
        }
        (None, Some(f)) => {
            let tracked = git_diff_out(&root, &[base, &["--", f]].concat()).unwrap_or_default();
            let untracked = if side == Side::Staged { String::new() } else { git_out(&root, &["ls-files", "--others", "--exclude-standard", "--", f]).unwrap_or_default() };
            if tracked.is_empty() && !untracked.trim().is_empty() { new_file(f) } else { tracked }
        }
        (None, None) => {
            let mut all = git_diff_out(&root, base).unwrap_or_default();
            if side != Side::Staged {
                let untracked = git_out(&root, &["ls-files", "--others", "--exclude-standard"]).unwrap_or_default();
                for f in untracked.lines().take(50) {
                    if all.len() > MAX_DIFF {
                        break;
                    }
                    all.push_str(&new_file(f));
                }
            }
            all
        }
    };
    if text.len() > MAX_DIFF {
        let mut cut = MAX_DIFF;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str("\n… diff cut off at 1 MB\n");
    }
    text
}

const MAX_FILES: usize = 20_000;
const MAX_FILE: u64 = 1024 * 1024;

/// The files in the checkout, relative to its root, as git sees them: ignored files are left out.
/// Outside git, the directory is walked, without hidden entries.
pub fn files(path: &str) -> Value {
    let Some(root) = toplevel(path) else {
        let mut out = Vec::new();
        walk(std::path::Path::new(path), "", 0, &mut out);
        let more = out.len() > MAX_FILES;
        out.truncate(MAX_FILES);
        out.sort();
        return json!({"files": out, "more": more, "git": false});
    };
    let deleted = git_out(&root, &["ls-files", "-z", "--deleted"]).unwrap_or_default();
    let deleted: HashSet<&str> = deleted.split('\0').collect();
    let all = git_out(&root, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).unwrap_or_default();
    let mut seen = HashSet::new();
    let mut list: Vec<&str> = all.split('\0').filter(|f| !f.is_empty() && !deleted.contains(f) && seen.insert(*f)).collect();
    let more = list.len() > MAX_FILES;
    list.truncate(MAX_FILES);
    list.sort_unstable();
    json!({"files": list, "more": more, "git": true})
}

fn walk(dir: &std::path::Path, prefix: &str, depth: usize, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        if out.len() > MAX_FILES {
            return;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "node_modules" || name == "target" {
            continue;
        }
        let Ok(t) = e.file_type() else { continue };
        let rel = format!("{prefix}{name}");
        if t.is_dir() && depth < 8 {
            walk(&e.path(), &format!("{rel}/"), depth + 1, out);
        } else if t.is_file() {
            out.push(rel);
        }
    }
}

/// One file of the checkout as text. A path out of the checkout, also through a symlink, is refused.
pub fn file(path: &str, file: &str) -> Result<Value, String> {
    let root = toplevel(path).unwrap_or_else(|| path.to_string());
    if file.is_empty() || file.starts_with('/') || file.split('/').any(|p| p == "..") {
        return Err("Not a file in the checkout".into());
    }
    let full = std::path::Path::new(&root).join(file);
    let inside = match (std::fs::canonicalize(&root), std::fs::canonicalize(&full)) {
        (Ok(r), Ok(f)) => f.starts_with(r) && f.is_file(),
        _ => false,
    };
    if !inside {
        return Err(format!("{file} is not in the checkout"));
    }
    let size = std::fs::metadata(&full).map_err(|e| e.to_string())?.len();
    if size > MAX_FILE {
        return Ok(json!({"size": size, "too_large": true}));
    }
    let bytes = std::fs::read(&full).map_err(|e| e.to_string())?;
    if bytes[..bytes.len().min(8000)].contains(&0) {
        return Ok(json!({"size": size, "binary": true}));
    }
    Ok(json!({"size": size, "text": String::from_utf8_lossy(&bytes)}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stash_diff_has_its_untracked_files() {
        let dir = std::env::temp_dir().join(format!("jugglr-stash-diff-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.to_str().unwrap();
        let sh = |args: &[&str]| assert!(Command::new("git").current_dir(&dir).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).output().unwrap().status.success());
        std::fs::write(dir.join("a"), "1\n").unwrap();
        sh(&["init", "-q", "-b", "main"]);
        sh(&["add", "a"]);
        sh(&["commit", "-q", "-m", "first"]);
        std::fs::write(dir.join("a"), "2\n").unwrap();
        std::fs::write(dir.join("new"), "n\n").unwrap();
        sh(&["stash", "push", "-q", "-u"]);
        let sha = git_out(p, &["rev-parse", "stash@{0}"]).unwrap().trim().to_string();
        assert_eq!(commit_files(p, &sha), json!([["M", "a"], ["A", "new"]]));
        let d = diff(p, None, Some(&sha), Side::All);
        assert!(d.contains("+2") && d.contains("+n"), "{d}");
        assert!(!diff(p, Some("a"), Some(&sha), Side::All).contains("+n"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn branch_commits_and_their_diff() {
        let dir = std::env::temp_dir().join(format!("jugglr-commits-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.to_str().unwrap();
        let sh = |args: &[&str]| assert!(Command::new("git").current_dir(&dir).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).output().unwrap().status.success());
        sh(&["init", "-q", "-b", "main"]);
        sh(&["commit", "-q", "--allow-empty", "-m", "base"]);
        let q = |skip, limit| LogQuery { rev: None, behind: false, search: None, skip, limit };
        let titles = |v: &Value| v["commits"].as_array().unwrap().iter().map(|c| c["title"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let v = commits(p, &q(0, 50));
        assert_eq!((titles(&v), &v["ahead"], &v["behind"], &v["commits"][0]["own"]), (vec!["base".into()], &json!(0), &json!(0), &json!(false)), "on the default branch");
        sh(&["checkout", "-q", "-b", "feature"]);
        std::fs::write(dir.join("a.txt"), "hello\n").unwrap();
        sh(&["add", "a.txt"]);
        sh(&["commit", "-q", "-m", "add a", "-m", "why"]);
        sh(&["commit", "-q", "--allow-empty", "-m", "second"]);
        let v = commits(p, &q(0, 1));
        let c = &v["commits"][0];
        assert_eq!((c["title"].as_str(), v["more"].as_bool()), (Some("second"), Some(true)));
        assert_eq!(c["refs"], json!([["head", "feature"]]));
        assert_eq!(titles(&commits(p, &q(1, 1))), ["add a"]);
        let v = commits(p, &q(0, 50));
        assert_eq!(titles(&v), ["second", "add a", "base"]);
        let own: Vec<_> = v["commits"].as_array().unwrap().iter().map(|c| c["own"].as_bool().unwrap()).collect();
        assert_eq!((own, &v["ahead"], &v["behind"], &v["base"]), (vec![true, true, false], &json!(2), &json!(0), &json!("main")));
        sh(&["checkout", "-q", "main"]);
        sh(&["commit", "-q", "--allow-empty", "-m", "on main"]);
        sh(&["checkout", "-q", "feature"]);
        assert_eq!(commits(p, &q(0, 50))["behind"], json!(1));
        assert_eq!(titles(&commits(p, &LogQuery { behind: true, ..q(0, 50) })), ["on main"]);
        let found = commits(p, &LogQuery { search: Some("ADD A"), ..q(0, 50) });
        assert_eq!(found["commits"].as_array().unwrap().len(), 1, "search ignores case");
        assert_eq!(commits(p, &LogQuery { search: Some("T"), ..q(0, 50) })["commits"].as_array().unwrap().len(), 3, "the author matches");
        let page = commits(p, &LogQuery { search: Some("T"), ..q(1, 1) });
        assert_eq!((titles(&page), &page["more"]), (vec!["add a".to_string()], &json!(true)));
        let sha = commits(p, &q(1, 1))["commits"][0]["sha"].as_str().unwrap().to_string();
        assert_eq!(commit_files(p, &sha), json!([["A", "a.txt"]]));
        let d = diff(p, None, Some(&sha), Side::All);
        assert!(d.contains("+hello") && d.starts_with("diff --git"), "{d}");
        assert_eq!(commits(p, &LogQuery { rev: Some("main"), ..q(0, 50) })["commits"].as_array().unwrap().len(), 2);
        assert_eq!(commits(p, &LogQuery { rev: Some("--all"), ..q(0, 50) })["error"], json!("Unknown branch"));
        let mut b = branches(p);
        // Sorted by commit time, which is the same second here.
        b["branches"].as_array_mut().unwrap().sort_by_key(|b| b[1].as_str().unwrap().to_string());
        assert_eq!(b, json!({"current": "refs/heads/feature", "branches": [["local", "feature", "refs/heads/feature", p], ["local", "main", "refs/heads/main", null]]}));
        sh(&["update-ref", "refs/remotes/upstream/master", "HEAD"]);
        assert_eq!(commits(p, &q(0, 50))["base"], json!("upstream/master"), "upstream wins over main");
        let parents = |v: &Value, i: usize| v["commits"][i]["parents"].as_array().unwrap().len();
        assert_eq!(parents(&commits(p, &q(0, 50)), 0), 1);
        sh(&["merge", "-q", "--no-ff", "-m", "merge main", "main"]);
        let v = commits(p, &q(0, 50));
        assert_eq!(titles(&v), ["merge main", "on main", "second", "add a", "base"], "the merged commit is listed, above the parent of both");
        assert_eq!((parents(&v, 0), parents(&v, 4)), (2, 0));
        assert_eq!(v["commits"][0]["parents"][1], v["commits"][1]["sha"]);
        assert_eq!((&v["commits"][1]["own"], &v["ahead"], &v["behind"]), (&json!(false), &json!(1), &json!(0)), "upstream/master is base now");
        assert_eq!(titles(&commits(p, &LogQuery { search: Some("m"), ..q(0, 50) })), ["merge main"], "a search stays on the first-parent line");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn files_and_reading_them() {
        let dir = std::env::temp_dir().join(format!("jugglr-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        let p = dir.to_str().unwrap();
        let sh = |args: &[&str]| assert!(Command::new("git").current_dir(&dir).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).output().unwrap().status.success());
        std::fs::write(dir.join("src/a.rs"), "fn main() {}\n").unwrap();
        std::fs::write(dir.join("gone.txt"), "x").unwrap();
        std::fs::write(dir.join(".gitignore"), "out/\n").unwrap();
        std::fs::create_dir_all(dir.join("out")).unwrap();
        std::fs::write(dir.join("out/big"), "x").unwrap();
        assert_eq!(files(p)["git"], json!(false));
        sh(&["init", "-q"]);
        sh(&["add", "."]);
        sh(&["commit", "-q", "-m", "init"]);
        std::fs::remove_file(dir.join("gone.txt")).unwrap();
        std::fs::write(dir.join("new.bin"), [0u8, 1, 2]).unwrap();
        assert_eq!(files(p)["files"], json!([".gitignore", "new.bin", "src/a.rs"]));
        assert_eq!(file(p, "src/a.rs").unwrap()["text"], json!("fn main() {}\n"));
        assert_eq!(file(p, "new.bin").unwrap()["binary"], json!(true));
        assert!(file(p, "../etc/passwd").is_err());
        std::os::unix::fs::symlink("/etc", dir.join("link")).unwrap();
        assert!(file(p, "link/hostname").is_err(), "a symlink out of the checkout");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
