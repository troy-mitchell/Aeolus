use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream,
    sync::mpsc::Sender,
    time::Duration,
};

fn connect() -> std::io::Result<UnixStream> {
    let s = UnixStream::connect(std::env::var("AEOLUS_SOCKET").unwrap_or_default())?;
    s.set_read_timeout(Some(Duration::from_secs(4)))?;
    s.set_write_timeout(Some(Duration::from_secs(4)))?;
    Ok(s)
}
fn read_timeout(path: &str) -> Option<Duration> {
    if path.starts_with("quota") {
        Some(quota_timeout(path))
    } else if path.starts_with("subjects/")
        && ["/deletion", "/delete", "/archive"]
            .iter()
            .any(|action| path.ends_with(action))
    {
        // Git inspects each worktree of the conversation, two seconds at most.
        Some(Duration::from_secs(30))
    } else {
        None
    }
}
fn quota_timeout(path: &str) -> Duration {
    // Polls and architect lookups must outlive the daemon's 16-second bound.
    // Full and account refreshes may include a one-minute user script.
    Duration::from_secs(if path == "quota" || path.starts_with("quota?account=") {
        65
    } else {
        20
    })
}
/// Why a request failed. A rejection is the daemon's answer. A transport
/// failure leaves the outcome unknown, so a retry must reuse its identity.
#[derive(Debug, PartialEq)]
pub enum Failure {
    Rejected(String),
    Transport(String),
}
pub fn call(path: &str, body: Option<Value>) -> Result<Value, String> {
    request(path, body).map_err(|e| match e {
        Failure::Rejected(e) | Failure::Transport(e) => e,
    })
}
pub fn request(path: &str, body: Option<Value>) -> Result<Value, Failure> {
    let v = exchange(path, body).map_err(Failure::Transport)?;
    if let Some(e) = v["error"].as_str() {
        return Err(Failure::Rejected(e.to_owned()));
    }
    Ok(v)
}
fn exchange(path: &str, body: Option<Value>) -> Result<Value, String> {
    let mut s = connect().map_err(|e| e.to_string())?;
    if let Some(limit) = read_timeout(path) {
        s.set_read_timeout(Some(limit)).map_err(|e| e.to_string())?;
    }
    let method = if body.is_some() { "POST" } else { "GET" };
    let raw = body.map(|v| v.to_string()).unwrap_or_default();
    write!(s,"{method} /v1/{path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Length: {}\r\nContent-Type: application/json\r\n\r\n{raw}",raw.len()).map_err(|e|e.to_string())?;
    let mut text = String::new();
    s.read_to_string(&mut text).map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_str(text.split_once("\r\n\r\n").ok_or("No response")?.1)
        .map_err(|e| e.to_string())?;
    Ok(v)
}
fn stream(tx: &Sender<Value>) -> Option<()> {
    let snap = call("snapshot", None).ok()?;
    let mut seq = snap["throughSeq"].as_u64()?;
    tx.send(snap).ok()?;
    let mut sock = connect().ok()?;
    sock.set_read_timeout(None).ok()?;
    write!(
        sock,
        "GET /v1/events/stream HTTP/1.0\r\nHost: localhost\r\nLast-Event-ID: {seq}\r\n\r\n"
    )
    .ok()?;
    for line in BufReader::new(sock).lines() {
        let line = line.ok()?;
        if let Some(id) = line.strip_prefix("id: ")
            && id.parse::<u64>().ok()? > seq
        {
            let snap = call("snapshot", None).ok()?;
            seq = snap["throughSeq"].as_u64()?;
            tx.send(snap).ok()?;
        }
    }
    None
}
pub fn listen(tx: Sender<Value>) {
    loop {
        stream(&tx);
        if tx.send(Value::Null).is_err() {
            break;
        };
        std::thread::sleep(Duration::from_secs(1))
    }
}

#[test]
fn quota_transport_outlives_the_native_and_account_deadlines() {
    for path in ["quota?poll=1", "quota?architect=codex"] {
        assert!(quota_timeout(path) > Duration::from_secs(16));
    }
    for path in ["quota", "quota?account=team"] {
        assert!(quota_timeout(path) > Duration::from_secs(60));
    }
}

#[test]
fn a_deletion_waits_for_git_and_other_calls_keep_the_short_limit() {
    for path in [
        "subjects/one/deletion",
        "subjects/one/delete",
        "subjects/one/archive",
    ] {
        assert!(read_timeout(path) > Some(Duration::from_secs(20)));
    }
    for path in ["subjects/delete/send", "snapshot", "runs/deletion"] {
        assert_eq!(read_timeout(path), None);
    }
}
