//! Only scalar arguments, owned response bytes and request slot numbers
//! cross a host wait. The store is borrowed for one synchronous turn.
use super::{compile, engine, instantiate};
use crate::{
    http::{Accounts, Input, bad_json},
    pricing::{Order, Receipt, Route},
};
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{cell::RefCell, path::Path, time::Instant};
use wasmtime::{Memory, Store, TypedFunc};

#[derive(Clone, Copy, PartialEq, Eq)]
enum InputMode {
    Rows,
    Packed,
    Json,
}

pub struct Guest {
    store: Store<()>,
    mem: Memory,
    start: TypedFunc<(i32, i32, i32, i32, i32), i32>,
    resume: TypedFunc<(i32, i32), i32>,
    cancel: TypedFunc<i32, ()>,
    reset: TypedFunc<(), ()>,
    allocate: TypedFunc<i32, ()>,
    row: TypedFunc<(i32, i32, i32), ()>,
    mode: InputMode,
    encode: bool,
    free: Vec<i32>,
    decoded: u64,
    misses: u64,
    cancelled: u64,
    stats: Value,
}
pub type Reply = (u16, Vec<u8>);
enum Step {
    Wait(i32, i32),
    Done(Reply),
}

// In-process replay includes copying input and output, validating every
// response, and dispatch through the same entry point as the HTTP server.
pub fn replay(dir: &Path, collector: &str, args: &[String]) -> Result<()> {
    let route = if args[0] == "cart" {
        Route::Cart
    } else {
        Route::Json
    };
    let count = args[2].parse::<usize>()?;
    let batches = args[3].parse::<usize>()?;
    let variant = args.get(4).map(String::as_str).unwrap_or("both");
    let samples: [(String, String); 2] =
        serde_json::from_slice(&std::fs::read(dir.join(format!("{}.json", args[0])))?)?;
    let samples = samples.map(|(p, r)| (bytes::Bytes::from(p), r.into_bytes()));
    let mut g = Guest::load(dir, collector, variant)?;
    let mut times = Vec::new();
    let mut sums = Vec::new();
    for _ in 0..batches {
        let mut sum = 0;
        let start = Instant::now();
        for i in 0..count {
            let (body, expected) = &samples[i % 2];
            let Step::Done((200, response)) = g.begin(1, route, Input::Body(body.clone()))? else {
                anyhow::bail!("wrong JSON response")
            };
            ensure!(&response == expected);
            sum += response.len();
        }
        times.push(start.elapsed().as_secs_f64() * 1e9 / count as f64);
        sums.push(sum);
    }
    ensure!(g.misses == 0);
    println!(
        "{}",
        json!({"ns":times,"sums":sums,"peakKiB":crate::peak_kib(),"heapCapacity":g.store.gc_heap_capacity(),"module":g.stats["app"],"bridge":g.stats["bridge"],"initMs":g.stats["initMs"]})
    );
    Ok(())
}

impl Guest {
    pub fn load(dir: &Path, collector: &str, variant: &str) -> Result<Self> {
        let (mode, encode) = match variant {
            "rows" => (InputMode::Rows, false),
            "packed" => (InputMode::Packed, false),
            "decode" => (InputMode::Json, false),
            "encode" => (InputMode::Packed, true),
            "both" => (InputMode::Json, true),
            _ => anyhow::bail!("unknown codec variant"),
        };
        let engine = engine(collector)?;
        let (app, stats) = compile(&engine, &dir.join("requests.wasm"))?;
        let (bridge, bridge_stats) = compile(&engine, &dir.join("server-bridge.wasm"))?;
        let mut store = Store::new(&engine, ());
        let t = Instant::now();
        let (_, w) = instantiate(&mut store, &app, &bridge)?;
        w.get_typed_func::<i32, ()>(&mut store, "init")?
            .call(&mut store, encode as i32)?;
        let stats =
            json!({"app":stats,"bridge":bridge_stats,"initMs":t.elapsed().as_secs_f64()*1000.});
        Ok(Self {
            mem: w.get_memory(&mut store, "memory").unwrap(),
            start: w.get_typed_func(&mut store, "start")?,
            resume: w.get_typed_func(&mut store, "resume")?,
            cancel: w.get_typed_func(&mut store, "cancel")?,
            reset: w.get_typed_func(&mut store, "reset")?,
            allocate: w.get_typed_func(&mut store, "allocate")?,
            row: w.get_typed_func(&mut store, "row")?,
            store,
            mode,
            encode,
            free: (1..=256).collect(),
            decoded: 0,
            misses: 0,
            cancelled: 0,
            stats,
        })
    }

    pub fn metrics(&self) -> Value {
        json!({"compiled":self.stats,"heapCapacity":self.store.gc_heap_capacity(),"decoded":self.decoded,"fallback":self.misses,"pending":256-self.free.len(),"cancelled":self.cancelled})
    }

    fn begin(&mut self, slot: i32, route: Route, input: Input) -> Result<Step> {
        let order = match input {
            Input::Params(id, zone) => Order {
                customer: id,
                zone,
                lines: vec![],
            },
            Input::Body(bytes) => {
                if self.mode == InputMode::Json {
                    self.mem.write(&mut self.store, 4096, &bytes)?;
                    let code = self.start.call(
                        &mut self.store,
                        (slot, route as i32, bytes.len() as i32, 0, -1),
                    )?;
                    if code != 0 {
                        self.decoded += 1;
                        return self.outcome(code);
                    }
                    self.misses += 1;
                }
                let Ok(order) = Order::parse(route, &bytes) else {
                    return Ok(Step::Done(bad_json()));
                };
                order
            }
        };
        let n = order.lines.len();
        let mut rows = n as i32;
        if route.detailed() {
            if self.mode == InputMode::Rows || n > 64 {
                self.allocate.call(&mut self.store, rows)?;
                for (i, l) in order.lines.iter().enumerate() {
                    self.row
                        .call(&mut self.store, (i as i32, l.sku, l.quantity))?
                }
                rows = -2;
            } else {
                let target = &mut self.mem.data_mut(&mut self.store)[1040..1040 + n * 8];
                for (out, l) in target.as_chunks_mut::<8>().0.iter_mut().zip(&order.lines) {
                    out[..4].copy_from_slice(&l.sku.to_le_bytes());
                    out[4..].copy_from_slice(&l.quantity.to_le_bytes());
                }
            }
        }
        let code = self.start.call(
            &mut self.store,
            (slot, route as i32, order.customer, order.zone, rows),
        )?;
        self.outcome(code)
    }

    fn reply(&mut self, slot: i32, rate: i32) -> Result<Step> {
        let code = self.resume.call(&mut self.store, (slot, rate))?;
        self.outcome(code)
    }

    fn outcome(&self, code: i32) -> Result<Step> {
        let mem = self.mem.data(&self.store);
        let lane = |i: usize| i32::from_le_bytes(mem[4 * i..4 * i + 4].try_into().unwrap());
        if code < 0 {
            ensure!(
                (-3..=-1).contains(&code) && (0..4096).contains(&lane(0)),
                "unexpected operation"
            );
            return Ok(Step::Wait(code, lane(0)));
        }
        ensure!((100..600).contains(&code), "unexpected response");
        let bytes = if self.encode {
            let size = lane(8) as usize;
            ensure!(size <= 896);
            mem[128..128 + size].to_vec()
        } else {
            serde_json::to_vec(&Receipt::from_lanes(std::array::from_fn(lane)))?
        };
        Ok(Step::Done((code as u16, bytes)))
    }
}

struct Lease<'a> {
    guest: &'a RefCell<Guest>,
    slot: i32,
    complete: bool,
}
impl Drop for Lease<'_> {
    fn drop(&mut self) {
        let g = &mut *self.guest.borrow_mut();
        if !self.complete {
            let _ = g.reset.call(&mut g.store, ());
            if let Err(e) = g.cancel.call(&mut g.store, self.slot) {
                eprintln!("cancel failed: {e}");
                return;
            }
            g.cancelled += 1;
        }
        g.free.push(self.slot);
    }
}

pub async fn request(
    guest: &RefCell<Guest>,
    accounts: &Accounts,
    route: Route,
    input: Input,
) -> Result<Reply> {
    let slot = guest
        .borrow_mut()
        .free
        .pop()
        .ok_or_else(|| anyhow::anyhow!("request slots exhausted"))?;
    let mut lease = Lease {
        guest,
        slot,
        complete: false,
    };
    let mut step = guest.borrow_mut().begin(slot, route, input)?;
    loop {
        let (op, id) = match step {
            Step::Done(reply) => {
                lease.complete = true;
                return Ok(reply);
            }
            Step::Wait(op, id) => (op, id),
        };
        let rate = match op {
            -1 => accounts.memory(id),
            -2 => accounts.file(id).await?,
            -3 => accounts.remote(id).await?,
            _ => unreachable!(),
        };
        step = guest.borrow_mut().reply(slot, rate)?;
    }
}
