//! One RemoteDesktop session, one monitor, and its restricted PipeWire fd.
//! Only the helper owns the transient grant. It never crosses the JSON protocol.
mod keyboard;
mod pipewire;
use super::{
    wayland::{self, Layout},
    *,
};
use ashpd::desktop::{
    PersistMode, Session,
    remote_desktop::{Axis, DeviceType, KeyState, RemoteDesktop, SelectDevicesOptions},
    screencast::{CursorMode, Screencast, SelectSourcesOptions, SourceType},
};
use futures_util::StreamExt;
use std::{
    sync::{Arc, mpsc},
    time::Duration,
};
use tokio::runtime::{Builder, Runtime};

pub struct Client {
    bus: ashpd::zbus::Connection,
    token: Option<String>,
    runtime: Arc<Runtime>,
}

struct Portal {
    remote: RemoteDesktop,
    session: Arc<Session<RemoteDesktop>>,
    watcher: tokio::task::JoinHandle<()>,
    closed: mpsc::Receiver<()>,
    stop: Option<Stop>,
    node: u32,
    screen: Screen,
    stream: pipewire::Stream,
    gnome: bool,
    pixels: Screen,
    output: Option<(u32, Screen)>,
    held: Vec<u32>,
    runtime: Arc<Runtime>,
}

fn portal_error(e: ashpd::Error) -> Error {
    match e {
        ashpd::Error::Response(_) => {
            Error::permission("The desktop didn't grant screen sharing and remote control.")
        }
        _ => Error::unavailable(format!("Couldn't use the desktop portal. {e}")),
    }
}

impl Client {
    pub fn new() -> Result<Self> {
        let runtime = Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .map_err(wayland::unavailable)?;
        let bus = runtime
            .block_on(ashpd::zbus::Connection::session())
            .map_err(wayland::unavailable)?;
        Ok(Self {
            bus,
            token: None,
            runtime: Arc::new(runtime),
        })
    }

    pub fn open(&mut self) -> Result<Box<dyn Desktop>> {
        let grant = self.runtime.block_on(async {
            let connect = connect(&self.bus, self.token.as_deref());
            tokio::pin!(connect);
            loop {
                if crate::stopping() {
                    return Err(Error::unavailable("Desktop control stopped."));
                }
                if let Ok(result) =
                    tokio::time::timeout(Duration::from_millis(100), &mut connect).await
                {
                    break result;
                }
            }
        })?;
        let Grant {
            remote,
            session,
            watcher,
            closed,
            token,
            node,
            screen,
            fd,
        } = grant;
        self.token = token;
        let stream = pipewire::Stream::new(fd, node)?;
        let picture = stream.picture()?;
        let pixels = Screen {
            width: picture.width,
            height: picture.height,
        };
        let gnome = std::env::var("XDG_CURRENT_DESKTOP")
            .unwrap_or_default()
            .split(':')
            .any(|s| s.eq_ignore_ascii_case("gnome"));
        let mut portal = Portal {
            remote,
            session,
            watcher,
            closed,
            stop: None,
            node,
            screen: screen.unwrap_or(pixels),
            pixels,
            output: wlroots::single_output(),
            stream,
            gnome,
            held: Vec::new(),
            runtime: self.runtime.clone(),
        };
        // A headless seat can need a first Shift tap. Do this on open, so a
        // text check never sends input. Missing layouts only prevent typing.
        wayland::prepare_keyboard(&mut portal)?;
        Ok(Box::new(portal))
    }
}

struct Grant {
    remote: RemoteDesktop,
    session: Arc<Session<RemoteDesktop>>,
    watcher: tokio::task::JoinHandle<()>,
    closed: mpsc::Receiver<()>,
    token: Option<String>,
    node: u32,
    screen: Option<Screen>,
    fd: std::os::fd::OwnedFd,
}

async fn connect(bus: &ashpd::zbus::Connection, token: Option<&str>) -> Result<Grant> {
    let remote = RemoteDesktop::with_connection(bus.clone())
        .await
        .map_err(portal_error)?;
    let cast = Screencast::with_connection(bus.clone())
        .await
        .map_err(portal_error)?;
    let session = Arc::new(
        remote
            .create_session(Default::default())
            .await
            .map_err(portal_error)?,
    );
    let (tx, closed) = mpsc::channel();
    let watch = session.clone();
    let (ready, subscribed) = tokio::sync::oneshot::channel();
    let watcher = tokio::spawn(async move {
        let mut signals = match watch.receive_closed().await {
            Ok(signals) => signals,
            Err(error) => {
                let _ = ready.send(Err(portal_error(error)));
                return;
            }
        };
        let _ = ready.send(Ok(()));
        if signals.next().await.is_some() {
            let _ = tx.send(());
        }
    });
    subscribed.await.map_err(wayland::unavailable)??;
    let devices = DeviceType::KEYBOARD | DeviceType::POINTER;
    let options = SelectDevicesOptions::default()
        .set_devices(devices)
        .set_persist_mode(PersistMode::Application)
        .set_restore_token(token);
    remote
        .select_devices(&session, options)
        .await
        .map_err(portal_error)?
        .response()
        .map_err(portal_error)?;
    let options = SelectSourcesOptions::default()
        .set_cursor_mode(CursorMode::EMBEDDED)
        .set_sources(SourceType::MONITOR);
    cast.select_sources(&session, options)
        .await
        .map_err(portal_error)?
        .response()
        .map_err(portal_error)?;
    let grant = remote
        .start(&session, None, Default::default())
        .await
        .map_err(portal_error)?
        .response()
        .map_err(portal_error)?;
    if !grant.devices().contains(devices) {
        return Err(Error::permission(
            "Turn on remote interaction when sharing the screen.",
        ));
    }
    let stream = grant
        .streams()
        .first()
        .ok_or_else(|| Error::permission("No screen was shared."))?;
    let screen = stream
        .size()
        .filter(|&(w, h)| w > 0 && h > 0)
        .map(|(w, h)| Screen {
            width: w as u32,
            height: h as u32,
        });
    let fd = cast
        .open_pipe_wire_remote(&session, Default::default())
        .await
        .map_err(portal_error)?;
    Ok(Grant {
        remote,
        session,
        watcher,
        closed,
        token: grant.restore_token().map(str::to_owned),
        node: stream.pipe_wire_node_id(),
        screen,
        fd,
    })
}

const RESIZED: &str = "The screen size changed. Start sharing again.";
const DISCONNECTED: &str = "The screen sharing connection was lost.";

fn stop_reason(closed: &mpsc::Receiver<()>, stream_stopped: bool) -> Option<Stop> {
    // When the person ends sharing the stream can disappear just before
    // the portal broadcasts Closed. A broken signal subscription isn't Closed.
    if stream_stopped {
        return Some(match closed.recv_timeout(Duration::from_millis(250)) {
            Ok(()) => Stop::User,
            Err(_) => Stop::System(DISCONNECTED),
        });
    }
    match closed.try_recv() {
        Ok(()) => Some(Stop::User),
        Err(mpsc::TryRecvError::Disconnected) => Some(Stop::System(DISCONNECTED)),
        Err(mpsc::TryRecvError::Empty) => None,
    }
}

fn state(down: bool) -> KeyState {
    if down {
        KeyState::Pressed
    } else {
        KeyState::Released
    }
}

impl Portal {
    fn send(
        &self,
        request: impl Future<Output = std::result::Result<(), ashpd::Error>>,
    ) -> Result<()> {
        self.runtime.block_on(async {
            tokio::time::timeout(Duration::from_secs(2), request)
                .await
                .map_err(|_| Error::unavailable("The desktop portal didn't answer."))?
                .map_err(portal_error)
        })
    }
}

impl wayland::Keyboard for Portal {
    fn held(&mut self) -> &mut Vec<u32> {
        &mut self.held
    }
    fn emit(&mut self, code: u32, down: bool) -> Result<()> {
        self.send(self.remote.notify_keyboard_keycode(
            &self.session,
            code as i32,
            state(down),
            Default::default(),
        ))
    }
}

impl Desktop for Portal {
    fn screen(&self) -> Screen {
        self.screen
    }
    fn stopped(&mut self) -> Option<Stop> {
        let stop = self.stop.or_else(|| {
            if self.stream.resized(self.pixels) {
                Some(Stop::System(RESIZED))
            } else {
                let stop = stop_reason(&self.closed, self.stream.stopped());
                if matches!(stop, Some(Stop::System(_)))
                    && let Some((id, old)) = self.output
                    && let Some((current, new)) = wlroots::single_output()
                    && current == id
                    && new != old
                {
                    return Some(Stop::System(RESIZED));
                }
                stop
            }
        });
        self.stop = stop;
        stop
    }
    fn capture(&mut self, _longest: u32) -> Result<Picture> {
        let picture = self.stream.picture()?;
        if (picture.width, picture.height) != (self.pixels.width, self.pixels.height) {
            self.stop = Some(Stop::System(RESIZED));
            return Err(Error::unavailable(RESIZED));
        }
        Ok(picture)
    }
    fn move_to(&mut self, x: f64, y: f64) -> Result<()> {
        // Mutter maps absolute coordinates as stream pixels but rejects them
        // past the logical bounds. Finish the excess in logical relative units.
        let axis = |p: f64, size: u32, pixels: u32| {
            if !self.gnome {
                return (p, 0.);
            }
            let scale = f64::from(pixels) / f64::from(size);
            let absolute = (p * scale).min(f64::from(size - 1));
            (absolute, p - absolute / scale)
        };
        let (x, dx) = axis(x, self.screen.width, self.pixels.width);
        let (y, dy) = axis(y, self.screen.height, self.pixels.height);
        self.send(self.remote.notify_pointer_motion_absolute(
            &self.session,
            self.node,
            x,
            y,
            Default::default(),
        ))?;
        if dx.abs() > 0.01 || dy.abs() > 0.01 {
            self.send(self.remote.notify_pointer_motion(
                &self.session,
                dx,
                dy,
                Default::default(),
            ))?;
        }
        Ok(())
    }
    fn button(&mut self, button: Button, down: bool) -> Result<()> {
        self.send(self.remote.notify_pointer_button(
            &self.session,
            wayland::button_code(button) as i32,
            state(down),
            Default::default(),
        ))
    }
    fn scroll(&mut self, right: i32, down: i32) -> Result<()> {
        for (axis, steps) in [(Axis::Horizontal, right), (Axis::Vertical, down)] {
            if steps != 0 {
                self.send(self.remote.notify_pointer_axis_discrete(
                    &self.session,
                    axis,
                    steps,
                    Default::default(),
                ))?;
            }
        }
        Ok(())
    }
    fn key(&mut self, key: Key, down: bool) -> Result<()> {
        if !down {
            return wayland::Keyboard::release_to(self, 0);
        }
        let layout = self.layout(false)?;
        wayland::Keyboard::key(self, &layout, key, true)
    }
    fn type_text(&mut self, text: &str, pace: &mut crate::motion::Typing) -> Result<()> {
        let layout = self.layout(true)?;
        wayland::Keyboard::type_text(self, &layout, text, |_, phase| {
            match phase {
                wayland::Phase::Pressed => pace.hold(),
                wayland::Phase::Released => pace.pause(),
            }
            Ok(())
        })
    }
}

impl Drop for Portal {
    fn drop(&mut self) {
        let _ = wayland::Keyboard::release_to(self, 0);
        self.watcher.abort();
        if self.stop != Some(Stop::User) && self.send(self.session.close()).is_err() {
            // Don't retain a connection with a possibly live share.
            crate::STOP.store(true, std::sync::atomic::Ordering::Release);
        }
    }
}

#[test]
fn a_late_closed_signal_counts_but_a_broken_subscription_does_not() {
    let (tx, rx) = mpsc::channel();
    assert_eq!(stop_reason(&rx, false), None);
    let sender = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(10));
        tx.send(()).unwrap();
    });
    assert_eq!(stop_reason(&rx, true), Some(Stop::User));
    sender.join().unwrap();
    assert_eq!(stop_reason(&rx, false), Some(Stop::System(DISCONNECTED)));
    let (_tx, rx) = mpsc::channel();
    assert_eq!(stop_reason(&rx, true), Some(Stop::System(DISCONNECTED)));
}
