use super::{Display, Error, Picture, Result, State, Wlroots, memory_file, unavailable};
use std::{
    os::{
        fd::{AsFd, AsRawFd},
        unix::fs::FileExt,
    },
    time::{Duration, Instant},
};
use wayland_client::{
    Connection, Dispatch, QueueHandle, WEnum, delegate_noop,
    protocol::{wl_buffer::WlBuffer, wl_shm::Format, wl_shm_pool::WlShmPool},
};
use wayland_protocols_wlr::screencopy::v1::client::zwlr_screencopy_frame_v1::{
    Event, Flags, ZwlrScreencopyFrameV1,
};

delegate_noop!(State: ignore WlBuffer);
delegate_noop!(State: ignore WlShmPool);

#[derive(Default)]
pub(super) struct Frame {
    spec: Option<Spec>,
    inverted: bool,
    ready: bool,
    failed: bool,
}

#[derive(Clone, Copy)]
struct Spec {
    format: Format,
    width: u32,
    height: u32,
    stride: u32,
}

impl Dispatch<ZwlrScreencopyFrameV1, ()> for State {
    fn event(
        this: &mut Self,
        _: &ZwlrScreencopyFrameV1,
        event: Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            Event::Buffer {
                format: WEnum::Value(format),
                width,
                height,
                stride,
            } => {
                this.frame.spec = Some(Spec {
                    format,
                    width,
                    height,
                    stride,
                })
            }
            Event::Flags {
                flags: WEnum::Value(flags),
            } => this.frame.inverted = flags.contains(Flags::YInvert),
            Event::Ready { .. } => this.frame.ready = true,
            Event::Failed => this.frame.failed = true,
            _ => (),
        }
    }
}

impl Wlroots {
    pub(super) fn screenshot(&mut self) -> Result<Picture> {
        self.state.frame = Frame::default();
        let frame = self
            .capture
            .capture_output(0, &self.output, &self.queue.handle(), ());
        let result = self.copy_frame(&frame);
        frame.destroy();
        result
    }

    fn copy_frame(&mut self, frame: &ZwlrScreencopyFrameV1) -> Result<Picture> {
        self.sync()?;
        let spec = self
            .state
            .frame
            .spec
            .ok_or_else(|| Error::failed("Wayland offered no usable screen buffer."))?;
        if (spec.width, spec.height) != (self.state.display.width, self.state.display.height) {
            return Err(Error::invalid("The screen changed. Take a new screenshot."));
        }
        let len = spec.size()?;
        let file = memory_file()?;
        file.set_len(len as u64).map_err(unavailable)?;
        let q = self.queue.handle();
        let pool = self.shm.create_pool(file.as_fd(), len as i32, &q, ());
        let buffer = pool.create_buffer(
            0,
            spec.width as i32,
            spec.height as i32,
            spec.stride as i32,
            spec.format,
            &q,
            (),
        );
        pool.destroy();
        frame.copy(&buffer);
        let copied = self.wait_for_frame();
        buffer.destroy();
        copied?;
        let mut bytes = vec![0; len];
        file.read_exact_at(&mut bytes, 0).map_err(unavailable)?;
        spec.decode(
            &bytes,
            self.state.frame.inverted,
            self.state.display.transform,
        )
    }

    // A sleeping output need not produce another frame. Bound the wait
    // even then, and let SIGTERM interrupt it.
    fn wait_for_frame(&mut self) -> Result<()> {
        self.queue.flush().map_err(unavailable)?;
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            self.queue
                .dispatch_pending(&mut self.state)
                .map_err(unavailable)?;
            if self.state.gone || self.state.frame.failed {
                return Err(Error::failed("Wayland couldn't capture this output."));
            }
            if self.state.frame.ready {
                return Ok(());
            }
            if crate::stopping() {
                return Err(Error::unavailable("Desktop control stopped."));
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(Error::unavailable("Wayland didn't send a frame."));
            }
            let Some(reader) = self.queue.prepare_read() else {
                continue;
            };
            let mut fd = libc::pollfd {
                fd: reader.connection_fd().as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: reader keeps this socket alive. poll writes one pollfd.
            let count = unsafe { libc::poll(&mut fd, 1, remaining.as_millis() as i32) };
            if count < 0 {
                return Err(unavailable(std::io::Error::last_os_error()));
            }
            if count > 0 {
                reader.read().map_err(unavailable)?;
            }
        }
    }
}

impl Spec {
    fn size(self) -> Result<usize> {
        let size = u64::from(self.height) * u64::from(self.stride);
        if self.width == 0
            || size == 0
            || u64::from(self.stride) < u64::from(self.width) * 4
            || size > 512 * 1024 * 1024
        {
            return Err(Error::failed(
                "Wayland returned an invalid screen buffer size.",
            ));
        }
        Ok(size as usize)
    }

    fn decode(self, bytes: &[u8], inverted: bool, transform: u32) -> Result<Picture> {
        let shifts = match self.format {
            Format::Xrgb8888 | Format::Argb8888 => [16, 8, 0],
            Format::Xbgr8888 | Format::Abgr8888 => [0, 8, 16],
            // Keep each 10-bit channel's most significant eight bits.
            Format::Xrgb2101010 | Format::Argb2101010 => [22, 12, 2],
            Format::Xbgr2101010 | Format::Abgr2101010 => [2, 12, 22],
            other => {
                return Err(Error::unsupported(format!(
                    "Wayland's {other:?} screen format isn't supported."
                )));
            }
        };
        let color = |pixel| {
            let value = u32::from_le_bytes(pixel);
            shifts.map(|shift| (value >> shift) as u8)
        };
        let display = Display {
            width: self.width,
            height: self.height,
            transform,
            ..Default::default()
        };
        let screen = display.screen();
        let stride = self.stride as usize;
        let mut rgb = vec![0; screen.width as usize * screen.height as usize * 3];
        let row = |y: u32| if inverted { self.height - 1 - y } else { y };
        for (y, line) in rgb.chunks_exact_mut(screen.width as usize * 3).enumerate() {
            if transform == 0 {
                let start = row(y as u32) as usize * stride;
                let pixels = bytes[start..start + screen.width as usize * 4]
                    .as_chunks::<4>()
                    .0;
                for (p, dst) in pixels.iter().zip(line.as_chunks_mut::<3>().0) {
                    *dst = color(*p);
                }
            } else {
                for (x, dst) in line.as_chunks_mut::<3>().0.iter_mut().enumerate() {
                    let (sx, sy) = display.buffer_point(x as u32, y as u32);
                    let offset = row(sy) as usize * stride + sx as usize * 4;
                    *dst = color(bytes[offset..offset + 4].try_into().unwrap());
                }
            }
        }
        Ok(Picture {
            width: screen.width,
            height: screen.height,
            rgb,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SPEC: Spec = Spec {
        format: Format::Xrgb8888,
        width: 2,
        height: 2,
        stride: 12,
    };

    #[test]
    fn reverses_inverted_rows_without_reading_padding_or_alpha() {
        let bytes = [
            1, 2, 3, 4, 5, 6, 7, 8, 99, 99, 99, 99, 9, 10, 11, 12, 13, 14, 15, 16, 99, 99, 99, 99,
        ];
        let image = SPEC.decode(&bytes, true, 0).unwrap();
        assert_eq!(image.rgb, [11, 10, 9, 15, 14, 13, 3, 2, 1, 7, 6, 5]);
    }

    #[test]
    fn converts_ten_bit_rgb_and_bgr() {
        let bytes = (0x3ffu32 << 20 | 0x200 << 10 | 4).to_le_bytes();
        for (format, rgb) in [
            (Format::Xrgb2101010, [255, 128, 1]),
            (Format::Abgr2101010, [1, 128, 255]),
        ] {
            let spec = Spec {
                format,
                width: 1,
                height: 1,
                stride: 4,
            };
            assert_eq!(spec.decode(&bytes, false, 0).unwrap().rgb, rgb);
        }
    }

    #[test]
    fn refuses_oversized_or_truncated_rows_before_allocating() {
        assert!(Spec { stride: 7, ..SPEC }.size().is_err());
        assert!(
            Spec {
                height: u32::MAX,
                ..SPEC
            }
            .size()
            .is_err()
        );
        assert!(Spec { width: 0, ..SPEC }.size().is_err());
    }

    #[test]
    fn maps_upright_pixels_and_clicks_to_the_same_rotated_buffer() {
        let spec = Spec {
            format: Format::Xbgr8888,
            width: 3,
            height: 2,
            stride: 12,
        };
        let pixels: Vec<u8> = (1..=6).flat_map(|x| [x, 0, 0, 0]).collect();
        for (transform, expected) in [
            (0, [1, 2, 3, 4, 5, 6]),
            (1, [4, 1, 5, 2, 6, 3]),
            (2, [6, 5, 4, 3, 2, 1]),
            (3, [3, 6, 2, 5, 1, 4]),
            (4, [3, 2, 1, 6, 5, 4]),
            (5, [6, 3, 5, 2, 4, 1]),
            (6, [4, 5, 6, 1, 2, 3]),
            (7, [1, 4, 2, 5, 3, 6]),
        ] {
            let image = spec.decode(&pixels, false, transform).unwrap();
            assert_eq!(
                image.rgb.iter().step_by(3).copied().collect::<Vec<_>>(),
                expected
            );
            assert_eq!(image.width, if transform % 2 == 1 { 2 } else { 3 });
        }
    }
}
