//! Input shared by the two Wayland transports. The compositor sends its XKB
//! keymap even to a client without a surface. Only the focused client knows the
//! active group. The portal looks it up separately when the desktop allows it.
//! A virtual keyboard controls its own group and always selects the first.
use super::{Button, Error, Key, Result};
use std::{
    collections::{BTreeSet, HashMap},
    ffi::{CStr, CString, c_char},
    fs::File,
    os::{
        fd::{AsFd, AsRawFd},
        unix::fs::FileExt,
    },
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
struct Reader {
    keyboard: bool,
    map: Option<Vec<u8>>,
}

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
        this: &mut Self,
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
            this.keyboard = true;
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
                this.map = Some(bytes);
            }
        }
    }
}

impl Reader {
    fn start_keyboard(&self, keyboard: &mut dyn Keyboard) -> Result<bool> {
        if self.keyboard || !keyboard.held().is_empty() {
            return Ok(false);
        }
        // On a seat without a keyboard, Mutter creates the portal keyboard
        // on its first key press. A release alone doesn't create it.
        let pressed = keyboard.press(SHIFT);
        pressed.and(keyboard.release_to(0))?;
        Ok(true)
    }
}

pub fn prepare_keyboard(keyboard: &mut impl Keyboard) -> Result<()> {
    current_map(Some(keyboard)).map(|_| ())
}

fn current_map(portal: Option<&mut dyn Keyboard>) -> Result<Option<Vec<u8>>> {
    let conn = Connection::connect_to_env().map_err(unavailable)?;
    let (globals, mut queue) = registry_queue_init::<Reader>(&conn).map_err(unavailable)?;
    let _seat: WlSeat = globals
        .bind(&queue.handle(), 1..=7, ())
        .map_err(unavailable)?;
    let mut reader = Reader::default();
    queue.roundtrip(&mut reader).map_err(unavailable)?;
    if let Some(keyboard) = portal
        && reader.start_keyboard(keyboard)?
    {
        // The portal can reply before the seat announces its new capability.
        // Wait on this private Wayland connection, then request the new keymap.
        let mut fd = libc::pollfd {
            fd: queue.as_fd().as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: queue keeps the socket open and fd holds one pollfd.
        if unsafe { libc::poll(&mut fd, 1, 500) } < 0 {
            return Err(unavailable(std::io::Error::last_os_error()));
        }
        queue.roundtrip(&mut reader).map_err(unavailable)?;
    }
    queue.roundtrip(&mut reader).map_err(unavailable)?;
    Ok(reader.map)
}

const SHIFT: u32 = 42;
const ALT_GR: u32 = 100;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Stroke {
    key: u32,
    modifiers: &'static [u32],
}

pub enum Group {
    Index(u32),
    Source(String),
}

// GNOME packs sources into several maps, each with a fallback group. Resolve
// the layout+variant to its XKB name, never a position in the settings list.
// A duplicated name (often English US) keeps the intersection of those groups.
unsafe fn matching_groups(
    api: &xkb::XkbCommon,
    ctx: *mut xkb::xkb_context,
    map: *mut xkb::xkb_keymap,
    source: &str,
) -> Option<Vec<u32>> {
    let (layout, variant) = source.split_once('+').unwrap_or((source, ""));
    let layout = CString::new(layout).ok()?;
    let variant = CString::new(variant).ok()?;
    let names = xkb::xkb_rule_names {
        rules: std::ptr::null(),
        model: std::ptr::null(),
        layout: layout.as_ptr(),
        variant: variant.as_ptr(),
        options: c"".as_ptr(),
    };
    // SAFETY: xkbcommon-dl omits this getter. Its borrowed name is valid
    // while the keymap lives, and the two CStrings outlive compilation.
    unsafe {
        let library = libloading::Library::new("libxkbcommon.so.0").ok()?;
        let name = library
            .get::<unsafe extern "C" fn(*mut xkb::xkb_keymap, u32) -> *const c_char>(
                b"xkb_keymap_layout_get_name",
            )
            .ok()?;
        let expected = (api.xkb_keymap_new_from_names)(
            ctx,
            &names,
            xkb::xkb_keymap_compile_flags::XKB_KEYMAP_COMPILE_NO_FLAGS,
        );
        if expected.is_null() {
            return None;
        }
        let wanted = name(expected, 0);
        let matches: Vec<_> = (0..(api.xkb_keymap_num_layouts)(map))
            .filter(|&i| {
                let actual = name(map, i);
                !wanted.is_null()
                    && !actual.is_null()
                    && CStr::from_ptr(wanted) == CStr::from_ptr(actual)
            })
            .collect();
        (api.xkb_keymap_unref)(expected);
        (!matches.is_empty()).then_some(matches)
    }
}

pub struct Layout {
    pub keymap: Vec<u8>,
    strokes: HashMap<char, Stroke>,
    shortcuts: HashMap<char, Stroke>,
}

impl Layout {
    pub fn read(virtual_keyboard: bool) -> Result<Self> {
        Self::build(
            current_map(None)?,
            virtual_keyboard,
            Some(Group::Index(0)),
            false,
        )
    }
    pub fn portal(active: Option<Group>, caps_lock: bool) -> Result<Self> {
        let map = current_map(None)?;
        Self::build(map, false, active, caps_lock)
    }

    fn build(
        map: Option<Vec<u8>>,
        virtual_keyboard: bool,
        active: Option<Group>,
        caps_lock: bool,
    ) -> Result<Self> {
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
            if keymap.is_null() {
                (api.xkb_context_unref)(ctx);
                return Err(failed());
            }
            let count = (api.xkb_keymap_num_layouts)(keymap);
            let groups = match active {
                Some(Group::Index(index)) if index < count => Some(vec![index]),
                Some(Group::Source(source)) if count > 1 => {
                    matching_groups(api, ctx, keymap, &source)
                }
                _ => None,
            }
            .unwrap_or_else(|| (0..count).collect());
            (api.xkb_context_unref)(ctx);
            let lock = if caps_lock {
                1_u32
                    .checked_shl((api.xkb_keymap_mod_get_index)(keymap, c"Lock".as_ptr()))
                    .unwrap_or(0)
            } else {
                0
            };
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
            let mut shortcuts = HashMap::new();
            for group in 0..count {
                (api.xkb_state_update_mask)(state, 0, 0, lock, 0, 0, group);
                let mut candidates = HashMap::new();
                let alt_gr = (api.xkb_state_key_get_one_sym)(state, ALT_GR + 8)
                    == xkb::keysyms::ISO_Level3_Shift;
                for modifiers in [&[][..], &[SHIFT], &[ALT_GR], &[SHIFT, ALT_GR]] {
                    if !alt_gr && modifiers.contains(&ALT_GR) {
                        continue;
                    }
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
                        if let Some(ch) =
                            char::from_u32((api.xkb_state_key_get_utf32)(state, key + 8))
                            && !ch.is_control()
                        {
                            candidates.entry(ch).or_insert(Stroke { key, modifiers });
                        }
                    }
                    for &code in modifiers.iter().rev() {
                        (api.xkb_state_update_key)(
                            state,
                            code + 8,
                            xkb::xkb_key_direction::XKB_KEY_UP,
                        );
                    }
                }
                // Toolkits look for Latin shortcut letters in the other
                // groups if the active one is non-Latin. Never use these
                // alternatives for ordinary text or an unmodified key.
                for (&ch, &stroke) in &candidates {
                    if ch.is_ascii_alphabetic() && stroke.modifiers.is_empty() {
                        shortcuts.entry(ch).or_insert(stroke);
                    }
                }
                if !groups.contains(&group) {
                    continue;
                }
                if groups.first() == Some(&group) {
                    strokes = candidates;
                } else {
                    strokes.retain(|ch, stroke| candidates.get(ch) == Some(stroke));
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
            Ok(Self {
                strokes,
                keymap,
                shortcuts,
            })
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
                "Nothing typed. The keyboard layout has no reliable keys for {names}."
            )));
        }
        Ok(strokes)
    }

    fn stroke(&self, key: Key, shortcut: bool) -> Result<Stroke> {
        let key = match key {
            Key::Char(c)
                if shortcut
                    && !self.strokes.contains_key(&c)
                    && let Some(&stroke) = self.shortcuts.get(&c) =>
            {
                return Ok(stroke);
            }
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

pub enum Phase {
    Pressed,
    Released,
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

    fn type_text(
        &mut self,
        layout: &Layout,
        text: &str,
        mut pace: impl FnMut(&mut Self, Phase) -> Result<()>,
    ) -> Result<()>
    where
        Self: Sized,
    {
        for stroke in layout.text(text)? {
            let result = stroke
                .modifiers
                .iter()
                .chain([&stroke.key])
                .try_for_each(|&key| self.press(key))
                .and_then(|()| pace(self, Phase::Pressed));
            let released = self.release_to(0);
            result.and(released)?;
            pace(self, Phase::Released)?;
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
        let shortcut = self.held().iter().any(|key| matches!(key, 29 | 56 | 125));
        let stroke = layout.stroke(key, shortcut)?;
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
        fail: Option<u32>,
    }
    impl Keyboard for Fake {
        fn held(&mut self) -> &mut Vec<u32> {
            &mut self.held
        }
        fn emit(&mut self, code: u32, down: bool) -> Result<()> {
            self.events.push((code, down));
            if self.fail == Some(code) && down {
                return Err(Error::failed("Disconnected."));
            }
            Ok(())
        }
    }

    #[test]
    fn only_a_missing_keyboard_needs_a_shift_tap() {
        let mut keys = Fake::default();
        let mut reader = Reader::default();
        assert!(reader.start_keyboard(&mut keys).unwrap());
        assert!(keys.held.is_empty());
        // A keyboard with no usable keymap still counts as a keyboard.
        reader.keyboard = true;
        assert!(!reader.start_keyboard(&mut keys).unwrap());
        assert_eq!(keys.events, [(SHIFT, true), (SHIFT, false)]);
        assert!(Layout::build(None, false, None, false).is_err());
    }

    fn layout() -> Layout {
        let stroke = |key, modifiers| Stroke { key, modifiers };
        Layout {
            keymap: Vec::new(),
            shortcuts: HashMap::new(),
            strokes: HashMap::from([
                ('a', stroke(30, &[])),
                ('A', stroke(30, &[SHIFT])),
                ('B', stroke(48, &[SHIFT])),
                ('C', stroke(46, &[SHIFT])),
                ('Ą', stroke(30, &[SHIFT, ALT_GR])),
            ]),
        }
    }

    #[test]
    fn repeated_letters_have_distinct_holds_and_pauses() {
        let mut keys = Fake::default();
        let mut holds = vec![];
        let mut pauses = vec![];
        keys.type_text(&layout(), "aaa", |keyboard, phase| {
            match phase {
                Phase::Pressed => holds.push(keyboard.events.len()),
                Phase::Released => pauses.push(keyboard.events.len()),
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(holds, [1, 3, 5]);
        assert_eq!(pauses, [2, 4, 6]);
        assert_eq!(keys.events, [(30, true), (30, false)].repeat(3));
    }

    #[test]
    fn shift_and_altgr_surround_the_layout_key() {
        let mut keys = Fake::default();
        keys.type_text(&layout(), "ABCĄ", |_, _| Ok(())).unwrap();
        let mut expected = vec![];
        for code in [30, 48, 46] {
            expected.extend([(SHIFT, true), (code, true), (code, false), (SHIFT, false)]);
        }
        expected.extend([
            (SHIFT, true),
            (ALT_GR, true),
            (30, true),
            (30, false),
            (ALT_GR, false),
            (SHIFT, false),
        ]);
        assert_eq!(keys.events, expected);
    }

    #[test]
    fn interruption_during_a_hold_releases_every_key_before_stopping() {
        let mut keys = Fake::default();
        let error = keys
            .type_text(&layout(), "Ąa", |keyboard, phase| {
                assert!(matches!(phase, Phase::Pressed));
                assert_eq!(keyboard.held, [SHIFT, ALT_GR, 30]);
                Err(Error::unavailable("Desktop control stopped."))
            })
            .unwrap_err();
        assert_eq!(error.code, "unavailable");
        assert_eq!(
            keys.events,
            [
                (SHIFT, true),
                (ALT_GR, true),
                (30, true),
                (30, false),
                (ALT_GR, false),
                (SHIFT, false)
            ]
        );
        assert!(keys.held.is_empty());
    }

    #[test]
    fn reports_each_stroke_only_after_releasing_its_modifiers() {
        let layout = layout();
        let mut keys = Fake::default();
        let mut strokes = vec![];
        keys.type_text(&layout, "BB", |keyboard, phase| {
            match phase {
                Phase::Pressed => assert_eq!(keyboard.held, [SHIFT, 48]),
                Phase::Released => {
                    assert!(keyboard.held.is_empty());
                    strokes.push(keyboard.events.len());
                }
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(strokes, [4, 8]);
    }

    #[test]
    fn preflights_the_whole_string_and_cleans_up_after_transport_failure() {
        let mut keys = Fake {
            fail: Some(30),
            ..Default::default()
        };
        let layout = layout();
        let error = keys
            .type_text(&layout, "Aą👍ą", |_, _| unreachable!())
            .unwrap_err();
        assert_eq!(error.message.matches('ą').count(), 1);
        assert!(error.message.contains("👍"));
        assert!(keys.events.is_empty());
        assert!(keys.type_text(&layout, "A", |_, _| unreachable!()).is_err());
        assert_eq!(
            keys.events,
            [(SHIFT, true), (30, true), (30, false), (SHIFT, false)]
        );
        assert!(keys.held.is_empty());
    }

    #[test]
    fn only_a_shortcut_can_use_a_letter_from_another_group() {
        let stroke = Stroke {
            key: 47,
            modifiers: &[],
        };
        let layout = Layout {
            keymap: Vec::new(),
            strokes: HashMap::new(),
            shortcuts: HashMap::from([('v', stroke)]),
        };
        assert!(layout.text("v").is_err());
        assert!(layout.stroke(Key::Char('v'), false).is_err());
        assert_eq!(layout.stroke(Key::Char('v'), true).unwrap(), stroke);
    }
}
