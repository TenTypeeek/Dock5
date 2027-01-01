//! FXServer versions. The list comes from FiveM's own download page, and each
//! build gets its own folder so servers can run different ones side by side.

use crate::download::{progress, unpack};
use crate::{err, setup, App, R};
use serde::Serialize;
use std::fs;
use std::path::PathBuf;

const PAGE: &str = if cfg!(windows) {
    "https://docs.fivem.net/docs/server-download/?platform=legacy&os=windows"
} else {
    "https://docs.fivem.net/docs/server-download/?platform=legacy&os=linux"
};
const HOST: &str = "https://cfx-downloads.akamaized.net/";

#[derive(Serialize)]
pub struct Build {
    build: u32,
    downloaded: bool,
}

/// The highest build FiveM offers, whatever is already downloaded.
pub fn newest() -> R<u32> {
    online()?.first().map(|x| x.0).ok_or_else(|| "No versions are listed.".into())
}

/// (build, address) pairs for this operating system, newest first.
pub fn parse(page: &str) -> Vec<(u32, String)> {
    let files: &[&str] = if cfg!(windows) { &["/server.zip", "/server.7z"] } else { &["/fx.tar.xz"] };
    let mut found: Vec<(u32, String)> = page
        .split("\"downloadURL\":\"")
        .skip(1)
        .filter_map(|part| {
            let (url, rest) = part.split_once('"')?;
            let build = rest.split_once("\"subtitle\":\"build ")?.1.split('"').next()?.parse().ok()?;
            (url.starts_with(HOST) && files.iter().any(|f| url.ends_with(f))).then(|| (build, url.to_string()))
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.dedup_by_key(|x| x.0);
    found
}

pub fn exe(app: &App, build: &str) -> PathBuf {
    app.store.dir.join("artifacts").join(build).join(setup::FXSERVER)
}

fn online() -> R<Vec<(u32, String)>> {
    let page = ureq::get(PAGE)
        .header("User-Agent", "Dock5")
        .call()
        .map_err(err)?
        .body_mut()
        .read_to_string()
        .map_err(err)?;
    let found = parse(&page);
    if found.is_empty() {
        return Err("FiveM's download page has changed; no versions were found on it.".into());
    }
    Ok(found)
}

/// Every version that can be picked: the online list plus what is already here.
pub fn list(app: &App) -> R<Vec<Build>> {
    let mut numbers: Vec<u32> = online().map(|b| b.into_iter().map(|x| x.0).collect()).unwrap_or_default();
    let local = fs::read_dir(app.store.dir.join("artifacts")).into_iter().flatten().flatten();
    numbers.extend(local.filter_map(|e| e.file_name().to_string_lossy().parse::<u32>().ok()));
    numbers.sort_unstable_by(|a, b| b.cmp(a));
    numbers.dedup();
    if numbers.is_empty() {
        return Err("Could not get the list of versions.".into());
    }
    Ok(numbers.into_iter().map(|build| Build { build, downloaded: exe(app, &build.to_string()).is_file() }).collect())
}

/// Downloads a build if it is not here yet. The caller holds the job lock.
pub fn ensure(app: &App, build: &str) -> R<()> {
    let number: u32 = build.parse().map_err(|_| "Unknown FXServer version.")?;
    if exe(app, build).is_file() {
        return Ok(());
    }
    progress(app, format!("Looking up FXServer {number}"));
    let url = online()?.into_iter().find(|x| x.0 == number).ok_or("That version is no longer offered.")?.1;
    let work = app.store.dir.join("downloads");
    let artifacts = app.store.dir.join("artifacts");
    let partial = artifacts.join(format!("{number}.partial"));
    for dir in [&work, &partial] {
        let _ = fs::remove_dir_all(dir);
        fs::create_dir_all(dir).map_err(err)?;
    }
    unpack(app, "FXServer", &url, &work, &partial)?;
    let dir = artifacts.join(number.to_string());
    let _ = fs::remove_dir_all(&dir);
    fs::rename(&partial, &dir).map_err(err)?;
    let _ = fs::remove_dir_all(work);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_download_page() {
        let file = if cfg!(windows) { "server.7z" } else { "fx.tar.xz" };
        let entry = |id: &str, n: u32| format!("{{\"downloadURL\":\"{HOST}prod/{id}/{file}\",\"subtitle\":\"build {n}\"}}");
        let page = format!("[{},{},{{\"downloadURL\":\"https://evil.example/{file}\",\"subtitle\":\"build 9\"}}]", entry("a", 100), entry("b", 200));
        let found = parse(&page);
        assert_eq!(found.iter().map(|x| x.0).collect::<Vec<_>>(), [200, 100]);
    }
}
