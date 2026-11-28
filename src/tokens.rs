//! Tokens spent in the plan usage windows, summed from the Claude Code transcripts.

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, Once};
use std::time::{Duration, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;

use crate::config::home;
use crate::state::now;

const WEEK: u64 = 7 * 24 * 3600;
const RESCAN: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

impl Tokens {
    fn add(&mut self, o: &Tokens) {
        self.input += o.input;
        self.output += o.output;
        self.cache_read += o.cache_read;
        self.cache_write += o.cache_write;
    }
}

#[derive(Default)]
struct Scan {
    /// Bytes read so far, by transcript file.
    offsets: HashMap<PathBuf, u64>,
    /// By message id: a reply with several content blocks is written once per block, all with the same usage.
    replies: HashMap<String, (u64, Tokens)>,
    done: bool,
}

static SCAN: LazyLock<Mutex<Scan>> = LazyLock::new(Default::default);
static START: Once = Once::new();

/// Tokens spent since `start`, or None while the first scan runs. The first call starts the scan.
pub fn since(start: u64) -> Option<Tokens> {
    START.call_once(|| {
        std::thread::spawn(|| loop {
            scan();
            std::thread::sleep(RESCAN);
        });
    });
    let s = SCAN.lock().unwrap();
    if !s.done {
        return None;
    }
    let mut sum = Tokens::default();
    for (_, t) in s.replies.values().filter(|(ts, _)| *ts >= start) {
        sum.add(t);
    }
    Some(sum)
}

fn scan() {
    let cutoff = now().saturating_sub(WEEK + 3600);
    let mut files = vec![];
    walk(&home().join(".claude/projects"), cutoff, &mut files);
    let offsets: HashMap<PathBuf, u64> = SCAN.lock().unwrap().offsets.clone();
    let mut found = vec![];
    let mut new_offsets = HashMap::new();
    for (path, len) in files {
        // A file that shrank was rewritten: read it again; the ids keep replies from counting twice.
        let from = offsets.get(&path).copied().filter(|&o| o <= len).unwrap_or(0);
        let read = if from < len { read_from(&path, from, &mut found) } else { 0 };
        new_offsets.insert(path, from + read);
    }
    let mut s = SCAN.lock().unwrap();
    s.offsets = new_offsets;
    for (id, ts, t) in found {
        s.replies.insert(id, (ts, t));
    }
    s.replies.retain(|_, (ts, _)| *ts >= cutoff);
    s.done = true;
}

fn walk(dir: &Path, cutoff: u64, out: &mut Vec<(PathBuf, u64)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let Ok(meta) = e.metadata() else { continue };
        let path = e.path();
        if meta.is_dir() {
            walk(&path, cutoff, out);
        } else if path.extension().is_some_and(|x| x == "jsonl") {
            let mtime = meta.modified().ok().and_then(|m| m.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            if mtime >= cutoff {
                out.push((path, meta.len()));
            }
        }
    }
}

/// Reads whole lines from `from` on and returns the bytes read; a line still being written waits for the next scan.
fn read_from(path: &Path, from: u64, out: &mut Vec<(String, u64, Tokens)>) -> u64 {
    let Ok(mut f) = std::fs::File::open(path) else { return 0 };
    let mut buf = vec![];
    if f.seek(SeekFrom::Start(from)).is_err() || f.read_to_end(&mut buf).is_err() {
        return 0;
    }
    let Some(end) = buf.iter().rposition(|&b| b == b'\n') else { return 0 };
    for line in buf[..end].split(|&b| b == b'\n') {
        let Ok(line) = std::str::from_utf8(line) else { continue };
        if line.contains("\"usage\"") {
            if let Some(r) = serde_json::from_str::<Value>(line).ok().as_ref().and_then(reply) {
                out.push(r);
            }
        }
    }
    end as u64 + 1
}

fn reply(r: &Value) -> Option<(String, u64, Tokens)> {
    if r["type"] != "assistant" {
        return None;
    }
    let m = &r["message"];
    // Errors and interrupts are written as replies from "<synthetic>".
    if m["model"].as_str().is_none_or(|m| m.starts_with('<')) {
        return None;
    }
    let u = &m["usage"];
    let n = |k: &str| u[k].as_u64().unwrap_or(0);
    let t = Tokens { input: n("input_tokens"), output: n("output_tokens"), cache_read: n("cache_read_input_tokens"), cache_write: n("cache_creation_input_tokens") };
    Some((m["id"].as_str()?.to_string(), timestamp(r["timestamp"].as_str()?)?, t))
}

/// Unix seconds from an RFC 3339 UTC time such as "2026-11-28T10:04:05.123Z".
fn timestamp(s: &str) -> Option<u64> {
    let num = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (h, mi, sec) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    // Days from civil, by Howard Hinnant.
    let y = if mo <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if mo > 2 { mo - 3 } else { mo + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    u64::try_from(days * 86400 + h * 3600 + mi * 60 + sec).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_timestamps() {
        assert_eq!(timestamp("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(timestamp("2026-11-28T10:04:05.123Z"), Some(1795860245));
        assert_eq!(timestamp("2024-02-29T12:00:00Z"), Some(1709208000));
        assert_eq!(timestamp("junk"), None);
    }

    #[test]
    fn reads_replies() {
        let r = json!({"type": "assistant", "timestamp": "1970-01-01T00:01:00Z", "message": {"id": "m1", "model": "claude-opus-5-5",
            "usage": {"input_tokens": 2, "output_tokens": 50, "cache_read_input_tokens": 70, "cache_creation_input_tokens": 3}}});
        assert_eq!(reply(&r), Some(("m1".into(), 60, Tokens { input: 2, output: 50, cache_read: 70, cache_write: 3 })));
        let synthetic = json!({"type": "assistant", "timestamp": "1970-01-01T00:01:00Z", "message": {"id": "m2", "model": "<synthetic>", "usage": {}}});
        assert_eq!(reply(&synthetic), None);
    }

    #[test]
    fn leaves_partial_lines() {
        let dir = std::env::temp_dir().join(format!("jugglr-tokens-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");
        let line = r#"{"type":"assistant","timestamp":"1970-01-01T00:01:00Z","message":{"id":"m1","model":"claude","usage":{"output_tokens":5}}}"#;
        std::fs::write(&path, format!("{line}\n{{\"type\":\"assis")).unwrap();
        let mut out = vec![];
        assert_eq!(read_from(&path, 0, &mut out), line.len() as u64 + 1);
        assert_eq!(out.len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
