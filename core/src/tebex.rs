//! Selling things through Tebex: the store key in server.cfg, and a small resource
//! Dock5 adds to the server that hands out what was bought.
//!
//! Tebex runs a console command for each purchase. The resource writes it down
//! first and gives it out when the player is in the server, so nothing paid for is
//! lost to a player being offline, a full inventory or a restart.

use crate::settings::Server;
use crate::{database, err, App, R};
use mysql::prelude::Queryable;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const RESOURCE: &str = "dock5_store";
const KEY: &str = "sv_tebexSecret";

const MANIFEST: &str = "fx_version 'cerulean'\ngame 'gta5'\n\nserver_scripts { 'custom.lua', 'server.lua' }\n";
const SERVER: &str = include_str!("store/server.lua");
const CUSTOM: &str = include_str!("store/custom.lua");

/// One thing a reward gives.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Grant {
    /// "money", "item" or "custom".
    pub kind: String,
    /// The money account, the item's name, or the function in custom.lua.
    pub name: String,
    pub amount: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Reward {
    pub id: String,
    pub give: Vec<Grant>,
}

#[derive(Serialize)]
pub struct State {
    /// txAdmin has set the server up, so there is a server.cfg.
    ready: bool,
    /// The key itself is never sent back.
    secret: bool,
    installed: bool,
    framework: Option<&'static str>,
    ox_inventory: bool,
    rewards: Vec<Reward>,
    /// Item names found on this server, to choose from.
    items: Vec<String>,
    /// Functions found in custom.lua, to choose from.
    custom: Vec<String>,
}

fn folder(root: &Path) -> PathBuf {
    root.join("resources").join("[dock5]").join(RESOURCE)
}

/// The folder of a resource, looking inside [category] folders.
fn find_resource(dir: &Path, name: &str, depth: u8) -> Option<PathBuf> {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let Ok(own) = entry.file_name().into_string() else { continue };
        if !path.is_dir() {
            continue;
        }
        if own == name {
            return Some(path);
        }
        if own.starts_with('[') && depth < 3 {
            if let Some(found) = find_resource(&path, name, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

fn word(text: &str, max: usize) -> bool {
    !text.is_empty() && text.len() <= max && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The names of the `['name'] = {` and `name = {` entries of a Lua item list.
fn lua_keys(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            // Only entries of the outer table, which sit one step in.
            let indent = line.len() - line.trim_start_matches([' ', '\t']).len();
            if indent == 0 || (indent > 4 && !line.starts_with('\t')) || line.starts_with("\t\t") {
                return None;
            }
            let (key, value) = line.trim().split_once('=')?;
            if !value.trim_start().starts_with('{') {
                return None;
            }
            let key = key.trim().trim_start_matches('[').trim_end_matches(']').trim_matches(['\'', '"']);
            word(key, 64).then(|| key.to_string())
        })
        .collect()
}

/// The functions custom.lua defines, as `Custom.name` or `Custom['name']`.
fn custom_names(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            let rest = line.strip_prefix("function ").unwrap_or(line).strip_prefix("Custom")?;
            let name = match rest.strip_prefix('.') {
                Some(dotted) => dotted.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').next()?,
                None => rest.strip_prefix('[')?.trim_start_matches(['\'', '"']).split(['\'', '"']).next()?,
            };
            word(name, 64).then(|| name.to_string())
        })
        .collect()
}

/// The line that sets the key, unless it is commented out.
fn sets_key(line: &str) -> bool {
    let mut words = line.split_whitespace();
    let first = words.next().unwrap_or_default();
    let name = if matches!(first.to_ascii_lowercase().as_str(), "set" | "sets" | "setr") { words.next().unwrap_or_default() } else { first };
    name.eq_ignore_ascii_case(KEY)
}

/// server.cfg with the key at the bottom, where Cfx.re asks for it. Empty takes it out.
fn with_key(cfg: &str, secret: &str) -> String {
    let mut out: String = cfg.split_inclusive('\n').filter(|l| !sets_key(l)).collect();
    if !secret.is_empty() {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&format!("{KEY} \"{secret}\"\n"));
    }
    out
}

fn write_cfg(root: &Path, old: &str, next: &str) -> R<()> {
    if old == next {
        return Ok(());
    }
    fs::write(root.join("server.cfg.bak"), old).map_err(err)?;
    fs::write(root.join("server.cfg"), next).map_err(err)
}

pub fn set_secret(app: &App, secret: &str) -> R<()> {
    let secret = secret.trim();
    if !secret.is_empty() && !word(secret, 128) {
        return Err("That is not a Tebex secret key. Copy only the key itself from Tebex.".into());
    }
    let root = app.store.get().server()?.root()?;
    let cfg = fs::read_to_string(root.join("server.cfg")).map_err(err)?;
    write_cfg(&root, &cfg, &with_key(&cfg, secret))
}

fn check(rewards: &[Reward]) -> R<()> {
    if rewards.len() > 100 {
        return Err("That is more rewards than Dock5 handles.".into());
    }
    for (i, r) in rewards.iter().enumerate() {
        if !word(&r.id, 32) {
            return Err("Name each reward with up to 32 letters, numbers, _ or -, without spaces.".into());
        }
        if rewards[..i].iter().any(|other| other.id == r.id) {
            return Err(format!("There are two rewards called {}.", r.id));
        }
        if r.give.is_empty() || r.give.len() > 30 {
            return Err(format!("Give {} between 1 and 30 things.", r.id));
        }
        for g in &r.give {
            let known = match g.kind.as_str() {
                "money" => matches!(g.name.as_str(), "cash" | "bank"),
                "item" | "custom" => word(&g.name, 64),
                _ => false,
            };
            if !known || g.amount == 0 || g.amount > 100_000_000 {
                return Err(format!("Check what {} gives: pick a name and an amount of at least 1.", r.id));
            }
        }
    }
    Ok(())
}

/// Writes the resource. custom.lua is the user's own and is only written when missing;
/// deliveries.json, which the server writes, is never touched.
fn write_resource(root: &Path, rewards: &[Reward]) -> R<()> {
    let dir = folder(root);
    fs::create_dir_all(&dir).map_err(err)?;
    let list = serde_json::to_string_pretty(rewards).map_err(err)?;
    for (name, text) in [("fxmanifest.lua", MANIFEST), ("server.lua", SERVER), ("rewards.json", &list)] {
        fs::write(dir.join(name), text).map_err(err)?;
    }
    if !dir.join("custom.lua").exists() {
        fs::write(dir.join("custom.lua"), CUSTOM).map_err(err)?;
    }
    let cfg = fs::read_to_string(root.join("server.cfg")).map_err(err)?;
    let line = format!("ensure {RESOURCE}");
    // A line switched off by hand stays off.
    if !cfg.lines().any(|l| l.trim_start_matches(['#', '/', ' ', '\t']).trim_end() == line) {
        let gap = if cfg.is_empty() || cfg.ends_with('\n') { "" } else { "\n" };
        write_cfg(root, &cfg, &format!("{cfg}{gap}{line}\n"))?;
    }
    Ok(())
}

pub fn save(app: &App, rewards: Vec<Reward>) -> R<()> {
    check(&rewards)?;
    write_resource(&app.store.get().server()?.root()?, &rewards)
}

/// Brings the scripts of an installed store up to this version of Dock5.
pub fn refresh(server: &Server) -> R<()> {
    let dir = folder(&server.root()?);
    if !dir.join("server.lua").is_file() {
        return Ok(());
    }
    for (name, text) in [("fxmanifest.lua", MANIFEST), ("server.lua", SERVER)] {
        fs::write(dir.join(name), text).map_err(err)?;
    }
    Ok(())
}

/// A list from a file the resource writes. Lua writes an empty one in either shape.
fn list(value: &serde_json::Value) -> Vec<serde_json::Value> {
    value.as_array().cloned().unwrap_or_default()
}

fn json_file(path: PathBuf) -> serde_json::Value {
    fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// What was bought: still waiting, and recently handed over.
pub fn purchases(app: &App) -> R<serde_json::Value> {
    let dir = folder(&app.store.get().server()?.root()?);
    let data = json_file(dir.join("deliveries.json"));
    let edits = list(&json_file(dir.join("edits.json")));
    let mut waiting = list(&data["pending"]);
    // A change the server has not picked up yet is shown as already made.
    for entry in &mut waiting {
        if let Some(edit) = edits.iter().find(|e| e["key"] == entry["key"]) {
            entry["give"] = edit["give"].clone();
            entry["changed"] = true.into();
        }
    }
    let mut history = list(&data["history"]);
    history.reverse();
    Ok(serde_json::json!({ "waiting": waiting, "delivered": history }))
}

/// Replaces what a waiting purchase will give; nothing at all cancels it. The
/// server owns deliveries.json, so the change is left for it to pick up.
pub fn edit(app: &App, key: String, give: Vec<Grant>) -> R<()> {
    if !give.is_empty() {
        check(&[Reward { id: "edit".into(), give: give.clone() }])?;
    }
    let dir = folder(&app.store.get().server()?.root()?);
    let data = json_file(dir.join("deliveries.json"));
    if !list(&data["pending"]).iter().any(|e| e["key"] == key.as_str()) {
        return Err("That purchase is no longer waiting.".into());
    }
    let mut edits = list(&json_file(dir.join("edits.json")));
    edits.retain(|e| e["key"] != key.as_str());
    edits.push(serde_json::json!({ "key": key, "give": give }));
    fs::write(dir.join("edits.json"), serde_json::to_string(&edits).map_err(err)?).map_err(err)
}

/// ESX keeps its items in the database.
fn database_items(app: &App) -> Vec<String> {
    let s = app.store.get();
    let Ok(server) = s.server() else { return vec![] };
    database::connect(&s.active_db(), Some(&server.db))
        .ok()
        .and_then(|mut db| db.query("SELECT name FROM items LIMIT 5000").ok())
        .unwrap_or_default()
}

pub fn state(app: &App) -> R<State> {
    let s = app.store.get();
    let Ok(root) = s.server()?.root() else {
        return Ok(State { ready: false, secret: false, installed: false, framework: None, ox_inventory: false, rewards: vec![], items: vec![], custom: vec![] });
    };
    let cfg = fs::read_to_string(root.join("server.cfg")).unwrap_or_default();
    let resources = root.join("resources");
    let find = |name: &str| find_resource(&resources, name, 0);
    let framework = [("qbx_core", "Qbox"), ("qb-core", "QBCore"), ("es_extended", "ESX")].into_iter().find(|(r, _)| find(r).is_some()).map(|(_, label)| label);
    let ox = find("ox_inventory");
    let read = |path: PathBuf| fs::read_to_string(path).unwrap_or_default();
    let mut items = match (&ox, framework) {
        (Some(dir), _) => lua_keys(&read(dir.join("data").join("items.lua"))),
        (None, Some("QBCore" | "Qbox")) => find("qb-core").map(|dir| lua_keys(&read(dir.join("shared").join("items.lua")))).unwrap_or_default(),
        (None, Some("ESX")) => database_items(app),
        _ => vec![],
    };
    items.sort();
    items.dedup();
    let dir = folder(&root);
    Ok(State {
        ready: true,
        secret: cfg.lines().any(|l| sets_key(l) && l.split_whitespace().count() > 1),
        installed: dir.join("server.lua").is_file(),
        framework,
        ox_inventory: ox.is_some(),
        rewards: serde_json::from_str(&read(dir.join("rewards.json"))).unwrap_or_default(),
        items,
        custom: custom_names(&fs::read_to_string(dir.join("custom.lua")).unwrap_or_else(|_| CUSTOM.into())),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reward(id: &str, kind: &str, name: &str) -> Reward {
        Reward { id: id.into(), give: vec![Grant { kind: kind.into(), name: name.into(), amount: 1 }] }
    }

    #[test]
    fn puts_the_key_last_and_only_once() {
        let cfg = "set sv_tebexSecret old\nensure chat\n# sv_tebexSecret kept as a note";
        let out = with_key(cfg, "abc123");
        assert_eq!(out, "ensure chat\n# sv_tebexSecret kept as a note\nsv_tebexSecret \"abc123\"\n");
        assert_eq!(with_key(&out, ""), "ensure chat\n# sv_tebexSecret kept as a note\n");
    }

    #[test]
    fn writes_the_resource_and_keeps_what_the_user_wrote() {
        let root = std::env::temp_dir().join(format!("dock5-tebex-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("server.cfg"), "ensure chat").unwrap();
        write_resource(&root, &[reward("starter", "item", "water")]).unwrap();
        fs::write(folder(&root).join("custom.lua"), "mine").unwrap();
        write_resource(&root, &[reward("starter", "money", "cash")]).unwrap();
        assert_eq!(fs::read_to_string(folder(&root).join("custom.lua")).unwrap(), "mine");
        assert_eq!(fs::read_to_string(root.join("server.cfg")).unwrap(), "ensure chat\nensure dock5_store\n");
        assert!(fs::read_to_string(folder(&root).join("rewards.json")).unwrap().contains("cash"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_names_that_could_be_more_than_a_name() {
        assert!(check(&[reward("ok_1", "item", "WEAPON_PISTOL")]).is_ok());
        for bad in [reward("two words", "item", "water"), reward("a", "item", "x\"; os"), reward("a", "money", "gold"), reward("a", "run", "x")] {
            assert!(check(&[bad]).is_err());
        }
        assert!(check(&[reward("a", "item", "x"), reward("a", "item", "y")]).is_err());
    }

    #[test]
    fn reads_item_and_function_names() {
        let ox = "return {\n\t['water'] = {\n\t\tclient = {\n\t\t},\n\t},\n}";
        assert_eq!(lua_keys(ox), ["water"]);
        let qb = "QBShared.Items = {\n    water_bottle = { name = 'water_bottle' },\n    ['id_card'] = {\n        info = {},\n    },\n}";
        assert_eq!(lua_keys(qb), ["water_bottle", "id_card"]);
        assert_eq!(custom_names(CUSTOM), ["announce", "weapon_pistol"]);
        assert_eq!(custom_names("function Custom.car(source)\n-- Custom.no = 1\nCustom['vip'] = f"), ["car", "vip"]);
    }
}
