use crate::platform::{Error, Result};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Key {
    Ctrl,
    Alt,
    Shift,
    Meta,
    Enter,
    Tab,
    Space,
    Backspace,
    Delete,
    Escape,
    Insert,
    Home,
    End,
    PageUp,
    PageDown,
    Left,
    Right,
    Up,
    Down,
    Function(u8),
    Char(char),
}

pub fn chord(keys: &str) -> Result<Vec<Key>> {
    use Key::*;
    let mut result = Vec::new();
    let mut parts = keys.split('+').peekable();
    while let Some(part) = parts.next() {
        let name = part.trim().to_ascii_lowercase();
        let key = match name.as_str() {
            "ctrl" | "control" => Ctrl,
            "alt" | "option" => Alt,
            "shift" => Shift,
            "meta" | "cmd" | "command" | "super" | "win" => Meta,
            "enter" | "return" => Enter,
            "tab" => Tab,
            "space" => Space,
            "backspace" => Backspace,
            "delete" | "del" => Delete,
            "escape" | "esc" => Escape,
            "insert" => Insert,
            "home" => Home,
            "end" => End,
            "pageup" => PageUp,
            "pagedown" => PageDown,
            "left" | "arrowleft" => Left,
            "right" | "arrowright" => Right,
            "up" | "arrowup" => Up,
            "down" | "arrowdown" => Down,
            s if let Some(number @ 1..=12) = s.strip_prefix('f').and_then(|n| n.parse().ok()) => {
                Function(number)
            }
            s if s.len() == 1
                && (s.as_bytes()[0].is_ascii_alphanumeric() || "-=[]\\;',./`".contains(s)) =>
            {
                Char(s.as_bytes()[0] as char)
            }
            _ => {
                return Err(Error::invalid(format!(
                    "Unknown key {part:?}. Use a letter, digit, punctuation key, F1–F12, enter, tab, space, backspace, delete, escape, insert, home, end, pageup, pagedown or an arrow (left, right, up, down). Prefix with ctrl, alt, shift or meta and +."
                )));
            }
        };
        if result.contains(&key)
            || (parts.peek().is_some() && !matches!(key, Ctrl | Alt | Shift | Meta))
        {
            return Err(Error::invalid("Use each modifier once, before the key."));
        }
        result.push(key);
    }
    Ok(result)
}
