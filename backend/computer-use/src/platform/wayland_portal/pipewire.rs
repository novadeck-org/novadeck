//! One stream on the portal's restricted PipeWire connection. Only the PipeWire
//! thread touches the mapped buffers. It publishes the latest complete frame
//! because the compositor can stop sending frames while the screen is still.
mod ffi;
mod format;

use super::super::{Error, Picture, Result, Screen};
use ffi::*;
use format::Format;
use std::{
    ffi::{c_char, c_void},
    os::fd::{IntoRawFd, OwnedFd},
    ptr::{null, null_mut},
    sync::{Condvar, Mutex},
    time::Duration,
};

struct Frame {
    format: Option<Format>,
    picture: Option<Picture>,
    stopped: bool,
}

struct Listener {
    stream: Handle,
    update: unsafe extern "C" fn(Handle, *const *const u32, u32) -> i32,
    dequeue: unsafe extern "C" fn(Handle) -> *mut Buffer,
    queue: unsafe extern "C" fn(Handle, *mut Buffer) -> i32,
    frame: Mutex<Frame>,
    ready: Condvar,
}

// SAFETY for the callbacks below: the stream keeps a stable pointer to the
// listener until after the thread joins. The mutex also protects main-thread reads.
unsafe extern "C" fn state_changed(data: Handle, _old: i32, state: i32, _error: *const c_char) {
    if state <= 0 {
        let listener = unsafe { &*data.cast::<Listener>() };
        listener.frame.lock().unwrap().stopped = true;
        listener.ready.notify_all();
    }
}

unsafe extern "C" fn param_changed(data: Handle, id: u32, pod: *const u32) {
    if id != 4 || pod.is_null() {
        return;
    } // SPA_PARAM_Format
    let listener = unsafe { &*data.cast::<Listener>() };
    let mut frame = listener.frame.lock().unwrap();
    // PipeWire owns the spa_pod, including its 8-byte header, for this call.
    let bytes = unsafe { *pod } as usize;
    frame.format = if bytes <= 65536 {
        Format::parse(unsafe { std::slice::from_raw_parts(pod, 2 + bytes / 4) })
    } else {
        None
    };
    frame.picture = None;
    drop(frame);
    // ParamBuffers.dataType = Choice(Flags, 1 << SPA_DATA_MemFd).
    // Only request CPU-readable shared memory. No DMA modifiers.
    #[repr(align(8))]
    struct Buffers([u32; 14]);
    static SHM: Buffers = Buffers([48, 15, 0x40004, 5, 6, 0, 20, 19, 4, 0, 4, 4, 4, 0]);
    unsafe {
        (listener.update)(listener.stream, &SHM.0.as_ptr(), 1);
    }
}

unsafe extern "C" fn process(data: Handle) {
    let listener = unsafe { &*data.cast::<Listener>() };
    let buffer = unsafe { (listener.dequeue)(listener.stream) };
    if buffer.is_null() {
        return;
    }
    {
        let mut frame = listener.frame.lock().unwrap();
        if let Some(format) = frame.format
            && let Some(picture) = unsafe { read(buffer, format) }
        {
            frame.picture = Some(picture);
            listener.ready.notify_all();
        }
    }
    unsafe {
        (listener.queue)(listener.stream, buffer);
    }
}

// SAFETY: called only between dequeue and queue, with MAP_BUFFERS enabled.
// Header sizes describe a single packed plane, never an unmapped DMA buffer.
unsafe fn read(buffer: *mut Buffer, format: Format) -> Option<Picture> {
    let spa = unsafe { (*buffer).buffer.as_ref()? };
    if spa.n_datas != 1 {
        return None;
    }
    let plane = unsafe { spa.datas.as_ref()? };
    let chunk = unsafe { plane.chunk.as_ref()? };
    if plane.data.is_null()
        || chunk.flags & 3 != 0
        || chunk.size == 0
        || chunk.offset.checked_add(chunk.size)? > plane.max_size
    {
        return None;
    }
    let bytes = unsafe {
        std::slice::from_raw_parts(plane.data.add(chunk.offset as usize), chunk.size as usize)
    };
    format.picture(bytes, usize::try_from(chunk.stride).ok()?)
}

static EVENTS: Events = Events {
    version: 2,
    destroy: None,
    state_changed,
    control_info: None,
    io_changed: None,
    param_changed,
    add_buffer: None,
    remove_buffer: None,
    process,
    drained: None,
    command: None,
    trigger_done: None,
};

pub struct Stream {
    api: Api,
    thread: Handle,
    context: Handle,
    core: Handle,
    stream: Handle,
    running: bool,
    hook: *mut Hook,
    listener: Box<Listener>,
}

fn checked(handle: Handle) -> Result<Handle> {
    if handle.is_null() {
        Err(Error::unavailable("Couldn't connect to PipeWire."))
    } else {
        Ok(handle)
    }
}

impl Stream {
    pub fn new(fd: OwnedFd, node: u32) -> Result<Self> {
        let api = Api::load().map_err(|_| Error::unavailable("Couldn't load PipeWire."))?;
        let listener = Box::new(Listener {
            stream: null_mut(),
            update: api.pw_stream_update_params,
            dequeue: api.pw_stream_dequeue_buffer,
            queue: api.pw_stream_queue_buffer,
            frame: Mutex::new(Frame {
                format: None,
                picture: None,
                stopped: false,
            }),
            ready: Condvar::new(),
        });
        let mut this = Self {
            api,
            thread: null_mut(),
            context: null_mut(),
            core: null_mut(),
            stream: null_mut(),
            running: false,
            hook: Box::into_raw(Box::new(Hook::default())),
            listener,
        };
        let api = &this.api;
        let name = c"Novadeck".as_ptr();
        // SAFETY: build the graph before starting its loop. Each successful
        // allocation goes straight into Drop, including on partial failure.
        unsafe {
            (api.pw_init)(null_mut(), null_mut());
            this.thread = checked((api.pw_thread_loop_new)(name, null()))?;
            let event_loop = (api.pw_thread_loop_get_loop)(this.thread);
            this.context = checked((api.pw_context_new)(event_loop, null_mut(), 0))?;
            this.core = checked((api.pw_context_connect_fd)(
                this.context,
                fd.into_raw_fd(),
                null_mut(),
                0,
            ))?;
            this.stream = checked((api.pw_stream_new)(this.core, name, null_mut()))?;
            this.listener.stream = this.stream;
            (api.pw_stream_add_listener)(
                this.stream,
                this.hook,
                &EVENTS,
                (&raw const *this.listener).cast_mut().cast::<c_void>(),
            );
            let formats = [format::RAW_VIDEO.0.as_ptr()];
            let flags = 1 | 4 | 128; // AUTOCONNECT | MAP_BUFFERS | DONT_RECONNECT
            if (api.pw_stream_connect)(this.stream, 0, node, flags, formats.as_ptr(), 1) < 0
                || (api.pw_thread_loop_start)(this.thread) < 0
            {
                return Err(Error::unavailable(
                    "Couldn't start the PipeWire screen stream.",
                ));
            }
            this.running = true;
        }
        Ok(this)
    }

    pub fn resized(&self, pixels: Screen) -> bool {
        self.listener
            .frame
            .lock()
            .unwrap()
            .format
            .is_some_and(|format| format.size() != pixels)
    }

    pub fn stopped(&self) -> bool {
        self.listener.frame.lock().unwrap().stopped
    }

    pub fn picture(&self) -> Result<Picture> {
        let frame = self.listener.frame.lock().unwrap();
        let (frame, _) = self
            .listener
            .ready
            .wait_timeout_while(frame, Duration::from_secs(5), |f| {
                !f.stopped && f.picture.is_none()
            })
            .unwrap();
        if frame.stopped {
            return Err(Error::unavailable("Screen sharing ended."));
        }
        frame
            .picture
            .clone()
            .ok_or_else(|| Error::unavailable("PipeWire didn't send a readable screen frame."))
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        // SAFETY: stop joins the loop before destroying any callback state.
        unsafe {
            if self.running {
                (self.api.pw_thread_loop_stop)(self.thread);
            }
            if !self.stream.is_null() {
                (self.api.pw_stream_destroy)(self.stream);
            }
            if !self.core.is_null() {
                (self.api.pw_core_disconnect)(self.core);
            }
            if !self.context.is_null() {
                (self.api.pw_context_destroy)(self.context);
            }
            if !self.thread.is_null() {
                (self.api.pw_thread_loop_destroy)(self.thread);
            }
            drop(Box::from_raw(self.hook));
            (self.api.pw_deinit)();
        }
    }
}
