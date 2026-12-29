//! How the relay reaches the runner: the terminal it runs in, as its environment names
//! it, the first line of each connection, and the runtime a connection runs on. The
//! runner's endpoint for its terminals is a Unix socket in a private directory, or a
//! named pipe on Windows. Both are read and written at once, as answers come back while
//! the agent still writes; Windows serialises blocking reads and writes on one pipe
//! handle, so the pipe is opened for overlapped I/O, which tokio does.

use std::io;
use std::path::Path;

use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::runtime::Runtime;

use crate::{PROTOCOL, variable};

/// The Novadeck terminal the relay runs in, as its shell's environment names it: the
/// terminal, the runner's endpoint for it, and its token.
pub struct Terminal {
    id: String,
    pub endpoint: String,
    token: String,
    /// The folder of the background session of Claude Code's the relay runs in, where it does.
    /// Its service, which every terminal shares, keeps the environment of the terminal that
    /// started it, so the terminal named there isn't the session's: the runner finds that one
    /// by this folder, the session's own for as long as it lives.
    job: Option<String>,
    /// Its service was started outside Novadeck, whose variables it lacks: the runner says
    /// whether the session is one of its terminals'.
    outside: bool,
}

/// Where the runner that runs now takes background sessions' connections, and its token for
/// them, as it wrote them in `file` beside the relay: the service outlives the runner that
/// was there as it started, whose endpoint its environment still names.
fn serving(file: &Path) -> Option<(String, String)> {
    let value: Value = serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()?;
    let text = |name: &str| value.get(name)?.as_str().map(str::to_owned);
    Some((text("endpoint")?, text("token")?))
}

impl Terminal {
    /// None outside Novadeck's terminals, where any of their variables is missing, but in a
    /// background session while a runner serves those: it may be one of its terminals'.
    pub fn from_env() -> Option<Terminal> {
        let job = variable("CLAUDE_JOB_DIR");
        let serving = job.as_ref().and_then(|_| {
            let relay = std::env::current_exe().ok()?;
            serving(&relay.with_file_name("background.json"))
        });
        let named = (
            variable("NOVADECK_TERMINAL_ID"),
            variable("NOVADECK_REPORT"),
            variable("NOVADECK_REPORT_TOKEN"),
        );
        Terminal::of(named, job, serving)
    }

    fn of(
        named: (Option<String>, Option<String>, Option<String>),
        job: Option<String>,
        serving: Option<(String, String)>,
    ) -> Option<Terminal> {
        if let (Some(id), Some(endpoint), Some(token)) = named {
            let terminal = Terminal {
                id,
                endpoint,
                token,
                job,
                outside: false,
            };
            return Some(terminal.served(serving));
        }
        let (endpoint, token) = serving?;
        Some(Terminal {
            id: String::new(),
            endpoint,
            token,
            job,
            outside: true,
        })
    }

    /// Whether the relay runs in a session of Claude Code's background service.
    pub fn background(&self) -> bool {
        self.job.is_some()
    }

    pub fn outside(&self) -> bool {
        self.outside
    }

    /// The terminal, reached at the runner's own endpoint and token for background sessions,
    /// where it says them.
    fn served(self, serving: Option<(String, String)>) -> Terminal {
        match serving {
            Some((endpoint, token)) => Terminal {
                endpoint,
                token,
                ..self
            },
            None => self,
        }
    }

    /// A connection's first line: the relay's protocol first, so the runner knows the line
    /// as a relay's, then what the connection carries (`kind`), the terminal and its token,
    /// then `fields`, an object's.
    pub fn hello(&self, kind: &str, fields: Value) -> String {
        let mut hello = json!({
            "relay": PROTOCOL,
            "kind": kind,
            "terminalId": self.id,
            "token": self.token,
        });
        if let (Some(hello), Value::Object(fields)) = (hello.as_object_mut(), fields) {
            hello.extend(fields);
            if let Some(job) = &self.job {
                let mut background = json!({ "job": job });
                if self.outside {
                    background["outside"] = Value::Bool(true);
                }
                hello.insert("background".into(), background);
            }
        }
        format!("{hello}\n")
    }
}

/// The runtime a connection runs on: one thread, as the relay carries one connection.
pub fn runtime() -> io::Result<Runtime> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
}

pub type Reader = Box<dyn AsyncRead + Unpin + Send>;
pub type Writer = Box<dyn AsyncWrite + Unpin + Send>;

#[cfg(unix)]
pub async fn connect(endpoint: &str) -> io::Result<(Reader, Writer)> {
    let stream = tokio::net::UnixStream::connect(endpoint).await?;
    let (reader, writer) = stream.into_split();
    Ok((Box::new(reader), Box::new(writer)))
}

#[cfg(windows)]
pub async fn connect(endpoint: &str) -> io::Result<(Reader, Writer)> {
    use std::time::Duration;

    use tokio::net::windows::named_pipe::ClientOptions;

    // Every instance busy: another agent's relay or hook is connecting this moment.
    const PIPE_BUSY: i32 = 231;
    let mut tries = 0;
    let pipe = loop {
        match ClientOptions::new().open(endpoint) {
            Ok(pipe) => break pipe,
            Err(error) if error.raw_os_error() == Some(PIPE_BUSY) && tries < 40 => {
                tries += 1;
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Err(error) => return Err(error),
        }
    };
    let (reader, writer) = tokio::io::split(pipe);
    Ok((Box::new(reader), Box::new(writer)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_protocol_first_so_the_runner_knows_its_line() {
        let terminal = Terminal {
            id: "t1".into(),
            endpoint: "/tmp/reports".into(),
            token: "secret".into(),
            job: None,
            outside: false,
        };
        assert_eq!(
            terminal.hello("mcp", json!({})),
            "{\"relay\":2,\"kind\":\"mcp\",\"terminalId\":\"t1\",\"token\":\"secret\"}\n"
        );
        assert_eq!(
            terminal.hello("hook", json!({ "agent": "claude", "event": "Stop" })),
            "{\"relay\":2,\"kind\":\"hook\",\"terminalId\":\"t1\",\"token\":\"secret\",\"agent\":\"claude\",\"event\":\"Stop\"}\n"
        );
    }
    #[test]
    fn names_the_background_session_it_runs_in_and_reaches_the_runner_that_serves_them() {
        let terminal = || Terminal {
            id: "t1".into(),
            endpoint: "/tmp/gone".into(),
            token: "old".into(),
            job: Some("/home/me/.claude/jobs/1f9a65d2".into()),
            outside: false,
        };
        let served = terminal().served(Some(("/tmp/now".into(), "new".into())));
        assert_eq!(served.endpoint, "/tmp/now");
        assert_eq!(
            served.hello("mcp", json!({})),
            "{\"relay\":2,\"kind\":\"mcp\",\"terminalId\":\"t1\",\"token\":\"new\",\"background\":{\"job\":\"/home/me/.claude/jobs/1f9a65d2\"}}\n"
        );
        // Nothing written there, as by a runner older than this: the environment's stand.
        assert_eq!(terminal().served(None).endpoint, "/tmp/gone");
    }

    #[test]
    fn reaches_the_runner_from_a_background_session_started_outside_its_terminals_only() {
        let job = || Some("/home/me/.claude/jobs/1f9a65d2".to_owned());
        let serving = || Some(("/tmp/now".to_owned(), "new".to_owned()));
        let none = || (None, None, None);
        let outside = Terminal::of(none(), job(), serving()).unwrap();
        assert_eq!(
            outside.hello("hook", json!({})),
            "{\"relay\":2,\"kind\":\"hook\",\"terminalId\":\"\",\"token\":\"new\",\"background\":{\"job\":\"/home/me/.claude/jobs/1f9a65d2\",\"outside\":true}}\n"
        );
        assert!(Terminal::of(none(), job(), None).is_none());
        assert!(Terminal::of(none(), None, None).is_none());
    }

    #[test]
    fn reads_where_background_sessions_are_served_only_from_a_whole_file() {
        let dir =
            std::env::temp_dir().join(format!("novadeck-relay-serving-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("background.json");
        assert_eq!(serving(&file), None);
        std::fs::write(&file, "{\"endpoint\":\"/tmp/now\"").unwrap();
        assert_eq!(serving(&file), None);
        std::fs::write(&file, "{\"endpoint\":\"/tmp/now\",\"token\":\"new\"}").unwrap();
        assert_eq!(serving(&file), Some(("/tmp/now".into(), "new".into())));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
