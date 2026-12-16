use super::{Error, Key, Result, pressed, send};
use std::collections::BTreeSet;
use windows_sys::Win32::UI::{
    Input::KeyboardAndMouse::*,
    WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId},
};

pub fn ready() -> Result<()> {
    if [VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN]
        .into_iter()
        .any(pressed)
    {
        return Err(Error::failed("Release the keyboard modifiers first."));
    }
    Ok(())
}

pub fn code(key: Key) -> Result<VIRTUAL_KEY> {
    Ok(match key {
        Key::Ctrl => VK_CONTROL,
        Key::Alt => VK_MENU,
        Key::Shift => VK_SHIFT,
        Key::Meta => VK_LWIN,
        Key::Enter => VK_RETURN,
        Key::Tab => VK_TAB,
        Key::Space => VK_SPACE,
        Key::Backspace => VK_BACK,
        Key::Delete => VK_DELETE,
        Key::Escape => VK_ESCAPE,
        Key::Insert => VK_INSERT,
        Key::Home => VK_HOME,
        Key::End => VK_END,
        Key::PageUp => VK_PRIOR,
        Key::PageDown => VK_NEXT,
        Key::Left => VK_LEFT,
        Key::Right => VK_RIGHT,
        Key::Up => VK_UP,
        Key::Down => VK_DOWN,
        Key::Function(n) => VK_F1 + u16::from(n) - 1,
        Key::Char(c) if c.is_ascii_alphanumeric() => c.to_ascii_uppercase() as u16,
        Key::Char(c) => {
            // SAFETY: The foreground thread owns the layout. A null process
            // id pointer asks for the thread id alone. Chords specify their
            // own modifiers, so take just the virtual key for punctuation.
            let mapped = unsafe {
                let thread = GetWindowThreadProcessId(GetForegroundWindow(), std::ptr::null_mut());
                VkKeyScanExW(c as u16, GetKeyboardLayout(thread))
            };
            if mapped == -1 {
                return Err(Error::unsupported(format!(
                    "This keyboard has no key for {c:?}."
                )));
            }
            mapped as u16 & 0xff
        }
    })
}

pub fn event(key: VIRTUAL_KEY, down: bool) -> INPUT {
    let extended = matches!(
        key,
        VK_LWIN
            | VK_INSERT
            | VK_DELETE
            | VK_HOME
            | VK_END
            | VK_PRIOR
            | VK_NEXT
            | VK_LEFT
            | VK_RIGHT
            | VK_UP
            | VK_DOWN
    );
    let flags = if extended { KEYEVENTF_EXTENDEDKEY } else { 0 };
    input(key, 0, flags, down)
}

fn input(key: VIRTUAL_KEY, scan: u16, flags: KEYBD_EVENT_FLAGS, down: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: key,
                wScan: scan,
                dwFlags: flags | if down { 0 } else { KEYEVENTF_KEYUP },
                ..Default::default()
            },
        },
    }
}

fn append(events: &mut Vec<INPUT>, ch: char) {
    if ch == '\n' || ch == '\t' {
        let key = if ch == '\n' { VK_RETURN } else { VK_TAB };
        events.extend([event(key, true), event(key, false)]);
        return;
    }
    for &unit in ch.encode_utf16(&mut [0; 2]).iter() {
        events.extend([
            input(0, unit, KEYEVENTF_UNICODE, true),
            input(0, unit, KEYEVENTF_UNICODE, false),
        ]);
    }
}

fn validate(text: &str) -> Result<()> {
    let missing: BTreeSet<_> = text
        .chars()
        .filter(|ch| ch.is_control() && !matches!(ch, '\n' | '\t'))
        .collect();
    if missing.is_empty() {
        Ok(())
    } else {
        Err(Error::unsupported(format!(
            "Windows can't type {missing:?}."
        )))
    }
}

pub fn type_text(text: &str, pace: &mut crate::motion::Typing) -> Result<()> {
    validate(text)?;
    ready()?;
    // Keep both UTF-16 units of a surrogate pair in one SendInput call.
    // Only the final key-up waits, so each scalar gets exactly one hold.
    let mut events = Vec::with_capacity(4);
    for ch in text.chars() {
        if crate::stopping() {
            return Err(Error::unavailable("Desktop control stopped."));
        }
        events.clear();
        append(&mut events, ch);
        let (press, release) = events.split_at(events.len() - 1);
        send(press)?;
        pace.hold();
        if let Err(error) = send(release) {
            // As with a partial batch, make one more attempt to release.
            let _ = send(release);
            return Err(error);
        }
        pace.pause();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_all_unsupported_controls_before_typing() {
        let error = validate("prefix\0\u{1b}\0").unwrap_err();
        assert!(error.message.contains("\\0") && error.message.contains("\\u{1b}"));
        assert!(validate("Łódź\n\t🦀").is_ok());
    }

    #[test]
    fn sends_both_utf16_units_and_releases_each_one() {
        let mut events = Vec::new();
        append(&mut events, '🦀');
        assert_eq!(events.len(), 4);
        for (pair, unit) in events.as_chunks::<2>().0.iter().zip("🦀".encode_utf16()) {
            for (event, flags) in pair
                .iter()
                .zip([KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP])
            {
                // SAFETY: append creates keyboard events only.
                let k = unsafe { event.Anonymous.ki };
                assert_eq!((k.wVk, k.wScan, k.dwFlags), (0, unit, flags));
            }
        }
    }

    #[test]
    fn distinguishes_navigation_keys_from_the_numeric_keypad() {
        // SAFETY: event creates a keyboard event.
        let k = unsafe { event(VK_LEFT, false).Anonymous.ki };
        assert_eq!(k.dwFlags, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP);
    }
}
