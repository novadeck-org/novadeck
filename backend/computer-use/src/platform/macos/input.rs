use super::{Button, Error, Key, Result, accessibility_denied};
use objc2_core_foundation::{CFRetained, CGPoint};
use objc2_core_graphics::{
    CGEvent, CGEventField, CGEventFlags as Flags, CGEventSource, CGEventSourceStateID,
    CGEventTapLocation, CGEventType as Kind, CGMouseButton as Mouse, CGPreflightPostEventAccess,
    CGScrollEventUnit,
};

pub struct Input {
    source: CFRetained<CGEventSource>,
    point: CGPoint,
    clicks: i64,
    dragging: bool,
    flags: Flags,
}

fn failed() -> Error {
    Error::failed("macOS couldn't create an input event.")
}

fn post(event: &CGEvent) {
    CGEvent::post(CGEventTapLocation::HIDEventTap, Some(event));
}

fn check() -> Result<()> {
    if !CGPreflightPostEventAccess() {
        return Err(accessibility_denied());
    }
    Ok(())
}

impl Input {
    pub fn new() -> Result<Self> {
        Ok(Self {
            source: CGEventSource::new(CGEventSourceStateID::Private).ok_or_else(failed)?,
            point: CGPoint::new(0., 0.),
            clicks: 0,
            dragging: false,
            flags: Flags::empty(),
        })
    }

    pub fn move_to(&mut self, x: f64, y: f64) -> Result<()> {
        check()?;
        let point = CGPoint::new(x, y);
        let kind = if self.dragging {
            Kind::LeftMouseDragged
        } else {
            Kind::MouseMoved
        };
        let event = CGEvent::new_mouse_event(Some(&self.source), kind, point, Mouse::Left)
            .ok_or_else(failed)?;
        CGEvent::set_integer_value_field(
            Some(&event),
            CGEventField::MouseEventClickState,
            i64::from(self.dragging),
        );
        post(&event);
        self.point = point;
        // The approach ends before the first press. Repeated clicks have no
        // move between pairs, and drag steps keep the initial press count.
        if !self.dragging {
            self.clicks = 0;
        }
        Ok(())
    }

    pub fn button(&mut self, button: Button, down: bool) -> Result<()> {
        if down {
            check()?;
        }
        let (button, press, release) = match button {
            Button::Left => (Mouse::Left, Kind::LeftMouseDown, Kind::LeftMouseUp),
            Button::Right => (Mouse::Right, Kind::RightMouseDown, Kind::RightMouseUp),
            Button::Middle => (Mouse::Center, Kind::OtherMouseDown, Kind::OtherMouseUp),
        };
        let event = CGEvent::new_mouse_event(
            Some(&self.source),
            if down { press } else { release },
            self.point,
            button,
        )
        .ok_or_else(failed)?;
        if down {
            self.clicks += 1;
        }
        CGEvent::set_integer_value_field(
            Some(&event),
            CGEventField::MouseEventClickState,
            self.clicks,
        );
        post(&event);
        self.dragging = down && button == Mouse::Left;
        Ok(())
    }

    pub fn scroll(&self, right: i32, down: i32) -> Result<()> {
        check()?;
        // Quartz orders the vertical axis first. Verify both signs on a
        // physical Mac with natural scrolling on and off.
        let event = CGEvent::new_scroll_wheel_event2(
            Some(&self.source),
            CGScrollEventUnit::Line,
            2,
            down.saturating_neg(),
            right.saturating_neg(),
            0,
        )
        .ok_or_else(failed)?;
        CGEvent::set_location(Some(&event), self.point);
        post(&event);
        Ok(())
    }

    fn keyboard(&self, code: u16, down: bool) -> Result<CFRetained<CGEvent>> {
        CGEvent::new_keyboard_event(Some(&self.source), code, down).ok_or_else(failed)
    }

    pub fn key(&mut self, key: Key, down: bool) -> Result<()> {
        if down {
            check()?;
        }
        let event = self.keyboard(code(key)?, down)?;
        let modifier = match key {
            Key::Ctrl => Flags::MaskControl,
            Key::Meta => Flags::MaskCommand,
            Key::Shift => Flags::MaskShift,
            Key::Alt => Flags::MaskAlternate,
            _ => Flags::empty(),
        };
        if !modifier.is_empty() {
            self.flags.set(modifier, down);
            CGEvent::set_type(Some(&event), Kind::FlagsChanged);
        }
        CGEvent::set_flags(Some(&event), self.flags);
        post(&event);
        Ok(())
    }

    pub fn type_text(&self, text: &str, pace: &mut crate::motion::Typing) -> Result<()> {
        check()?;
        // One Unicode scalar per pair keeps surrogate pairs intact, without
        // using the clipboard. Verify composition and line breaks in Electron.
        for ch in text.chars() {
            if crate::stopping() {
                return Err(Error::unavailable("Desktop control stopped."));
            }
            let mut buffer = [0; 2];
            let units = ch.encode_utf16(&mut buffer);
            let press = self.keyboard(0, true)?;
            let release = self.keyboard(0, false)?;
            for event in [&press, &release] {
                CGEvent::set_flags(Some(event), Flags::empty());
                // SAFETY: Quartz copies exactly the supplied UTF-16 units.
                unsafe {
                    CGEvent::keyboard_set_unicode_string(
                        Some(event),
                        units.len() as _,
                        units.as_ptr(),
                    );
                }
            }
            post(&press);
            pace.hold();
            post(&release);
            pace.pause();
        }
        Ok(())
    }
}

// Carbon Events.h virtual key codes. Character shortcuts follow physical
// ANSI positions; verify non-US layouts before promising layout-aware chords.
fn code(key: Key) -> Result<u16> {
    use Key::*;
    Ok(match key {
        Ctrl => 59,
        Alt => 58,
        Meta => 55,
        Shift => 56,
        Enter => 36,
        Tab => 48,
        Space => 49,
        Char('`') => 50,
        Backspace => 51,
        Delete => 117,
        Escape => 53,
        Insert => 114,
        Home => 115,
        End => 119,
        PageUp => 116,
        PageDown => 121,
        Left => 123,
        Right => 124,
        Down => 125,
        Up => 126,
        Function(n @ 1..=12) => {
            [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111][usize::from(n) - 1]
        }
        Function(_) => return Err(Error::invalid("Use F1 through F12.")),
        Char(ch) => {
            // The two gaps are ISO Section and Return.
            let index = b"asdfhgzxcv bqwerty123465=97-80]ou[ip lj'k;\\,/nm."
                .iter()
                .position(|&b| char::from(b) == ch && b != b' ')
                .ok_or_else(|| Error::invalid("Unknown Mac key."))?;
            index as u16
        }
    })
}

#[test]
fn shortcuts_use_ansi_positions() {
    for (ch, expected) in [
        ('a', 0),
        ('b', 11),
        ('1', 18),
        ('=', 24),
        ('p', 35),
        ('l', 37),
        ('\\', 42),
        ('m', 46),
        ('`', 50),
    ] {
        assert_eq!(code(Key::Char(ch)).unwrap(), expected);
    }
    assert_eq!(code(Key::Space).unwrap(), 49);
    assert_eq!(code(Key::Function(12)).unwrap(), 111);
}
