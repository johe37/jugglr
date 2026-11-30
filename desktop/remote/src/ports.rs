//! One fixed local port per host. The page keeps its theme, drafts and review findings per origin,
//! and the origin holds the port, so a new port would lose them.

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde_json::{Value, json};

const FIRST: u16 = 7421;

pub struct Ports {
    path: PathBuf,
}

impl Ports {
    pub fn new(path: PathBuf) -> Ports {
        Ports { path }
    }

    fn load(&self) -> BTreeMap<String, u16> {
        let Ok(bytes) = std::fs::read(&self.path) else { return BTreeMap::new() };
        let Ok(Value::Object(map)) = serde_json::from_slice::<Value>(&bytes) else { return BTreeMap::new() };
        map.into_iter().filter_map(|(k, v)| Some((k, u16::try_from(v.as_u64()?).ok()?))).collect()
    }

    /// Every host connected to before.
    pub fn hosts(&self) -> Vec<String> {
        self.load().into_keys().collect()
    }

    /// The host's port, or a new one that no other host has and that is free now.
    pub fn port(&self, host: &str) -> Result<u16, String> {
        let mut map = self.load();
        if let Some(&p) = map.get(host) {
            return Ok(p);
        }
        let port = (FIRST..u16::MAX)
            .find(|p| !map.values().any(|v| v == p) && std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok())
            .ok_or("no free local port")?;
        map.insert(host.to_string(), port);
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        std::fs::write(&self.path, json!(map).to_string()).map_err(|e| format!("{}: {e}", self.path.display()))?;
        Ok(port)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_a_port_per_host() {
        let path = std::env::temp_dir().join(format!("jugglr-ports-{}/ports.json", std::process::id()));
        let ports = Ports::new(path.clone());
        let a = ports.port("devbox").unwrap();
        let b = ports.port("gpu").unwrap();
        assert_ne!(a, b);
        assert_eq!(Ports::new(path.clone()).port("devbox").unwrap(), a);
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
