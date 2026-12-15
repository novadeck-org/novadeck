//! Background Wayland clients receive a keymap but no modifiers or active
//! group. Read the desktop's current source for each action. If that fails,
//! use only strokes that mean the same thing in all possible groups.
use super::{Layout, Portal, Result};
use crate::platform::wayland::Group;
use ashpd::{desktop::settings::Settings, zbus};
use std::{path::Path, time::Duration};

impl Portal {
    pub(super) fn layout(&mut self, text: bool) -> Result<Layout> {
        let active = self.runtime.block_on(async {
            tokio::time::timeout(Duration::from_millis(500), active_group(self.gnome))
                .await
                .ok()
                .flatten()
        });
        // Chords name a base key, with explicit modifiers. Text needs to
        // account for Caps Lock when choosing whether to press Shift.
        Layout::portal(
            self,
            active,
            text && caps_lock(Path::new("/sys/class/leds")),
        )
    }
}

async fn active_group(gnome: bool) -> Option<Group> {
    if gnome {
        let settings = Settings::new().await.ok()?;
        let mut all = settings
            .read_all(&["org.gnome.desktop.input-sources"])
            .await
            .ok()?;
        let values = all.get_mut("org.gnome.desktop.input-sources")?;
        type Sources = Vec<(String, String)>;
        let sources = Sources::try_from(values.remove("sources")?).ok()?;
        let recent = Sources::try_from(values.remove("mru-sources")?).ok()?;
        source(&sources, &recent).map(Group::Source)
    } else {
        let bus = zbus::Connection::session().await.ok()?;
        let reply = bus
            .call_method(
                Some("org.kde.keyboard"),
                "/Layouts",
                Some("org.kde.KeyboardLayouts"),
                "getLayout",
                &(),
            )
            .await
            .ok()?;
        Some(Group::Index(reply.body().deserialize().ok()?))
    }
}

// A keyboard without a readable indicator can't be distinguished from an
// unlit one. Don't toggle the person's Caps Lock to try to find out.
fn caps_lock(leds: &Path) -> bool {
    std::fs::read_dir(leds)
        .into_iter()
        .flatten()
        .flatten()
        .any(|entry| {
            entry
                .file_name()
                .as_encoded_bytes()
                .ends_with(b"::capslock")
                && std::fs::read_to_string(entry.path().join("brightness"))
                    .ok()
                    .and_then(|b| b.trim().parse::<u32>().ok())
                    .is_some_and(|b| b > 0)
        })
}

#[test]
fn any_lit_caps_lock_indicator_counts() {
    let dir = std::env::temp_dir().join(format!("novadeck-keyboard-{}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    assert!(!caps_lock(&dir));
    for (name, value) in [
        ("input1::numlock", "1"),
        ("input2::capslock", "0"),
        ("input3::capslock", "1"),
    ] {
        let led = dir.join(name);
        std::fs::create_dir(&led).unwrap();
        std::fs::write(led.join("brightness"), value).unwrap();
        assert_eq!(caps_lock(&dir), name == "input3::capslock");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

// GNOME Shell's _updateMruSources discards removed entries and uses the
// configured order when fewer than two recent sources remain on startup.
fn source(sources: &[(String, String)], recent: &[(String, String)]) -> Option<String> {
    let mut valid = recent.iter().filter(|s| sources.contains(s));
    let first = match (valid.next(), valid.next()) {
        (Some(source), Some(_)) => source,
        _ => sources.first()?,
    };
    (first.0 == "xkb").then(|| first.1.clone())
}

#[test]
fn matches_gnome_startup_with_empty_and_stale_recent_sources() {
    let xkb = |s: &str| ("xkb".into(), s.to_owned());
    let configured = [xkb("us"), xkb("de")];
    assert_eq!(source(&configured, &[]).as_deref(), Some("us"));
    assert_eq!(
        source(&configured, &[xkb("pl"), xkb("de")]).as_deref(),
        Some("us")
    );
    assert_eq!(
        source(&configured, &[xkb("pl"), xkb("de"), xkb("us")]).as_deref(),
        Some("de")
    );
}
