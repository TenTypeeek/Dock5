//! Lists for the interface to choose from, so things need not be typed.

use crate::{err, App, R};
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct Player {
    license: String,
    name: String,
    seen: u64,
}

/// Everyone txAdmin has seen on the selected server, most recent first.
pub fn known_players(app: &App) -> R<Vec<Player>> {
    let file = PathBuf::from(&app.store.get().server()?.path).join("default/data/playersDB.json");
    let Ok(bytes) = std::fs::read(file) else { return Ok(vec![]) };
    Ok(parse_players(&serde_json::from_slice(&bytes).map_err(err)?))
}

fn parse_players(db: &Value) -> Vec<Player> {
    let mut players: Vec<Player> = db["players"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let license = p["license"].as_str()?.trim_start_matches("license:");
            (!license.is_empty()).then(|| Player {
                license: format!("license:{license}"),
                name: p["displayName"].as_str().unwrap_or("Unknown").to_string(),
                seen: p["tsLastConnection"].as_u64().unwrap_or(0),
            })
        })
        .collect();
    players.sort_by(|a, b| b.seen.cmp(&a.seen));
    players.truncate(500);
    players
}

#[derive(Serialize)]
pub struct Listing {
    /// The folder shown, or empty for the list of drives.
    path: String,
    parent: Option<String>,
    folders: Vec<String>,
    files: Vec<String>,
}

/// Names (never contents) of what is in a folder of this machine, for choosing a path.
pub fn browse(path: &str) -> R<Listing> {
    if path.is_empty() {
        let roots: Vec<String> = if cfg!(windows) {
            ('A'..='Z').map(|d| format!("{d}:\\")).filter(|d| Path::new(d).is_dir()).collect()
        } else {
            vec!["/".into()]
        };
        return Ok(Listing { path: String::new(), parent: None, folders: roots, files: vec![] });
    }
    let dir = Path::new(path);
    if !dir.is_absolute() {
        return Err("Give the full path of a folder.".into());
    }
    let (mut folders, mut files) = (vec![], vec![]);
    for entry in std::fs::read_dir(dir).map_err(err)?.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        if entry.path().is_dir() { folders.push(name) } else { files.push(name) }
    }
    folders.sort_by_key(|n| n.to_lowercase());
    files.sort_by_key(|n| n.to_lowercase());
    let parent = dir.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(Listing { path: dir.to_string_lossy().into_owned(), parent: Some(parent), folders, files })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_players_newest_first() {
        let db = serde_json::json!({ "players": [
            { "license": "aa", "displayName": "Old", "tsLastConnection": 1 },
            { "license": "license:bb", "displayName": "New", "tsLastConnection": 2 },
            { "displayName": "No license" }
        ] });
        let found: Vec<(String, String)> = parse_players(&db).into_iter().map(|p| (p.name, p.license)).collect();
        assert_eq!(found, [("New".into(), "license:bb".into()), ("Old".into(), "license:aa".into())]);
    }

    #[test]
    fn browsing_needs_a_full_path() {
        assert!(browse("relative/folder").is_err());
        assert!(browse("").is_ok_and(|l| !l.folders.is_empty()));
    }
}
