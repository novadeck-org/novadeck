use crate::platform::{Picture, Screen};

const RGBX: u32 = 7;
const BGRX: u32 = 8;
const RGBA: u32 = 11;
const BGRA: u32 = 12;
const RGB: u32 = 15;
const BGR: u32 = 16;
const VIDEO_FORMAT: u32 = 0x20001;
const VIDEO_SIZE: u32 = 0x20003;

// Native-endian SPA pod. The object and each property are 8-byte aligned.
// EnumFormat requests packed video without a DMA modifier so it can be mapped.
#[repr(align(8))]
pub struct Pod(pub [u32; 32]);
#[rustfmt::skip]
pub static RAW_VIDEO:Pod=Pod([
    120,15,0x40003,3, // Object(Format, EnumFormat)
    1,0,4,3,2,0,      // mediaType = video
    2,0,4,3,1,0,      // mediaSubtype = raw
    VIDEO_FORMAT,0,44,19,3,0,4,3, // Choice(Enum, Id)
    BGRX,BGRX,RGBX,BGRA,RGBA,BGR,RGB,0,
]);

#[derive(Clone, Copy)]
pub struct Format {
    width: u32,
    height: u32,
    kind: u32,
}

impl Format {
    pub fn size(self) -> Screen {
        Screen {
            width: self.width,
            height: self.height,
        }
    }

    pub fn parse(pod: &[u32]) -> Option<Self> {
        let [_, 15, 0x40003, _, fields @ ..] = pod else {
            return None;
        };
        let mut props = fields;
        let (mut width, mut height, mut kind) = (0, 0, 0);
        while let [name, _, bytes, ty, values @ ..] = props {
            let next = values.get(((*bytes as usize).div_ceil(8) * 2)..)?;
            // A negotiated property can still be a Choice(None) with its
            // selected value first and the remaining alternatives after it.
            let (ty, bytes, values) = match (*ty, values) {
                (19, [0, _, size, item, rest @ ..]) => (*item, *size, rest),
                _ => (*ty, *bytes, values),
            };
            match (*name, ty, bytes) {
                (VIDEO_FORMAT, 3, 4) => kind = *values.first()?,
                (VIDEO_SIZE, 10, 8) => {
                    width = *values.first()?;
                    height = *values.get(1)?;
                }
                _ => (),
            }
            props = next;
        }
        (width > 0 && height > 0 && matches!(kind, BGRX | BGRA | BGR | RGBX | RGBA | RGB))
            .then_some(Self {
                width,
                height,
                kind,
            })
    }

    pub fn picture(self, bytes: &[u8], stride: usize) -> Option<Picture> {
        let Self {
            width,
            height,
            kind,
        } = self;
        let pixel = if matches!(kind, BGR | RGB) { 3 } else { 4 };
        let row = width as usize * pixel;
        if stride < row
            || (height as usize - 1)
                .checked_mul(stride)?
                .checked_add(row)?
                > bytes.len()
        {
            return None;
        }
        let blue_first = matches!(kind, BGR | BGRX | BGRA);
        let mut rgb = Vec::with_capacity(width as usize * height as usize * 3);
        for line in bytes.chunks(stride).take(height as usize) {
            for p in line[..row].chunks_exact(pixel) {
                if blue_first {
                    rgb.extend_from_slice(&[p[2], p[1], p[0]]);
                } else {
                    rgb.extend_from_slice(&p[..3]);
                }
            }
        }
        Some(Picture { width, height, rgb })
    }
}

#[test]
fn reads_padded_bgr_rows_but_rejects_truncated_planes() {
    let format = Format::parse(&[
        56,
        15,
        0x40003,
        4,
        VIDEO_SIZE,
        0,
        8,
        10,
        1,
        2,
        VIDEO_FORMAT,
        0,
        4,
        3,
        BGRX,
        0,
    ])
    .unwrap();
    let data = [1, 2, 3, 0, 0, 0, 0, 0, 4, 5, 6, 0];
    assert_eq!(format.picture(&data, 8).unwrap().rgb, [3, 2, 1, 6, 5, 4]);
    assert!(format.picture(&data[..11], 8).is_none());
}

#[test]
fn unwraps_fixed_choices_in_a_negotiated_format() {
    let format = Format::parse(&[
        88,
        15,
        0x40003,
        4,
        VIDEO_FORMAT,
        0,
        20,
        19,
        0,
        0,
        4,
        3,
        BGRX,
        0,
        VIDEO_SIZE,
        0,
        24,
        19,
        0,
        0,
        8,
        10,
        1280,
        800,
    ])
    .unwrap();
    assert_eq!(
        (format.width, format.height, format.kind),
        (1280, 800, BGRX)
    );
}
