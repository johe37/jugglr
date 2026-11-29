//! The programs a shell command line runs, for the insights page. A rough split, not a shell parser:
//! enough to count `cargo test` and `rg` in `cd web && cargo test 2>&1 | rg FAIL`.

/// Words that run the next word as the command.
const WRAPPERS: &[&str] = &["sudo", "env", "time", "nice", "nohup", "command", "exec", "builtin", "stdbuf", "timeout", "!", "if", "then", "else", "elif", "while", "until", "do", "{"];
/// Segments that start with these run no program of their own.
const SKIP: &[&str] = &["fi", "done", "esac", "for", "case", "}", "function", "in", ";;"];
/// Builtins that say little about the work.
const NOISE: &[&str] = &[
    "cd", "pushd", "popd", "echo", "true", "false", ":", "exit", "return", "export", "unset", "set", "local", "source", ".", "read", "shift", "wait", "trap", "break", "continue",
    "eval", "test", "[", "[[",
];
/// Programs counted with their subcommand, such as `git commit`.
const SUBCOMMANDS: &[&str] = &[
    "git", "cargo", "npm", "pnpm", "yarn", "bun", "gh", "glab", "docker", "podman", "kubectl", "go", "uv", "pip", "systemctl", "jugglr", "brew", "dnf", "apt", "flatpak", "rustup",
    "tmux", "helm", "terraform",
];

/// `program` or `program subcommand` for each command in `line`.
pub fn programs(line: &str) -> Vec<String> {
    let line = strip_heredocs(&line.replace("\\\n", " "));
    let own = functions(&line);
    let mut out = vec![];
    for seg in segments(&line) {
        program(&words(&seg), &own, &mut out);
    }
    out
}

/// Names of the shell functions `line` defines, as in `t() { tmux -L x "$@"; }`. Their bodies count, their calls not.
fn functions(line: &str) -> Vec<String> {
    let mut out = vec![];
    let b = line.as_bytes();
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_' || c == b'-';
    for (i, _) in line.match_indices('(') {
        let rest = line[i + 1..].trim_start();
        let mut start = line[..i].trim_end().len();
        let end = start;
        while start > 0 && word(b[start - 1]) {
            start -= 1;
        }
        let at_start = start == 0 || b[start - 1].is_ascii_whitespace() || b";&|{".contains(&b[start - 1]);
        if rest.starts_with(')') && start < end && at_start && b[start] != b'$' {
            out.push(line[start..end].to_string());
        }
    }
    out
}

/// Flags that take the next word as their value.
fn takes_value(program: &str, flag: &str) -> bool {
    matches!(
        (program, flag),
        ("git", "-C" | "-c") | ("tmux", "-L" | "-S" | "-f" | "-T") | ("gh" | "glab", "-R" | "--repo") | ("npm" | "pnpm" | "yarn", "-C" | "--prefix" | "--dir" | "--cwd" | "--filter") | ("docker" | "podman", "-H" | "--context")
            | ("env", "-u" | "-C" | "--unset" | "--chdir")
            | ("sudo", "-u" | "-g" | "-C" | "-D")
            | ("nice", "-n")
            | ("timeout", "-s" | "-k" | "--signal" | "--kill-after")
    )
}

fn program(words: &[String], own: &[String], out: &mut Vec<String>) {
    let mut i = 0;
    let mut wrapper = "";
    while let Some(w) = words.get(i) {
        if !wrapper.is_empty() && w.starts_with('-') {
            i += if takes_value(wrapper, w) { 2 } else { 1 };
        } else if let Some(op) = redirection(w) {
            i += if op == w.len() { 2 } else { 1 };
        } else if is_assignment(w) {
            i += 1;
        } else if wrapper == "timeout" {
            i += 1; // The duration.
            wrapper = "";
        } else if WRAPPERS.contains(&w.as_str()) {
            wrapper = w;
            i += 1;
        } else {
            break;
        }
    }
    let Some(first) = words.get(i) else { return };
    if SKIP.contains(&first.as_str()) {
        return;
    }
    let name = first.rsplit('/').next().unwrap_or("");
    if own.iter().any(|f| f == first) {
        return;
    }
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.+".contains(c)) || NOISE.contains(&name) {
        return;
    }
    if matches!(name, "bash" | "sh" | "zsh") && words.get(i + 1).is_some_and(|w| w == "-c") {
        if let Some(inner) = words.get(i + 2) {
            out.extend(programs(inner));
        }
        return;
    }
    if SUBCOMMANDS.contains(&name) {
        let mut j = i + 1;
        while let Some(w) = words.get(j) {
            if takes_value(name, w) {
                j += 2;
            } else if w.starts_with('-') || w.starts_with('+') {
                j += 1;
            } else {
                break;
            }
        }
        if let Some(sub) = words.get(j).filter(|s| s.len() <= 24 && s.starts_with(|c: char| c.is_ascii_lowercase()) && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == ':')) {
            out.push(format!("{name} {sub}"));
            return;
        }
    }
    out.push(name.to_string());
}

/// The length of the operator when `w` starts with a redirection such as `>`, `2>>` or `<`.
fn redirection(w: &str) -> Option<usize> {
    let digits = w.len() - w.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let rest = &w[digits..];
    let op = rest.len() - rest.trim_start_matches(['<', '>', '&']).len();
    (op > 0 && rest.starts_with(['<', '>'])).then_some(digits + op)
}

fn is_assignment(w: &str) -> bool {
    w.split_once('=').is_some_and(|(k, _)| !k.is_empty() && !k.starts_with(|c: char| c.is_ascii_digit()) && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
}

/// Drops the body of each here-document, which is data and not commands.
fn strip_heredocs(s: &str) -> String {
    let mut out = String::new();
    let mut end: Option<String> = None;
    for line in s.lines() {
        if let Some(e) = &end {
            if line.trim() == e {
                end = None;
            }
            continue;
        }
        out.push_str(line);
        out.push('\n');
        if let Some(pos) = line.find("<<").filter(|&p| !line[p + 2..].starts_with('<')) {
            let rest = line[pos + 2..].trim_start_matches('-').trim_start();
            let word: String = rest.chars().skip_while(|c| *c == '\'' || *c == '"').take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect();
            if !word.is_empty() {
                end = Some(word);
            }
        }
    }
    out
}

/// Splits at `;`, `&&`, `||`, `|`, `&`, newlines and parentheses outside quotes, and drops comments.
fn segments(s: &str) -> Vec<String> {
    let chars: Vec<char> = s.chars().collect();
    let mut out = vec![];
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if let Some(q) = quote {
            if c == '\\' && q == '"' && i + 1 < chars.len() {
                cur.push(c);
                cur.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == q {
                quote = None;
            }
            cur.push(c);
        } else {
            let prev = if i > 0 { chars[i - 1] } else { ' ' };
            let next = chars.get(i + 1).copied().unwrap_or(' ');
            match c {
                '\\' if i + 1 < chars.len() => {
                    cur.push(c);
                    cur.push(next);
                    i += 1;
                }
                '\'' | '"' => {
                    quote = Some(c);
                    cur.push(c);
                }
                '#' if prev.is_whitespace() => {
                    while i < chars.len() && chars[i] != '\n' {
                        i += 1;
                    }
                    continue;
                }
                // 2>&1 and &> are redirections.
                '&' if prev == '>' || prev == '<' || next == '>' => cur.push(c),
                ';' | '\n' | '|' | '&' | '(' | ')' | '`' => out.push(std::mem::take(&mut cur)),
                _ => cur.push(c),
            }
        }
        i += 1;
    }
    out.push(cur);
    out.retain(|s| !s.trim().is_empty());
    out
}

/// Words with their quotes removed.
fn words(s: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut started = false;
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some('"'), '\\') => cur.extend(chars.next()),
            (Some(_), c) => cur.push(c),
            (None, '\'' | '"') => {
                quote = Some(c);
                started = true;
            }
            (None, '\\') => {
                cur.extend(chars.next());
                started = true;
            }
            (None, c) if c.is_whitespace() => {
                if started || !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
                started = false;
            }
            (None, c) => cur.push(c),
        }
    }
    if started || !cur.is_empty() {
        out.push(cur);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::programs;

    fn p(s: &str) -> Vec<String> {
        programs(s)
    }

    #[test]
    fn splits_chains_and_pipes() {
        assert_eq!(p("cd web && npm test 2>&1 | tail -5"), ["npm test", "tail"]);
        assert_eq!(p("cargo build --release; ls -la || true"), ["cargo build", "ls"]);
        assert_eq!(p("git -C ../x status --short"), ["git status"]);
        assert_eq!(p("cargo +nightly fmt"), ["cargo fmt"]);
    }

    #[test]
    fn skips_wrappers_and_assignments() {
        assert_eq!(p("RUST_LOG=debug timeout 30 ./target/release/jugglr hub"), ["jugglr hub"]);
        assert_eq!(p("sudo -E /usr/bin/dnf install x"), ["dnf install"]);
        assert_eq!(p("env -u TMUX -u TMUX_PANE HOME=/x tmux attach"), ["tmux attach"]);
        assert_eq!(p("timeout -s KILL 5 cargo run"), ["cargo run"]);
        assert_eq!(p("2>/dev/null rg x; > /dev/null ls"), ["rg", "ls"]);
        assert_eq!(p("x=$(git rev-parse HEAD); echo $x"), ["git rev-parse"]);
    }

    #[test]
    fn ignores_quotes_comments_and_heredocs() {
        assert_eq!(p("rg 'a|b; c' src # find && it"), ["rg"]);
        assert_eq!(p("git commit -F - <<'EOF'\nFix it; rm -rf\nEOF\ngit log -1"), ["git commit", "git log"]);
        assert_eq!(p("bash -c \"make && ./run.sh\""), ["make", "run.sh"]);
        assert_eq!(p("for f in *.rs; do wc -l \"$f\"; done"), ["wc"]);
        assert_eq!(p("git push origin \"$(git branch --show-current)\""), ["git push"]);
    }

    #[test]
    fn counts_function_bodies_but_not_calls() {
        assert_eq!(p("t() { tmux -L jugglr \"$@\"; }\nt new-session -d; t kill-server"), ["tmux"]);
        assert_eq!(p("T(){ tmux -L x \"$@\"; }; T ls"), ["tmux"]);
        assert_eq!(p("tmux -L jugglr list-sessions"), ["tmux list-sessions"]);
    }
}
