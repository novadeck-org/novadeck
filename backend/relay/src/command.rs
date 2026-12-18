//! `novadeck <command>`, as the person types it in a shell on this computer: the runner that
//! holds the data folder runs it, and this prints what it says and ends as it says. The runner
//! names its endpoint in the folder's `runner.json` (backend/runner/src/runner-lock.ts) and
//! removes that file as it ends; one a crash left names an endpoint nobody answers.
//!
//! It sends one line, `{"command": 1, "args": ["invite"]}`, and the runner answers with lines of
//! JSON: `{"out": "<line>"}` for each line to print, then `{"exit": <code>}`
//! (backend/runner/src/command-line/listen.ts).

use std::io::{self, Write};
use std::path::Path;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::{complain, endpoint};

const NOT_RUNNING: &str = "Novadeck isn't running. Open it and try again.";
// A crash leaves the file behind, so this is said both of one that ended and one that runs.
const UNREACHED: &str =
    "Novadeck can't be reached. Open it, or restart it if it's open, and try again.";
const STOPPED: &str = "Novadeck stopped before it finished. Open it and try again.";

/// What the runner said: a line to print, or the exit code.
#[derive(Debug, PartialEq)]
enum Said {
    Out(String),
    Exit(u8),
}

/// One line of the runner's answer; None for a line this relay doesn't know.
fn said(line: &str) -> Option<Said> {
    let value: Value = serde_json::from_str(line).ok()?;
    if let Some(out) = value.get("out").and_then(Value::as_str) {
        return Some(Said::Out(out.to_owned()));
    }
    let code = value.get("exit").and_then(Value::as_u64)?;
    Some(Said::Exit(u8::try_from(code).unwrap_or(1)))
}

/// The endpoint the runner on `folder` names in its `runner.json`, or what to tell the person: no
/// file is no runner, and a file naming none is a runner the command can't reach.
fn endpoint_in(folder: &Path) -> Result<String, &'static str> {
    let text = std::fs::read_to_string(folder.join("runner.json")).map_err(|_| NOT_RUNNING)?;
    let value: Value = serde_json::from_str(&text).map_err(|_| UNREACHED)?;
    let endpoint = value.get("commands").and_then(Value::as_str);
    endpoint.map(str::to_owned).ok_or(UNREACHED)
}

/// Has the runner on `folder` run `args`; the exit code.
pub fn run(folder: &Path, args: &[String]) -> u8 {
    let endpoint = match endpoint_in(folder) {
        Ok(endpoint) => endpoint,
        Err(reason) => {
            complain(reason);
            return 1;
        }
    };
    let Ok(runtime) = endpoint::runtime() else {
        complain("Novadeck couldn't start the command. Try again.");
        return 1;
    };
    let code = runtime.block_on(ask(&endpoint, args));
    runtime.shutdown_background();
    code.unwrap_or_else(|reason| {
        complain(reason);
        1
    })
}

async fn ask(endpoint: &str, args: &[String]) -> Result<u8, &'static str> {
    let (reader, mut writer) = endpoint::connect(endpoint).await.map_err(|_| UNREACHED)?;
    let request = format!("{}\n", json!({ "command": 1, "args": args }));
    writer
        .write_all(request.as_bytes())
        .await
        .map_err(|_| STOPPED)?;
    let _ = writer.flush().await;
    // The writer stays open until the answer: Windows' named pipes end both ways at once.
    let mut lines = BufReader::new(reader).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        match said(&line) {
            Some(Said::Out(line)) => {
                // A reader that closed its end, as `| head` does, is no failure.
                let _ = writeln!(io::stdout(), "{line}");
            }
            Some(Said::Exit(code)) => return Ok(code),
            None => {}
        }
    }
    Err(STOPPED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_runners_lines() {
        assert_eq!(
            said(r#"{"out":"Linked to vps."}"#),
            Some(Said::Out("Linked to vps.".to_owned()))
        );
        assert_eq!(said(r#"{"exit":0}"#), Some(Said::Exit(0)));
        assert_eq!(said(r#"{"exit":2}"#), Some(Said::Exit(2)));
        // A code no process can end with is a failure, never taken for success.
        assert_eq!(said(r#"{"exit":256}"#), Some(Said::Exit(1)));
        assert_eq!(said(r#"{"later":1}"#), None);
        assert_eq!(said("not json"), None);
    }

    #[test]
    fn finds_the_endpoint_only_where_a_runner_names_one() {
        let folder = std::env::temp_dir().join(format!("novadeck-command-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        assert_eq!(endpoint_in(&folder), Err(NOT_RUNNING));
        let file = folder.join("runner.json");
        std::fs::write(&file, r#"{"pid":1,"port":null}"#).unwrap();
        assert_eq!(endpoint_in(&folder), Err(UNREACHED));
        std::fs::write(&file, r#"{"pid":1,"commands":"/tmp/c.sock"}"#).unwrap();
        assert_eq!(endpoint_in(&folder).as_deref(), Ok("/tmp/c.sock"));
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
