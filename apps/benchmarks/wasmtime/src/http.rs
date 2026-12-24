use crate::{
    guest::{self, Guest, Reply},
    pricing::{Catalog, Order, Route},
};
use anyhow::Result;
pub use bench_accounts::Accounts;
use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{Request, Response, body::Incoming, server::conn::http1, service::service_fn};
use hyper_util::rt::TokioIo;
use serde_json::json;
use std::{cell::RefCell, convert::Infallible, path::Path, rc::Rc};
use tokio::{net::TcpListener, task::LocalSet};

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
    let accounts = Accounts::open(&args[3])?;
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
        return Ok((200, serde_json::to_vec(&accounts.audit(metrics))?));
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
