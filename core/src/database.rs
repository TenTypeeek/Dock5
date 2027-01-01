use crate::services::{hidden, tool};
use crate::settings::{Settings, Store};
use crate::{err, R};
use mysql::prelude::Queryable;
use mysql::{Conn, OptsBuilder, Value};
use serde::Serialize;
use serde_json::{json, Value as Json};
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::Stdio;
use std::time::{SystemTime, UNIX_EPOCH};

const PAGE: u64 = 100;
const QUERY_LIMIT: usize = 1000;
const SYSTEM: [&str; 4] = ["information_schema", "performance_schema", "mysql", "sys"];

pub fn connect(s: &Settings, db: Option<&str>) -> R<Conn> {
    connect_as(s, "root", db)
}

pub fn connect_as(s: &Settings, user: &str, db: Option<&str>) -> R<Conn> {
    let opts = OptsBuilder::new()
        .ip_or_hostname(Some("127.0.0.1"))
        .tcp_port(s.db_port)
        .user(Some(user))
        .pass(Some(s.db_password.clone()))
        .db_name(db)
        .prefer_socket(false);
    Conn::new(opts).map_err(|e| format!("Database connection failed: {e}"))
}

/// Sets the root password on a database that was just created without one.
pub fn set_initial_password(s: &Settings) -> R<()> {
    let open = Settings { db_password: String::new(), ..s.clone() };
    let quoted = s.db_password.replace('\\', "\\\\").replace('\'', "\\'");
    connect(&open, None)?.query_drop(format!("SET PASSWORD = PASSWORD('{quoted}')")).map_err(err)
}

pub fn shutdown(s: &Settings) -> R<()> {
    connect(s, None)?.query_drop("SHUTDOWN").map_err(err)
}

/// Quotes a database, table or column name.
pub fn ident(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

fn to_json(v: Value) -> Json {
    match v {
        Value::NULL => Json::Null,
        Value::Bytes(b) => match String::from_utf8(b) {
            Ok(s) => Json::String(s),
            Err(e) => json!(format!("<binary, {} bytes>", e.into_bytes().len())),
        },
        // Sent as text so large ids survive JavaScript's number precision.
        Value::Int(i) => json!(i.to_string()),
        Value::UInt(u) => json!(u.to_string()),
        Value::Float(f) => json!(f.to_string()),
        Value::Double(f) => json!(f.to_string()),
        Value::Date(y, mo, d, h, mi, s, _) => json!(format!("{y:04}-{mo:02}-{d:02} {h:02}:{mi:02}:{s:02}")),
        Value::Time(neg, d, h, mi, s, _) => {
            let sign = if neg { "-" } else { "" };
            json!(format!("{sign}{:02}:{mi:02}:{s:02}", d * 24 + h as u32))
        }
    }
}

#[derive(Serialize)]
pub struct Grid {
    columns: Vec<String>,
    rows: Vec<Vec<Json>>,
    affected: u64,
    truncated: bool,
}

/// Runs one or more statements and returns every result set.
pub fn run(conn: &mut Conn, sql: &str) -> R<Vec<Grid>> {
    let mut result = conn.query_iter(sql).map_err(err)?;
    let mut grids = vec![];
    while let Some(set) = result.iter() {
        let columns: Vec<String> = set.columns().as_ref().iter().map(|c| c.name_str().into_owned()).collect();
        let affected = set.affected_rows();
        let mut rows = vec![];
        let mut truncated = false;
        for row in set {
            let row = row.map_err(err)?;
            if rows.len() < QUERY_LIMIT {
                rows.push(row.unwrap().into_iter().map(to_json).collect());
            } else {
                truncated = true;
            }
        }
        grids.push(Grid { columns, rows, affected, truncated });
    }
    Ok(grids)
}

/// Removes every table and view, keeping the database and who may use it.
pub fn empty(s: &Settings, db: &str) -> R<()> {
    let mut conn = connect(s, Some(db))?;
    let found: Vec<(String, String)> = conn.query("SHOW FULL TABLES").map_err(err)?;
    conn.query_drop("SET FOREIGN_KEY_CHECKS = 0").map_err(err)?;
    for (name, kind) in found {
        let what = if kind == "VIEW" { "VIEW" } else { "TABLE" };
        conn.query_drop(format!("DROP {what} IF EXISTS {}", ident(&name))).map_err(err)?;
    }
    Ok(())
}

pub fn db_list(store: &Store) -> R<Vec<String>> {
    let all: Vec<String> = connect(&store.get().active_db(), None)?.query("SHOW DATABASES").map_err(err)?;
    Ok(all.into_iter().filter(|d| !SYSTEM.contains(&d.as_str())).collect())
}

pub fn create_database(s: &Settings, name: &str) -> R<()> {
    let sql = format!("CREATE DATABASE {} CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci", ident(name));
    connect(s, None)?.query_drop(sql).map_err(err)
}

pub fn db_create(store: &Store, name: String) -> R<()> {
    create_database(&store.get().active_db(), name.trim())
}

pub fn db_tables(store: &Store, db: String) -> R<Vec<String>> {
    connect(&store.get().active_db(), Some(&db))?.query("SHOW TABLES").map_err(err)
}

#[derive(Serialize)]
pub struct Table {
    grid: Grid,
    keys: Vec<String>,
    total: u64,
    page: u64,
}

/// How the rows of a table are ordered and narrowed down, all of it optional.
#[derive(serde::Deserialize, Default)]
pub struct View {
    sort: Option<String>,
    #[serde(default)]
    desc: bool,
    /// Text a row has to contain, in `column` or else in any column.
    #[serde(default)]
    text: String,
    column: Option<String>,
    /// Rows on a page; 100 when not said, and never more than a query returns.
    limit: Option<u64>,
}

/// The WHERE and ORDER BY of a view. Only real column names are used, and the
/// text is passed separately, so this stays safe for those who may only read.
fn view_sql(view: &View, columns: &[String]) -> R<(String, String, Vec<Value>)> {
    let known = |name: &String| columns.contains(name).then(|| ident(name)).ok_or_else(|| format!("There is no column {name}."));
    let (mut filter, mut params) = (String::new(), vec![]);
    if !view.text.is_empty() {
        let searched = match &view.column {
            Some(column) => vec![known(column)?],
            None => columns.iter().map(|c| ident(c)).collect(),
        };
        let like = format!("%{}%", view.text.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        let tests: Vec<String> = searched.iter().map(|c| format!("CAST({c} AS CHAR) LIKE ?")).collect();
        params = vec![Value::from(like); tests.len()];
        filter = format!(" WHERE {}", tests.join(" OR "));
    }
    let order = match &view.sort {
        Some(column) => format!(" ORDER BY {}{}", known(column)?, if view.desc { " DESC" } else { "" }),
        None => String::new(),
    };
    Ok((filter, order, params))
}

pub fn db_rows(store: &Store, db: String, table: String, page: u64, view: View) -> R<Table> {
    let mut conn = connect(&store.get().active_db(), Some(&db))?;
    let keys: Vec<String> = conn
        .exec(
            "SELECT COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE \
             WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY ORDINAL_POSITION",
            (&db, &table),
        )
        .map_err(err)?;
    let columns: Vec<String> = conn
        .exec("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION", (&db, &table))
        .map_err(err)?;
    let (filter, order, params) = view_sql(&view, &columns)?;
    let total: u64 = conn
        .exec_first(format!("SELECT COUNT(*) FROM {}{filter}", ident(&table)), params.clone())
        .map_err(err)?
        .unwrap_or(0);
    let size = view.limit.unwrap_or(PAGE).clamp(1, QUERY_LIMIT as u64);
    let sql = format!("SELECT * FROM {}{filter}{order} LIMIT {size} OFFSET {}", ident(&table), page.saturating_mul(size));
    let found: Vec<mysql::Row> = conn.exec(sql, params).map_err(err)?;
    let rows = found.into_iter().map(|row| row.unwrap().into_iter().map(to_json).collect()).collect();
    let grid = Grid { columns, rows, affected: 0, truncated: false };
    Ok(Table { grid, keys, total, page: size })
}

/// Builds a WHERE clause that matches exactly one row by its primary key.
fn key_clause(key: &[(String, String)]) -> R<(String, Vec<Value>)> {
    if key.is_empty() {
        return Err("This table has no primary key. Edit it with a query instead.".into());
    }
    let clause = key.iter().map(|(c, _)| format!("{} = ?", ident(c))).collect::<Vec<_>>().join(" AND ");
    Ok((clause, key.iter().map(|(_, v)| Value::from(v.as_str())).collect()))
}

/// Changes columns of one row, all at once or not at all.
pub fn db_update(store: &Store, db: String, table: String, key: Vec<(String, String)>, set: Vec<(String, Option<String>)>) -> R<()> {
    let (clause, keys) = key_clause(&key)?;
    if set.is_empty() {
        return Ok(());
    }
    let columns = set.iter().map(|(c, _)| format!("{} = ?", ident(c))).collect::<Vec<_>>().join(", ");
    let mut params: Vec<Value> = set.into_iter().map(|(_, v)| v.map(Value::from).unwrap_or(Value::NULL)).collect();
    params.extend(keys);
    let sql = format!("UPDATE {} SET {columns} WHERE {clause} LIMIT 1", ident(&table));
    connect(&store.get().active_db(), Some(&db))?.exec_drop(sql, params).map_err(err)
}

pub fn db_delete(store: &Store, db: String, table: String, key: Vec<(String, String)>) -> R<()> {
    let (clause, params) = key_clause(&key)?;
    let sql = format!("DELETE FROM {} WHERE {clause} LIMIT 1", ident(&table));
    connect(&store.get().active_db(), Some(&db))?.exec_drop(sql, params).map_err(err)
}

pub fn db_query(store: &Store, db: String, sql: String) -> R<Vec<Grid>> {
    let db = (!db.is_empty()).then_some(db.as_str());
    run(&mut connect(&store.get().active_db(), db)?, &sql)
}

/// Passes SQL on with Windows line endings made plain. Binary mode would otherwise
/// keep the extra character, which breaks DELIMITER lines.
fn unix_lines(from: &mut impl BufRead, to: &mut impl Write) -> std::io::Result<()> {
    let mut line = vec![];
    while from.read_until(b'\n', &mut line)? > 0 {
        if line.ends_with(b"\r\n") {
            line.truncate(line.len() - 2);
            line.push(b'\n');
        }
        to.write_all(&line)?;
        line.clear();
    }
    Ok(())
}

/// Imports through the MariaDB client, which understands DELIMITER and large dumps.
pub fn import_file(s: &Settings, db: &str, file: &Path) -> R<()> {
    let client = tool(&s.mariadb_bin, &["mariadb", "mysql"])?;
    let mut sql = BufReader::new(File::open(file).map_err(err)?);
    let mut child = hidden(client)
        // Binary mode turns off the client's own commands, such as \! which runs a shell,
        // so a .sql file from someone else can only do database things.
        // --no-defaults has to come first.
        .args(["--no-defaults", "--binary-mode", "--protocol=tcp", "--host=127.0.0.1", "--user=root", "--default-character-set=utf8mb4"])
        .arg(format!("--port={}", s.db_port))
        .arg(format!("--database={db}"))
        .env("MYSQL_PWD", &s.db_password)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(err)?;
    let mut input = child.stdin.take().ok_or("The database client takes no input.")?;
    let feeding = std::thread::spawn(move || unix_lines(&mut sql, &mut input));
    let out = child.wait_with_output().map_err(err)?;
    let fed = feeding.join().map_err(|_| "The import stopped unexpectedly.")?;
    if out.status.success() {
        // A file that could not be read to the end was only partly imported.
        fed.map_err(err)?;
        Ok(())
    } else {
        Err(format!("Import failed: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

pub fn db_import(store: &Store, db: String, file: String) -> R<()> {
    import_file(&store.get().active_db(), &db, Path::new(&file))
}

/// Imports SQL uploaded from a browser.
pub fn db_import_text(store: &Store, db: String, sql: String) -> R<()> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(err)?.as_nanos();
    let file = store.dir.join(format!("upload-{stamp}.sql"));
    std::fs::write(&file, sql).map_err(err)?;
    let result = import_file(&store.get().active_db(), &db, &file);
    let _ = std::fs::remove_file(file);
    result
}

pub fn db_backup(store: &Store, db: String) -> R<String> {
    backup(&store.get().active_db(), &store.dir, db)
}

/// A database name as it appears in backup file names.
pub fn file_name_of(db: &str) -> String {
    db.chars().map(|c| if c.is_alphanumeric() { c } else { '_' }).collect()
}

pub fn backup(s: &Settings, data: &Path, db: String) -> R<String> {
    let dump = tool(&s.mariadb_bin, &["mariadb-dump", "mysqldump"])?;
    let dir = data.join("backups");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(err)?.as_secs();
    let safe = file_name_of(&db);
    let file = dir.join(format!("{safe}-{stamp}.sql"));
    let out = hidden(dump)
        .args(["--no-defaults", "--protocol=tcp", "--host=127.0.0.1", "--user=root", "--single-transaction", "--routines", "--events"])
        .arg(format!("--port={}", s.db_port))
        .arg(format!("--result-file={}", file.display()))
        .arg(&db)
        .env("MYSQL_PWD", &s.db_password)
        .output()
        .map_err(err)?;
    if out.status.success() {
        Ok(file.to_string_lossy().into_owned())
    } else {
        let _ = std::fs::remove_file(&file);
        Err(format!("Backup failed: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn views_only_use_real_columns_and_pass_text_apart() {
        let columns = vec!["id".to_string(), "name".to_string()];
        let view = View { sort: Some("name".into()), desc: true, text: "50%_".into(), column: None, limit: None };
        let (filter, order, params) = view_sql(&view, &columns).unwrap();
        assert_eq!(filter, " WHERE CAST(`id` AS CHAR) LIKE ? OR CAST(`name` AS CHAR) LIKE ?");
        assert_eq!(order, " ORDER BY `name` DESC");
        assert_eq!(params, vec![Value::from("%50\\%\\_%"); 2]);
        assert!(view_sql(&View { sort: Some("1; DROP TABLE x".into()), ..View::default() }, &columns).is_err());
    }
}
