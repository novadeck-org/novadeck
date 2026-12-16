use crate::platform::{Error, Result};
use serde::Serialize;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct Screen {
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, PartialEq)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub rgb: Vec<u8>,
}

pub const DEFAULT_LONGEST: u32 = 1536;

impl Screen {
    pub fn validate(self) -> Result<()> {
        if self.width == 0 || self.height == 0 {
            return Err(Error::unavailable("The display has no size."));
        }
        Ok(())
    }

    pub fn scaled(self, longest: u32) -> Result<Self> {
        self.validate()?;
        let scale = f64::from(longest) / f64::from(self.width.max(self.height).max(longest));
        let scaled = |n| ((f64::from(n) * scale).round() as u32).max(1);
        Ok(Self {
            width: scaled(self.width),
            height: scaled(self.height),
        })
    }

    pub fn point(self, x: u32, y: u32, screen: Self) -> Result<(f64, f64)> {
        if x >= self.width || y >= self.height {
            return Err(Error::invalid("Position outside the screenshot."));
        }
        let map = |p, from, to| {
            ((f64::from(p) + 0.5) * f64::from(to) / f64::from(from) - 0.5)
                .clamp(0., f64::from(to) - 1.)
        };
        Ok((
            map(x, self.width, screen.width),
            map(y, self.height, screen.height),
        ))
    }
}

impl Picture {
    pub fn changed(&self, other: &Self) -> bool {
        if self.width != other.width
            || self.height != other.height
            || self.rgb.len() != other.rgb.len()
        {
            return true;
        }
        if self.rgb == other.rgb {
            return false;
        }
        // Ignore a blinking caret or minor colour noise.
        self.rgb
            .as_chunks::<3>()
            .0
            .iter()
            .zip(other.rgb.as_chunks::<3>().0.iter())
            .filter(|(a, b)| a.iter().zip(*b).any(|(a, b)| a.abs_diff(*b) > 8))
            .nth(300)
            .is_some()
    }

    pub fn encode(self, longest: u32) -> Result<(Screen, &'static str, Vec<u8>)> {
        let size = Screen {
            width: self.width,
            height: self.height,
        };
        let scaled = size.scaled(longest)?;
        let source = image::RgbImage::from_raw(size.width, size.height, self.rgb)
            .ok_or_else(|| Error::failed("Incomplete screenshot."))?;
        let pixels = if scaled == size {
            source
        } else {
            image::imageops::resize(
                &source,
                scaled.width,
                scaled.height,
                image::imageops::FilterType::Triangle,
            )
        };
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, scaled.width, scaled.height);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_compression(png::Compression::Fast);
        let encode_error = |e: png::EncodingError| Error::failed(e.to_string());
        encoder
            .write_header()
            .map_err(encode_error)?
            .write_image_data(&pixels)
            .map_err(encode_error)?;
        // The reply carries base64, which costs four bytes for every three
        // encoded bytes. Keep text sharp on ordinary screens, but avoid
        // sending a multi-megabyte PNG of a photo to the model provider.
        if bytes.len().div_ceil(3) * 4 <= 3_500_000 {
            return Ok((scaled, "image/png", bytes));
        }
        bytes.clear();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 85)
            .encode_image(&pixels)
            .map_err(|e| Error::failed(e.to_string()))?;
        Ok((scaled, "image/jpeg", bytes))
    }
}

#[test]
fn scales_and_maps_pixel_centres_at_each_screenshot_limit() {
    let native = Screen {
        width: 1920,
        height: 1080,
    };
    for (longest, height, centre) in [(1024, 576, 4.1875), (1280, 720, 3.25), (1536, 864, 2.625)] {
        let picture = native.scaled(longest).unwrap();
        assert_eq!(
            picture,
            Screen {
                width: longest,
                height
            }
        );
        assert_eq!(picture.point(2, 2, native).unwrap(), (centre, centre));
        assert!(picture.point(longest, 0, native).is_err());
        assert!(picture.point(0, height, native).is_err());
    }
    let small = Screen {
        width: 480,
        height: 640,
    };
    assert_eq!(small.scaled(1024).unwrap(), small);
}

#[test]
fn sends_a_large_noisy_screen_as_jpeg_at_the_same_resolution() {
    let mut state = 0x5ba3_c9c1u32;
    let rgb = (0..1024 * 1024 * 3)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state as u8
        })
        .collect();
    let picture = Picture {
        width: 1024,
        height: 1024,
        rgb,
    };
    let (screen, mime, bytes) = picture.encode(DEFAULT_LONGEST).unwrap();
    assert_eq!(mime, "image/jpeg");
    assert!(bytes.len().div_ceil(3) * 4 < 3_500_000);
    assert!(bytes.starts_with(&[0xff, 0xd8, 0xff]));
    let decoded = image::load_from_memory(&bytes).unwrap();
    assert_eq!(
        (decoded.width(), decoded.height()),
        (screen.width, screen.height)
    );
}
