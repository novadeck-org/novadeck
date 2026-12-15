use super::{Error, Layout, Result, State, memory_file, unavailable};
use crate::platform::wayland::Keyboard;
use std::{io::Write, os::fd::AsFd, time::Instant};
use wayland_client::{
    delegate_noop,
    protocol::wl_keyboard::{KeyState, KeymapFormat},
};
use wayland_protocols_misc::zwp_virtual_keyboard_v1::client::zwp_virtual_keyboard_v1::ZwpVirtualKeyboardV1;

use xkbcommon_dl as xkb;

delegate_noop!(State: ignore ZwpVirtualKeyboardV1);

pub struct Keys {
    device: ZwpVirtualKeyboardV1,
    held: Vec<u32>,
    clock: Instant,
    api: &'static xkb::XkbCommon,
    state: *mut xkb::xkb_state,
}

impl Keys {
    pub fn new(device: ZwpVirtualKeyboardV1, layout: &Layout) -> Result<Self> {
        let mut file = memory_file()?;
        file.write_all(&layout.keymap).map_err(unavailable)?;
        // A virtual keyboard reports its own modifiers. Derive them from
        // the installed map, including the layout-specific AltGr binding.
        let api = xkb::xkbcommon_option()
            .ok_or_else(|| Error::unavailable("Couldn't load libxkbcommon."))?;
        let failed = || Error::unavailable("Couldn't create the virtual keyboard state.");
        // SAFETY: compilation borrows the buffer only for this call. Each
        // handle retains its parent and Drop releases our state reference.
        let state = unsafe {
            let ctx = (api.xkb_context_new)(xkb::xkb_context_flags::XKB_CONTEXT_NO_FLAGS);
            if ctx.is_null() {
                return Err(failed());
            }
            let bytes = &layout.keymap;
            let map = (api.xkb_keymap_new_from_buffer)(
                ctx,
                bytes.as_ptr().cast(),
                bytes.strip_suffix(&[0]).unwrap_or(bytes).len(),
                xkb::xkb_keymap_format::XKB_KEYMAP_FORMAT_TEXT_V1,
                xkb::xkb_keymap_compile_flags::XKB_KEYMAP_COMPILE_NO_FLAGS,
            );
            (api.xkb_context_unref)(ctx);
            if map.is_null() {
                return Err(failed());
            }
            let state = (api.xkb_state_new)(map);
            (api.xkb_keymap_unref)(map);
            if state.is_null() {
                return Err(failed());
            }
            state
        };
        device.keymap(
            KeymapFormat::XkbV1 as u32,
            file.as_fd(),
            layout.keymap.len() as u32,
        );
        // Select the same group as Layout's lookup on this virtual device.
        device.modifiers(0, 0, 0, 0);
        Ok(Self {
            device,
            held: Vec::new(),
            clock: Instant::now(),
            api,
            state,
        })
    }
}

impl Keyboard for Keys {
    fn held(&mut self) -> &mut Vec<u32> {
        &mut self.held
    }
    fn emit(&mut self, code: u32, down: bool) -> Result<()> {
        let state = if down {
            KeyState::Pressed
        } else {
            KeyState::Released
        };
        self.device
            .key(self.clock.elapsed().as_millis() as u32, code, state as u32);
        let direction = if down {
            xkb::xkb_key_direction::XKB_KEY_DOWN
        } else {
            xkb::xkb_key_direction::XKB_KEY_UP
        };
        use xkb::xkb_state_component as Component;
        // SAFETY: self owns the state and the keycodes are evdev codes.
        unsafe {
            let changed = (self.api.xkb_state_update_key)(self.state, code + 8, direction);
            if changed.contains(Component::XKB_STATE_MODS_DEPRESSED) {
                let mask = (self.api.xkb_state_serialize_mods)(
                    self.state,
                    Component::XKB_STATE_MODS_DEPRESSED,
                );
                self.device.modifiers(mask, 0, 0, 0);
            }
        }
        Ok(())
    }
}

impl Drop for Keys {
    fn drop(&mut self) {
        // SAFETY: this is the reference obtained by xkb_state_new.
        unsafe { (self.api.xkb_state_unref)(self.state) };
    }
}
