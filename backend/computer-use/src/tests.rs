use super::*;
use platform::*;
use std::{cell::RefCell, rc::Rc};

#[derive(Default)]
struct Fake {
    events: Rc<RefCell<Vec<String>>>,
    moves: usize,
}

impl Desktop for Fake {
    fn screen(&self) -> Screen {
        Screen {
            width: 3072,
            height: 4,
        }
    }
    fn capture(&mut self) -> Result<Picture> {
        Ok(Picture {
            width: 3072,
            height: 4,
            rgb: vec![123; 3072 * 4 * 3],
        })
    }
    fn move_to(&mut self, x: f64, y: f64) -> Result<()> {
        self.events.borrow_mut().push(format!("move {x} {y}"));
        self.moves += 1;
        if self.moves > 1 {
            return Err(Error::failed("Move failed."));
        }
        Ok(())
    }
    fn button(&mut self, button: Button, down: bool) -> Result<()> {
        self.events.borrow_mut().push(format!("{button:?} {down}"));
        Ok(())
    }
    fn scroll(&mut self, _: i32, _: i32) -> Result<()> {
        unreachable!()
    }
    fn key(&mut self, key: Key, down: bool) -> Result<()> {
        self.events.borrow_mut().push(format!("{key:?} {down}"));
        if down && key == Key::Enter {
            return Err(Error::failed("Key failed."));
        }
        Ok(())
    }
    fn type_text(&mut self, _: &str) -> Result<()> {
        unreachable!()
    }
}

#[test]
fn rejects_malformed_requests_before_input() {
    for line in [
        r#"{"op":"close"}"#,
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
fn releases_every_key_in_reverse_order_on_failure() {
    let fake = Fake::default();
    let events = fake.events.clone();
    let mut session = Session::new(Box::new(fake));
    assert!(
        session
            .run(Action::Key {
                keys: "ctrl+enter".into()
            })
            .is_err()
    );
    assert_eq!(
        *events.borrow(),
        ["Ctrl true", "Enter true", "Enter false", "Ctrl false"]
    );
}

#[test]
fn maps_only_valid_picture_positions_and_releases_a_failed_drag() {
    let fake = Fake::default();
    let events = fake.events.clone();
    let mut session = Session::new(Box::new(fake));
    assert!(session.run(Action::Move { x: 0, y: 0 }).is_err());
    let reply = session.run(Action::Screenshot).unwrap();
    assert_eq!(reply["width"], 1536);
    assert_eq!(reply["height"], 2);
    assert_eq!(reply["still"], true);
    assert_eq!(reply["mime"], "image/png");
    assert!(reply["png"].as_str().unwrap().starts_with("iVBOR"));
    assert!(session.run(Action::Move { x: 1536, y: 1 }).is_err());
    let (id, action) = parse(r#"{"op":"drag","id":11,"x":10,"y":1,"toX":30,"toY":1}"#);
    assert_eq!(id, 11);
    assert!(session.run(action.unwrap()).is_err());
    assert_eq!(
        *events.borrow(),
        ["move 20.5 2.5", "Left true", "move 24.5 2.5", "Left false"]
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
