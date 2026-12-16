mod capture;
mod keyboard;

use super::{
    Button, Desktop, Error, Key, Picture, Result, Screen, Stop,
    wayland::{Keyboard, Layout, Phase, button_code, unavailable},
};
use keyboard::Keys;
use std::{
    fs::File,
    os::fd::FromRawFd,
    time::{Duration, Instant},
};
use wayland_client::{
    Connection, Dispatch, EventQueue, QueueHandle, WEnum, delegate_noop,
    globals::{GlobalListContents, registry_queue_init},
    protocol::{
        wl_output::{self, WlOutput},
        wl_pointer::{Axis, AxisSource, ButtonState},
        wl_registry::{self, WlRegistry},
        wl_seat::WlSeat,
        wl_shm::WlShm,
    },
};
use wayland_protocols_misc::zwp_virtual_keyboard_v1::client::zwp_virtual_keyboard_manager_v1::ZwpVirtualKeyboardManagerV1;
use wayland_protocols_wlr::{
    screencopy::v1::client::zwlr_screencopy_manager_v1::ZwlrScreencopyManagerV1,
    virtual_pointer::v1::client::{
        zwlr_virtual_pointer_manager_v1::ZwlrVirtualPointerManagerV1,
        zwlr_virtual_pointer_v1::ZwlrVirtualPointerV1,
    },
};

fn memory_file() -> Result<File> {
    // SAFETY: the name is NUL terminated. A successful call returns a fresh
    // owned descriptor, transferred to File exactly once.
    unsafe {
        let fd = libc::memfd_create(c"novadeck-computer-use".as_ptr(), libc::MFD_CLOEXEC);
        if fd < 0 {
            return Err(unavailable(std::io::Error::last_os_error()));
        }
        Ok(File::from_raw_fd(fd))
    }
}

// A portal can lose its stream instead of renegotiating after a rotation.
// Only identify the monitor when the compositor advertises exactly one.
pub(super) fn single_output() -> Option<(u32, Screen)> {
    let connection = Connection::connect_to_env().ok()?;
    let (globals, mut queue) = registry_queue_init::<State>(&connection).ok()?;
    let name = globals.contents().with_list(|list| {
        let mut outputs = list.iter().filter(|g| g.interface == "wl_output");
        let name = outputs.next()?.name;
        outputs.next().is_none().then_some(name)
    })?;
    let _output: WlOutput = globals.bind(&queue.handle(), 2..=4, ()).ok()?;
    let mut state = State {
        name,
        ..Default::default()
    };
    queue.roundtrip(&mut state).ok()?;
    let size = state.display.screen();
    (!state.gone && size.width > 0 && size.height > 0).then_some((name, size))
}

pub fn open() -> Result<Box<dyn Desktop>> {
    let connection = Connection::connect_to_env().map_err(unavailable)?;
    let (globals, mut queue) = registry_queue_init::<State>(&connection).map_err(unavailable)?;
    let q = queue.handle();
    // Only take this path with the complete protocol set. Otherwise the
    // caller falls back to the desktop portal, before creating any devices.
    let missing = |_| Error::unsupported("Wayland doesn't offer the wlroots desktop protocols.");
    // Screencopy v1 guarantees a shared-memory buffer. Virtual pointer v2
    // can bind to exactly the output being captured.
    let capture = globals.bind(&q, 1..=1, ()).map_err(missing)?;
    let pointers: ZwlrVirtualPointerManagerV1 = globals.bind(&q, 2..=2, ()).map_err(missing)?;
    let keyboards: ZwpVirtualKeyboardManagerV1 = globals.bind(&q, 1..=1, ()).map_err(missing)?;
    let shm = globals.bind(&q, 1..=1, ()).map_err(unavailable)?;
    let seat: WlSeat = globals.bind(&q, 1..=7, ()).map_err(unavailable)?;
    let name = globals
        .contents()
        .with_list(|list| {
            list.iter()
                .find(|g| g.interface == "wl_output")
                .map(|g| g.name)
        })
        .ok_or_else(|| Error::unavailable("Wayland has no output."))?;
    let output: WlOutput = globals.bind(&q, 2..=4, ()).map_err(unavailable)?;
    let mut state = State {
        name,
        ..Default::default()
    };
    queue.roundtrip(&mut state).map_err(unavailable)?;
    state.display.screen().validate()?;
    let layout = Layout::read(true)?;
    let keys = Keys::new(keyboards.create_virtual_keyboard(&seat, &q, ()), &layout)?;
    let pointer = pointers.create_virtual_pointer_with_output(Some(&seat), Some(&output), &q, ());
    queue.roundtrip(&mut state).map_err(unavailable)?;
    Ok(Box::new(Wlroots {
        queue,
        state,
        output,
        capture,
        shm,
        keys,
        layout,
        pointer,
        last: None,
        clock: Instant::now(),
    }))
}

struct Wlroots {
    queue: EventQueue<State>,
    state: State,
    output: WlOutput,
    capture: ZwlrScreencopyManagerV1,
    shm: WlShm,
    keys: Keys,
    layout: Layout,
    pointer: ZwlrVirtualPointerV1,
    last: Option<Display>,
    clock: Instant,
}

#[derive(Clone, Copy, Default, PartialEq)]
struct Display {
    width: u32,
    height: u32,
    transform: u32,
    scale: i32,
    origin: (i32, i32),
}

impl Display {
    fn screen(self) -> Screen {
        let (width, height) = if self.transform % 2 == 1 {
            (self.height, self.width)
        } else {
            (self.width, self.height)
        };
        Screen { width, height }
    }
    // Both screencopy and virtual pointer use the output before its transform.
    // Map a pixel of the upright picture back to that buffer in both paths.
    fn buffer_point(self, x: u32, y: u32) -> (u32, u32) {
        let (x, y) = match self.transform % 4 {
            1 => (y, self.height - 1 - x),
            2 => (self.width - 1 - x, self.height - 1 - y),
            3 => (self.width - 1 - y, x),
            _ => (x, y),
        };
        if self.transform >= 4 {
            (self.width - 1 - x, y)
        } else {
            (x, y)
        }
    }
}

#[derive(Default)]
struct State {
    name: u32,
    gone: bool,
    display: Display,
    frame: capture::Frame,
}

impl Dispatch<WlRegistry, GlobalListContents> for State {
    fn event(
        this: &mut Self,
        _: &WlRegistry,
        event: wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let wl_registry::Event::GlobalRemove { name } = event
            && name == this.name
        {
            this.gone = true;
        }
    }
}

impl Dispatch<WlOutput, ()> for State {
    fn event(
        this: &mut Self,
        _: &WlOutput,
        event: wl_output::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            wl_output::Event::Mode {
                flags: WEnum::Value(flags),
                width,
                height,
                ..
            } if flags.contains(wl_output::Mode::Current) => {
                this.display.width = width.max(0) as u32;
                this.display.height = height.max(0) as u32;
            }
            wl_output::Event::Geometry {
                x, y, transform, ..
            } => {
                this.display.origin = (x, y);
                this.display.transform = transform.into()
            }
            wl_output::Event::Scale { factor } => this.display.scale = factor,
            _ => (),
        }
    }
}

delegate_noop!(State: ignore WlSeat);
delegate_noop!(State: ignore WlShm);
delegate_noop!(State: ignore ZwlrScreencopyManagerV1);
delegate_noop!(State: ignore ZwlrVirtualPointerManagerV1);
delegate_noop!(State: ignore ZwlrVirtualPointerV1);
delegate_noop!(State: ignore ZwpVirtualKeyboardManagerV1);

impl Wlroots {
    fn sync(&mut self) -> Result<()> {
        self.queue.roundtrip(&mut self.state).map_err(unavailable)?;
        if self.state.gone {
            return Err(Error::unavailable("The Wayland output was removed."));
        }
        Ok(())
    }

    fn time(&self) -> u32 {
        self.clock.elapsed().as_millis() as u32
    }
}

impl Desktop for Wlroots {
    fn screen(&self) -> Screen {
        self.state.display.screen()
    }

    fn capture(&mut self, _longest: u32) -> Result<Picture> {
        self.sync()?;
        let display = self.state.display;
        let picture = self.screenshot()?;
        if self.state.display != display {
            return Err(Error::invalid("The screen changed. Take a new screenshot."));
        }
        self.last = Some(display);
        Ok(picture)
    }

    fn move_to(&mut self, x: f64, y: f64) -> Result<()> {
        self.sync()?;
        if self.last != Some(self.state.display) {
            return Err(Error::invalid("The screen changed. Take a new screenshot."));
        }
        let display = self.state.display;
        let (x, y) = display.buffer_point(x.round() as u32, y.round() as u32);
        // Aim at the centre, including when rotation reverses an axis.
        self.pointer.motion_absolute(
            self.time(),
            x * 2 + 1,
            y * 2 + 1,
            display.width * 2,
            display.height * 2,
        );
        self.pointer.frame();
        self.sync()
    }

    fn button(&mut self, button: Button, down: bool) -> Result<()> {
        let state = if down {
            ButtonState::Pressed
        } else {
            ButtonState::Released
        };
        self.pointer.button(self.time(), button_code(button), state);
        self.pointer.frame();
        self.sync()
    }

    fn scroll(&mut self, right: i32, down: i32) -> Result<()> {
        self.pointer.axis_source(AxisSource::Wheel);
        for (axis, steps) in [
            (Axis::VerticalScroll, down),
            (Axis::HorizontalScroll, right),
        ] {
            if steps != 0 {
                self.pointer
                    .axis_discrete(self.time(), axis, f64::from(steps) * 10., steps);
            }
        }
        self.pointer.frame();
        self.sync()
    }

    fn key(&mut self, key: Key, down: bool) -> Result<()> {
        if down {
            self.sync()?;
        }
        let result = self.keys.key(&self.layout, key, down);
        result.and(self.sync())
    }

    fn type_text(&mut self, text: &str, pace: &mut crate::motion::Typing) -> Result<()> {
        self.sync()?;
        let mut last = Instant::now();
        let result = self.keys.type_text(&self.layout, text, |_, phase| {
            if let Phase::Pressed = phase {
                // Deliver key-down before waiting, rather than buffering it
                // until the round trip after key-up.
                self.queue.flush().map_err(unavailable)?;
                pace.hold();
                return Ok(());
            }
            // Round trips protect our socket. Wayland doesn't tell us when
            // the focused client drains its own. Spacing out bursts reduces
            // the risk of a disconnect, but an overloaded client can still
            // fall behind. Count delivery and pacing toward the same floor.
            self.queue.roundtrip(&mut self.state).map_err(unavailable)?;
            pace.pause();
            let delay = Duration::from_millis(1).saturating_sub(last.elapsed());
            if !delay.is_zero() {
                std::thread::sleep(delay);
            }
            last = Instant::now();
            Ok(())
        });
        result.and(self.sync())
    }

    fn stopped(&mut self) -> Option<Stop> {
        // Output removal must also reach an idle session. This socket is
        // nonblocking, so no round trip is needed to drain notifications.
        let lost = Some(Stop::System("The Wayland connection was lost."));
        if let Some(reader) = self.queue.prepare_read()
            && let Err(error) = reader.read()
            && !matches!(error, wayland_client::backend::WaylandError::Io(e) if e.kind() == std::io::ErrorKind::WouldBlock)
        {
            return lost;
        }
        if self.queue.dispatch_pending(&mut self.state).is_err() {
            return lost;
        }
        self.state
            .gone
            .then_some(Stop::System("The Wayland output was removed."))
    }
}
