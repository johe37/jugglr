//! A local port in front of the hub's Unix socket: what `ssh -L` does for a remote hub. The page's
//! storage belongs to the port, so the port stays when the server behind it restarts.

use std::io::ErrorKind;
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub struct Proxy {
    port: u16,
    stop: Arc<AtomicBool>,
    socket: Arc<Mutex<PathBuf>>,
}

impl Proxy {
    pub fn start(port: u16, socket: PathBuf) -> Result<Proxy, String> {
        let listener = TcpListener::bind(("127.0.0.1", port)).map_err(|e| format!("cannot use local port {port}: {e}"))?;
        let proxy = Proxy { port, stop: Arc::default(), socket: Arc::new(Mutex::new(socket)) };
        let (stop, socket) = (Arc::clone(&proxy.stop), Arc::clone(&proxy.socket));
        std::thread::spawn(move || {
            for tcp in listener.incoming() {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                match tcp {
                    Ok(tcp) => {
                        let path = socket.lock().unwrap().clone();
                        std::thread::spawn(move || pipe(tcp, &path));
                    }
                    Err(e) if e.kind() == ErrorKind::Interrupted => {}
                    // Out of file descriptors and the like: wait, so the loop does not spin.
                    Err(_) => std::thread::sleep(std::time::Duration::from_millis(100)),
                }
            }
        });
        Ok(proxy)
    }

    pub fn set_socket(&self, socket: PathBuf) {
        *self.socket.lock().unwrap() = socket;
    }
}

impl Drop for Proxy {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wakes the blocking accept, which then sees the stop.
        let _ = TcpStream::connect(("127.0.0.1", self.port));
    }
}

fn pipe(tcp: TcpStream, socket: &PathBuf) {
    let Ok(unix) = UnixStream::connect(socket) else { return };
    let (Ok(mut tcp_in), Ok(mut unix_out)) = (tcp.try_clone(), unix.try_clone()) else { return };
    let up = std::thread::spawn(move || {
        let _ = std::io::copy(&mut tcp_in, &mut unix_out);
        let _ = unix_out.shutdown(Shutdown::Write);
    });
    let (mut unix_in, mut tcp_out) = (unix, tcp);
    let _ = std::io::copy(&mut unix_in, &mut tcp_out);
    let _ = tcp_out.shutdown(Shutdown::Write);
    let _ = up.join();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::os::unix::net::UnixListener;

    #[test]
    fn carries_bytes_both_ways() {
        let dir = std::env::temp_dir().join(format!("jugglr-proxy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s");
        let server = UnixListener::bind(&path).unwrap();
        std::thread::spawn(move || {
            let (mut s, _) = server.accept().unwrap();
            let mut buf = [0; 4];
            s.read_exact(&mut buf).unwrap();
            s.write_all(&buf.map(|b| b.to_ascii_uppercase())).unwrap();
        });
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let proxy = Proxy::start(port, path).unwrap();
        let mut c = TcpStream::connect(("127.0.0.1", port)).unwrap();
        c.write_all(b"ping").unwrap();
        let mut out = String::new();
        c.read_to_string(&mut out).unwrap();
        assert_eq!(out, "PING");
        drop(proxy);
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(TcpListener::bind(("127.0.0.1", port)).is_ok());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
