mod keys;
mod picture;
pub mod platform;
mod session;

use platform::{Error, Result};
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

fn parse(line: &str) -> (Value, Result<Action>) {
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

fn dispatch(session: &mut Option<Session>, action: Action) -> Result<Value> {
    match action {
        Action::Open { restore_token } if session.is_none() => {
            let (system, desktop) = platform::open(restore_token.as_deref())?;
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
            .run(action),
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
            let request = parse(&line);
            let close = matches!(request.1, Ok(Action::Close));
            if close {
                STOP.store(true, Ordering::Release);
            }
            if tx.send(request).is_err() || close {
                return;
            }
        }
        STOP.store(true, Ordering::Release);
    });
    let mut out = io::stdout().lock();
    let mut session = None;
    loop {
        if session.as_ref().is_some_and(Session::stopped) {
            drop(session);
            writeln!(out, "{}", json!({"event":"stopped"}))?;
            break;
        }
        let (id, action) = match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(request) => request,
            Err(mpsc::RecvTimeoutError::Timeout) if !stopping() => continue,
            Err(_) => break,
        };
        let close = matches!(action, Ok(Action::Close));
        let result = action.and_then(|op| dispatch(&mut session, op));
        let mut reply = match result {
            Ok(mut info) => {
                info["ok"] = json!(true);
                info
            }
            Err(error) => json!({"ok":false,"code":error.code,"message":error.message}),
        };
        if close {
            session.take();
        }
        reply["id"] = id;
        writeln!(out, "{reply}")?;
        out.flush()?;
        if close {
            break;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
