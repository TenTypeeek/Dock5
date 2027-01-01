//! Warns when incoming traffic looks like a flood. It only watches: stopping an
//! attack is a job for the hosting provider or a firewall in front of the machine.

use serde::Serialize;

/// Traffic below these is never called an attack, however quiet the machine usually is.
const PACKET_FLOOR: f64 = 15_000.0; // packets per second
const BYTE_FLOOR: f64 = 12_500_000.0; // 100 Mbit per second
const HALF_OPEN_FLOOR: u64 = 200;
/// How far above normal traffic has to be.
const SPIKE: f64 = 8.0;
/// A download or normal play sends something back for every few packets. A flood
/// arrives far faster than the machine answers.
const UNANSWERED: f64 = 5.0;
/// Readings in a row before the warning appears, and calm ones before it goes.
const RAISE_AFTER: u8 = 2;
const CLEAR_AFTER: u8 = 3;

#[derive(Default, Clone, Copy)]
pub struct Sample {
    pub packets: f64,
    pub bytes: f64,
    /// Packets going out per second.
    pub answered: f64,
    /// TCP connections opened but never completed (Linux only).
    pub half_open: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Attack {
    pub reason: String,
}

#[derive(Default)]
pub struct Shield {
    normal: Sample,
    high: u8,
    calm: u8,
    attack: Option<Attack>,
}

fn suspicious(normal: &Sample, now: &Sample) -> Option<String> {
    if now.half_open >= HALF_OPEN_FLOOR {
        Some(format!("{} half-open connections, which points to a SYN flood", now.half_open))
    } else if now.packets < now.answered * UNANSWERED {
        None
    } else if now.packets >= PACKET_FLOOR.max(normal.packets * SPIKE) {
        Some(format!("{:.0} packets a second coming in", now.packets))
    } else if now.bytes >= BYTE_FLOOR.max(normal.bytes * SPIKE) {
        Some(format!("{:.0} Mbit a second coming in", now.bytes * 8.0 / 1_000_000.0))
    } else {
        None
    }
}

impl Shield {
    pub fn read(&mut self, now: Sample) -> Option<Attack> {
        match suspicious(&self.normal, &now) {
            Some(reason) => {
                self.calm = 0;
                self.high = self.high.saturating_add(1);
                if self.high >= RAISE_AFTER {
                    self.attack = Some(Attack { reason });
                }
            }
            None => {
                self.high = 0;
                self.calm = self.calm.saturating_add(1);
                if self.calm >= CLEAR_AFTER {
                    self.attack = None;
                }
                // Learn what normal looks like, but never from suspicious readings.
                self.normal.packets += (now.packets - self.normal.packets) * 0.05;
                self.normal.bytes += (now.bytes - self.normal.bytes) * 0.05;
            }
        }
        self.attack.clone()
    }
}

/// Connections in SYN_RECV, from the kernel's table.
pub fn half_open() -> u64 {
    if !cfg!(target_os = "linux") {
        return 0;
    }
    ["/proc/net/tcp", "/proc/net/tcp6"]
        .iter()
        .filter_map(|f| std::fs::read_to_string(f).ok())
        .map(|t| t.lines().skip(1).filter(|l| l.split_whitespace().nth(3) == Some("03")).count() as u64)
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packets(n: f64) -> Sample {
        Sample { packets: n, ..Sample::default() }
    }

    #[test]
    fn warns_on_a_lasting_flood_and_recovers() {
        let mut shield = Shield::default();
        for _ in 0..20 {
            assert_eq!(shield.read(packets(2_000.0)), None);
        }
        // One burst is not enough.
        assert_eq!(shield.read(packets(90_000.0)), None);
        assert!(shield.read(packets(90_000.0)).is_some());
        assert!(shield.read(packets(2_000.0)).is_some());
        assert!(shield.read(packets(2_000.0)).is_some());
        assert_eq!(shield.read(packets(2_000.0)), None);
    }

    #[test]
    fn a_big_download_is_not_an_attack() {
        let mut shield = Shield::default();
        let download = Sample { packets: 70_000.0, bytes: 100_000_000.0, answered: 30_000.0, half_open: 0 };
        for _ in 0..10 {
            assert_eq!(shield.read(download), None);
        }
    }

    #[test]
    fn normal_busy_traffic_is_left_alone() {
        let mut shield = Shield::default();
        for _ in 0..50 {
            assert_eq!(shield.read(packets(14_000.0)), None);
        }
        let syn = Sample { half_open: 500, ..Sample::default() };
        shield.read(syn);
        assert!(shield.read(syn).unwrap().reason.contains("SYN"));
    }
}
