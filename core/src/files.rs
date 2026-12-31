//! The commands behind the Files page: accounts, the SFTP server and WinSCP.

use crate::settings::Server;
use crate::users::{Login, User};
use crate::{access, err, sftp, App, R};
use serde::Serialize;
use serde_json::{json, Value};

/// Starts the SFTP server, or restarts it when its port or visibility changed.
pub fn ensure(app: &App) -> R<()> {
    let s = app.store.get();
    let mut running = app.sftp.lock().unwrap();
    if running.as_ref().is_some_and(|r| r.port == s.sftp_port && r.public == s.sftp_public) {
        return Ok(());
    }
    *running = None; // free the port first
    *running = Some(sftp::start(app.users.clone(), &app.store.dir, s.sftp_port, s.sftp_public)?);
    Ok(())
}

fn current(app: &App) -> R<Server> {
    app.store.get().server().cloned()
}

#[derive(Serialize)]
struct Account {
    name: String,
    grants: Vec<String>,
    write: bool,
}

pub fn info(app: &App) -> Value {
    let problem = ensure(app).err();
    let s = app.store.get();
    let users: Vec<Account> = s
        .server()
        .map(|server| app.users.of(&server.path))
        .unwrap_or_default()
        .into_iter()
        .map(|User { name, grants, write, .. }| Account { name, grants, write })
        .collect();
    json!({ "port": s.sftp_port, "public": s.sftp_public, "problem": problem, "users": users })
}

pub fn add(app: &App, grants: Vec<String>, write: bool) -> R<Login> {
    let server = current(app)?;
    let mut clean = vec![];
    for grant in grants {
        let parts = access::normalize(grant.trim().replace('\\', "/").as_str()).ok_or("That folder name is not allowed.")?;
        // An empty entry would grant everything, so it has to be asked for by name.
        match (grant.trim(), parts.is_empty()) {
            ("/", _) => clean.push(String::new()),
            (_, false) => clean.push(parts.join("/")),
            _ => {}
        }
    }
    if clean.is_empty() {
        return Err("Choose at least one folder or file.".into());
    }
    ensure(app)?;
    let login = app.users.add(&server.path, server.txadmin, clean, write)?;
    app.users.set_data(&server.path, &server.data);
    Ok(login)
}

pub fn remove(app: &App, name: &str) -> R<()> {
    app.users.retain(|u| u.name != name)
}

/// A full-access login for whoever is using Dock5, to hand to WinSCP.
pub fn login(app: &App) -> R<Value> {
    let server = current(app)?;
    let root = server.root()?;
    ensure(app)?;
    let login = app.users.owner(&server.path, server.txadmin)?;
    app.users.set_data(&server.path, &server.data);
    let folder = if root.join("resources").is_dir() { "resources/" } else { "" };
    Ok(json!({ "name": login.name, "password": login.password, "port": app.store.get().sftp_port, "folder": folder }))
}

/// Starts WinSCP on this computer, already signed in and inside `resources`.
pub fn winscp(app: &App) -> R<()> {
    let places = [("LOCALAPPDATA", r"Programs\WinSCP"), ("ProgramFiles(x86)", "WinSCP"), ("ProgramFiles", "WinSCP")];
    let exe = places
        .iter()
        .filter_map(|(var, sub)| std::env::var_os(var).map(|v| std::path::PathBuf::from(v).join(sub).join("WinSCP.exe")))
        .find(|p| p.is_file())
        .ok_or("WinSCP is not installed. Get it from winscp.net, then try again.")?;
    let l = login(app)?;
    let text = |key: &str| l[key].as_str().unwrap_or_default().to_string();
    let url = format!("sftp://{}:{}@127.0.0.1:{}/{}", text("name"), text("password"), l["port"], text("folder"));
    std::process::Command::new(exe).arg(url).spawn().map_err(err)?;
    Ok(())
}
