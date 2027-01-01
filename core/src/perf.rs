//! How busy the machine is, and how much of that each of Dock5's programs uses.

use crate::shield::{self, Attack, Shield};
use crate::App;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::time::Instant;
use sysinfo::{Disks, Networks, Pid, ProcessRefreshKind, ProcessesToUpdate, System};

/// Kept between readings: CPU and network figures are differences since the last one.
pub struct Monitor {
    system: System,
    networks: Networks,
    read_at: Instant,
    shield: Shield,
    attack: Option<Attack>,
}

impl Default for Monitor {
    fn default() -> Self {
        Monitor { system: System::new(), networks: Networks::new_with_refreshed_list(), read_at: Instant::now(), shield: Shield::default(), attack: None }
    }
}

#[derive(Serialize)]
pub struct Usage {
    name: String,
    /// Share of the whole machine, 0 to 100.
    cpu: f32,
    /// The same use counted in cores, as a percentage: 100 is one core fully busy.
    core: f32,
    memory: u64,
}

#[derive(Serialize)]
pub struct Snapshot {
    cpu: f32,
    cores: Vec<f32>,
    memory_used: u64,
    memory_total: u64,
    swap_used: u64,
    swap_total: u64,
    disk_used: u64,
    disk_total: u64,
    /// Bytes per second.
    received: u64,
    sent: u64,
    uptime: u64,
    programs: Vec<Usage>,
    /// Set while incoming traffic looks like a flood.
    attack: Option<Attack>,
}

/// A process and everything it started.
fn tree(root: u32, children: &HashMap<Pid, Vec<Pid>>) -> Vec<Pid> {
    let mut found = vec![Pid::from_u32(root)];
    let mut seen: HashSet<Pid> = found.iter().copied().collect();
    let mut i = 0;
    while i < found.len() {
        for child in children.get(&found[i]).into_iter().flatten() {
            if seen.insert(*child) {
                found.push(*child);
            }
        }
        i += 1;
    }
    found
}

/// Everything a process has started, with when each began so a reused id is not mistaken for it.
pub fn descendants(root: u32) -> Vec<(Pid, u64)> {
    let mut system = System::new();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let mut children: HashMap<Pid, Vec<Pid>> = HashMap::new();
    for (pid, p) in system.processes() {
        if let (None, Some(parent)) = (p.thread_kind(), p.parent()) {
            children.entry(parent).or_default().push(*pid);
        }
    }
    tree(root, &children).into_iter().skip(1).filter_map(|p| Some((p, system.process(p)?.start_time()))).collect()
}

pub fn kill_survivors(found: &[(Pid, u64)]) {
    if found.is_empty() {
        return;
    }
    let mut system = System::new();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    for (pid, started) in found {
        if let Some(p) = system.process(*pid).filter(|p| p.start_time() == *started) {
            p.kill();
        }
    }
}

impl Snapshot {
    /// How full the disk is, and why an attack is suspected, for alerts.
    pub fn disk_and_attack(&self) -> (u64, Option<String>) {
        let used = (self.disk_used * 100).checked_div(self.disk_total).unwrap_or(0);
        (used, self.attack.as_ref().map(|a| a.reason.clone()))
    }
}

pub fn snapshot(app: &App) -> Snapshot {
    let mut m = app.monitor.lock().unwrap();
    let elapsed = m.read_at.elapsed().as_secs_f64();
    let seconds = elapsed.max(0.2);
    m.read_at = Instant::now();
    m.system.refresh_cpu_usage();
    m.system.refresh_memory();
    m.system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_cpu().with_memory());
    m.networks.refresh(true);

    let (received, sent) = m
        .networks
        .iter()
        .filter(|(name, _)| name.as_str() != "lo" && !name.starts_with("Loopback"))
        .fold((0, 0), |(r, s), (_, n)| (r + n.received(), s + n.transmitted()));

    let packets: u64 = m
        .networks
        .iter()
        .filter(|(name, _)| name.as_str() != "lo" && !name.starts_with("Loopback"))
        .map(|(_, n)| n.packets_received())
        .sum();
    let answered: u64 = m
        .networks
        .iter()
        .filter(|(name, _)| name.as_str() != "lo" && !name.starts_with("Loopback"))
        .map(|(_, n)| n.packets_transmitted())
        .sum();
    // Readings very close together (two open windows) are too short to judge, and
    // Dock5's own downloads must not count as an attack.
    if elapsed >= 2.0 && app.job.try_lock().is_ok() {
        let sample = shield::Sample {
            packets: packets as f64 / seconds,
            bytes: received as f64 / seconds,
            answered: answered as f64 / seconds,
            half_open: shield::half_open(),
        };
        m.attack = m.shield.read(sample);
    }

    // The disk that holds the servers: the mount point that matches the most of its path.
    let disks = Disks::new_with_refreshed_list();
    let (disk_used, disk_total) = disks
        .iter()
        .filter(|d| app.servers_dir.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .map_or((0, 0), |d| (d.total_space() - d.available_space(), d.total_space()));

    let mut children: HashMap<Pid, Vec<Pid>> = HashMap::new();
    for (pid, p) in m.system.processes() {
        // Linux lists threads as processes too; their memory is already counted.
        if p.thread_kind().is_none() {
            if let Some(parent) = p.parent() {
                children.entry(parent).or_default().push(*pid);
            }
        }
    }
    let cores: Vec<f32> = m.system.cpus().iter().map(|c| c.cpu_usage()).collect();
    let count = cores.len().max(1) as f32;
    let settings = app.store.get();
    let programs = app
        .services
        .pids()
        .into_iter()
        .map(|(key, pid)| {
            let name = settings
                .servers
                .iter()
                .find(|s| s.key() == key)
                .map(|s| s.name.clone())
                .or_else(|| {
                    let port: u16 = key.strip_prefix("database:")?.parse().ok()?;
                    let owner = settings.servers.iter().find(|s| settings.db_port_for(s) == port && port != settings.db_port);
                    Some(owner.map_or_else(|| "MariaDB".to_string(), |s| format!("MariaDB · {}", s.name)))
                })
                .unwrap_or_default();
            let (cpu, memory) = tree(pid, &children)
                .iter()
                .filter_map(|p| m.system.process(*p))
                .fold((0.0, 0), |(c, mem), p| (c + p.cpu_usage(), mem + p.memory()));
            Usage { name, cpu: (cpu / count).min(100.0), core: cpu, memory }
        })
        .collect();

    Snapshot {
        cpu: m.system.global_cpu_usage(),
        cores,
        memory_used: m.system.used_memory(),
        memory_total: m.system.total_memory(),
        swap_used: m.system.used_swap(),
        swap_total: m.system.total_swap(),
        disk_used,
        disk_total,
        received: (received as f64 / seconds) as u64,
        sent: (sent as f64 / seconds) as u64,
        uptime: System::uptime(),
        programs,
        attack: m.attack.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_grandchildren_without_looping() {
        let p = Pid::from_u32;
        let children = HashMap::from([(p(1), vec![p(2)]), (p(2), vec![p(3), p(1)])]);
        assert_eq!(tree(1, &children), vec![p(1), p(2), p(3)]);
    }
}
