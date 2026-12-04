//! The machine's load over time: one line a minute in host-history.log while the hub runs, kept for 30 days.

use std::collections::{BTreeMap, HashMap};
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::config::state_dir;
use crate::machine::Proc;

const KEEP: u64 = 30 * 86400;
const PRUNE_EVERY: u64 = 6 * 3600;

static PRUNED: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Minute {
    pub at: u64,
    /// Percent of the whole machine: the mean, and the highest sample.
    pub cpu: f64,
    pub cpu_max: f64,
    pub mem: u64,
    pub mem_max: u64,
    pub load: f64,
    pub load_max: f64,
    pub mem_total: u64,
    /// The process name that used the most CPU, with its mean in percent of one core.
    pub top: Option<(String, f64)>,
}

/// The samples of the current minute.
#[derive(Default)]
pub struct Bucket {
    at: u64,
    n: u32,
    cpu: f64,
    cpu_max: f64,
    mem: u128,
    mem_max: u64,
    load: f64,
    load_max: f64,
    mem_total: u64,
    by_name: HashMap<String, f64>,
}

impl Bucket {
    /// Adds a sample. Returns the minute before when this sample starts a new one.
    pub fn add(&mut self, at: u64, cpu: f64, mem: u64, load: f64, mem_total: u64, procs: &[Proc]) -> Option<Minute> {
        let minute = at - at % 60;
        let done = (self.n > 0 && self.at != minute).then(|| self.minute());
        if self.at != minute {
            *self = Bucket { at: minute, ..Default::default() };
        }
        self.n += 1;
        self.cpu += cpu;
        self.cpu_max = self.cpu_max.max(cpu);
        self.mem += mem as u128;
        self.mem_max = self.mem_max.max(mem);
        self.load += load;
        self.load_max = self.load_max.max(load);
        self.mem_total = mem_total;
        for p in procs.iter().filter(|p| p.cpu > 0.0) {
            *self.by_name.entry(p.name.clone()).or_default() += p.cpu;
        }
        done
    }

    fn minute(&self) -> Minute {
        let n = f64::from(self.n.max(1));
        let top = self.by_name.iter().max_by(|a, b| a.1.total_cmp(b.1)).map(|(name, cpu)| (name.clone(), cpu / n));
        Minute {
            at: self.at,
            cpu: self.cpu / n,
            cpu_max: self.cpu_max,
            mem: (self.mem / u128::from(self.n.max(1))) as u64,
            mem_max: self.mem_max,
            load: self.load / n,
            load_max: self.load_max,
            mem_total: self.mem_total,
            top,
        }
    }
}

fn path() -> std::path::PathBuf {
    state_dir().join("host-history.log")
}

fn line(m: &Minute) -> String {
    let mut s = format!("{} {:.1} {:.1} {} {} {:.2} {:.2} {}", m.at, m.cpu, m.cpu_max, m.mem, m.mem_max, m.load, m.load_max, m.mem_total);
    if let Some((name, cpu)) = &m.top {
        s += &format!(" {cpu:.1} {name}");
    }
    s.push('\n');
    s
}

fn parse(l: &str) -> Option<Minute> {
    // The name comes last: a process name can hold spaces.
    let mut it = l.splitn(10, ' ');
    let mut m = Minute {
        at: it.next()?.parse().ok()?,
        cpu: it.next()?.parse().ok()?,
        cpu_max: it.next()?.parse().ok()?,
        mem: it.next()?.parse().ok()?,
        mem_max: it.next()?.parse().ok()?,
        load: it.next()?.parse().ok()?,
        load_max: it.next()?.parse().ok()?,
        mem_total: it.next()?.parse().ok()?,
        top: None,
    };
    if let (Some(cpu), Some(name)) = (it.next().and_then(|c| c.parse().ok()), it.next()) {
        m.top = Some((name.to_string(), cpu));
    }
    Some(m)
}

pub fn append(m: &Minute) {
    let dir = state_dir();
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path()) {
        let _ = f.write_all(line(m).as_bytes());
    }
    if m.at.saturating_sub(PRUNED.load(Ordering::Relaxed)) >= PRUNE_EVERY {
        PRUNED.store(m.at, Ordering::Relaxed);
        prune(m.at.saturating_sub(KEEP));
    }
}

fn prune(before: u64) {
    let Ok(text) = std::fs::read_to_string(path()) else { return };
    let kept: String = text.lines().filter(|l| l.split(' ').next().and_then(|t| t.parse::<u64>().ok()).is_some_and(|t| t >= before)).map(|l| format!("{l}\n")).collect();
    if kept.len() == text.len() {
        return;
    }
    let tmp = path().with_extension("log.tmp");
    if std::fs::write(&tmp, kept).is_ok() {
        let _ = std::fs::rename(tmp, path());
    }
}

/// The minutes from `from` to `until`, merged into buckets of `step` seconds, and the first minute on record.
pub fn history(from: u64, until: u64, step: u64) -> (Vec<Minute>, Option<u64>) {
    let text = std::fs::read_to_string(path()).unwrap_or_default();
    let all: Vec<Minute> = text.lines().filter_map(parse).collect();
    let first = all.iter().map(|m| m.at).min();
    (merge(all.into_iter().filter(|m| m.at >= from && m.at < until), step), first)
}

fn merge(minutes: impl Iterator<Item = Minute>, step: u64) -> Vec<Minute> {
    // Two hubs can write the same minute; one line a minute is enough.
    let unique: BTreeMap<u64, Minute> = minutes.map(|m| (m.at, m)).collect();
    let mut groups: BTreeMap<u64, Vec<Minute>> = BTreeMap::new();
    for m in unique.into_values() {
        groups.entry(m.at - m.at % step.max(60)).or_default().push(m);
    }
    groups
        .into_iter()
        .map(|(at, ms)| {
            let n = ms.len() as f64;
            let mut by_name: HashMap<&str, f64> = HashMap::new();
            for m in &ms {
                if let Some((name, cpu)) = &m.top {
                    *by_name.entry(name).or_default() += cpu;
                }
            }
            Minute {
                at,
                cpu: ms.iter().map(|m| m.cpu).sum::<f64>() / n,
                cpu_max: ms.iter().map(|m| m.cpu_max).fold(0.0, f64::max),
                mem: (ms.iter().map(|m| m.mem as u128).sum::<u128>() / ms.len() as u128) as u64,
                mem_max: ms.iter().map(|m| m.mem_max).max().unwrap_or(0),
                load: ms.iter().map(|m| m.load).sum::<f64>() / n,
                load_max: ms.iter().map(|m| m.load_max).fold(0.0, f64::max),
                mem_total: ms.iter().map(|m| m.mem_total).max().unwrap_or(0),
                top: by_name.into_iter().max_by(|a, b| a.1.total_cmp(&b.1)).map(|(name, cpu)| (name.to_string(), cpu / n)),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn proc(name: &str, cpu: f64) -> Proc {
        Proc { name: name.into(), cpu, ..Default::default() }
    }

    #[test]
    fn closes_a_minute_when_the_next_begins() {
        let mut b = Bucket::default();
        assert!(b.add(120, 10.0, 100, 1.0, 1000, &[proc("cargo", 80.0)]).is_none());
        assert!(b.add(150, 30.0, 300, 3.0, 1000, &[proc("cargo", 40.0), proc("node", 50.0)]).is_none());
        let m = b.add(185, 5.0, 100, 0.5, 1000, &[]).unwrap();
        assert_eq!((m.at, m.cpu, m.cpu_max, m.mem, m.mem_max, m.load, m.load_max), (120, 20.0, 30.0, 200, 300, 2.0, 3.0));
        assert_eq!(m.top, Some(("cargo".into(), 60.0)));
    }

    #[test]
    fn reads_what_it_writes() {
        let m = Minute { at: 60, cpu: 12.5, cpu_max: 40.0, mem: 5, mem_max: 7, load: 1.25, load_max: 2.5, mem_total: 9, top: Some(("Web Content".into(), 33.0)) };
        assert_eq!(parse(line(&m).trim_end()), Some(m.clone()));
        let bare = Minute { top: None, ..m };
        assert_eq!(parse(line(&bare).trim_end()), Some(bare));
        assert_eq!(parse("garbage"), None);
    }

    #[test]
    fn merges_minutes_into_steps() {
        let m = |at: u64, cpu: f64, top: &str| Minute { at, cpu, cpu_max: cpu * 2.0, mem: 10, mem_max: 10, load: 1.0, load_max: 1.0, mem_total: 20, top: Some((top.into(), cpu)) };
        let out = merge([m(600, 10.0, "a"), m(660, 30.0, "b"), m(660, 30.0, "b"), m(1200, 5.0, "a")].into_iter(), 600);
        assert_eq!(out.len(), 2);
        assert_eq!((out[0].at, out[0].cpu, out[0].cpu_max), (600, 20.0, 60.0));
        assert_eq!(out[0].top, Some(("b".into(), 15.0)));
        assert_eq!(out[1].at, 1200);
    }
}
