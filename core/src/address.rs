//! The address other people use to reach this machine. Never `localhost`, which
//! would point them at their own computer.

use crate::settings::Settings;
use serde::Serialize;
use std::net::UdpSocket;

#[derive(Serialize)]
pub struct Address {
    /// What to show: the one set in Settings, otherwise the detected one.
    address: String,
    detected: String,
}

/// The address of the network card that faces the internet. Connecting a UDP
/// socket only picks a route; nothing is sent, and no outside service is asked.
fn detect() -> String {
    UdpSocket::bind("0.0.0.0:0")
        .and_then(|s| s.connect("192.0.2.1:9").map(|()| s))
        .and_then(|s| s.local_addr())
        .map_or_else(|_| "127.0.0.1".into(), |a| a.ip().to_string())
}

/// A host name or IP address, without a scheme, port or anything a command could trip on.
pub fn valid(value: &str) -> bool {
    value.len() <= 253 && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

pub fn get(s: &Settings) -> Address {
    let detected = detect();
    let set = s.public_address.trim();
    let address = if set.is_empty() || !valid(set) { detected.clone() } else { set.to_string() };
    Address { address, detected }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_hosts_only() {
        assert!(valid("play.example.com") && valid("203.0.113.7"));
        assert!(!valid("http://x") && !valid("a b") && !valid("x:30120"));
    }
}
