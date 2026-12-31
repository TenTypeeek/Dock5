use crate::settings::Store;
use crate::{err, R};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[derive(Serialize, Debug)]
pub struct Resource {
    name: String,
    path: String,
    category: String,
    enabled: bool,
    version: String,
    dependencies: Vec<String>,
    missing: Vec<String>,
    sql: Vec<String>,
}

/// Returns the manifest without Lua comments, so commented-out entries are ignored.
fn strip_comments(src: &str) -> String {
    let mut out = String::new();
    let mut rest = src;
    while let Some(c) = rest.chars().next() {
        if let Some(block) = rest.strip_prefix("--[[") {
            rest = block.find("]]").map_or("", |i| &block[i + 2..]);
        } else if rest.starts_with("--") {
            rest = rest.find('\n').map_or("", |i| &rest[i..]);
        } else if c == '"' || c == '\'' {
            let end = rest[1..].find(c).map_or(rest.len(), |i| i + 2);
            out.push_str(&rest[..end]);
            rest = &rest[end..];
        } else {
            out.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    out
}

fn quoted(s: &str) -> Vec<&str> {
    let mut found = vec![];
    let mut rest = s;
    while let Some(i) = rest.find(['"', '\'']) {
        let q = rest.as_bytes()[i] as char;
        let after = &rest[i + 1..];
        let Some(end) = after.find(q) else { break };
        found.push(&after[..end]);
        rest = &after[end + 1..];
    }
    found
}

/// The strings given to a manifest directive: `name 'a'`, `name('a')` or `name { 'a', 'b' }`.
pub fn directive(src: &str, name: &str) -> Vec<String> {
    let mut found = vec![];
    for (i, _) in src.match_indices(name) {
        let before = src[..i].chars().next_back();
        if before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '\'' || c == '"') {
            continue;
        }
        let rest = src[i + name.len()..].trim_start();
        let rest = rest.strip_prefix('(').unwrap_or(rest).trim_start();
        if let Some(block) = rest.strip_prefix('{') {
            let body = &block[..block.find('}').unwrap_or(block.len())];
            found.extend(quoted(body).into_iter().map(String::from));
        } else if rest.starts_with(['"', '\'']) {
            found.extend(quoted(rest).first().map(|s| s.to_string()));
        }
    }
    found
}

/// Explicit dependencies plus resources referenced as '@name/file'. '/server:...' constraints are skipped.
pub fn dependencies(src: &str) -> Vec<String> {
    let mut deps = directive(src, "dependency");
    deps.extend(directive(src, "dependencies"));
    deps.extend(
        quoted(src)
            .into_iter()
            .filter_map(|s| s.strip_prefix('@')?.split_once('/').map(|(n, _)| n.to_string())),
    );
    deps.retain(|d| !d.starts_with('/'));
    deps.sort();
    deps.dedup();
    deps
}

fn manifest(dir: &Path) -> Option<PathBuf> {
    ["fxmanifest.lua", "__resource.lua"].iter().map(|f| dir.join(f)).find(|p| p.is_file())
}

fn sql_files(dir: &Path, depth: u8, out: &mut Vec<String>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = e.path();
        if path.is_dir() && depth < 2 && e.file_name() != "node_modules" {
            sql_files(&path, depth + 1, out);
        } else if path.extension().is_some_and(|x| x.eq_ignore_ascii_case("sql")) {
            out.push(path.to_string_lossy().into_owned());
        }
    }
}

/// Words of each `ensure`/`start` line in server.cfg.
fn ensured(cfg: &str) -> HashSet<String> {
    cfg.lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            matches!(words.next(), Some("ensure" | "start"))
                .then(|| words.next().map(|w| w.trim_matches('"').to_string()))
                .flatten()
        })
        .collect()
}

fn walk(dir: &Path, category: &[String], on: &HashSet<String>, out: &mut Vec<(Resource, Vec<String>)>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = e.path();
        if !path.is_dir() {
            continue;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        if let Some(file) = manifest(&path) {
            let src = strip_comments(&String::from_utf8_lossy(&std::fs::read(file).unwrap_or_default()));
            let mut sql = vec![];
            sql_files(&path, 0, &mut sql);
            let resource = Resource {
                enabled: on.contains(&name) || category.iter().any(|c| on.contains(c)),
                path: path.to_string_lossy().into_owned(),
                category: category.join("/"),
                version: directive(&src, "version").into_iter().next().unwrap_or_default(),
                dependencies: dependencies(&src),
                missing: vec![],
                sql,
                name,
            };
            out.push((resource, directive(&src, "provide")));
        } else if name.starts_with('[') {
            let mut inner = category.to_vec();
            inner.push(name);
            walk(&path, &inner, on, out);
        }
    }
}

pub fn scan(server: &Path) -> Vec<Resource> {
    let cfg = std::fs::read_to_string(server.join("server.cfg")).unwrap_or_default();
    let mut found = vec![];
    walk(&server.join("resources"), &[], &ensured(&cfg), &mut found);
    let known: HashSet<String> = found
        .iter()
        .flat_map(|(r, provides)| provides.iter().cloned().chain([r.name.clone()]))
        .collect();
    let mut list: Vec<Resource> = found.into_iter().map(|(r, _)| r).collect();
    for r in &mut list {
        r.missing = r.dependencies.iter().filter(|d| !known.contains(*d)).cloned().collect();
    }
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    list
}

/// Adds or removes a resource's own `ensure` line, keeping everything else as it was.
pub fn set_ensure(cfg: &str, name: &str, on: bool) -> String {
    let mut lines: Vec<String> = cfg
        .lines()
        .filter(|l| !ensured(l).contains(name))
        .map(String::from)
        .collect();
    if on {
        lines.push(format!("ensure {name}"));
    }
    lines.join("\n") + "\n"
}

fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

pub fn res_list(store: &Store) -> R<Vec<Resource>> {
    let s = store.get();
    let root = Path::new(&s.server()?.path);
    if !root.join("resources").is_dir() {
        return Err(format!("No resources folder in {}", root.display()));
    }
    Ok(scan(root))
}

pub fn res_toggle(store: &Store, name: String, enabled: bool) -> R<()> {
    let s = store.get();
    let root = Path::new(&s.server()?.path);
    let file = root.join("server.cfg");
    let cfg = std::fs::read_to_string(&file).map_err(|e| format!("Could not read server.cfg: {e}"))?;
    if !enabled {
        let on = ensured(&cfg);
        let found = scan(root).into_iter().find(|r| r.name == name);
        if let Some(cat) = found.and_then(|r| r.category.split('/').find(|c| on.contains(*c)).map(String::from)) {
            return Err(format!("{name} starts through 'ensure {cat}'. Move it out of that folder to disable it."));
        }
    }
    std::fs::write(root.join("server.cfg.bak"), &cfg).map_err(err)?;
    std::fs::write(file, set_ensure(&cfg, &name, enabled)).map_err(err)
}

pub fn res_create(store: &Store, name: String, template: String) -> R<String> {
    if !valid_name(&name) {
        return Err("Use letters, numbers, - and _ only.".into());
    }
    let s = store.get();
    let root = Path::new(&s.server()?.path).join("resources");
    if scan(Path::new(&s.server()?.path)).iter().any(|r| r.name == name) {
        return Err(format!("A resource called {name} already exists."));
    }
    let dir = root.join("[local]").join(&name);
    if dir.exists() {
        return Err(format!("{} already exists.", dir.display()));
    }
    for (file, body) in template_files(&template, &name)? {
        let path = dir.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).map_err(err)?;
        std::fs::write(path, body).map_err(err)?;
    }
    Ok(dir.to_string_lossy().into_owned())
}

fn template_files(template: &str, name: &str) -> R<Vec<(&'static str, String)>> {
    let head = "fx_version 'cerulean'\ngame 'gta5'\nlua54 'yes'\n\nversion '1.0.0'\n\n";
    let scripts = "client_script 'client/main.lua'\nserver_script 'server/main.lua'\n";
    let server = ("server/main.lua", format!("print('{name} started')\n"));
    let client = |body: String| ("client/main.lua", body);
    Ok(match template {
        "lua" => vec![
            ("fxmanifest.lua", format!("{head}{scripts}")),
            client(format!("RegisterCommand('{name}', function()\n    print('Hello from {name}')\nend, false)\n")),
            server,
        ],
        "ox" => vec![
            (
                "fxmanifest.lua",
                format!(
                    "{head}shared_script '@ox_lib/init.lua'\nclient_script 'client/main.lua'\n\
                     server_scripts {{\n    '@oxmysql/lib/MySQL.lua',\n    'server/main.lua',\n}}\n\n\
                     dependencies {{ 'ox_lib', 'oxmysql' }}\n"
                ),
            ),
            client(format!("RegisterCommand('{name}', function()\n    lib.notify({{ description = 'Hello from {name}' }})\nend, false)\n")),
            server,
        ],
        "nui" => vec![
            (
                "fxmanifest.lua",
                format!("{head}{scripts}\nui_page 'web/index.html'\nfiles {{ 'web/index.html', 'web/app.js' }}\n"),
            ),
            client(format!(
                "RegisterCommand('{name}', function()\n    SetNuiFocus(true, true)\n    SendNUIMessage({{ action = 'open' }})\nend, false)\n\n\
                 RegisterNUICallback('close', function(_, cb)\n    SetNuiFocus(false, false)\n    cb({{}})\nend)\n"
            )),
            server,
            (
                "web/index.html",
                format!("<!doctype html>\n<meta charset=\"utf-8\">\n<body hidden>\n  <h1>{name}</h1>\n  <p>Press Escape to close.</p>\n  <script src=\"app.js\"></script>\n</body>\n"),
            ),
            (
                "web/app.js",
                "addEventListener('message', (e) => {\n  if (e.data.action === 'open') document.body.hidden = false;\n});\n\n\
                 addEventListener('keydown', (e) => {\n  if (e.key !== 'Escape') return;\n  document.body.hidden = true;\n  \
                 fetch(`https://${GetParentResourceName()}/close`, { method: 'POST', body: '{}' });\n});\n"
                    .to_string(),
            ),
        ],
        _ => return Err("Unknown template.".into()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_dependencies() {
        let src = strip_comments(
            "-- dependency 'old'\n--[[ '@gone/x.lua' ]]\nshared_script '@ox_lib/init.lua'\n\
             dependencies { '/server:5181', 'oxmysql' }\ndependency 'es_extended'\n",
        );
        assert_eq!(dependencies(&src), ["es_extended", "ox_lib", "oxmysql"]);
    }

    #[test]
    fn toggles_only_its_own_line() {
        let cfg = "# keep\nensure chat\nstart foo\nensure foobar\n";
        assert_eq!(set_ensure(cfg, "foo", false), "# keep\nensure chat\nensure foobar\n");
        assert!(set_ensure(cfg, "new", true).ends_with("ensure foobar\nensure new\n"));
    }

    #[test]
    fn finds_missing_dependencies_and_categories() {
        let root = std::env::temp_dir().join(format!("dock5-scan-{}", std::process::id()));
        let a = root.join("resources/[local]/a");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::write(a.join("fxmanifest.lua"), "dependency 'nope'").unwrap();
        std::fs::write(root.join("server.cfg"), "ensure [local]\n").unwrap();
        let list = scan(&root);
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].enabled);
        assert_eq!(list[0].missing, ["nope"]);
    }

    #[test]
    fn rejects_path_names() {
        assert!(valid_name("my_res-2"));
        assert!(!valid_name("../x"));
        assert!(!valid_name(""));
    }
}
