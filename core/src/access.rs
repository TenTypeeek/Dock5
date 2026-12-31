//! Which paths an SFTP user may touch. Paths are relative to the server folder,
//! and a user holds a list of granted files or folders ("" grants everything).

use std::path::{Path, PathBuf};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Level {
    Hidden,
    /// A folder on the way to something granted: it can be opened, nothing more.
    Browse,
    Full,
}

/// Splits an SFTP path into clean components. `..` cannot climb above the top,
/// and anything a filesystem might read differently is rejected.
pub fn normalize(path: &str) -> Option<Vec<String>> {
    let mut parts: Vec<String> = vec![];
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            p if p.contains(['\\', '\0']) => return None,
            // Windows drops trailing dots and spaces, and treats ':' as a data stream.
            p if cfg!(windows) && (p.contains(':') || p.ends_with(['.', ' '])) => return None,
            p => parts.push(p.to_string()),
        }
    }
    Some(parts)
}

fn same(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

pub fn level(grants: &[String], parts: &[String]) -> Level {
    grants
        .iter()
        .map(|grant| {
            let grant: Vec<&str> = grant.split('/').filter(|p| !p.is_empty()).collect();
            let shared = grant.iter().zip(parts).take_while(|(g, p)| same(g, p)).count();
            if shared == grant.len() {
                Level::Full
            } else if shared == parts.len() {
                Level::Browse
            } else {
                Level::Hidden
            }
        })
        .max()
        .unwrap_or(Level::Hidden)
}

/// The real location of a path and what may be done there. Links are followed, and
/// the place they lead to has to be granted as well.
pub fn resolve(root: &Path, grants: &[String], parts: &[String]) -> (PathBuf, Level) {
    let hidden = (root.to_path_buf(), Level::Hidden);
    let asked = level(grants, parts);
    let Ok(root) = std::fs::canonicalize(root) else { return hidden };
    // Canonicalize the part that exists; new files and folders are added back on.
    let mut existing = parts.iter().fold(root.clone(), |p, part| p.join(part));
    let mut missing = vec![];
    while existing != root && existing.symlink_metadata().is_err() {
        let Some(name) = existing.file_name() else { return hidden };
        missing.push(name.to_os_string());
        existing.pop();
    }
    let Ok(mut real) = std::fs::canonicalize(&existing) else { return hidden };
    real.extend(missing.iter().rev());
    let Ok(inside) = real.strip_prefix(&root) else { return hidden };
    let inside: Vec<String> = inside.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    let level = asked.min(level(grants, &inside));
    (real, level)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(path: &str) -> Vec<String> {
        normalize(path).unwrap()
    }

    #[test]
    fn paths_cannot_climb_out() {
        assert_eq!(p("/resources/../../../etc/passwd"), ["etc", "passwd"]);
        assert_eq!(p("./a//b/."), ["a", "b"]);
        assert_eq!(normalize("a\\..\\b"), None);
    }

    #[test]
    fn grants_open_only_their_own_branch() {
        let grants = vec!["resources/[local]".to_string()];
        assert_eq!(level(&grants, &p("/")), Level::Browse);
        assert_eq!(level(&grants, &p("/resources")), Level::Browse);
        assert_eq!(level(&grants, &p("/resources/[local]/a/b.lua")), Level::Full);
        assert_eq!(level(&grants, &p("/resources/other")), Level::Hidden);
        assert_eq!(level(&grants, &p("/resources/[local]x")), Level::Hidden);
        assert_eq!(level(&grants, &p("/server.cfg")), Level::Hidden);
        assert_eq!(level(&[String::new()], &p("/server.cfg")), Level::Full);
        assert_eq!(level(&[], &p("/")), Level::Hidden);
    }

    #[test]
    fn links_cannot_lead_outside_the_grant() {
        let root = std::env::temp_dir().join(format!("dock5-access-{}", std::process::id()));
        let server = root.join("server");
        std::fs::create_dir_all(server.join("resources")).unwrap();
        std::fs::create_dir_all(root.join("secret")).unwrap();
        std::fs::write(server.join("server.cfg"), "key").unwrap();
        let grants = vec!["resources".to_string()];
        assert_eq!(resolve(&server, &grants, &p("resources/new/file.lua")).1, Level::Full);
        assert_eq!(resolve(&server, &grants, &p("server.cfg")).1, Level::Hidden);

        // A junction on Windows, a symlink elsewhere.
        for (link, target) in [("out", root.join("secret")), ("cfg", server.clone())] {
            let link = server.join("resources").join(link);
            #[cfg(windows)]
            let made = std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(&link).arg(&target).output().unwrap().status.success();
            #[cfg(unix)]
            let made = std::os::unix::fs::symlink(&target, &link).is_ok();
            assert!(made, "could not create a test link");
        }
        assert_eq!(resolve(&server, &grants, &p("resources/out/x")).1, Level::Hidden);
        assert_ne!(resolve(&server, &grants, &p("resources/cfg/server.cfg")).1, Level::Full);
        // Remove the links themselves first, so clean-up never follows them.
        for link in ["out", "cfg"] {
            let link = server.join("resources").join(link);
            let _ = std::fs::remove_dir(&link).or_else(|_| std::fs::remove_file(&link));
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}
