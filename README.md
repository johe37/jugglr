<p align="center"><img src="docs/jugglr.png" alt="jugglr" width="160"></p>

# jugglr

One place for your Claude Code sessions and the terminals around them.

## Why jugglr

An IDE gives each repo its own window with its own agent. jugglr turns that around: one hub
for every repo and every agent you run.

- **One place.** All workspaces in one list, sorted by who needs you. You do not hunt
  through windows to find the agent that waits.
- **Nothing lives in the UI.** Agents and terminals run in tmux. Close the hub, the browser
  or the SSH session, and the work goes on.
- **Many ways in.** The terminal hub, a tmux popup and the web app show the same agents
  at the same time.

## Features

- **Workspaces.** A workspace is a directory with its Claude sessions, shells and editors. The
  hub lists them, the ones that need you first, with each agent's status and what it does now.
- **Status from hooks.** Claude Code hooks report each agent's status at once: working, waiting
  for you, or done.
- **GitLab.** Your merge requests with their review threads, the reviews you are asked for, and
  your issues, each in its own section.
- **Keyboard and mouse.** Vim-style keys, and the mouse works too.
- **Web app.** `jugglr web` opens the hub in the browser: an inbox to answer agents, chats,
  live terminals, diffs and notifications.
- **Keeps running.** Close the terminal, run `jugglr` again, and everything is where you
  left it.
- **macOS app.** The web app in a window of its own, for a hub on the Mac itself or on another
  machine. It connects over ssh, like Remote-SSH in VS Code; the host needs nothing but ssh.

## Install

Requires Linux, tmux and Rust (cargo). Claude Code is optional: another CLI agent (codex, gemini,
aider, …) can be set as `agent` in the config, with less support, see
[configuration](docs/configuration.md#other-agents-than-claude-code). Without the agent in PATH,
jugglr hides the agent actions, and workspaces and terminals still work. The web app also needs Node.js (npm) to
build. `e` opens nvim, so install it if you want that key. The GitLab sections need [`glab`](https://gitlab.com/gitlab-org/cli), logged in with
`glab auth login`.

```sh
cargo install --path .
jugglr install-hooks
```

`install-hooks` shows what it changes in `~/.claude/settings.json` and asks first. Only Claude
sessions started after it report status.

To update, pull and run `cargo install --path .` again; the next `jugglr` restarts the hub
UI on the new binary.

### The macOS app

```sh
curl -fsSL https://raw.githubusercontent.com/johe37/jugglr/master/scripts/install-macos.sh | sh
```

This installs `jugglr.app` from the [latest release](https://github.com/johe37/jugglr/releases/latest)
in `/Applications` and starts it; run it again to update. Click **Connect** on **This Mac**, or
on a host from `~/.ssh/config`; the app copies jugglr to the host. See [the desktop app](docs/desktop.md).

## Get started

```sh
jugglr
```

Press `n` to open your first workspace, then `c` to start Claude in it.

| Key | Action |
|---|---|
| `j` / `k` | Move down / up |
| `Enter` | Go to the agent, terminal or workspace |
| `Alt+Q` | Back to the hub from any terminal |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous window in the workspace |
| `Alt+W` | Close the window |
| `n` | Open a workspace |
| `c` / `t` / `e` | New Claude / terminal / nvim in the workspace |
| `r` | Reply to the agent |
| `w` | Jump to the next agent waiting for you |
| `/` | Filter |
| `?` | Every key |
| `q` | Leave; everything keeps running |

## Read more

- [Using the hub](docs/usage.md): workspaces, agents, the panel, the picker, every key and the mouse
- [GitLab](docs/gitlab.md): merge requests, review threads, reviews and issues
- [Local pipelines](docs/ci.md): run a GitLab CI pipeline on your machine before you push
- [The web app](docs/web.md): the hub in the browser
- [The desktop app](docs/desktop.md): the web app in a window, for a hub here or on another machine over ssh
- [Configuration](docs/configuration.md): every setting, and which sections the list shows
- [How it works](docs/how-it-works.md): hooks, tmux, previews, restart and stop
- [Development](docs/development.md): tests, the demo and releases
