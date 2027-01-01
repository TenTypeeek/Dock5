//! Lets an AI assistant work with Dock5 over the Model Context Protocol.
//! Listens on this machine only, needs its own token, and is read-only unless
//! changes are switched on.

use crate::{database, err, App, R};
use mysql::prelude::Queryable;
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::sync::{Arc, Weak};
use tiny_http::{Header, Method, Response, Server};

/// A running endpoint. Dropping it closes the port.
pub struct Running {
    server: Arc<Server>,
    pub port: u16,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.server.unblock();
    }
}

pub fn random_secret() -> R<String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(err)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Reads a secret from the data folder, creating it first if needed.
pub fn secret(dir: &Path, name: &str) -> R<String> {
    let file = dir.join(name);
    if let Ok(text) = std::fs::read_to_string(&file) {
        if text.trim().len() >= 32 {
            return Ok(text.trim().to_string());
        }
    }
    let new = random_secret()?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    std::io::Write::write_all(&mut options.open(file).map_err(err)?, new.as_bytes()).map_err(err)?;
    Ok(new)
}

pub fn start(app: Weak<App>, token: String, port: u16) -> R<Running> {
    let server = Arc::new(Server::http(("127.0.0.1", port)).map_err(|e| format!("AI access cannot listen on port {port}: {e}"))?);
    let listening = server.clone();
    std::thread::spawn(move || {
        for mut request in listening.incoming_requests() {
            let header = |name: &'static str| {
                request.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str().to_string())
            };
            // Web pages send an Origin; AI clients do not.
            let allowed = header("Origin").is_none() && header("Authorization").is_some_and(|a| a == format!("Bearer {token}"));
            let (status, body) = if !allowed {
                (401, None)
            } else if request.method() != &Method::Post {
                (405, None)
            } else {
                let mut text = String::new();
                match request.as_reader().take(4 * 1024 * 1024).read_to_string(&mut text).ok().and_then(|_| serde_json::from_str::<Value>(&text).ok()) {
                    Some(message) => match app.upgrade().and_then(|app| answer(&app, &message)) {
                        Some(reply) => (200, Some(reply)),
                        None => (202, None),
                    },
                    None => (400, None),
                }
            };
            let json_type = Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).expect("static header");
            let _ = request.respond(
                Response::from_string(body.map(|b| b.to_string()).unwrap_or_default()).with_status_code(status).with_header(json_type),
            );
        }
    });
    Ok(Running { server, port })
}

/// The guides of docs/, so an assistant can explain Dock5 and FiveM.
const GUIDES: [(&str, &str); 4] = [
    ("ai", include_str!("../../docs/AI.md")),
    ("dock5", include_str!("../../docs/DOCK5.md")),
    ("basics", include_str!("../../docs/BEGINNERS.md")),
    ("tebex", include_str!("../../docs/TEBEX.md")),
];

/// name, description, arguments (all strings), whether it changes something.
const TOOLS: [(&str, &str, &[&str], bool); 11] = [
    ("guide", "How to help, and guides to Dock5, FiveM and Tebex. Topic: ai, dock5, basics or tebex.", &["topic"], false),
    ("list_servers", "All FiveM servers with status, ports and players.", &[], false),
    ("server_log", "Recent console output of a server.", &["server"], false),
    ("list_files", "Files in a folder of a server.", &["server", "path"], false),
    ("read_file", "Contents of a text file in a server. Secrets in .cfg files are hidden.", &["server", "path"], false),
    ("list_databases", "Databases and which server uses them.", &[], false),
    ("query_database", "Run SQL. Without permission to change things, only reading works.", &["server", "sql"], false),
    ("start_server", "Start a server through txAdmin.", &["server"], true),
    ("stop_server", "Stop a server.", &["server"], true),
    ("write_file", "Create or replace a text file in a server.", &["server", "path", "content"], true),
    ("create_folder", "Create a folder in a server.", &["server", "path"], true),
];

fn tools(write: bool) -> Value {
    let list: Vec<Value> = TOOLS
        .iter()
        .filter(|t| write || !t.3)
        .map(|(name, description, args, _)| {
            let properties: serde_json::Map<String, Value> = args.iter().map(|a| (a.to_string(), json!({ "type": "string" }))).collect();
            json!({ "name": name, "description": description, "inputSchema": { "type": "object", "properties": properties, "required": args } })
        })
        .collect();
    json!({ "tools": list })
}

/// Hides values that would let a reader into other things.
pub fn redact(text: &str) -> String {
    const SECRETS: [&str; 6] = ["licensekey", "connection_string", "password", "apikey", "token", "secret"];
    text.lines()
        .map(|line| {
            let lower = line.to_lowercase();
            if SECRETS.iter().any(|s| lower.contains(s)) {
                let keep: Vec<&str> = line.split_whitespace().take_while(|w| !w.starts_with(['"', '\''])).take(2).collect();
                format!("{} \"<hidden by Dock5>\"", keep.join(" "))
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn call(app: &App, name: &str, args: &Value) -> R<String> {
    let write = app.store.get().mcp_write;
    let text = |key: &str| args[key].as_str().unwrap_or_default().to_string();
    if TOOLS.iter().any(|t| t.0 == name && t.3) && !write {
        return Err("Changes are switched off in Dock5 (AI page).".into());
    }
    // Tools name a server; point Dock5's file and log commands at it without changing the selection.
    let server = || {
        let wanted = text("server");
        app.store
            .get()
            .servers
            .into_iter()
            .find(|s| s.name.eq_ignore_ascii_case(&wanted))
            .ok_or_else(|| format!("No server called '{wanted}'."))
    };
    match name {
        "guide" => {
            let topic = text("topic");
            GUIDES.iter().find(|g| g.0 == topic).map(|g| g.1.to_string()).ok_or_else(|| "The topics are ai, dock5, basics and tebex.".into())
        }
        "list_servers" => Ok(serde_json::to_string(&crate::profile::all(app)).map_err(err)?.split("data:image").next().map(|_| {
            let mut all = serde_json::to_value(crate::profile::all(app)).unwrap_or_default();
            all.as_array_mut().into_iter().flatten().for_each(|s| {
                s.as_object_mut().map(|o| o.remove("logo"));
            });
            all.to_string()
        }).unwrap_or_default()),
        "server_log" => Ok(crate::services::logs(app, &server()?.key()).into_iter().rev().take(200).rev().map(|l| redact_pin(&l)).collect::<Vec<_>>().join("\n")),
        "list_databases" => Ok(serde_json::to_string(&crate::dbadmin::overview(app)?).map_err(err)?),
        "query_database" => {
            let server = server()?;
            let port = app.store.get().db_port_for(&server);
            crate::services::start_database_at(app, port)?;
            query(app, port, &server.db, &text("sql"), write)
        }
        "start_server" => crate::services::fx_start_for(app, &server()?).map(|()| "Starting.".into()),
        "stop_server" => {
            crate::services::stop_key(app, &server()?.key());
            Ok("Stopped.".into())
        }
        "list_files" | "read_file" | "write_file" | "create_folder" => {
            let store = app.store.for_server(&server()?);
            let path = text("path");
            match name {
                "list_files" => serde_json::to_string(&crate::explorer::list(&store, &path)?).map_err(err),
                "read_file" => {
                    let content = crate::explorer::read(&store, &path)?;
                    Ok(if path.to_lowercase().contains(".cfg") { redact(&content) } else { content })
                }
                "write_file" => crate::explorer::write(&store, &path, &text("content")).map(|()| "Saved.".into()),
                _ => crate::explorer::create(&store, &path, true).map(|()| "Created.".into()),
            }
        }
        _ => Err("Unknown tool.".into()),
    }
}

fn redact_pin(line: &str) -> String {
    match line.split_once("PIN to add a new master account:") {
        Some((start, _)) => format!("{start}PIN <hidden>"),
        None => line.to_string(),
    }
}

/// Read-only queries run as a database user that can only read, so the database
/// itself enforces it rather than a check of the SQL text.
fn query(app: &App, port: u16, db: &str, sql: &str, write: bool) -> R<String> {
    let mut settings = app.store.get().on(port);
    let db = (!db.is_empty()).then_some(db);
    let mut conn = if write {
        database::connect(&settings, db)?
    } else {
        let password = secret(&app.store.dir, "mcp_db_password")?;
        let mut root = database::connect(&settings, None)?;
        for statement in [
            format!("CREATE USER IF NOT EXISTS 'dock5_ai'@'localhost' IDENTIFIED BY '{password}'"),
            format!("ALTER USER 'dock5_ai'@'localhost' IDENTIFIED BY '{password}'"),
            "GRANT SELECT, SHOW VIEW ON *.* TO 'dock5_ai'@'localhost'".to_string(),
        ] {
            root.query_drop(statement).map_err(err)?;
        }
        settings.db_password = password;
        database::connect_as(&settings, "dock5_ai", db)?
    };
    let grids = database::run(&mut conn, sql)?;
    serde_json::to_string(&grids).map_err(err)
}

/// Returns the reply to a JSON-RPC message, or nothing for notifications.
fn answer(app: &App, message: &Value) -> Option<Value> {
    let id = message.get("id")?.clone();
    let params = &message["params"];
    let result = match message["method"].as_str().unwrap_or_default() {
        "initialize" => Ok(json!({
            "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "dock5", "version": env!("CARGO_PKG_VERSION") },
            // Read by the assistant when it connects.
            "instructions": GUIDES[0].1,
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(tools(app.store.get().mcp_write)),
        "tools/call" => {
            let outcome = call(app, params["name"].as_str().unwrap_or_default(), &params["arguments"]);
            let failed = outcome.is_err();
            Ok(json!({ "content": [{ "type": "text", "text": outcome.unwrap_or_else(|e| e) }], "isError": failed }))
        }
        _ => Err(json!({ "code": -32601, "message": "Method not found" })),
    };
    Some(match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_secrets_from_configs() {
        let cfg = "sv_licenseKey \"cfxk_abc\"\nset mysql_connection_string \"mysql://root:pw@x/db\"\nsv_maxclients 8\nrcon_password hunter2";
        let out = redact(cfg);
        assert!(!out.contains("cfxk_abc") && !out.contains("root:pw"));
        assert!(out.contains("sv_maxclients 8"));
    }
}
