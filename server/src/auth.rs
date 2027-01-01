//! Accounts for the web panel: the owner made with the setup key, the users the
//! owner adds, their sessions and their passkeys.

use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use ring::signature;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use crate::access::PERMISSIONS;
use std::io::Write;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Sign-ins do not expire. Past this many per person, the oldest one goes.
const DEVICES: usize = 20;
const CHALLENGE: Duration = Duration::from_secs(300);
/// Failed sign-ins from one address before it has to wait.
const TRIES: u32 = 6;
const WAIT: Duration = Duration::from_secs(60);
const PICTURE_LIMIT: usize = 120_000;
const PASSKEY_LIMIT: usize = 10;

pub type R<T> = Result<T, String>;

#[derive(Serialize, Deserialize, Clone)]
struct Passkey {
    id: String,
    label: String,
    /// -7 (ES256) or -257 (RS256).
    alg: i64,
    /// The public key as SubjectPublicKeyInfo, base64.
    key: String,
}

#[derive(Serialize, Deserialize, Clone)]
struct Account {
    name: String,
    password: String,
    owner: bool,
    /// Shown instead of the username.
    #[serde(default)]
    display: String,
    #[serde(default)]
    picture: String,
    /// A preset name; its permissions apply while it exists.
    #[serde(default)]
    role: String,
    /// Own permissions, used when there is no preset. Absent on accounts made
    /// before permissions existed, which keep everything but the owner's part.
    #[serde(default)]
    permissions: Option<Vec<String>>,
    #[serde(default)]
    passkeys: Vec<Passkey>,
}

/// A named set of permissions the owner can give to people.
#[derive(Serialize, Deserialize, Clone)]
struct Role {
    name: String,
    permissions: Vec<String>,
}

fn starting_roles() -> Vec<Role> {
    let role = |name: &str, list: &[&str]| Role { name: name.into(), permissions: list.iter().map(|p| p.to_string()).collect() };
    vec![
        role("Developer", &["control", "console", "files_view", "files_edit", "config", "database_view", "database_edit", "timeline"]),
        role("Manager", &["control", "console", "server_settings", "database_view", "files_view", "timeline"]),
        role("Viewer", &["console", "database_view", "files_view", "timeline"]),
    ]
}

/// What an account may do now.
fn effective(account: &Account, roles: &[Role]) -> Vec<String> {
    if account.owner {
        return PERMISSIONS.iter().map(|p| p.to_string()).collect();
    }
    match roles.iter().find(|r| r.name == account.role) {
        Some(role) => role.permissions.clone(),
        None => account.permissions.clone().unwrap_or_else(|| PERMISSIONS.iter().map(|p| p.to_string()).collect()),
    }
}

/// Only real permissions, each once.
fn permission_list(a: &Value) -> Vec<String> {
    let given: Vec<&str> = a.get("permissions").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
    PERMISSIONS.iter().filter(|p| given.contains(p)).map(|p| p.to_string()).collect()
}

/// One signed-in browser. Only the hash of its cookie is kept, so this file signs nobody in.
#[derive(Serialize, Deserialize, Clone)]
struct Session {
    hash: String,
    user: String,
}

#[derive(Default)]
struct State {
    accounts: Vec<Account>,
    /// Oldest first.
    sessions: Vec<Session>,
    roles: Vec<Role>,
    challenges: HashMap<String, Instant>,
    failures: HashMap<IpAddr, (u32, Instant)>,
}

/// The address the panel is reached at, which passkeys are tied to.
#[derive(Clone)]
pub struct Origin {
    pub url: String,
    pub host: String,
}

impl Origin {
    /// Browsers only offer passkeys on a domain name over HTTPS, or on localhost.
    pub fn parse(url: &str) -> Option<Origin> {
        let url = url.trim().trim_end_matches('/');
        let (scheme, rest) = url.split_once("://")?;
        let host = rest.split(':').next()?;
        let local = host == "localhost";
        let named = host.parse::<IpAddr>().is_err() && !host.starts_with('[') && !host.is_empty();
        (local || (scheme == "https" && named)).then(|| Origin { url: url.to_string(), host: host.to_string() })
    }
}

pub struct Auth {
    file: PathBuf,
    sessions_file: PathBuf,
    roles_file: PathBuf,
    /// Needed once, to create the owner.
    setup_key: String,
    state: Mutex<State>,
}

/// What a request's answer should do with the session cookie.
pub enum Cookie {
    Keep,
    Set(String),
    Clear,
}

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn random(length: usize) -> R<Vec<u8>> {
    let mut bytes = vec![0; length];
    getrandom::fill(&mut bytes).map_err(err)?;
    Ok(bytes)
}

/// Letters and digits without look-alikes, each equally likely.
fn words(length: usize) -> R<String> {
    const ALPHABET: &[u8] = b"abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let limit = 256 - 256 % ALPHABET.len();
    let mut out = String::new();
    while out.len() < length {
        for b in random(64)?.into_iter().filter(|b| (*b as usize) < limit).take(length - out.len()) {
            out.push(ALPHABET[b as usize % ALPHABET.len()] as char);
        }
    }
    Ok(out)
}

/// Compares without stopping at the first difference, so timing reveals nothing.
pub fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |d, (x, y)| d | (x ^ y)) == 0
}

fn fingerprint(cookie: &str) -> String {
    Sha256::digest(cookie.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// Replaces a file in one step, readable by the service only.
fn write_private(file: &std::path::Path, data: &[u8]) -> R<()> {
    let next = file.with_extension("new");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&next).and_then(|mut f| f.write_all(data)).map_err(err)?;
    std::fs::rename(next, file).map_err(err)
}

fn hash_password(password: &str) -> R<String> {
    let salt = SaltString::encode_b64(&random(16)?).map_err(err)?;
    Ok(Argon2::default().hash_password(password.as_bytes(), &salt).map_err(err)?.to_string())
}

fn matches(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash).is_ok_and(|h| Argon2::default().verify_password(password.as_bytes(), &h).is_ok())
}

fn check_name(name: &str) -> R<String> {
    let name = name.trim();
    let fine = (3..=32).contains(&name.len()) && name.chars().all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c));
    fine.then(|| name.to_string()).ok_or_else(|| "A username is 3 to 32 letters, numbers, dots, dashes or underscores.".into())
}

fn check_password(password: &str) -> R<()> {
    if !(10..=200).contains(&password.len()) {
        return Err("Use a password of at least 10 characters.".into());
    }
    Ok(())
}

fn check_picture(picture: &str) -> R<String> {
    let fine = picture.is_empty()
        || (picture.len() <= PICTURE_LIMIT
            && picture.strip_prefix("data:image/png;base64,").is_some_and(|data| STANDARD.decode(data).is_ok()));
    fine.then(|| picture.to_string()).ok_or_else(|| "That picture could not be used.".into())
}

fn text<'a>(a: &'a Value, name: &str) -> &'a str {
    a.get(name).and_then(Value::as_str).unwrap_or_default()
}

fn bytes(a: &Value, name: &str) -> R<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text(a, name)).map_err(|_| "The passkey answer was unreadable.".into())
}

/// The contents of one DER element and what follows it.
fn der(input: &[u8], tag: u8) -> Option<(&[u8], &[u8])> {
    let (&first, rest) = input.split_first()?;
    let (&length, mut rest) = rest.split_first()?;
    if first != tag {
        return None;
    }
    let length = if length < 0x80 {
        length as usize
    } else {
        let count = (length & 0x7f) as usize;
        if count == 0 || count > 2 || rest.len() < count {
            return None;
        }
        let value = rest[..count].iter().fold(0, |n, b| (n << 8) | *b as usize);
        rest = &rest[count..];
        value
    };
    (rest.len() >= length).then(|| rest.split_at(length))
}

/// The key inside a SubjectPublicKeyInfo: an EC point, or an RSA public key.
fn public_key(spki: &[u8]) -> Option<&[u8]> {
    let (outer, _) = der(spki, 0x30)?;
    let (_algorithm, rest) = der(outer, 0x30)?;
    let (bits, _) = der(rest, 0x03)?;
    bits.split_first().filter(|(unused, _)| **unused == 0).map(|(_, key)| key)
}

fn verify(passkey: &Passkey, message: &[u8], signed: &[u8]) -> bool {
    let Ok(spki) = STANDARD.decode(&passkey.key) else { return false };
    let Some(key) = public_key(&spki) else { return false };
    let algorithm: &dyn signature::VerificationAlgorithm = match passkey.alg {
        -7 => &signature::ECDSA_P256_SHA256_ASN1,
        -257 => &signature::RSA_PKCS1_2048_8192_SHA256,
        _ => return false,
    };
    signature::UnparsedPublicKey::new(algorithm, key).verify(message, signed).is_ok()
}

impl Auth {
    pub fn load(file: PathBuf, setup_key: String) -> Auth {
        let accounts = match std::fs::read(&file) {
            // A damaged file must not look like a fresh install that anyone with the key can claim.
            Ok(data) => serde_json::from_slice(&data).unwrap_or_else(|e| panic!("cannot read {}: {e}", file.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
            Err(e) => panic!("cannot read {}: {e}", file.display()),
        };
        let sessions_file = file.with_file_name(format!("{}-sessions.json", file.file_stem().unwrap_or_default().to_string_lossy()));
        // Losing this file only means signing in again.
        let sessions = std::fs::read(&sessions_file).ok().and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or_default();
        let roles_file = file.with_file_name(format!("{}-roles.json", file.file_stem().unwrap_or_default().to_string_lossy()));
        let roles = std::fs::read(&roles_file).ok().and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or_else(starting_roles);
        Auth { file, sessions_file, roles_file, setup_key, state: Mutex::new(State { accounts, sessions, roles, ..State::default() }) }
    }

    fn save(&self, accounts: &[Account]) -> R<()> {
        write_private(&self.file, &serde_json::to_vec_pretty(accounts).map_err(err)?)
    }

    /// Ends every session `keep` rejects, and writes the rest down.
    fn retain_sessions(&self, state: &mut State, keep: impl Fn(&Session) -> bool) {
        state.sessions.retain(keep);
        self.save_sessions(state);
    }

    fn save_roles(&self, roles: &[Role]) -> R<()> {
        write_private(&self.roles_file, &serde_json::to_vec_pretty(roles).map_err(err)?)
    }

    /// Whether `name` is the owner, and what they may do.
    pub fn rights(&self, name: &str) -> (bool, Vec<String>) {
        let state = self.state.lock().unwrap();
        state.accounts.iter().find(|x| x.name == name).map_or((false, vec![]), |a| (a.owner, effective(a, &state.roles)))
    }

    fn save_sessions(&self, state: &State) {
        let written = serde_json::to_vec(&state.sessions).map_err(err).and_then(|d| write_private(&self.sessions_file, &d));
        if let Err(e) = written {
            eprintln!("Sign-ins could not be saved, so a restart will end them: {e}");
        }
    }

    pub fn has_accounts(&self) -> bool {
        !self.state.lock().unwrap().accounts.is_empty()
    }

    /// Who a session cookie belongs to.
    pub fn user(&self, cookie: &str) -> Option<String> {
        let hash = fingerprint(cookie);
        let state = self.state.lock().unwrap();
        let name = &state.sessions.iter().find(|x| x.hash == hash)?.user;
        state.accounts.iter().any(|a| &a.name == name).then(|| name.clone())
    }

    fn start(&self, state: &mut State, name: &str) -> R<Cookie> {
        let token = URL_SAFE_NO_PAD.encode(random(32)?);
        if state.sessions.iter().filter(|x| x.user == name).count() >= DEVICES {
            if let Some(oldest) = state.sessions.iter().position(|x| x.user == name) {
                state.sessions.remove(oldest);
            }
        }
        state.sessions.push(Session { hash: fingerprint(&token), user: name.to_string() });
        self.save_sessions(state);
        Ok(Cookie::Set(token))
    }

    fn may_try(state: &State, from: IpAddr) -> R<()> {
        match state.failures.get(&from) {
            Some((count, last)) if *count >= TRIES && last.elapsed() < WAIT => {
                Err(format!("Too many tries. Wait {} seconds.", (WAIT - last.elapsed()).as_secs() + 1))
            }
            _ => Ok(()),
        }
    }

    fn failed(&self, from: IpAddr) {
        let mut state = self.state.lock().unwrap();
        state.failures.retain(|_, (_, last)| last.elapsed() < WAIT);
        let entry = state.failures.entry(from).or_insert((0, Instant::now()));
        *entry = (entry.0 + 1, Instant::now());
    }

    /// What the sign-in screen and the account menu need to know.
    fn describe(&self, me: Option<&str>, origin: Option<&Origin>) -> Value {
        let state = self.state.lock().unwrap();
        let user = me.and_then(|name| state.accounts.iter().find(|a| a.name == name)).map(|a| {
            json!({ "name": a.name, "display": a.display, "owner": a.owner, "picture": a.picture, "permissions": effective(a, &state.roles),
                "passkeys": a.passkeys.iter().map(|p| json!({ "id": p.id, "label": p.label })).collect::<Vec<_>>() })
        });
        json!({ "setup": state.accounts.is_empty(), "user": user, "passkeys": origin.is_some() })
    }

    fn setup(&self, from: IpAddr, a: &Value) -> R<Cookie> {
        let mut state = self.state.lock().unwrap();
        Self::may_try(&state, from)?;
        if !state.accounts.is_empty() {
            return Err("Dock5 is already set up. Sign in instead.".into());
        }
        if !same(text(a, "key").trim(), &self.setup_key) {
            drop(state);
            self.failed(from);
            return Err("That is not the setup key.".into());
        }
        let name = check_name(text(a, "name"))?;
        check_password(text(a, "password"))?;
        let account = Account { name: name.clone(), password: hash_password(text(a, "password"))?, owner: true, display: String::new(), picture: check_picture(text(a, "picture"))?, role: String::new(), permissions: None, passkeys: vec![] };
        self.save(std::slice::from_ref(&account))?;
        state.accounts = vec![account];
        // A new owner starts clean, even after the accounts file was deleted to reset.
        state.sessions.clear();
        self.start(&mut state, &name)
    }

    fn login(&self, from: IpAddr, a: &Value) -> R<Cookie> {
        let found = {
            let state = self.state.lock().unwrap();
            Self::may_try(&state, from)?;
            state.accounts.iter().find(|x| x.name.eq_ignore_ascii_case(text(a, "name").trim())).map(|x| (x.name.clone(), x.password.clone()))
        };
        // Hashing is slow on purpose, so it happens outside the lock.
        match found {
            Some((name, hash)) if matches(text(a, "password"), &hash) => {
                let mut state = self.state.lock().unwrap();
                state.failures.remove(&from);
                self.start(&mut state, &name)
            }
            _ => {
                self.failed(from);
                Err("Wrong username or password.".into())
            }
        }
    }

    fn challenge(&self) -> R<String> {
        let challenge = URL_SAFE_NO_PAD.encode(random(32)?);
        let mut state = self.state.lock().unwrap();
        state.challenges.retain(|_, made| made.elapsed() < CHALLENGE);
        if state.challenges.len() > 200 {
            return Err("Too many sign-ins at once. Try again shortly.".into());
        }
        state.challenges.insert(challenge.clone(), Instant::now());
        Ok(challenge)
    }

    /// The browser's own record of what it signed: the kind, a challenge we issued, and our address.
    fn client_data(&self, a: &Value, kind: &str, origin: &Origin) -> R<Vec<u8>> {
        let raw = bytes(a, "clientData")?;
        let data: Value = serde_json::from_slice(&raw).map_err(err)?;
        let issued = self.state.lock().unwrap().challenges.remove(text(&data, "challenge"));
        if text(&data, "type") != kind || text(&data, "origin") != origin.url || !issued.is_some_and(|made| made.elapsed() < CHALLENGE) {
            return Err("The passkey answer did not match this sign-in. Try again.".into());
        }
        Ok(raw)
    }

    fn passkey_login(&self, from: IpAddr, a: &Value, origin: &Origin) -> R<Cookie> {
        Self::may_try(&self.state.lock().unwrap(), from)?;
        let client = self.client_data(a, "webauthn.get", origin)?;
        let data = bytes(a, "authData")?;
        // Site hash, then flags: the person was present (1) and verified (4).
        let genuine = data.len() >= 37 && data[..32] == Sha256::digest(origin.host.as_bytes())[..] && data[32] & 0x05 == 0x05;
        let mut message = data;
        message.extend_from_slice(&Sha256::digest(&client));
        let signed = bytes(a, "signature")?;
        let mut state = self.state.lock().unwrap();
        let found = state.accounts.iter().find_map(|x| x.passkeys.iter().find(|p| p.id == text(a, "id")).map(|p| (x.name.clone(), p.clone())));
        match found {
            Some((name, passkey)) if genuine && verify(&passkey, &message, &signed) => self.start(&mut state, &name),
            _ => {
                drop(state);
                self.failed(from);
                Err("That passkey was not accepted.".into())
            }
        }
    }

    /// Changes `name`'s account and writes it down.
    fn change(&self, name: &str, edit: impl FnOnce(&mut Account) -> R<()>) -> R<()> {
        let mut state = self.state.lock().unwrap();
        let mut next = state.accounts.clone();
        edit(next.iter_mut().find(|a| a.name == name).ok_or("That account no longer exists.")?)?;
        self.save(&next)?;
        state.accounts = next;
        Ok(())
    }

    fn end_sessions(&self, name: &str, except: &str) {
        let keep = fingerprint(except);
        self.retain_sessions(&mut self.state.lock().unwrap(), |x| x.user != name || x.hash == keep);
    }

    fn own(&self, me: &str, cookie: &str, cmd: &str, a: &Value, origin: Option<&Origin>) -> R<Value> {
        match cmd {
            "display" => {
                let display: String = text(a, "display").trim().chars().filter(|c| !c.is_control()).take(32).collect();
                self.change(me, |x| { x.display = display; Ok(()) })?;
            }
            "picture" => {
                let picture = check_picture(text(a, "picture"))?;
                self.change(me, |x| { x.picture = picture; Ok(()) })?;
            }
            "password" => {
                let hash = self.state.lock().unwrap().accounts.iter().find(|x| x.name == me).map(|x| x.password.clone());
                if !hash.is_some_and(|h| matches(text(a, "old"), &h)) {
                    return Err("The current password is wrong.".into());
                }
                check_password(text(a, "password"))?;
                let next = hash_password(text(a, "password"))?;
                self.change(me, |x| { x.password = next; Ok(()) })?;
                // Anyone else signed in with the old password is signed out.
                self.end_sessions(me, cookie);
            }
            "passkey_add" => {
                let origin = origin.ok_or("Passkeys need the panel to be on a domain name with HTTPS.")?;
                self.client_data(a, "webauthn.create", origin)?;
                let alg = a.get("alg").and_then(Value::as_i64).unwrap_or(0);
                let spki = bytes(a, "publicKey")?;
                if !matches!(alg, -7 | -257) || public_key(&spki).is_none() {
                    return Err("This kind of passkey is not supported.".into());
                }
                let label: String = text(a, "label").trim().chars().take(40).collect();
                let id = text(a, "id").to_string();
                if id.is_empty() || id.len() > 1400 {
                    return Err("The passkey answer was unreadable.".into());
                }
                let passkey = Passkey { id, label: if label.is_empty() { "Passkey".into() } else { label }, alg, key: STANDARD.encode(spki) };
                self.change(me, |x| {
                    if x.passkeys.len() >= PASSKEY_LIMIT {
                        return Err("Remove a passkey before adding another.".into());
                    }
                    x.passkeys.push(passkey);
                    Ok(())
                })?;
            }
            "passkey_remove" => {
                let id = text(a, "id").to_string();
                self.change(me, |x| { x.passkeys.retain(|p| p.id != id); Ok(()) })?;
            }
            _ => return self.owner(me, cmd, a),
        }
        Ok(Value::Null)
    }

    /// Managing other people, which only the owner may do.
    fn owner(&self, me: &str, cmd: &str, a: &Value) -> R<Value> {
        if !self.state.lock().unwrap().accounts.iter().any(|x| x.name == me && x.owner) {
            return Err("Only the owner can do that.".into());
        }
        let name = text(a, "name");
        match cmd {
            "users" => {
                let state = self.state.lock().unwrap();
                Ok(Value::Array(state.accounts.iter().map(|x| json!({ "name": x.name, "display": x.display, "owner": x.owner, "picture": x.picture,
                    "role": state.roles.iter().find(|r| r.name == x.role).map(|r| r.name.clone()).unwrap_or_default(),
                    "permissions": effective(x, &state.roles), "passkeys": x.passkeys.len() })).collect()))
            }
            "user_update" => {
                let (role, permissions) = (text(a, "role").to_string(), permission_list(a));
                self.change(name, |x| {
                    if x.owner {
                        return Err("The owner can always do everything.".into());
                    }
                    x.role = role;
                    x.permissions = Some(permissions);
                    Ok(())
                })?;
                Ok(Value::Null)
            }
            "roles" => Ok(serde_json::to_value(&self.state.lock().unwrap().roles).map_err(err)?),
            "role_save" | "role_remove" => {
                let wanted: String = name.trim().chars().filter(|c| !c.is_control()).take(32).collect();
                let old = text(a, "old");
                let replaced = if old.is_empty() { wanted.as_str() } else { old };
                let mut state = self.state.lock().unwrap();
                let mut roles = state.roles.clone();
                let mut accounts = state.accounts.clone();
                if cmd == "role_remove" {
                    // People keep what the preset gave them.
                    if let Some(role) = roles.iter().find(|r| r.name == wanted).cloned() {
                        for x in accounts.iter_mut().filter(|x| x.role == wanted) {
                            x.role.clear();
                            x.permissions = Some(role.permissions.clone());
                        }
                    }
                    roles.retain(|r| r.name != wanted);
                } else {
                    if wanted.is_empty() || wanted.eq_ignore_ascii_case("owner") {
                        return Err("Give the preset a name other than Owner.".into());
                    }
                    if roles.iter().any(|r| r.name.eq_ignore_ascii_case(&wanted) && r.name != replaced) {
                        return Err("A preset with that name already exists.".into());
                    }
                    let role = Role { name: wanted.clone(), permissions: permission_list(a) };
                    match roles.iter_mut().find(|r| r.name == replaced) {
                        Some(found) => *found = role,
                        None => roles.push(role),
                    }
                    if roles.len() > 30 {
                        return Err("That is too many presets.".into());
                    }
                    for x in accounts.iter_mut().filter(|x| !old.is_empty() && x.role == old) {
                        x.role = wanted.clone();
                    }
                }
                self.save_roles(&roles)?;
                self.save(&accounts)?;
                state.roles = roles;
                state.accounts = accounts;
                Ok(Value::Null)
            }
            "user_add" | "user_reset" => {
                let password = words(20)?;
                let hash = hash_password(&password)?;
                let given = if cmd == "user_add" {
                    let new = format!("user-{}", words(5)?.to_lowercase());
                    let mut state = self.state.lock().unwrap();
                    let mut next = state.accounts.clone();
                    // With nothing chosen, a new person can do nothing until given something.
                    next.push(Account { name: new.clone(), password: hash, owner: false, display: String::new(), picture: String::new(), role: text(a, "role").to_string(), permissions: Some(permission_list(a)), passkeys: vec![] });
                    self.save(&next)?;
                    state.accounts = next;
                    new
                } else {
                    // A reset also drops passkeys, so a lost or stolen device stops working.
                    self.change(name, |x| {
                        if x.owner {
                            return Err("Change the owner's password under Your account.".into());
                        }
                        x.password = hash;
                        x.passkeys.clear();
                        Ok(())
                    })?;
                    self.end_sessions(name, "");
                    name.to_string()
                };
                Ok(json!({ "name": given, "password": password }))
            }
            "user_remove" => {
                let mut state = self.state.lock().unwrap();
                if state.accounts.iter().any(|x| x.name == name && x.owner) {
                    return Err("The owner cannot be removed.".into());
                }
                let mut next = state.accounts.clone();
                next.retain(|x| x.name != name);
                self.save(&next)?;
                state.accounts = next;
                self.retain_sessions(&mut state, |x| x.user != name);
                Ok(Value::Null)
            }
            _ => Err("Unknown request.".into()),
        }
    }

    /// Handles `/auth/<cmd>`. `cookie` is the caller's session, if any.
    pub fn request(&self, cmd: &str, a: &Value, from: IpAddr, cookie: &str, origin: Option<&Origin>) -> (u16, R<Value>, Cookie) {
        let me = self.user(cookie);
        let done = |result: R<Cookie>| match result {
            Ok(cookie) => (200, Ok(Value::Null), cookie),
            Err(e) => (400, Err(e), Cookie::Keep),
        };
        let answer = |result: R<Value>| (if result.is_ok() { 200 } else { 400 }, result, Cookie::Keep);
        match cmd {
            // Asked on every visit, which renews the cookie, so it never runs out in use.
            "state" => (200, Ok(self.describe(me.as_deref(), origin)), if me.is_some() { Cookie::Set(cookie.to_string()) } else { Cookie::Keep }),
            "setup" => done(self.setup(from, a)),
            "login" => done(self.login(from, a)),
            "logout" => {
                let hash = fingerprint(cookie);
                self.retain_sessions(&mut self.state.lock().unwrap(), |x| x.hash != hash);
                (200, Ok(Value::Null), Cookie::Clear)
            }
            "challenge" => answer(self.challenge().and_then(|challenge| {
                let origin = origin.ok_or("Passkeys need the panel to be on a domain name with HTTPS.")?;
                Ok(json!({ "challenge": challenge, "rpId": origin.host }))
            })),
            "passkey_login" => match origin {
                Some(origin) => done(self.passkey_login(from, a, origin)),
                None => answer(Err("Passkeys need the panel to be on a domain name with HTTPS.".into())),
            },
            _ => match me {
                Some(me) => answer(self.own(&me, cookie, cmd, a, origin)),
                None => (401, Err("Sign in first.".into()), Cookie::Keep),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};

    const HERE: &str = "203.0.113.5";

    fn auth(name: &str) -> Auth {
        let file = std::env::temp_dir().join(format!("dock5-auth-{name}-{}.json", std::process::id()));
        let _ = std::fs::remove_file(&file);
        for extra in ["sessions", "roles"] {
            let _ = std::fs::remove_file(file.with_file_name(format!("{}-{extra}.json", file.file_stem().unwrap().to_string_lossy())));
        }
        Auth::load(file, "the-setup-key".into())
    }

    fn call(auth: &Auth, cmd: &str, a: Value, cookie: &str) -> (R<Value>, String) {
        let origin = Origin::parse("https://panel.example.com").unwrap();
        let (_, result, set) = auth.request(cmd, &a, HERE.parse().unwrap(), cookie, Some(&origin));
        (result, if let Cookie::Set(token) = set { token } else { String::new() })
    }

    fn owner(auth: &Auth) -> String {
        call(auth, "setup", json!({ "key": "the-setup-key", "name": "boss", "password": "correct horse" }), "").1
    }

    #[test]
    fn the_owner_needs_the_setup_key_and_only_once() {
        let auth = auth("setup");
        assert!(call(&auth, "setup", json!({ "key": "guess", "name": "boss", "password": "correct horse" }), "").0.is_err());
        let session = owner(&auth);
        assert_eq!(auth.user(&session).as_deref(), Some("boss"));
        assert!(call(&auth, "setup", json!({ "key": "the-setup-key", "name": "two", "password": "correct horse" }), "").0.is_err());
    }

    #[test]
    fn added_users_cannot_manage_others_and_removal_signs_them_out() {
        let auth = auth("users");
        let boss = owner(&auth);
        let login = call(&auth, "user_add", json!({}), &boss).0.unwrap();
        let theirs = call(&auth, "login", json!({ "name": login["name"], "password": login["password"] }), "").1;
        assert!(auth.user(&theirs).is_some());
        assert!(call(&auth, "users", json!({}), &theirs).0.is_err());
        assert!(call(&auth, "user_add", json!({}), &theirs).0.is_err());
        assert!(call(&auth, "user_remove", json!({ "name": "boss" }), &boss).0.is_err());
        call(&auth, "user_remove", json!({ "name": login["name"] }), &boss).0.unwrap();
        assert!(auth.user(&theirs).is_none());
    }

    #[test]
    fn permissions_follow_the_preset_and_only_the_owner_changes_them() {
        let auth = auth("roles");
        let boss = owner(&auth);
        let login = call(&auth, "user_add", json!({ "role": "Viewer" }), &boss).0.unwrap();
        let name = login["name"].as_str().unwrap().to_string();
        let theirs = call(&auth, "login", json!({ "name": name, "password": login["password"] }), "").1;
        assert!(!auth.rights(&name).1.contains(&"files_edit".to_string()));
        for cmd in ["user_update", "role_save", "roles"] {
            assert!(call(&auth, cmd, json!({ "name": name, "permissions": ["files_edit"] }), &theirs).0.is_err(), "{cmd}");
        }
        call(&auth, "role_save", json!({ "name": "Viewer", "permissions": ["console", "made_up"] }), &boss).0.unwrap();
        assert_eq!(auth.rights(&name).1, ["console"]);
        call(&auth, "role_remove", json!({ "name": "Viewer" }), &boss).0.unwrap();
        assert_eq!(auth.rights(&name).1, ["console"], "removing a preset keeps what it gave");
        assert!(call(&auth, "role_save", json!({ "name": "owner", "permissions": [] }), &boss).0.is_err());
    }

    #[test]
    fn repeated_wrong_passwords_have_to_wait() {
        let auth = auth("limit");
        owner(&auth);
        for _ in 0..TRIES {
            assert!(call(&auth, "login", json!({ "name": "boss", "password": "wrong password" }), "").0.is_err());
        }
        let blocked = call(&auth, "login", json!({ "name": "boss", "password": "correct horse" }), "").0.unwrap_err();
        assert!(blocked.starts_with("Too many"));
    }

    #[test]
    fn a_passkey_signs_in_and_a_replay_or_forgery_does_not() {
        let auth = auth("passkey");
        let boss = owner(&auth);
        let random = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &random).unwrap();
        let key = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, pkcs8.as_ref(), &random).unwrap();
        // The fixed SubjectPublicKeyInfo header of a P-256 key, then the point.
        let mut spki = vec![0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00];
        spki.extend_from_slice(key.public_key().as_ref());

        let client = |auth: &Auth, kind: &str| {
            let challenge = call(auth, "challenge", json!({}), "").0.unwrap()["challenge"].clone();
            json!({ "type": kind, "challenge": challenge, "origin": "https://panel.example.com" }).to_string()
        };
        let made = client(&auth, "webauthn.create");
        call(&auth, "passkey_add", json!({ "id": "key-1", "alg": -7, "label": "Laptop", "publicKey": URL_SAFE_NO_PAD.encode(&spki), "clientData": URL_SAFE_NO_PAD.encode(&made) }), &boss).0.unwrap();

        let mut data = Sha256::digest(b"panel.example.com").to_vec();
        data.extend_from_slice(&[0x05, 0, 0, 0, 1]);
        let answer = |client: String, data: &[u8]| {
            let mut message = data.to_vec();
            message.extend_from_slice(&Sha256::digest(client.as_bytes()));
            let signed = key.sign(&random, &message).unwrap();
            json!({ "id": "key-1", "clientData": URL_SAFE_NO_PAD.encode(client), "authData": URL_SAFE_NO_PAD.encode(data), "signature": URL_SAFE_NO_PAD.encode(signed.as_ref()) })
        };
        let good = answer(client(&auth, "webauthn.get"), &data);
        let (result, session) = call(&auth, "passkey_login", good.clone(), "");
        result.unwrap();
        assert_eq!(auth.user(&session).as_deref(), Some("boss"));
        assert!(call(&auth, "passkey_login", good, "").0.is_err(), "a challenge works once");

        let mut unverified = data.clone();
        unverified[32] = 0x01;
        assert!(call(&auth, "passkey_login", answer(client(&auth, "webauthn.get"), &unverified), "").0.is_err());
        let mut forged = answer(client(&auth, "webauthn.get"), &data);
        forged["signature"] = json!(URL_SAFE_NO_PAD.encode([0u8; 70]));
        assert!(call(&auth, "passkey_login", forged, "").0.is_err());
    }

    #[test]
    fn a_sign_in_survives_a_restart_until_signed_out() {
        let first = auth("restart");
        let session = owner(&first);
        let restarted = Auth::load(first.file.clone(), "the-setup-key".into());
        assert_eq!(restarted.user(&session).as_deref(), Some("boss"));
        assert!(!std::fs::read_to_string(&restarted.sessions_file).unwrap().contains(&session), "the cookie itself is never stored");
        call(&restarted, "logout", json!({}), &session).0.unwrap();
        assert!(Auth::load(first.file.clone(), "the-setup-key".into()).user(&session).is_none());
    }

    #[test]
    fn passkeys_need_a_name_over_https() {
        assert!(Origin::parse("https://panel.example.com").is_some());
        assert!(Origin::parse("http://localhost:4500").is_some());
        assert!(Origin::parse("https://203.0.113.5").is_none());
        assert!(Origin::parse("http://panel.example.com").is_none());
    }
}
