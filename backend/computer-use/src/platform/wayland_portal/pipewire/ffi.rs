//! The subset of libpipewire-0.3's stable C ABI needed for mapped video.
//! Resolving symbols here keeps the X11 and wlroots paths independent of PipeWire.
use libloading::Library;
use std::ffi::{c_char, c_void};

pub type Handle = *mut c_void;
type Unused = Option<unsafe extern "C" fn()>;

#[repr(C)]
pub struct Events {
    pub version: u32,
    pub destroy: Unused,
    pub state_changed: unsafe extern "C" fn(Handle, i32, i32, *const c_char),
    pub control_info: Unused,
    pub io_changed: Unused,
    pub param_changed: unsafe extern "C" fn(Handle, u32, *const u32),
    pub add_buffer: Unused,
    pub remove_buffer: Unused,
    pub process: unsafe extern "C" fn(Handle),
    pub drained: Unused,
    pub command: Unused,
    pub trigger_done: Unused,
}

#[derive(Default)]
#[repr(C)]
pub struct Hook {
    link: [Handle; 2],
    callbacks: [Handle; 2],
    removed: Unused,
    private: Handle,
}

// Only the first field of pw_buffer is read.
#[repr(C)]
pub struct Buffer {
    pub buffer: *mut SpaBuffer,
}
#[repr(C)]
pub struct SpaBuffer {
    _n_metas: u32,
    pub n_datas: u32,
    _metas: Handle,
    pub datas: *mut Data,
}
#[repr(C)]
pub struct Data {
    _kind: u32,
    _flags: u32,
    _fd: i64,
    _map_offset: u32,
    pub max_size: u32,
    pub data: *mut u8,
    pub chunk: *mut Chunk,
}
#[repr(C)]
pub struct Chunk {
    pub offset: u32,
    pub size: u32,
    pub stride: i32,
    pub flags: i32,
}

macro_rules! api {
    ($($name:ident($($arg:ty),*) $(-> $out:ty)?;)+)=>{
        pub struct Api {
            _library:Library,
            $(pub $name:unsafe extern "C" fn($($arg),*) $(-> $out)?,)+
        }
        impl Api {
            pub fn load()->Result<Self,libloading::Error>{
                // SAFETY: signatures from pipewire/{pipewire,thread-loop,context,core,stream}.h.
                // The library stays loaded until after the graph has shut down.
                unsafe {
                    let library=Library::new("libpipewire-0.3.so.0")?;
                    Ok(Self{$($name:*library.get(stringify!($name).as_bytes())?,)+_library:library})
                }
            }
        }
    };
}

api! {
    pw_init(*mut i32,*mut *mut *mut c_char);
    pw_deinit();
    pw_thread_loop_new(*const c_char,*const c_void)->Handle;
    pw_thread_loop_get_loop(Handle)->Handle;
    pw_thread_loop_start(Handle)->i32;
    pw_thread_loop_stop(Handle);
    pw_thread_loop_destroy(Handle);
    pw_context_new(Handle,Handle,usize)->Handle;
    pw_context_destroy(Handle);
    pw_context_connect_fd(Handle,i32,Handle,usize)->Handle;
    pw_core_disconnect(Handle)->i32;
    pw_stream_new(Handle,*const c_char,Handle)->Handle;
    pw_stream_add_listener(Handle,*mut Hook,*const Events,Handle);
    pw_stream_connect(Handle,u32,u32,u32,*const *const u32,u32)->i32;
    pw_stream_update_params(Handle,*const *const u32,u32)->i32;
    pw_stream_destroy(Handle);
    pw_stream_dequeue_buffer(Handle)->*mut Buffer;
    pw_stream_queue_buffer(Handle,*mut Buffer)->i32;
}
