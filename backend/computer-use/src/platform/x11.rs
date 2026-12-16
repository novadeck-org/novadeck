mod keyboard;

use super::{Button, Desktop, Error, Key, Picture, Result, Screen, Stop};
use keyboard::Keyboard;
use x11rb::{
    connection::Connection,
    image::{BitsPerPixel, ColorComponent, Image, ImageOrder, PixelLayout},
    protocol::{
        randr::{ConnectionExt as _, MonitorInfo},
        xkb::ConnectionExt as _,
        xproto::*,
        xtest::ConnectionExt as _,
    },
    rust_connection::RustConnection,
};

fn failed(error: impl std::fmt::Display) -> Error {
    Error::failed(format!("X11 request failed. {error}"))
}

pub fn open() -> Result<Box<dyn Desktop>> {
    let (connection, index) = x11rb::connect(None)
        .map_err(|e| Error::unavailable(format!("Couldn't open the X11 display. {e}")))?;
    connection
        .xtest_get_version(2, 2)
        .map_err(failed)?
        .reply()
        .map_err(failed)?;
    if !connection
        .xkb_use_extension(1, 0)
        .map_err(failed)?
        .reply()
        .map_err(failed)?
        .supported
    {
        return Err(Error::unsupported("This X11 server doesn't support XKB."));
    }
    let version = connection
        .randr_query_version(1, 5)
        .map_err(failed)?
        .reply()
        .map_err(failed)?;
    if (version.major_version, version.minor_version) < (1, 5) {
        return Err(Error::unsupported(
            "Selecting one X11 monitor needs RandR 1.5.",
        ));
    }
    let screen = &connection.setup().roots[index];
    let root = screen.root;
    let visual = screen
        .allowed_depths
        .iter()
        .flat_map(|depth| &depth.visuals)
        .find(|v| v.visual_id == screen.root_visual && v.class == VisualClass::TRUE_COLOR)
        .ok_or_else(|| Error::unsupported("X11 capture needs a TrueColor display."))?;
    let colors = PixelLayout::from_visual_type(*visual).map_err(failed)?;
    Ok(Box::new(X11 {
        connection,
        root,
        colors,
        last: None,
        keyboard: None,
        held: Vec::new(),
        button: None,
    }))
}

struct X11 {
    connection: RustConnection,
    root: Window,
    colors: PixelLayout,
    last: Option<MonitorInfo>,
    keyboard: Option<Keyboard>,
    held: Vec<(Key, u8)>,
    button: Option<u8>,
}

impl X11 {
    fn monitor(&self) -> Result<MonitorInfo> {
        let monitors = self
            .connection
            .randr_get_monitors(self.root, true)
            .map_err(failed)?
            .reply()
            .map_err(failed)?
            .monitors;
        // A server can leave the primary unset. Use its first active monitor then.
        monitors
            .into_iter()
            .min_by_key(|m| !m.primary)
            .ok_or_else(|| Error::unavailable("X11 has no active monitor."))
    }

    fn input(&self, event: u8, detail: u8, x: i16, y: i16) -> Result<()> {
        self.connection
            .xtest_fake_input(event, detail, 0, self.root, x, y, 0)
            .map_err(failed)?
            .check()
            .map_err(failed)
    }

    // XTEST takes physical button numbers. Reverse the server's mapping
    // for a logical left click on a swapped mouse (and for remapped wheels).
    fn pointer_map(&self) -> Result<Vec<u8>> {
        Ok(self
            .connection
            .get_pointer_mapping()
            .map_err(failed)?
            .reply()
            .map_err(failed)?
            .map)
    }

    fn stroke(&self, codes: &[u8], pace: &crate::motion::Typing) -> Result<()> {
        let mut result = Ok(());
        let mut pressed = 0;
        for &code in codes {
            result = self.input(KEY_PRESS_EVENT, code, 0, 0);
            if result.is_err() {
                break;
            }
            pressed += 1;
        }
        if result.is_ok() {
            pace.hold();
        }
        for &code in codes[..pressed].iter().rev() {
            result = result.and(self.input(KEY_RELEASE_EVENT, code, 0, 0));
        }
        result
    }
}

impl Desktop for X11 {
    fn stopped(&mut self) -> Option<Stop> {
        self.connection
            .poll_for_event()
            .err()
            .map(|_| Stop::System("The X11 connection was lost."))
    }

    fn screen(&self) -> Screen {
        self.monitor().map_or(
            Screen {
                width: 0,
                height: 0,
            },
            |monitor| Screen {
                width: monitor.width.into(),
                height: monitor.height.into(),
            },
        )
    }

    fn capture(&mut self, _longest: u32) -> Result<Picture> {
        let monitor = self.monitor()?;
        let (image, _) = Image::get(
            &self.connection,
            self.root,
            monitor.x,
            monitor.y,
            monitor.width,
            monitor.height,
        )
        .map_err(failed)?;
        self.last = Some(monitor);
        Ok(picture(&image, self.colors))
    }

    fn pointer(&self) -> Option<(f64, f64)> {
        let monitor = self.last.as_ref()?;
        let pointer = self
            .connection
            .query_pointer(self.root)
            .ok()?
            .reply()
            .ok()?;
        pointer.same_screen.then(|| {
            (
                f64::from(pointer.root_x) - f64::from(monitor.x),
                f64::from(pointer.root_y) - f64::from(monitor.y),
            )
        })
    }

    fn move_to(&mut self, x: f64, y: f64) -> Result<()> {
        let monitor = self.monitor()?;
        if self.last.as_ref() != Some(&monitor) {
            return Err(Error::invalid(
                "The monitor changed. Take a new screenshot.",
            ));
        }
        let coordinate = |n: f64, origin: i16| {
            i16::try_from(n.round() as i32 + i32::from(origin))
                .map_err(|_| Error::unsupported("This position is outside XTEST's range."))
        };
        self.input(
            MOTION_NOTIFY_EVENT,
            0,
            coordinate(x, monitor.x)?,
            coordinate(y, monitor.y)?,
        )
    }

    fn button(&mut self, button: Button, down: bool) -> Result<()> {
        if down {
            let code = match button {
                Button::Left => 1,
                Button::Middle => 2,
                Button::Right => 3,
            };
            let state = self
                .connection
                .query_pointer(self.root)
                .map_err(failed)?
                .reply()
                .map_err(failed)?;
            if u16::from(state.mask) & (1 << (code + 7)) != 0 {
                return Err(Error::failed("Release the mouse button first."));
            }
            let code = physical(&self.pointer_map()?, code)?;
            self.input(BUTTON_PRESS_EVENT, code, 0, 0)?;
            self.button = Some(code);
        } else if let Some(code) = self.button {
            self.input(BUTTON_RELEASE_EVENT, code, 0, 0)?;
            self.button = None;
        }
        Ok(())
    }

    fn scroll(&mut self, right: i32, down: i32) -> Result<()> {
        let map = self.pointer_map()?;
        for (steps, button) in [
            (down, if down < 0 { 4 } else { 5 }),
            (right, if right < 0 { 6 } else { 7 }),
        ] {
            if steps == 0 {
                continue;
            }
            let button = physical(&map, button)?;
            for _ in 0..steps.unsigned_abs() {
                if crate::stopping() {
                    return Err(Error::unavailable("Desktop control stopped."));
                }
                self.input(BUTTON_PRESS_EVENT, button, 0, 0)?;
                self.input(BUTTON_RELEASE_EVENT, button, 0, 0)?;
            }
        }
        Ok(())
    }

    fn key(&mut self, key: Key, down: bool) -> Result<()> {
        if down {
            if self.keyboard.is_none() {
                self.keyboard = Some(Keyboard::read(&self.connection)?);
            }
            let code = self.keyboard.as_ref().unwrap().code(key, &self.held)?;
            self.input(KEY_PRESS_EVENT, code, 0, 0)?;
            self.held.push((key, code));
        } else {
            if let Some(i) = self.held.iter().position(|(k, _)| *k == key) {
                self.input(KEY_RELEASE_EVENT, self.held[i].1, 0, 0)?;
                self.held.remove(i);
            }
            if self.held.is_empty() {
                self.keyboard = None;
            }
        }
        Ok(())
    }

    fn type_text(&mut self, text: &str, pace: &mut crate::motion::Typing) -> Result<()> {
        let keyboard = Keyboard::read(&self.connection)?;
        let strokes = keyboard.plan(text)?;
        for ch in text.chars() {
            if crate::stopping() {
                return Err(Error::unavailable("Desktop control stopped."));
            }
            self.stroke(&strokes[&ch], pace)?;
            pace.pause();
        }
        Ok(())
    }
}

fn picture(image: &Image<'_>, colors: PixelLayout) -> Picture {
    let pixels = usize::from(image.width()) * usize::from(image.height());
    let rgb = if image.bits_per_pixel() == BitsPerPixel::B32
        && image.byte_order() == ImageOrder::LsbFirst
        && colors == bgrx()
    {
        // A 32-bit pixel already satisfies every X11 scanline alignment.
        let mut rgb = vec![0; pixels * 3];
        for (src, dst) in image
            .data()
            .as_chunks::<4>()
            .0
            .iter()
            .zip(rgb.as_chunks_mut::<3>().0)
        {
            *dst = [src[2], src[1], src[0]];
        }
        rgb
    } else {
        decode(image, colors)
    };
    Picture {
        width: image.width().into(),
        height: image.height().into(),
        rgb,
    }
}

fn bgrx() -> PixelLayout {
    PixelLayout::new(
        ColorComponent::new(8, 16).unwrap(),
        ColorComponent::new(8, 8).unwrap(),
        ColorComponent::new(8, 0).unwrap(),
    )
}

fn decode(image: &Image<'_>, colors: PixelLayout) -> Vec<u8> {
    let mut rgb = Vec::with_capacity(usize::from(image.width()) * usize::from(image.height()) * 3);
    // Image handles byte order and scanline padding. PixelLayout uses the
    // root visual's masks and expands 5, 6, 8 or 10 bit channels to 16.
    for y in 0..image.height() {
        for x in 0..image.width() {
            let (r, g, b) = colors.decode(image.get_pixel(x, y));
            rgb.extend([r, g, b].map(|c| (c >> 8) as u8));
        }
    }
    rgb
}

#[test]
fn packed_bgrx_matches_the_visual_decoder() {
    let image = Image::new(
        7,
        3,
        x11rb::image::ScanlinePad::Pad32,
        24,
        BitsPerPixel::B32,
        ImageOrder::LsbFirst,
        (0..84).collect::<Vec<_>>().into(),
    )
    .unwrap();
    assert_eq!(picture(&image, bgrx()).rgb, decode(&image, bgrx()));
}

#[test]
fn captures_padded_rgb565_in_either_byte_order() {
    use x11rb::image::{BitsPerPixel, ImageOrder, ScanlinePad};
    let colors = PixelLayout::from_visual_type(Visualtype {
        class: VisualClass::TRUE_COLOR,
        red_mask: 0xf800,
        green_mask: 0x07e0,
        blue_mask: 0x001f,
        ..Default::default()
    })
    .unwrap();
    for (order, pixels) in [
        (ImageOrder::LsbFirst, vec![0, 0xf8, 99, 99, 0xff, 7, 99, 99]),
        (ImageOrder::MsbFirst, vec![0xf8, 0, 99, 99, 7, 0xff, 99, 99]),
    ] {
        let image = Image::new(
            1,
            2,
            ScanlinePad::Pad32,
            16,
            BitsPerPixel::B16,
            order,
            pixels.into(),
        )
        .unwrap();
        assert_eq!(picture(&image, colors).rgb, [255, 0, 0, 0, 255, 255]);
    }
}

fn physical(map: &[u8], logical: u8) -> Result<u8> {
    (1..=u8::MAX)
        .zip(map)
        .find_map(|(code, &button)| (button == logical).then_some(code))
        .ok_or_else(|| Error::unsupported(format!("X11 has no mapping for button {logical}.")))
}

#[test]
fn uses_the_physical_button_for_a_remapped_pointer() {
    let map = [3, 0, 1, 5, 4, 7, 6];
    assert_eq!(physical(&map, 1).unwrap(), 3);
    assert_eq!(physical(&map, 3).unwrap(), 1);
    assert_eq!(physical(&map, 6).unwrap(), 7);
    assert!(physical(&map, 2).is_err());
}
