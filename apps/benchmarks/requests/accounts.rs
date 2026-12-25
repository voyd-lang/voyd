//! Shared account I/O and process accounting for Rust benchmark hosts.
use anyhow::{Result, ensure};
use bytes::Bytes;
use http_body_util::{BodyExt, Empty};
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::TokioExecutor,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{cell::Cell, fs::File, os::unix::fs::FileExt, sync::Arc, time::Duration};

#[derive(Deserialize)]
struct Config {
    path: String,
    port: u16,
    concurrency: usize,
}
#[derive(Deserialize)]
struct Account {
    id: i32,
    rate: i32,
}

pub struct Accounts {
    file: Arc<File>,
    port: u16,
    rates: [u8; 4096],
    client: Client<HttpConnector, Empty<Bytes>>,
    memory_reads: Cell<u64>,
    file_reads: Cell<u64>,
    remote_reads: Cell<u64>,
}
impl Accounts {
    pub fn open(settings: &str) -> Result<Self> {
        let config: Config = serde_json::from_str(settings)?;
        let file = File::open(config.path)?;
        let mut rates = [0; 4096];
        file.read_exact_at(&mut rates, 0)?;
        let client = Client::builder(TokioExecutor::new())
            .pool_max_idle_per_host(config.concurrency)
            .build_http();
        Ok(Self {
            file: Arc::new(file),
            rates,
            port: config.port,
            client,
            memory_reads: Cell::new(0),
            file_reads: Cell::new(0),
            remote_reads: Cell::new(0),
        })
    }
    pub fn memory(&self, id: i32) -> i32 {
        self.memory_reads.set(self.memory_reads.get() + 1);
        self.rates[id as usize] as i32
    }
    pub async fn file(&self, id: i32) -> Result<i32> {
        let file = self.file.clone();
        let rate = tokio::task::spawn_blocking(move || {
            let mut b = [0u8];
            file.read_exact_at(&mut b, id as u64).map(|_| b[0])
        })
        .await??;
        self.file_reads.set(self.file_reads.get() + 1);
        Ok(i32::from(rate))
    }
    pub async fn remote(&self, id: i32) -> Result<i32> {
        let url = format!("http://127.0.0.1:{}/accounts/{id}", self.port).parse()?;
        let data = tokio::time::timeout(Duration::from_secs(5), async {
            let response = self.client.get(url).await?;
            ensure!(response.status().is_success());
            Ok::<_, anyhow::Error>(response.collect().await?.to_bytes())
        })
        .await??;
        let json: Account = serde_json::from_slice(&data)?;
        ensure!(json.id == id);
        self.remote_reads.set(self.remote_reads.get() + 1);
        Ok(json.rate)
    }
}

impl Accounts {
    pub fn audit(&self, metrics: Value) -> Value {
        let (peak, usage) = resources();
        let micros = |v: libc::timeval| v.tv_sec as u64 * 1_000_000 + v.tv_usec as u64;
        let user = micros(usage.ru_utime);
        let system = micros(usage.ru_stime);
        json!({
            "reads": {
                "memory": self.memory_reads.get(),
                "file": self.file_reads.get(),
                "remote": self.remote_reads.get(),
            },
            "peakKiB": peak,
            "cpuUs": user + system,
            "userUs": user,
            "systemUs": system,
            "voluntarySwitches": usage.ru_nvcsw,
            "involuntarySwitches": usage.ru_nivcsw,
            "metrics": metrics
        })
    }
}

pub fn resources() -> (u64, libc::rusage) {
    // SAFETY: getrusage initializes the supplied struct on success.
    let mut data = std::mem::MaybeUninit::uninit();
    unsafe {
        if libc::getrusage(libc::RUSAGE_SELF, data.as_mut_ptr()) != 0 {
            panic!("getrusage failed: {}", std::io::Error::last_os_error());
        }
        let usage = data.assume_init();
        let bytes = usage.ru_maxrss as u64;
        let peak = if cfg!(target_os = "macos") {
            bytes / 1024
        } else {
            bytes
        };
        (peak, usage)
    }
}
