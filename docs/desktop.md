# The desktop app

The desktop app shows the web app in a window of its own, for the hub on this machine or on
another one. For another machine it works like Remote-SSH in VS Code: the app connects with ssh,
copies jugglr to the host, starts the server there and forwards a local port to it. The host
needs ssh and the tools you already work with there: tmux, Claude Code, git. You install nothing
on it by hand. A host can run Linux or macOS.

The app runs on macOS. It also builds and runs on Linux.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/johe37/jugglr/master/scripts/install-macos.sh | sh
```

This puts `jugglr.app` from the [latest release](https://github.com/johe37/jugglr/releases/latest)
in `/Applications` and starts it. Run it again to update. For another version, name it at the
end: `sh -s 0.18.0`.

The releases have the app from 0.18.0 on. Until then, or for the newest test build, install
the pre-release `desktop-preview`:

```sh
curl -fsSL https://raw.githubusercontent.com/johe37/jugglr/master/scripts/install-macos.sh | sh -s desktop-preview
```

The app is not notarized. If you download the zip with a browser, macOS refuses to open it;
then run `xattr -dr com.apple.quarantine /Applications/jugglr.app` once.

## Connect

**This Mac** (**This computer** on Linux) is first in the window. It runs the hub on this
machine, without ssh: the app copies jugglr to `~/.jugglr/bin/` here and starts the server. This
machine needs tmux, Claude Code and git; on a Mac, install tmux with `brew install tmux`. Tick
**Open at start** to connect to it each time the app starts.

Below it, the window lists the hosts in `~/.ssh/config`, and the ones you connected to before. Click
**Connect**, or write `user@host` under **Other host**. Each host opens in a window of its own;
**Open** brings it to the front.

The first connection takes a few seconds more: the app copies jugglr to `~/.jugglr/bin/` on the
host. After an update of the app, the next connection copies the new version and restarts the
server.

If Claude Code on the host has no jugglr hooks, the app asks to add them to
`~/.claude/settings.json` there. Without them, agents show no status.

When the connection drops, or the server on this machine stops, the window stays and the title
says so. The app connects again,
first after a second, then up to every 30 seconds. Close the window to disconnect. Workspaces
and agents on the host keep running.

The host list hides when a host window opens. A click on the Dock icon brings back the host
window you used last. It shows the host list only when no host window is open; ⌘⇧H always
shows it.

## Restart or stop the server

The app starts a server on the host, and on this machine for **This Mac**. The server stays
when you close the window or quit the app. **Restart server** and **Stop server** are in the
host list, next to each connected host, and in the **jugglr** menu for the window in front.
Neither closes workspaces or agents. When a server runs on this machine without a window, the
host list says so under **This Mac** and shows **Stop server**.

`~/.jugglr/bin/jugglr server stop` does the same in a terminal. To close all workspaces and
agents too, run `~/.jugglr/bin/jugglr stop`.

## Keys

In the app, ⌘ shortcuts work everywhere: in the lists, in text boxes and in terminals. A
browser keeps most of them for itself; the app gives them to the page. ⌘/ shows them all.

| Key | Action |
|---|---|
| ⌘K, ⌘⇧P | Search and run anything |
| ⌘T / ⌘⇧C | New terminal / new Claude in the workspace |
| ⌘W | Close the window or diff; it asks first when something runs there. With no tab left, it asks to close the workspace |
| ⌘1–9 | Tab by number |
| ⌘⇧] / ⌘⇧[, ⌃⇥ / ⌃⇧⇥ | Next / previous tab |
| ⌘⌥⇧← / → | Move the tab left / right |
| ⌘N / ⌘⇧N | New agent with a task / new chat |
| ⌘O | Open a workspace |
| ⌘J | Next agent that needs you |
| ⌘P | Find a file |
| ⌘R | Write in the chat's reply box |
| ⌘⇧V | Chat or terminal for an agent |
| ⌘B / ⌘⌥B | Sidebar / side panel |
| ⌘⇧↵ | Focus mode |
| ⌘⇧A / ⌘⇧I / ⌘⇧L | Go to agents / insights / GitLab |
| ⌘+ / ⌘- / ⌘0 | Zoom in / zoom out / actual size |
| ⌘, / ⌘/ | Settings / keyboard shortcuts |

Zoom changes the whole window, as in VS Code, and every host window keeps the same level. The
terminal's own text size is in Settings; its commands (`terminal.fontBigger`,
`terminal.fontSmaller`, `terminal.fontReset`) have no keys unless you bind them.

The keys that edit text keep their meaning: ⌘A, ⌘C, ⌘V, ⌘X, ⌘Z, ⌘← and ⌘→ and ⌘⌫. The menu
bar has the rest: ⌘⇧H shows the hosts, ⌘⇧R reloads the page, ⌘⇧W closes the app window and
⌘Q quits.

When the Mac wakes from sleep, the app opens its ssh connection and the page's sockets again.
The reload button at the bottom of the icon rail reloads the page.

### Change them

Pick **jugglr → Keyboard Shortcuts…** (⌘⌥K). It opens `keybindings.json` in the app's config
directory. Bind a key to a command, or to `null` to remove a default:

```jsonc
{
  "cmd+w": null,                      // too easy to hit
  "cmd+alt+w": "window.close",
  "cmd+e": "agent.toggleView",
  "cmd+shift+t": "window.new.agent",
}
```

A key is `cmd`, `ctrl`, `alt` and `shift`, then one key: a letter, a digit, a sign such as `]`
or `=`, `left`, `enter`, `tab`, `space`, `escape`, `backspace` or `f1`–`f12`. A sign means
the key in that place on a US keyboard, so `cmd+shift+]` also works on layouts that type `]`
with Option. ⌘/ lists every command with its name. Saved changes apply at once, in every
host's window. A mistake in the file shows as an error in the page; the other keys still work.
The menu bar's keys come first: a key that the menu has never reaches the page.

## What ssh must do

The app uses the `ssh` command with your `~/.ssh/config`, so `ProxyJump`, keys and agents work.
It cannot ask for a password or a passphrase, or confirm a new host key. So before the first
connection:

- Load your key in the agent. On macOS: `ssh-add --apple-use-keychain ~/.ssh/id_ed25519`.
- Run `ssh <host>` once in a terminal and accept the host key.

The server starts in a login shell, on the host and on this machine, so it finds the programs
your terminal finds.
A program that only `~/.zshrc` or `~/.bashrc` adds to `PATH` is missing there. Add it to
`PATH` in `~/.zprofile` or `~/.profile` too.

## What the app keeps

- One local port per host from 7421 up, in `ports.json` in the app's config directory. The
  page keeps its theme, drafts and review findings per port, so the port must stay the same.
- Whether to open this machine at start, in `settings.json` in the app's config directory.
- ssh control sockets in `/tmp/jugglr-app-<uid>/`.

On the host, and on this machine when you use it: `~/.jugglr/bin/jugglr`, and the server's
socket, token and log in `~/.local/state/jugglr/`.

## Build

Install Rust with rustup, Node.js, zig and `cargo-zigbuild`, and the Tauri CLI
(`cargo install tauri-cli --version '^2'`). On Linux, also the WebKitGTK headers
(`libwebkit2gtk-4.1-dev` or `webkit2gtk4.1-devel`).

```sh
scripts/build-linux.sh            # the Linux jugglr binaries the app installs
scripts/build-macos.sh            # on a Mac: the macOS jugglr binary
cd desktop/app
cargo tauri dev                   # run it
cargo tauri build                 # jugglr.app and a .dmg in desktop/target/release/bundle/
```

For sharper icons, run `cargo tauri icon <1024px png>` in `desktop/app` before the build.

The connection is in `desktop/remote`, without Tauri. Its tests run on Linux without WebKit:

```sh
cargo build                       # in the repository root: the jugglr the test copies
cd desktop && cargo test
```

One test connects to this machine through `remote/tests/fake_ssh.py`, which plays ssh; another
runs the hub here without ssh. They need python3, tar and tmux.
