# The desktop app

The desktop app shows the web app in a window of its own, for the hub on another machine. It
works like Remote-SSH in VS Code: the app connects with ssh, copies jugglr to the host, starts
the server there and forwards a local port to it. The host needs ssh and the tools you already
work with there: tmux, Claude Code, git. You install nothing on it by hand.

The app runs on macOS. It also builds on Linux.

## Connect

The window lists the hosts in `~/.ssh/config`, and the ones you connected to before. Click
**Connect**, or write `user@host` under **Other host**. Each host opens in a window of its own;
**Open** brings it to the front.

The first connection takes a few seconds more: the app copies jugglr to `~/.jugglr/bin/` on the
host. After an update of the app, the next connection copies the new version and restarts the
server.

If Claude Code on the host has no jugglr hooks, the app asks to add them to
`~/.claude/settings.json` there. Without them, agents show no status.

When the connection drops, the window stays and the title says so. The app connects again,
first after a second, then up to every 30 seconds. Close the window to disconnect. Workspaces
and agents on the host keep running.

## What ssh must do

The app uses the `ssh` command with your `~/.ssh/config`, so `ProxyJump`, keys and agents work.
It cannot ask for a password or a passphrase, or confirm a new host key. So before the first
connection:

- Load your key in the agent. On macOS: `ssh-add --apple-use-keychain ~/.ssh/id_ed25519`.
- Run `ssh <host>` once in a terminal and accept the host key.

The server starts in a login shell on the host, so it finds the programs your terminal finds.
A program that only `~/.zshrc` or `~/.bashrc` adds to `PATH` is missing there. Add it to
`PATH` in `~/.zprofile` or `~/.profile` too.

## What the app keeps

- One local port per host from 7421 up, in `ports.json` in the app's config directory. The
  page keeps its theme, drafts and review findings per port, so the port must stay the same.
- ssh control sockets in `/tmp/jugglr-app-<uid>/`.

On the host: `~/.jugglr/bin/jugglr`, and the server's socket, token and log in
`~/.local/state/jugglr/`.

## Build

Install Rust with rustup, Node.js, zig and `cargo-zigbuild`, and the Tauri CLI
(`cargo install tauri-cli --version '^2'`). On Linux, also the WebKitGTK headers
(`libwebkit2gtk-4.1-dev` or `webkit2gtk4.1-devel`).

```sh
scripts/build-linux.sh            # the jugglr binaries the app copies to hosts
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

The test connects to this machine through `remote/tests/fake_ssh.py`, which plays ssh. It
needs python3, tar and tmux.
