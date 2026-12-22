//! SCStream also works on Ventura, where SCScreenshotManager isn't available.
//! Request a fresh frame, then stop. No background capture between screenshots.
use super::{Error, Picture, Result, Screen, Stop};
use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::{
    AnyThread, DefinedClass, define_class, msg_send, rc::Retained, runtime::ProtocolObject,
};
use objc2_core_foundation::{CFDictionary, CFNumber, CFString, CFType};
use objc2_core_graphics::{CGDisplayCopyDisplayMode, CGDisplayMode};
use objc2_core_media::CMSampleBuffer;
use objc2_core_video::*;
use objc2_foundation::{NSArray, NSError, NSObject, NSObjectProtocol};
use objc2_screen_capture_kit::*;
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(3);

// SCDisplay is an immutable description from ScreenCaptureKit's completion
// queue. Transfer a retained reference once to the session thread.
struct Display(Retained<SCDisplay>);
// SAFETY: No mutable state, concurrent access or main-thread-only APIs.
unsafe impl Send for Display {}

pub struct Capture {
    filter: Retained<SCContentFilter>,
    pixels: Screen,
    stop: Arc<OnceLock<Stop>>,
}

impl Capture {
    pub fn new(id: u32) -> Result<Self> {
        let (tx, rx) = mpsc::sync_channel(1);
        let found = RcBlock::new(
            move |content: *mut SCShareableContent, error: *mut NSError| {
                // SAFETY: ScreenCaptureKit lends the content for this callback.
                // Retain the selected display before returning.
                let result = unsafe {
                    content
                        .as_ref()
                        .and_then(|c| c.displays().iter().find(|d| d.displayID() == id))
                        .map(Display)
                        .ok_or_else(|| capture_error(error))
                };
                let _ = tx.try_send(result);
            },
        );
        // SAFETY: The escaping block owns its channel and display ID.
        unsafe {
            SCShareableContent::getShareableContentWithCompletionHandler(&found);
        }
        let display = rx
            .recv_timeout(TIMEOUT)
            .map_err(|_| Error::unavailable("macOS didn't list its displays."))??;
        let mode =
            CGDisplayCopyDisplayMode(id).ok_or_else(|| Error::unavailable("No display mode."))?;
        // Ask the compositor to downsample Retina pixels, preserving the
        // physical aspect ratio. CGEvent uses logical points instead.
        let pixels = Screen {
            width: CGDisplayMode::pixel_width(Some(&mode)) as u32,
            height: CGDisplayMode::pixel_height(Some(&mode)) as u32,
        };
        pixels.validate()?;
        // SAFETY: The display remains retained while the filter is created.
        unsafe {
            let filter = SCContentFilter::initWithDisplay_excludingWindows(
                SCContentFilter::alloc(),
                &display.0,
                &NSArray::new(),
            );
            Ok(Self {
                filter,
                pixels,
                stop: Arc::default(),
            })
        }
    }

    pub fn stopped(&self) -> Option<Stop> {
        self.stop.get().copied()
    }

    pub fn frame(&self, longest: u32) -> Result<Picture> {
        let size = self.pixels.scaled(longest)?;
        let (tx, rx) = mpsc::sync_channel(1);
        let callbacks = Callbacks {
            tx,
            longest: longest as usize,
            stop: self.stop.clone(),
        };
        let output = Output::alloc().set_ivars(callbacks.clone());
        // SAFETY: The superclass is NSObject. The output lives through stop,
        // and any callbacks outliving it own their channel handles.
        unsafe {
            let output: Retained<Output> = msg_send![super(output), init];
            let queue = DispatchQueue::new("dev.mzpk.novadeck.capture", None);
            let config = SCStreamConfiguration::new();
            config.setWidth(size.width as usize);
            config.setHeight(size.height as usize);
            config.setPixelFormat(kCVPixelFormatType_32BGRA);
            config.setShowsCursor(true);
            let stream = SCStream::initWithFilter_configuration_delegate(
                SCStream::alloc(),
                &self.filter,
                &config,
                Some(ProtocolObject::from_ref(&*output)),
            );
            stream
                .addStreamOutput_type_sampleHandlerQueue_error(
                    ProtocolObject::from_ref(&*output),
                    SCStreamOutputType::Screen,
                    Some(&queue),
                )
                .map_err(|e| Error::failed(e.to_string()))?;
            let started = RcBlock::new(move |error: *mut NSError| {
                if let Some(error) = error.as_ref() {
                    callbacks.failed(error);
                }
            });
            stream.startCaptureWithCompletionHandler(Some(&started));
            let result = rx.recv_timeout(TIMEOUT);
            stream.stopCaptureWithCompletionHandler(None);
            result.map_err(|_| Error::unavailable("macOS didn't deliver a screenshot."))?
        }
    }
}

unsafe fn capture_error(error: *mut NSError) -> Error {
    if !objc2_core_graphics::CGPreflightScreenCaptureAccess() {
        return super::recording_denied();
    }
    // SAFETY: ScreenCaptureKit lends its nullable NSError to the callback.
    match unsafe { error.as_ref() } {
        Some(e) => Error::unavailable(e.to_string()),
        None => Error::unavailable("macOS didn't list the primary display."),
    }
}

// The stream can stop just as the frame arrives. Preserve an explicit stop
// even if the bounded channel already holds the pixels. Only a new hold
// creates fresh state, so a late callback cannot stop a later session.
#[derive(Clone)]
struct Callbacks {
    tx: SyncSender<Result<Picture>>,
    longest: usize,
    stop: Arc<OnceLock<Stop>>,
}

impl Callbacks {
    fn failed(&self, error: &NSError) {
        // SAFETY: ScreenCaptureKit exports a constant error domain.
        if &*error.domain() == unsafe { SCStreamErrorDomain }
            && let Some(stop) = stream_stop(SCStreamErrorCode(error.code()))
        {
            let _ = self.stop.set(stop);
        }
        let _ = self.tx.try_send(Err(Error::unavailable(error.to_string())));
    }
}

fn stream_stop(code: SCStreamErrorCode) -> Option<Stop> {
    match code {
        SCStreamErrorCode::UserStopped | SCStreamErrorCode::UserDeclined => Some(Stop::User),
        SCStreamErrorCode::SystemStoppedStream => {
            Some(Stop::System("macOS stopped screen sharing."))
        }
        _ => None,
    }
}

#[test]
fn separates_user_stops_from_system_stops_and_frame_errors() {
    assert_eq!(
        stream_stop(SCStreamErrorCode::UserStopped),
        Some(Stop::User)
    );
    assert_eq!(
        stream_stop(SCStreamErrorCode::UserDeclined),
        Some(Stop::User)
    );
    assert!(matches!(
        stream_stop(SCStreamErrorCode::SystemStoppedStream),
        Some(Stop::System(_))
    ));
    assert_eq!(stream_stop(SCStreamErrorCode::InvalidParameter), None);
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements. Both callbacks
    // share only a thread-safe sender and stop flag. Samples stay borrowed.
    #[unsafe(super = NSObject)]
    #[name = "NovadeckScreenOutput"]
    #[ivars = Callbacks]
    struct Output;
    unsafe impl NSObjectProtocol for Output {}
    unsafe impl SCStreamDelegate for Output {
        #[unsafe(method(stream:didStopWithError:))]
        fn stopped(&self, _stream: &SCStream, error: &NSError) {
            self.ivars().failed(error);
        }
    }
    unsafe impl SCStreamOutput for Output {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        fn receive(&self, _stream: &SCStream, sample: &CMSampleBuffer, kind: SCStreamOutputType) {
            if kind == SCStreamOutputType::Screen
                && let Some(result) = frame(sample, self.ivars().longest)
            {
                let _ = self.ivars().tx.try_send(result);
            }
        }
    }
);

fn frame(sample: &CMSampleBuffer, longest: usize) -> Option<Result<Picture>> {
    // SAFETY: All CF objects are borrowed from the live callback or retained.
    // Core Media supplies an array of sample dictionaries. Skip idle and
    // incomplete frames, which carry no usable image.
    unsafe {
        if !sample.is_valid() || !sample.data_is_ready() {
            return None;
        }
        let entries = sample.sample_attachments_array(false)?;
        let info = entries
            .cast_unchecked::<CFDictionary<CFString, CFType>>()
            .get(0)?;
        let status = info
            .get(SCStreamFrameInfoStatus.as_ref())?
            .downcast::<CFNumber>()
            .ok()?
            .as_isize()?;
        if status != SCFrameStatus::Complete.0 {
            return None;
        }
        let image = sample.image_buffer()?;
        Some(copy_pixels(&image, longest))
    }
}

fn copy_pixels(image: &CVPixelBuffer, longest: usize) -> Result<Picture> {
    let width = CVPixelBufferGetWidth(image);
    let height = CVPixelBufferGetHeight(image);
    let stride = CVPixelBufferGetBytesPerRow(image);
    let flags = CVPixelBufferLockFlags::ReadOnly;
    if CVPixelBufferGetPixelFormatType(image) != kCVPixelFormatType_32BGRA
        || !(1..=longest).contains(&width)
        || !(1..=longest).contains(&height)
        || stride < width * 4
    {
        return Err(Error::failed("Unexpected screenshot format."));
    }
    // SAFETY: Only read a locked, non-planar BGRA buffer, within the row
    // stride and allocation reported by Core Video. No reference escapes.
    unsafe {
        if CVPixelBufferLockBaseAddress(image, flags) != 0 {
            return Err(Error::failed("Can't read the screenshot."));
        }
        let base = CVPixelBufferGetBaseAddress(image);
        let size = CVPixelBufferGetDataSize(image);
        let picture = if base.is_null() || size > isize::MAX as usize || size / stride < height {
            Err(Error::failed("Incomplete screenshot."))
        } else {
            let pixels = std::slice::from_raw_parts(base.cast::<u8>(), stride * height);
            Ok(Picture {
                width: width as u32,
                height: height as u32,
                rgb: rgb(pixels, width, stride),
            })
        };
        CVPixelBufferUnlockBaseAddress(image, flags);
        picture
    }
}

fn rgb(pixels: &[u8], width: usize, stride: usize) -> Vec<u8> {
    let mut result = Vec::with_capacity(pixels.len() / stride * width * 3);
    for row in pixels.chunks_exact(stride) {
        for pixel in row[..width * 4].as_chunks::<4>().0 {
            result.extend_from_slice(&[pixel[2], pixel[1], pixel[0]]);
        }
    }
    result
}

#[test]
fn bgra_skips_alpha_and_row_padding() {
    assert_eq!(
        rgb(&[3, 2, 1, 255, 88, 88, 6, 5, 4, 255, 77, 77], 1, 6),
        [1, 2, 3, 4, 5, 6]
    );
}
