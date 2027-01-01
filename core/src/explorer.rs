//! The file manager: everything stays inside the selected server's folder.

use crate::access::{self, Level};
use crate::settings::Store;
use crate::{err, R};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

const TEXT_LIMIT: u64 = 2 * 1024 * 1024;
const DOWNLOAD_LIMIT: u64 = 40 * 1024 * 1024;

#[derive(Serialize)]
pub struct Entry {
    name: String,
    dir: bool,
    size: u64,
    modified: u64,
}

fn root(store: &Store) -> R<PathBuf> {
    store.get().server()?.root()
}

/// The path as asked for, after checking that what it really points at is inside the server.
pub(crate) fn inside(store: &Store, path: &str) -> R<(Vec<String>, PathBuf)> {
    let root = root(store)?;
    let parts = access::normalize(path).ok_or("That name is not allowed.")?;
    if access::resolve(&root, &[String::new()], &parts).1 != Level::Full {
        return Err("That path leads outside the server folder.".into());
    }
    let full = parts.iter().fold(root, |p, part| p.join(part));
    Ok((parts, full))
}

/// Like `inside`, for something that will be changed: never the server folder itself.
pub(crate) fn target(store: &Store, path: &str) -> R<PathBuf> {
    let (parts, full) = inside(store, path)?;
    if parts.is_empty() {
        return Err("The server folder itself cannot be changed.".into());
    }
    Ok(full)
}

pub fn list(store: &Store, path: &str) -> R<Vec<Entry>> {
    let (_, dir) = inside(store, path)?;
    let mut entries: Vec<Entry> = fs::read_dir(dir)
        .map_err(err)?
        .flatten()
        .filter_map(|e| {
            let meta = fs::metadata(e.path()).ok()?;
            let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
            Some(Entry { name: e.file_name().into_string().ok()?, dir: meta.is_dir(), size: meta.len(), modified })
        })
        .collect();
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}

/// The size of everything inside a folder. Links are not followed, so nothing is
/// counted twice or from outside, and a huge tree stops at a limit.
fn total(dir: &std::path::Path, left: &mut u32) -> u64 {
    let mut sum = 0;
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        if *left == 0 {
            break;
        }
        *left -= 1;
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            sum += total(&entry.path(), left);
        } else if kind.is_file() {
            sum += entry.metadata().map_or(0, |m| m.len());
        }
    }
    sum
}

#[derive(Serialize)]
pub struct FolderSize {
    name: String,
    size: u64,
    /// Too much to count, so the real size is larger.
    partial: bool,
}

/// How big each folder in `path` is.
pub fn sizes(store: &Store, path: &str) -> R<Vec<FolderSize>> {
    let (_, dir) = inside(store, path)?;
    let mut left = 200_000;
    Ok(fs::read_dir(dir)
        .map_err(err)?
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| {
            let size = total(&e.path(), &mut left);
            Some(FolderSize { name: e.file_name().into_string().ok()?, size, partial: left == 0 })
        })
        .collect())
}

#[derive(Serialize)]
pub struct Found {
    path: String,
    dir: bool,
}

/// Files and folders whose name contains `text`. Links are not followed, and the
/// search stops after enough results or a very large tree.
pub fn search(store: &Store, text: &str) -> R<Vec<Found>> {
    let mut found = vec![];
    let text = text.trim().to_lowercase();
    if !text.is_empty() {
        look(&root(store)?, "", &text, &mut 200_000, &mut found);
    }
    Ok(found)
}

fn look(dir: &std::path::Path, at: &str, text: &str, left: &mut u32, found: &mut Vec<Found>) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        if *left == 0 || found.len() >= 200 {
            return;
        }
        *left -= 1;
        let (Ok(kind), Ok(name)) = (entry.file_type(), entry.file_name().into_string()) else { continue };
        let path = if at.is_empty() { name.clone() } else { format!("{at}/{name}") };
        if name.to_lowercase().contains(text) {
            found.push(Found { path: path.clone(), dir: kind.is_dir() });
        }
        if kind.is_dir() {
            look(&entry.path(), &path, text, left, found);
        }
    }
}

pub fn read(store: &Store, path: &str) -> R<String> {
    let (_, file) = inside(store, path)?;
    if fs::metadata(&file).map_err(err)?.len() > TEXT_LIMIT {
        return Err("Too large to edit here. Download it or use WinSCP.".into());
    }
    String::from_utf8(fs::read(file).map_err(err)?).map_err(|_| "This is not a text file.".into())
}

pub fn write(store: &Store, path: &str, text: &str) -> R<()> {
    fs::write(target(store, path)?, text).map_err(err)
}

pub fn create(store: &Store, path: &str, dir: bool) -> R<()> {
    let full = target(store, path)?;
    if full.exists() {
        return Err("Something with that name already exists.".into());
    }
    if dir {
        fs::create_dir(full).map_err(err)
    } else {
        fs::File::create_new(full).map(|_| ()).map_err(err)
    }
}

pub fn rename(store: &Store, from: &str, to: &str) -> R<()> {
    let (from, to) = (target(store, from)?, target(store, to)?);
    if to.exists() {
        return Err("Something with that name already exists.".into());
    }
    fs::rename(from, to).map_err(err)
}

pub fn delete(store: &Store, path: &str) -> R<()> {
    let full = target(store, path)?;
    // A link is removed as a link; what it points at is left alone.
    let meta = fs::symlink_metadata(&full).map_err(err)?;
    if meta.is_dir() {
        fs::remove_dir_all(full).map_err(err)
    } else {
        fs::remove_file(&full).or_else(|_| fs::remove_dir(&full)).map_err(err)
    }
}

pub fn upload(store: &Store, path: &str, data: &str) -> R<()> {
    let bytes = STANDARD.decode(data).map_err(err)?;
    fs::write(target(store, path)?, bytes).map_err(err)
}

pub fn download(store: &Store, path: &str) -> R<String> {
    let (_, file) = inside(store, path)?;
    if fs::metadata(&file).map_err(err)?.len() > DOWNLOAD_LIMIT {
        return Err("Too large to download here. Use WinSCP.".into());
    }
    Ok(STANDARD.encode(fs::read(file).map_err(err)?))
}

/// The real path of a .sql file in the server, for importing it.
pub fn sql_file(store: &Store, path: &str) -> R<PathBuf> {
    let (_, file) = inside(store, path)?;
    if !file.extension().is_some_and(|x| x.eq_ignore_ascii_case("sql")) {
        return Err("Choose a .sql file.".into());
    }
    Ok(file)
}
