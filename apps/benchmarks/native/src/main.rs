//! Application-specific grants for the real native server. The production
//! host owns registration, decoding, dispatch, continuations and responses.
use anyhow::{Context, Result, ensure};
use bench_accounts::Accounts;
use serde_json::{Value, json};
use std::rc::Rc;
use tokio::signal::unix::{SignalKind, signal};
use voyd_image::host::{Grants, Runtime, Web, WebOptions};

fn main() -> Result<()> {
    tokio::runtime::Builder::new_current_thread()
        .max_blocking_threads(4)
        .enable_all()
        .build()?
        .block_on(serve())
}

async fn serve() -> Result<()> {
    let settings = std::env::args()
        .nth(1)
        .context("Missing accounts configuration")?;
    let accounts = Rc::new(Accounts::open(&settings)?);
    let mut audit = signal(SignalKind::user_defined1())?;
    let runtime = Runtime::new(voyd_image::program()?.instantiate()?);
    let web = Web::new(WebOptions {
        port: Some(0),
        request: grants(&accounts)?,
        listening: Box::new(|address| println!("READY {}", address.port())),
        ..WebOptions::default()
    });
    let run = runtime.run("main", &[], Grants::default(), Some(web));
    tokio::pin!(run);
    loop {
        tokio::select! {
            result=&mut run=>return result.map(|_|()),
            _=audit.recv()=>{
                let heap=runtime.turn(|m|Ok(m.heap_capacity()))?;
                println!("AUDIT {}",accounts.audit(json!({"heapCapacity":heap})));
            }
        }
    }
}

fn grants(source: &Rc<Accounts>) -> Result<Grants> {
    let mut grants = Grants::default();
    let memory = source.clone();
    grants.grant_sync("bench.customer.memory", move |args| {
        Ok(memory.memory(customer(&args)?).into())
    })?;
    let file = source.clone();
    grants.grant("bench.customer.file", move |args| {
        let source = file.clone();
        async move { Ok(source.file(customer(&args)?).await?.into()) }
    })?;
    let upstream = source.clone();
    grants.grant("bench.customer.remote", move |args| {
        let source = upstream.clone();
        async move { Ok(source.remote(customer(&args)?).await?.into()) }
    })?;
    Ok(grants)
}
fn customer(args: &[Value]) -> Result<i32> {
    let id = args
        .first()
        .and_then(Value::as_i64)
        .context("Expected customer id")?;
    ensure!(
        args.len() == 1 && (0..4096).contains(&id),
        "Invalid customer"
    );
    Ok(id as i32)
}
