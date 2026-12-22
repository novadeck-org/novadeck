mod capture;
mod keyboard;

use super::{Button, Desktop, Error, Key, Picture, Result, Screen};
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::{
    HiDpi::{
        DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        SetThreadDpiAwarenessContext,
    },
    Input::KeyboardAndMouse::*,
    WindowsAndMessaging::*,
};

pub fn open() -> Result<Box<dyn Desktop>> {
    // SAFETY: The session stays on the main thread. Drop restores this
    // thread's previous context. Check mixed-DPI setups in the Windows smoke.
    let previous =
        unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    if previous.is_null() {
        return Err(Error::unavailable(
            "Windows couldn't enable per-monitor DPI awareness.",
        ));
    }
    Ok(Box::new(Windows {
        previous,
        held: Vec::new(),
        button: None,
        last: None,
    }))
}

struct Windows {
    previous: DPI_AWARENESS_CONTEXT,
    held: Vec<(Key, VIRTUAL_KEY)>,
    button: Option<(Button, MOUSE_EVENT_FLAGS)>,
    last: Option<Screen>,
}

impl Drop for Windows {
    fn drop(&mut self) {
        // SAFETY: open saved this thread's valid DPI context.
        unsafe {
            SetThreadDpiAwarenessContext(self.previous);
        }
    }
}

fn metric(index: SYSTEM_METRICS_INDEX) -> i32 {
    // SAFETY: GetSystemMetrics takes only an index and returns the value.
    unsafe { GetSystemMetrics(index) }
}

// Neither the count nor GetLastError identifies UIPI. A full count also
// cannot prove delivery. Verify the result over an elevated window on Windows.
fn send(events: &[INPUT]) -> Result<()> {
    // SAFETY: Callers pass a single event or a UTF-16 pair's down, up,
    // down. The slice stays alive for the synchronous call.
    let sent = unsafe {
        SendInput(
            events.len() as u32,
            events.as_ptr(),
            size_of::<INPUT>() as i32,
        )
    } as usize;
    if sent == events.len() {
        return Ok(());
    }
    if sent % 2 == 1 && sent < events.len() {
        // SAFETY: A partial pair left a key down. The next entry releases it.
        unsafe {
            SendInput(1, &events[sent], size_of::<INPUT>() as i32);
        }
    }
    Err(Error::permission(
        "Windows blocked input. The window may be running with higher privileges (UIPI).",
    ))
}

fn pressed(key: VIRTUAL_KEY) -> bool {
    // SAFETY: The high bit reports whether the given key or button is down.
    unsafe { GetAsyncKeyState(i32::from(key)) < 0 }
}

fn mouse(flags: MOUSE_EVENT_FLAGS, dx: i32, dy: i32, data: i32) -> Result<()> {
    send(&[INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: data as u32,
                dwFlags: flags,
                ..Default::default()
            },
        },
    }])
}

// SendInput's absolute range has 65536 positions per axis. Aim for the
// centre of the physical pixel on the virtual desktop. Verify the edges on
// mixed-DPI monitors with a negative virtual origin on Windows.
fn absolute(pixel: f64, origin: i32, span: i32) -> Result<i32> {
    let relative = pixel.round() - f64::from(origin);
    if relative < 0. || relative >= f64::from(span) || span > 65536 {
        return Err(Error::unavailable(
            "The display changed. Take a new screenshot.",
        ));
    }
    Ok(((relative + 0.5) * 65536. / f64::from(span)) as i32)
}

// GetAsyncKeyState checks the physical button. Verify that SendInput
// follows the same mapping with left-handed mouse settings on Windows.
fn physical_button(
    button: Button,
    swapped: bool,
) -> (VIRTUAL_KEY, MOUSE_EVENT_FLAGS, MOUSE_EVENT_FLAGS) {
    match (button, swapped) {
        (Button::Left, false) | (Button::Right, true) => {
            (VK_LBUTTON, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
        }
        (Button::Right, false) | (Button::Left, true) => {
            (VK_RBUTTON, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
        }
        (Button::Middle, _) => (VK_MBUTTON, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
    }
}

fn check_position(last: Option<Screen>, current: Screen, x: f64, y: f64) -> Result<()> {
    if last != Some(current) {
        return Err(Error::invalid("The screen changed. Take a new screenshot."));
    }
    if !(0.0..f64::from(current.width)).contains(&x.round())
        || !(0.0..f64::from(current.height)).contains(&y.round())
    {
        return Err(Error::invalid("Position outside the primary screen."));
    }
    Ok(())
}

impl Desktop for Windows {
    fn screen(&self) -> Screen {
        Screen {
            width: metric(SM_CXSCREEN).max(0) as u32,
            height: metric(SM_CYSCREEN).max(0) as u32,
        }
    }

    fn capture(&mut self, _longest: u32) -> Result<Picture> {
        let screen = self.screen();
        let picture = capture::capture(screen)?;
        self.last = Some(screen);
        Ok(picture)
    }

    fn pointer(&self) -> Option<(f64, f64)> {
        let mut point = POINT::default();
        // SAFETY: GetCursorPos writes to a valid POINT. With the thread's
        // per-monitor DPI context these are physical pixels, relative to
        // the primary monitor's origin (0, 0), just like move_to.
        (unsafe { GetCursorPos(&mut point) } != 0).then(|| (f64::from(point.x), f64::from(point.y)))
    }

    fn move_to(&mut self, x: f64, y: f64) -> Result<()> {
        check_position(self.last, self.screen(), x, y)?;
        mouse(
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
            absolute(x, metric(SM_XVIRTUALSCREEN), metric(SM_CXVIRTUALSCREEN))?,
            absolute(y, metric(SM_YVIRTUALSCREEN), metric(SM_CYVIRTUALSCREEN))?,
            0,
        )
    }

    fn button(&mut self, button: Button, down: bool) -> Result<()> {
        if down {
            let (key, press, release) = physical_button(button, metric(SM_SWAPBUTTON) != 0);
            if pressed(key) {
                return Err(Error::failed("Release the mouse button first."));
            }
            mouse(press, 0, 0, 0)?;
            self.button = Some((button, release));
        } else if let Some((_, release)) = self.button.filter(|(held, _)| *held == button) {
            mouse(release, 0, 0, 0)?;
            self.button = None;
        }
        Ok(())
    }

    fn scroll(&mut self, right: i32, down: i32) -> Result<()> {
        for (steps, flags, delta) in [
            (down, MOUSEEVENTF_WHEEL, -(WHEEL_DELTA as i32)),
            (right, MOUSEEVENTF_HWHEEL, WHEEL_DELTA as i32),
        ] {
            if steps != 0 {
                let amount = steps
                    .checked_mul(delta)
                    .ok_or_else(|| Error::invalid("Scroll distance is too large."))?;
                mouse(flags, 0, 0, amount)?;
            }
        }
        Ok(())
    }

    fn key(&mut self, key: Key, down: bool) -> Result<()> {
        if down {
            if self.held.is_empty() {
                keyboard::ready()?;
            }
            let code = keyboard::code(key)?;
            if pressed(code) {
                return Err(Error::failed("Release the key first."));
            }
            send(&[keyboard::event(code, true)])?;
            self.held.push((key, code));
        } else if let Some(i) = self.held.iter().position(|(k, _)| *k == key) {
            send(&[keyboard::event(self.held[i].1, false)])?;
            self.held.remove(i);
        }
        Ok(())
    }

    fn type_text(&mut self, text: &str, pace: &mut crate::motion::Typing) -> Result<()> {
        keyboard::type_text(text, pace)
    }
}

#[test]
fn positions_on_the_primary_with_a_monitor_to_the_left() {
    for x in [0, 1, 960, 1919] {
        let value = absolute(f64::from(x), -1280, 3200).unwrap();
        assert_eq!(value * 3200 / 65536 - 1280, x);
    }
    assert!(absolute(0., 0, 0).is_err());
}

#[test]
fn swaps_both_the_physical_key_check_and_mouse_events() {
    let left = (VK_LBUTTON, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP);
    let right = (VK_RBUTTON, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP);
    assert_eq!(physical_button(Button::Left, false), left);
    assert_eq!(physical_button(Button::Left, true), right);
    assert_eq!(physical_button(Button::Right, false), right);
    assert_eq!(physical_button(Button::Right, true), left);
    assert_eq!(
        physical_button(Button::Middle, true),
        physical_button(Button::Middle, false)
    );
}

#[test]
fn refuses_a_changed_or_missing_screenshot_and_points_on_other_monitors() {
    let screen = Screen {
        width: 1920,
        height: 1080,
    };
    let changed = Screen {
        width: 1280,
        height: 720,
    };
    assert!(check_position(None, screen, 0., 0.).is_err());
    assert!(check_position(Some(screen), changed, 0., 0.).is_err());
    assert!(check_position(Some(screen), screen, 1919., 1079.).is_ok());
    for (x, y) in [(-1., 0.), (0., -1.), (1920., 0.), (0., 1080.)] {
        assert!(check_position(Some(screen), screen, x, y).is_err());
    }
}
