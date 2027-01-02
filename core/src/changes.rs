//! A history of what was changed through Dock5, for the timeline. It records what
//! happened and to what, never file contents, SQL text, row values or passwords.

use crate::settings::Settings;
use crate::App;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

const KEEP: usize = 500;

#[derive(Serialize, Deserialize, Clone)]
pub struct Change {
    pub at: u64,
    pub server: String,
    /// "server", "files", "settings", "database" or "access".
    pub kind: String,
    pub text: String,
}

/// Newest first.
pub fn list(app: &App) -> Vec<Change> {
    let _held = app.history.lock().unwrap();
    read(app)
}

fn read(app: &App) -> Vec<Change> {
    std::fs::read(app.store.dir.join("changes.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn text(a: &Value, name: &str) -> String {
    a.get(name).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// The names of the top-level fields that differ, in words.
fn differing(before: &Settings, after: &Value) -> Vec<String> {
    let before = serde_json::to_value(before).unwrap_or_default();
    let (Some(old), Some(new)) = (before.as_object(), after.as_object()) else { return vec![] };
    new.iter()
        // Switching servers is not a change; the server list has its own entries.
        .filter(|(key, value)| !matches!(key.as_str(), "active" | "owned" | "servers" | "db_shared") && old.get(*key) != Some(value))
        .map(|(key, _)| key.replace('_', " "))
        .collect()
}

/// What a command is about to change, worked out before it runs, or None if it changes nothing worth listing.
pub fn describe(app: &App, cmd: &str, a: &Value) -> Option<Change> {
    let s = app.store.get();
    let (kind, what) = match cmd {
        "fx_start" => ("server", "Server started".to_string()),
        "fx_stop" => ("server", "Server stopped".into()),
        "create_server" => ("server", format!("Server {} created", text(a, "name"))),
        "add_server" => ("server", format!("Added the folder {}", text(a, "folder"))),
        "delete_server" => ("server", format!("Deleted the server at {}", text(a, "path"))),
        "rotate_ports" => ("settings", "New game and txAdmin ports".into()),
        "server_save" => {
            let keys: Vec<String> = a.get("changes").and_then(Value::as_object).map(|o| o.keys().map(|k| k.replace('_', " ")).collect()).unwrap_or_default();
            ("settings", format!("Saved server settings: {}", keys.join(", ")))
        }
        "save_settings" => {
            let keys = differing(&s, a.get("settings")?);
            if keys.is_empty() {
                return None;
            }
            ("settings", format!("Changed {}", keys.join(", ")))
        }
        "update_artifacts" => ("server", format!("Updated FXServer to {}", a.get("build").and_then(Value::as_u64).unwrap_or_default())),
        "update_txadmin" => ("server", "Updated txAdmin".into()),
        "db_backup_delete" => ("database", format!("Deleted a backup of {}", text(a, "db"))),
        "db_restore" => ("database", format!("Restored a backup of {}", text(a, "db"))),
        "full_backup" => ("server", "Made a full backup".into()),
        "full_restore" => ("server", "Restored a full backup".into()),
        "full_delete" => ("server", "Deleted a full backup".into()),
        "push_apply" => ("files", "Pushed to production".into()),
        "push_undo" => ("files", "Undid the last push".into()),
        "library_load" => ("database", "Loaded a backup".into()),
        "library_delete" => ("database", "Deleted a backup".into()),
        "fx_terminate" => ("server", "Server terminated".into()),
        "clear_cache" => ("server", "Cleared the cache".into()),
        "system_update" => ("settings", "Started a Dock5 update".into()),
        "upload_logo" => ("settings", "New server logo".into()),
        "fm_write" => ("files", format!("Edited {}", text(a, "path"))),
        "fm_create" => ("files", format!("Created {}", text(a, "path"))),
        "fm_rename" => ("files", format!("Renamed {} to {}", text(a, "from"), text(a, "to"))),
        "fm_zip" => ("files", format!("Zipped {}", text(a, "path"))),
        "fm_unzip" => ("files", format!("Unzipped {}", text(a, "path"))),
        "fm_delete" => ("files", format!("Deleted {}", text(a, "path"))),
        "fm_upload" => ("files", format!("Uploaded {}", text(a, "path"))),
        "db_create" => ("database", format!("Created the database {}", text(a, "name"))),
        "db_rename" => ("database", format!("Renamed the database {} to {}", text(a, "from"), text(a, "to"))),
        "db_drop" => ("database", format!("Deleted the database {}", text(a, "name"))),
        "db_update" => ("database", format!("Edited a row in {}.{}", text(a, "db"), text(a, "table"))),
        "db_delete" => ("database", format!("Deleted a row from {}.{}", text(a, "db"), text(a, "table"))),
        "db_import" | "db_import_text" | "fm_import" => ("database", format!("Imported SQL into {}", text(a, "db"))),
        "db_query" => {
            let sql = text(a, "sql");
            let changing = sql.split(';').filter_map(|q| q.split_whitespace().next()).map(str::to_uppercase)
                .find(|w| matches!(w.as_str(), "INSERT" | "UPDATE" | "DELETE" | "REPLACE" | "DROP" | "TRUNCATE" | "ALTER" | "CREATE" | "RENAME"))?;
            ("database", format!("Ran {changing} on {}", text(a, "db")))
        }
        "db_set_shared" => ("settings", "Moved databases to different ports".into()),
        "sftp_add" => ("access", "Added an SFTP user".into()),
        "sftp_reset" => ("access", format!("New password for {}", text(a, "name"))),
        "sftp_remove" => ("access", format!("Removed the SFTP user {}", text(a, "name"))),
        "set_dev" => ("settings", if a.get("dev").and_then(Value::as_bool) == Some(true) { "Switched to development".into() } else { "Switched to production".into() }),
        "tebex_edit" => ("settings", "Changed what a purchase gives".into()),
        "tebex_secret" => ("settings", "Changed the Tebex key".into()),
        "tebex_save" => ("files", "Saved the store rewards".into()),
        "fivem_mcp_install" => ("files", "Installed fivem-mcp".into()),
        _ => return None,
    };
    let server = match cmd {
        "create_server" => text(a, "name"),
        "server_save" | "delete_server" => s.servers.iter().find(|x| x.path == text(a, "path")).map(|x| x.name.clone()).unwrap_or_default(),
        _ => s.server().map(|x| x.name.clone()).unwrap_or_default(),
    };
    let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    Some(Change { at, server, kind: kind.into(), text: what })
}

pub fn record(app: &App, change: Change) {
    let _held = app.history.lock().unwrap();
    let mut all = read(app);
    all.insert(0, change);
    all.truncate(KEEP);
    if let Ok(bytes) = serde_json::to_vec(&all) {
        let _ = std::fs::write(app.store.dir.join("changes.json"), bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_values_and_sql_out_of_the_history() {
        let app = crate::App::new(std::env::temp_dir().join("dock5-changes-test"), std::sync::Arc::new(|_, _| {})).unwrap();
        let change = describe(&app, "db_query", &serde_json::json!({ "db": "rp", "sql": "select 1; UPDATE users SET password='hunter2'" })).unwrap();
        assert_eq!(change.text, "Ran UPDATE on rp");
        assert!(describe(&app, "db_query", &serde_json::json!({ "db": "rp", "sql": "SELECT * FROM users" })).is_none());
    }
}
