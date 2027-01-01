//! Messages to a Discord channel through a webhook.

use crate::{err, App, R};

/// Only Discord's own webhook addresses, so this can never be pointed at anything else.
pub fn valid(url: &str) -> bool {
    url.is_empty()
        || (url.len() <= 300
            && ["https://discord.com/api/webhooks/", "https://discordapp.com/api/webhooks/"].iter().any(|start| {
                url.strip_prefix(start).is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || "-_/".contains(c)))
            }))
}

/// Posts now and reports whether Discord took it.
pub fn post(url: &str, text: &str) -> R<()> {
    if url.is_empty() || !valid(url) {
        return Err("That is not a Discord webhook address.".into());
    }
    let body = serde_json::json!({ "username": "Dock5", "content": text, "allowed_mentions": { "parse": [] } });
    ureq::post(url).header("User-Agent", "Dock5").send_json(body).map(|_| ()).map_err(err)
}

/// Sends an alert if a webhook is set, without making anything wait for Discord.
pub fn send(app: &App, text: impl Into<String>) {
    let url = app.store.get().webhook;
    if url.is_empty() {
        return;
    }
    let text = text.into();
    std::thread::spawn(move || {
        if let Err(e) = post(&url, &text) {
            eprintln!("The Discord alert could not be sent: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_discord_webhooks_are_accepted() {
        assert!(valid("") && valid("https://discord.com/api/webhooks/123/ab-_c"));
        for bad in ["http://discord.com/api/webhooks/1/a", "https://discord.com.evil.example/api/webhooks/1/a", "https://discord.com/api/webhooks/", "https://discord.com/api/webhooks/1/a?x=@y", "http://127.0.0.1/"] {
            assert!(!valid(bad), "{bad}");
        }
    }
}
