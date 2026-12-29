//! Novadeck's relay: what an agent starts for Novadeck's MCP server and its hooks. It
//! carries the agent's messages to the runner of the terminal it runs in, and the
//! runner's answers back, and answers by itself outside Novadeck's terminals. The runner
//! reads everything; the relay only carries it, so it stays small and starts at once,
//! for as long as an agent runs and for every hook it runs.
//!
//! On Windows it also reads for the runner what it would otherwise start PowerShell or
//! taskkill for: the registry's environment, and a terminal's process tree, which it ends.
//! On macOS it lists the processes each terminal started, by the variable that names it in
//! the environment they started with, among the app's own coalition (`tagged`).

mod allow;
mod ancestors;
mod command;
mod endpoint;
mod fetch;
mod hook;
mod idle;
#[cfg(windows)]
mod job;
#[cfg(windows)]
mod jobs;
mod lasting;
mod mcp;
mod order;
#[cfg(windows)]
mod processes;
#[cfg(windows)]
mod registry;
mod status_line;
#[cfg(target_os = "macos")]
mod tagged;

use std::collections::HashMap;
use std::io::{self, Write};
use std::path::Path;
use std::process::ExitCode;
use std::time::{SystemTime, UNIX_EPOCH};

/// The version of the protocol the relay and the runner speak (see dev-docs/backend-api.md,
/// "Relay protocol"); the runner takes the versions it knows.
pub const PROTOCOL: u32 = 2;

/// An environment variable's value, where it holds one.
pub fn variable(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

/// Wall-clock milliseconds since the Unix epoch, with their fraction; None on a clock set
/// before it.
pub fn epoch_ms() -> Option<f64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|since| since.as_secs_f64() * 1000.0)
}

const USAGE: &str = "usage: novadeck-relay mcp <server-version> <protocol-version>...
       novadeck-relay hook [--config <relay.json>] [--<option> <value>]... <agent> [event]
       novadeck-relay allow <settings.json> <rule> <file> [<extra rule>... -- <agent's arguments>...]
       novadeck-relay after <folder> <working directory>
       novadeck-relay fetch <agent>
       novadeck-relay command <data folder> <command> [<argument>...]
       novadeck-relay --version
       novadeck-relay environment                    (Windows)
       novadeck-relay tree <pid>[:<started-ms>]...   (Windows)
       novadeck-relay end <pid>:<started-ms>...      (Windows)
       novadeck-relay jobs                           (Windows)
       novadeck-relay held <file>
       novadeck-relay tagged <variable>              (macOS)";

/// The leading `--name value` options, and the arguments after them. Every option takes a
/// value, so one this relay doesn't know, from a newer runner's launcher, is passed over
/// whole rather than read as the agent.
fn options(args: &[String]) -> (HashMap<&str, &str>, &[String]) {
    let mut found = HashMap::new();
    let mut rest = args;
    while let [name, value, after @ ..] = rest {
        if !name.starts_with("--") {
            break;
        }
        found.insert(name.as_str(), value.as_str());
        rest = after;
    }
    (found, rest)
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.split_first() {
        Some((mode, _)) if mode == "--version" => {
            let _ = writeln!(
                io::stdout(),
                "novadeck-relay {} (protocol {PROTOCOL})",
                env!("CARGO_PKG_VERSION")
            );
            ExitCode::SUCCESS
        }
        // A hook always succeeds, so its agent never treats Novadeck as failing.
        Some((mode, rest)) if mode == "hook" => {
            let (options, rest) = options(rest);
            // What the runner tells it of the agents, from the file its launcher names.
            let config = hook::Config::read(options.get("--config").map(Path::new));
            let agent = rest.first().map_or("", String::as_str);
            let event = rest.get(1).map_or("", String::as_str);
            hook::run(agent, event, &config);
            ExitCode::SUCCESS
        }
        // A shim's: writes the person's allow rules with Novadeck's added to `file`, or fails,
        // and the shim passes no settings.
        Some((mode, [settings, rule, file, more @ ..])) if mode == "allow" => {
            // Extra rules, then `--` and the launch's own arguments: where one of them skips every
            // permission, the extras (the shipping gate's) aren't written.
            let (extra, launch) = more.split_at(
                more.iter()
                    .position(|each| each == "--")
                    .unwrap_or(more.len()),
            );
            let skipping = launch
                .iter()
                .any(|each| each == "--dangerously-skip-permissions");
            let mut rules = vec![rule.as_str()];
            if !skipping {
                rules.extend(extra.iter().map(String::as_str));
            }
            if allow::write_with(Path::new(settings), &rules, Path::new(file)) {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        // A shim's: succeeds where `folder` sorts after the agent's working directory, so adding it
        // leaves that directory first among Antigravity's workspaces (`order.rs`).
        Some((mode, [folder, cwd])) if mode == "after" => {
            if order::sorts_after(folder, cwd, cfg!(windows)) {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        // A launcher's: has the runner fetch Novadeck's own copy of an agent, showing its
        // progress, before the launcher starts it (`fetch.rs`).
        Some((mode, [name])) if mode == "fetch" && !name.is_empty() => {
            if fetch::run(name) {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        // `novadeck <command>`: the runner on the data folder runs it (`command.rs`).
        Some((mode, [folder, args @ ..])) if mode == "command" && !args.is_empty() => {
            ExitCode::from(command::run(Path::new(folder), args))
        }
        Some((mode, rest)) if mode == "mcp" => match rest.split_first() {
            Some((server, versions)) if !versions.is_empty() => {
                mcp::run(server, versions);
                ExitCode::SUCCESS
            }
            _ => usage(),
        },
        #[cfg(windows)]
        Some((mode, _)) if mode == "environment" => {
            registry::print();
            ExitCode::SUCCESS
        }
        // The user's processes that started with the variable, as JSON lines.
        #[cfg(target_os = "macos")]
        Some((mode, [name])) if mode == "tagged" && !name.is_empty() => {
            if tagged::print(name) {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        #[cfg(windows)]
        Some((mode, rest)) if mode == "tree" => match roots(rest) {
            Some(roots) if processes::print_trees(&roots) => ExitCode::SUCCESS,
            // Windows refused the snapshot: no tree is known, so the runner falls back.
            Some(_) => ExitCode::FAILURE,
            None => usage(),
        },
        #[cfg(windows)]
        Some((mode, rest)) if mode == "end" => match members(rest) {
            Some(members) => {
                processes::end(&members);
                ExitCode::SUCCESS
            }
            None => usage(),
        },
        #[cfg(windows)]
        Some((mode, [])) if mode == "jobs" => {
            jobs::run();
            ExitCode::SUCCESS
        }
        Some((mode, [file])) if mode == "held" => {
            held(Path::new(file), HELD_TRIES);
            ExitCode::SUCCESS
        }
        _ => usage(),
    }
}

/// How many times `held` looks for its file, 5 ms apart: about a quarter of a second, as a
/// Linux shell waits for its scope.
const HELD_TRIES: u32 = 40;

/// `novadeck-relay held <file>`: waits for `file`, which the runner makes once a shell's job
/// has settled, then removes it, so a cmd's startup command runs inside the job; after `tries`
/// looks it goes on all the same. cmd has no wait of its own short of a second.
fn held(file: &Path, tries: u32) {
    for _ in 0..tries {
        if file.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let _ = std::fs::remove_file(file);
}

/// Prints to stderr, where a failed write must not end the relay: `eprintln!` panics on
/// one, as where the agent closed its end of the pipe, and the release build aborts on a
/// panic.
pub fn complain(text: &str) {
    let _ = writeln!(io::stderr(), "{text}");
}

fn usage() -> ExitCode {
    complain(USAGE);
    ExitCode::from(2)
}

/// A process as `<pid>` or `<pid>:<started-ms>`; None where it is neither.
#[cfg(any(windows, test))]
fn pid_and_start(arg: &str) -> Option<(u32, Option<u64>)> {
    match arg.split_once(':') {
        Some((pid, started)) => Some((pid.parse().ok()?, Some(started.parse().ok()?))),
        None => Some((arg.parse().ok()?, None)),
    }
}

/// Each argument as `read` reads it, one or more; None where any can't be read.
#[cfg(any(windows, test))]
fn all<T>(args: &[String], read: impl Fn(&str) -> Option<T>) -> Option<Vec<T>> {
    let found: Option<Vec<T>> = args.iter().map(|arg| read(arg)).collect();
    found.filter(|found| !found.is_empty())
}

/// Roots as `<pid>` or `<pid>:<started-ms>`, each beside the argument that named it.
#[cfg(windows)]
fn roots(args: &[String]) -> Option<Vec<(String, processes::Root)>> {
    all(args, |arg| {
        let (pid, started) = pid_and_start(arg)?;
        Some((arg.to_owned(), processes::Root { pid, started }))
    })
}

/// Processes as `<pid>:<started-ms>`.
#[cfg(windows)]
fn members(args: &[String]) -> Option<Vec<processes::Member>> {
    all(args, |arg| match pid_and_start(arg)? {
        (pid, Some(started)) => Some(processes::Member { pid, started }),
        (_, None) => None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(each: &[&str]) -> Vec<String> {
        each.iter().map(|one| (*one).to_owned()).collect()
    }

    #[test]
    fn held_waits_for_its_file_and_removes_it_or_goes_on_without_it() {
        let file = std::env::temp_dir().join(format!("novadeck-held-{}", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let started = std::time::Instant::now();
        held(&file, 4);
        assert!(started.elapsed() >= std::time::Duration::from_millis(15));
        std::fs::write(&file, "").unwrap();
        let started = std::time::Instant::now();
        held(&file, 400);
        assert!(started.elapsed() < std::time::Duration::from_millis(500));
        assert!(!file.exists());
    }

    #[test]
    fn passes_over_options_it_doesnt_know_rather_than_read_them_as_the_agent() {
        let given = args(&["--config", "relay.json", "--newer", "x", "agy", "Stop"]);
        let (found, rest) = options(&given);
        assert_eq!(found.get("--config"), Some(&"relay.json"));
        assert_eq!(rest, args(&["agy", "Stop"]));
        let plain = args(&["claude", "Stop"]);
        assert_eq!(options(&plain).1, plain);
    }

    #[test]
    fn reads_processes_by_pid_or_by_pid_and_start_and_refuses_anything_else() {
        let processes = |given: &[&str]| all(&args(given), pid_and_start);
        assert_eq!(
            processes(&["12", "34:5600"]),
            Some(vec![(12, None), (34, Some(5600))])
        );
        assert_eq!(processes(&[]), None);
        assert_eq!(processes(&["12", "x"]), None);
        assert_eq!(processes(&["12:x"]), None);
        assert_eq!(processes(&["12:"]), None);
    }
}
