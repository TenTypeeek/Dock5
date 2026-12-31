use crate::services::hidden;
use crate::{err, App, R};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub fn progress(app: &App, message: impl Into<String>) {
    (app.emit)("progress", serde_json::Value::String(message.into()));
}

/// Downloads an https file, checking its SHA-256 when the publisher provides one.
pub fn fetch(app: &App, label: &str, url: &str, to: &Path, sha256: Option<&str>) -> R<()> {
    let url = url.replacen("http://", "https://", 1);
    let fail = |e: String| format!("Downloading {label} failed: {e}");
    let response = ureq::get(&url).header("User-Agent", "Dock5").call().map_err(|e| fail(e.to_string()))?;
    let total: Option<u64> = response
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok()?.parse().ok());
    let mut body = response.into_body().into_reader();
    let mut file = File::create(to).map_err(err)?;
    let mut hash = Sha256::new();
    let mut buf = vec![0; 64 * 1024];
    let (mut done, mut shown) = (0u64, u64::MAX);
    loop {
        let n = body.read(&mut buf).map_err(|e| fail(e.to_string()))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(err)?;
        hash.update(&buf[..n]);
        done += n as u64;
        let mb = done / 1_000_000;
        if mb != shown {
            shown = mb;
            let of = total.map(|t| format!(" of {} MB", t / 1_000_000)).unwrap_or_default();
            progress(app, format!("{label}: {mb} MB{of}"));
        }
    }
    if total.is_some_and(|t| t != done) {
        return Err(fail("the connection closed early".into()));
    }
    if let Some(expected) = sha256 {
        let actual: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if !actual.eq_ignore_ascii_case(expected) {
            return Err(fail("checksum does not match".into()));
        }
    }
    Ok(())
}

/// Unpacks with the tar.exe that ships with Windows, or tar and unzip on Linux.
pub fn extract(archive: &Path, to: &Path) -> R<()> {
    std::fs::create_dir_all(to).map_err(err)?;
    let mut magic = [0; 2];
    File::open(archive).and_then(|mut f| f.read_exact(&mut magic)).map_err(err)?;
    let mut cmd = if cfg!(windows) {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        let mut c = hidden(Path::new(&root).join(r"System32\tar.exe"));
        c.arg("-xf").arg(archive).arg("-C").arg(to);
        c
    } else if &magic == b"PK" {
        let mut c = hidden("unzip");
        c.args(["-q", "-o"]).arg(archive).arg("-d").arg(to);
        c
    } else {
        let mut c = hidden("tar");
        c.arg("-xf").arg(archive).arg("-C").arg(to);
        c
    };
    let out = cmd.output().map_err(|e| format!("Could not run the unpacker: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(format!("Unpacking failed: {}", String::from_utf8_lossy(&out.stderr).trim()))
    }
}

/// Downloads an archive into `work` and unpacks it into `to`.
pub fn unpack(app: &App, label: &str, url: &str, work: &Path, to: &Path) -> R<PathBuf> {
    let archive = work.join(format!("{label}.archive"));
    fetch(app, label, url, &archive, None)?;
    progress(app, format!("Unpacking {label}"));
    extract(&archive, to)?;
    Ok(to.to_path_buf())
}
