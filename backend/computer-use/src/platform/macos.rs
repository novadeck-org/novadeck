mod capture;
mod identity;
mod input;
mod launch;

use super::*;
use capture::Capture;
use input::Input;
pub(crate) use launch::start;
use objc2::rc::autoreleasepool;
use objc2_core_foundation::CGRect;
use objc2_core_graphics::{
    CGDisplayBounds, CGEvent, CGMainDisplayID, CGPreflightPostEventAccess,
    CGPreflightScreenCaptureAccess, CGRequestPostEventAccess, CGRequestScreenCaptureAccess,
};

fn recording_denied() -> Error {
    Error::permission(
        "Allow Screen Recording in System Settings > Privacy & Security, then try again.",
    )
}

fn accessibility_denied() -> Error {
    Error::permission(
        "Allow Accessibility in System Settings > Privacy & Security, then try again.",
    )
}

pub fn open() -> Result<Box<dyn Desktop>> {
    launch::check_responsibility()?;
    // Ask only for posting events (the Accessibility pane), never for
    // listening to input. Check on a signed Mac that both prompts name the helper.
    if !CGPreflightPostEventAccess() && !CGRequestPostEventAccess() {
        return Err(accessibility_denied());
    }
    if !CGPreflightScreenCaptureAccess() && !CGRequestScreenCaptureAccess() {
        return Err(recording_denied());
    }
    let display = CGMainDisplayID();
    let bounds = CGDisplayBounds(display);
    let capture = autoreleasepool(|_| Capture::new(display))?;
    Ok(Box::new(Mac {
        display,
        bounds,
        capture,
        input: Input::new()?,
    }))
}

struct Mac {
    display: u32,
    bounds: CGRect,
    capture: Capture,
    input: Input,
}

impl Desktop for Mac {
    fn stopped(&mut self) -> Option<Stop> {
        if let Some(stop) = self.capture.stopped() {
            return Some(stop);
        }
        (self.display != CGMainDisplayID() || CGDisplayBounds(self.display) != self.bounds)
            .then_some(Stop::System("The primary display changed."))
    }

    fn screen(&self) -> Screen {
        Screen {
            width: self.bounds.size.width as u32,
            height: self.bounds.size.height as u32,
        }
    }

    fn capture(&mut self, longest: u32) -> Result<Picture> {
        if !CGPreflightScreenCaptureAccess() {
            return Err(recording_denied());
        }
        autoreleasepool(|_| self.capture.frame(longest))
    }

    fn pointer(&self) -> Option<(f64, f64)> {
        // A fresh event samples the cursor in global points without an event tap.
        // Leave points on other displays outside the bounds for Glide to discard.
        let event = CGEvent::new(None)?;
        let point = CGEvent::location(Some(&event));
        let x = point.x - self.bounds.origin.x;
        let y = point.y - self.bounds.origin.y;
        (x.is_finite() && y.is_finite()).then_some((x, y))
    }

    fn move_to(&mut self, x: f64, y: f64) -> Result<()> {
        self.input
            .move_to(x + self.bounds.origin.x, y + self.bounds.origin.y)
    }

    fn button(&mut self, button: Button, down: bool) -> Result<()> {
        self.input.button(button, down)
    }

    fn scroll(&mut self, right: i32, down: i32) -> Result<()> {
        self.input.scroll(right, down)
    }

    fn key(&mut self, key: Key, down: bool) -> Result<()> {
        self.input.key(key, down)
    }

    fn type_text(&mut self, text: &str, pace: &mut crate::motion::Typing) -> Result<()> {
        self.input.type_text(text, pace)
    }
}
