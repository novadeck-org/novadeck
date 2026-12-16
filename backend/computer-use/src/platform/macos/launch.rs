use super::identity::{self, HELPER, HOST, Identity, LAUNCHER};
use std::{
    env, fs, io,
    net::Shutdown,
    os::{
        fd::AsRawFd,
        unix::net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
    thread,
};

static SIGNED: OnceLock<bool> = OnceLock::new();

pub fn check_responsibility() -> super::Result<()> {
    match SIGNED.get() {
        Some(false) => Ok(()),
        Some(true) if identity::responsible() => Ok(()),
        _ => Err(super::Error::unavailable(
            "macOS couldn't confirm that Novadeck Computer Use owns its permissions.",
        )),
    }
}

fn verify_peer(identity: &Identity, fd: std::os::fd::RawFd, expected: &str) -> io::Result<()> {
    identity.peer(fd, expected).map_err(|_| {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Untrusted computer use connection.",
        )
    })
}

/// Before any protocol thread starts, decide whether to run it here. A signed
/// launcher only forwards bytes; the separate app alone may open the desktop.
pub fn start() -> io::Result<bool> {
    let identity = Identity::current()?;
    SIGNED
        .set(identity.is_some())
        .map_err(|_| io::Error::other("Desktop helper already started."))?;
    let Some(identity) = identity else {
        return Ok(true);
    };
    let args: Vec<_> = env::args_os().skip(1).collect();
    match (identity.id.as_str(), args.as_slice()) {
        (LAUNCHER, []) => {
            verify_peer(&identity, libc::STDIN_FILENO, HOST)?;
            verify_peer(&identity, libc::STDOUT_FILENO, HOST)?;
            forward(&identity)?;
            Ok(false)
        }
        (HELPER, [flag, path]) if flag == "--connect" => {
            let stream = UnixStream::connect(path)?;
            verify_peer(&identity, stream.as_raw_fd(), LAUNCHER)?;
            // SAFETY: No other threads use stdio yet. Each successful dup2
            // owns a reference independent of stream, which drops here.
            for fd in [libc::STDIN_FILENO, libc::STDOUT_FILENO] {
                if unsafe { libc::dup2(stream.as_raw_fd(), fd) } == -1 {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(true)
        }
        _ => Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Start computer use from Novadeck.",
        )),
    }
}

// mkdtemp creates the directory atomically with mode 0700. Keep the name
// short for sockaddr_un, and unlink immediately after the single accept.
struct Rendezvous(PathBuf);

impl Rendezvous {
    fn new() -> io::Result<Self> {
        let mut path = *b"/tmp/novadeck-computer-XXXXXX\0";
        // SAFETY: mkdtemp writes the six trailing Xs of a writable C string.
        if unsafe { libc::mkdtemp(path.as_mut_ptr().cast()) }.is_null() {
            return Err(io::Error::last_os_error());
        }
        let folder = std::str::from_utf8(&path[..path.len() - 1]).map_err(io::Error::other)?;
        Ok(Self(Path::new(folder).join("control")))
    }
}

impl Drop for Rendezvous {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        if let Some(dir) = self.0.parent() {
            let _ = fs::remove_dir(dir);
        }
    }
}

fn connect(identity: &Identity) -> io::Result<UnixStream> {
    let socket = Rendezvous::new()?;
    let listener = UnixListener::bind(&socket.0)?;
    let executable = env::current_exe()?;
    let contents = executable
        .ancestors()
        .nth(3)
        .ok_or_else(|| io::Error::other("Missing Novadeck bundle."))?;
    let app = contents.join("Helpers/Novadeck Computer Use.app");
    // open uses Launch Services. Starting the executable ourselves would
    // attribute its prompts to Novadeck and the programs in its terminals.
    let status = Command::new("/usr/bin/open")
        .args(["-n", "-g"])
        .arg(app)
        .args(["--args", "--connect"])
        .arg(&socket.0)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .status()?;
    if !status.success() {
        return Err(io::Error::other("Couldn't launch Novadeck Computer Use."));
    }
    let mut wait = libc::pollfd {
        fd: listener.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: poll borrows one live descriptor for this call only.
    if unsafe { libc::poll(&mut wait, 1, 8000) } != 1 || wait.revents & libc::POLLIN == 0 {
        return Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "Novadeck Computer Use didn't connect.",
        ));
    }
    listener.set_nonblocking(true)?;
    let (stream, _) = listener.accept()?;
    stream.set_nonblocking(false)?;
    verify_peer(identity, stream.as_raw_fd(), HELPER)?;
    Ok(stream)
}

fn forward(identity: &Identity) -> io::Result<()> {
    let mut reply = connect(identity)?;
    let mut request = reply.try_clone()?;
    thread::spawn(move || {
        let _ = io::copy(&mut io::stdin().lock(), &mut request);
        // EOF wakes main.rs's stop path, which drops the input session.
        let _ = request.shutdown(Shutdown::Write);
    });
    io::copy(&mut reply, &mut io::stdout().lock())?;
    Ok(())
}

#[test]
fn rendezvous_is_private_and_unlinked_on_drop() {
    use std::os::unix::fs::PermissionsExt;
    let socket = Rendezvous::new().unwrap();
    let directory = socket.0.parent().unwrap().to_owned();
    assert_eq!(
        fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let listener = UnixListener::bind(&socket.0).unwrap();
    drop(socket);
    assert!(!directory.exists());
    drop(listener);
}
