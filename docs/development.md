# Development

## Tests

`cargo test` runs the tests. `npm run check` in `web/` type-checks the web app. A GitHub workflow runs them on every push to master and on pull
requests.

## Demo

`scripts/demo.sh` starts a hub with made-up workspaces, agents, merge requests and local
pipelines, to try a change by hand. It runs on its own tmux server with its own HOME, so your
real hub is not touched. Run it outside tmux and it attaches at once. `scripts/demo.sh stop` removes it.

## Release

`scripts/release.sh 0.6.0` sets the version in `Cargo.toml`, commits and tags. Claude writes
release notes from the commits since the last tag and the tag keeps them.
Then push with `git push origin master 0.6.0`. The push of the tag starts a GitHub workflow
that creates the GitHub release with these notes. Other jobs build static Linux binaries for
x86_64 and aarch64 with `scripts/build-linux.sh`, and the macOS app with them inside
(`jugglr-macos.zip`), and attach them to the release. The macOS app copies the Linux binaries
to remote hosts.

To try the app before a release, run the Desktop preview workflow by hand, on any branch:
`gh workflow run desktop-preview.yml --ref <branch>`. It puts the same builds in the
pre-release `desktop-preview`. Run it before a release, too: a failed macOS build then shows
before the tag.

To build them by hand, install rustup, npm, zig and `cargo-zigbuild`, then run
`scripts/build-linux.sh`. The files go to `target/dist/`.
