//! One RemoteDesktop session, one monitor, and its restricted PipeWire fd.
//! The caller owns persistence. Never put the restore token in logs or files.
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
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::runtime::{Builder, Runtime};

struct Portal {
    remote: RemoteDesktop,
    session: Arc<Session<RemoteDesktop>>,
    closed: Arc<AtomicBool>,
    token: Option<String>,
    node: u32,
    screen: Screen,
    stream: pipewire::Stream,
    gnome: bool,
    pixels: Screen,
    held: Vec<u32>,
    runtime: Runtime,
}

fn portal_error(e: ashpd::Error) -> Error {
    match e {
        ashpd::Error::Response(_) => {
            Error::permission("The desktop didn't grant screen sharing and remote control.")
        }
        _ => Error::unavailable(format!("Couldn't use the desktop portal. {e}")),
    }
}

pub fn open(token: Option<&str>) -> Result<Box<dyn Desktop>> {
    let runtime = Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .map_err(wayland::unavailable)?;
    let granted = runtime.block_on(async {
        let connect = connect(token);
        tokio::pin!(connect);
        loop {
            if crate::stopping() {
                return Err(Error::unavailable("Desktop control stopped."));
            }
            if let Ok(result) = tokio::time::timeout(Duration::from_millis(100), &mut connect).await
            {
                break result;
            }
        }
    })?;
    let (remote, session, closed, token, node, screen, fd) = granted;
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
    Ok(Box::new(Portal {
        remote,
        session,
        closed,
        token,
        node,
        screen: screen.unwrap_or(pixels),
        pixels,
        stream,
        gnome,
        held: Vec::new(),
        runtime,
    }))
}

async fn connect(
    token: Option<&str>,
) -> Result<(
    RemoteDesktop,
    Arc<Session<RemoteDesktop>>,
    Arc<AtomicBool>,
    Option<String>,
    u32,
    Option<Screen>,
    std::os::fd::OwnedFd,
)> {
    let remote = RemoteDesktop::new().await.map_err(portal_error)?;
    let cast = Screencast::new().await.map_err(portal_error)?;
    let session = Arc::new(
        remote
            .create_session(Default::default())
            .await
            .map_err(portal_error)?,
    );
    let closed = Arc::new(AtomicBool::new(false));
    let watch = session.clone();
    let flag = closed.clone();
    tokio::spawn(async move {
        if let Ok(mut signals) = watch.receive_closed().await {
            signals.next().await;
        }
        flag.store(true, Ordering::Release);
    });
    let devices = DeviceType::KEYBOARD | DeviceType::POINTER;
    let options = SelectDevicesOptions::default()
        .set_devices(devices)
        .set_persist_mode(PersistMode::ExplicitlyRevoked)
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
    Ok((
        remote,
        session,
        closed,
        grant.restore_token().map(str::to_owned),
        stream.pipe_wire_node_id(),
        screen,
        fd,
    ))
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
    fn restore_token(&self) -> Option<&str> {
        self.token.as_deref()
    }
    fn stopped(&self) -> bool {
        self.closed.load(Ordering::Acquire) || self.stream.stopped()
    }
    fn capture(&mut self) -> Result<Picture> {
        let picture = self.stream.picture()?;
        if (picture.width, picture.height) != (self.pixels.width, self.pixels.height) {
            return Err(Error::unavailable(
                "The screen size changed. Start sharing again.",
            ));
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
    fn type_text(&mut self, text: &str) -> Result<()> {
        let layout = self.layout(true)?;
        wayland::Keyboard::type_text(self, &layout, text)
    }
}

impl Drop for Portal {
    fn drop(&mut self) {
        let _ = wayland::Keyboard::release_to(self, 0);
        let _ = self.send(self.session.close());
    }
}
