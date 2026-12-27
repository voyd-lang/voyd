//! Only enabled in a separate profiling process. These static trace messages
//! bracket Wasmtime 51's copying collector, excluding stack root discovery.
use log::{LevelFilter, Log, Metadata, Record};
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    time::{Duration, Instant},
};

#[derive(Default)]
struct Stats {
    start: Option<Instant>,
    elapsed: Duration,
    collections: usize,
}
thread_local! { static STATS: RefCell<Stats> = RefCell::default(); }

pub fn start() {
    log::set_logger(&Collector).unwrap();
    log::set_max_level(LevelFilter::Trace);
}

struct Collector;

impl Log for Collector {
    fn enabled(&self, _: &Metadata) -> bool {
        true
    }
    fn flush(&self) {}
    fn log(&self, record: &Record) {
        match record.args().as_str() {
            Some("Begin copying collection: processing roots") => STATS.with_borrow_mut(|s| {
                assert!(s.start.replace(Instant::now()).is_none());
            }),
            Some("End copying collection") => STATS.with_borrow_mut(|s| {
                s.elapsed += s.start.take().unwrap().elapsed();
                s.collections += 1;
            }),
            _ => {}
        }
    }
}

pub fn finish(elapsed_ms: f64, calls: usize, capacity: usize) -> Value {
    log::set_max_level(LevelFilter::Off);
    STATS.with_borrow(|s| {
        assert!(s.start.is_none());
        json!({"calls":calls, "collections":s.collections,
            "collectionMs":s.elapsed.as_secs_f64()*1000., "elapsedMs":elapsed_ms,
            "heapCapacity":capacity})
    })
}
