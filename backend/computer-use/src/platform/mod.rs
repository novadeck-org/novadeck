#[cfg(target_os = "macos")]
pub(crate) mod macos;
#[cfg(target_os = "linux")]
mod wayland;
#[cfg(target_os = "linux")]
mod wayland_portal;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
mod wlroots;
#[cfg(target_os = "linux")]
mod x11;

pub use crate::keys::Key;
pub use crate::picture::{Picture, Screen};
use serde::Deserialize;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    Left,
    Middle,
    Right,
}

#[derive(Debug)]
pub struct Error {
    pub code: &'static str,
    pub message: String,
    pub input_ms: Option<f64>,
}

macro_rules! errors {
    ($($name:ident),*) => {
        impl Error {
            $(pub fn $name(message: impl Into<String>) -> Self {
                Self { code: stringify!($name), message: message.into(), input_ms: None }
            })*
        }
    };
}

errors!(invalid, unavailable, unsupported, failed, permission);

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Stop {
    User,
    System(&'static str),
}

/// The main thread owns the desktop. Coordinates are in the units of screen().
pub trait Desktop {
    fn screen(&self) -> Screen;
    /// Platforms that can downsample at capture time use the requested limit.
    fn capture(&mut self, longest: u32) -> Result<Picture>;
    /// Current position relative to the shared monitor, when the platform exposes it.
    fn pointer(&self) -> Option<(f64, f64)> {
        None
    }
    fn move_to(&mut self, x: f64, y: f64) -> Result<()>;
    fn button(&mut self, button: Button, down: bool) -> Result<()>;
    fn scroll(&mut self, right: i32, down: i32) -> Result<()>;
    fn key(&mut self, key: Key, down: bool) -> Result<()>;
    /// Validate the entire text first. For each character call pace.hold()
    /// after key-down and pace.pause() after releasing all keys. Release
    /// pressed keys on error or stop too.
    fn type_text(&mut self, text: &str, pace: &mut crate::motion::Typing) -> Result<()>;
    fn stopped(&mut self) -> Option<Stop> {
        None
    }
}

pub type Opened = (&'static str, Box<dyn Desktop>);

#[derive(Default)]
pub struct Helper {
    #[cfg(target_os = "linux")]
    portal: Option<wayland_portal::Client>,
}

impl Helper {
    pub fn open(&mut self) -> Result<Opened> {
        #[cfg(target_os = "macos")]
        return Ok(("macos", macos::open()?));
        #[cfg(target_os = "windows")]
        return Ok(("windows", windows::open()?));
        #[cfg(target_os = "linux")]
        {
            if std::env::var_os("WAYLAND_DISPLAY").is_some()
                || std::env::var("XDG_SESSION_TYPE").as_deref() == Ok("wayland")
            {
                match wlroots::open() {
                    Ok(desktop) => return Ok(("wlroots", desktop)),
                    Err(error) if error.code == "unsupported" => (),
                    Err(error) => return Err(error),
                }
                // Discard the connection on a failed open, including a partial grant.
                let mut client = match self.portal.take() {
                    Some(client) => client,
                    None => wayland_portal::Client::new()?,
                };
                let desktop = client.open()?;
                self.portal = Some(client);
                return Ok(("wayland-portal", desktop));
            }
            Ok(("x11", x11::open()?))
        }
    }
}
