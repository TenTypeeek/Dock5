//! The Discord status players show while on a server: a small resource Dock5 adds
//! to each server. It is on by default, mentioning Dock5, and each server can
//! change the words or turn it off under Server settings.

use crate::settings::{Presence, Server};
use crate::{err, R};
use std::fs;
use std::path::Path;

const RESOURCE: &str = "dock5_presence";
/// Dock5's Discord application, whose uploaded logo is called `dock5`.
const DEFAULT_APP: &str = "1588344344170205259";
const DEFAULT_IMAGE: &str = "dock5";
const DEFAULT_BUTTON: &str = "Get Dock5";
const DEFAULT_LINK: &str = "https://github.com/TenTypeeek/Dock5";

const MANIFEST: &str = "fx_version 'cerulean'\ngame 'gta5'\n\nclient_script 'client.lua'\nfile 'presence.json'\n";
/// Reads its words from a file, so nothing typed in Dock5 is ever run as code.
const CLIENT: &str = r#"-- Written by Dock5. Change it under Server settings; edits here are overwritten.
local config = json.decode(LoadResourceFile(GetCurrentResourceName(), 'presence.json'))

CreateThread(function()
    while true do
        if config.app ~= '' then SetDiscordAppId(config.app) end
        if config.image ~= '' then SetDiscordRichPresenceAsset(config.image) end
        SetRichPresence(config.text)
        if config.button ~= '' then SetDiscordRichPresenceAction(0, config.button, config.link) end
        Wait(60000)
    end
end)
"#;

pub fn check(p: &Presence) -> R<()> {
    let short = |v: &str, max: usize| v.chars().count() <= max && !v.contains(['\n', '\r']);
    if !short(&p.text, 128) || !short(&p.button, 31) || !short(&p.image, 64) || !short(&p.link, 256) {
        return Err("A Discord status field is too long.".into());
    }
    if !p.app_id.chars().all(|c| c.is_ascii_digit()) || p.app_id.len() > 25 {
        return Err("The Discord application ID is a number.".into());
    }
    if !p.link.is_empty() && !p.link.starts_with("https://") {
        return Err("The button's link has to start with https://".into());
    }
    Ok(())
}

/// What players see. With nothing filled in it is Dock5's own line; once anything
/// is, only what was filled in shows.
fn shown(p: &Presence, server: &str) -> serde_json::Value {
    let default_text = format!("Playing on {server} | Powered by Dock5");
    let untouched = [&p.text, &p.app_id, &p.image, &p.button, &p.link].iter().all(|v| v.is_empty());
    let pick = |value: &str, default: &str| if untouched { default.to_string() } else { value.to_string() };
    let (button, link) = (pick(&p.button, DEFAULT_BUTTON), pick(&p.link, DEFAULT_LINK));
    let both = !button.is_empty() && !link.is_empty();
    serde_json::json!({
        "text": if p.text.is_empty() { &default_text } else { &p.text },
        "app": pick(&p.app_id, DEFAULT_APP),
        "image": pick(&p.image, DEFAULT_IMAGE),
        "button": if both { button } else { String::new() },
        "link": if both { link } else { String::new() },
    })
}

/// Whether a server.cfg line starts this resource, even if switched off with a comment.
fn starts_it(line: &str) -> bool {
    let words: Vec<&str> = line.trim_start_matches(['#', '/', ' ', '\t']).split_whitespace().collect();
    matches!(words.as_slice(), [command, name, ..] if (command.eq_ignore_ascii_case("ensure") || command.eq_ignore_ascii_case("start")) && name.trim_matches('"') == RESOURCE)
}

/// Puts the server's files in line with its setting. `changed` means the user just
/// saved it; otherwise a line they switched off in server.cfg stays off.
pub fn apply(server: &Server, changed: bool) -> R<()> {
    // Nothing to do until txAdmin has set the server up.
    let Ok(root) = server.root() else { return Ok(()) };
    write_into(&root, &server.name, &server.presence, changed)
}

fn write_into(root: &Path, server: &str, p: &Presence, changed: bool) -> R<()> {
    let folder = root.join("resources").join("[dock5]").join(RESOURCE);
    let file = root.join("server.cfg");
    let cfg = fs::read_to_string(&file).map_err(err)?;
    let kept: String = cfg.split_inclusive('\n').filter(|l| !starts_it(l)).collect();
    let next = if p.off {
        if folder.join("presence.json").is_file() {
            fs::remove_dir_all(&folder).map_err(err)?;
        }
        kept
    } else {
        fs::create_dir_all(&folder).map_err(err)?;
        for (name, text) in [("fxmanifest.lua", MANIFEST.to_string()), ("client.lua", CLIENT.to_string()), ("presence.json", shown(p, server).to_string())] {
            fs::write(folder.join(name), text).map_err(err)?;
        }
        if !changed && cfg.lines().any(starts_it) {
            return Ok(());
        }
        let gap = if kept.is_empty() || kept.ends_with('\n') { "" } else { "\n" };
        format!("{kept}{gap}ensure {RESOURCE}\n")
    };
    if next != cfg {
        fs::write(file, next).map_err(err)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_added_once_can_be_customised_and_is_removed_when_off() {
        let root = std::env::temp_dir().join(format!("dock5-presence-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("server.cfg"), "sv_maxclients 8\nensure chat").unwrap();
        let cfg = || fs::read_to_string(root.join("server.cfg")).unwrap();
        let json = || fs::read_to_string(root.join("resources/[dock5]/dock5_presence/presence.json")).unwrap();

        let mut p = Presence::default();
        write_into(&root, "My City", &p, false).unwrap();
        write_into(&root, "My City", &p, false).unwrap();
        assert_eq!(cfg(), "sv_maxclients 8\nensure chat\nensure dock5_presence\n");
        for expected in ["Playing on My City | Powered by Dock5", DEFAULT_APP, "\"image\":\"dock5\"", DEFAULT_LINK] {
            assert!(json().contains(expected), "missing {expected}");
        }

        p.text = "My own words \"); os.exit() --".into();
        write_into(&root, "My City", &p, true).unwrap();
        assert!(!json().contains(DEFAULT_LINK), "a customised status carries no Dock5 button");

        fs::write(root.join("server.cfg"), "# ensure dock5_presence\nensure chat\n").unwrap();
        write_into(&root, "My City", &p, false).unwrap();
        assert_eq!(cfg(), "# ensure dock5_presence\nensure chat\n", "switched off by hand stays off");

        p.off = true;
        write_into(&root, "My City", &p, true).unwrap();
        assert_eq!(cfg(), "ensure chat\n");
        assert!(!root.join("resources/[dock5]/dock5_presence").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_bad_values() {
        assert!(check(&Presence { app_id: "abc".into(), ..Presence::default() }).is_err());
        assert!(check(&Presence { link: "javascript:x".into(), ..Presence::default() }).is_err());
        assert!(check(&Presence::default()).is_ok());
    }
}
