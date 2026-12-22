use super::{Error, Picture, Result, Screen};
use std::ptr::null_mut;
use windows_sys::Win32::Graphics::Gdi::*;

fn failed(operation: &str) -> Error {
    Error::failed(format!(
        "Windows couldn't capture the screen ({operation})."
    ))
}

// The primary monitor starts at (0, 0), even when another monitor extends
// the virtual desktop to the left or above it. Use a screen DC so capture
// also works without a hardware DXGI adapter. Verify this on hosted Windows.
pub fn capture(screen: Screen) -> Result<Picture> {
    let (width, height) = (screen.width as i32, screen.height as i32);
    if width <= 0 || height <= 0 {
        return Err(Error::unavailable("Windows has no primary display."));
    }
    let mut pixels = vec![0u8; width as usize * height as usize * 4];
    // SAFETY: Each handle stays on this thread. Release the screen DC with
    // ReleaseDC, the memory DC with DeleteDC and the bitmap with DeleteObject.
    unsafe {
        let source = GetDC(null_mut());
        if source.is_null() {
            return Err(failed("GetDC"));
        }
        let memory = CreateCompatibleDC(source);
        if memory.is_null() {
            ReleaseDC(null_mut(), source);
            return Err(failed("CreateCompatibleDC"));
        }
        let bitmap = CreateCompatibleBitmap(source, width, height);
        if bitmap.is_null() {
            DeleteDC(memory);
            ReleaseDC(null_mut(), source);
            return Err(failed("CreateCompatibleBitmap"));
        }
        let previous = SelectObject(memory, bitmap);
        let copied = !previous.is_null()
            && BitBlt(
                memory,
                0,
                0,
                width,
                height,
                source,
                0,
                0,
                SRCCOPY | CAPTUREBLT,
            ) != 0;
        // GetDIBits requires a bitmap that isn't selected into any DC.
        if !previous.is_null() {
            SelectObject(memory, previous);
        }
        DeleteDC(memory);
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        // Top-down 32-bit BI_RGB has four bytes per pixel, no palette and
        // no row padding. The buffer above holds exactly height such rows.
        let read = copied
            && GetDIBits(
                source,
                bitmap,
                0,
                screen.height,
                pixels.as_mut_ptr().cast(),
                &mut info,
                DIB_RGB_COLORS,
            ) == height;
        DeleteObject(bitmap);
        ReleaseDC(null_mut(), source);
        if !read {
            return Err(failed(if copied { "GetDIBits" } else { "BitBlt" }));
        }
    }
    let mut rgb = vec![0; width as usize * height as usize * 3];
    for (src, dst) in pixels
        .as_chunks::<4>()
        .0
        .iter()
        .zip(rgb.as_chunks_mut::<3>().0)
    {
        *dst = [src[2], src[1], src[0]];
    }
    Ok(Picture {
        width: screen.width,
        height: screen.height,
        rgb,
    })
}
