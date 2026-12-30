use super::files::invalid;
use super::processes::{ProcessIdentity, identify, open_process};
use crate::local_endpoint::{desktop_instance, pipe_peer_pid, random_endpoint};
use crate::windows::logon_sid;
use std::io;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncWrite, ReadHalf, WriteHalf};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer};
use tokio::sync::{Mutex, watch};
use windows_sys::Win32::Storage::FileSystem::SECURITY_IDENTIFICATION;
use windows_sys::Win32::System::Threading::GetCurrentProcess;

const PREFIX: &str = r"\\.\pipe\";
pub(super) const MAX_CHUNK: usize = 65536;
pub(super) const MAX_CONNECTIONS: usize = 8;

fn simple_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && name
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'.' | b'-' | b'_'))
}

fn endpoint_name(name: &str) -> io::Result<()> {
    if !name.strip_prefix(PREFIX).is_some_and(simple_name) {
        return Err(invalid("expected a local named pipe"));
    }
    Ok(())
}

pub struct PipeListener {
    pub endpoint: String,
    next: NamedPipeServer,
}

impl PipeListener {
    pub fn bind(prefix: &str) -> io::Result<Self> {
        if !simple_name(prefix) || prefix.len() > 160 {
            return Err(invalid("invalid pipe prefix"));
        }
        let endpoint = random_endpoint(prefix)?;
        let next = desktop_instance(&endpoint, true)?;
        Ok(Self { endpoint, next })
    }
    pub async fn accept(&mut self) -> io::Result<PipeConnection> {
        self.next.connect().await?;
        let next = match desktop_instance(&self.endpoint, false) {
            Ok(next) => next,
            Err(error) => {
                let _ = self.next.disconnect();
                return Err(error);
            }
        };
        let connected = std::mem::replace(&mut self.next, next);
        PipeConnection::new(connected, false)
    }
}

pub fn connect_pipe(endpoint: &str) -> io::Result<PipeConnection> {
    endpoint_name(endpoint)?;
    let client = ClientOptions::new()
        .security_qos_flags(SECURITY_IDENTIFICATION)
        .open(endpoint)?;
    PipeConnection::new(client, true)
}

pub(super) trait PipeIo: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> PipeIo for T {}
type PipeRead = ReadHalf<Box<dyn PipeIo>>;
type PipeWrite = WriteHalf<Box<dyn PipeIo>>;

pub struct PipeConnection {
    pub identity: ProcessIdentity,
    // Keep the process object alive for the connection lifetime.
    _peer: OwnedHandle,
    pub(super) reader: Arc<Mutex<PipeRead>>,
    pub(super) writer: Arc<Mutex<PipeWrite>>,
    pub(super) closed: watch::Sender<()>,
}

impl PipeConnection {
    fn new(pipe: impl PipeIo + AsRawHandle + 'static, server_peer: bool) -> io::Result<Self> {
        let pid = pipe_peer_pid(pipe.as_raw_handle(), server_peer)?;
        let peer = open_process(pid, 0)?;
        if !server_peer
            && logon_sid(peer.as_raw_handle())? != logon_sid(unsafe { GetCurrentProcess() })?
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "pipe client is outside the current logon session",
            ));
        }
        let identity = identify(pid, &peer)?;
        if pipe_peer_pid(pipe.as_raw_handle(), server_peer)? != pid {
            return Err(io::Error::other(
                "pipe peer changed while reading its identity",
            ));
        }
        let (reader, writer) = tokio::io::split(Box::new(pipe) as Box<dyn PipeIo>);
        Ok(Self {
            identity,
            _peer: peer,
            reader: Arc::new(Mutex::new(reader)),
            writer: Arc::new(Mutex::new(writer)),
            closed: watch::channel(()).0,
        })
    }
}
