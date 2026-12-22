use crate::{
    keys,
    motion::{Glide, Pace, Point, PointerStats, Typing, millis},
    picture::DEFAULT_LONGEST,
    platform::*,
    stopping,
};
use base64::{Engine, engine::general_purpose::STANDARD};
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
    Open {},
    Screenshot {
        #[serde(default = "default_longest", deserialize_with = "longest_side")]
        longest: u32,
    },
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

fn default_longest() -> u32 {
    DEFAULT_LONGEST
}

fn longest_side<'de, D: serde::Deserializer<'de>>(input: D) -> std::result::Result<u32, D::Error> {
    match u32::deserialize(input)? {
        longest @ (1024 | 1280 | DEFAULT_LONGEST) => Ok(longest),
        _ => Err(serde::de::Error::custom("Unsupported screenshot size.")),
    }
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
    pointer: Option<Point>,
}

impl Session {
    pub fn new(desktop: Box<dyn Desktop>) -> Self {
        Self {
            desktop,
            last: None,
            held: Vec::new(),
            last_input: None,
            pointer: None,
        }
    }

    pub fn stopped(&mut self) -> Option<Stop> {
        self.desktop.stopped()
    }

    pub fn description(&self, system: &str) -> Result<Value> {
        Ok(json!({"system":system,"screen":self.desktop.screen().scaled(DEFAULT_LONGEST)?}))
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

    fn check(&mut self) -> Result<()> {
        if stopping() || self.stopped().is_some() {
            return Err(Error::unavailable("Desktop control stopped."));
        }
        Ok(())
    }

    fn point(&self, x: u32, y: u32) -> Result<(Point, Screen)> {
        let Some((picture, screen)) = self.last else {
            return Err(Error::invalid("Take a screenshot first."));
        };
        if self.desktop.screen() != screen {
            return Err(Error::invalid("The screen changed. Take a new screenshot."));
        }
        Ok((picture.point(x, y, screen)?, screen))
    }

    fn screenshot(&mut self, longest: u32) -> Result<Value> {
        const STILL: Duration = Duration::from_millis(150);
        let entered = Instant::now();
        if let Some(last) = self.last_input {
            std::thread::sleep(STILL.saturating_sub(last.elapsed()));
        }
        let start = Instant::now();
        let mut since = start;
        let mut reference = self.desktop.capture(longest)?;
        let captured = Instant::now();
        let (frame, still) = loop {
            self.check()?;
            std::thread::sleep(Duration::from_millis(50));
            let next = self.desktop.capture(longest)?;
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
        let stabilized = Instant::now();
        let (size, mime, bytes) = frame.encode(longest)?;
        let encoded = Instant::now();
        let png = STANDARD.encode(bytes);
        let total = entered.elapsed();
        let screen = self.desktop.screen();
        screen.validate()?;
        if self.last.is_some_and(|(_, old)| old != screen) {
            self.pointer = None;
        }
        self.last = Some((size, screen));
        Ok(json!({
            "width":size.width,"height":size.height,"png":png,"mime":mime,"still":still,
            "captureMs": millis(captured - start),
            "stabilizeMs": millis(stabilized - captured),
            "encodeMs": millis(encoded - stabilized),
            "totalMs": millis(total),
        }))
    }

    fn approach(&self, x: u32, y: u32) -> Result<Glide> {
        let (target, screen) = self.point(x, y)?;
        let from = self.desktop.pointer().or(self.pointer);
        Ok(Glide::new(from, target, screen))
    }

    fn glide(&mut self, path: &Glide, pace: &mut Pace, dragging: bool) -> Result<PointerStats> {
        path.run(pace, dragging, |(x, y)| {
            self.check()?;
            self.pointer = None;
            self.desktop.move_to(x, y)?;
            self.pointer = Some((x, y));
            Ok(())
        })
    }

    pub fn run(&mut self, action: Action, remaining_ms: u64) -> Result<Value> {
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
        let start = Instant::now();
        let result = self.act(action, remaining_ms);
        let release = self.release();
        let input_ms = millis(start.elapsed());
        if input {
            self.last_input = Some(Instant::now());
        }
        let mut reply = result
            .and_then(|value| release.map(|()| value))
            .map_err(|mut error| {
                error.input_ms = Some(input_ms);
                error
            })?;
        reply["inputMs"] = json!(input_ms);
        Ok(reply)
    }

    fn act(&mut self, action: Action, remaining_ms: u64) -> Result<Value> {
        use Action::*;
        self.check()?;
        let mut pointer = None;
        match action {
            Open { .. } => return Err(Error::invalid("The desktop is already open.")),
            Screenshot { longest } => return self.screenshot(longest),
            Move { x, y } => {
                let path = self.approach(x, y)?;
                pointer = Some(self.glide(&path, &mut Pace::new(remaining_ms, path.ms), false)?);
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
                const REST: u64 = 120;
                const PRESS: u64 = 70;
                const GAP: u64 = 72;
                let path = self.approach(x, y)?;
                let clicks = PRESS * u64::from(count) + GAP * u64::from(count - 1);
                let mut pace = Pace::new(remaining_ms, path.ms + REST + clicks);
                pointer = Some(self.glide(&path, &mut pace, false)?);
                pace.wait(REST);
                for i in 0..count {
                    if i != 0 {
                        pace.wait(GAP);
                    }
                    self.press(Held::Button(button))?;
                    pace.wait(PRESS);
                    self.release()?;
                }
            }
            Drag { x, y, to_x, to_y } => {
                const REST: u64 = 75;
                // The glide also starts at rest. Its first samples can round
                // to the grab pixel, so use a shorter pause after button-down.
                const GRAB: u64 = 30;
                let path = self.approach(x, y)?;
                let (end, screen) = self.point(to_x, to_y)?;
                let drag = Glide::new(Some(path.target()), end, screen);
                let mut pace = Pace::new(remaining_ms, path.ms + drag.ms + 2 * REST + GRAB);
                self.glide(&path, &mut pace, false)?;
                pace.wait(REST);
                self.press(Held::Button(Button::Left))?;
                pace.wait(GRAB);
                pointer = Some(self.glide(&drag, &mut pace, true)?);
                pace.wait(REST);
            }
            Scroll {
                x,
                y,
                mut right,
                mut down,
            } => {
                const NOTCH: u64 = 72;
                let path = self.approach(x, y)?;
                let count = u64::from(right.unsigned_abs().max(down.unsigned_abs()));
                let mut pace = Pace::new(remaining_ms, path.ms + count * NOTCH);
                pointer = Some(self.glide(&path, &mut pace, false)?);
                for _ in 0..count {
                    pace.wait(NOTCH);
                    self.check()?;
                    self.desktop.scroll(right.signum(), down.signum())?;
                    right -= right.signum();
                    down -= down.signum();
                }
            }
            Type { text } => self
                .desktop
                .type_text(&text, &mut Typing::new(&text, remaining_ms))?,
            Key { keys } => {
                const HOLD: u64 = 20;
                for key in keys::chord(&keys)? {
                    self.press(Held::Key(key))?;
                }
                Pace::new(remaining_ms, HOLD).wait(HOLD);
            }
            Release | Close => (),
        }
        Ok(match pointer {
            Some(stats) => json!({"pointer": stats}),
            None => json!({}),
        })
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.release();
    }
}
