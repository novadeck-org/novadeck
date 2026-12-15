use crate::{keys, platform::*, stopping};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    Open {
        restore_token: Option<String>,
    },
    Screenshot,
    Move {
        x: u32,
        y: u32,
    },
    Drag {
        x: u32,
        y: u32,
        to_x: u32,
        to_y: u32,
    },
    Click {
        x: u32,
        y: u32,
        button: Button,
        count: u8,
    },
    Scroll {
        x: u32,
        y: u32,
        right: i32,
        down: i32,
    },
    Type {
        text: String,
    },
    Key {
        keys: String,
    },
    Release,
    Close,
}

#[derive(Clone, Copy)]
enum Held {
    Key(Key),
    Button(Button),
}

pub struct Session {
    desktop: Box<dyn Desktop>,
    last: Option<(Screen, Screen)>,
    held: Vec<Held>,
    last_input: Option<Instant>,
}

impl Session {
    pub fn new(desktop: Box<dyn Desktop>) -> Self {
        Self {
            desktop,
            last: None,
            held: Vec::new(),
            last_input: None,
        }
    }

    pub fn stopped(&self) -> bool {
        self.desktop.stopped()
    }

    pub fn description(&self, system: &str) -> Result<Value> {
        let mut reply = json!({"system":system,"screen":self.desktop.screen().scaled()?});
        if let Some(token) = self.desktop.restore_token() {
            reply["restoreToken"] = json!(token);
        }
        Ok(reply)
    }

    fn set(&mut self, held: Held, down: bool) -> Result<()> {
        match held {
            Held::Key(key) => self.desktop.key(key, down),
            Held::Button(button) => self.desktop.button(button, down),
        }
    }

    fn press(&mut self, held: Held) -> Result<()> {
        self.check()?;
        // A platform call can fail after dispatch. Attempt the release even then.
        self.held.push(held);
        self.set(held, true)
    }

    pub fn release(&mut self) -> Result<()> {
        let mut result = Ok(());
        for index in (0..self.held.len()).rev() {
            match self.set(self.held[index], false) {
                Ok(()) => {
                    self.held.remove(index);
                }
                Err(e) => result = Err(e),
            }
        }
        result
    }

    fn check(&self) -> Result<()> {
        if stopping() || self.stopped() {
            return Err(Error::unavailable("Desktop control stopped."));
        }
        Ok(())
    }

    fn point(&self, x: u32, y: u32) -> Result<(f64, f64)> {
        let Some((picture, screen)) = self.last else {
            return Err(Error::invalid("Take a screenshot first."));
        };
        if self.desktop.screen() != screen {
            return Err(Error::invalid("The screen changed. Take a new screenshot."));
        }
        picture.point(x, y, screen)
    }

    fn screenshot(&mut self) -> Result<Value> {
        const STILL: Duration = Duration::from_millis(150);
        if let Some(last) = self.last_input {
            std::thread::sleep(STILL.saturating_sub(last.elapsed()));
        }
        let start = Instant::now();
        let mut since = start;
        let mut reference = self.desktop.capture()?;
        let (frame, still) = loop {
            self.check()?;
            std::thread::sleep(Duration::from_millis(50));
            let next = self.desktop.capture()?;
            // Compare against the last meaningful change so a gradual fade counts.
            let changed = reference.changed(&next);
            if !changed && since.elapsed() >= STILL {
                break (next, true);
            }
            if start.elapsed() >= Duration::from_secs(2) {
                break (next, false);
            }
            if changed {
                reference = next;
                since = Instant::now();
            }
        };
        let (size, mime, png) = frame.encode()?;
        let screen = self.desktop.screen();
        screen.scaled()?;
        self.last = Some((size, screen));
        Ok(json!({"width":size.width,"height":size.height,"png":png,"mime":mime,"still":still}))
    }

    pub fn run(&mut self, action: Action) -> Result<Value> {
        self.release()?;
        let input = matches!(
            action,
            Action::Click { .. }
                | Action::Drag { .. }
                | Action::Move { .. }
                | Action::Scroll { .. }
                | Action::Key { .. }
                | Action::Type { .. }
        );
        let result = self.act(action);
        let release = self.release();
        if input {
            self.last_input = Some(Instant::now());
        }
        result.and_then(|value| release.map(|()| value))
    }

    fn act(&mut self, action: Action) -> Result<Value> {
        use Action::*;
        self.check()?;
        match action {
            Open { .. } => return Err(Error::invalid("The desktop is already open.")),
            Screenshot => return self.screenshot(),
            Move { x, y } => {
                let (x, y) = self.point(x, y)?;
                self.desktop.move_to(x, y)?;
            }
            Click {
                x,
                y,
                button,
                count,
            } => {
                if !(1..=3).contains(&count) {
                    return Err(Error::invalid("Click one to three times."));
                }
                let (x, y) = self.point(x, y)?;
                self.desktop.move_to(x, y)?;
                for _ in 0..count {
                    self.press(Held::Button(button))?;
                    self.release()?;
                }
            }
            Drag { x, y, to_x, to_y } => {
                let (x, y) = self.point(x, y)?;
                let (end_x, end_y) = self.point(to_x, to_y)?;
                self.desktop.move_to(x, y)?;
                self.press(Held::Button(Button::Left))?;
                for i in 1..=10 {
                    self.check()?;
                    let t = f64::from(i) / 10.;
                    self.desktop
                        .move_to(x + (end_x - x) * t, y + (end_y - y) * t)?;
                    std::thread::sleep(Duration::from_millis(8));
                }
            }
            Scroll { x, y, right, down } => {
                let (x, y) = self.point(x, y)?;
                self.desktop.move_to(x, y)?;
                self.desktop.scroll(right, down)?;
            }
            Type { text } => self.desktop.type_text(&text)?,
            Key { keys } => {
                for key in keys::chord(&keys)? {
                    self.press(Held::Key(key))?;
                }
            }
            Release | Close => (),
        }
        Ok(json!({}))
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.release();
    }
}
