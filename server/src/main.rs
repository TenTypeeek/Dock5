//! Dock5 as a web panel. Listens on localhost; HTTPS in front of it opens it to others.

mod access;
mod auth;

use auth::{Auth, Cookie, Origin};
use dock5_core::App;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tiny_http::{Header, Method, Request, Response, Server};

const EVENT_LIMIT: usize = 500;
const BODY_LIMIT: u64 = 64 * 1024 * 1024; // uploads arrive as base64
/// Sign-in requests come from strangers, so they may only be small.
const AUTH_LIMIT: u64 = 256 * 1024;

// The built interface; `npm run ui` regenerates it.
const FILES: [(&str, &str, &[u8]); 5] = [
    ("/", "text/html; charset=utf-8", include_bytes!("../../ui/dist/index.html")),
    ("/app.js", "text/javascript", include_bytes!("../../ui/dist/app.js")),
    ("/app.css", "text/css", include_bytes!("../../ui/dist/app.css")),
    ("/fonts/AlloVariable.woff2", "font/woff2", include_bytes!("../../ui/dist/fonts/AlloVariable.woff2")),
    ("/fonts/InterVariable.woff2", "font/woff2", include_bytes!("../../ui/dist/fonts/InterVariable.woff2")),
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

/// Reads the setup key, creating one on first run.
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

fn respond(request: Request, status: u16, kind: &str, body: Vec<u8>, cookie: Option<String>) {
    let mut response = Response::from_data(body)
        .with_status_code(status)
        .with_header(header("Content-Type", kind))
        .with_header(header("Cache-Control", "no-store"))
        .with_header(header("X-Content-Type-Options", "nosniff"))
        .with_header(header("X-Frame-Options", "DENY"))
        .with_header(header("Referrer-Policy", "no-referrer"))
        .with_header(header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'"));
    if let Some(cookie) = cookie {
        response = response.with_header(header("Set-Cookie", &cookie));
    }
    let _ = request.respond(response);
}

fn reply(request: Request, status: u16, value: Value) {
    respond(request, status, "application/json", value.to_string().into_bytes(), None);
}

struct Panel {
    app: Arc<App>,
    events: Arc<Mutex<Events>>,
    auth: Auth,
    /// The public address, when the installer set one up.
    origin: Option<String>,
    /// Added to a txAdmin port to reach it over HTTPS; 0 when it is not proxied.
    txadmin_offset: u16,
}

fn find<'a>(request: &'a Request, name: &'static str) -> Option<&'a str> {
    request.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str())
}

/// The caller's address. Behind the HTTPS proxy on this machine, the last forwarded one is the real one.
fn caller(request: &Request) -> IpAddr {
    let peer = request.remote_addr().map_or(IpAddr::from([127, 0, 0, 1]), |a| a.ip());
    let forwarded = find(request, "X-Forwarded-For").and_then(|v| v.rsplit(',').next()).and_then(|v| v.trim().parse().ok());
    if peer.is_loopback() { forwarded.unwrap_or(peer) } else { peer }
}

/// Undoes the browser's `encodeURIComponent`, since headers cannot carry every path.
fn percent_decode(text: &str) -> String {
    let mut out = vec![];
    let mut bytes = text.bytes();
    while let Some(b) = bytes.next() {
        if b != b'%' {
            out.push(b);
            continue;
        }
        let hex: String = bytes.by_ref().take(2).map(char::from).collect();
        out.push(u8::from_str_radix(&hex, 16).unwrap_or(b'?'));
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn read_json(request: &mut Request, limit: u64) -> Option<Value> {
    let mut body = String::new();
    request.as_reader().take(limit).read_to_string(&mut body).ok()?;
    serde_json::from_str(&body).ok()
}

fn handle(mut request: Request, panel: &Panel) {
    let url = request.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    let api = path.strip_prefix("/api/");
    let account = path.strip_prefix("/auth/");

    if api.is_none() && account.is_none() {
        match FILES.iter().find(|f| f.0 == path) {
            Some((_, kind, body)) => respond(request, 200, kind, body.to_vec(), None),
            // Any other address is a page of the app, such as /alpha-city/database.
            None if request.method() == &Method::Get && !path.contains('.') => respond(request, 200, FILES[0].1, FILES[0].2.to_vec(), None),
            None => respond(request, 404, "text/plain", b"Not found".to_vec(), None),
        }
        return;
    }
    // Another site cannot add this header to a request without permission, which is never given.
    if find(&request, "X-Dock5").is_none() {
        return reply(request, 403, json!({ "error": "Not a Dock5 request." }));
    }
    let cookie = find(&request, "Cookie")
        .and_then(|c| c.split(';').find_map(|part| part.trim().strip_prefix("dock5=")))
        .unwrap_or_default()
        .to_string();
    // Without a configured address, only a tunnel to localhost gets passkeys.
    let origin = panel.origin.clone()
        .or_else(|| find(&request, "Host").filter(|h| h.split(':').next() == Some("localhost")).map(|h| format!("http://{h}")))
        .and_then(|url| Origin::parse(&url));

    if let Some(cmd) = account {
        if request.method() != &Method::Post {
            return reply(request, 405, json!({ "error": "Use POST." }));
        }
        let Some(args) = read_json(&mut request, AUTH_LIMIT) else {
            return reply(request, 400, json!({ "error": "Unreadable request." }));
        };
        let from = caller(&request);
        let (status, result, change) = panel.auth.request(cmd, &args, from, &cookie, origin.as_ref());
        let secure = if panel.origin.as_deref().is_some_and(|o| o.starts_with("https:")) { "; Secure" } else { "" };
        let cookie = match change {
            Cookie::Keep => None,
            Cookie::Set(token) => Some(format!("dock5={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=34560000{secure}")),
            Cookie::Clear => Some(format!("dock5=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0{secure}")),
        };
        let mut body = match result {
            Ok(value) => value,
            Err(error) => json!({ "error": error }),
        };
        if cmd == "state" {
            body["txadminOffset"] = json!(panel.txadmin_offset);
        }
        return respond(request, status, "application/json", body.to_string().into_bytes(), cookie);
    }

    let cmd = api.unwrap_or_default();
    let Some(user) = panel.auth.user(&cookie) else {
        return reply(request, 401, json!({ "error": "Sign in first." }));
    };
    let (owner, permissions) = panel.auth.rights(&user);
    if cmd == "events" {
        let since = query.strip_prefix("since=").and_then(|v| v.parse().ok()).unwrap_or(-1);
        let mut found = panel.events.lock().unwrap().since(since);
        // Live console output is only for those who may read the console.
        if !access::allows(owner, &permissions, &access::need("logs", &Value::Null)) {
            if let Some(list) = found["events"].as_array_mut() {
                list.retain(|e| e["event"] != "log");
            }
        }
        return reply(request, 200, found);
    }
    if request.method() != &Method::Post {
        return reply(request, 405, json!({ "error": "Use POST." }));
    }
    let Some(mut args) = read_json(&mut request, BODY_LIMIT) else {
        return reply(request, 400, json!({ "error": "Request is not valid JSON, or is too large." }));
    };
    let refused = json!({ "error": "You do not have permission to do that." });
    if cmd == "save_settings" && !owner {
        // Only the few settings their permissions cover are taken; the rest stays as it is.
        match shared_settings(&panel.app, &args, &permissions) {
            Some(merged) => args = merged,
            None => return reply(request, 403, refused),
        }
    } else if !access::allows(owner, &permissions, &access::need(cmd, &args)) {
        return reply(request, 403, refused);
    }
    // A backup is streamed from disk, as it can be far larger than an answer should be.
    if cmd == "backup_file" {
        return send_backup(request, &panel.app, &args);
    }
    if cmd == "library_file" {
        let found = panel.app.library_path(args["file"].as_str().unwrap_or_default());
        return send_file(request, found, "application/octet-stream");
    }
    // Each browser tab has its own selected server.
    let chosen = find(&request, "X-Dock5-Server").map(percent_decode);
    let mut result = match &chosen {
        Some(server) => panel.app.invoke_for(server, cmd, args),
        None => panel.app.invoke(cmd, args),
    };
    if cmd == "save_settings" && result.is_ok() {
        result = panel.app.sync_mcp().map(|()| Value::Null);
    }
    if let (false, "get_settings", Ok(value)) = (owner, cmd, &mut result) {
        for secret in access::HIDDEN_SETTINGS {
            value[secret] = json!("");
        }
    }
    match result {
        Ok(value) => reply(request, 200, value),
        Err(error) => reply(request, 400, json!({ "error": error })),
    }
}

fn send_backup(request: Request, app: &App, args: &Value) {
    let (db, file) = (args["db"].as_str().unwrap_or_default(), args["file"].as_str().unwrap_or_default());
    send_file(request, app.backup_path(db, file), "application/sql");
}

fn send_file(request: Request, path: Result<PathBuf, String>, kind: &str) {
    match path.and_then(|path| std::fs::File::open(path).map_err(|e| e.to_string())) {
        Ok(data) => {
            let response = Response::from_file(data)
                .with_header(header("Content-Type", kind))
                .with_header(header("Cache-Control", "no-store"))
                .with_header(header("X-Content-Type-Options", "nosniff"));
            let _ = request.respond(response);
        }
        Err(error) => reply(request, 400, json!({ "error": error })),
    }
}

/// The current settings with only the changes this person may make, or None if there are none.
fn shared_settings(app: &App, args: &Value, permissions: &[String]) -> Option<Value> {
    let mut current = app.invoke("get_settings", Value::Null).ok()?;
    let mut changed = false;
    for (key, permission) in access::SHARED_SETTINGS {
        let wanted = &args["settings"][key];
        if !wanted.is_null() && wanted != &current[key] && permissions.iter().any(|p| p == permission) {
            current[key] = wanted.clone();
            changed = true;
        }
    }
    changed.then(|| json!({ "settings": current }))
}

/// Lists the txAdmin ports in a file the installer watches, so HTTPS follows port changes.
fn publish_ports(app: Arc<App>, file: PathBuf) {
    std::thread::spawn(move || loop {
        if let Ok(settings) = app.invoke("get_settings", Value::Null) {
            let ports: String = settings["servers"].as_array().into_iter().flatten()
                .filter_map(|s| s["txa_port"].as_u64())
                .map(|p| format!("{p}\n"))
                .collect();
            if std::fs::read_to_string(&file).ok().as_deref() != Some(ports.as_str()) {
                let _ = std::fs::write(&file, ports);
            }
        }
        std::thread::sleep(std::time::Duration::from_secs(3));
    });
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
    let key = token(&dir).expect("cannot write the setup key");
    let auth = Auth::load(dir.join("accounts.json"), key);
    let origin = std::env::var("DOCK5_ORIGIN").ok().filter(|o| !o.is_empty());
    let txadmin_offset = std::env::var("DOCK5_TXADMIN_OFFSET").ok().and_then(|v| v.parse().ok()).unwrap_or(0);
    if txadmin_offset > 0 {
        publish_ports(app.clone(), dir.join("web_ports"));
    }
    if let Err(error) = app.sync_mcp() {
        println!("{error}");
    }
    app.autostart();
    app.watch();
    let updating = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(120));
        updating.update_if_idle();
        std::thread::sleep(std::time::Duration::from_secs(28 * 60));
    });
    // Servers that were running when Dock5 last stopped, for instance for an update.
    let resume = dir.join("resume.json");
    if let Some(paths) = std::fs::read(&resume).ok().and_then(|d| serde_json::from_slice::<Vec<String>>(&d).ok()) {
        let _ = std::fs::remove_file(&resume);
        app.resume(paths);
    }

    let listen = std::env::var("DOCK5_LISTEN").unwrap_or_else(|_| "127.0.0.1:4500".into());
    let server = Server::http(&listen).unwrap_or_else(|e| panic!("cannot listen on {listen}: {e}"));
    println!("Dock5 is listening on http://{listen}");
    if !auth.has_accounts() {
        println!("No account yet. The setup key is in {}", dir.join("token").display());
    }
    if !listen.starts_with("127.") && !listen.starts_with("localhost") && !listen.starts_with("[::1]") {
        println!("WARNING: reachable from other machines over plain HTTP. Put HTTPS in front of it.");
    }

    let stopping = app.clone();
    ctrlc::set_handler(move || {
        let running = serde_json::to_vec(&stopping.running_servers()).unwrap_or_default();
        let _ = std::fs::write(&resume, running);
        stopping.shutdown();
        std::process::exit(0);
    })
    .expect("cannot watch for shutdown");

    let panel = Arc::new(Panel { app, events, auth, origin, txadmin_offset });
    for request in server.incoming_requests() {
        let panel = panel.clone();
        // Setup and downloads take minutes, so each request gets its own thread.
        std::thread::spawn(move || handle(request, &panel));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_file_is_the_page() {
        // Any unknown address is answered with it.
        assert_eq!((FILES[0].0, FILES[0].1), ("/", "text/html; charset=utf-8"));
    }

    #[test]
    fn decodes_server_paths() {
        assert_eq!(percent_decode("C%3A%5Cservers%5Cm%C3%A9"), "C:\\servers\\mé");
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
