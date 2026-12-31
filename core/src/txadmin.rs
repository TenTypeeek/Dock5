//! What Dock5 can tell about a server's txAdmin from the outside: its setup PIN
//! (printed to the console) and whether an account exists yet (admins.json).

use crate::{services, App, R};
use serde::Serialize;
use std::path::Path;

#[derive(Serialize)]
pub struct Setup {
    running: bool,
    registered: bool,
    pin: Option<String>,
    port: u16,
}

/// The newest PIN printed since txAdmin last started.
pub fn find_pin(lines: &[String]) -> Option<String> {
    let start = lines.iter().rposition(|l| l.contains("Starting txAdmin")).unwrap_or(0);
    let digits = |s: &str| Some(s.trim()).filter(|d| d.len() >= 4 && d.len() <= 8 && d.bytes().all(|b| b.is_ascii_digit())).map(String::from);
    let lines = &lines[start..];
    lines.iter().enumerate().rev().find_map(|(i, line)| {
        if let Some((_, rest)) = line.split_once("PIN to add a new master account:") {
            return digits(rest);
        }
        // The boot banner prints the PIN on its own line inside a box.
        if line.contains("Use the PIN below to register") {
            return lines[i + 1..].iter().take(4).find_map(|l| digits(l.rsplit("[tx]").next()?.trim().trim_matches('┃')));
        }
        None
    })
}

pub fn setup(app: &App) -> R<Option<Setup>> {
    let s = app.store.get();
    let Ok(server) = s.server() else { return Ok(None) };
    if !server.txadmin {
        return Ok(None);
    }
    let running = app.services.running(&server.key());
    let registered = Path::new(&server.path).join("admins.json").is_file();
    let pin = (running && !registered).then(|| find_pin(&services::logs(app, &server.key()))).flatten();
    Ok(Some(Setup { running, registered, pin, port: server.txa_port }))
}

/// Opens txAdmin in the default browser (desktop app), with the PIN filled in while unregistered.
pub fn open(app: &App) -> R<()> {
    let Some(state) = setup(app)? else { return Err("This server does not use txAdmin.".into()) };
    let mut url = format!("http://127.0.0.1:{}", state.port);
    if let Some(pin) = state.pin {
        url.push_str(&format!("/addMaster/pin#{pin}"));
    }
    // The address is built from numbers only, so it is safe to hand to the shell.
    let mut cmd = if cfg!(windows) {
        let mut c = services::hidden("cmd");
        c.args(["/C", "start", ""]);
        c
    } else {
        services::hidden("xdg-open")
    };
    cmd.arg(url).spawn().map_err(crate::err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(text: &[&str]) -> Vec<String> {
        text.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn reads_the_pin_from_the_banner_and_later_reminders() {
        let banner = ["[1][tx] Starting txAdmin v8", "[1][tx]  ┃  Use the PIN below to register:  ┃", "[1][tx]  ┃       1234       ┃"];
        assert_eq!(find_pin(&lines(&banner)), Some("1234".into()));
        let mut later = lines(&banner);
        later.push("[2][tx:AdminStore] Use this PIN to add a new master account:  5678".into());
        assert_eq!(find_pin(&later), Some("5678".into()));
    }

    #[test]
    fn ignores_a_pin_from_before_the_last_start() {
        let old = ["[tx:AdminStore] Use this PIN to add a new master account:  1111", "[tx] Starting txAdmin v8"];
        assert_eq!(find_pin(&lines(&old)), None);
    }
}
