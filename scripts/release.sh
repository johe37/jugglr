#!/usr/bin/env bash
# Bump the version in Cargo.toml, commit and tag with release notes by Claude. Push is left to the caller.
set -euo pipefail

usage() {
    echo "usage: $0 <version>   (e.g. 0.6.0)" >&2
    exit 1
}

[[ $# -eq 1 ]] || usage
version=$1
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage

cd "$(git rev-parse --show-toplevel)"

if [[ -n $(git status --porcelain) ]]; then
    echo "error: working tree is not clean" >&2
    exit 1
fi

branch=$(git branch --show-current)
if [[ $branch != master ]]; then
    echo "error: on branch '$branch', expected master" >&2
    exit 1
fi

if git rev-parse -q --verify "refs/tags/$version" >/dev/null; then
    echo "error: tag $version already exists" >&2
    exit 1
fi

previous=$(git describe --tags --abbrev=0 2>/dev/null || true)
# With no earlier tag, diff against the empty tree.
base=${previous:-$(git hash-object -t tree /dev/null)}
log=$(git log --no-merges --format='- %s%n%w(0,2,2)%b' ${previous:+"$previous.."}HEAD)
code=(-- . ':!Cargo.lock' ':!web/package-lock.json' ':!docs' ':!*.md' ':!*test*')
input=$(
    echo "# Files changed since ${previous:-the start}"
    git diff --stat=120 "$base" HEAD "${code[@]}"
    echo
    echo "# Diff"
    git diff "$base" HEAD "${code[@]}"
    echo
    echo "# Commit messages (hints only)"
    echo "$log"
)
prompt="Write release notes for jugglr $version. jugglr manages Claude Code sessions in \
tmux, with a TUI and a web hub. Stdin holds the code diff since the last release and the \
commit messages. Base the notes on the diff: describe how jugglr behaves differently for \
a user now. Use the commit messages only as hints to the intent; a change made and undone \
within the release is not a change. You may read files in the repository for context, \
such as key bindings or the view a change lives in.

Start with one or two sentences on what the release is about. Then group the changes \
under the plain-text headings New, Changed and Fixed (leave out empty ones), one short \
bullet each. Say where to find each change (view, tab, key). Put a bug fix under Fixed \
even when it came with a new feature. If a user must act after upgrading, for example \
reinstall hooks or edit config.toml, add a heading Upgrade with the steps. Skip internal \
changes such as refactors, tests and docs. No title, no Markdown headings. Output only \
the notes."
# No hooks, so this one-off session does not show up in the hub.
if ! notes=$(printf '%s\n' "$input" | claude -p --model opus --tools "Read,Grep,Glob" --strict-mcp-config --settings '{"disableAllHooks": true}' "$prompt") || [[ -z $notes ]]; then
    echo "warning: claude could not summarize the release; using the commit subjects" >&2
    notes=$(git log --no-merges --format='- %s' ${previous:+"$previous.."}HEAD)
fi

# Only the [package] version line sits at column 0; dependency versions are inline.
sed -i "0,/^version = \".*\"/s//version = \"$version\"/" Cargo.toml
cargo check --quiet

git add Cargo.toml Cargo.lock
git commit -m "Release $version"
git tag -a --cleanup=verbatim "$version" -m "$version" -m "$notes"

echo
echo "$notes"
echo
echo "Tagged $version with the notes above. Push with:"
echo "  git push origin master $version"
echo "The tag push creates the GitHub release with these notes."
