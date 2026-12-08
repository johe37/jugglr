export type Status = "waiting" | "working" | "polling" | "idle" | "unknown" | "ended" | "stale";

export interface Git {
  branch: string | null;
  commit: string | null;
  dirty: number;
  ahead: number;
  behind: number;
  /** Like origin/main; a new branch tracks the branch it was made from until its first push. */
  upstream: string | null;
  /** A remote has a branch of this name, upstream or not. */
  on_remote: boolean;
  /** The branch this one was started from in jugglr, and where merge_back puts it. */
  base: string | null;
  /** Commits that base lacks, and commits on base since this branch was made. */
  base_ahead: number;
  base_behind: number;
  remotes: string[];
  /** The remote to push to without asking: the upstream's, else the only one. */
  push_remote: string | null;
  added: number;
  removed: number;
  files: GitFile[];
  /** The repo's stashes, newest first; every worktree of the repo shares them. */
  stashes: Stash[];
}

export interface Stash {
  key: string;
  sha: string;
  short: string;
  /** The branch it was made on; null when git's line names none. */
  branch: string | null;
  message: string;
  /** A commit moved to the stash: it can become that commit again. */
  from_commit: boolean;
  created: number;
}

export interface GitFile {
  key: string;
  /** XY status code, or ?? */
  code: string;
  path: string;
}

export interface Note {
  id: number;
  author: string;
  body: string;
}

export interface Thread {
  key: string;
  id: string;
  place: string;
  path: string | null;
  line: number | null;
  /** The line is a removed one, in the old file. */
  old_line: boolean;
  notes: Note[];
  prompt: string;
}

export interface Job {
  key: number;
  id: number;
  name: string;
  stage: string;
  status: string;
  duration: number | null;
  url: string;
}

/** A local pipeline that glci ran; statuses are in GitLab's words. */
export interface CiPipeline {
  id: number;
  status: string;
  ref: string | null;
  sha: string | null;
  started: number | null;
  duration: number | null;
  stages: string[];
  job_count: number | null;
  /** branch=main, merge_request, tag=v1, env=prod or a preset name. */
  context: string | null;
  mr_source: string | null;
  mr_target: string | null;
  preset: string | null;
  simulate: boolean;
  parent: number | null;
  parent_job: string | null;
  failure: string | null;
  errors: string[] | null;
  running_jobs: number | null;
}

export interface CiJob extends Job {
  started: number | null;
  exit_code: number | null;
  image: string | null;
  needs: string[] | null;
  when: string | null;
  allow_failure: boolean;
  retry: number | null;
  child: number | null;
}

export interface CiOptions {
  context?: string | null;
  mr_source?: string | null;
  mr_target?: string | null;
  preset?: string | null;
  env?: [string, string][];
  /** File variables: a key and the file's content. */
  files?: [string, string][];
  inputs?: [string, string][];
  stage?: string | null;
  jobs?: string[];
  committed?: boolean;
  manual_all?: boolean;
  simulate?: boolean;
}

/** A variable or file of the runner profile, which every local pipeline gets. */
export interface RunnerVariable {
  key: string;
  value: string;
  file: boolean;
  /** A file only: where the jobs see it. Empty puts it in /jugglr-files. */
  path?: string;
}

export interface PipelineRun {
  id: number;
  status: string;
  sha: string;
  /** The title of its commit. */
  title: string;
  user: string;
  created: number;
  duration: number | null;
  url: string;
  stages: { name: string; status: string }[];
}

export interface Mr {
  key: string;
  project_id: number;
  iid: number;
  title: string;
  url: string;
  state: string;
  pipeline: string | null;
  pipeline_url: string | null;
  merge_status: string | null;
  draft: boolean;
  author: string;
  project: string;
  branch: string;
  updated: number;
  description: string;
  approved: boolean;
  approved_by: string[];
  threads: Thread[];
  jobs: Job[];
  review_prompt: string;
  workspace: string | null;
}

export interface FileChange {
  old_path: string;
  new_path: string;
  /** Hunks only; empty for a binary file. */
  diff: string;
  new_file: boolean;
  deleted: boolean;
  renamed: boolean;
  too_large: boolean;
}

export interface Commit {
  sha: string;
  short: string;
  title: string;
  message: string;
  author: string;
  created: number;
  /** Absent in a merge request's commits. */
  parents?: string[];
  /** [head | local | remote | tag, name]: the branches and tags that point at it. */
  refs?: [string, string][];
  /** On a branch with an upstream: the upstream lacks it. */
  unpushed?: boolean;
  /** The default branch lacks it. */
  own?: boolean;
}

export interface MrChanges {
  version?: { base: string; start: string; head: string };
  commits?: Commit[];
  files: FileChange[];
  /** The head you last reviewed, when it is not the head now. */
  reviewed?: string | null;
}

export interface DraftNote {
  id: number;
  body: string;
  path: string | null;
  line: number | null;
  old_line: boolean;
}

export interface Issue {
  key: string;
  iid: number;
  title: string;
  url: string;
  project: string;
  labels: string[];
  milestone: string | null;
  author: string;
  updated: number;
  description: string;
  prompt: string;
}

export interface Todo {
  key: string;
  id: number;
  /** mentioned, directly_addressed, review_requested, assigned, build_failed, ... */
  action: string;
  target_type: string;
  /** The key of the MR or issue it is about. */
  target: string | null;
  iid: number | null;
  project: string;
  title: string;
  url: string;
  author: string;
  body: string;
  created: number;
}

export type WindowKind = "agent" | "shell" | "editor" | "process";

export interface Win {
  key: string;
  id: string;
  index: number;
  name: string;
  pane: string;
  command: string;
  kind: WindowKind;
  /** The command that runs in a shell now, if any. */
  running: string | null;
  agent: string | null;
}

export interface Workspace {
  key: string;
  name: string;
  path: string;
  short_path: string;
  /** The workspace where this worktree branch's base is checked out. */
  parent: string | null;
  git: Git | null;
  mr: Mr | null;
  /** Set when the repo has a .gitlab-ci.yml to run locally with glci. */
  ci: { root: string; latest: { id: number; status: string } | null } | null;
  /** The code host of the push remote; repo is owner/name on GitHub. */
  forge: { kind: "github" | "gitlab"; repo: string | null } | null;
  /** The branch's pull request, while the GitHub plugin is on. */
  pr: GithubPr | null;
  /** Ports that processes running in the workspace listen on. */
  servers: DevServer[];
  windows: Win[];
  /** Spent in the workspace's checkout since the hour it opened; null while the hub reads the transcripts the first time. */
  tokens: Tokens | null;
}

export interface PendingTool {
  name: string;
  input: Record<string, unknown>;
}

export interface Agent {
  key: string;
  id: string | null;
  title: string;
  name: string;
  status: Status;
  workspace: string | null;
  window: string | null;
  path: string;
  short_path: string;
  branch: string | null;
  dirty: number;
  timestamp: number;
  message: string | null;
  notification: string | null;
  permission_mode: string | null;
  pending_tool: PendingTool | null;
  needs_permission: boolean;
  /** Claude waits in its dialog that asks if you trust the folder; no hook runs until you answer. */
  needs_trust: boolean;
  tool: string | null;
  prompt: string | null;
  reply: string | null;
  model: string | null;
  turns: number;
  cost: number | null;
  context: number | null;
  context_limit: number | null;
  background: boolean;
  reachable: boolean;
  adoptable: boolean;
  activity: number;
}

/** When a schedule runs, in the hub machine's local time. day 0 is Sunday. */
export type When =
  | { kind: "daily"; time: string }
  | { kind: "weekdays"; time: string }
  | { kind: "weekly"; day: number; time: string }
  | { kind: "once"; date: string; time: string }
  | { kind: "cron"; cron: string };

export type Permission = "accept_edits" | "ask";

export interface ScheduleDraft {
  id?: string;
  prompt: string;
  when: When;
  permission: Permission;
  model: string;
  tools: string;
}

export interface Schedule extends Required<ScheduleDraft> {
  /** The folder every run starts in. */
  dir: string;
  short_dir: string;
  enabled: boolean;
  /** Null when paused, or a one-off that ran. */
  next: number | null;
  last: number | null;
}

export interface ScheduleRun {
  id: string;
  schedule: string | null;
  prompt: string;
  started: number;
  /** The slot it was due at, when jugglr was not running then. */
  late_for: number | null;
  dir: string | null;
  /** Its agent's window is open, in a hidden tmux session. */
  open: boolean;
  /** The agent's key, once the hub sees it. */
  agent: string | null;
  /** Claude asks whether it may trust the folder; before that, the hub sees no agent. */
  needs_trust: boolean;
  error: string | null;
}

export interface ClosedWorkspace {
  key: string;
  id: string;
  name: string;
  path: string;
  short_path: string;
  closed_at: number;
  windows: { kind: "agent" | "editor" | "shell"; name: string; resume: boolean }[];
}

/** An earlier Claude session in a workspace, from Claude Code's transcripts. */
export interface PastSession {
  id: string;
  cwd: string;
  short_cwd: string;
  title: string | null;
  first_prompt: string | null;
  last_prompt: string | null;
  branch: string | null;
  model: string | null;
  turns: number;
  started: string | null;
  modified: number;
  size: number;
  /** The live agent, when the session still runs. */
  agent: string | null;
}

export interface Tokens {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export interface UsageWindow {
  used: number;
  resets_at: number;
  /** Summed from the transcripts; null while the hub reads them the first time. */
  tokens: Tokens | null;
}

export interface DevServer {
  port: number;
  pid: number;
  name: string;
  /** Listens on loopback only, so only a browser on the hub's machine reaches it. */
  local: boolean;
}

export interface GithubCheck {
  name: string;
  /** In GitLab's words: success, failed, running, pending, skipped, canceled. */
  status: string;
  url: string | null;
}

export interface GithubPr {
  number: number;
  title: string;
  url: string;
  state: string;
  draft: boolean;
  author: string;
  /** APPROVED, CHANGES_REQUESTED or REVIEW_REQUIRED. */
  review: string | null;
  mergeable: string | null;
  comments: number;
  /** All checks as one status. */
  status: string | null;
  checks: GithubCheck[];
}

/** A pull request or issue from a search on GitHub. */
export interface GithubItem {
  key: string;
  number: number;
  title: string;
  url: string;
  repo: string;
  author: string;
  draft: boolean;
  updated: string;
  labels: string[];
}

export interface PluginState {
  on: boolean;
  tool: string;
  /** False until the hub has looked for the tool. */
  checked: boolean;
  found: boolean;
  version: string | null;
}

export interface State {
  workspaces: Workspace[];
  agents: Agent[];
  /** Agent key → its transcript's last change; the page copies it into each agent's activity. */
  activity: Record<string, number>;
  /** Workspace name → its tokens; the page copies it into each workspace's tokens. */
  ws_tokens: Record<string, Tokens | null>;
  usage: { five_hour: UsageWindow | null; seven_day: UsageWindow | null } | null;
  /** The agent new windows start: Claude Code or another CLI, from config.toml. */
  agent: { command: string; name: string; label: string; claude: boolean; installed: boolean; known: string[] };
  gitlab: {
    enabled: boolean;
    loading: boolean;
    errors: [string, string][];
    reviews: Mr[];
    authored: Mr[];
    assigned: Mr[];
    issues: Issue[];
    todos: Todo[];
  };
  /** Plugin id → whether it is on in config.toml, and the state of the tool it needs. */
  /** Every dev server of the user, with the workspace it runs in. */
  servers: (DevServer & { dir: string; workspace: string | null })[];
  /** Desktop app client → host port → the local port it forwards that to. */
  forwards: Record<string, Record<string, number>>;
  hostname: string;
  plugins: Record<string, PluginState>;
  /** Set while the GitHub plugin is on. */
  github: { loading: boolean; errors: [string, string][]; reviews: GithubItem[]; authored: GithubItem[]; issues: GithubItem[] } | null;
  closed: ClosedWorkspace[];
  /** folder holds every schedule's own folder; the agents may reach the repos under roots, not under untrusted_roots. */
  schedules: { folder: string; roots: string[]; untrusted_roots: string[]; schedules: Schedule[]; runs: ScheduleRun[] };
  chat_dir: string;
  /** The theme from config.toml, used when this browser has not picked one. */
  web_theme: string;
  /** The [web] table of config.toml: settings for every browser. */
  web: Record<string, unknown>;
  home: string;
  warnings: string[];
  version: string;
  commit: string;
}

export type ConversationItem =
  | { kind: "user"; text: string; ts: string }
  | { kind: "assistant"; text: string; ts: string }
  | {
      kind: "tool";
      id: string;
      name: string;
      summary: string | null;
      input: Record<string, unknown>;
      result?: { text: string; error: boolean; patch?: string };
      ts: string;
    };

export type LineOp = "stage" | "unstage" | "discard";

export type Action =
  | { type: "approve"; agent: string; pending_tool?: PendingTool | null }
  | { type: "trust"; agent: string; trust: boolean }
  | { type: "deny"; agent: string; pending_tool?: PendingTool | null }
  | { type: "save_memory"; workspace: string; file: string; old: string; text: string }
  | { type: "create_skill"; workspace?: string; scope: "project" | "user"; name: string; description: string; text: string }
  | { type: "save_skill"; workspace?: string; file: string; old: string; text: string }
  | { type: "open_memory"; workspace: string; file: string }
  | { type: "answer"; agent: string; pending_tool: PendingTool; picks: number[][] }
  | { type: "reply"; agent: string; text: string }
  | { type: "type"; agent: string; text: string }
  | { type: "interrupt"; agent: string }
  | { type: "mark_done"; agent: string }
  | { type: "resume"; agent: string }
  | { type: "resume_session"; path: string; session: string; fork?: boolean }
  | { type: "close_agent"; agent: string }
  | { type: "adopt"; agent: string }
  | { type: "new_window"; workspace: string; kind: "agent" | "shell" | "nvim" }
  | { type: "open_file"; workspace: string; file: string; line?: number }
  | { type: "set_agent"; command: string }
  | { type: "set_web_setting"; key: string; value: unknown }
  | { type: "set_prompt"; kind: PromptKind; name: string; text: string }
  | { type: "new_agent"; path: string; prompt?: string }
  | { type: "schedule_save"; schedule: ScheduleDraft }
  | { type: "schedule_run_now"; schedule: ScheduleDraft }
  | { type: "schedule_pause"; id: string; paused: boolean }
  | { type: "schedule_delete"; id: string }
  | { type: "schedule_dismiss"; run: string }
  | { type: "schedule_trust"; run: string }
  | { type: "open_workspace"; path: string; kind?: "agent" | "shell" | "nvim" }
  | { type: "close_workspace"; workspace: string }
  | { type: "start_branch"; workspace: string; branch: string }
  | { type: "open_branch"; workspace: string; branch: string }
  | { type: "switch_branch"; workspace: string; branch: string }
  | { type: "merge_back"; workspace: string }
  | { type: "close_window"; window: string }
  | { type: "move_window"; window: string; before: string | null }
  | { type: "rename_workspace"; workspace: string; name: string }
  | { type: "rescan" }
  | { type: "checkout"; mr: string; kind?: "agent" | "shell" | "nvim" }
  | { type: "issue_checkout"; issue: string }
  | { type: "thread_reply"; mr: string; thread: string; text: string; resolve: boolean }
  | { type: "push"; workspace: string; remote?: string }
  | { type: "pull"; workspace: string }
  | { type: "open_mr"; workspace: string }
  | { type: "commit"; workspace: string; message: string; amend?: boolean }
  | { type: "fetch"; workspace: string; auto?: boolean }
  | { type: "drop_commit"; workspace: string; sha: string; keep: boolean }
  | { type: "commit_to_stash"; workspace: string; sha: string }
  | { type: "stash"; workspace: string; message: string; what: "tracked" | "all" | "staged"; files: string[] }
  | { type: "stash_apply"; workspace: string; sha: string; pop: boolean }
  | { type: "stash_drop"; workspace: string; sha: string }
  | { type: "stash_commit"; workspace: string; sha: string }
  | { type: "refresh_git"; workspace: string }
  | { type: "stage"; workspace: string; files: string[] }
  | { type: "unstage"; workspace: string; files: string[] }
  | { type: "discard"; workspace: string; files: string[] }
  | { type: "change_lines"; workspace: string; file: string; op: LineOp; old: number[]; new: number[] }
  | { type: "gitlab_refresh" }
  | { type: "github_refresh" }
  | { type: "todo_done"; id?: number }
  | { type: "mr_note"; mr: string; body: string; position?: Record<string, unknown>; draft: boolean }
  | { type: "draft_edit"; mr: string; id: number; body: string }
  | { type: "draft_delete"; mr: string; id: number }
  | { type: "finish_review"; mr: string; summary: string; approve: boolean; head?: string }
  | { type: "mr_approve"; mr: string; approve: boolean; head?: string }
  | { type: "retry_job"; mr: string; job: number }
  | { type: "retry_pipeline"; mr: string; pipeline: number }
  | { type: "cancel_pipeline"; mr: string; pipeline: number }
  | { type: "run_pipeline"; mr: string }
  | { type: "ci_run"; workspace: string; options: CiOptions }
  | { type: "ci_runner"; variables: RunnerVariable[] }
  | { type: "ci_stop"; workspace: string; pipeline: number; job?: string | null }
  | { type: "ci_retry"; workspace: string; pipeline: number; job?: string | null }
  | { type: "ci_clean"; workspace: string; keep: number }
  | { type: "ci_delete"; workspace: string; pipeline: number }
  | { type: "reopen_workspace"; id: string }
  | { type: "forget_closed"; id: string };

export interface ActionResult {
  ok: boolean;
  message?: string | null;
  error?: string;
  workspace?: string | null;
  window?: string | null;
  path?: string | null;
  /** The local pipeline the action started. */
  pipeline?: number | null;
}

export async function post(action: Action): Promise<ActionResult> {
  try {
    const r = await fetch("/api/action", {
      method: "POST",
      headers: { "content-type": "application/json", "x-jugglr": "1" },
      body: JSON.stringify(action),
    });
    if (r.status === 401) return { ok: false, error: "The page lost its key. Open the link from the terminal again." };
    return (await r.json()) as ActionResult;
  } catch (e) {
    return { ok: false, error: `jugglr does not answer: ${(e as Error).message}` };
  }
}

export async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) {
    const text = await r.text();
    let error: string | undefined;
    try {
      error = (JSON.parse(text) as { error?: string }).error;
    } catch {}
    throw new Error(error ?? `${r.status} ${text}`);
  }
  return (await r.json()) as T;
}

export function wsURL(path: string): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}${path}`;
}

/** Local and remote branches, newest first; a local one names the worktree that has it checked out. */
export interface Branches {
  current: string | null;
  branches: [kind: "local" | "remote", name: string, ref: string, worktree: string | null][];
}

export type PromptKind = "merge-request" | "commit";

export interface ReviewPrompts {
  kind: PromptKind;
  label: string;
  default: string;
  placeholders: string[];
  dir: string;
  /** The default first. */
  variants: { name: string; text: string; custom: boolean }[];
}
