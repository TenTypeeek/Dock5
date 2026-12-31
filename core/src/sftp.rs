//! A small SFTP server for Dock5's own accounts. Every path goes through
//! `access`, so an account sees only what it was granted.

use crate::access::{self, Level};
use crate::settings::Server as GameServer;
use crate::users::{User, Users};
use crate::{err, R};
use russh::keys::ssh_key::LineEnding;
use russh::keys::{Algorithm, PrivateKey};
use russh::server::{Auth, ChannelOpenHandle, Msg, Server as _, Session};
use russh::{Channel, ChannelId, MethodKind, MethodSet};
use russh_sftp::protocol::{
    Attrs, Data, File, FileAttributes, Handle, Name, OpenFlags, SftpHandle, Status, StatusCode, Version,
};
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

const MAX_HANDLES: usize = 128;
const MAX_READ: u32 = 256 * 1024;

fn host_key(file: &Path) -> R<PrivateKey> {
    if let Ok(key) = russh::keys::load_secret_key(file, None) {
        return Ok(key);
    }
    let mut seed = [0u8; 32];
    getrandom::fill(&mut seed).map_err(err)?;
    let pair = russh::keys::ssh_key::private::Ed25519Keypair::from_seed(&seed);
    let key = PrivateKey::from(pair);
    debug_assert_eq!(key.algorithm(), Algorithm::Ed25519);
    let text = key.to_openssh(LineEnding::LF).map_err(err)?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(file).and_then(|mut f| f.write_all(text.as_bytes())).map_err(err)?;
    Ok(key)
}

/// A running SFTP server. Dropping it closes the port and every session.
pub struct Running {
    runtime: Option<tokio::runtime::Runtime>,
    pub port: u16,
    pub public: bool,
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_timeout(Duration::from_secs(2));
        }
    }
}

#[derive(Clone)]
struct Listener(Arc<Users>);

impl russh::server::Server for Listener {
    type Handler = Connection;

    fn new_client(&mut self, _: Option<std::net::SocketAddr>) -> Connection {
        Connection { users: self.0.clone(), user: None, channels: HashMap::new() }
    }
}

pub fn start(users: Arc<Users>, data: &Path, port: u16, public: bool) -> R<Running> {
    let mut config = russh::server::Config::default();
    config.methods = MethodSet::from(&[MethodKind::Password][..]);
    // Slows down password guessing.
    config.auth_rejection_time = Duration::from_secs(2);
    config.auth_rejection_time_initial = Some(Duration::ZERO);
    config.max_auth_attempts = 4;
    config.inactivity_timeout = Some(Duration::from_secs(3600));
    config.keys = vec![host_key(&data.join("sftp_host_key"))?];
    let config = Arc::new(config);
    let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().map_err(err)?;
    let address = if public { "0.0.0.0" } else { "127.0.0.1" };
    let socket = runtime
        .block_on(tokio::net::TcpListener::bind((address, port)))
        .map_err(|e| format!("SFTP cannot listen on port {port}: {e}"))?;
    runtime.spawn(async move {
        let _ = Listener(users).run_on_socket(config, &socket).await;
    });
    Ok(Running { runtime: Some(runtime), port, public })
}

struct Connection {
    users: Arc<Users>,
    user: Option<User>,
    channels: HashMap<ChannelId, Channel<Msg>>,
}

impl russh::server::Handler for Connection {
    type Error = russh::Error;

    async fn auth_password(&mut self, name: &str, password: &str) -> Result<Auth, Self::Error> {
        self.user = self.users.verify(name, password);
        Ok(match self.user {
            Some(_) => Auth::Accept,
            None => Auth::reject(),
        })
    }

    // Only the SFTP subsystem is offered: no shell, commands or port forwarding.
    async fn channel_open_session(
        &mut self,
        channel: Channel<Msg>,
        reply: ChannelOpenHandle,
        _session: &mut Session,
    ) -> Result<(), Self::Error> {
        self.channels.insert(channel.id(), channel);
        reply.accept().await;
        Ok(())
    }

    async fn channel_eof(&mut self, id: ChannelId, session: &mut Session) -> Result<(), Self::Error> {
        session.close(id)
    }

    async fn subsystem_request(&mut self, id: ChannelId, name: &str, session: &mut Session) -> Result<(), Self::Error> {
        let root = self.user.as_ref().and_then(|u| {
            GameServer { path: u.server.clone(), txadmin: u.txadmin, data: u.data.clone(), ..Default::default() }.root().ok()
        });
        match (name, root, self.user.clone(), self.channels.remove(&id)) {
            ("sftp", Some(root), Some(user), Some(channel)) => {
                session.channel_success(id)?;
                let files = Files { users: self.users.clone(), user, root, handles: HashMap::new(), next: 0 };
                russh_sftp::server::run(channel.into_stream(), files).await;
            }
            _ => session.channel_failure(id)?,
        }
        Ok(())
    }
}

enum Open {
    File(std::fs::File),
    /// Entries still to be sent.
    Dir(Vec<File>),
}

struct Files {
    users: Arc<Users>,
    user: User,
    root: PathBuf,
    handles: HashMap<String, Open>,
    next: u64,
}

fn io_error(e: std::io::Error) -> StatusCode {
    match e.kind() {
        std::io::ErrorKind::NotFound => StatusCode::NoSuchFile,
        std::io::ErrorKind::PermissionDenied => StatusCode::PermissionDenied,
        _ => StatusCode::Failure,
    }
}

fn done(id: u32) -> Status {
    Status { id, status_code: StatusCode::Ok, error_message: "Ok".into(), language_tag: "en-US".into() }
}

fn parts(path: &str) -> Result<Vec<String>, StatusCode> {
    access::normalize(path).ok_or(StatusCode::NoSuchFile)
}

impl Files {
    fn locate(&self, path: &str) -> Result<(Vec<String>, PathBuf, Level), StatusCode> {
        if !self.users.still_valid(&self.user) {
            return Err(StatusCode::PermissionDenied);
        }
        let parts = parts(path)?;
        let (real, level) = access::resolve(&self.root, &self.user.grants, &parts);
        // Hidden paths look like they do not exist.
        if level == Level::Hidden {
            return Err(StatusCode::NoSuchFile);
        }
        Ok((parts, real, level))
    }

    fn readable(&self, path: &str) -> Result<PathBuf, StatusCode> {
        match self.locate(path)? {
            (_, real, Level::Full) => Ok(real),
            _ => Err(StatusCode::PermissionDenied),
        }
    }

    /// Where something may be created, changed or removed. A granted folder itself cannot be.
    fn writable(&self, path: &str) -> Result<PathBuf, StatusCode> {
        let (parts, real, level) = self.locate(path)?;
        let is_grant = parts.is_empty()
            || self.user.grants.iter().any(|g| g.split('/').eq(parts.iter().map(String::as_str)));
        if level != Level::Full || !self.user.write || is_grant {
            return Err(StatusCode::PermissionDenied);
        }
        Ok(real)
    }

    fn keep(&mut self, open: Open) -> Result<String, StatusCode> {
        if self.handles.len() >= MAX_HANDLES {
            return Err(StatusCode::Failure);
        }
        self.next += 1;
        let handle = self.next.to_string();
        self.handles.insert(handle.clone(), open);
        Ok(handle)
    }

    fn file(&mut self, handle: &SftpHandle) -> Result<&mut std::fs::File, StatusCode> {
        if !self.users.still_valid(&self.user) {
            return Err(StatusCode::PermissionDenied);
        }
        match self.handles.get_mut(&*String::from_utf8_lossy(handle.as_bytes())) {
            Some(Open::File(f)) => Ok(f),
            _ => Err(StatusCode::Failure),
        }
    }

    fn attributes(path: &Path) -> Result<FileAttributes, StatusCode> {
        std::fs::metadata(path).map(|m| FileAttributes::from(&m)).map_err(io_error)
    }

    fn apply(file: &std::fs::File, attrs: &FileAttributes) -> std::io::Result<()> {
        if let Some(size) = attrs.size {
            file.set_len(size)?;
        }
        // Upload tools restore timestamps; permissions and owners are deliberately ignored.
        if let Some(time) = attrs.mtime {
            file.set_modified(UNIX_EPOCH + Duration::from_secs(time.into()))?;
        }
        Ok(())
    }
}

impl russh_sftp::server::Handler for Files {
    type Error = StatusCode;

    fn unimplemented(&self) -> StatusCode {
        StatusCode::OpUnsupported
    }

    async fn init(&mut self, _: u32, _: HashMap<String, String>) -> Result<Version, StatusCode> {
        Ok(Version::new())
    }

    async fn realpath(&mut self, id: u32, path: String) -> Result<Name, StatusCode> {
        let clean = format!("/{}", parts(&path)?.join("/"));
        Ok(Name { id, files: vec![File::dummy(clean.as_str())] })
    }

    async fn stat(&mut self, id: u32, path: String) -> Result<Attrs, StatusCode> {
        let (_, real, _) = self.locate(&path)?;
        Ok(Attrs { id, attrs: Self::attributes(&real)? })
    }

    async fn lstat(&mut self, id: u32, path: String) -> Result<Attrs, StatusCode> {
        self.stat(id, path).await
    }

    async fn fstat(&mut self, id: u32, handle: SftpHandle) -> Result<Attrs, StatusCode> {
        let meta = self.file(&handle)?.metadata().map_err(io_error)?;
        Ok(Attrs { id, attrs: FileAttributes::from(&meta) })
    }

    async fn opendir(&mut self, id: u32, path: String) -> Result<Handle, StatusCode> {
        let (parts, real, _) = self.locate(&path)?;
        let entries = std::fs::read_dir(&real)
            .map_err(io_error)?
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                let mut child = parts.clone();
                child.push(name.clone());
                let (real, level) = access::resolve(&self.root, &self.user.grants, &child);
                (level != Level::Hidden).then(|| Some(File::new(name.as_str(), Self::attributes(&real).ok()?)))?
            })
            .collect();
        let handle = self.keep(Open::Dir(entries))?;
        Ok(Handle { id, handle: handle.into() })
    }

    async fn readdir(&mut self, id: u32, handle: SftpHandle) -> Result<Name, StatusCode> {
        match self.handles.get_mut(&*String::from_utf8_lossy(handle.as_bytes())) {
            Some(Open::Dir(entries)) if !entries.is_empty() => {
                let files = entries.drain(..entries.len().min(100)).collect();
                Ok(Name { id, files })
            }
            Some(Open::Dir(_)) => Err(StatusCode::Eof),
            _ => Err(StatusCode::Failure),
        }
    }

    async fn open(&mut self, id: u32, path: String, flags: OpenFlags, _: FileAttributes) -> Result<Handle, StatusCode> {
        let changes = flags.intersects(OpenFlags::WRITE | OpenFlags::APPEND | OpenFlags::CREATE | OpenFlags::TRUNCATE);
        let real = if changes { self.writable(&path)? } else { self.readable(&path)? };
        let mut options = std::fs::OpenOptions::new();
        options
            .read(flags.contains(OpenFlags::READ) || !changes)
            .write(changes)
            .create(flags.contains(OpenFlags::CREATE))
            .truncate(flags.contains(OpenFlags::TRUNCATE))
            .create_new(flags.contains(OpenFlags::CREATE | OpenFlags::EXCLUDE));
        let file = options.open(real).map_err(io_error)?;
        let handle = self.keep(Open::File(file))?;
        Ok(Handle { id, handle: handle.into() })
    }

    async fn read(&mut self, id: u32, handle: SftpHandle, offset: u64, len: u32) -> Result<Data, StatusCode> {
        let file = self.file(&handle)?;
        file.seek(SeekFrom::Start(offset)).map_err(io_error)?;
        let mut data = vec![0; len.min(MAX_READ) as usize];
        let n = file.read(&mut data).map_err(io_error)?;
        if n == 0 {
            return Err(StatusCode::Eof);
        }
        data.truncate(n);
        Ok(Data { id, data })
    }

    async fn write(&mut self, id: u32, handle: SftpHandle, offset: u64, data: Vec<u8>) -> Result<Status, StatusCode> {
        if !self.user.write {
            return Err(StatusCode::PermissionDenied);
        }
        let file = self.file(&handle)?;
        file.seek(SeekFrom::Start(offset)).and_then(|_| file.write_all(&data)).map_err(io_error)?;
        Ok(done(id))
    }

    async fn close(&mut self, id: u32, handle: SftpHandle) -> Result<Status, StatusCode> {
        self.handles.remove(&*String::from_utf8_lossy(handle.as_bytes()));
        Ok(done(id))
    }

    async fn setstat(&mut self, id: u32, path: String, attrs: FileAttributes) -> Result<Status, StatusCode> {
        let real = self.writable(&path)?;
        if real.is_file() {
            let file = std::fs::OpenOptions::new().write(true).open(real).map_err(io_error)?;
            Self::apply(&file, &attrs).map_err(io_error)?;
        }
        Ok(done(id))
    }

    async fn fsetstat(&mut self, id: u32, handle: SftpHandle, attrs: FileAttributes) -> Result<Status, StatusCode> {
        if !self.user.write {
            return Err(StatusCode::PermissionDenied);
        }
        Self::apply(self.file(&handle)?, &attrs).map_err(io_error)?;
        Ok(done(id))
    }

    async fn mkdir(&mut self, id: u32, path: String, _: FileAttributes) -> Result<Status, StatusCode> {
        std::fs::create_dir(self.writable(&path)?).map_err(io_error)?;
        Ok(done(id))
    }

    async fn remove(&mut self, id: u32, path: String) -> Result<Status, StatusCode> {
        std::fs::remove_file(self.writable(&path)?).map_err(io_error)?;
        Ok(done(id))
    }

    async fn rmdir(&mut self, id: u32, path: String) -> Result<Status, StatusCode> {
        std::fs::remove_dir(self.writable(&path)?).map_err(io_error)?;
        Ok(done(id))
    }

    async fn rename(&mut self, id: u32, from: String, to: String) -> Result<Status, StatusCode> {
        let (from, to) = (self.writable(&from)?, self.writable(&to)?);
        // SFTP renames never overwrite.
        if to.exists() {
            return Err(StatusCode::Failure);
        }
        std::fs::rename(from, to).map_err(io_error)?;
        Ok(done(id))
    }
}
