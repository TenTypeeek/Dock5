//! SFTP accounts. They exist only inside Dock5, never as system users, and only
//! hashes of their passwords are stored.

use crate::{err, R};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long the owner's WinSCP login keeps accepting new connections.
const OWNER_LOGIN: Duration = Duration::from_secs(12 * 3600);

#[derive(Serialize, Deserialize, Clone)]
pub struct User {
    pub name: String,
    salt: String,
    hash: String,
    /// The `path` of the server this account belongs to.
    pub server: String,
    pub txadmin: bool,
    #[serde(default)]
    pub data: String,
    pub grants: Vec<String>,
    pub write: bool,
}

#[derive(Serialize)]
pub struct Login {
    pub name: String,
    pub password: String,
}

#[derive(Default)]
struct Data {
    users: Vec<User>,
    /// Temporary full-access logins for the owner, never written to disk.
    owner: HashMap<String, (User, String, Instant)>,
}

pub struct Users {
    file: PathBuf,
    data: Mutex<Data>,
}

fn random(length: usize) -> R<String> {
    // Without look-alikes such as 0/o and 1/l.
    const ALPHABET: &[u8] = b"abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut out = String::new();
    let mut bytes = [0u8; 64];
    while out.len() < length {
        getrandom::fill(&mut bytes).map_err(err)?;
        // Discard the top of the byte range so every character is equally likely.
        let limit = 256 - 256 % ALPHABET.len();
        for b in bytes.iter().filter(|b| (**b as usize) < limit).take(length - out.len()) {
            out.push(ALPHABET[*b as usize % ALPHABET.len()] as char);
        }
    }
    Ok(out)
}

fn hash(salt: &str, password: &str) -> String {
    // Passwords are long and random, so a single fast hash is enough.
    Sha256::digest(format!("{salt}{password}")).iter().map(|b| format!("{b:02x}")).collect()
}

fn account(server: &str, txadmin: bool, grants: Vec<String>, write: bool) -> R<(User, String)> {
    let password = random(20)?;
    let salt = random(16)?;
    let user = User {
        name: format!("d5_{}", random(6)?.to_lowercase()),
        hash: hash(&salt, &password),
        salt,
        server: server.into(),
        txadmin,
        data: String::new(),
        grants,
        write,
    };
    Ok((user, password))
}

impl Users {
    pub fn load(file: PathBuf) -> Users {
        let users = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        Users { file, data: Mutex::new(Data { users, ..Data::default() }) }
    }

    fn save(&self, users: &[User]) -> R<()> {
        std::fs::write(&self.file, serde_json::to_string_pretty(users).map_err(err)?).map_err(err)
    }

    pub fn is_empty(&self) -> bool {
        self.data.lock().unwrap().users.is_empty()
    }

    pub fn of(&self, server: &str) -> Vec<User> {
        self.data.lock().unwrap().users.iter().filter(|u| u.server == server).cloned().collect()
    }

    pub fn set_data(&self, server: &str, folder: &str) {
        let mut data = self.data.lock().unwrap();
        let Data { users, owner } = &mut *data;
        for user in users.iter_mut().chain(owner.values_mut().map(|(u, _, _)| u)).filter(|u| u.server == server) {
            user.data = folder.into();
        }
        let _ = self.save(users);
    }

    pub fn add(&self, server: &str, txadmin: bool, grants: Vec<String>, write: bool) -> R<Login> {
        let (user, password) = account(server, txadmin, grants, write)?;
        let login = Login { name: user.name.clone(), password };
        let mut data = self.data.lock().unwrap();
        data.users.push(user);
        self.save(&data.users)?;
        Ok(login)
    }

    pub fn reset(&self, name: &str) -> R<Login> {
        let password = random(20)?;
        let salt = random(16)?;
        let mut data = self.data.lock().unwrap();
        let user = data.users.iter_mut().find(|u| u.name == name).ok_or("No such user.")?;
        user.hash = hash(&salt, &password);
        user.salt = salt;
        self.save(&data.users)?;
        Ok(Login { name: name.into(), password })
    }

    /// Follows a server whose entry moved to a new folder.
    pub fn moved(&self, from: &str, to: &str) -> R<()> {
        let mut data = self.data.lock().unwrap();
        for user in data.users.iter_mut().filter(|u| u.server == from) {
            user.server = to.into();
            user.txadmin = true;
        }
        self.save(&data.users)
    }

    /// Keeps the accounts that pass, and ends owner logins that do not.
    pub fn retain(&self, keep: impl Fn(&User) -> bool) -> R<()> {
        let mut data = self.data.lock().unwrap();
        data.users.retain(&keep);
        data.owner.retain(|_, (user, _, _)| keep(user));
        self.save(&data.users)
    }

    /// The owner's login for a server, reused while it is still valid so that
    /// an open WinSCP window can keep making connections.
    pub fn owner(&self, server: &str, txadmin: bool) -> R<Login> {
        let mut data = self.data.lock().unwrap();
        data.owner.retain(|_, (_, _, made)| made.elapsed() < OWNER_LOGIN);
        if let Some((user, password, _)) = data.owner.values().find(|(u, _, _)| u.server == server) {
            return Ok(Login { name: user.name.clone(), password: password.clone() });
        }
        let (user, password) = account(server, txadmin, vec![String::new()], true)?;
        let login = Login { name: user.name.clone(), password: password.clone() };
        data.owner.insert(user.name.clone(), (user, password, Instant::now()));
        Ok(login)
    }

    pub fn verify(&self, name: &str, password: &str) -> Option<User> {
        let data = self.data.lock().unwrap();
        let owner = data.owner.get(name).filter(|(_, _, made)| made.elapsed() < OWNER_LOGIN).map(|(u, _, _)| u);
        let user = owner.or_else(|| data.users.iter().find(|u| u.name == name))?;
        (hash(&user.salt, password) == user.hash).then(|| user.clone())
    }

    /// False once an account is deleted or its password changes, which cuts off open sessions.
    pub fn still_valid(&self, user: &User) -> bool {
        let data = self.data.lock().unwrap();
        data.users.iter().chain(data.owner.values().map(|(u, _, _)| u)).any(|u| u.name == user.name && u.hash == user.hash)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwords_work_until_reset_or_removed() {
        let file = std::env::temp_dir().join(format!("dock5-users-{}.json", std::process::id()));
        let users = Users::load(file.clone());
        let login = users.add("s", false, vec!["resources".into()], false).unwrap();
        assert_eq!(login.password.len(), 20);
        assert!(!std::fs::read_to_string(&file).unwrap().contains(&login.password));
        let session = users.verify(&login.name, &login.password).unwrap();
        assert!(users.verify(&login.name, "wrong").is_none());
        let new = users.reset(&login.name).unwrap();
        assert!(!users.still_valid(&session));
        assert!(users.verify(&login.name, &login.password).is_none());
        assert!(Users::load(file.clone()).verify(&new.name, &new.password).is_some());
        users.retain(|_| false).unwrap();
        assert!(users.verify(&new.name, &new.password).is_none());
        std::fs::remove_file(file).unwrap();
    }
}
