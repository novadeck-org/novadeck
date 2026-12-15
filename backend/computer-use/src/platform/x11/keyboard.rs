use super::{Error, Key, Result, failed};
use std::collections::{BTreeSet, HashMap};
use x11rb::connection::RequestConnection;
use x11rb::protocol::{
    xkb::{ConnectionExt as _, GetMapRequest, ID, KeySymMap, KeyType, MapPart},
    xproto::{ConnectionExt as _, ModMask},
};
use x11rb::rust_connection::RustConnection;
use xkeysym::{Keysym, key};

pub struct Keyboard {
    keys: Vec<(u8, KeySymMap)>,
    types: Vec<KeyType>,
    modifiers: Vec<(u8, ModMask)>,
    group: u8,
    locked: ModMask,
    pressed: [u8; 32],
}

impl Keyboard {
    // Read the map and group at the start of each action. Either can change
    // while the helper is open. Never change the person's group or keymap.
    pub fn read(connection: &RustConnection) -> Result<Self> {
        let keyboard = ID::USE_CORE_KBD.into();
        let state = connection
            .xkb_get_state(keyboard)
            .map_err(failed)?
            .reply()
            .map_err(failed)?;
        if state.base_mods != Default::default()
            || state.latched_mods != Default::default()
            || state.latched_group != 0
            || state.base_group != 0
            || u16::from(state.locked_mods) & !u16::from(ModMask::LOCK | ModMask::M2) != 0
        {
            return Err(Error::failed("Release the keyboard modifiers first."));
        }
        let map = connection
            .send_trait_request_with_reply(GetMapRequest {
                device_spec: keyboard,
                full: MapPart::KEY_TYPES | MapPart::KEY_SYMS | MapPart::MODIFIER_MAP,
                ..Default::default()
            })
            .map_err(failed)?
            .reply()
            .map_err(failed)?;
        let pressed = connection
            .query_keymap()
            .map_err(failed)?
            .reply()
            .map_err(failed)?
            .keys;
        let missing = || Error::failed("X11 returned an incomplete keyboard map.");
        let keys = (map.first_key_sym..=map.max_key_code)
            .zip(map.map.syms_rtrn.ok_or_else(missing)?)
            .collect();
        let types = map.map.types_rtrn.ok_or_else(missing)?;
        let modifiers = map
            .map
            .modmap_rtrn
            .ok_or_else(missing)?
            .into_iter()
            .map(|m| (m.keycode, m.mods))
            .collect();
        Ok(Self {
            keys,
            types,
            modifiers,
            group: state.group.into(),
            locked: state.locked_mods,
            pressed,
        })
    }

    fn available(&self, code: u8) -> bool {
        self.pressed[usize::from(code / 8)] & (1 << (code % 8)) == 0
    }

    fn symbol(&self, key: &KeySymMap, group: u8, mods: ModMask) -> Option<Keysym> {
        let group = group_index(key.group_info, group)?;
        let kind = self.types.get(usize::from(*key.kt_index.get(group)?))?;
        let level = kind
            .map
            .iter()
            .find(|entry| entry.active && entry.mods_mask == (mods & kind.mods_mask))
            .map_or(0, |entry| entry.level);
        if level >= key.width {
            return None;
        }
        key.syms
            .get(group * usize::from(key.width) + usize::from(level))
            .copied()
            .map(Keysym::new)
    }

    fn find(&self, wanted: Keysym, group: u8) -> Option<u8> {
        self.keys.iter().find_map(|(code, key)| {
            (self.symbol(key, group, Default::default()) == Some(wanted)).then_some(*code)
        })
    }

    // Named chords describe keys. Shift and the other modifiers in a chord
    // are explicit, so resolve the base key independently of them.
    pub fn code(&self, key: Key, held: &[(Key, u8)]) -> Result<u8> {
        let symbol = match key {
            Key::Ctrl => Keysym::Control_L,
            Key::Alt => Keysym::Alt_L,
            Key::Shift => Keysym::Shift_L,
            Key::Meta => Keysym::Super_L,
            Key::Enter => Keysym::Return,
            Key::Tab => Keysym::Tab,
            Key::Space => Keysym::space,
            Key::Backspace => Keysym::BackSpace,
            Key::Delete => Keysym::Delete,
            Key::Escape => Keysym::Escape,
            Key::Insert => Keysym::Insert,
            Key::Home => Keysym::Home,
            Key::End => Keysym::End,
            Key::PageUp => Keysym::Page_Up,
            Key::PageDown => Keysym::Page_Down,
            Key::Left => Keysym::Left,
            Key::Right => Keysym::Right,
            Key::Up => Keysym::Up,
            Key::Down => Keysym::Down,
            Key::Function(n) => Keysym::new(key::F1 + u32::from(n) - 1),
            Key::Char(c) => Keysym::from_char(c),
        };
        // Toolkits also look up letter shortcuts in other groups when
        // the current one is non-Latin. Never switch the user's group.
        self.find(symbol, self.group)
            .or_else(|| {
                if matches!(key, Key::Char(c) if c.is_ascii_alphabetic())
                    && held
                        .iter()
                        .any(|(k, _)| matches!(k, Key::Ctrl | Key::Alt | Key::Meta))
                {
                    (0..4).find_map(|group| self.find(symbol, group))
                } else {
                    None
                }
            })
            .filter(|&code| self.available(code))
            .ok_or_else(|| {
                Error::unsupported(format!("Key {key:?} isn't available on this keyboard."))
            })
    }

    // Enumerate the levels reachable with momentary modifiers. A shortcut
    // (Ctrl, Alt, Super) or a layout switch must never stand in for text.
    fn strokes(&self) -> HashMap<char, Vec<u8>> {
        let mut combinations = vec![(self.locked, Vec::new())];
        for symbol in [
            Keysym::Shift_L,
            Keysym::ISO_Level3_Shift,
            Keysym::ISO_Level5_Shift,
        ] {
            let Some(code) = self
                .find(symbol, self.group)
                .filter(|&code| self.available(code))
            else {
                continue;
            };
            let Some(&(_, mask)) = self.modifiers.iter().find(|(k, _)| *k == code) else {
                continue;
            };
            for i in 0..combinations.len() {
                let (mods, mut codes) = combinations[i].clone();
                codes.push(code);
                combinations.push((mods | mask, codes));
            }
        }
        let mut strokes = HashMap::new();
        for (mods, codes) in combinations {
            for (code, key) in &self.keys {
                if !self.available(*code) {
                    continue;
                }
                let Some(symbol) = self.symbol(key, self.group, mods) else {
                    continue;
                };
                if symbol.is_keypad_key() {
                    continue;
                }
                let ch = match symbol {
                    Keysym::Return => '\n',
                    Keysym::Tab => '\t',
                    _ => match symbol.key_char() {
                        Some(ch) if !ch.is_control() => ch,
                        _ => continue,
                    },
                };
                strokes.entry(ch).or_insert_with(|| {
                    let mut stroke = codes.clone();
                    stroke.push(*code);
                    stroke
                });
            }
        }
        strokes
    }

    pub fn plan(&self, text: &str) -> Result<HashMap<char, Vec<u8>>> {
        let strokes = self.strokes();
        let missing: BTreeSet<_> = text
            .chars()
            .filter(|ch| !strokes.contains_key(ch))
            .collect();
        if !missing.is_empty() {
            return Err(Error::unsupported(format!(
                "The current X11 layout can't type {missing:?}."
            )));
        }
        Ok(strokes)
    }
}

// XKB encodes both the number of groups and the action to take when a
// particular key has fewer groups than the keyboard in groupInfo.
fn group_index(info: u8, active: u8) -> Option<usize> {
    let count = info & 0x0f;
    if !(1..=4).contains(&count) {
        return None;
    }
    let index = if active < count {
        active
    } else {
        match info & 0xc0 {
            0x40 => count - 1,
            0x80 => (info >> 4) & 3,
            _ => active % count,
        }
    };
    Some(usize::from(if index < count { index } else { 0 }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use x11rb::protocol::xkb::KTMapEntry;

    #[test]
    fn resolves_keys_with_fewer_groups_than_the_layout() {
        assert_eq!(group_index(0, 0), None);
        assert_eq!(group_index(2, 2), Some(0));
        assert_eq!(group_index(0x42, 2), Some(1));
        assert_eq!(group_index(0x92, 2), Some(1));
        assert_eq!(group_index(0xb2, 3), Some(0));
    }

    fn keyboard() -> Keyboard {
        let map = |syms: Vec<u32>, width| KeySymMap {
            group_info: (syms.len() / usize::from(width)) as u8,
            syms,
            width,
            ..Default::default()
        };
        let level = |mods_mask, level| KTMapEntry {
            active: true,
            mods_mask,
            level,
            ..Default::default()
        };
        let shift = ModMask::SHIFT;
        let altgr = ModMask::M5;
        Keyboard {
            keys: vec![
                (50, map(vec![key::Shift_L], 1)),
                (92, map(vec![key::ISO_Level3_Shift], 1)),
                (
                    38,
                    map(
                        vec![
                            key::a,
                            key::A,
                            0,
                            0,
                            key::a,
                            key::A,
                            key::aogonek,
                            key::Aogonek,
                        ],
                        4,
                    ),
                ),
            ],
            types: vec![KeyType {
                mods_mask: shift | altgr,
                map: vec![level(shift, 1), level(altgr, 2), level(shift | altgr, 3)],
                ..Default::default()
            }],
            modifiers: vec![(50, shift), (92, altgr)],
            group: 1,
            locked: Default::default(),
            pressed: [0; 32],
        }
    }

    #[test]
    fn plans_all_levels_of_the_current_group_before_typing() {
        let mut keyboard = keyboard();
        let strokes = keyboard.plan("aAąĄ").unwrap();
        assert_eq!(strokes[&'a'], [38]);
        assert_eq!(strokes[&'A'], [50, 38]);
        assert_eq!(strokes[&'ą'], [92, 38]);
        assert_eq!(strokes[&'Ą'], [50, 92, 38]);
        keyboard.group = 0;
        let error = keyboard.plan("aąĄą").unwrap_err();
        assert_eq!(error.code, "unsupported");
        assert_eq!(error.message.matches('ą').count(), 1);
        assert!(error.message.contains('Ą'));
    }

    #[test]
    fn only_letter_shortcuts_can_fall_back_to_another_group() {
        let mut keyboard = keyboard();
        keyboard.keys[2].1.syms[4..].copy_from_slice(&[key::Cyrillic_ef, key::Cyrillic_EF, 0, 0]);
        let a = Key::Char('a');
        assert!(keyboard.plan("фa").is_err());
        assert!(keyboard.code(a, &[]).is_err());
        assert!(keyboard.code(a, &[(Key::Shift, 50)]).is_err());
        for modifier in [Key::Ctrl, Key::Alt, Key::Meta] {
            assert_eq!(keyboard.code(a, &[(modifier, 37)]).unwrap(), 38);
        }
        let mut other = keyboard.keys[2].1.clone();
        other.syms[4] = key::a;
        keyboard.keys.push((40, other));
        assert_eq!(keyboard.code(a, &[(Key::Ctrl, 37)]).unwrap(), 40);
        keyboard.pressed[40 / 8] = 1 << (40 % 8);
        assert!(keyboard.code(a, &[(Key::Ctrl, 37)]).is_err());
    }

    #[test]
    fn never_presses_a_key_already_down() {
        let mut keyboard = keyboard();
        keyboard.pressed[38 / 8] = 1 << (38 % 8);
        assert!(keyboard.plan("a").is_err());
        assert!(keyboard.code(Key::Char('a'), &[]).is_err());
    }
}
