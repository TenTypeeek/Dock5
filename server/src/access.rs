//! What each signed-in person may ask for. The owner may do anything; everyone
//! else only what their permissions list. A command not named here is owner-only,
//! so a new one is closed until someone decides otherwise.

use serde_json::Value;

/// Every permission an account can be given.
pub const PERMISSIONS: [&str; 13] = [
    "control", "console", "files_view", "files_edit", "config", "database_view", "database_edit", "server_settings", "servers", "sftp",
    "updates", "ai", "timeline",
];

#[derive(Debug, PartialEq)]
pub enum Need {
    /// Any signed-in person.
    Nothing,
    /// One of these permissions.
    Any(&'static [&'static str]),
    Owner,
}

/// server.cfg and its backup, which the Config page may use without full file access.
fn is_config(args: &Value) -> bool {
    matches!(args.get("path").and_then(Value::as_str), Some("server.cfg" | "server.cfg.bak"))
}

pub fn need(cmd: &str, args: &Value) -> Need {
    use Need::{Any, Nothing, Owner};
    match cmd {
        "platform" | "get_settings" | "status" | "overview" | "performance" | "clean_up" | "address" | "servers_dir" | "ports_state"
        | "updates_check" | "dock5_info" | "fx_builds" => Nothing,
        "logs" => Any(&["console"]),
        // txadmin_setup hands out the PIN that registers the txAdmin owner.
        "fx_start" | "fx_stop" | "fx_terminate" | "db_start" | "db_stop" | "txadmin_setup" => Any(&["control"]),
        "changes" => Any(&["timeline"]),
        "fm_list" => {
            let resources = args.get("path").and_then(Value::as_str).is_some_and(|p| p == "resources" || p.starts_with("resources/"));
            if resources { Any(&["files_view", "config", "sftp"]) } else { Any(&["files_view", "sftp"]) }
        }
        "fm_read" if is_config(args) => Any(&["files_view", "config"]),
        "fm_write" if is_config(args) => Any(&["files_edit", "config"]),
        "fm_read" | "fm_download" | "fm_sizes" | "fm_search" => Any(&["files_view"]),
        "fm_write" | "fm_create" | "fm_rename" | "fm_delete" | "fm_upload" | "fm_zip" | "fm_unzip" | "upload_logo" => Any(&["files_edit"]),
        // Reading only: free-form SQL can read files on the machine, so it counts as writing.
        "db_overview" | "db_list" | "db_tables" | "db_rows" | "db_backups" => Any(&["database_view", "database_edit"]),
        "db_query" | "db_update" | "db_delete" | "db_create" | "db_rename" | "db_drop" | "db_import" | "db_import_text" | "db_backup" | "db_restore"
        | "db_backup_delete" | "backup_file"
        | "fm_import" => Any(&["database_edit"]),
        "server_save" | "rotate_ports" | "clear_cache" | "set_dev" => Any(&["server_settings"]),
        "create_server" | "delete_server" => Any(&["servers"]),
        "sftp_info" | "sftp_add" | "sftp_reset" | "sftp_remove" | "sftp_login" | "winscp_open" => Any(&["sftp"]),
        "update_artifacts" | "update_txadmin" => Any(&["updates"]),
        // The Store page writes a resource and server.cfg, like the Config page.
        "tebex_state" | "tebex_secret" | "tebex_save" | "tebex_purchases" => Any(&["config"]),
        // Changing what a buyer is owed (tebex_edit) is left to the owner.
        "mcp_info" | "fivem_mcp_state" | "fivem_mcp_install" | "known_players" => Any(&["ai"]),
        _ => Owner,
    }
}

/// The settings someone other than the owner may change, and what each takes.
pub const SHARED_SETTINGS: [(&str, &str); 5] = [
    ("sftp_public", "sftp"),
    ("mcp_enabled", "ai"),
    ("mcp_write", "ai"),
    ("backup_hours", "database_edit"),
    ("backup_keep", "database_edit"),
];

/// Settings that are secrets of the owner's.
pub const HIDDEN_SETTINGS: [&str; 2] = ["db_password", "webhook"];

pub fn allows(owner: bool, permissions: &[String], need: &Need) -> bool {
    match need {
        Need::Nothing => true,
        Need::Any(wanted) => owner || wanted.iter().any(|w| permissions.iter().any(|p| p == w)),
        Need::Owner => owner,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn may(permissions: &[&str], cmd: &str, args: Value) -> bool {
        let permissions: Vec<String> = permissions.iter().map(|p| p.to_string()).collect();
        allows(false, &permissions, &need(cmd, &args))
    }

    #[test]
    fn unknown_and_dock5_wide_commands_are_the_owners() {
        for cmd in ["something_new", "save_settings", "browse", "add_server", "server_folders", "system_update", "test_webhook", "install_fxserver", "db_set_shared"] {
            assert!(!may(&PERMISSIONS, cmd, json!({})), "{cmd}");
            assert!(allows(true, &[], &need(cmd, &json!({}))));
        }
    }

    #[test]
    fn viewing_does_not_let_you_change() {
        let viewer = ["files_view", "database_view", "console"];
        assert!(may(&viewer, "fm_read", json!({ "path": "resources/a.lua" })) && may(&viewer, "db_rows", json!({})));
        for cmd in ["fm_write", "fm_delete", "db_query", "db_update", "fx_stop", "sftp_add", "fx_start"] {
            assert!(!may(&viewer, cmd, json!({ "path": "server.cfg" })), "{cmd}");
        }
    }

    #[test]
    fn config_reaches_only_server_cfg() {
        assert!(may(&["config"], "fm_write", json!({ "path": "server.cfg" })));
        for path in ["resources/x.lua", "server.cfg/../x", "Server.cfg", ""] {
            assert!(!may(&["config"], "fm_write", json!({ "path": path })), "{path}");
        }
    }
}
