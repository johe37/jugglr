//! Plan usage (the 5-hour and weekly limits), passed on by the Claude Code status line.

use std::io::Read;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::config::state_dir;
use crate::state::now;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Window {
    /// Percent of the limit used, 0 to 100.
    pub used: f64,
    /// Unix seconds.
    pub resets_at: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Usage {
    pub five_hour: Option<Window>,
    pub seven_day: Option<Window>,
}

fn path() -> std::path::PathBuf {
    state_dir().join("usage.json")
}

fn history_path() -> std::path::PathBuf {
    state_dir().join("usage-history.log")
}

/// One "<time> <5-hour %> <weekly %>" line, when the numbers changed; "-" for a window not known.
fn history_line(time: u64, old: Option<&Usage>, new: &Usage) -> Option<String> {
    let pct = |w: Option<Window>| w.map_or("-".to_string(), |w| format!("{:.0}", w.used));
    let line = |u: &Usage| format!("{} {}", pct(u.five_hour), pct(u.seven_day));
    let now = line(new);
    (old.map(line).as_ref() != Some(&now)).then(|| format!("{time} {now}\n"))
}

/// The limits over time since `from`, as (time, 5-hour %, weekly %).
pub fn history(from: u64) -> Vec<(u64, Option<f64>, Option<f64>)> {
    let text = std::fs::read_to_string(history_path()).unwrap_or_default();
    text.lines()
        .filter_map(|l| {
            let mut it = l.split(' ');
            let t: u64 = it.next()?.parse().ok()?;
            Some((t, it.next()?.parse().ok(), it.next()?.parse().ok()))
        })
        .filter(|(t, ..)| *t >= from)
        .collect()
}

fn window(v: &Value) -> Option<Window> {
    Some(Window { used: v["used_percentage"].as_f64()?, resets_at: v["resets_at"].as_u64()? })
}

/// Only claude.ai subscribers get `rate_limits`, and only after the session's first response.
fn parse(input: &Value) -> Option<Usage> {
    let r = &input["rate_limits"];
    let u = Usage { five_hour: window(&r["five_hour"]), seven_day: window(&r["seven_day"]) };
    (u.five_hour.is_some() || u.seven_day.is_some()).then_some(u)
}

/// Windows that have reset no longer say anything.
pub fn load() -> Option<Usage> {
    let mut u: Usage = serde_json::from_str(&std::fs::read_to_string(path()).ok()?).ok()?;
    let t = now();
    u.five_hour = u.five_hour.filter(|w| w.resets_at > t);
    u.seven_day = u.seven_day.filter(|w| w.resets_at > t);
    (u.five_hour.is_some() || u.seven_day.is_some()).then_some(u)
}

pub fn short(u: &Usage) -> String {
    [("5h", u.five_hour), ("7d", u.seven_day)]
        .iter()
        .filter_map(|(label, w)| w.map(|w| format!("{label} {:.0}%", w.used)))
        .collect::<Vec<_>>()
        .join(" · ")
}

/// Status line command: store the limits for the hub and show them in Claude Code too.
pub fn statusline() {
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let Some(u) = serde_json::from_str::<Value>(&input).ok().as_ref().and_then(parse) else { return };
    let dir = state_dir();
    let _ = std::fs::create_dir_all(&dir);
    let old: Option<Usage> = std::fs::read_to_string(path()).ok().and_then(|t| serde_json::from_str(&t).ok());
    if let Some(line) = history_line(now(), old.as_ref(), &u) {
        // An append of one short line is atomic, so sessions writing at once do not mix lines.
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(history_path()) {
            let _ = std::io::Write::write_all(&mut f, line.as_bytes());
        }
    }
    let tmp = dir.join(format!(".usage.{}", std::process::id()));
    if std::fs::write(&tmp, serde_json::to_string(&u).unwrap()).is_ok() {
        let _ = std::fs::rename(&tmp, path());
    }
    println!("{}", short(&u));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rate_limits() {
        let v: Value = serde_json::from_str(r#"{"rate_limits":{"five_hour":{"used_percentage":23.5,"resets_at":100},"seven_day":{"used_percentage":41.2}}}"#).unwrap();
        let u = parse(&v).unwrap();
        assert_eq!(u.five_hour, Some(Window { used: 23.5, resets_at: 100 }));
        assert_eq!(u.seven_day, None);
        assert_eq!(short(&u), "5h 24%");
        assert_eq!(parse(&serde_json::json!({"model": {}})), None);
    }

    #[test]
    fn logs_only_changes() {
        let w = |used| Some(Window { used, resets_at: 0 });
        let a = Usage { five_hour: w(10.2), seven_day: None };
        assert_eq!(history_line(5, None, &a).as_deref(), Some("5 10 -\n"));
        assert_eq!(history_line(6, Some(&a), &Usage { five_hour: w(9.8), seven_day: None }), None);
        assert_eq!(history_line(7, Some(&a), &Usage { five_hour: w(12.0), seven_day: w(40.0) }).as_deref(), Some("7 12 40\n"));
    }
}
