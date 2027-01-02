//! Ending a server for good, including copies Dock5 did not start or lost track of.

use crate::settings::Server;
use crate::{err, services, App, R};
use std::ffi::OsString;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// Whether a process was started for the server at `path`. Dock5 sets this variable
/// when it starts txAdmin, and everything txAdmin starts inherits it.
fn belongs(environment: &[OsString], path: &str) -> bool {
    environment.iter().any(|v| v.to_str().and_then(|v| v.strip_prefix("TXHOST_DATA_PATH=")) == Some(path))
}

/// Every running process of a server.
pub fn processes(path: &str) -> Vec<Pid> {
    let mut system = System::new();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_environ(UpdateKind::Always));
    let own = Pid::from_u32(std::process::id());
    system
        .processes()
        .iter()
        // Linux also lists threads; ending the process ends those.
        .filter(|(pid, p)| **pid != own && p.thread_kind().is_none() && belongs(p.environ(), path))
        .map(|(pid, _)| *pid)
        .collect()
}

/// Stops the server by force, keeps it from starting with Dock5, and reports how
/// many left-over processes had to be ended.
pub fn terminate(app: &App, server: &Server) -> R<usize> {
    let _job = app.job.lock().unwrap();
    let mut s = app.store.get();
    if let Some(found) = s.servers.iter_mut().find(|x| x.path == server.path) {
        found.autostart = false;
    }
    app.store.set(s)?;
    services::stop_key(app, &server.key());
    end_leftovers(server)
}

/// Ends whatever is still running for a server and reports how many processes that was.
pub fn end_leftovers(server: &Server) -> R<usize> {
    let left = processes(&server.path);
    let system = {
        let mut system = System::new();
        system.refresh_processes(ProcessesToUpdate::Some(&left), true);
        system
    };
    for pid in &left {
        if let Some(process) = system.process(*pid) {
            process.kill();
        }
    }
    services::wait_until_free(&[server.port, server.txa_port]);
    let stubborn = processes(&server.path).len();
    if stubborn > 0 {
        return Err(err(format!("{stubborn} process(es) of {} could not be ended. They may belong to another user.", server.name)));
    }
    Ok(left.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn finds_only_the_processes_of_that_server() {
        let path = format!("dock5-terminate-test-{}", std::process::id());
        let mut command = if cfg!(windows) { Command::new("ping") } else { Command::new("sleep") };
        command.args(if cfg!(windows) { &["-n", "20", "127.0.0.1"][..] } else { &["20"][..] });
        let mut child = command.env("TXHOST_DATA_PATH", &path).stdout(Stdio::null()).spawn().unwrap();
        let found = processes(&path);
        let other = processes(&format!("{path}-other"));
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(found, [Pid::from_u32(child.id())]);
        assert!(other.is_empty());
    }
}
