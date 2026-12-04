//! What the machine and the agents do right now, for the Now page of Insights.

use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::response::Json;
use serde_json::{Value, json};

use super::Hub;
use crate::machine::{Machine, Port, Proc};
use crate::snapshot::Snapshot;

/// Always this many, so the table keeps its height.
const TOP: usize = 10;
const BUSY: usize = 4;

#[derive(Clone, PartialEq, Eq, Hash)]
enum Owner {
    Agent(String),
    /// A terminal in a workspace: (workspace, window id).
    Window(String, String),
}

impl Owner {
    fn json(&self) -> Value {
        match self {
            Owner::Agent(key) => json!({"kind": "agent", "key": key}),
            Owner::Window(ws, w) => json!({"kind": "window", "workspace": ws, "window": w}),
        }
    }
}

pub async fn now(State(hub): State<Arc<Hub>>) -> Json<Value> {
    let Ok(Some((m, ports))) = tokio::task::spawn_blocking(|| crate::machine::current().map(|m| (m, crate::machine::ports()))).await else {
        return Json(json!({"ready": false}));
    };
    let pipelines = tokio::task::spawn_blocking(crate::ci::running).await.unwrap_or_default();
    let limits = tokio::task::spawn_blocking(|| crate::usage::history(crate::state::now().saturating_sub(24 * 3600))).await.unwrap_or_default();
    let mut report = {
        let snap = hub.snapshot();
        report(&m, &ports, &pipelines, &snap)
    };
    let pids: Vec<u32> = report["top"].as_array().into_iter().flatten().chain(report["top_mem"].as_array().into_iter().flatten()).chain(report["agents"].as_object().into_iter().flat_map(|a| a.values()).flat_map(|a| a["busy"].as_array().into_iter().flatten())).filter_map(|p| p["pid"].as_u64()).map(|p| p as u32).collect();
    let args = tokio::task::spawn_blocking(move || crate::machine::args(&pids)).await.unwrap_or_default();
    let add_args = |list: &mut Value| {
        for p in list.as_array_mut().into_iter().flatten() {
            if let Some(a) = p["pid"].as_u64().and_then(|pid| args.get(&(pid as u32))) {
                p["args"] = a.as_str().into();
            }
        }
    };
    add_args(&mut report["top"]);
    add_args(&mut report["top_mem"]);
    for a in report["agents"].as_object_mut().into_iter().flat_map(|a| a.values_mut()) {
        add_args(&mut a["busy"]);
    }
    report["limits"] = json!(limits);
    Json(report)
}

/// The machine's load over the last `hours`, in steps that keep the chart near a thousand points.
pub async fn history(Query(q): Query<HashMap<String, String>>) -> Json<Value> {
    let hours = q.get("hours").and_then(|h| h.parse::<u64>().ok()).unwrap_or(24).clamp(1, 30 * 24);
    let step = match hours {
        ..=24 => 60,
        ..=168 => 600,
        _ => 1800,
    };
    let until = crate::state::now();
    let from = until - hours * 3600;
    let (points, first) = tokio::task::spawn_blocking(move || crate::hostlog::history(from, until, step)).await.unwrap_or_default();
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    Json(json!({
        "from": from,
        "until": until,
        "step": step,
        "first": first,
        "cores": cores,
        "points": points.iter().map(|m| json!([
            m.at,
            m.cpu,
            m.cpu_max,
            m.mem,
            m.mem_max,
            m.load,
            m.load_max,
            m.mem_total,
            m.top.as_ref().map(|t| &t.0),
            m.top.as_ref().map(|t| t.1),
        ])).collect::<Vec<_>>(),
    }))
}

fn report(m: &Machine, ports: &[Port], pipelines: &[(std::path::PathBuf, u64, HashMap<String, String>)], snap: &Snapshot) -> Value {
    let mut roots: HashMap<u32, Owner> = HashMap::new();
    for ws in &snap.workspaces {
        for w in &ws.windows {
            roots.insert(w.pid, Owner::Window(ws.name.clone(), w.window_id.clone()));
        }
    }
    // After the windows: an agent can be the very process its pane runs.
    for a in snap.agents.iter().filter(|a| a.status.alive()) {
        if let Some(pid) = a.pid {
            roots.insert(pid, Owner::Agent(a.key.clone()));
        }
    }
    let by_pid: HashMap<u32, &Proc> = m.procs.iter().map(|p| (p.pid, p)).collect();
    let owners = owners(&m.procs, &by_pid, &roots);

    let mut agents: HashMap<String, (f64, u64, usize, Vec<&Proc>)> = HashMap::new();
    let mut shares: HashMap<Owner, (f64, u64)> = HashMap::new();
    for p in &m.procs {
        let Some(o) = owners.get(&p.pid) else { continue };
        let s = shares.entry(o.clone()).or_default();
        s.0 += p.cpu;
        s.1 += p.rss;
        if let Owner::Agent(key) = o {
            let a = agents.entry(key.clone()).or_default();
            a.0 += p.cpu;
            a.1 += p.rss;
            a.2 += 1;
            if roots.get(&p.pid) != Some(o) {
                a.3.push(p);
            }
        }
    }
    let agents: serde_json::Map<String, Value> = agents
        .into_iter()
        .map(|(key, (cpu, rss, count, mut busy))| {
            busy.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.rss.cmp(&a.rss)));
            // Idle helpers like MCP servers run all along; what started lately is what the agent does now.
            busy.retain(|p| p.cpu >= 1.0 || p.age < 600);
            busy.truncate(BUSY);
            (key, json!({"cpu": cpu, "rss": rss, "procs": count, "busy": busy.iter().map(|p| proc(p, None)).collect::<Vec<_>>()}))
        })
        .collect();

    let mut top: Vec<&Proc> = m.procs.iter().collect();
    top.sort_by(|a, b| b.cpu.total_cmp(&a.cpu).then(b.rss.cmp(&a.rss)));
    top.truncate(TOP);
    let mut top_mem: Vec<&Proc> = m.procs.iter().collect();
    top_mem.sort_by(|a, b| b.rss.cmp(&a.rss).then(b.cpu.total_cmp(&a.cpu)));
    top_mem.truncate(TOP);

    let mut shares: Vec<(Owner, (f64, u64))> = shares.into_iter().collect();
    shares.sort_by(|a, b| b.1.0.total_cmp(&a.1.0));

    let workspaces: Vec<(String, String)> = snap.workspaces.iter().map(|w| (crate::tmux::canonical(&w.path), w.name.clone())).collect();
    let workspace_of = |dir: &str| {
        let dir = crate::tmux::canonical(dir);
        workspaces.iter().filter(|(p, _)| dir == *p || dir.starts_with(&format!("{p}/"))).max_by_key(|(p, _)| p.len()).map(|(_, n)| n.clone())
    };

    let last = m.history.last().copied().unwrap_or_default();
    json!({
        "ready": true,
        "host": {"name": m.host.name, "os": m.host.os, "arch": m.host.arch, "cores": m.host.cores},
        "boot": m.boot,
        "cpu": last.cpu,
        "mem_used": last.mem_used,
        "mem_total": m.mem_total,
        "load": m.load,
        "disk": m.disk.map(|(total, free)| json!({"total": total, "free": free})),
        "procs": m.procs.len(),
        "history": m.history.iter().map(|s| json!([s.at, (s.cpu * 10.0).round() / 10.0, s.mem_used, s.load])).collect::<Vec<_>>(),
        "agents": agents,
        "shares": shares.iter().map(|(o, (cpu, rss))| json!({"owner": o.json(), "cpu": cpu, "rss": rss})).collect::<Vec<_>>(),
        "top": top.iter().map(|p| proc(p, owners.get(&p.pid))).collect::<Vec<_>>(),
        "top_mem": top_mem.iter().map(|p| proc(p, owners.get(&p.pid))).collect::<Vec<_>>(),
        // Claude Code itself listens on a few loopback ports of its own; they are not servers you run.
        "ports": ports.iter().filter(|p| !matches!(roots.get(&p.pid), Some(Owner::Agent(_)))).map(|p| json!({
            "port": p.port,
            "pid": p.pid,
            "name": p.name,
            "public": p.public,
            "cwd": p.cwd,
            "workspace": p.cwd.as_deref().and_then(workspace_of),
            "owner": owners.get(&p.pid).map(Owner::json),
            "age": by_pid.get(&p.pid).map(|q| q.age),
        })).collect::<Vec<_>>(),
        "pipelines": pipelines.iter().map(|(dir, id, jobs)| {
            let dir = dir.display().to_string();
            let mut jobs: Vec<(&String, &str)> = jobs.iter().map(|(name, s)| (name, crate::ci::status(s, false, true))).collect();
            jobs.sort();
            json!({"dir": dir, "workspace": workspace_of(&dir), "id": id, "jobs": jobs})
        }).collect::<Vec<_>>(),
    })
}

fn proc(p: &Proc, owner: Option<&Owner>) -> Value {
    json!({"pid": p.pid, "name": p.name, "cpu": p.cpu, "rss": p.rss, "age": p.age, "owner": owner.map(Owner::json)})
}

/// Each process's closest ancestor among the roots, the root itself included.
fn owners(procs: &[Proc], by_pid: &HashMap<u32, &Proc>, roots: &HashMap<u32, Owner>) -> HashMap<u32, Owner> {
    let mut out: HashMap<u32, Option<Owner>> = HashMap::new();
    for p in procs {
        let mut chain = vec![];
        let mut pid = p.pid;
        let found = loop {
            if let Some(o) = out.get(&pid) {
                break o.clone();
            }
            if let Some(o) = roots.get(&pid) {
                break Some(o.clone());
            }
            chain.push(pid);
            match by_pid.get(&pid) {
                Some(q) if q.ppid != 0 && q.ppid != pid && chain.len() < 256 => pid = q.ppid,
                _ => break None,
            }
        };
        if let Some(o) = roots.get(&pid) {
            out.insert(pid, Some(o.clone()));
        }
        for c in chain {
            out.insert(c, found.clone());
        }
    }
    out.into_iter().filter_map(|(pid, o)| Some((pid, o?))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(pid: u32, ppid: u32) -> Proc {
        Proc { pid, ppid, ..Default::default() }
    }

    #[test]
    fn finds_the_closest_owner() {
        let procs = vec![p(1, 0), p(10, 1), p(11, 10), p(12, 11), p(13, 12), p(20, 1)];
        let by_pid = procs.iter().map(|q| (q.pid, q)).collect();
        let roots = HashMap::from([(10, Owner::Window("ws".into(), "@1".into())), (11, Owner::Agent("agent:a".into()))]);
        let o = owners(&procs, &by_pid, &roots);
        assert!(o.get(&10) == Some(&Owner::Window("ws".into(), "@1".into())));
        assert!(o.get(&13) == Some(&Owner::Agent("agent:a".into())));
        assert!(o.get(&11) == Some(&Owner::Agent("agent:a".into())));
        assert!(!o.contains_key(&20) && !o.contains_key(&1));
    }
}
