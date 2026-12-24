use crate::{
    guest::{self, Guest, Reply},
    pricing::{Catalog, Order, Route},
};
use anyhow::{Result, ensure};
use bytes::Bytes;
use http_body_util::{BodyExt, Empty, Full, Limited};
use hyper::{Request, Response, body::Incoming, server::conn::http1, service::service_fn};
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::{TokioExecutor, TokioIo},
};
use serde::Deserialize;
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    convert::Infallible,
    fs::File,
    os::unix::fs::FileExt,
    path::Path,
    rc::Rc,
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpListener, task::LocalSet};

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
    fn open(config: Config) -> Result<Self> {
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
pub enum Input {
    Params(i32, i32),
    Body(Bytes),
}
enum App {
    Voyd(Box<RefCell<Guest>>),
    Rust(Box<Catalog>),
}
struct State {
    app: App,
    accounts: Accounts,
}
pub fn run(args: &[String]) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .max_blocking_threads(4)
        .enable_all()
        .build()?;
    LocalSet::new().block_on(&runtime, serve(args))
}

async fn serve(args: &[String]) -> Result<()> {
    let accounts = Accounts::open(serde_json::from_str(&args[3])?)?;
    let app = if args[2] == "rust" {
        App::Rust(Box::new(Catalog::new()))
    } else {
        App::Voyd(Box::new(RefCell::new(Guest::load(
            Path::new(&args[0]),
            &args[1],
            &args[2],
        )?)))
    };
    let state = Rc::new(State { app, accounts });
    let tcp = TcpListener::bind("127.0.0.1:0").await?;
    println!("READY {}", tcp.local_addr()?.port());
    loop {
        let (stream, _) = tcp.accept().await?;
        stream.set_nodelay(true)?;
        let app = state.clone();
        tokio::task::spawn_local(async move {
            let service = service_fn(move |req| handle(app.clone(), req));
            let _ = http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .await;
        });
    }
}
async fn handle(
    state: Rc<State>,
    req: Request<Incoming>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let (status, bytes) = dispatch(&state, req).await.unwrap_or_else(|e| {
        eprintln!("{e:?}");
        (500, b"null".to_vec())
    });
    Ok(Response::builder()
        .status(status)
        .header("content-type", "application/json; charset=utf-8")
        .header("x-content-type-options", "nosniff")
        .body(Full::new(Bytes::from(bytes)))
        .unwrap())
}

// This loopback-only host implements the fixture's contract. Audit traffic
// runs before and after the timed batches.
async fn dispatch(state: &State, req: Request<Incoming>) -> Result<Reply> {
    let accounts = &state.accounts;
    let path = req.uri().path();
    if path == "/__audit" {
        let metrics = match &state.app {
            App::Voyd(g) => g.borrow().metrics(),
            App::Rust(_) => json!({}),
        };
        let (peak, cpu) = crate::resources();
        let reads = json!({"memory":accounts.memory_reads.get(),"file":accounts.file_reads.get(),"remote":accounts.remote_reads.get()});
        return Ok((
            200,
            serde_json::to_vec(
                &json!({"reads":reads,"peakKiB":peak,"cpuUs":cpu,"metrics":metrics}),
            )?,
        ));
    }
    let (route, input) = match req.method().as_str() {
        "GET" => {
            let Some((key, id)) = path.rsplit_once('/') else {
                return Ok(bad_json());
            };
            let route = match key {
                "/local" => Route::Local,
                "/effect" => Route::Effect,
                "/file" => Route::File,
                "/upstream" => Route::Upstream,
                _ => return Ok(bad_json()),
            };
            let zone = req
                .uri()
                .query()
                .and_then(|q| q.strip_prefix("zone="))
                .and_then(|s| s.parse().ok());
            let (Ok(id), Some(zone)) = (id.parse(), zone) else {
                return Ok(bad_json());
            };
            (route, Input::Params(id, zone))
        }
        "POST" => {
            let route = match path {
                "/json" => Route::Json,
                "/cart" => Route::Cart,
                "/checkout" => Route::Checkout,
                _ => return Ok(bad_json()),
            };
            if req
                .headers()
                .get("content-type")
                .and_then(|h| h.to_str().ok())
                .and_then(|v| v.split(';').next())
                != Some("application/json")
            {
                return Ok((415, br#"{"error":"Expected a JSON request body"}"#.to_vec()));
            }
            let Ok(bytes) = Limited::new(req.into_body(), 1048576).collect().await else {
                return Ok((
                    413,
                    br#"{"error":"Request body exceeds the configured limit"}"#.to_vec(),
                ));
            };
            (route, Input::Body(bytes.to_bytes()))
        }
        _ => return Ok(bad_json()),
    };
    match &state.app {
        App::Voyd(g) => guest::request(g, accounts, route, input).await,
        App::Rust(catalog) => {
            let order = match input {
                Input::Params(customer, zone) => Order {
                    customer,
                    zone,
                    lines: vec![],
                },
                Input::Body(bytes) => match Order::parse(route, &bytes) {
                    Ok(order) => order,
                    Err(_) => return Ok(bad_json()),
                },
            };
            catalog.price(accounts, route, order).await
        }
    }
}
pub fn bad_json() -> Reply {
    (400, br#"{"error":"Invalid JSON at $.body"}"#.to_vec())
}
