//! Dock5 as a web panel. Listens on localhost only unless told otherwise.

use dock5_core::App;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tiny_http::{Header, Method, Request, Response, Server};

const EVENT_LIMIT: usize = 500;
const BODY_LIMIT: u64 = 64 * 1024 * 1024;

const FILES: [(&str, &str, &[u8]); 10] = [
    ("/", "text/html; charset=utf-8", include_bytes!("../../ui/index.html")),
    ("/styles.css", "text/css", include_bytes!("../../ui/styles.css")),
    ("/app.js", "text/javascript", include_bytes!("../../ui/app.js")),
    ("/bridge.js", "text/javascript", include_bytes!("../../ui/bridge.js")),
    ("/performance.js", "text/javascript", include_bytes!("../../ui/performance.js")),
    ("/files.js", "text/javascript", include_bytes!("../../ui/files.js")),
    ("/welcome.js", "text/javascript", include_bytes!("../../ui/welcome.js")),
    ("/fa/css/all.min.css", "text/css", include_bytes!("../../ui/fa/css/all.min.css")),
    ("/fa/webfonts/fa-solid-900.woff2", "font/woff2", include_bytes!("../../ui/fa/webfonts/fa-solid-900.woff2")),
    ("/fonts/AlloVariable.woff2", "font/woff2", include_bytes!("../../ui/fonts/AlloVariable.woff2")),
];

/// Recent live events, numbered so each browser can ask for what it has not seen.
#[derive(Default)]
struct Events {
    next: i64,
    list: VecDeque<(i64, Value)>,
}

impl Events {
    fn push(&mut self, event: &str, payload: Value) {
        self.list.push_back((self.next, json!({ "event": event, "payload": payload })));
        self.next += 1;
        if self.list.len() > EVENT_LIMIT {
            self.list.pop_front();
        }
    }

    /// A negative number means "from now on": the page loads older log lines itself.
    fn since(&self, since: i64) -> Value {
        let events: Vec<&Value> = self.list.iter().filter(|(n, _)| since >= 0 && *n >= since).map(|(_, e)| e).collect();
        json!({ "next": self.next, "events": events })
    }
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("static header")
}

/// Compares without stopping at the first difference, so timing reveals nothing.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

/// Reads the access token, creating one on first run.
fn token(dir: &Path) -> std::io::Result<String> {
    let file = dir.join("token");
    if let Ok(t) = std::fs::read_to_string(&file) {
        if t.trim().len() >= 32 {
            return Ok(t.trim().to_string());
        }
    }
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| std::io::Error::other(e.to_string()))?;
    let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(file)?.write_all(token.as_bytes())?;
    Ok(token)
}

fn send(request: Request, status: u16, kind: &str, body: Vec<u8>) {
    let response = Response::from_data(body)
        .with_status_code(status)
        .with_header(header("Content-Type", kind))
        .with_header(header("Cache-Control", "no-store"))
        .with_header(header("X-Content-Type-Options", "nosniff"))
        .with_header(header("X-Frame-Options", "DENY"))
        .with_header(header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'"));
    let _ = request.respond(response);
}

fn reply(request: Request, status: u16, value: Value) {
    send(request, status, "application/json", value.to_string().into_bytes());
}

fn handle(mut request: Request, app: &App, events: &Mutex<Events>, token: &str) {
    let url = request.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));

    let Some(cmd) = path.strip_prefix("/api/") else {
        match FILES.iter().find(|f| f.0 == path) {
            Some((_, kind, body)) => send(request, 200, kind, body.to_vec()),
            None => send(request, 404, "text/plain", b"Not found".to_vec()),
        }
        return;
    };

    let signed_in = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Authorization"))
        .and_then(|h| h.value.as_str().strip_prefix("Bearer "))
        .is_some_and(|given| same(given, token));
    if !signed_in {
        return reply(request, 401, json!({ "error": "Sign in first." }));
    }
    if cmd == "events" {
        let since = query.strip_prefix("since=").and_then(|v| v.parse().ok()).unwrap_or(-1);
        let found = events.lock().unwrap().since(since);
        return reply(request, 200, found);
    }
    if request.method() != &Method::Post {
        return reply(request, 405, json!({ "error": "Use POST." }));
    }
    let mut body = String::new();
    if request.as_reader().take(BODY_LIMIT).read_to_string(&mut body).is_err() {
        return reply(request, 400, json!({ "error": "Unreadable request." }));
    }
    let Ok(args) = serde_json::from_str(&body) else {
        return reply(request, 400, json!({ "error": "Request is not valid JSON, or is too large." }));
    };
    match app.invoke(cmd, args) {
        Ok(value) => reply(request, 200, value),
        Err(error) => reply(request, 400, json!({ "error": error })),
    }
}

fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("DOCK5_DATA") {
        return dir.into();
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).unwrap_or_else(|| ".".into());
    PathBuf::from(home).join(".dock5")
}

fn main() {
    let events = Arc::new(Mutex::new(Events::default()));
    let sink = events.clone();
    let dir = data_dir();
    let emit = Arc::new(move |event: &str, payload: Value| sink.lock().unwrap().push(event, payload));
    let app = Arc::new(App::new(dir.clone(), emit).expect("cannot create the data folder"));
    let token = Arc::new(token(&dir).expect("cannot write the access token"));

    let listen = std::env::var("DOCK5_LISTEN").unwrap_or_else(|_| "127.0.0.1:4500".into());
    let server = Server::http(&listen).unwrap_or_else(|e| panic!("cannot listen on {listen}: {e}"));
    println!("Dock5 is listening on http://{listen}");
    println!("The access token is in {}", dir.join("token").display());
    if !listen.starts_with("127.") && !listen.starts_with("localhost") && !listen.starts_with("[::1]") {
        println!("WARNING: reachable from other machines over plain HTTP. Put HTTPS in front of it.");
    }

    let stopping = app.clone();
    ctrlc::set_handler(move || {
        stopping.shutdown();
        std::process::exit(0);
    })
    .expect("cannot watch for shutdown");

    for request in server.incoming_requests() {
        let (app, events, token) = (app.clone(), events.clone(), token.clone());
        // Setup and downloads take minutes, so each request gets its own thread.
        std::thread::spawn(move || handle(request, &app, &events, &token));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_tokens_exactly() {
        assert!(same("abc", "abc"));
        assert!(!same("abc", "abd"));
        assert!(!same("abc", "ab"));
    }

    #[test]
    fn events_are_only_replayed_from_a_known_point() {
        let mut e = Events::default();
        e.push("log", json!(1));
        e.push("log", json!(2));
        assert_eq!(e.since(-1)["events"].as_array().unwrap().len(), 0);
        assert_eq!(e.since(1)["events"].as_array().unwrap().len(), 1);
        assert_eq!(e.since(1)["next"], 2);
    }
}
