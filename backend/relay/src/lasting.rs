//! The MCP session of an agent that outlives the runner, as one in Claude Code's background
//! service does each time Novadeck restarts: the relay carries its lines as `mcp.rs` does, and
//! once the runner goes away joins the next one. Nothing the agent sent is ever sent again: a
//! call under way then is answered that it may have been done, and one made while no runner is
//! there that Novadeck is restarting. The runner keeps nothing of a session between lines, so a
//! new one needs only the relay's first line; the agent is told its tools may have changed.
//! A session of a service started outside Novadeck may have nothing to do with it, so its agent
//! waits for no runner: the relay answers it with no tools, until one takes the session.
//! It ends with its agent, whose side of the pipe closes however it ends.

use std::pin::Pin;
use std::time::Duration;

use serde_json::{Map, Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};

use crate::endpoint::Writer;
use crate::mcp::{END, REFUSED, Session};

/// The wait before the first try to join the next runner, doubled for each after it.
const FIRST_WAIT: Duration = Duration::from_millis(250);
const LONGEST_WAIT: Duration = Duration::from_secs(5);
/// The longest in a session no runner has taken yet.
const LONGEST_UNTAKEN: Duration = Duration::from_secs(60);

/// How many runners in a row may turn the relay away before it stops trying: one is as likely
/// a runner that ended as it was reached.
const MOST_REFUSALS: u32 = 3;

const LOST: &str = "Novadeck restarted while this call was under way: it may or may not have been \
                    done. Check before you make it again.";
const AWAY: &str = "Novadeck is restarting: nothing was done. Try again shortly.";
const TOO_OLD: &str = "Novadeck was updated and no longer takes this session's connection: nothing \
                       was done. Its tools come back once the user exits this session and resumes it.";

const LIST_CHANGED: &str =
    "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}\n";

pub type Joining = Pin<Box<dyn Future<Output = Result<Session, &'static str>>>>;

enum Runner {
    Here(Session),
    Away(Joining),
    /// None is tried any more.
    Refused,
}

/// Answers a request of the agent's in the runner's place; a tool's as its result, which the
/// model reads.
fn instead(id: &Value, tool: bool, why: &str) -> String {
    let mut answer = json!({ "jsonrpc": "2.0", "id": id });
    if tool {
        answer["result"] = json!({ "content": [{ "type": "text", "text": why }], "isError": true });
    } else {
        answer["error"] = json!({ "code": -32000, "message": why });
    }
    format!("{answer}\n")
}

/// The id of a request of the agent's, and whether it calls a tool; None for what needs no answer.
fn request(message: &Map<String, Value>) -> Option<(Value, bool)> {
    let method = message.get("method")?.as_str()?;
    let id = message.get("id").filter(|id| !id.is_null())?;
    Some((id.clone(), method == "tools/call"))
}

/// The runner's line as the agent gets it: its handshake says the tools may change, as they may
/// with the next runner.
fn told(line: &[u8], message: Option<Value>) -> Vec<u8> {
    let Some(mut message) = message else {
        return line.to_vec();
    };
    match message.pointer_mut("/result/capabilities/tools") {
        Some(Value::Object(tools)) => {
            tools.insert("listChanged".into(), Value::Bool(true));
            format!("{message}\n").into_bytes()
        }
        _ => line.to_vec(),
    }
}

async fn write(to: &mut (impl AsyncWrite + Unpin), bytes: &[u8]) -> bool {
    to.write_all(bytes).await.is_ok() && to.flush().await.is_ok()
}

/// Carries the agent's lines and the runner's until the agent closes its side. `join` reaches
/// the runner that is there now, after a wait. With no `session` to start with, `alone` answers
/// the agent until a runner takes it.
pub async fn carry(
    from_agent: impl AsyncRead + Unpin,
    mut to_agent: impl AsyncWrite + Unpin,
    session: Option<Session>,
    alone: impl Fn(&str) -> Option<String>,
    join: impl Fn(Duration) -> Joining,
) {
    let mut from_agent = BufReader::new(from_agent);
    // Whether a runner took it yet, and the agent was told of tools that may have changed since.
    let mut taken = session.is_some();
    let mut listed = taken;
    let mut runner = session.map_or_else(|| Runner::Away(join(Duration::ZERO)), Runner::Here);
    // What was read of a line whose end has yet to come, kept as the other side is served.
    let (mut asked, mut answered) = (Vec::new(), Vec::new());
    let mut pending: Vec<(Value, bool)> = Vec::new();
    let mut wait = FIRST_WAIT;
    let mut refusals = 0;
    loop {
        let lost = tokio::select! {
            read = from_agent.read_until(b'\n', &mut asked) => {
                if !matches!(read, Ok(1..)) {
                    return finish(runner, to_agent).await;
                }
                let line = std::mem::take(&mut asked);
                let message = serde_json::from_slice::<Value>(&line).ok();
                let request = message.as_ref().and_then(Value::as_object).and_then(request);
                if !taken {
                    listed |= message.as_ref().is_some_and(|message| message["method"] == "tools/list");
                    if let Some(answer) = alone(&String::from_utf8_lossy(&line))
                        && !write(&mut to_agent, format!("{answer}\n").as_bytes()).await
                    {
                        return;
                    }
                    continue;
                }
                let why = match &mut runner {
                    Runner::Here((_, to_runner)) => {
                        pending.extend(request.clone());
                        // Lost, it is answered below with the rest.
                        if write(to_runner, &line).await { continue } else { None }
                    }
                    Runner::Away(_) => Some(AWAY),
                    Runner::Refused => Some(TOO_OLD),
                };
                if let Some(why) = why {
                    if let Some((id, tool)) = request
                        && !write(&mut to_agent, instead(&id, tool, why).as_bytes()).await
                    {
                        return;
                    }
                    continue;
                }
                true
            }
            read = answer(&mut runner, &mut answered) => match read {
                Heard::Line => {
                    let line = std::mem::take(&mut answered);
                    let message = serde_json::from_slice::<Value>(&line).ok();
                    let id = message.as_ref().and_then(|message| message.get("id"));
                    pending.retain(|(each, _)| Some(each) != id);
                    (wait, refusals) = (FIRST_WAIT, 0);
                    if !write(&mut to_agent, &told(&line, message)).await {
                        return;
                    }
                    false
                }
                Heard::Ended => true,
                Heard::Joined(Ok(session)) => {
                    runner = Runner::Here(session);
                    taken = true;
                    if listed && !write(&mut to_agent, LIST_CHANGED.as_bytes()).await {
                        return;
                    }
                    false
                }
                Heard::Joined(Err(why)) => {
                    // One that holds a session it hasn't taken ends it unanswered too, as it closes.
                    refusals = if taken && why == REFUSED { refusals + 1 } else { 0 };
                    if refusals == MOST_REFUSALS {
                        crate::complain("Novadeck's relay offers no tools any more: its runner turned it away.");
                        runner = Runner::Refused;
                        continue;
                    }
                    true
                }
            },
        };
        if !lost {
            continue;
        }
        answered.clear();
        for (id, tool) in pending.drain(..) {
            if !write(&mut to_agent, instead(&id, tool, LOST).as_bytes()).await {
                return;
            }
        }
        runner = Runner::Away(join(wait));
        wait = (wait * 2).min(if taken { LONGEST_WAIT } else { LONGEST_UNTAKEN });
    }
}

enum Heard {
    Line,
    Ended,
    Joined(Result<Session, &'static str>),
}

/// The runner's next line, read into `line`, or the next runner joined.
async fn answer(runner: &mut Runner, line: &mut Vec<u8>) -> Heard {
    match runner {
        Runner::Here((from_runner, _)) => match from_runner.read_until(b'\n', line).await {
            Ok(1..) if line.ends_with(b"\n") => Heard::Line,
            _ => Heard::Ended,
        },
        Runner::Away(joining) => Heard::Joined(joining.as_mut().await),
        Runner::Refused => std::future::pending().await,
    }
}

/// The agent closed its side: a runner that is there answers what is under way, then closes.
async fn finish(runner: Runner, mut to_agent: impl AsyncWrite + Unpin) {
    let Runner::Here((mut from_runner, mut to_runner)) = runner else {
        return;
    };
    let to_runner: &mut Writer = &mut to_runner;
    if write(to_runner, format!("\n{END}").as_bytes()).await {
        let _ = tokio::io::copy(&mut from_runner, &mut to_agent).await;
        let _ = to_agent.flush().await;
    }
}

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::collections::VecDeque;
    use std::rc::Rc;

    use tokio::io::{DuplexStream, Lines, ReadHalf, WriteHalf, duplex, split};

    use super::*;

    /// One side of a connection, read a line at a time.
    struct Side {
        lines: Lines<BufReader<ReadHalf<DuplexStream>>>,
        writer: WriteHalf<DuplexStream>,
    }

    impl Side {
        fn of(stream: DuplexStream) -> Side {
            let (reader, writer) = split(stream);
            Side {
                lines: BufReader::new(reader).lines(),
                writer,
            }
        }
        async fn says(&mut self, line: &str) {
            assert!(write(&mut self.writer, format!("{line}\n").as_bytes()).await);
        }
        async fn hears(&mut self) -> String {
            tokio::time::timeout(Duration::from_secs(5), self.lines.next_line())
                .await
                .expect("a line within five seconds")
                .unwrap()
                .expect("a line, not the end")
        }
    }

    fn runner() -> (Session, Side) {
        let (relay, runner) = duplex(4096);
        let (reader, writer) = split(relay);
        (
            (BufReader::new(Box::new(reader)), Box::new(writer)),
            Side::of(runner),
        )
    }

    const SEND: &str = r#"{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"send"}}"#;

    /// Runs `test` as the agent, with the first runner, over the runners that come `next`; the
    /// waits before each try are kept.
    fn run<T: Future<Output = ()>>(
        next: Vec<Result<Session, &'static str>>,
        test: impl FnOnce(Side, Side, Rc<RefCell<Vec<Duration>>>) -> T,
    ) {
        let waits = Rc::new(RefCell::new(Vec::new()));
        let next = RefCell::new(VecDeque::from(next));
        let join = |wait| {
            waits.borrow_mut().push(wait);
            let found = next.borrow_mut().pop_front();
            Box::pin(async move {
                match found {
                    Some(found) => found,
                    None => std::future::pending().await,
                }
            }) as Joining
        };
        crate::endpoint::runtime().unwrap().block_on(async {
            let (agent, relay) = duplex(4096);
            let (reader, writer) = split(relay);
            let (session, first) = runner();
            let alone = |_: &str| panic!("a runner took it");
            // The relay ends once the agent's side does, as the test drops it.
            tokio::join!(
                carry(reader, writer, Some(session), alone, join),
                test(Side::of(agent), first, waits.clone())
            );
        });
    }

    #[test]
    fn answers_a_call_the_runner_went_away_in_and_never_sends_it_again() {
        let (session, mut second) = runner();
        run(vec![Ok(session)], async move |mut agent, mut first, _| {
            agent.says(SEND).await;
            assert_eq!(first.hears().await, SEND);
            drop(first);
            let lost: Value = serde_json::from_str(&agent.hears().await).unwrap();
            assert_eq!(lost["id"], 7);
            assert_eq!(lost["result"]["isError"], true);
            assert_eq!(lost["result"]["content"][0]["text"], LOST);
            assert_eq!(format!("{}\n", agent.hears().await), LIST_CHANGED);
            // The next runner hears only what is asked from then on.
            let list = r#"{"jsonrpc":"2.0","id":8,"method":"tools/list"}"#;
            agent.says(list).await;
            assert_eq!(second.hears().await, list);
            second
                .says(r#"{"jsonrpc":"2.0","id":8,"result":{"tools":[]}}"#)
                .await;
            assert!(agent.hears().await.contains("\"id\":8"));
        });
    }

    #[test]
    fn answers_at_once_while_no_runner_is_there_and_waits_longer_each_time() {
        let gone = || Err("Novadeck's runner can't be reached");
        let next = (0..7).map(|_| gone()).collect();
        run(next, async move |mut agent, first, waits| {
            drop(first);
            while waits.borrow().len() < 8 {
                tokio::task::yield_now().await;
            }
            agent.says(SEND).await;
            assert!(agent.hears().await.contains(AWAY));
            let tried: Vec<_> = waits.borrow().iter().map(Duration::as_millis).collect();
            assert_eq!(tried, [250, 500, 1_000, 2_000, 4_000, 5_000, 5_000, 5_000]);
        });
    }

    #[test]
    fn says_so_once_the_runner_turns_it_away_instead_of_trying_forever() {
        let next = (0..5).map(|_| Err(REFUSED)).collect();
        run(next, async move |mut agent, first, waits| {
            drop(first);
            while waits.borrow().len() < 3 {
                tokio::task::yield_now().await;
            }
            tokio::task::yield_now().await;
            agent.says(SEND).await;
            assert!(agent.hears().await.contains(TOO_OLD));
            assert_eq!(waits.borrow().len(), 3);
        });
    }

    #[test]
    fn tells_the_agent_its_tools_may_change() {
        run(vec![], async move |mut agent, mut first, _| {
            first
                .says(r#"{"jsonrpc":"2.0","id":1,"result":{"capabilities":{"tools":{}}}}"#)
                .await;
            assert_eq!(
                agent.hears().await,
                r#"{"jsonrpc":"2.0","id":1,"result":{"capabilities":{"tools":{"listChanged":true}}}}"#
            );
        });
    }

    #[test]
    fn tries_on_in_a_session_no_runner_took_however_many_end() {
        let waits = RefCell::new(Vec::new());
        let join = |wait| {
            waits.borrow_mut().push(wait);
            let closes = waits.borrow().len() < 12;
            Box::pin(async move {
                if closes {
                    return Err(REFUSED);
                }
                std::future::pending().await
            }) as Joining
        };
        crate::endpoint::runtime().unwrap().block_on(async {
            let (agent, relay) = duplex(4096);
            let (reader, writer) = split(relay);
            let test = async {
                let _agent = agent;
                while waits.borrow().len() < 12 {
                    tokio::task::yield_now().await;
                }
            };
            tokio::join!(carry(reader, writer, None, |_: &str| None, join), test);
        });
        let longest = waits.borrow().iter().max().copied();
        assert_eq!(longest, Some(LONGEST_UNTAKEN));
    }

    #[test]
    fn answers_a_session_no_runner_took_at_once_and_tells_it_of_tools_once_one_does() {
        let versions = ["2025-11-25".to_owned()];
        let server = crate::idle::Server {
            name: "1.2.0",
            versions: &versions,
            changes: true,
        };
        let alone = |line: &str| crate::idle::answer(line, server);
        crate::endpoint::runtime().unwrap().block_on(async {
            let (agent, relay) = duplex(4096);
            let (reader, writer) = split(relay);
            let (session, mut runner) = runner();
            let shown = Rc::new(Cell::new(false));
            let next = RefCell::new(Some(session));
            // A runner that is there, and takes the session only once a terminal shows it.
            let join = |_| {
                let session = next.borrow_mut().take();
                let shown = shown.clone();
                Box::pin(async move {
                    while !shown.get() {
                        tokio::task::yield_now().await;
                    }
                    Ok(session.expect("one runner"))
                }) as Joining
            };
            // The relay ends once the agent's side does, as this drops it.
            let now = shown.clone();
            let test = async move {
                let mut agent = Side::of(agent);
                agent
                    .says(r#"{"jsonrpc":"2.0","id":0,"method":"initialize"}"#)
                    .await;
                assert!(agent.hears().await.contains(r#""listChanged":true"#));
                let list = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
                agent.says(list).await;
                assert!(agent.hears().await.contains(r#""tools":[]"#));
                now.set(true);
                assert_eq!(format!("{}\n", agent.hears().await), LIST_CHANGED);
                agent.says(list).await;
                assert_eq!(runner.hears().await, list);
            };
            tokio::join!(carry(reader, writer, None, alone, join), test);
        });
    }
}
