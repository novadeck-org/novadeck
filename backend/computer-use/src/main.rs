mod keys;
mod motion;
mod picture;
pub mod platform;
mod session;

use platform::{Error, Opened, Result, Stop};
use serde_json::{Value, json};
use session::{Action, Session};
use std::{
    io::{self, BufRead, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};

static STOP: AtomicBool = AtomicBool::new(false);

pub fn stopping() -> bool {
    STOP.load(Ordering::Acquire)
}

#[cfg(unix)]
extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Ordering::Release);
}

#[derive(serde::Deserialize)]
struct Request {
    #[serde(rename = "remainingMs")]
    remaining_ms: Option<u64>,
    #[serde(flatten)]
    action: Action,
}

fn parse(line: &str) -> (Value, Result<Request>) {
    let bad = || Error::invalid("Expected a numeric id and a valid desktop action.");
    let Ok(Value::Object(mut object)) = serde_json::from_str(line) else {
        return (Value::Null, Err(bad()));
    };
    let Some(id) = object.remove("id").filter(Value::is_u64) else {
        return (Value::Null, Err(bad()));
    };
    (
        id,
        serde_json::from_value(Value::Object(object)).map_err(|_| bad()),
    )
}

fn dispatch(
    session: &mut Option<Session>,
    Request {
        action,
        remaining_ms,
    }: Request,
    open: &mut impl FnMut() -> Result<Opened>,
) -> Result<Value> {
    match action {
        Action::Open {} if session.is_none() => {
            let (system, desktop) = open()?;
            let opened = Session::new(desktop);
            let info = opened.description(system)?;
            *session = Some(opened);
            Ok(info)
        }
        Action::Close | Action::Release => {
            if let Some(s) = session {
                s.release()?;
            }
            Ok(json!({}))
        }
        _ => session
            .as_mut()
            .ok_or_else(|| Error::invalid("Open the desktop first."))?
            .run(action, remaining_ms.unwrap_or(18_000)),
    }
}

fn main() -> io::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!(
            "novadeck-computer-use {} (protocol 1)",
            env!("CARGO_PKG_VERSION")
        );
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    if !platform::macos::start()? {
        return Ok(());
    }

    #[cfg(unix)]
    for signal in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
        // SAFETY: stop only stores a flag. All platform cleanup stays on the main thread.
        unsafe {
            libc::signal(signal, stop as *const () as libc::sighandler_t);
        }
    }

    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in io::stdin()
            .lock()
            .lines()
            .map_while(std::result::Result::ok)
        {
            if tx.send(parse(&line)).is_err() {
                return;
            }
        }
        STOP.store(true, Ordering::Release);
    });
    let mut helper = platform::Helper::default();
    serve(rx, io::stdout().lock(), || helper.open())
}

fn serve(
    rx: mpsc::Receiver<(Value, Result<Request>)>,
    mut out: impl Write,
    mut open: impl FnMut() -> Result<Opened>,
) -> io::Result<()> {
    let mut session: Option<Session> = None;
    while !stopping() {
        let (id, action) = match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(request) => request,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if report_stop(&mut session, &mut out)? == Some(Stop::User) {
                    break;
                }
                continue;
            }
            Err(_) => break,
        };
        let close = matches!(
            action,
            Ok(Request {
                action: Action::Close,
                ..
            })
        );
        let result = action.and_then(|op| dispatch(&mut session, op, &mut open));
        // A terminal event also settles the in-flight action. Don't send
        // a second reply that could be mistaken for the next hold's answer.
        if let Some(stop) = report_stop(&mut session, &mut out)? {
            if stop == Stop::User {
                break;
            }
            continue;
        }
        let mut reply = match result {
            Ok(mut info) => {
                info["ok"] = json!(true);
                info
            }
            Err(error) => {
                let mut reply = json!({"ok":false,"code":error.code,"message":error.message});
                if let Some(ms) = error.input_ms {
                    reply["inputMs"] = json!(ms);
                }
                reply
            }
        };
        if close {
            session.take();
        }
        reply["id"] = id;
        writeln!(out, "{reply}")?;
        out.flush()?;
    }
    Ok(())
}

fn report_stop(session: &mut Option<Session>, out: &mut impl Write) -> io::Result<Option<Stop>> {
    let stop = session.as_mut().and_then(Session::stopped);
    if let Some(stop) = stop {
        session.take();
        let (by, reason) = match stop {
            Stop::User => ("user", "Screen sharing was stopped from the desktop."),
            Stop::System(reason) => ("system", reason),
        };
        writeln!(
            out,
            "{}",
            json!({"event":"stopped", "by":by, "reason":reason})
        )?;
        out.flush()?;
    }
    Ok(stop)
}

#[cfg(test)]
mod tests;
