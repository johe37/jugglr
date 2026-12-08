use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::config::cache_dir;

const STATUS_TTL: Duration = Duration::from_secs(5);
const NO_REPO_TTL: Duration = Duration::from_secs(30);
const SLOW_TTL: Duration = Duration::from_secs(60);

#[derive(Clone, Default, Debug)]
pub struct GitStatus {
    pub branch: Option<String>,
    pub commit: Option<String>,
    pub dirty: usize,
    pub ahead: u32,
    pub behind: u32,
    /// Like origin/main; a branch made from origin/main tracks it until its first push.
    pub upstream: Option<String>,
    pub remotes: Vec<String>,
    /// The fetch URL of each remote, in the order of remotes.
    pub remote_urls: Vec<String>,
    /// A remote has a branch of this name, even when it is not the upstream: pushed with a plain `git push <remote> <branch>`.
    pub on_remote: bool,
    pub added: u32,
    pub removed: u32,
    /// (XY status code or ??, path)
    pub files: Vec<(String, String)>,
    /// The branch this one was made from with `start_branch`, and where `merge_back` puts it.
    pub base: Option<String>,
    /// Commits on this branch that the base lacks, and commits on the base since this branch was made.
    pub base_ahead: u32,
    pub base_behind: u32,
    /// The worktree where the base is checked out, so the page can show this one under it.
    pub base_dir: Option<String>,
    /// The repo's stashes, newest first. Every worktree of the repo shares them.
    pub stashes: Vec<Stash>,
}

#[derive(Clone, Default, Debug)]
pub struct Stash {
    pub sha: String,
    /// The reflog line: "WIP on <branch>: …" or "On <branch>: <message>".
    pub subject: String,
    /// The subject of the stash commit. It differs from subject for a commit moved to the stash.
    pub title: String,
    pub created: u64,
}

impl Stash {
    pub fn branch(&self) -> Option<&str> {
        let rest = self.subject.strip_prefix("WIP on ").or_else(|| self.subject.strip_prefix("On "))?;
        rest.split_once(": ").map(|(b, _)| b)
    }

    /// What it holds: the message after the branch, or the moved commit's title.
    pub fn message(&self) -> &str {
        if self.from_commit() {
            return &self.title;
        }
        self.subject.split_once(": ").map_or(&self.subject, |(_, m)| m)
    }

    /// Made by commit_to_stash: git's own stashes have the reflog line as their commit's subject.
    pub fn from_commit(&self) -> bool {
        self.subject != self.title
    }
}

fn parse_stashes(out: &str) -> Vec<Stash> {
    out.split('\x1e')
        .filter_map(|rec| {
            let mut f = rec.trim_start_matches('\n').splitn(4, '\x1f');
            let (sha, ct, subject, title) = (f.next()?, f.next()?, f.next()?, f.next()?.trim_end());
            (!sha.is_empty()).then(|| Stash { sha: sha.into(), subject: subject.into(), title: title.into(), created: ct.parse().unwrap_or(0) })
        })
        .collect()
}

fn git(cwd: &str, args: &[&str]) -> Option<String> {
    // coreutils timeout, so a hung git (network fs, lock) cannot stall the collector.
    // quotePath=false: callers use the printed names as paths, and git would quote "räka.txt".
    let out = Command::new("timeout").args(["5", "git", "-c", "core.quotePath=false", "-C", cwd]).args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Directories under roots as (path, is_repo). Stops descending at a repo, which keeps the scan fast.
pub fn scan_dirs(roots: &[String]) -> Vec<(String, bool)> {
    fn walk(path: &Path, is_root: bool, found: &mut Vec<(String, bool)>) {
        let Ok(rd) = std::fs::read_dir(path) else { return };
        let entries: Vec<_> = rd.flatten().collect();
        // .git is a directory in a normal repo and a file in worktrees and submodules.
        if entries.iter().any(|e| e.file_name() == ".git") {
            found.push((path.display().to_string(), true));
            return;
        }
        if !is_root {
            found.push((path.display().to_string(), false));
        }
        let mut dirs: Vec<_> = entries
            .into_iter()
            .filter(|e| !e.file_name().to_string_lossy().starts_with('.') && e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| e.path())
            .collect();
        dirs.sort();
        for d in dirs {
            walk(&d, false, found);
        }
    }
    let mut found = vec![];
    for root in roots {
        walk(Path::new(root), true, &mut found);
    }
    found
}

pub fn load_dir_cache() -> Option<Vec<(String, bool)>> {
    let text = std::fs::read_to_string(cache_dir().join("dirs.tsv")).ok()?;
    Some(text.lines().filter_map(|l| l.split_once('\t')).map(|(kind, path)| (path.to_string(), kind == "repo")).collect())
}

pub fn save_dir_cache(dirs: &[(String, bool)]) {
    let text: String = dirs.iter().map(|(p, repo)| format!("{}\t{p}\n", if *repo { "repo" } else { "dir" })).collect();
    let _ = std::fs::create_dir_all(cache_dir());
    let _ = std::fs::write(cache_dir().join("dirs.tsv"), text);
}

/// (status, path) from a porcelain v2 line.
fn changed_file(line: &str) -> (String, String) {
    let field = |n: usize| line.splitn(n + 1, ' ').collect::<Vec<_>>();
    match line.as_bytes()[0] {
        b'?' => ("??".into(), line[2..].into()),
        b'2' => {
            let f = field(9);
            (f[1].into(), f.get(9).map(|p| p.split('\t').next().unwrap_or(p)).unwrap_or(&"").to_string())
        }
        b'u' => {
            let f = field(10);
            (f[1].into(), f.get(10).unwrap_or(&"").to_string())
        }
        _ => {
            let f = field(8);
            (f.get(1).unwrap_or(&"").to_string(), f.get(8).unwrap_or(&"").to_string())
        }
    }
}

fn parse_status(out: &str) -> GitStatus {
    let mut st = GitStatus::default();
    for line in out.lines().filter(|l| !l.is_empty()) {
        if let Some(oid) = line.strip_prefix("# branch.oid ") {
            st.commit = Some(oid.into());
        } else if let Some(head) = line.strip_prefix("# branch.head ") {
            st.branch = Some(head.into());
        } else if let Some(up) = line.strip_prefix("# branch.upstream ") {
            st.upstream = Some(up.into());
        } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
            let mut it = ab.split(' ').map(|n| n.trim_start_matches(['+', '-']).parse().unwrap_or(0));
            st.ahead = it.next().unwrap_or(0);
            st.behind = it.next().unwrap_or(0);
        } else if !line.starts_with('#') {
            st.dirty += 1;
            st.files.push(changed_file(line));
        }
    }
    st
}

impl GitStatus {
    /// The URL of the push remote, else of the first remote.
    pub fn remote_url(&self) -> Option<&str> {
        let i = self.push_remote().and_then(|r| self.remotes.iter().position(|x| x == r)).unwrap_or(0);
        self.remote_urls.get(i).map(String::as_str)
    }

    /// The remote to push to without asking: the upstream's, else the only one.
    pub fn push_remote(&self) -> Option<&str> {
        let upstream = self.upstream.as_deref().and_then(|u| self.remotes.iter().find(|r| u.starts_with(&format!("{r}/"))));
        upstream.or(match self.remotes.as_slice() {
            [one] => Some(one),
            _ => None,
        })
        .map(String::as_str)
    }
}

/// Caches for repo-root lookups and rate-limited git status, safe to share between threads.
#[derive(Default)]
pub struct GitCache {
    roots: Mutex<HashMap<String, (Instant, Option<String>)>>,
    status: Mutex<HashMap<String, (Instant, GitStatus)>>,
    /// Repos with a status refresh running in the background.
    busy: Mutex<HashSet<String>>,
    /// Bumped by forget, so a refresh that started before it cannot store its older status.
    gens: Mutex<HashMap<String, u64>>,
    slow: Mutex<HashMap<(String, String), (Instant, Vec<String>)>>,
}

impl GitCache {
    /// Top level of the checkout holding path; a worktree is its own checkout, with its own branch and changes.
    pub fn repo_root(&self, path: &str) -> Option<String> {
        // A directory that is no repo is asked again now and then: `git init` can make it one.
        if let Some((at, r)) = self.roots.lock().unwrap().get(path)
            && (r.is_some() || at.elapsed() < NO_REPO_TTL)
        {
            return r.clone();
        }
        let root = git(path, &["rev-parse", "--show-toplevel"]).map(|out| out.trim().to_string()).filter(|r| !r.is_empty());
        self.roots.lock().unwrap().insert(path.to_string(), (Instant::now(), root.clone()));
        root
    }

    /// The cached status, refreshed in the background once it is old, so a slow repo never holds up a snapshot.
    pub fn status(self: &Arc<Self>, repo: &str) -> GitStatus {
        let cached = self.status.lock().unwrap().get(repo).cloned();
        let Some((at, st)) = cached else { return self.refresh(repo) };
        if at.elapsed() >= STATUS_TTL && self.busy.lock().unwrap().insert(repo.to_string()) {
            let (cache, repo) = (Arc::clone(self), repo.to_string());
            std::thread::spawn(move || {
                cache.refresh(&repo);
                cache.busy.lock().unwrap().remove(&repo);
            });
        }
        st
    }

    /// Drop the cached status, so the next lookup runs git status at once.
    pub fn forget(&self, repo: &str) {
        *self.gens.lock().unwrap().entry(repo.to_string()).or_default() += 1;
        self.status.lock().unwrap().remove(repo);
        self.slow.lock().unwrap().retain(|(r, _), _| r != repo);
    }

    fn refresh(&self, repo: &str) -> GitStatus {
        let generation = self.gens.lock().unwrap().get(repo).copied();
        let Some(mut st) = git(repo, &["status", "--porcelain=v2", "--branch"]).map(|o| parse_status(&o)) else {
            // A failed or timed-out git status says nothing about the repo: keep what is known, and try again later.
            let st = self.status.lock().unwrap().get(repo).map(|(_, st)| st.clone()).unwrap_or_default();
            self.store(repo, generation, &st);
            return st;
        };
        let remotes = self.slow(repo, "", || git(repo, &["remote", "-v"]).unwrap_or_default().lines().filter(|l| l.ends_with(" (fetch)")).map(String::from).collect());
        for line in remotes {
            let mut f = line.split_whitespace();
            if let (Some(name), Some(url)) = (f.next(), f.next()) {
                st.remotes.push(name.into());
                st.remote_urls.push(url.into());
            }
        }
        st.on_remote = st.branch.as_deref().is_some_and(|b| {
            st.upstream.as_deref().is_some_and(|u| u.ends_with(&format!("/{b}")))
                || git(repo, &["for-each-ref", "--count=1", "--format=%(refname)", &format!("refs/remotes/*/{b}")]).is_some_and(|o| !o.trim().is_empty())
        });
        let numstat = if st.dirty > 0 { git(repo, &["diff", "--numstat", "HEAD"]).unwrap_or_default() } else { String::new() };
        for line in numstat.lines() {
            let mut f = line.split('\t');
            if let (Some(Ok(a)), Some(Ok(r))) = (f.next().map(str::parse::<u32>), f.next().map(str::parse::<u32>)) {
                st.added += a;
                st.removed += r;
            }
        }
        st.stashes = parse_stashes(&git(repo, &["stash", "list", "-n", "100", "--format=%x1e%H%x1f%ct%x1f%gs%x1f%s"]).unwrap_or_default());
        let base = st.branch.clone().and_then(|b| self.slow(repo, &b, || base_of(repo, &b).into_iter().collect()).pop());
        if let Some(base) = base {
            let counts = git(repo, &["rev-list", "--left-right", "--count", &format!("HEAD...{base}")]).unwrap_or_default();
            let mut it = counts.split_whitespace().map(|n| n.parse().unwrap_or(0));
            st.base_ahead = it.next().unwrap_or(0);
            st.base_behind = it.next().unwrap_or(0);
            st.base_dir = checked_out(repo, &base).map(|d| crate::tmux::canonical(&d));
            st.base = Some(base);
        }
        self.store(repo, generation, &st);
        st
    }

    /// What rarely changes, the remotes (key "") or a branch's base, cached for a minute to spare git calls.
    fn slow(&self, repo: &str, key: &str, get: impl FnOnce() -> Vec<String>) -> Vec<String> {
        let id = (repo.to_string(), key.to_string());
        if let Some((at, v)) = self.slow.lock().unwrap().get(&id)
            && at.elapsed() < SLOW_TTL
        {
            return v.clone();
        }
        let v = get();
        self.slow.lock().unwrap().insert(id, (Instant::now(), v.clone()));
        v
    }

    fn store(&self, repo: &str, generation: Option<u64>, st: &GitStatus) {
        if self.gens.lock().unwrap().get(repo).copied() == generation {
            self.status.lock().unwrap().insert(repo.to_string(), (Instant::now(), st.clone()));
        }
    }
}

/// Run a program in cwd. On failure, the line of its error output that says what went wrong.
pub fn run(cwd: &str, secs: u32, program: &str, args: &[&str]) -> Result<String, String> {
    run_env(cwd, secs, program, args, &[])
}

fn run_env(cwd: &str, secs: u32, program: &str, args: &[&str], env: &[(&str, &str)]) -> Result<String, String> {
    // coreutils timeout, so a slow GitLab or remote cannot hang the caller.
    let out = Command::new("timeout")
        .arg(secs.to_string())
        .arg(program)
        .args(args)
        .current_dir(cwd)
        .envs(env.iter().copied())
        // Never wait for a password prompt nobody can see.
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("{program}: {e}"))?;
    match out.status.code() {
        Some(0) => return Ok(String::from_utf8_lossy(&out.stdout).into_owned()),
        Some(124) => return Err(format!("{program} timed out")),
        Some(127) => return Err(format!("{program} is not installed")),
        _ => {}
    }
    Err(failure(&String::from_utf8_lossy(&out.stderr)).unwrap_or(format!("{program} failed")))
}

/// The line of error output that says what went wrong.
pub fn failure(stderr: &str) -> Option<String> {
    let lines: Vec<&str> = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    // git push starts with "To <remote>"; the useful part is the error or rejection further down.
    let line = lines.iter().find(|l| l.starts_with("error:") || l.starts_with("fatal:") || l.starts_with("! [")).or(lines.first());
    line.map(|l| l.to_string())
}

/// Push the branch checked out at cwd to a branch of the same name on the remote, and track it.
/// The same name, since an upstream like origin/master (the branch was made from it) makes a plain push fail.
pub fn push(cwd: &str, remote: &str) -> Result<String, String> {
    let branch = run(cwd, 5, "git", &["branch", "--show-current"])?.trim().to_string();
    if branch.is_empty() {
        return Err("This checkout is not on a branch".into());
    }
    run(cwd, 120, "git", &["push", "-u", remote, "HEAD"])?;
    Ok(format!("Pushed {branch} to {remote}"))
}

/// Fast-forward the branch checked out at cwd to its upstream. Never merges or rebases.
pub fn pull(cwd: &str) -> Result<String, String> {
    let before = run(cwd, 5, "git", &["rev-parse", "HEAD"])?.trim().to_string();
    run(cwd, 120, "git", &["pull", "--ff-only", "--no-rebase", "--quiet"])?;
    let n: u32 = run(cwd, 5, "git", &["rev-list", "--count", &format!("{before}..HEAD")])?.trim().parse().unwrap_or(0);
    Ok(match n {
        0 => "Already up to date".into(),
        1 => "Pulled 1 commit".into(),
        n => format!("Pulled {n} commits"),
    })
}

/// Commit what is staged, or every change when nothing is.
/// Amend puts it in the last commit instead; an empty message then keeps that commit's message.
pub fn commit(cwd: &str, message: &str, amend: bool) -> Result<String, String> {
    // --quiet exits 1 when something is staged.
    if run(cwd, 5, "git", &["diff", "--cached", "--quiet"]).is_ok() {
        run(cwd, 30, "git", &["add", "-A"])?;
    }
    let mut args = vec!["commit", "-q"];
    if amend {
        args.push("--amend");
    }
    if amend && message.is_empty() {
        args.push("--no-edit");
    } else {
        args.extend(["-m", message]);
    }
    // Long: a pre-commit hook may lint or test.
    run(cwd, 300, "git", &args)?;
    Ok(format!("{} {}", if amend { "Amended" } else { "Committed" }, head(cwd).unwrap_or_default()))
}

/// Fetch the branch's remote, or origin, and say what the upstream has that the branch lacks.
pub fn fetch(cwd: &str) -> Result<String, String> {
    run(cwd, 120, "git", &["fetch", "--quiet"])?;
    let Ok(n) = run(cwd, 5, "git", &["rev-list", "--count", "HEAD..@{upstream}"]) else {
        return Ok("Fetched".into());
    };
    Ok(match n.trim().parse::<u32>().unwrap_or(0) {
        0 => "Fetched: up to date".into(),
        1 => "Fetched: 1 new commit to pull".into(),
        n => format!("Fetched: {n} new commits to pull"),
    })
}

/// Take commit sha off the checked-out branch.
/// keep resets to its parent and leaves its changes, and those of every later commit, staged.
/// Otherwise its changes are thrown away and the later commits are put back on its parent.
pub fn drop_commit(cwd: &str, sha: &str, keep: bool) -> Result<String, String> {
    run(cwd, 5, "git", &["merge-base", "--is-ancestor", sha, "HEAD"]).map_err(|_| "The commit is not on the checked-out branch".to_string())?;
    let parent = format!("{sha}^");
    run(cwd, 5, "git", &["rev-parse", "--verify", "--quiet", &parent]).map_err(|_| "It is the first commit: there is nothing to go back to".to_string())?;
    // A commit of a merged branch: resetting to its parent would leave the branch.
    let line = run(cwd, 5, "git", &["rev-list", "--first-parent", &format!("{parent}..HEAD")]).unwrap_or_default();
    if !line.lines().any(|l| l == sha || l.starts_with(sha)) {
        return Err("The commit came in with a merge: it is not on the branch's own line".into());
    }
    let short = run(cwd, 5, "git", &["rev-parse", "--short", sha])?.trim().to_string();
    let later: u32 = run(cwd, 5, "git", &["rev-list", "--count", &format!("{sha}..HEAD")])?.trim().parse().unwrap_or(0);
    if keep {
        run(cwd, 30, "git", &["reset", "-q", "--soft", &parent])?;
        return Ok(if later == 0 { format!("Uncommitted {short}: its changes are staged") } else { format!("Uncommitted {} commits: their changes are staged", later + 1) });
    }
    if later == 0 {
        // --keep, unlike --hard, keeps uncommitted changes and refuses when they touch the same files.
        run(cwd, 30, "git", &["reset", "-q", "--keep", &parent]).map_err(|e| format!("{e}. Commit or stash your changes first"))?;
        return Ok(format!("Dropped {short}"));
    }
    if !run(cwd, 5, "git", &["rev-list", "--merges", &format!("{sha}..HEAD")])?.trim().is_empty() {
        return Err("Merge commits come after it. Drop it in a terminal instead".into());
    }
    if !run(cwd, 5, "git", &["status", "--porcelain", "--untracked-files=no"])?.trim().is_empty() {
        return Err("Commit or stash your changes first".into());
    }
    if let Err(e) = run(cwd, 120, "git", &["rebase", "-q", "--onto", &parent, sha]) {
        if run(cwd, 30, "git", &["rebase", "--abort"]).is_ok() {
            return Err("Later commits depend on it: dropping it gives conflicts. Nothing changed".into());
        }
        return Err(e);
    }
    Ok(format!("Dropped {short}; {later} later {} put back", if later == 1 { "commit is" } else { "commits are" }))
}

/// Which changes stash_push sets aside.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum StashWhat {
    Tracked,
    /// Tracked changes and untracked files.
    All,
    Staged,
}

/// Set changes aside in a new stash: all of them, or only those in files.
pub fn stash_push(cwd: &str, message: &str, what: StashWhat, files: &[String]) -> Result<String, String> {
    let before = stash_shas(cwd).into_iter().next();
    let mut args = vec!["stash", "push", "-q"];
    match what {
        StashWhat::All => args.push("--include-untracked"),
        StashWhat::Staged => args.push("--staged"),
        StashWhat::Tracked => {}
    }
    if !message.is_empty() {
        args.extend(["-m", message]);
    }
    if !files.is_empty() {
        args.push("--");
        args.extend(files.iter().map(String::as_str));
    }
    run(cwd, 60, "git", &args)?;
    // git stash says nothing and exits 0 when there is nothing to stash.
    if stash_shas(cwd).into_iter().next() == before {
        return Err(if what == StashWhat::Staged { "Nothing is staged" } else { "No changes to stash" }.into());
    }
    Ok(match files {
        [] => "Stashed the changes".into(),
        [one] => format!("Stashed {}", one.trim_end_matches('/').rsplit('/').next().unwrap_or(one)),
        many => format!("Stashed {} files", many.len()),
    })
}

fn stash_shas(cwd: &str) -> Vec<String> {
    run(cwd, 5, "git", &["stash", "list", "--format=%H"]).unwrap_or_default().lines().map(String::from).collect()
}

/// The stash@{n} name of the stash with this commit. Others can push to the stash while you look, so n is found again each time.
fn stash_ref(cwd: &str, sha: &str) -> Result<String, String> {
    stash_shas(cwd).iter().position(|s| s == sha).map(|n| format!("stash@{{{n}}}")).ok_or_else(|| "The stash is gone".into())
}

pub fn stash_drop(cwd: &str, sha: &str) -> Result<String, String> {
    run(cwd, 10, "git", &["stash", "drop", "-q", &stash_ref(cwd, sha)?])?;
    Ok(format!("Dropped stash {}", &sha[..sha.len().min(8)]))
}

fn has_conflicts(cwd: &str) -> bool {
    run(cwd, 5, "git", &["diff", "--name-only", "--diff-filter=U"]).is_ok_and(|o| !o.trim().is_empty())
}

/// Put a stash's changes in the checkout. pop then drops the stash, unless they gave conflicts.
pub fn stash_apply(cwd: &str, sha: &str, pop: bool) -> Result<String, String> {
    stash_ref(cwd, sha)?;
    if let Err(e) = run(cwd, 60, "git", &["stash", "apply", "-q", sha]) {
        if has_conflicts(cwd) {
            return Err("The stash gave conflicts. Fix them; the stash stays".into());
        }
        return Err(e);
    }
    if pop {
        stash_drop(cwd, sha)?;
        return Ok("Popped the stash".into());
    }
    Ok("Applied the stash".into())
}

/// Take commit sha off the branch and keep it as a stash, which stash_commit makes a commit again.
/// The stash holds the commit's change against its parent, its message and its author.
pub fn commit_to_stash(cwd: &str, sha: &str) -> Result<String, String> {
    if run(cwd, 5, "git", &["rev-parse", "--verify", "--quiet", &format!("{sha}^2")]).is_ok() {
        return Err("It is a merge commit".into());
    }
    let parent = run(cwd, 5, "git", &["rev-parse", "--verify", "--quiet", &format!("{sha}^")]).map_err(|_| "It is the first commit: there is nothing to go back to".to_string())?;
    let parent = parent.trim();
    let tree = run(cwd, 5, "git", &["rev-parse", &format!("{sha}^{{tree}}")])?;
    let tree = tree.trim();
    let info = run(cwd, 5, "git", &["log", "-1", "--date=raw", "--format=%h%x00%an%x00%ae%x00%ad%x00%s%x00%B", sha])?;
    let [short, name, email, date, title, body] = info.splitn(6, '\0').collect::<Vec<_>>()[..] else { return Err("Could not read the commit".into()) };
    let branch = run(cwd, 5, "git", &["branch", "--show-current"]).map(|b| b.trim().to_string()).unwrap_or_default();
    let branch = if branch.is_empty() { "(no branch)" } else { &branch };
    // A stash is a merge of its base and an index commit; here both sides hold the commit's tree, so it applies staged with --index.
    let index = run(cwd, 5, "git", &["commit-tree", tree, "-p", parent, "-m", &format!("index on {branch}: {short} {title}")])?;
    let author = [("GIT_AUTHOR_NAME", name), ("GIT_AUTHOR_EMAIL", email), ("GIT_AUTHOR_DATE", date)];
    let stash = run_env(cwd, 5, "git", &["commit-tree", tree, "-p", parent, "-p", index.trim(), "-m", body.trim_end()], &author)?;
    let stash = stash.trim();
    run(cwd, 10, "git", &["stash", "store", "-m", &format!("On {branch}: {title}"), stash])?;
    match drop_commit(cwd, sha, false) {
        Ok(said) => Ok(format!("Moved {short} to the stash{}", said.split_once(';').map_or(String::new(), |(_, later)| format!(";{later}")))),
        Err(e) => {
            let _ = stash_drop(cwd, stash);
            Err(e)
        }
    }
}

/// Make the stash a commit on the checked-out branch, with the stash commit's message and author, and drop it.
pub fn stash_commit(cwd: &str, sha: &str) -> Result<String, String> {
    stash_ref(cwd, sha)?;
    if !run(cwd, 5, "git", &["status", "--porcelain", "--untracked-files=no"])?.trim().is_empty() {
        return Err("Commit or stash your changes first".into());
    }
    if run(cwd, 60, "git", &["stash", "apply", "-q", "--index", sha]).is_err() {
        // The checkout was clean, so this only takes back what the apply did.
        let _ = run(cwd, 30, "git", &["reset", "-q", "--merge"]);
        return Err("It does not apply cleanly on this commit. Nothing changed".into());
    }
    // Long: a pre-commit hook may lint or test.
    run(cwd, 300, "git", &["commit", "-q", "-C", sha]).map_err(|e| format!("{e}. The changes are staged; the stash stays"))?;
    stash_drop(cwd, sha)?;
    Ok(format!("Committed {} from the stash", head(cwd).unwrap_or_default()))
}

/// The short id of the commit checked out in cwd.
pub fn head(cwd: &str) -> Option<String> {
    run(cwd, 5, "git", &["rev-parse", "--short", "HEAD"]).ok().map(|s| s.trim().to_string())
}

fn base_key(branch: &str) -> String {
    format!("branch.{branch}.jugglr-base")
}

/// The branch that branch was made from with `start_branch`, while it still exists.
pub fn base_of(cwd: &str, branch: &str) -> Option<String> {
    let base = git(cwd, &["config", "--get", &base_key(branch)])?.trim().to_string();
    git(cwd, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{base}")]).map(|_| base)
}

/// The name of the main checkout of the repo at root, also when root is a worktree of it.
fn repo_name(root: &Path) -> String {
    let own = || root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    // A worktree's .git is a file: "gitdir: <main>/.git/worktrees/<name>", or "<main>.git/worktrees/<name>" for a bare clone.
    let Some(gitdir) = std::fs::read_to_string(root.join(".git")).ok().and_then(|t| t.trim().strip_prefix("gitdir: ").map(String::from)) else {
        return own();
    };
    Path::new(&gitdir)
        .ancestors()
        .find_map(|a| {
            let n = a.file_name()?.to_string_lossy();
            match n.strip_suffix(".git") {
                Some("") => a.parent()?.file_name().map(|p| p.to_string_lossy().to_string()),
                Some(stem) => Some(stem.to_string()),
                None => None,
            }
        })
        .unwrap_or_else(own)
}

/// Where the worktree for a new branch of the checkout at root goes, from a `worktree_dir` template.
pub fn branch_dir(template: &str, root: &str, branch: &str) -> std::path::PathBuf {
    let dir = template.replace("{repo}", &repo_name(Path::new(root))).replace("{branch}", &branch.replace('/', "-"));
    crate::config::expand(&dir).into()
}

/// Make branch from the branch checked out at cwd, in a new worktree at the template's place, and remember that base.
/// Returns the worktree's directory and the base.
pub fn start_branch(cwd: &str, branch: &str, template: &str) -> Result<(String, String), String> {
    run(cwd, 5, "git", &["check-ref-format", "--branch", branch]).map_err(|_| format!("'{branch}' is not a valid branch name"))?;
    let base = run(cwd, 5, "git", &["branch", "--show-current"])?.trim().to_string();
    if base.is_empty() {
        return Err("This checkout is not on a branch".into());
    }
    if run(cwd, 5, "git", &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok() {
        return Err(format!("Branch {branch} exists already"));
    }
    let root = run(cwd, 5, "git", &["rev-parse", "--show-toplevel"])?.trim().to_string();
    let dir = branch_dir(template, &root, branch);
    if dir.exists() {
        return Err(format!("{} is in the way", crate::config::shorten(&dir.display().to_string())));
    }
    let d = dir.display().to_string();
    run(cwd, 60, "git", &["worktree", "add", "-q", "-b", branch, &d, &base])?;
    run(cwd, 5, "git", &["config", &base_key(branch), &base])?;
    Ok((d, base))
}

/// The worktree that has branch checked out, made at the template's place when there is none.
/// A branch only on a remote gets a local branch that tracks it. Unlike `start_branch`, no base is set.
pub fn open_branch(cwd: &str, branch: &str, template: &str) -> Result<String, String> {
    run(cwd, 5, "git", &["check-ref-format", "--branch", branch]).map_err(|_| format!("'{branch}' is not a valid branch name"))?;
    if let Some(dir) = checked_out(cwd, branch) {
        return Ok(dir);
    }
    let root = run(cwd, 5, "git", &["rev-parse", "--show-toplevel"])?.trim().to_string();
    let dir = branch_dir(template, &root, branch);
    if dir.exists() {
        return Err(format!("{} is in the way", crate::config::shorten(&dir.display().to_string())));
    }
    let d = dir.display().to_string();
    run(cwd, 60, "git", &["worktree", "add", "-q", &d, branch])?;
    Ok(d)
}

/// Check out branch in the checkout at cwd itself. A branch only on a remote gets a local branch that tracks it;
/// a name no remote has either becomes a new branch from HEAD.
pub fn switch_branch(cwd: &str, branch: &str) -> Result<String, String> {
    run(cwd, 5, "git", &["check-ref-format", "--branch", branch]).map_err(|_| format!("'{branch}' is not a valid branch name"))?;
    if let Some(dir) = checked_out(cwd, branch) {
        let root = run(cwd, 5, "git", &["rev-parse", "--show-toplevel"])?;
        if dir == root.trim() {
            return Err(format!("Already on {branch}"));
        }
        return Err(format!("{branch} is checked out in {} already", crate::config::shorten(&dir)));
    }
    if !run(cwd, 5, "git", &["status", "--porcelain", "--untracked-files=no"])?.trim().is_empty() {
        return Err("Commit or stash your changes first".into());
    }
    let local = run(cwd, 5, "git", &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok();
    let remote = !local && !run(cwd, 5, "git", &["for-each-ref", "--format=%(refname)", &format!("refs/remotes/*/{branch}")])?.trim().is_empty();
    if local || remote {
        // Without a local branch, switch makes one that tracks the remote's; it refuses when several remotes have it.
        run(cwd, 30, "git", &["switch", "-q", branch])?;
        return Ok(format!("Switched to {branch}"));
    }
    run(cwd, 30, "git", &["switch", "-q", "-c", branch])?;
    Ok(format!("Made and switched to {branch}"))
}

/// The worktree that has branch checked out.
fn checked_out(cwd: &str, branch: &str) -> Option<String> {
    let want = format!("branch refs/heads/{branch}");
    let list = run(cwd, 5, "git", &["worktree", "list", "--porcelain"]).ok()?;
    list.split("\n\n").find(|w| w.lines().any(|l| l == want))?.lines().find_map(|l| l.strip_prefix("worktree ")).map(String::from)
}

/// Put the branch checked out at cwd on top of its base and move the base to it, so history stays linear.
/// It rebases first when the base moved on; on a conflict it leaves everything as it was.
pub fn merge_back(cwd: &str) -> Result<String, String> {
    let branch = run(cwd, 5, "git", &["branch", "--show-current"])?.trim().to_string();
    let base = base_of(cwd, &branch).ok_or("This branch was not started from jugglr, so it has no base to merge into")?;
    if !run(cwd, 5, "git", &["status", "--porcelain"])?.trim().is_empty() {
        return Err(format!("{branch} has uncommitted changes. Commit them first."));
    }
    let ahead = run(cwd, 5, "git", &["rev-list", "--count", &format!("{base}..HEAD")])?.trim().to_string();
    if ahead == "0" {
        return Err(format!("{branch} has no commits that {base} lacks"));
    }
    let base_dir = checked_out(cwd, &base);
    if let Some(dir) = &base_dir
        && !run(dir, 5, "git", &["status", "--porcelain", "--untracked-files=no"])?.trim().is_empty()
    {
        return Err(format!("{base} has uncommitted changes in {}. Commit or stash them first.", crate::config::shorten(dir)));
    }
    if run(cwd, 5, "git", &["merge-base", "--is-ancestor", &base, "HEAD"]).is_err() {
        if let Err(e) = run(cwd, 120, "git", &["rebase", "-q", &base]) {
            let _ = run(cwd, 30, "git", &["rebase", "--abort"]);
            return Err(format!("{branch} conflicts with {base} ({e}). Ask the agent to rebase it on {base}."));
        }
    }
    match &base_dir {
        Some(dir) => run(dir, 60, "git", &["merge", "-q", "--ff-only", &branch])?,
        None => {
            let (old, new) = (run(cwd, 5, "git", &["rev-parse", &base])?, run(cwd, 5, "git", &["rev-parse", "HEAD"])?);
            run(cwd, 5, "git", &["update-ref", &format!("refs/heads/{base}"), new.trim(), old.trim()])?
        }
    };
    let n: u32 = ahead.parse().unwrap_or(0);
    Ok(format!("Merged {n} commit{} from {branch} into {base}", if n == 1 { "" } else { "s" }))
}

/// Remove the worktree at dir of a branch from `start_branch`, and the branch too once its base has it.
/// Git refuses while the worktree has uncommitted changes.
pub fn remove_branch(dir: &str) -> Result<String, String> {
    let branch = run(dir, 5, "git", &["branch", "--show-current"])?.trim().to_string();
    let base = base_of(dir, &branch);
    let merged = base.as_deref().is_some_and(|b| run(dir, 5, "git", &["merge-base", "--is-ancestor", "HEAD", b]).is_ok());
    let common = run(dir, 5, "git", &["rev-parse", "--path-format=absolute", "--git-common-dir"])?.trim().to_string();
    run(dir, 30, "git", &["worktree", "remove", dir])?;
    // The repo's folder of worktrees goes with its last one; remove_dir refuses while others are in it.
    if let Some(parent) = Path::new(dir).parent() {
        let _ = std::fs::remove_dir(parent);
    }
    if !merged {
        return Ok(format!("Removed the worktree. Branch {branch} stays: it is not merged."));
    }
    // Merged into its base, checked above, so -D loses nothing.
    run(&common, 5, "git", &["branch", "-q", "-D", &branch])?;
    Ok(format!("Removed the worktree and branch {branch}"))
}

/// Run git in the repo for a change the user asked for; the error is git's own message.
fn git_change(root: &str, args: &[&str]) -> Result<(), String> {
    let out = Command::new("timeout")
        .args(["30", "git", "-C", root])
        .args(args)
        // Paths come from git status: a name with * or [ is a file, not a pattern.
        .env("GIT_LITERAL_PATHSPECS", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&out.stderr);
    Err(err.lines().find(|l| !l.trim().is_empty()).unwrap_or("git failed").trim().to_string())
}

/// Apply a patch to the index or the working tree, as args say.
pub fn apply(root: &str, patch: &str, args: &[&str]) -> Result<(), String> {
    use std::io::Write;
    let mut child = Command::new("timeout")
        .args(["30", "git", "-C", root, "apply", "--whitespace=nowarn"])
        .args(args)
        .arg("-")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("git: {e}"))?;
    child.stdin.take().unwrap().write_all(patch.as_bytes()).map_err(|e| format!("git apply: {e}"))?;
    let out = child.wait_with_output().map_err(|e| format!("git: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    Err(failure(&String::from_utf8_lossy(&out.stderr)).unwrap_or("git apply failed".into()))
}

/// A patch of only the picked changes of a one-file diff: removed lines by their old number,
/// added lines by their new number. Forward, it applies to the diff's old side;
/// reverse, for `git apply -R`, to its new side.
pub fn partial_patch(diff: &str, old: &[u32], new: &[u32], reverse: bool) -> Result<String, String> {
    let lines: Vec<&str> = diff.lines().collect();
    let first = lines.iter().position(|l| l.starts_with("@@")).ok_or("The diff has no changes")?;
    let header = &lines[..first];
    let (mut picked, mut total) = (0, 0);
    let (mut out, mut body) = (Vec::<String>::new(), Vec::<String>::new());
    // How far the other side's line numbers have moved from the original diff, by the hunks so far.
    let mut delta: i64 = 0;
    let mut hunk: Option<(u32, u32, String)> = None;
    let flush = |hunk: &Option<(u32, u32, String)>, body: &mut Vec<String>, out: &mut Vec<String>, delta: &mut i64| {
        let Some((o, n, rest)) = hunk else { return };
        let count = |c: char| body.iter().filter(|l| l.starts_with(c)).count() as i64;
        let (ctx, del, add) = (count(' '), count('-'), count('+'));
        if del + add > 0 {
            let (olds, news) = (ctx + del, ctx + add);
            let (anchor, anchor_n, other_n) = if reverse { (*n as i64, news, olds) } else { (*o as i64, olds, news) };
            // An empty side names the line before the hunk, not its first line.
            let other = anchor + *delta + if anchor_n == 0 && other_n > 0 { 1 } else if anchor_n > 0 && other_n == 0 { -1 } else { 0 };
            let (os, ns) = if reverse { (other, anchor) } else { (anchor, other) };
            out.push(format!("@@ -{os},{olds} +{ns},{news} @@{rest}"));
            out.append(body);
            *delta += other_n - anchor_n;
        }
        body.clear();
    };
    let (mut o, mut n) = (0u32, 0u32);
    let mut kept = true;
    for l in &lines[first..] {
        if l.starts_with("@@") {
            flush(&hunk, &mut body, &mut out, &mut delta);
            let nums = |s: &str| s.split(',').next().and_then(|x| x.parse::<u32>().ok());
            let mut parts = l.splitn(4, ' ');
            let (_, a, b) = (parts.next(), parts.next().unwrap_or(""), parts.next().unwrap_or(""));
            let rest = l.splitn(2, " @@").nth(1).unwrap_or("").to_string();
            o = nums(a.trim_start_matches('-')).ok_or("Bad hunk header")?;
            n = nums(b.trim_start_matches('+')).ok_or("Bad hunk header")?;
            hunk = Some((o, n, rest));
            continue;
        }
        let text = l.get(1..).unwrap_or("");
        match l.chars().next() {
            Some('-') => {
                total += 1;
                let pick = old.contains(&o);
                picked += pick as usize;
                o += 1;
                kept = pick || !reverse;
                if kept {
                    body.push(format!("{}{text}", if pick { '-' } else { ' ' }));
                }
            }
            Some('+') => {
                total += 1;
                let pick = new.contains(&n);
                picked += pick as usize;
                n += 1;
                kept = pick || reverse;
                if kept {
                    body.push(format!("{}{text}", if pick { '+' } else { ' ' }));
                }
            }
            Some(' ') => {
                (o, n, kept) = (o + 1, n + 1, true);
                body.push(l.to_string());
            }
            // "\ No newline at end of file" belongs to the line before it.
            Some('\\') if kept => body.push(l.to_string()),
            _ => {}
        }
    }
    flush(&hunk, &mut body, &mut out, &mut delta);
    if picked == 0 {
        return Err("No changed lines are picked".into());
    }
    if picked == total {
        return Ok(format!("{}\n", lines.join("\n")));
    }
    // A file made or deleted whole would keep some lines while git takes it as gone.
    let whole = if reverse { "new file mode" } else { "deleted file mode" };
    if header.iter().any(|l| l.starts_with(whole)) {
        return Err("The file is added or deleted as a whole: pick all of it".into());
    }
    let mut patch: Vec<String> = header.iter().map(|l| l.to_string()).collect();
    patch.extend(out);
    Ok(format!("{}\n", patch.join("\n")))
}

/// Status entries of the files as (XY code, path, path before a rename).
fn entries(root: &str, files: &[String]) -> Vec<(String, String, Option<String>)> {
    let out = git(root, &["status", "--porcelain=v2"]).unwrap_or_default();
    out.lines()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| {
            let (code, path) = changed_file(l);
            let orig = (l.as_bytes()[0] == b'2').then(|| l.rsplit('\t').next().map(String::from)).flatten();
            (code, path, orig)
        })
        .filter(|(_, p, _)| files.contains(p))
        .collect()
}

fn with_paths<'a>(args: &[&'a str], paths: &'a [String]) -> Vec<&'a str> {
    let mut v = args.to_vec();
    v.push("--");
    v.extend(paths.iter().map(String::as_str));
    v
}

pub fn stage(root: &str, files: &[String]) -> Result<(), String> {
    git_change(root, &with_paths(&["add", "-A"], files))
}

pub fn unstage(root: &str, files: &[String]) -> Result<(), String> {
    let mut paths = files.to_vec();
    // A staged rename leaves its old path deleted in the index unless that is restored too.
    paths.extend(entries(root, files).into_iter().filter_map(|(_, _, orig)| orig));
    if git(root, &["rev-parse", "--verify", "-q", "HEAD"]).is_none() {
        return git_change(root, &with_paths(&["rm", "--cached", "-r", "-q"], &paths));
    }
    git_change(root, &with_paths(&["restore", "--staged"], &paths))
}

/// Throw away the changes that are not staged: tracked files go back to the index, untracked files are deleted.
pub fn discard(root: &str, files: &[String]) -> Result<(), String> {
    let found = entries(root, files);
    let pick = |untracked: bool| -> Vec<String> {
        found.iter().filter(|(c, _, _)| (c == "??") == untracked && (untracked || !c.ends_with('.'))).map(|(_, p, _)| p.clone()).collect()
    };
    let (tracked, untracked) = (pick(false), pick(true));
    if !tracked.is_empty() {
        git_change(root, &with_paths(&["restore", "--worktree"], &tracked))?;
    }
    if !untracked.is_empty() {
        git_change(root, &with_paths(&["clean", "-f", "-d", "-q"], &untracked))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_v2() {
        let out = "# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -3\n\
                   1 .M N... 100644 100644 100644 a b src/x.rs\n\
                   2 R. N... 100644 100644 100644 a b R100 new name.rs\told.rs\n\
                   ? untracked file\n";
        let st = parse_status(out);
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.commit.as_deref(), Some("abc"));
        assert_eq!((st.ahead, st.behind, st.dirty), (2, 3, 3));
        assert_eq!(st.upstream.as_deref(), Some("origin/main"));
        assert_eq!(st.files[0], (".M".into(), "src/x.rs".into()));
        assert_eq!(st.files[1], ("R.".into(), "new name.rs".into()));
        assert_eq!(st.files[2], ("??".into(), "untracked file".into()));
    }

    #[test]
    fn parses_stash_list() {
        let out = "\x1eaaa\x1f10\x1fWIP on main: 1234567 fix\x1fWIP on main: 1234567 fix\n\x1ebbb\x1f20\x1fOn feat/x: try this\x1fOn feat/x: try this\n\x1eccc\x1f30\x1fOn main: Add a\x1fAdd a\n";
        let list = parse_stashes(out);
        assert_eq!(list.len(), 3);
        assert_eq!((list[0].branch(), list[0].message(), list[0].from_commit()), (Some("main"), "1234567 fix", false));
        assert_eq!((list[1].branch(), list[1].message(), list[1].created), (Some("feat/x"), "try this", 20));
        assert_eq!((list[2].message(), list[2].from_commit()), ("Add a", true));
    }

    #[test]
    fn stashes_changes_and_commits() {
        let dir = std::env::temp_dir().join(format!("jugglr-stash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_str().unwrap();
        let sh = |args: &[&str]| run(d, 30, "git", args).unwrap();
        sh(&["init", "-q", "-b", "main"]);
        sh(&["config", "user.name", "t"]);
        sh(&["config", "user.email", "t@t"]);
        let write = |f: &str, t: &str| std::fs::write(dir.join(f), t).unwrap();
        let commit = |f: &str, t: &str, m: &str| {
            write(f, t);
            sh(&["add", f]);
            sh(&["commit", "-q", "-m", m]);
        };
        commit("a", "1\n", "first");
        let count = || stash_shas(d).len();

        assert_eq!(stash_push(d, "", StashWhat::Tracked, &[]).unwrap_err(), "No changes to stash");
        write("a", "2\n");
        write("new", "n\n");
        stash_push(d, "edit a", StashWhat::Tracked, &[]).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("a")).unwrap(), "1\n");
        assert!(dir.join("new").exists(), "untracked files stay without All");
        stash_push(d, "", StashWhat::All, &[]).unwrap();
        assert!(!dir.join("new").exists());
        assert_eq!(count(), 2);

        let list = parse_stashes(&sh(&["stash", "list", "--format=%x1e%H%x1f%ct%x1f%gs%x1f%s"]));
        assert_eq!((list[1].message(), list[1].branch()), ("edit a", Some("main")));
        stash_apply(d, &list[0].sha, true).unwrap();
        assert!(dir.join("new").exists());
        assert_eq!(count(), 1);
        stash_drop(d, &list[0].sha).unwrap_err();
        // The pop moved edit a to stash@{0}: it is still found by its sha.
        stash_apply(d, &list[1].sha, false).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("a")).unwrap(), "2\n");
        stash_drop(d, &list[1].sha).unwrap();
        assert_eq!(count(), 0);
        sh(&["checkout", "-q", "--", "a"]);
        std::fs::remove_file(dir.join("new")).unwrap();

        commit("b", "b\n", "add b\n\nwhy b");
        commit("c", "c\n", "add c");
        let b = sh(&["rev-parse", "HEAD~"]).trim().to_string();
        assert_eq!(commit_to_stash(d, &b).unwrap(), format!("Moved {} to the stash; 1 later commit is put back", &b[..7]));
        assert!(!dir.join("b").exists() && dir.join("c").exists());
        let list = parse_stashes(&sh(&["stash", "list", "--format=%x1e%H%x1f%ct%x1f%gs%x1f%s"]));
        assert_eq!((list[0].message(), list[0].from_commit(), list[0].branch()), ("add b", true, Some("main")));

        write("a", "dirty\n");
        assert!(stash_commit(d, &list[0].sha).unwrap_err().contains("Commit or stash"));
        sh(&["checkout", "-q", "--", "a"]);
        stash_commit(d, &list[0].sha).unwrap();
        assert_eq!(sh(&["log", "-1", "--format=%B"]).trim(), "add b\n\nwhy b");
        assert!(dir.join("b").exists());
        assert_eq!(count(), 0);
        assert!(sh(&["status", "--porcelain"]).is_empty());

        // A stash that clashes with the checkout leaves it as it was.
        commit("a", "x\n", "a to x");
        let x = sh(&["rev-parse", "HEAD"]).trim().to_string();
        commit_to_stash(d, &x).unwrap();
        commit("a", "y\n", "a to y");
        let sha = stash_shas(d)[0].clone();
        assert!(stash_commit(d, &sha).unwrap_err().contains("Nothing changed"));
        assert!(sh(&["status", "--porcelain"]).is_empty());
        assert_eq!(count(), 1);
        assert!(stash_apply(d, &sha, true).unwrap_err().contains("conflicts"));
        assert_eq!(count(), 1, "a conflict keeps the stash");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn push_remote_is_the_upstreams_or_the_only_one() {
        let st = |up: Option<&str>, remotes: &[&str]| GitStatus { upstream: up.map(String::from), remotes: remotes.iter().map(|r| r.to_string()).collect(), ..GitStatus::default() };
        assert_eq!(st(Some("fork/main"), &["origin", "fork"]).push_remote(), Some("fork"));
        assert_eq!(st(None, &["origin"]).push_remote(), Some("origin"));
        assert_eq!(st(None, &["origin", "fork"]).push_remote(), None, "two remotes and no upstream: ask");
        assert_eq!(st(None, &[]).push_remote(), None);
    }

    #[test]
    fn switches_branches_in_place() {
        let dir = std::env::temp_dir().join(format!("jugglr-switch-branch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (origin, main) = (dir.join("origin"), dir.join("main"));
        std::fs::create_dir_all(&origin).unwrap();
        let o = origin.to_str().unwrap();
        let commit = |cwd: &str| run(cwd, 30, "git", &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "c"]).unwrap();
        run(o, 30, "git", &["init", "-q", "-b", "main"]).unwrap();
        commit(o);
        run(o, 30, "git", &["branch", "remote-only"]).unwrap();
        run(dir.to_str().unwrap(), 30, "git", &["clone", "-q", o, "main"]).unwrap();
        let m = main.to_str().unwrap();
        let current = || run(m, 5, "git", &["branch", "--show-current"]).unwrap().trim().to_string();

        assert_eq!(switch_branch(m, "main").unwrap_err(), "Already on main");
        switch_branch(m, "remote-only").unwrap();
        assert_eq!(current(), "remote-only");
        assert_eq!(run(m, 5, "git", &["rev-parse", "--abbrev-ref", "@{u}"]).unwrap().trim(), "origin/remote-only", "it tracks the remote's");
        switch_branch(m, "fresh").unwrap();
        assert_eq!(current(), "fresh");

        std::fs::write(main.join("f"), "x").unwrap();
        run(m, 5, "git", &["add", "f"]).unwrap();
        assert!(switch_branch(m, "main").unwrap_err().contains("Commit or stash"));
        assert_eq!(current(), "fresh", "nothing changed");
        commit(m);

        let wt = dir.join("wt");
        run(m, 30, "git", &["worktree", "add", "-q", wt.to_str().unwrap(), "main"]).unwrap();
        assert!(switch_branch(m, "main").unwrap_err().contains("checked out in"));
        assert!(switch_branch(m, "bad..name").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn opens_existing_branches_in_worktrees() {
        let dir = std::env::temp_dir().join(format!("jugglr-open-branch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let main = dir.join("main");
        std::fs::create_dir_all(&main).unwrap();
        let m = main.to_str().unwrap();
        let sh = |args: &[&str]| run(m, 30, "git", args).unwrap();
        sh(&["init", "-q", "-b", "main"]);
        sh(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"]);
        sh(&["branch", "feature"]);
        let template = format!("{}/wt/{{repo}}/{{branch}}", dir.display());
        let wt = open_branch(m, "feature", &template).unwrap();
        assert_eq!(wt, dir.join("wt/main/feature").display().to_string());
        assert_eq!(base_of(m, "feature"), None);
        assert_eq!(open_branch(m, "feature", &template).unwrap(), wt, "the worktree is found again");
        assert_eq!(open_branch(&wt, "main", &template).unwrap(), m, "a branch checked out elsewhere opens there");
        assert!(open_branch(m, "missing", &template).is_err());
        sh(&["branch", "other"]);
        let other = open_branch(&wt, "other", &template).unwrap();
        assert_eq!(other, dir.join("wt/main/other").display().to_string(), "named after the main checkout, not the worktree");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn drops_commits() {
        let dir = std::env::temp_dir().join(format!("jugglr-drop-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_str().unwrap();
        let sh = |args: &[&str]| run(d, 30, "git", args).unwrap();
        sh(&["init", "-q", "-b", "main"]);
        sh(&["config", "user.name", "t"]);
        sh(&["config", "user.email", "t@t"]);
        let commit = |file: &str, text: &str| {
            std::fs::write(dir.join(file), text).unwrap();
            sh(&["add", "-A"]);
            sh(&["commit", "-q", "-m", file]);
            sh(&["rev-parse", "HEAD"]).trim().to_string()
        };
        let first = commit("a", "1");
        assert!(drop_commit(d, &first, true).is_err(), "the first commit has no parent");
        let b = commit("b", "1");
        let c = commit("c", "1");
        let log = || sh(&["log", "--format=%s"]);

        drop_commit(d, &b, false).unwrap();
        assert_eq!(log(), "c\na\n");
        assert!(!dir.join("b").exists());

        let c2 = sh(&["rev-parse", "HEAD"]).trim().to_string();
        assert!(drop_commit(d, &c, true).is_err(), "the old c is no longer on the branch");
        drop_commit(d, &c2, true).unwrap();
        assert_eq!(log(), "a\n");
        assert_eq!(sh(&["diff", "--cached", "--name-only"]), "c\n");

        sh(&["commit", "-q", "-m", "c"]);
        let d1 = commit("d", "1");
        std::fs::write(dir.join("d"), "2").unwrap();
        assert!(drop_commit(d, &d1, false).is_err(), "a change to d would be lost");
        std::fs::write(dir.join("a"), "2").unwrap();
        let c3 = sh(&["rev-parse", "HEAD~1"]).trim().to_string();
        assert!(drop_commit(d, &c3, false).is_err(), "a rebase needs a clean tree");
        sh(&["checkout", "-q", "--", "a", "d"]);
        std::fs::write(dir.join("c"), "2").unwrap();
        sh(&["commit", "-q", "-am", "c2"]);
        let c3 = sh(&["rev-parse", "HEAD~2"]).trim().to_string();
        assert!(drop_commit(d, &c3, false).is_err(), "c2 changes the file c makes");
        assert_eq!(log(), "c2\nd\nc\na\n", "nothing changed");

        sh(&["checkout", "-q", "-b", "side", "HEAD~1"]);
        let side = commit("s", "1");
        sh(&["checkout", "-q", "main"]);
        sh(&["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
        assert!(drop_commit(d, &side, true).is_err(), "a merged commit is not on the branch's own line");
        assert_eq!(sh(&["log", "-1", "--format=%s"]), "merge side\n");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn worktree_is_its_own_root() {
        let dir = std::env::temp_dir().join(format!("jugglr-git-{}", std::process::id()));
        let (main, wt) = (dir.join("main"), dir.join("wt"));
        std::fs::create_dir_all(&main).unwrap();
        let sh = |cwd: &Path, args: &[&str]| assert!(Command::new("git").current_dir(cwd).args(args).output().unwrap().status.success());
        sh(&main, &["init", "-q"]);
        sh(&main, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]);
        sh(&main, &["worktree", "add", "-q", "-b", "feature", wt.to_str().unwrap()]);
        let cache = Arc::new(GitCache::default());
        let root = cache.repo_root(wt.to_str().unwrap()).unwrap();
        assert_eq!(std::fs::canonicalize(&root).unwrap(), std::fs::canonicalize(&wt).unwrap());
        assert_eq!(cache.status(&root).branch.as_deref(), Some("feature"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn starts_a_branch_and_merges_it_back() {
        let dir = std::env::temp_dir().join(format!("jugglr-branch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let main = dir.join("app");
        std::fs::create_dir_all(&main).unwrap();
        let m = main.to_str().unwrap();
        let sh = |cwd: &str, args: &[&str]| run(cwd, 30, "git", args).unwrap();
        sh(m, &["init", "-q", "-b", "master"]);
        sh(m, &["config", "user.name", "t"]);
        sh(m, &["config", "user.email", "t@t"]);
        sh(m, &["commit", "-q", "--allow-empty", "-m", "init"]);

        let template = format!("{}/wt/{{repo}}/{{branch}}", dir.display());
        let (wt, base) = start_branch(m, "fix/x", &template).unwrap();
        assert_eq!(base, "master");
        assert_eq!(std::path::PathBuf::from(&wt), dir.join("wt/app/fix-x"));
        std::fs::write(dir.join("wt/app/fix-x/a"), "a").unwrap();
        sh(&wt, &["add", "a"]);
        sh(&wt, &["commit", "-q", "-m", "a"]);
        // master moves on, so merging needs a rebase.
        std::fs::write(main.join("b"), "b").unwrap();
        sh(m, &["add", "b"]);
        sh(m, &["commit", "-q", "-m", "b"]);

        let st = Arc::new(GitCache::default()).status(&wt);
        assert_eq!((st.base.as_deref(), st.base_ahead, st.base_behind), (Some("master"), 1, 1));
        assert!(start_branch(m, "fix/x", &template).is_err(), "the branch exists");

        merge_back(&wt).unwrap();
        assert!(main.join("a").exists(), "master's checkout has the branch's file");
        assert_eq!(sh(m, &["rev-list", "--count", "HEAD"]).trim(), "3", "linear: no merge commit");
        assert!(merge_back(&wt).is_err(), "nothing left to merge");

        assert!(remove_branch(&wt).unwrap().contains("branch fix/x"));
        assert!(!dir.join("wt/app").exists(), "the empty folder of the repo's worktrees goes too");
        assert!(run(m, 5, "git", &["rev-parse", "--verify", "--quiet", "refs/heads/fix/x"]).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn pull_fast_forwards_and_counts_the_commits() {
        let dir = std::env::temp_dir().join(format!("jugglr-pull-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (origin, clone) = (dir.join("origin"), dir.join("clone"));
        let (o, c) = (origin.to_str().unwrap(), clone.to_str().unwrap());
        let sh = |cwd: &str, args: &[&str]| run(cwd, 30, "git", args).unwrap();
        sh(dir.to_str().unwrap(), &["init", "-q", "-b", "master", o]);
        sh(o, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
        sh(dir.to_str().unwrap(), &["clone", "-q", o, c]);
        assert_eq!(pull(c).unwrap(), "Already up to date");
        for m in ["a", "b"] {
            sh(o, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", m]);
        }
        assert_eq!(pull(c).unwrap(), "Pulled 2 commits");
        // A local commit makes the branches diverge, and --ff-only refuses.
        sh(c, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "mine"]);
        sh(o, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "theirs"]);
        assert!(pull(c).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn merge_back_stops_on_a_conflict_and_leaves_the_branch_as_it_was() {
        let dir = std::env::temp_dir().join(format!("jugglr-conflict-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let main = dir.join("app");
        std::fs::create_dir_all(&main).unwrap();
        let m = main.to_str().unwrap();
        let sh = |cwd: &str, args: &[&str]| run(cwd, 30, "git", args).unwrap();
        sh(m, &["init", "-q", "-b", "master"]);
        sh(m, &["config", "user.name", "t"]);
        sh(m, &["config", "user.email", "t@t"]);
        sh(m, &["commit", "-q", "--allow-empty", "-m", "init"]);
        let (wt, _) = start_branch(m, "x", &format!("{}/{{repo}}-{{branch}}", dir.display())).unwrap();
        for (cwd, text) in [(wt.as_str(), "mine"), (m, "theirs")] {
            std::fs::write(std::path::Path::new(cwd).join("f"), text).unwrap();
            sh(cwd, &["add", "f"]);
            sh(cwd, &["commit", "-q", "-m", text]);
        }
        let head = sh(&wt, &["rev-parse", "HEAD"]);
        assert!(merge_back(&wt).unwrap_err().contains("conflicts"));
        assert_eq!(sh(&wt, &["rev-parse", "HEAD"]), head);
        assert!(sh(&wt, &["status", "--porcelain"]).trim().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stages_unstages_and_discards() {
        let dir = std::env::temp_dir().join(format!("jugglr-stage-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.to_str().unwrap();
        let run = |args: &[&str]| git_change(p, args).unwrap();
        let files = |names: &[&str]| names.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        let codes = || entries(p, &files(&["a", "b", "c", "d", "new/"])).into_iter().map(|(c, f, _)| format!("{c} {f}")).collect::<Vec<_>>();
        run(&["init", "-q"]);
        run(&["config", "user.name", "t"]);
        run(&["config", "user.email", "t@t"]);
        for f in ["a", "b", "c"] {
            std::fs::write(dir.join(f), f).unwrap();
        }
        run(&["add", "-A"]);
        run(&["commit", "-qm", "init"]);

        std::fs::write(dir.join("a"), "a2").unwrap();
        std::fs::write(dir.join("b"), "b2").unwrap();
        std::fs::create_dir_all(dir.join("new")).unwrap();
        std::fs::write(dir.join("new/x"), "x").unwrap();
        run(&["mv", "c", "d"]);
        stage(p, &files(&["a"])).unwrap();
        assert_eq!(codes(), ["M. a", ".M b", "R. d", "?? new/"]);

        std::fs::write(dir.join("a"), "a3").unwrap();
        discard(p, &files(&["a", "b", "new/"])).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("a")).unwrap(), "a2");
        assert_eq!(std::fs::read_to_string(dir.join("b")).unwrap(), "b");
        assert!(!dir.join("new").exists());

        unstage(p, &files(&["a", "d"])).unwrap();
        assert_eq!(codes(), [".M a", ".D c", "?? d"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stages_non_ascii_names() {
        let dir = std::env::temp_dir().join(format!("jugglr-utf8-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.to_str().unwrap();
        git_change(p, &["init", "-q"]).unwrap();
        std::fs::write(dir.join("räka.txt"), "x").unwrap();
        let name = vec!["räka.txt".to_string()];
        assert_eq!(entries(p, &name).len(), 1);
        stage(p, &name).unwrap();
        assert_eq!(entries(p, &name)[0].0, "A.");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stages_unstages_and_discards_some_lines() {
        let dir = std::env::temp_dir().join(format!("jugglr-lines-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_str().unwrap();
        let sh = |args: &[&str]| run(d, 30, "git", args).unwrap();
        sh(&["init", "-q", "-b", "main"]);
        sh(&["config", "user.name", "t"]);
        sh(&["config", "user.email", "t@t"]);
        let before: Vec<String> = (1..=20).map(|i| format!("l{i}")).collect();
        std::fs::write(dir.join("f"), before.join("\n") + "\n").unwrap();
        sh(&["add", "-A"]);
        sh(&["commit", "-q", "-m", "i"]);
        // Two hunks: l2 becomes x2 and y2 is added, l18 is removed.
        let mut after = before.clone();
        after[1] = "x2".into();
        after.insert(2, "y2".into());
        after.retain(|l| l != "l18");
        std::fs::write(dir.join("f"), after.join("\n") + "\n").unwrap();
        let index = || sh(&["show", ":f"]);
        let diff = |args: &[&str]| sh(&[&["diff", "--no-color"][..], args, &["--", "f"]].concat());

        // Only the removal of l18, the second hunk: the first hunk's +1 line must not shift it.
        apply(d, &partial_patch(&diff(&[]), &[18], &[], false).unwrap(), &["--cached"]).unwrap();
        assert!(!index().contains("l18") && index().contains("l2\n"));
        // Only the added y2: l2 stays, as unpicked removed lines turn into context.
        apply(d, &partial_patch(&diff(&[]), &[], &[3], false).unwrap(), &["--cached"]).unwrap();
        assert!(index().starts_with("l1\nl2\ny2\nl3\n"), "{}", index());

        // Unstage the removal of l18 again; y2 stays staged.
        apply(d, &partial_patch(&diff(&["--cached"]), &[18], &[], true).unwrap(), &["--cached", "-R"]).unwrap();
        assert!(index().contains("l18") && index().contains("y2"));

        // Discard x2 from the working tree: the removed l2 comes back, the rest stays.
        apply(d, &partial_patch(&diff(&[]), &[2], &[2], true).unwrap(), &["-R"]).unwrap();
        let file = std::fs::read_to_string(dir.join("f")).unwrap();
        assert!(file.starts_with("l1\nl2\ny2\nl3\n") && !file.contains("l18"), "{file}");

        assert!(partial_patch(&diff(&[]), &[99], &[], false).is_err(), "nothing picked");

        // Part of a new file is staged as a smaller new file.
        std::fs::write(dir.join("n"), "a\nb\nc").unwrap();
        // --no-index exits 1 when the files differ, so run() would take it as a failure.
        let new = Command::new("git").args(["-C", d, "diff", "--no-color", "--no-index", "--", "/dev/null", "n"]).output().unwrap();
        let new = String::from_utf8(new.stdout).unwrap();
        apply(d, &partial_patch(&new, &[], &[1, 3], false).unwrap(), &["--cached"]).unwrap();
        assert_eq!(sh(&["show", ":n"]), "a\nc");
        std::fs::remove_dir_all(dir).unwrap();
    }

}
