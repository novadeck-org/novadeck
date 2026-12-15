use crate::platform::{Error, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct Screen {
    pub width: u32,
    pub height: u32,
}

#[derive(PartialEq)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub rgb: Vec<u8>,
}

impl Screen {
    pub fn scaled(self) -> Result<Self> {
        if self.width == 0 || self.height == 0 {
            return Err(Error::unavailable("The display has no size."));
        }
        let scale = 1536.0 / f64::from(self.width.max(self.height).max(1536));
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
    pub fn png(self) -> Result<(Screen, String)> {
        let size = Screen {
            width: self.width,
            height: self.height,
        };
        let scaled = size.scaled()?;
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
        Ok((scaled, STANDARD.encode(bytes)))
    }
}
