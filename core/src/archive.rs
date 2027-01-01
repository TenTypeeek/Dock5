//! Zipping and unzipping in the file manager.

use crate::explorer::{inside, target};
use crate::settings::Store;
use crate::{err, R};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

/// The most that is packed or unpacked, so a small archive cannot fill the disk.
const LIMIT: u64 = 2 * 1024 * 1024 * 1024;
const ENTRIES: usize = 100_000;

/// Packs a file or folder into `<name>.zip` beside it.
pub fn zip(store: &Store, path: &str) -> R<()> {
    let from = target(store, path)?;
    let name = from.file_name().and_then(|n| n.to_str()).ok_or("That name is not allowed.")?.to_string();
    let to = target(store, &format!("{path}.zip"))?;
    pack(&from, &name, &to, LIMIT)
}

fn pack(from: &Path, name: &str, to: &Path, limit: u64) -> R<()> {
    let file = File::create_new(to).map_err(|_| "A zip with that name already exists.".to_string())?;
    let mut writer = ZipWriter::new(file);
    let result = add(&mut writer, from, name, &mut { limit }).and_then(|()| writer.finish().map(|_| ()).map_err(err));
    if result.is_err() {
        let _ = fs::remove_file(to);
    }
    result
}

/// Links are left out, so nothing from outside the server ends up in the zip.
fn add(writer: &mut ZipWriter<File>, from: &Path, name: &str, left: &mut u64) -> R<()> {
    let meta = fs::symlink_metadata(from).map_err(err)?;
    let options = SimpleFileOptions::default().large_file(meta.len() > u64::from(u32::MAX));
    if meta.is_dir() {
        writer.add_directory(name, options).map_err(err)?;
        for entry in fs::read_dir(from).map_err(err)?.flatten() {
            let Ok(child) = entry.file_name().into_string() else { continue };
            add(writer, &entry.path(), &format!("{name}/{child}"), left)?;
        }
    } else if meta.is_file() {
        *left = left.checked_sub(meta.len()).ok_or("Too large to zip here. Use WinSCP.")?;
        writer.start_file(name, options).map_err(err)?;
        io::copy(&mut File::open(from).map_err(err)?, writer).map_err(err)?;
    }
    Ok(())
}

/// Unpacks a zip into a new folder beside it, so nothing is ever overwritten.
pub fn unzip(store: &Store, path: &str) -> R<String> {
    let (_, archive) = inside(store, path)?;
    let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
    let stem = name.len().checked_sub(4).filter(|&at| name.is_char_boundary(at) && name[at..].eq_ignore_ascii_case(".zip"));
    let stem = &name[..stem.ok_or("Choose a .zip file.")?];
    let (_, into) = inside(store, parent)?;
    unpack(&archive, &into, stem, LIMIT, |folder| {
        target(store, &if parent.is_empty() { folder.to_string() } else { format!("{parent}/{folder}") })
    })
}

/// The folder everything in the archive is inside of, if there is just one.
fn top_folder(names: &[(PathBuf, bool)]) -> Option<String> {
    let first = names.first()?.0.components().next()?.as_os_str().to_str()?.to_string();
    let all = names.iter().all(|(path, dir)| path.starts_with(&first) && (*dir || path.components().count() > 1));
    all.then_some(first)
}

fn unpack(archive: &Path, into: &Path, stem: &str, limit: u64, check: impl Fn(&str) -> R<PathBuf>) -> R<String> {
    let mut zip = ZipArchive::new(File::open(archive).map_err(err)?).map_err(|_| "This is not a zip file that can be read.".to_string())?;
    if zip.len() > ENTRIES {
        return Err("Too many files to unzip here. Use WinSCP.".into());
    }
    // Every name is checked before anything is written.
    let mut names = vec![];
    for i in 0..zip.len() {
        let entry = zip.by_index_raw(i).map_err(err)?;
        let path = entry.enclosed_name().ok_or("This zip has a file that points outside it, so nothing was unzipped.")?;
        names.push((path, entry.is_dir()));
    }
    // A zip of one folder becomes that folder, not a folder inside another.
    let top = top_folder(&names);
    let folder = top.clone().unwrap_or_else(|| stem.to_string());
    check(&folder)?;
    let root = into.join(&folder);
    fs::create_dir(&root).map_err(|_| format!("There is already something called {folder}. Rename or move it first."))?;
    let mut left = limit;
    let mut write = || -> R<()> {
        for (i, (path, dir)) in names.iter().enumerate() {
            let path = match &top {
                Some(top) => path.strip_prefix(top).map_err(err)?,
                None => path,
            };
            let to = root.join(path);
            if *dir {
                fs::create_dir_all(&to).map_err(err)?;
                continue;
            }
            fs::create_dir_all(to.parent().unwrap_or(&root)).map_err(err)?;
            let entry = zip.by_index(i).map_err(err)?;
            // Links in an archive are written as ordinary files.
            let mut file = File::create_new(&to).map_err(err)?;
            let copied = io::copy(&mut entry.take(left + 1), &mut file).map_err(err)?;
            left = left.checked_sub(copied).ok_or("Too large to unzip here. Use WinSCP.")?;
        }
        Ok(())
    };
    if let Err(e) = write() {
        let _ = fs::remove_dir_all(&root);
        return Err(e);
    }
    Ok(folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn make(path: &Path, files: &[&str]) {
        let mut zip = ZipWriter::new(File::create(path).unwrap());
        for name in files {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(b"hello").unwrap();
        }
        zip.finish().unwrap();
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dock5-zip-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn unzips_into_a_new_folder_and_never_outside_it() {
        let dir = scratch("unpack");
        let ok = |folder: &str| Ok(PathBuf::from(folder));
        make(&dir.join("a.zip"), &["myres/fxmanifest.lua", "myres/client/main.lua"]);
        assert_eq!(unpack(&dir.join("a.zip"), &dir, "a", 100, ok).unwrap(), "myres");
        assert!(dir.join("myres/client/main.lua").is_file());
        // A second time would overwrite, so it is refused.
        assert!(unpack(&dir.join("a.zip"), &dir, "a", 100, ok).is_err());

        make(&dir.join("b.zip"), &["one.lua", "two.lua"]);
        assert_eq!(unpack(&dir.join("b.zip"), &dir, "b", 100, ok).unwrap(), "b");

        make(&dir.join("evil.zip"), &["../escaped.lua"]);
        assert!(unpack(&dir.join("evil.zip"), &dir, "evil", 100, ok).is_err());
        assert!(!dir.join("evil").exists() && !dir.parent().unwrap().join("escaped.lua").exists());

        // Too big leaves nothing behind.
        make(&dir.join("big.zip"), &["x.lua", "y.lua"]);
        assert!(unpack(&dir.join("big.zip"), &dir, "big", 6, ok).is_err());
        assert!(!dir.join("big").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn zips_a_folder_and_keeps_an_existing_zip() {
        let dir = scratch("pack");
        fs::create_dir_all(dir.join("res/client")).unwrap();
        fs::write(dir.join("res/client/main.lua"), "x").unwrap();
        pack(&dir.join("res"), "res", &dir.join("res.zip"), 100).unwrap();
        assert!(pack(&dir.join("res"), "res", &dir.join("res.zip"), 100).is_err());
        let mut zip = ZipArchive::new(File::open(dir.join("res.zip")).unwrap()).unwrap();
        assert!(zip.by_name("res/client/main.lua").is_ok());
        fs::remove_dir_all(dir).unwrap();
    }
}
