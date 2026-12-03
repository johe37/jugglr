# Configuration

Every key in `~/.config/jugglr/config.toml`, and how the list sections are chosen.

```toml
agent = "claude"             # the command that starts an agent: claude, codex, gemini, aider, …
roots = ["~/repos"]          # where to look for git repos (any depth)
mouse = true
refresh_seconds = 2
stale_minutes = 60
prewarm = true               # keep a started shell ready per workspace
prewarm_claude = true        # keep started Claudes ready for the last selected workspaces (Claude only)
hub_key = "M-q"              # tmux key that brings you back to the hub from any terminal
theme = "dark-modern"        # dark-modern, light, catppuccin, gruvbox, tokyo-night, oxocarbon
web_theme = "jugglr"         # the web app: jugglr (follows the system), jugglr-light, jugglr-dark,
                             # dark-modern, light-modern, catppuccin, gruvbox, tokyo-night, oxocarbon
chat_dir = "~/chats"         # where C starts the agent for chats that belong to no repo
worktree_dir = "~/worktrees/{repo}/{branch}"  # where b puts a new branch's worktree
# The sections to show, in this order.
sections = ["workspaces", "gitlab-reviews", "gitlab-merge-requests",
            "gitlab-assigned-merge-requests", "gitlab-issues", "other-sessions", "closed-sessions"]
```

All keys are optional. The default for `roots` is `~/repos`. A section's title is its name
without `gitlab-`, in capitals: `gitlab-issues` is **ISSUES**. The hub fetches only the GitLab
sections in the list; leave them all out and it does not call `glab` for them. An unknown name is
skipped, and the hub shows a warning when it starts.

In `worktree_dir`, `{repo}` is the name of the repo's main checkout, also when you start the
branch from a worktree, and `{branch}` is the branch with `/` as `-`. Keep it outside `roots`, so
worktrees do not show up as repos of their own. Worktrees made before a change stay where they are.

The hub reads the file when it starts. Run `jugglr restart` after a change.

## The web app's settings

The `[web]` table holds the web app's settings for every browser. Settings in the web app writes
it when "Save changes for" is set to **Every browser**, and a picked theme goes to `web_theme`.
The web app uses a change at once, also one you make by hand.

```toml
[web]
tabs_mode = "both"           # windows in a workspace: both, tabs or tree
agent_view = "terminal"      # open agents in: terminal, chat or last
term_font_size = 13          # 11, 12, 13, 14, 15, 16 or 18
accent_color = "#e07b53"     # leave it out for the theme's own accent
key_labels = "words"         # shortcut keys as words (Cmd, Shift) or symbols (⌘, ⇧)
sidebar_hidden = ""          # sidebar items to hide: insights, gitlab, shortcuts
sidebar_nav = "list"         # Agents, Insights and GitLab as a list or icons
panel_tabs_hidden = ""       # side panel tabs to hide: agents, files, git, ci
panel_tab_labels = "auto"    # side panel tab text: auto, labels or icons
show_five_hour = true        # limit meters in the sidebar
show_weekly = true
show_tokens = true
notify_waiting = true        # browser notifications
notify_finished = true
notify_sound = true
notify_in_focus = false
```

With **This browser**, a change stays in the browser and wins over the file. Settings marks such
a value "This browser only"; click **Use config.toml** to drop it. The web app shows a warning for
an unknown key or a bad value, and uses the default for it.

## Other agents than Claude Code

`agent` is the command that `c`, `C`, new agents, reviews and issues start. Change it with `A` in
the hub or under Settings → Agent in the web app. Both save it in this file, and the hub and the
web app use the new value at once, without a restart. The command can have arguments, like
`codex --full-auto`.

Claude Code is the only agent with full support. The others:

- show as working while their screen changes, and idle when it is still, as they send no hooks;
- show their screen in the side panel instead of a chat, and `i` types into it;
- get a prompt typed in once their screen is still, instead of as an argument;
- are not pre-started (`prewarm_claude`), resumed or adopted.

The hub finds an agent's window by the command it started with, or by the program that runs in
it, so a renamed window still counts. It knows `claude`, `codex`, `gemini`, `aider` and
`opencode`, and the program set as `agent`. Agent windows have a ◆ in the tmux status bar. If the
program is not in `PATH`, the hub hides the agent actions and says why.

## Review prompts

A review of a merge request or a commit starts the agent with a review prompt. Each kind has a
built-in `default` prompt. jugglr also writes the prompts `tldr`, `security` and `thorough` as files,
once each; edit or remove them like your own. A removed one does not come back. Add your own under Settings → Review prompts in the web app, or as
Markdown files:

```
~/.config/jugglr/prompts/review-merge-request/<name>.md
~/.config/jugglr/prompts/review-commit/<name>.md
```

A file named `default.md` replaces the built-in prompt. Remove it to get the built-in one back.
Names have letters, digits, spaces, `-` and `_`. When a kind has more than one prompt, the web app
asks which one to start the review with. The hub's `c` key uses `default`.

These placeholders are filled in:

- merge request: `{iid}`, `{project}`, `{title}`, `{author}`
- commit: `{sha}`, `{short}`, `{title}`, `{author}`

For a merge request, jugglr always adds the request for findings as JSON after your prompt, so the
web app can show them in the diff. Changes apply at once, without a restart.
