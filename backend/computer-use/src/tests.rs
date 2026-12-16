use super::*;
use platform::*;
use std::{cell::RefCell, rc::Rc, time::Instant};

#[derive(Default)]
struct Fake {
    events: Rc<RefCell<Vec<String>>>,
    key_times: Rc<RefCell<Vec<Instant>>>,
    fail_key: Option<Key>,
    moves: usize,
    fail_move: Option<usize>,
    stop_on_move: Option<usize>,
    on_capture: Option<Stop>,
    stop: Option<Stop>,
}

impl Desktop for Fake {
    fn screen(&self) -> Screen {
        Screen {
            width: 3072,
            height: 4,
        }
    }
    fn stopped(&mut self) -> Option<Stop> {
        self.stop
    }
    fn capture(&mut self, _longest: u32) -> Result<Picture> {
        if let Some(reason) = self.on_capture {
            self.stop = Some(reason);
            return Err(Error::unavailable("Capture stopped."));
        }
        Ok(Picture {
            width: 3072,
            height: 4,
            rgb: vec![123; 3072 * 4 * 3],
        })
    }
    fn move_to(&mut self, x: f64, y: f64) -> Result<()> {
        self.events.borrow_mut().push(format!("move {x} {y}"));
        self.moves += 1;
        if self.stop_on_move == Some(self.moves) {
            self.stop = Some(Stop::User);
        }
        if self.fail_move == Some(self.moves) {
            return Err(Error::failed("Move failed."));
        }
        Ok(())
    }
    fn button(&mut self, button: Button, down: bool) -> Result<()> {
        self.events.borrow_mut().push(format!("{button:?} {down}"));
        Ok(())
    }
    fn scroll(&mut self, right: i32, down: i32) -> Result<()> {
        self.events
            .borrow_mut()
            .push(format!("scroll {right} {down}"));
        Ok(())
    }
    fn key(&mut self, key: Key, down: bool) -> Result<()> {
        self.events.borrow_mut().push(format!("{key:?} {down}"));
        self.key_times.borrow_mut().push(Instant::now());
        if down && self.fail_key == Some(key) {
            return Err(Error::failed("Key failed."));
        }
        Ok(())
    }
    fn type_text(&mut self, _: &str, _: &mut motion::Typing) -> Result<()> {
        unreachable!()
    }
}

#[test]
fn rejects_malformed_requests_before_input() {
    for line in [
        r#"{"op":"close"}"#,
        r#"{"op":"screenshot","id":1,"longest":1400}"#,
        r#"{"op":"screenshot","id":1,"longest":0}"#,
        r#"{"op":"screenshot","id":1,"longest":null}"#,
        r#"{"op":"move","id":4,"x":1,"y":-1}"#,
        r#"{"op":"key","id":2,"keys":"a","text":"b"}"#,
    ] {
        assert!(parse(line).1.is_err());
    }
    assert!(keys::chord("ctrl+ctrl+a").is_err());
    assert!(keys::chord("a+b").is_err());
    assert_eq!(
        keys::chord("cmd+Shift+F12").unwrap(),
        [Key::Meta, Key::Shift, Key::Function(12)]
    );
}

#[test]
fn holds_the_complete_chord_then_releases_in_reverse_order() {
    for (keys, last, remaining, hold_ms) in [
        ("ctrl+shift+a", "Char('a')", 18_000, 20),
        ("ctrl+shift+enter", "Enter", 2_040, 5),
    ] {
        let fake = Fake::default();
        let events = fake.events.clone();
        let times = fake.key_times.clone();
        let mut session = Session::new(Box::new(fake));
        session
            .run(Action::Key { keys: keys.into() }, remaining)
            .unwrap();
        assert_eq!(
            *events.borrow(),
            [
                "Ctrl true",
                "Shift true",
                &format!("{last} true"),
                &format!("{last} false"),
                "Shift false",
                "Ctrl false"
            ]
        );
        let times = times.borrow();
        assert!(times[3] - times[2] >= Duration::from_millis(hold_ms));
    }
}

#[test]
fn releases_every_key_in_reverse_order_on_failure() {
    let fake = Fake {
        fail_key: Some(Key::Enter),
        ..Default::default()
    };
    let events = fake.events.clone();
    let mut session = Session::new(Box::new(fake));
    assert!(
        session
            .run(
                Action::Key {
                    keys: "ctrl+enter".into()
                },
                0
            )
            .is_err()
    );
    assert_eq!(
        *events.borrow(),
        ["Ctrl true", "Enter true", "Enter false", "Ctrl false"]
    );
}

#[test]
fn input_uses_the_last_returned_picture_even_when_the_limit_changes() {
    let fake = Fake::default();
    let events = fake.events.clone();
    let mut session = Session::new(Box::new(fake));
    for (request, width, target) in [
        (
            r#"{"op":"screenshot","id":1,"longest":1024}"#,
            1024,
            "move 7 1.5",
        ),
        (
            r#"{"op":"screenshot","id":2,"longest":1280}"#,
            1280,
            "move 5.5 0.5",
        ),
        (r#"{"op":"screenshot","id":3}"#, 1536, "move 4.5 0.5"),
    ] {
        let action = parse(request).1.unwrap().action;
        let reply = session.run(action, 0).unwrap();
        assert_eq!(reply["width"], width);
        session.run(Action::Move { x: 2, y: 0 }, 0).unwrap();
        assert_eq!(events.borrow().last().unwrap(), target);
    }
}

#[test]
fn maps_only_valid_picture_positions_and_releases_a_failed_drag() {
    let fake = Fake {
        fail_move: Some(2),
        ..Default::default()
    };
    let events = fake.events.clone();
    let mut session = Session::new(Box::new(fake));
    assert!(session.run(Action::Move { x: 0, y: 0 }, 0).is_err());
    let reply = session
        .run(Action::Screenshot { longest: 1536 }, 0)
        .unwrap();
    assert_eq!(reply["width"], 1536);
    assert_eq!(reply["height"], 2);
    assert_eq!(reply["still"], true);
    assert_eq!(reply["mime"], "image/png");
    assert!(reply["png"].as_str().unwrap().starts_with("iVBOR"));
    assert!(session.run(Action::Move { x: 1536, y: 1 }, 0).is_err());
    let (id, action) = parse(r#"{"op":"drag","id":11,"x":10,"y":1,"toX":30,"toY":1}"#);
    assert_eq!(id, 11);
    assert!(session.run(action.unwrap().action, 0).is_err());
    let events = events.borrow();
    assert_eq!(events[..2], ["move 20.5 2.5", "Left true"]);
    assert!(events[2].starts_with("move "));
    assert_eq!(events[3..], ["Left false"]);
}

#[test]
fn measures_a_whole_drag_and_resets_the_counts_for_the_next_action() {
    let mut session = Session::new(Box::new(Fake::default()));
    session
        .run(Action::Screenshot { longest: 1536 }, 0)
        .unwrap();
    let drag = session
        .run(
            Action::Drag {
                x: 0,
                y: 1,
                to_x: 1200,
                to_y: 1,
            },
            0,
        )
        .unwrap();
    assert!(drag["inputMs"].is_number());
    assert_eq!(drag["pointer"]["frames"], 11);
    assert_eq!(drag["pointer"]["endpointReached"], true);
    assert!(drag["pointer"]["displacement"].as_f64().unwrap() >= 2400.);
    let next = session.run(Action::Move { x: 1203, y: 1 }, 0).unwrap();
    assert_eq!(
        next["pointer"],
        json!({
            "frames":1, "displacement":6., "endpointReached":true,
            "minIntervalMs":0., "maxIntervalMs":0., "meanIntervalMs":0.
        })
    );
}

#[test]
fn stops_during_a_drag_and_releases_the_button() {
    let fake = Fake {
        stop_on_move: Some(4),
        ..Default::default()
    };
    let events = fake.events.clone();
    let mut session = Session::new(Box::new(fake));
    session
        .run(Action::Screenshot { longest: 1536 }, 0)
        .unwrap();
    let action = Action::Drag {
        x: 0,
        y: 1,
        to_x: 1200,
        to_y: 1,
    };
    assert!(session.run(action, 0).is_err());
    let events = events.borrow();
    assert_eq!(events[1], "Left true");
    assert_eq!(events.len(), 6);
    assert_eq!(events[5], "Left false");
}

#[test]
fn repeated_clicks_stay_put_and_wheel_notches_keep_their_signs_and_totals() {
    let fake = Fake::default();
    let events = fake.events.clone();
    let mut session = Session::new(Box::new(fake));
    session
        .run(Action::Screenshot { longest: 1536 }, 0)
        .unwrap();
    session
        .run(
            Action::Click {
                x: 2,
                y: 1,
                button: Button::Left,
                count: 2,
            },
            0,
        )
        .unwrap();
    session
        .run(
            Action::Scroll {
                x: 3,
                y: 1,
                right: -2,
                down: 3,
            },
            0,
        )
        .unwrap();
    assert_eq!(
        *events.borrow(),
        [
            "move 4.5 2.5",
            "Left true",
            "Left false",
            "Left true",
            "Left false",
            "move 6.5 2.5",
            "scroll -1 1",
            "scroll -1 1",
            "scroll 0 1"
        ]
    );
}

#[test]
fn ignores_a_caret_but_counts_a_larger_redraw() {
    let plain = Picture {
        width: 30,
        height: 30,
        rgb: vec![0; 30 * 30 * 3],
    };
    let mut next = plain.clone();
    next.rgb[..90].fill(200);
    assert!(!plain.changed(&next));
    next.rgb.fill(8);
    assert!(!plain.changed(&next));
    next.rgb[..1200].fill(9);
    assert!(plain.changed(&next));
}

#[test]
fn identifies_unknown_keys_and_lists_alternatives() {
    let error = keys::chord("ctrl+foobar").unwrap_err();
    assert!(error.message.contains("foobar"));
    assert!(error.message.contains("enter"));
}

fn replies(ops: &[&str], on_capture: Option<Stop>) -> Vec<Value> {
    let (tx, rx) = mpsc::channel();
    for (id, op) in ops.iter().enumerate() {
        tx.send(parse(&json!({"id":id, "op":op}).to_string()))
            .unwrap();
    }
    drop(tx);
    let mut out = Vec::new();
    serve(rx, &mut out, || {
        Ok((
            "fake",
            Box::new(Fake {
                on_capture,
                ..Default::default()
            }),
        ))
    })
    .unwrap();
    out.split(|b| *b == b'\n')
        .filter(|line| !line.is_empty())
        .map(|line| serde_json::from_slice(line).unwrap())
        .collect()
}

#[test]
fn reports_screenshot_phases_and_failed_input_time_on_stdout() {
    let replies = replies(&["open", "screenshot", "open"], None);
    let shot = &replies[1];
    let ms = |key: &str| shot[key].as_f64().unwrap();
    assert!(ms("captureMs") >= 0. && ms("encodeMs") >= 0.);
    assert!(ms("stabilizeMs") >= 50.);
    assert!(ms("totalMs") >= ms("captureMs") + ms("stabilizeMs") + ms("encodeMs"));
    assert!(ms("inputMs") >= ms("totalMs"));
    assert!(shot.get("pointer").is_none());
    assert_eq!(replies[2]["ok"], false);
    assert!(replies[2]["inputMs"].is_number());
}

#[test]
fn key_input_ms_includes_release() {
    let fake = Fake::default();
    let times = fake.key_times.clone();
    let mut session = Session::new(Box::new(fake));
    let reply = session
        .run(
            Action::Key {
                keys: "ctrl+a".into(),
            },
            18_000,
        )
        .unwrap();
    let times = times.borrow();
    let first_press = times[0];
    let last_release = *times.last().unwrap();
    let span_ms = (last_release - first_press).as_secs_f64() * 1000.;
    let input_ms = reply["inputMs"].as_f64().unwrap();
    assert!(
        input_ms >= span_ms,
        "inputMs ({input_ms}) must include release time (span {span_ms})"
    );
}

#[test]
fn close_releases_the_desktop_and_allows_another_open() {
    let r = replies(&["open", "close", "screenshot", "open", "close"], None);
    assert_eq!(r.len(), 5);
    assert_eq!(
        r[0],
        json!({"id":0, "system":"fake","screen":{"width":1536,"height":2},"ok":true})
    );
    assert_eq!(r[1], json!({"id":1, "ok":true}));
    assert_eq!(r[2]["ok"], false);
    assert_eq!(r[3]["ok"], true);
    assert_eq!(r[4], json!({"id":4, "ok":true}));
    assert!(
        parse(r#"{"op":"open","id":0,"extra":"unexpected"}"#)
            .1
            .is_err()
    );
}

#[test]
fn system_stop_replaces_the_pending_reply_and_user_stop_exits() {
    let ops = ["open", "screenshot", "open"];
    let reason = "The output was removed.";
    let r = replies(&ops, Some(Stop::System(reason)));
    assert_eq!(r.len(), 3);
    assert_eq!(
        r[1],
        json!({"event":"stopped","by":"system","reason":reason})
    );
    assert_eq!(r[2]["ok"], true);
    let r = replies(&ops, Some(Stop::User));
    assert_eq!(r.len(), 2);
    assert_eq!(r[1]["by"], "user");
    assert!(r[1]["reason"].is_string());
}
