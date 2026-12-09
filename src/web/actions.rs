//! What the page can ask the hub to do. Each action runs on a blocking thread.

use serde::Deserialize;
use serde_json::Value;

use super::Hub;
use super::model::{issue_key, mr_key, mr_workspace};
use crate::config::{Section, shorten};
use crate::gitlab::Mr;
use crate::snapshot::Cmd;
use crate::snapshot::Agent;
use crate::state::Status;
use crate::tmux::{self, Fail};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    /// pending_tool is the tool call the page showed; the hub refuses when the agent asks about another one now.
    Approve {
        agent: String,
        #[serde(default)]
        pending_tool: Option<serde_json::Value>,
    },
    Deny {
        agent: String,
        #[serde(default)]
        pending_tool: Option<serde_json::Value>,
    },
    /// Pick options in each question of the agent's AskUserQuestion dialog, by their numbers from 1.
    Answer { agent: String, pending_tool: Option<serde_json::Value>, picks: Vec<Vec<u8>> },
    /// Answer Claude Code's dialog that asks if you trust the agent's folder. No trust exits Claude.
    Trust { agent: String, trust: bool },
    Reply { agent: String, text: String },
    /// Type text into the agent's input without sending it.
    Type { agent: String, text: String },
    Interrupt { agent: String },
    MarkDone { agent: String },
    Resume { agent: String },
    /// Resume an earlier session started in the workspace at path. Fork continues it as a new session.
    ResumeSession {
        path: String,
        session: String,
        #[serde(default)]
        fork: bool,
    },
    CloseAgent { agent: String },
    Adopt { agent: String },
    NewWindow { workspace: String, kind: String },
    /// Open file, relative to the workspace's repo root, in $EDITOR at line.
    OpenFile { workspace: String, file: String, line: Option<u32> },
    /// Write an instruction file of the workspace; old is the text the page loaded.
    SaveMemory { workspace: String, file: String, old: String, text: String },
    /// Write a new skill for the workspace's project, or for the user with scope "user".
    /// Without workspace, only your own skills for every project can be made.
    CreateSkill {
        #[serde(default)]
        workspace: Option<String>,
        scope: String,
        name: String,
        description: String,
        text: String,
    },
    /// Without workspace, the file must be one of your skills or a repo's own.
    SaveSkill {
        #[serde(default)]
        workspace: Option<String>,
        file: String,
        old: String,
        text: String,
    },
    /// Open an instruction file of the workspace in the editor.
    OpenMemory { workspace: String, file: String },
    SetAgent { command: String },
    /// A web app setting for every browser; no value removes it from config.toml.
    SetWebSetting {
        key: String,
        #[serde(default)]
        value: Option<Value>,
    },
    /// Save the review prompt variant name of this kind. Empty text removes it, or resets the default.
    SetPrompt { kind: String, name: String, text: String },
    /// Start an agent in path that reviews the commit, with the named commit review prompt or the default.
    NewAgent { path: String, prompt: Option<String> },
    /// Without kind, only finds the open workspace for path; with it, opens one with a window of that kind.
    OpenWorkspace { path: String, kind: Option<String> },
    CloseWorkspace { workspace: String },
    /// Save a scheduled task: a new one without id.
    ScheduleSave { schedule: super::schedule::Draft },
    /// Start a scheduled task's run now, saved or not.
    ScheduleRunNow { schedule: super::schedule::Draft },
    SchedulePause { id: String, paused: bool },
    ScheduleDelete { id: String },
    /// Take a run off the list, closing its window.
    ScheduleDismiss { run: String },
    /// Trust the folder of a run whose Claude asks about it.
    ScheduleTrust { run: String },
    /// Make branch from the workspace's branch in its own worktree, and open a workspace there with the agent.
    StartBranch { workspace: String, branch: String },
    /// Open the worktree that has branch, checking it out next to the workspace when none has it.
    OpenBranch { workspace: String, branch: String },
    /// Check out branch in the workspace's own checkout, making it when no branch has that name.
    SwitchBranch { workspace: String, branch: String },
    /// Put the workspace's branch on top of the branch it was started from, and move that branch to it.
    MergeBack { workspace: String },
    CloseWindow { window: String },
    /// Put window right before another window of its workspace, or last without one.
    MoveWindow { window: String, before: Option<String> },
    RenameWorkspace { workspace: String, name: String },
    Rescan,
    /// Check out a merge request and open a workspace for it, or find the one that has it.
    /// With kind, the workspace opens (if it is not open) with a window of that kind; without, only the code is checked out.
    Checkout { mr: String, kind: Option<String> },
    /// The local clone of a GitLab project.
    /// Check out a worktree for the issue with this key, cloning the project into the cache when missing.
    IssueCheckout { issue: String },
    ThreadReply { mr: String, thread: String, text: String, resolve: bool },
    /// Push the workspace's branch to a same-named branch. Without remote, to the upstream's remote or the only one.
    Push { workspace: String, remote: Option<String> },
    /// Fast-forward the workspace's branch to its upstream.
    Pull { workspace: String },
    /// Open a draft merge request for the workspace's branch.
    OpenMr { workspace: String },
    /// Commit the staged changes, or all of them when nothing is staged.
    /// Amend folds them into the last commit; an empty message then keeps its message.
    Commit {
        workspace: String,
        message: String,
        #[serde(default)]
        amend: bool,
    },
    /// Update the remote-tracking branches. Auto skips a repo fetched in the last few minutes.
    Fetch {
        workspace: String,
        #[serde(default)]
        auto: bool,
    },
    /// Take a commit off the checked-out branch; keep leaves its changes staged.
    DropCommit { workspace: String, sha: String, keep: bool },
    /// Take a commit off the checked-out branch and keep it as a stash.
    CommitToStash { workspace: String, sha: String },
    /// Stash the changes, or only those in files. what is tracked, all (with untracked files) or staged.
    Stash {
        workspace: String,
        #[serde(default)]
        message: String,
        what: StashWhat,
        #[serde(default)]
        files: Vec<String>,
    },
    /// Apply a stash, by its commit; pop also drops it.
    StashApply { workspace: String, sha: String, pop: bool },
    StashDrop { workspace: String, sha: String },
    /// Make a stash a commit again, with its message and author.
    StashCommit { workspace: String, sha: String },
    /// Run git status again now, instead of when the cached one is old.
    RefreshGit { workspace: String },
    Stage { workspace: String, files: Vec<String> },
    Unstage { workspace: String, files: Vec<String> },
    /// Throw away the unstaged changes of the files; untracked files are deleted.
    Discard { workspace: String, files: Vec<String> },
    /// Stage, unstage or discard some changed lines of one file, by the numbers its diff shows:
    /// old for removed lines, new for added lines.
    ChangeLines { workspace: String, file: String, op: LineOp, old: Vec<u32>, new: Vec<u32> },
    GitlabRefresh,
    GithubRefresh,
    /// Mark one To-Do done, or all of them without an id.
    TodoDone { id: Option<u64> },
    /// A comment on an MR, on a diff line with a GitLab position. A draft waits for FinishReview.
    MrNote { mr: String, body: String, position: Option<serde_json::Value>, draft: bool },
    DraftEdit { mr: String, id: u64, body: String },
    DraftDelete { mr: String, id: u64 },
    /// Publish your draft comments, with an optional summary, and approve when asked.
    /// head is the commit you reviewed: the next review can show what changed since.
    FinishReview { mr: String, summary: String, approve: bool, head: Option<String> },
    MrApprove { mr: String, approve: bool, head: Option<String> },
    RetryJob { mr: String, job: u64 },
    RetryPipeline { mr: String, pipeline: u64 },
    CancelPipeline { mr: String, pipeline: u64 },
    RunPipeline { mr: String },
    ReopenWorkspace { id: String },
    ForgetClosed { id: String },
    /// Start a local pipeline with glci in the workspace's repo.
    CiRun { workspace: String, options: crate::ci::RunOptions },
    /// Save the runner profile: variables and files that every local pipeline gets.
    CiRunner { variables: Vec<crate::ci::runner::Variable> },
    /// Stop a local pipeline, or one job of it.
    CiStop { workspace: String, pipeline: u64, job: Option<String> },
    /// Run the failed jobs of a local pipeline, or one job, again in a new pipeline.
    CiRetry { workspace: String, pipeline: u64, job: Option<String> },
    /// Delete the local pipelines of the workspace's repo, all but the newest `keep`.
    CiClean { workspace: String, keep: u32 },
    /// Delete one finished local pipeline.
    CiDelete { workspace: String, pipeline: u64 },
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum StashWhat {
    Tracked,
    All,
    Staged,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum LineOp {
    Stage,
    Unstage,
    Discard,
}

/// When each repo was last fetched, so an automatic fetch runs at most every few minutes.
static FETCHED: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>> = std::sync::LazyLock::new(Default::default);
const AUTO_FETCH_EVERY: std::time::Duration = std::time::Duration::from_secs(300);

#[derive(Default)]
pub struct Done {
    pub message: Option<String>,
    /// Where the result lives, so the page can go there.
    pub workspace: Option<String>,
    pub window: Option<String>,
    pub path: Option<String>,
    /// A local pipeline the action started.
    pub pipeline: Option<u64>,
}

fn said(message: impl Into<String>) -> Done {
    Done { message: Some(message.into()), ..Done::default() }
}

/// Outside the hub's tmux server, a switch is never done; the page shows the window instead.
fn res(r: tmux::Res) -> Result<(), String> {
    match r {
        Ok(()) | Err(Fail::Attach(_)) => Ok(()),
        Err(Fail::Error(e)) => Err(e),
    }
}

fn agent(hub: &Hub, key: &str) -> Result<Agent, String> {
    hub.snapshot().agents.iter().find(|a| a.key == key).cloned().ok_or_else(|| "This agent is gone".to_string())
}

/// Whether the agent's permission prompt is about the tool call seen: the {name, input} the snapshot sends, or only its name.
fn asks_for(a: &Agent, seen: &serde_json::Value) -> bool {
    let Some(now) = a.session.as_ref().and_then(|s| s.pending_tool.as_ref()) else { return false };
    match seen {
        serde_json::Value::String(name) => now["name"].as_str() == Some(name.as_str()),
        _ => now == seen,
    }
}

/// The keys that answer Claude Code's AskUserQuestion dialog. A number picks a single-select option and moves on;
/// in a multi-select it toggles one, and Down walks past the options and the Other row to the Next/Submit button.
/// Tab would switch questions instead. More than one question, or a multi-select, ends on a review whose focused
/// "Submit answers" takes Enter; an Enter with no review left lands in Claude's empty prompt, which ignores it.
fn answer_keys(questions: &[Value], picks: &[Vec<u8>]) -> Result<Vec<String>, String> {
    if questions.len() != picks.len() {
        return Err("The questions changed; answer them again".into());
    }
    let mut keys = Vec::new();
    for (q, p) in questions.iter().zip(picks) {
        let options = q["options"].as_array().map_or(0, Vec::len);
        if p.is_empty() || p.iter().any(|&n| n == 0 || n as usize > options.min(9)) {
            return Err("Pick an option for each question".into());
        }
        let multi = q["multiSelect"].as_bool().unwrap_or(false);
        if !multi && p.len() > 1 {
            return Err("That question takes one answer".into());
        }
        keys.extend(p.iter().map(|n| n.to_string()));
        if multi {
            // One more Down would move past the button to "Chat about this".
            keys.extend(std::iter::repeat_n("Down".to_string(), options + 1));
            keys.push("Enter".into());
        }
    }
    if questions.len() > 1 || keys.last().is_some_and(|k| k == "Enter") {
        keys.push("Enter".into());
    }
    Ok(keys)
}

fn is_digit(k: &str) -> bool {
    k.chars().all(|c| c.is_ascii_digit())
}

/// Milliseconds to wait before next. Claude Code takes keys within 700ms of a typed one as one burst and drops
/// a pick whose burst started before its question was drawn; moving with Down is never dropped.
fn key_gap(prev: &str, next: &str) -> u64 {
    match (is_digit(prev), next) {
        (true, "Down") => 150,
        (true, _) => 800,
        _ if prev == "Enter" => 400,
        _ => 150,
    }
}

fn target(a: &Agent) -> Result<(String, String), String> {
    a.target.clone().ok_or_else(|| "The hub does not know where this agent reads its input".to_string())
}

fn short_id(a: &Agent) -> Result<String, String> {
    let id = a.session_id().filter(|id| crate::hooks::valid_id(id)).ok_or("This agent has no session id")?;
    Ok(id[..8.min(id.len())].to_string())
}

fn is_chat_dir(path: &str) -> bool {
    tmux::canonical(path) == tmux::canonical(&crate::config::current().chat_dir)
}

/// The open workspace for path, if any. A chat never shares one with other chats.
fn open_for(hub: &Hub, path: &str) -> Option<String> {
    if is_chat_dir(path) {
        return None;
    }
    let real = tmux::canonical(path);
    hub.snapshot().workspaces.iter().find(|w| tmux::canonical(&w.path) == real).map(|w| w.name.clone())
}

/// The name a new workspace for path gets: a review checkout says so.
fn workspace_name(path: &str) -> String {
    let p = std::path::Path::new(path);
    let base = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if p.starts_with(crate::gitlab::reviews_dir()) { format!("review-{base}") } else { base }
}

/// A new workspace for path whose first window is kind, and that window's id.
pub(super) fn new_workspace(path: &str, kind: &str, command: Option<&str>) -> Result<(String, Option<String>), String> {
    let session = if is_chat_dir(path) {
        tmux::fresh_workspace(path, "chat", kind, command)?
    } else {
        tmux::ensure_workspace_with(path, &workspace_name(path), kind, command)?
    };
    let w = tmux::call(&["list-windows", "-t", &format!("={session}:"), "-F", "#{window_id}"])?.lines().next().map(String::from);
    Ok((session, w))
}

/// The window kind; `claude` is its old name, which a page loaded before an upgrade still sends.
fn check_kind(kind: &str) -> Result<String, String> {
    match kind {
        "agent" | "claude" => Ok("agent".into()),
        "shell" | "nvim" => Ok(kind.into()),
        _ => Err(format!("Unknown window kind {kind}")),
    }
}

/// A window in session: a pre-started one from the pool when there is one, which shows its prompt at once.
fn window(session: &str, path: &str, name: &str, command: Option<&str>) -> Result<String, String> {
    if let Some(spare) = tmux::spare_for(path, command) {
        let moved = tmux::call(&["move-window", "-d", "-s", &spare, "-t", &format!("={session}:")])
            .and_then(|_| tmux::call(&["rename-window", "-t", &spare, &tmux::literal(name)]));
        if moved.is_ok() {
            return Ok(spare);
        }
    }
    tmux::open_window(session, path, name, command)
}

/// The command that opens path at line in $EDITOR, nvim without one, and whether the editor
/// keeps the pane's title on the file it shows.
fn editor_at(path: &str, line: Option<u32>) -> (String, bool) {
    let editor = std::env::var("EDITOR").ok().filter(|e| !e.trim().is_empty()).unwrap_or_else(|| "nvim".into());
    let name = editor.split_whitespace().next().and_then(|p| p.rsplit('/').next()).unwrap_or("editor").to_string();
    let vim = matches!(name.as_str(), "nvim" | "vim" | "vi");
    let editor = if vim { format!("{editor} -c 'set title titlestring=%t'") } else { editor };
    let command = match (line, name.as_str()) {
        (None, _) => format!("{editor} {}", tmux::shell_quote(path)),
        (Some(n), "hx" | "helix") => format!("{editor} {}", tmux::shell_quote(&format!("{path}:{n}"))),
        (Some(n), "code" | "codium" | "cursor") => format!("{editor} -g {}", tmux::shell_quote(&format!("{path}:{n}"))),
        (Some(n), _) => format!("{editor} +{n} {}", tmux::shell_quote(path)),
    };
    (command, vim)
}

/// Type prompt into the agent in window and send it, once the agent is ready to read it.
fn send_when_ready(window: &str, prompt: &str) {
    let Ok(pane) = tmux::call(&["display-message", "-p", "-t", window, "#{pane_id}"]) else { return };
    let text = prompt.trim().to_string();
    std::thread::spawn(move || {
        if tmux::wait_for_agent(&pane) {
            let _ = tmux::send_text(&tmux::socket_path(), &pane, &text);
        }
    });
}

/// The MR with key, preferring a workspace's copy: it refreshes more often.
pub(super) fn find_mr(hub: &Hub, key: &str) -> Result<Mr, String> {
    let snap = hub.snapshot();
    let is = |m: &&Mr| mr_key(m) == key;
    snap.workspaces
        .iter()
        .filter_map(|w| w.mr.as_ref())
        .find(is)
        .or_else(|| snap.reviews.iter().chain(&snap.authored).chain(&snap.assigned).find(is))
        .cloned()
        .ok_or_else(|| "This merge request is gone".to_string())
}

/// key is what the page waits on: it hears the clone's progress.
fn clone_of(hub: &Hub, project: &str, url: &str, key: &str) -> Result<String, String> {
    let dirs = hub.snapshot().dirs.clone();
    crate::gitlab::ensure_clone_with(&dirs, project, url, &|pct| hub.progress(key, "clone", Some(pct)))
}

/// Fetch the MR again soon, also in the workspace that has it.
fn forget_mr(hub: &Hub, key: &str) {
    let path = hub.snapshot().workspaces.iter().find(|w| w.mr.as_ref().is_some_and(|wm| mr_key(wm) == key)).map(|w| w.path.clone());
    forget_gitlab(hub, path.as_deref());
}

fn forget_git(hub: &Hub, path: &str) {
    let _ = hub.cmd.lock().unwrap().send(Cmd::ForgetGit(path.to_string()));
}

fn forget_ci(hub: &Hub, root: &str) {
    let _ = hub.cmd.lock().unwrap().send(Cmd::ForgetCi(root.to_string()));
}

fn workspace_path(hub: &Hub, workspace: &str) -> Result<String, String> {
    hub.snapshot().workspaces.iter().find(|w| w.name == workspace).map(|w| w.path.clone()).ok_or_else(|| "This workspace is gone".into())
}

/// Run a git change on files, given relative to the repo root as git status lists them.
fn change_files(hub: &Hub, workspace: &str, files: &[String], f: fn(&str, &[String]) -> Result<(), String>) -> Result<Done, String> {
    let path = workspace_path(hub, workspace)?;
    if files.is_empty() {
        return Err("No files given".into());
    }
    if files.iter().any(|f| f.is_empty() || f.starts_with('/') || f.split('/').any(|s| s == "..")) {
        return Err("Bad file path".into());
    }
    let root = super::model::toplevel(&path).ok_or("Not a git repository")?;
    let r = f(&root, files);
    forget_git(hub, &path);
    r.map(|()| Done::default())
}

/// Run a git change on one commit, such as a stash, given by its full or short id.
fn git_sha(hub: &Hub, workspace: &str, sha: &str, f: impl FnOnce(&str, &str) -> Result<String, String>) -> Result<Done, String> {
    let path = workspace_path(hub, workspace)?;
    if !super::review::is_sha(sha) {
        return Err("Not a commit".into());
    }
    let r = f(&path, sha);
    forget_git(hub, &path);
    Ok(said(r?))
}

fn forget_gitlab(hub: &Hub, path: Option<&str>) {
    let cmd = hub.cmd.lock().unwrap();
    for s in [Section::GitlabReviews, Section::GitlabMergeRequests, Section::GitlabAssignedMergeRequests, Section::GitlabIssues, Section::GitlabTodos] {
        let _ = cmd.send(Cmd::ForgetInbox(s));
    }
    if let Some(p) = path {
        let _ = cmd.send(Cmd::ForgetMr(p.to_string()));
    }
}

pub fn run(hub: &Hub, action: Action) -> Result<Done, String> {
    match action {
        Action::Approve { agent: key, .. } | Action::Deny { agent: key, .. } | Action::Answer { agent: key, .. } if !agent(hub, &key)?.needs_permission() => {
            Err("This agent no longer asks for permission".into())
        }
        Action::Approve { agent: key, pending_tool: Some(seen) }
        | Action::Deny { agent: key, pending_tool: Some(seen) }
        | Action::Answer { agent: key, pending_tool: Some(seen), .. }
            if !asks_for(&agent(hub, &key)?, &seen) =>
        {
            Err("The agent asks for something else now".into())
        }
        Action::Approve { agent: key, .. } => {
            let a = agent(hub, &key)?;
            // Enter would pick the first option for you.
            if a.session.as_ref().and_then(|s| s.pending_tool.as_ref()).is_some_and(|t| t["name"] == "AskUserQuestion") {
                return Err("Claude asks a question; pick an answer instead".into());
            }
            let (sock, pane) = target(&a)?;
            // Enter takes the highlighted "Yes" in Claude Code's permission dialog.
            tmux::send_key(&sock, &pane, "Enter")?;
            Ok(said(format!("Approved → {}", a.title())))
        }
        Action::Deny { agent: key, .. } => {
            let a = agent(hub, &key)?;
            let (sock, pane) = target(&a)?;
            tmux::send_key(&sock, &pane, "Escape")?;
            Ok(said(format!("Denied → {}", a.title())))
        }
        Action::Answer { agent: key, picks, .. } => {
            let a = agent(hub, &key)?;
            let questions = a.session.as_ref().and_then(|s| s.pending_tool.as_ref()).map(|t| t["input"]["questions"].clone()).unwrap_or_default();
            let questions = questions.as_array().ok_or("The agent asks no questions now")?;
            let keys = answer_keys(questions, &picks)?;
            let (sock, pane) = target(&a)?;
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    std::thread::sleep(std::time::Duration::from_millis(key_gap(&keys[i - 1], k)));
                }
                if is_digit(k) {
                    tmux::type_text(&sock, &pane, k)?;
                } else {
                    tmux::send_key(&sock, &pane, k)?;
                }
            }
            Ok(said(format!("Answered → {}", a.title())))
        }
        Action::Trust { agent: key, trust } => {
            let a = agent(hub, &key)?;
            if !a.untrusted {
                return Err("This agent no longer asks about its folder".into());
            }
            let (sock, pane) = target(&a)?;
            if trust { tmux::accept_trust(&sock, &pane) } else { tmux::send_key(&sock, &pane, "Escape") }?;
            Ok(said(if trust { format!("Trusted {}", shorten(&a.path)) } else { format!("Closed Claude in {}", shorten(&a.path)) }))
        }
        Action::Reply { agent: key, text } => {
            let a = agent(hub, &key)?;
            if a.untrusted {
                return Err("Trust the folder first".into());
            }
            let (sock, pane) = target(&a)?;
            let text = text.trim();
            if text.is_empty() {
                return Err("Nothing to send".into());
            }
            // Text typed into the permission dialog would be lost: decline the tool first, then Claude reads the prompt.
            if a.needs_permission() {
                tmux::send_key(&sock, &pane, "Escape")?;
                std::thread::sleep(std::time::Duration::from_millis(400));
            }
            tmux::send_text(&sock, &pane, &text)?;
            Ok(said(format!("Sent → {}", a.title())))
        }
        Action::Type { agent: key, text } => {
            let a = agent(hub, &key)?;
            if a.untrusted {
                return Err("Trust the folder first".into());
            }
            let (sock, pane) = target(&a)?;
            let text = text.trim();
            if text.is_empty() {
                return Err("Nothing to type".into());
            }
            tmux::paste_text(&sock, &pane, &format!("{text} "))?;
            Ok(Done::default())
        }
        Action::Interrupt { agent: key } => {
            let a = agent(hub, &key)?;
            let (sock, pane) = target(&a)?;
            tmux::send_key(&sock, &pane, "Escape")?;
            // Claude Code runs no Stop hook when interrupted, so the session would stay working.
            if let Some(s) = a.session.as_ref().filter(|s| s.status == Status::Working) {
                s.mark_done().map_err(|e| e.to_string())?;
            }
            Ok(said(format!("Interrupted {}", a.title())))
        }
        Action::MarkDone { agent: key } => {
            let a = agent(hub, &key)?;
            match a.session.as_ref().filter(|s| s.status == Status::Waiting) {
                Some(s) => s.mark_done().map_err(|e| e.to_string())?,
                None => return Err("This agent is not waiting for you".into()),
            }
            Ok(said(format!("Marked done: {}", a.title())))
        }
        Action::Resume { agent: key } => {
            let a = agent(hub, &key)?;
            if a.status.alive() {
                return Err("This agent still runs".into());
            }
            let id = a.session_id().filter(|id| crate::hooks::valid_id(id)).ok_or("This agent has no session id")?;
            let command = format!("claude --resume {id}");
            let (session, w) = match open_for(hub, &a.path) {
                Some(session) => {
                    let w = tmux::open_window(&session, &a.path, "claude", Some(&command))?;
                    (session, Some(w))
                }
                None => new_workspace(&a.path, "claude", Some(&command))?,
            };
            Ok(Done { message: Some(format!("Resumed in {session}")), workspace: Some(session), window: w, path: None, pipeline: None })
        }
        Action::ResumeSession { path, session, fork } => {
            let p = crate::past::find(&path, &session).ok_or("This session is no longer there")?;
            if !fork && hub.snapshot().agents.iter().any(|a| a.session_id() == Some(p.id.as_str()) && a.status.alive()) {
                return Err("This session still runs".into());
            }
            let command = format!("claude --resume {}{}", p.id, if fork { " --fork-session" } else { "" });
            // Claude Code finds a session by the directory it started in.
            let (ws, w) = match open_for(hub, &path) {
                Some(ws) => {
                    let w = tmux::open_window(&ws, &p.cwd, "claude", Some(&command))?;
                    (ws, Some(w))
                }
                None => new_workspace(&p.cwd, "claude", Some(&command))?,
            };
            Ok(Done { message: Some(if fork { format!("Forked into a new session in {ws}. The old session stays as it was") } else { format!("Resumed in {ws}") }), workspace: Some(ws), window: w, path: None, pipeline: None })
        }
        Action::CloseAgent { agent: key } => {
            let a = agent(hub, &key)?;
            if a.background && a.status.alive() {
                let id = short_id(&a)?;
                let out = std::process::Command::new("claude").args(["stop", &id]).output().map_err(|e| format!("claude stop: {e}"))?;
                if !out.status.success() {
                    return Err(format!("claude stop: {}", String::from_utf8_lossy(&out.stderr).trim()));
                }
                return Ok(said(format!("Stopped {}", a.title())));
            }
            let w = a.window_id.as_ref().ok_or("This agent runs outside jugglr. Close it in its own terminal, or adopt it.")?;
            res(tmux::kill_window(w))?;
            Ok(said(format!("Closed {}", a.title())))
        }
        Action::Adopt { agent: key } => {
            let a = agent(hub, &key)?;
            if a.workspace.is_some() || !a.status.alive() {
                return Err("Only running agents outside jugglr can be adopted".into());
            }
            let (Some(pid), Some(id)) = (a.pid, a.session_id()) else {
                return Err("Can't find this agent's process. Adopting needs a recent Claude Code.".into());
            };
            res(tmux::adopt(pid, id, &a.path))?;
            Ok(said(format!("Adopted {} into {}", a.title(), shorten(&a.path))))
        }
        Action::NewWindow { workspace, kind } => {
            let ws = hub.snapshot().workspaces.iter().find(|w| w.name == workspace).cloned().ok_or("This workspace is gone")?;
            let kind = check_kind(&kind)?;
            let w = window(&ws.name, &ws.path, &crate::app::window_name(&kind), crate::app::window_command(&kind).as_deref())?;
            Ok(Done { message: None, workspace: Some(ws.name), window: Some(w), path: None, pipeline: None })
        }
        Action::OpenFile { workspace, file, line } => {
            let ws = hub.snapshot().workspaces.iter().find(|w| w.name == workspace).cloned().ok_or("This workspace is gone")?;
            let root = super::model::toplevel(&ws.path).unwrap_or_else(|| ws.path.clone());
            let full = std::path::Path::new(&root).join(&file);
            if file.starts_with('/') || file.split('/').any(|p| p == "..") || !full.is_file() {
                return Err(format!("Can't open {file}: it is not in the checkout. A later commit removed or moved it."));
            }
            let name = file.rsplit('/').next().unwrap_or(&file);
            let (command, titled) = editor_at(&full.to_string_lossy(), line);
            let w = tmux::open_window(&ws.name, &ws.path, name, Some(&command))?;
            if titled {
                tmux::name_after_title(&w);
            }
            Ok(Done { message: None, workspace: Some(ws.name), window: Some(w), path: None, pipeline: None })
        }
        Action::SaveMemory { workspace, file, old, text } => {
            let ws = hub.snapshot().workspaces.iter().find(|w| w.name == workspace).cloned().ok_or("This workspace is gone")?;
            super::memory::save(&ws.path, &file, &old, &text)?;
            Ok(said(format!("Saved {}", shorten(&file))))
        }
        Action::CreateSkill { workspace, scope, name, description, text } => {
            let dir = match workspace {
                Some(w) => workspace_path(hub, &w)?,
                None if scope == "user" => crate::config::home().display().to_string(),
                None => return Err("Make a project's skill from its workspace".into()),
            };
            let path = super::skills::create(&dir, &scope, name.trim(), &description, &text)?;
            Ok(said(format!("Made /{} in {}", name.trim(), shorten(&path.to_string_lossy()))))
        }
        Action::SaveSkill { workspace, file, old, text } => {
            let dir = workspace.map(|w| workspace_path(hub, &w)).transpose()?;
            let repos = super::known_repos(hub);
            super::skills::save(dir.as_deref(), &repos, &file, &old, &text)?;
            Ok(said(format!("Saved {}", shorten(&file))))
        }
        Action::OpenMemory { workspace, file } => {
            let ws = hub.snapshot().workspaces.iter().find(|w| w.name == workspace).cloned().ok_or("This workspace is gone")?;
            if !super::memory::listed(&ws.path, &file) {
                return Err(format!("{file} is not an instruction file here"));
            }
            let name = file.rsplit('/').next().unwrap_or(&file);
            let (command, titled) = editor_at(&file, None);
            let w = tmux::open_window(&ws.name, &ws.path, name, Some(&command))?;
            if titled {
                tmux::name_after_title(&w);
            }
            Ok(Done { message: None, workspace: Some(ws.name), window: Some(w), path: None, pipeline: None })
        }
        Action::NewAgent { path, prompt } => {
            let (command, name, label) = (crate::agent::command(), crate::agent::name(), crate::agent::label());
            crate::agent::require(Some(&command))?;
            let path = crate::config::expand(path.trim());
            std::fs::create_dir_all(&path).map_err(|e| format!("Could not create {}: {e}", shorten(&path)))?;
            let path = tmux::canonical(&path);
            let prompt = prompt.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
            // Claude takes the prompt as an argument; other agents get it typed in once they are ready.
            let claude = crate::agent::is_claude();
            let start = match &prompt {
                Some(p) if claude => format!("{command} {}", tmux::shell_quote(p)),
                _ => command.clone(),
            };
            let message = |session: &str| if prompt.is_some() { format!("Started an agent in {session}") } else { format!("Opened {label} in {session}") };
            let Some(session) = open_for(hub, &path) else {
                let (session, w) = new_workspace(&path, &name, Some(&start))?;
                if let (Some(p), Some(w), false) = (&prompt, &w, claude) {
                    send_when_ready(w, p);
                }
                return Ok(Done { message: Some(message(&session)), workspace: Some(session), window: w, path: Some(path), pipeline: None });
            };
            let w = match &prompt {
                // A pre-started Claude is ready to read input, so the prompt can be typed in at once.
                Some(p) => match tmux::spare_for(&path, Some(&command)) {
                    Some(spare) => {
                        tmux::call(&["move-window", "-d", "-s", &spare, "-t", &format!("={session}:")])?;
                        tmux::call(&["rename-window", "-t", &spare, &tmux::literal(&name)])?;
                        let pane = tmux::call(&["display-message", "-p", "-t", &spare, "#{pane_id}"])?;
                        tmux::send_text(&tmux::socket_path(), &pane, p.trim())?;
                        spare
                    }
                    None => {
                        let w = tmux::open_window(&session, &path, &name, Some(&start))?;
                        if !claude {
                            send_when_ready(&w, p);
                        }
                        w
                    }
                },
                None => window(&session, &path, &name, Some(&command))?,
            };
            Ok(Done { message: Some(message(&session)), workspace: Some(session), window: Some(w), path: None, pipeline: None })
        }
        Action::ScheduleSave { schedule } => Ok(said(super::schedule::save(schedule)?)),
        Action::ScheduleRunNow { schedule } => {
            let run = super::schedule::start(hub, &schedule, None)?;
            if let Some(e) = run.error {
                return Err(e);
            }
            Ok(said("Started the run"))
        }
        Action::SchedulePause { id, paused } => Ok(said(super::schedule::set_enabled(&id, !paused)?)),
        Action::ScheduleDelete { id } => Ok(said(super::schedule::delete(&id)?)),
        Action::ScheduleTrust { run } => Ok(said(super::schedule::trust(&run)?)),
        Action::ScheduleDismiss { run } => {
            let m = super::schedule::dismiss(hub, &run)?;
            Ok(Done { message: Some(m).filter(|m| !m.is_empty()), ..Done::default() })
        }
        Action::SetAgent { command } => {
            crate::agent::set(&command)?;
            Ok(said(format!("New agents start with {}", command.trim())))
        }
        Action::SetWebSetting { key, value } => {
            let value = match value {
                None | Some(Value::Null) => None,
                Some(Value::Bool(b)) => Some(toml::Value::Boolean(b)),
                Some(Value::Number(n)) => Some(toml::Value::Integer(n.as_i64().ok_or(format!("Bad value for {key}"))?)),
                Some(Value::String(s)) => Some(toml::Value::String(s)),
                Some(_) => return Err(format!("Bad value for {key}")),
            };
            crate::config::set_web(&key, value)?;
            Ok(Done::default())
        }
        Action::SetPrompt { kind, name, text } => {
            let kind = crate::prompts::Kind::from_id(&kind).ok_or(format!("Unknown prompt kind {kind}"))?;
            kind.set(&name, &text)?;
            let name = name.trim();
            Ok(said(match (text.trim().is_empty(), name == crate::prompts::DEFAULT) {
                (true, true) => format!("Reset the default {} prompt", kind.label().to_lowercase()),
                (true, false) => format!("Removed the prompt {name}"),
                _ => format!("Saved the prompt {name}"),
            }))
        }
        Action::OpenWorkspace { path, kind } => {
            let path = crate::config::expand(path.trim());
            if !std::path::Path::new(&path).is_dir() {
                return Err(format!("{} is not a directory", shorten(&path)));
            }
            let path = tmux::canonical(&path);
            let open = open_for(hub, &path);
            let Some(kind) = kind else {
                return Ok(Done { workspace: open, path: Some(path), ..Done::default() });
            };
            let kind = check_kind(&kind)?;
            let (name, command) = (crate::app::window_name(&kind), crate::app::window_command(&kind));
            if let Some(session) = open {
                let w = window(&session, &path, &name, command.as_deref())?;
                return Ok(Done { workspace: Some(session), window: Some(w), path: Some(path), ..Done::default() });
            }
            let (session, w) = new_workspace(&path, &name, command.as_deref())?;
            Ok(Done { message: Some(format!("Opened {session}")), workspace: Some(session), window: w, path: Some(path), pipeline: None })
        }
        Action::StartBranch { workspace, branch } => {
            let path = workspace_path(hub, &workspace)?;
            let (dir, base) = crate::git::start_branch(&path, branch.trim(), &crate::config::worktree_dir())?;
            let (name, command) = (crate::app::window_name("agent"), crate::app::window_command("agent"));
            let (session, w) = new_workspace(&dir, &name, command.as_deref())?;
            Ok(Done { message: Some(format!("Started {} from {base} in {}", branch.trim(), shorten(&dir))), workspace: Some(session), window: w, path: Some(dir), pipeline: None })
        }
        Action::OpenBranch { workspace, branch } => {
            let path = workspace_path(hub, &workspace)?;
            let dir = tmux::canonical(&crate::git::open_branch(&path, branch.trim(), &crate::config::worktree_dir())?);
            Ok(Done { workspace: open_for(hub, &dir), path: Some(dir), ..Done::default() })
        }
        Action::SwitchBranch { workspace, branch } => {
            let path = workspace_path(hub, &workspace)?;
            // A turn in progress would find its files changed under it.
            let busy = hub.snapshot().agents.iter().any(|a| a.workspace.as_deref() == Some(&workspace) && matches!(a.status, Status::Working | Status::Waiting));
            if busy {
                return Err(format!("An agent is busy in {workspace}. Switch when it is done."));
            }
            let r = crate::git::switch_branch(&path, branch.trim());
            forget_git(hub, &path);
            Ok(said(r?))
        }
        Action::MergeBack { workspace } => {
            let ws = hub.snapshot().workspaces.iter().find(|w| w.name == workspace).cloned().ok_or("This workspace is gone")?;
            let working = hub.snapshot().agents.iter().any(|a| a.workspace.as_deref() == Some(&ws.name) && a.status == Status::Working);
            if working {
                return Err(format!("An agent is working in {}. Merge when it is done.", ws.name));
            }
            let r = crate::git::merge_back(&ws.path);
            forget_git(hub, &ws.path);
            Ok(said(r?))
        }
        Action::CloseWorkspace { workspace } => {
            let ws = hub.snapshot().workspaces.iter().find(|w| w.name == workspace).cloned().ok_or("This workspace is gone")?;
            let p = std::path::Path::new(&ws.path);
            let closed = crate::closed::snapshot(&ws);
            if ws.git.as_ref().is_some_and(|g| g.base.is_some()) {
                // Removing first keeps the workspace open when git refuses because of uncommitted changes.
                // Not remembered as closed: its directory is gone, so it can not be reopened.
                let m = crate::git::remove_branch(&ws.path)?;
                res(tmux::kill_session(&ws.name))?;
                return Ok(said(m));
            }
            if p.starts_with(crate::gitlab::reviews_dir()) {
                res(tmux::kill_session(&ws.name))?;
                crate::gitlab::remove_checkout(&ws.path)?;
            } else if p.starts_with(crate::gitlab::branches_dir()) {
                // Removing first keeps the workspace open when git refuses because of uncommitted changes.
                crate::gitlab::remove_branch_checkout(&ws.path)?;
                res(tmux::kill_session(&ws.name))?;
            } else {
                res(tmux::kill_session(&ws.name))?;
            }
            // Only a workspace that did close is worth reopening.
            if let Err(e) = crate::closed::record(closed) {
                return Ok(said(format!("Closed {}, but could not remember it: {e}", ws.name)));
            }
            Ok(said(format!("Closed {}", ws.name)))
        }
        Action::CloseWindow { window } => {
            let known = hub.snapshot().workspaces.iter().any(|w| w.windows.iter().any(|win| win.window_id == window));
            if !known {
                return Err("This window is gone".into());
            }
            res(tmux::kill_window(&window))?;
            Ok(Done::default())
        }
        Action::MoveWindow { window, before } => {
            let session = hub
                .snapshot()
                .workspaces
                .iter()
                .find(|w| w.windows.iter().any(|win| win.window_id == window))
                .map(|w| w.name.clone())
                .ok_or("This window is gone")?;
            tmux::move_window(&session, &window, before.as_deref())?;
            Ok(Done::default())
        }
        Action::RenameWorkspace { workspace, name } => {
            let taken: Vec<String> = tmux::taken_names().into_iter().filter(|s| *s != workspace).collect();
            let name = tmux::unique_session_name(name.trim(), &taken);
            res(tmux::rename_session(&workspace, &name))?;
            Ok(Done { message: Some(format!("Renamed to {name}")), workspace: Some(name), window: None, path: None, pipeline: None })
        }
        Action::Rescan => {
            let _ = hub.cmd.lock().unwrap().send(Cmd::Rescan);
            Ok(said("Scanning for repos"))
        }
        Action::Checkout { mr: key, kind } => {
            let kind = kind.as_deref().map(check_kind).transpose()?;
            let m = find_mr(hub, &key)?;
            let (open, review) = {
                let snap = hub.snapshot();
                (mr_workspace(&m, &snap).map(|w| (w.name.clone(), w.path.clone())), snap.reviews.iter().any(|r| mr_key(r) == key))
            };
            if let Some((name, path)) = open {
                let w = match &kind {
                    Some(k) => Some(window(&name, &path, &crate::app::window_name(k), crate::app::window_command(k).as_deref())?),
                    None => None,
                };
                return Ok(Done { workspace: Some(name), window: w, path: Some(path), ..Done::default() });
            }
            let busy = format!("checkout:{key}");
            let repo = clone_of(hub, &m.project, &m.url, &busy)?;
            hub.progress(&busy, "checkout", None);
            let dir = if review { crate::gitlab::checkout(&repo, &m)? } else { crate::gitlab::checkout_branch(&repo, &m, &m.branch_dir())? };
            let Some(k) = kind else {
                return Ok(Done { message: Some(format!("Checked out !{}", m.iid)), path: Some(dir), ..Done::default() });
            };
            hub.progress(&busy, "start", None);
            let (session, w) = new_workspace(&dir, &crate::app::window_name(&k), crate::app::window_command(&k).as_deref())?;
            Ok(Done { message: Some(format!("Checked out !{} in {session}", m.iid)), workspace: Some(session), window: w, path: Some(dir), pipeline: None })
        }
        Action::IssueCheckout { issue: key } => {
            let issue = hub.snapshot().issues.iter().find(|i| issue_key(i) == key).cloned().ok_or("This issue is gone")?;
            let busy = format!("issue:{key}");
            let repo = clone_of(hub, &issue.project, &issue.url, &busy)?;
            hub.progress(&busy, "checkout", None);
            let dir = crate::gitlab::issue_worktree(&repo, &issue, &issue.dir())?;
            Ok(Done { path: Some(dir), ..Done::default() })
        }
        Action::ThreadReply { mr: key, thread, text, resolve } => {
            let m = find_mr(hub, &key)?;
            let th = m.threads.iter().find(|t| t.id == thread).ok_or("This thread is resolved or gone")?;
            let text = text.trim();
            if text.is_empty() && !resolve {
                return Err("Nothing to send".into());
            }
            let path = hub.snapshot().workspaces.iter().find(|w| w.mr.as_ref().is_some_and(|wm| mr_key(wm) == key)).map(|w| w.path.clone());
            let cwd = path.clone().unwrap_or_else(|| crate::config::home().display().to_string());
            if !text.is_empty() {
                crate::gitlab::reply(&cwd, &m, &thread, text)?;
            }
            if resolve {
                crate::gitlab::resolve(&cwd, &m, &thread)?;
            }
            forget_gitlab(hub, path.as_deref());
            let done = if resolve { format!("Resolved the thread at {} on !{}", th.place(), m.iid) } else { format!("Replied on !{} at {}", m.iid, th.place()) };
            Ok(said(done))
        }
        Action::Push { workspace, remote } => {
            let ws = hub.snapshot().workspaces.iter().find(|w| w.name == workspace).cloned().ok_or("This workspace is gone")?;
            let g = ws.git.as_ref().filter(|g| g.branch.is_some()).ok_or("This workspace is not on a git branch")?;
            let remote = match remote {
                Some(r) if g.remotes.contains(&r) => r,
                Some(r) => return Err(format!("{r} is not a remote of this repo")),
                None => g.push_remote().ok_or(if g.remotes.is_empty() { "This repo has no remote to push to" } else { "Choose a remote to push to" })?.to_string(),
            };
            let r = crate::git::push(&ws.path, &remote);
            forget_git(hub, &ws.path);
            forget_gitlab(hub, Some(&ws.path));
            Ok(said(r?))
        }
        Action::Pull { workspace } => {
            let path = workspace_path(hub, &workspace)?;
            let r = crate::git::pull(&path);
            forget_git(hub, &path);
            Ok(said(r?))
        }
        Action::OpenMr { workspace } => {
            let path = workspace_path(hub, &workspace)?;
            let r = crate::gitlab::open_draft(&path);
            forget_gitlab(hub, Some(&path));
            Ok(said(r?))
        }
        Action::Commit { workspace, message, amend } => {
            let path = workspace_path(hub, &workspace)?;
            if message.trim().is_empty() && !amend {
                return Err("Write a commit message".into());
            }
            let r = crate::git::commit(&path, message.trim(), amend);
            forget_git(hub, &path);
            Ok(said(r?))
        }
        Action::Fetch { workspace, auto } => {
            let path = workspace_path(hub, &workspace)?;
            let root = super::model::toplevel(&path).ok_or("Not a git repository")?;
            {
                let mut fetched = FETCHED.lock().unwrap();
                if auto && fetched.get(&root).is_some_and(|t| t.elapsed() < AUTO_FETCH_EVERY) {
                    return Ok(Done::default());
                }
                fetched.insert(root.clone(), std::time::Instant::now());
            }
            let r = crate::git::fetch(&root);
            forget_git(hub, &path);
            // Offline or no access: a fetch nobody asked for stays quiet.
            if auto {
                return Ok(Done::default());
            }
            Ok(said(r?))
        }
        Action::DropCommit { workspace, sha, keep } => git_sha(hub, &workspace, &sha, |p, s| crate::git::drop_commit(p, s, keep)),
        Action::CommitToStash { workspace, sha } => git_sha(hub, &workspace, &sha, crate::git::commit_to_stash),
        Action::StashApply { workspace, sha, pop } => git_sha(hub, &workspace, &sha, |p, s| crate::git::stash_apply(p, s, pop)),
        Action::StashDrop { workspace, sha } => git_sha(hub, &workspace, &sha, crate::git::stash_drop),
        Action::StashCommit { workspace, sha } => git_sha(hub, &workspace, &sha, crate::git::stash_commit),
        Action::Stash { workspace, message, what, files } => {
            let path = workspace_path(hub, &workspace)?;
            if files.iter().any(|f| f.is_empty() || f.starts_with('/') || f.split('/').any(|s| s == "..")) {
                return Err("Bad file path".into());
            }
            let what = match what {
                StashWhat::Tracked => crate::git::StashWhat::Tracked,
                StashWhat::All => crate::git::StashWhat::All,
                StashWhat::Staged => crate::git::StashWhat::Staged,
            };
            let root = super::model::toplevel(&path).ok_or("Not a git repository")?;
            let r = crate::git::stash_push(&root, message.trim(), what, &files);
            forget_git(hub, &path);
            Ok(said(r?))
        }
        Action::RefreshGit { workspace } => {
            forget_git(hub, &workspace_path(hub, &workspace)?);
            Ok(Done::default())
        }
        Action::Stage { workspace, files } => change_files(hub, &workspace, &files, crate::git::stage),
        Action::Unstage { workspace, files } => change_files(hub, &workspace, &files, crate::git::unstage),
        Action::Discard { workspace, files } => change_files(hub, &workspace, &files, crate::git::discard),
        Action::ChangeLines { workspace, file, op, old, new } => {
            let path = workspace_path(hub, &workspace)?;
            if file.is_empty() || file.starts_with('/') || file.split('/').any(|s| s == "..") {
                return Err("Bad file path".into());
            }
            let root = super::model::toplevel(&path).ok_or("Not a git repository")?;
            let side = if op == LineOp::Unstage { super::model::Side::Staged } else { super::model::Side::Unstaged };
            let diff = super::model::diff(&root, Some(&file), None, side);
            if diff.trim().is_empty() {
                return Err("The change is gone. Refresh the diff".into());
            }
            let r = crate::git::partial_patch(&diff, &old, &new, op != LineOp::Stage).and_then(|patch| {
                let args: &[&str] = match op {
                    LineOp::Stage => &["--cached"],
                    LineOp::Unstage => &["--cached", "-R"],
                    LineOp::Discard => &["-R"],
                };
                crate::git::apply(&root, &patch, args)
            });
            forget_git(hub, &path);
            r.map(|()| Done::default())
        }
        Action::ReopenWorkspace { id } => {
            let c = crate::closed::get(&id).ok_or("It is no longer in the list")?;
            let dir = if std::path::Path::new(&c.path).is_dir() {
                c.path.clone()
            } else {
                // A review or branch checkout is deleted on close: check the merge request out again.
                let m = c.mr.as_ref().ok_or_else(|| format!("{} is gone", shorten(&c.path)))?;
                match run(hub, Action::Checkout { mr: format!("{}!{}", m.project_id, m.iid), kind: None }) {
                    Ok(Done { path: Some(p), .. }) => p,
                    Ok(_) => return Err("The checkout gave no directory".into()),
                    Err(e) => return Err(format!("{} is gone, and checking out !{} again failed: {e}", shorten(&c.path), m.iid)),
                }
            };
            let session = crate::closed::reopen(&c, &dir)?;
            Ok(Done { message: Some(format!("Reopened {session}")), workspace: Some(session), ..Done::default() })
        }
        Action::ForgetClosed { id } => {
            crate::closed::forget(&id)?;
            Ok(Done::default())
        }
        Action::MrNote { mr: key, body, position, draft } => {
            let m = find_mr(hub, &key)?;
            let body = body.trim();
            if body.is_empty() {
                return Err("The comment is empty".into());
            }
            if position.as_ref().is_some_and(|p| !p.is_object()) {
                return Err("Bad position".into());
            }
            crate::gitlab::add_note(&m, body, position.as_ref(), draft)?;
            if draft {
                return Ok(said("Added to your review"));
            }
            forget_gitlab(hub, None);
            Ok(said(format!("Commented on !{}", m.iid)))
        }
        Action::DraftEdit { mr: key, id, body } => {
            let m = find_mr(hub, &key)?;
            if body.trim().is_empty() {
                return Err("The comment is empty".into());
            }
            crate::gitlab::edit_draft(&m, id, body.trim())?;
            Ok(Done::default())
        }
        Action::DraftDelete { mr: key, id } => {
            crate::gitlab::delete_draft(&find_mr(hub, &key)?, id)?;
            Ok(said("Deleted the draft comment"))
        }
        Action::FinishReview { mr: key, summary, approve, head } => {
            let m = find_mr(hub, &key)?;
            if !summary.trim().is_empty() {
                crate::gitlab::add_note(&m, summary.trim(), None, true)?;
            }
            if !crate::gitlab::drafts(&m)?.is_empty() {
                crate::gitlab::publish_drafts(&m)?;
            }
            if approve && !m.approved {
                crate::gitlab::approve(&m, true)?;
            }
            if let Some(h) = head.as_deref().filter(|h| super::review::is_sha(h)) {
                super::review::mark_reviewed(&key, h);
            }
            forget_gitlab(hub, None);
            Ok(said(if approve { format!("Published your review and approved !{}", m.iid) } else { format!("Published your review on !{}", m.iid) }))
        }
        Action::MrApprove { mr: key, approve, head } => {
            let m = find_mr(hub, &key)?;
            crate::gitlab::approve(&m, approve)?;
            if let Some(h) = head.as_deref().filter(|h| approve && super::review::is_sha(h)) {
                super::review::mark_reviewed(&key, h);
            }
            forget_gitlab(hub, None);
            Ok(said(if approve { format!("Approved !{}", m.iid) } else { format!("Revoked your approval of !{}", m.iid) }))
        }
        Action::RetryJob { mr: key, job } => {
            let m = find_mr(hub, &key)?;
            let j = super::review::job_of(&m, &key, job).ok_or("The job is not in this merge request's pipelines")?;
            crate::gitlab::retry_job(&j.url, j.id)?;
            forget_mr(hub, &key);
            Ok(said(format!("Retrying {}", j.name)))
        }
        Action::RetryPipeline { mr: key, pipeline } => {
            let p = super::review::pipeline_of(&find_mr(hub, &key)?, &key, pipeline)?;
            crate::gitlab::retry_pipeline(&p)?;
            forget_mr(hub, &key);
            Ok(said(format!("Retrying the failed jobs of pipeline #{}", p.id)))
        }
        Action::CancelPipeline { mr: key, pipeline } => {
            let p = super::review::pipeline_of(&find_mr(hub, &key)?, &key, pipeline)?;
            crate::gitlab::cancel_pipeline(&p)?;
            forget_mr(hub, &key);
            Ok(said(format!("Canceled pipeline #{}", p.id)))
        }
        Action::RunPipeline { mr: key } => {
            let m = find_mr(hub, &key)?;
            crate::gitlab::run_pipeline(&m)?;
            forget_mr(hub, &key);
            Ok(said(format!("Started a pipeline for !{}", m.iid)))
        }
        Action::CiRun { workspace, options } => {
            let root = super::ci::root_of(hub, &workspace)?;
            let id = crate::ci::run(&root, &options)?;
            forget_ci(hub, &root);
            Ok(Done { message: Some(format!("Started local pipeline #{id}")), workspace: Some(workspace), pipeline: Some(id), ..Default::default() })
        }
        Action::CiRunner { variables } => {
            crate::ci::runner::save(crate::ci::runner::Profile { variables })?;
            Ok(said("Saved the runner profile"))
        }
        Action::CiStop { workspace, pipeline, job } => {
            let root = super::ci::root_of(hub, &workspace)?;
            let said_ = crate::ci::stop(&root, pipeline, job.as_deref())?;
            forget_ci(hub, &root);
            Ok(said(said_))
        }
        Action::CiRetry { workspace, pipeline, job } => {
            let root = super::ci::root_of(hub, &workspace)?;
            let id = crate::ci::retry(&root, pipeline, job.as_deref())?;
            forget_ci(hub, &root);
            let message = match id {
                Some(id) => format!("Retrying in local pipeline #{id}"),
                None => format!("Retrying pipeline #{pipeline}"),
            };
            Ok(Done { message: Some(message), workspace: Some(workspace), pipeline: id, ..Default::default() })
        }
        Action::CiClean { workspace, keep } => {
            let root = super::ci::root_of(hub, &workspace)?;
            crate::ci::clean(&root, keep)?;
            forget_ci(hub, &root);
            Ok(said(if keep == 0 { "Deleted the local pipelines".into() } else { format!("Deleted all but the latest {keep} local pipelines") }))
        }
        Action::CiDelete { workspace, pipeline } => {
            let root = super::ci::root_of(hub, &workspace)?;
            crate::ci::delete(&root, pipeline)?;
            forget_ci(hub, &root);
            Ok(said(format!("Deleted local pipeline #{pipeline}")))
        }
        Action::GitlabRefresh => {
            let paths: Vec<String> = hub.snapshot().workspaces.iter().filter(|w| w.mr.is_some()).map(|w| w.path.clone()).collect();
            forget_gitlab(hub, None);
            for p in paths {
                let _ = hub.cmd.lock().unwrap().send(Cmd::ForgetMr(p));
            }
            Ok(said("Refreshing GitLab"))
        }
        Action::GithubRefresh => {
            crate::github::refresh();
            Ok(said("Refreshing GitHub"))
        }
        Action::TodoDone { id } => {
            crate::gitlab::todo_done(id)?;
            let _ = hub.cmd.lock().unwrap().send(Cmd::ForgetInbox(Section::GitlabTodos));
            Ok(said(if id.is_some() { "Marked done" } else { "Marked all done" }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keys_that_answer_the_question_dialog() {
        let one = json!({"options": [{"label": "A"}, {"label": "B"}, {"label": "C"}]});
        let many = json!({"multiSelect": true, "options": [{"label": "A"}, {"label": "B"}]});
        assert_eq!(answer_keys(&[one.clone()], &[vec![2]]).unwrap(), ["2"]);
        assert_eq!(answer_keys(&[one.clone(), one.clone()], &[vec![1], vec![3]]).unwrap(), ["1", "3", "Enter"]);
        assert_eq!(answer_keys(&[many.clone()], &[vec![1, 2]]).unwrap(), ["1", "2", "Down", "Down", "Down", "Enter", "Enter"]);
        assert!(answer_keys(&[one.clone()], &[vec![1, 2]]).is_err());
        assert!(answer_keys(&[one.clone()], &[vec![4]]).is_err());
        assert!(answer_keys(&[one, many], &[vec![1]]).is_err());
    }
}
