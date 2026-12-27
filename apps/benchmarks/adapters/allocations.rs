// Linked only into the untimed probe. Count requests to Rust's allocator
// inside the provider, including reallocations and excluding deallocations.
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

#[global_allocator]
static ALLOCATOR: Counter = Counter;
static COUNT: AtomicU64 = AtomicU64::new(0);
static SIZE: AtomicU64 = AtomicU64::new(0);

struct Counter;

fn track(size: usize) {
    COUNT.fetch_add(1, Relaxed);
    SIZE.fetch_add(size as u64, Relaxed);
}

// SAFETY: The pointer, size and alignment contracts are those of System.
// The two counters do not allocate, recurse or modify the allocation.
unsafe impl GlobalAlloc for Counter {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        track(layout.size());
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        track(size);
        unsafe { System.realloc(ptr, layout, size) }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        track(layout.size());
        unsafe { System.alloc_zeroed(layout) }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn allocation_count() -> u64 {
    COUNT.swap(0, Relaxed)
}

#[unsafe(no_mangle)]
pub extern "C" fn requested_bytes() -> u64 {
    SIZE.swap(0, Relaxed)
}
