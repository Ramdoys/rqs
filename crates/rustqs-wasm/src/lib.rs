//! The C ABI that JS calls into, built for `wasm32-unknown-unknown`.
//!
//! Call protocol (one call from JS into WASM per parse):
//!   1. `p = rustqs_input(cap)`, then write up to `cap` UTF-8 bytes at `p`
//!   2. write options into the `Uint32Array` at `rustqs_options()` (layout = `Options`)
//!   3. `status = rustqs_parse(len)`
//!   4. read the tape at `rustqs_tape()` (length in header word H_TAPE_LEN) and the
//!      scratch arena at `rustqs_scratch()` (H_SCRATCH_LEN bytes); input stays at `p`.
//!
//! Steps 1 and 3 may grow linear memory: re-create typed-array views after them.
//!
//! On wasm32 this is `no_std` with a bump allocator and a trapping panic handler,
//! which keeps std's formatting and panic code out of the module.

#![cfg_attr(target_arch = "wasm32", no_std)]

extern crate alloc;

use alloc::vec::Vec;
use core::cell::UnsafeCell;
use rustqs_core::{Options, Parser};

struct Engine {
    parser: Parser,
    input: Vec<u8>,
    options: Options,
}

struct Global(UnsafeCell<Option<Engine>>);
// SAFETY: wasm32-unknown-unknown without the atomics feature is single-threaded.
unsafe impl Sync for Global {}
static ENGINE: Global = Global(UnsafeCell::new(None));

#[inline]
fn engine() -> &'static mut Engine {
    // SAFETY: single-threaded, and no export re-enters another export.
    unsafe {
        (*ENGINE.0.get()).get_or_insert_with(|| Engine {
            parser: Parser::new(),
            input: Vec::new(),
            options: Options::default(),
        })
    }
}

/// Ensure the input buffer holds at least `cap` bytes; return its address.
/// Only grows (zero-filling the new tail once), so steady state does no work.
#[unsafe(no_mangle)]
pub extern "C" fn rustqs_input(cap: u32) -> *mut u8 {
    let e = engine();
    if e.input.len() < cap as usize {
        e.input.resize(cap as usize, 0);
    }
    e.input.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn rustqs_options() -> *mut Options {
    &mut engine().options
}

/// Parse the first `len` bytes of the input buffer.
#[unsafe(no_mangle)]
pub extern "C" fn rustqs_parse(len: u32) -> u32 {
    let e = engine();
    let len = (len as usize).min(e.input.len());
    e.parser.parse(&e.input[..len], &e.options) as u32
}

/// Seed the duplicate-key hash. JS calls this once with random bits.
#[unsafe(no_mangle)]
pub extern "C" fn rustqs_seed(lo: u32, hi: u32) {
    engine().parser.set_seed((hi as u64) << 32 | lo as u64);
}

/// Parse the first `len` input bytes, skipping pairs that can't belong to the
/// top-level key stored in the `name_len` bytes right after them.
#[unsafe(no_mangle)]
pub extern "C" fn rustqs_parse_only(len: u32, name_len: u32) -> u32 {
    let e = engine();
    let (len, name_len) = (len as usize, name_len as usize);
    if len + name_len > e.input.len() {
        return rustqs_core::Status::Unsupported as u32;
    }
    let (input, name) = e.input.split_at(len);
    e.parser.parse_filtered(input, &e.options, Some(&name[..name_len])) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn rustqs_tape() -> *const u32 {
    engine().parser.tape.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn rustqs_scratch() -> *const u8 {
    engine().parser.scratch.as_ptr()
}

#[cfg(target_arch = "wasm32")]
mod rt {
    //! Bump allocator. The engine owns five Vecs that only ever grow geometrically
    //! and are never freed, so a bump pointer that can extend/free the *last*
    //! block in place wastes at most about one peak's worth of memory and costs a few instructions.
    use core::alloc::{GlobalAlloc, Layout};
    use core::arch::wasm32;
    use core::cell::Cell;

    struct Bump {
        next: Cell<usize>,
    }
    // SAFETY: single-threaded target.
    unsafe impl Sync for Bump {}

    unsafe extern "C" {
        static __heap_base: u8;
    }

    const PAGE: usize = 65536;

    impl Bump {
        fn ensure(end: usize) -> bool {
            let have = wasm32::memory_size(0) * PAGE;
            if end <= have {
                return true;
            }
            let pages = (end - have).div_ceil(PAGE);
            wasm32::memory_grow(0, pages) != usize::MAX
        }
    }

    unsafe impl GlobalAlloc for Bump {
        unsafe fn alloc(&self, l: Layout) -> *mut u8 {
            let mut next = self.next.get();
            if next == 0 {
                next = &raw const __heap_base as usize;
            }
            let start = (next + l.align() - 1) & !(l.align() - 1);
            let end = start + l.size();
            if !Self::ensure(end) {
                return core::ptr::null_mut();
            }
            self.next.set(end);
            start as *mut u8
        }

        unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
            if p as usize + l.size() == self.next.get() {
                self.next.set(p as usize);
            }
        }

        unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
            if p as usize + l.size() == self.next.get() {
                // Last block: grow or shrink in place.
                let end = p as usize + new;
                if !Self::ensure(end) {
                    return core::ptr::null_mut();
                }
                self.next.set(end);
                return p;
            }
            // SAFETY: forwarded from the caller's contract.
            unsafe {
                let q = self.alloc(Layout::from_size_align_unchecked(new, l.align()));
                if !q.is_null() {
                    core::ptr::copy_nonoverlapping(p, q, l.size().min(new));
                }
                q
            }
        }
    }

    #[global_allocator]
    static ALLOC: Bump = Bump { next: Cell::new(0) };

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo) -> ! {
        wasm32::unreachable()
    }
}
