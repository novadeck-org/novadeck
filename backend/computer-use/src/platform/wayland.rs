//! Input shared by the two Wayland transports. The compositor sends its XKB
//! keymap even to a client without a surface. Only the focused client knows the
//! active group, so the lookup uses the first group.
use super::{Button, Error, Key, Result};
use std::{
    collections::{BTreeSet, HashMap},
    ffi::CStr,
    fs::File,
    os::unix::fs::FileExt,
};
use wayland_client::{
    Connection, Dispatch, QueueHandle, WEnum,
    globals::{GlobalListContents, registry_queue_init},
    protocol::{
        wl_keyboard::{self, WlKeyboard},
        wl_registry::{self, WlRegistry},
        wl_seat::{self, WlSeat},
    },
};
use xkbcommon_dl as xkb;

pub fn unavailable(e: impl std::fmt::Display) -> Error {
    Error::unavailable(format!("Couldn't use Wayland. {e}"))
}

pub fn button_code(button: Button) -> u32 {
    match button {
        Button::Left => 0x110,
        Button::Right => 0x111,
        Button::Middle => 0x112,
    }
}

#[derive(Default)]
struct Reader(Option<Vec<u8>>);

impl Dispatch<WlRegistry, GlobalListContents> for Reader {
    fn event(
        _: &mut Self,
        _: &WlRegistry,
        _: wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}
impl Dispatch<WlSeat, ()> for Reader {
    fn event(
        _: &mut Self,
        seat: &WlSeat,
        event: wl_seat::Event,
        _: &(),
        _: &Connection,
        q: &QueueHandle<Self>,
    ) {
        if let wl_seat::Event::Capabilities {
            capabilities: WEnum::Value(has),
        } = event
            && has.contains(wl_seat::Capability::Keyboard)
        {
            seat.get_keyboard(q, ());
        }
    }
}
impl Dispatch<WlKeyboard, ()> for Reader {
    fn event(
        this: &mut Self,
        _: &WlKeyboard,
        event: wl_keyboard::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let wl_keyboard::Event::Keymap {
            format: WEnum::Value(wl_keyboard::KeymapFormat::XkbV1),
            fd,
            size,
        } = event
            && size <= 16 * 1024 * 1024
        {
            let mut bytes = vec![0; size as usize];
            if File::from(fd).read_exact_at(&mut bytes, 0).is_ok() {
                this.0 = Some(bytes);
            }
        }
    }
}

fn current_map() -> Result<Option<Vec<u8>>> {
    let conn = Connection::connect_to_env().map_err(unavailable)?;
    let (globals, mut queue) = registry_queue_init::<Reader>(&conn).map_err(unavailable)?;
    let _seat: WlSeat = globals
        .bind(&queue.handle(), 1..=7, ())
        .map_err(unavailable)?;
    let mut reader = Reader::default();
    queue.roundtrip(&mut reader).map_err(unavailable)?;
    queue.roundtrip(&mut reader).map_err(unavailable)?;
    Ok(reader.0)
}

const SHIFT: u32 = 42;
const ALT_GR: u32 = 100;

#[derive(Clone, Copy, Debug)]
struct Stroke {
    key: u32,
    modifiers: &'static [u32],
}

pub struct Layout {
    #[allow(dead_code)] // Installed on wlroots virtual keyboards.
    pub keymap: Vec<u8>,
    strokes: HashMap<char, Stroke>,
}

impl Layout {
    pub fn read(virtual_keyboard: bool) -> Result<Self> {
        let map = current_map()?;
        if map.is_none() && !virtual_keyboard {
            return Err(Error::unavailable("Wayland didn't send a keyboard layout."));
        }
        let api = xkb::xkbcommon_option()
            .ok_or_else(|| Error::unavailable("Couldn't load libxkbcommon."))?;
        let failed = || Error::unavailable("Couldn't read the keyboard layout.");
        // SAFETY: libxkbcommon takes its own reference to the parent of each
        // new handle. The keymap buffer lives through compilation. A headless
        // seat can lack a keyboard, in which case we give the virtual device
        // the system default layout and use that exact same map for lookup.
        unsafe {
            let ctx = (api.xkb_context_new)(xkb::xkb_context_flags::XKB_CONTEXT_NO_FLAGS);
            if ctx.is_null() {
                return Err(failed());
            }
            let flags = xkb::xkb_keymap_compile_flags::XKB_KEYMAP_COMPILE_NO_FLAGS;
            let format = xkb::xkb_keymap_format::XKB_KEYMAP_FORMAT_TEXT_V1;
            let keymap = if let Some(bytes) = map {
                (api.xkb_keymap_new_from_buffer)(
                    ctx,
                    bytes.as_ptr().cast(),
                    bytes.strip_suffix(&[0]).unwrap_or(&bytes).len(),
                    format,
                    flags,
                )
            } else {
                (api.xkb_keymap_new_from_names)(ctx, std::ptr::null(), flags)
            };
            (api.xkb_context_unref)(ctx);
            if keymap.is_null() {
                return Err(failed());
            }
            let state = (api.xkb_state_new)(keymap);
            let text = (api.xkb_keymap_get_as_string)(keymap, format);
            (api.xkb_keymap_unref)(keymap);
            if text.is_null() || state.is_null() {
                if !state.is_null() {
                    (api.xkb_state_unref)(state);
                }
                libc::free(text.cast_mut().cast());
                return Err(failed());
            }
            let keymap = CStr::from_ptr(text).to_bytes_with_nul().to_vec();
            libc::free(text.cast_mut().cast());
            let mut strokes = HashMap::new();
            for modifiers in [&[][..], &[SHIFT], &[ALT_GR], &[SHIFT, ALT_GR]] {
                for &code in modifiers {
                    (api.xkb_state_update_key)(
                        state,
                        code + 8,
                        xkb::xkb_key_direction::XKB_KEY_DOWN,
                    );
                }
                // XKB keycodes are evdev codes + 8. Skip keypad keys and
                // control characters: they should never turn text into shortcuts.
                for key in (1..=124).filter(|n| !matches!(n, 55 | 71..=83 | 96 | 98)) {
                    if let Some(ch) = char::from_u32((api.xkb_state_key_get_utf32)(state, key + 8))
                        && !ch.is_control()
                    {
                        strokes.entry(ch).or_insert(Stroke { key, modifiers });
                    }
                }
                for &code in modifiers.iter().rev() {
                    (api.xkb_state_update_key)(state, code + 8, xkb::xkb_key_direction::XKB_KEY_UP);
                }
            }
            (api.xkb_state_unref)(state);
            for (ch, key) in [('\n', 28), ('\t', 15)] {
                strokes.insert(
                    ch,
                    Stroke {
                        key,
                        modifiers: &[],
                    },
                );
            }
            Ok(Self { strokes, keymap })
        }
    }

    fn text(&self, text: &str) -> Result<Vec<Stroke>> {
        let mut missing = BTreeSet::new();
        let mut strokes = Vec::new();
        for ch in text.chars() {
            if let Some(stroke) = self.strokes.get(&ch) {
                strokes.push(*stroke);
            } else {
                missing.insert(ch);
            }
        }
        if !missing.is_empty() {
            let names = missing
                .into_iter()
                .map(|ch| format!("{ch:?} (U+{:04X})", ch as u32))
                .collect::<Vec<_>>()
                .join(", ");
            return Err(Error::invalid(format!(
                "Nothing typed. The keyboard layout can't type {names}."
            )));
        }
        Ok(strokes)
    }

    fn stroke(&self, key: Key) -> Result<Stroke> {
        let key = match key {
            Key::Char(c) => return Ok(self.text(&c.to_string())?[0]),
            Key::Ctrl => 29,
            Key::Alt => 56,
            Key::Meta => 125,
            Key::Shift => SHIFT,
            Key::Enter => 28,
            Key::Space => 57,
            Key::Tab => 15,
            Key::Escape => 1,
            Key::Backspace => 14,
            Key::Delete => 111,
            Key::Insert => 110,
            Key::Home => 102,
            Key::End => 107,
            Key::PageUp => 104,
            Key::PageDown => 109,
            Key::Up => 103,
            Key::Down => 108,
            Key::Left => 105,
            Key::Right => 106,
            Key::Function(n) => {
                if n <= 10 {
                    58 + n as u32
                } else {
                    76 + n as u32
                }
            }
        };
        Ok(Stroke {
            key,
            modifiers: &[],
        })
    }
}

pub trait Keyboard {
    fn emit(&mut self, code: u32, down: bool) -> Result<()>;
    fn held(&mut self) -> &mut Vec<u32>;

    fn press(&mut self, code: u32) -> Result<()> {
        if crate::stopping() {
            return Err(Error::unavailable("Desktop control stopped."));
        }
        if self.held().contains(&code) {
            return Ok(());
        }
        self.held().push(code);
        self.emit(code, true)
    }

    fn release_to(&mut self, count: usize) -> Result<()> {
        let mut result = Ok(());
        for i in (count..self.held().len()).rev() {
            let key = self.held()[i];
            match self.emit(key, false) {
                Ok(()) => {
                    self.held().remove(i);
                }
                Err(e) => result = Err(e),
            }
        }
        result
    }

    fn type_text(&mut self, layout: &Layout, text: &str) -> Result<()> {
        for stroke in layout.text(text)? {
            let result = stroke
                .modifiers
                .iter()
                .chain([&stroke.key])
                .try_for_each(|&key| self.press(key));
            let released = self.release_to(0);
            result.and(released)?;
        }
        Ok(())
    }

    fn key(&mut self, layout: &Layout, key: Key, down: bool) -> Result<()> {
        // The helper always releases a chord in reverse, with no other input
        // between key-ups. Release all keys on the first up, including any
        // implicit Shift or AltGr needed for punctuation on this layout.
        if !down {
            return self.release_to(0);
        }
        let stroke = layout.stroke(key)?;
        for &code in stroke.modifiers {
            self.press(code)?;
        }
        self.press(stroke.key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Default)]
    struct Fake {
        held: Vec<u32>,
        events: Vec<(u32, bool)>,
    }
    impl Keyboard for Fake {
        fn held(&mut self) -> &mut Vec<u32> {
            &mut self.held
        }
        fn emit(&mut self, code: u32, down: bool) -> Result<()> {
            self.events.push((code, down));
            if code == 30 && down {
                return Err(Error::failed("Disconnected."));
            }
            Ok(())
        }
    }

    #[test]
    fn preflights_the_whole_string_and_cleans_up_after_transport_failure() {
        let mut keys = Fake::default();
        let layout = Layout {
            keymap: Vec::new(),
            strokes: HashMap::from([(
                'A',
                Stroke {
                    key: 30,
                    modifiers: &[SHIFT],
                },
            )]),
        };
        let error = keys.type_text(&layout, "Aą👍ą").unwrap_err();
        assert_eq!(error.message.matches('ą').count(), 1);
        assert!(error.message.contains("👍"));
        assert!(keys.events.is_empty());
        assert!(keys.type_text(&layout, "A").is_err());
        assert_eq!(
            keys.events,
            [(SHIFT, true), (30, true), (30, false), (SHIFT, false)]
        );
        assert!(keys.held.is_empty());
    }
}
