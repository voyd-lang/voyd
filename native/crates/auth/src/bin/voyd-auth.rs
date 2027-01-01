//! Private child of the Node host. Native servers use the same library in process.
//! The first frame contains host configuration. Further frames carry independent
//! requests and may complete out of order. Never log a request or credential.
use anyhow::{Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};
use tokio::{sync::mpsc, task::JoinSet};
use voyd_auth::AuthService;

#[derive(Deserialize)]
struct Invocation {
    id: u64,
    request: String,
}

fn main() -> std::process::ExitCode {
    if run().is_ok() {
        std::process::ExitCode::SUCCESS
    } else {
        std::process::ExitCode::FAILURE
    }
}

fn run() -> Result<()> {
    let mut config = read_frame()?.ok_or_else(|| anyhow::anyhow!("missing configuration"))?;
    let service = AuthService::open(config["config"].take())?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    respond(0, Some(json!({"result":{}})))?;
    runtime.block_on(serve(service))
}

async fn serve(service: AuthService) -> Result<()> {
    let (tx, mut rx) = mpsc::channel(32);
    std::thread::spawn(move || {
        while let Ok(Some(value)) = read_frame() {
            let Ok(invocation) = serde_json::from_value::<Invocation>(value) else {
                break;
            };
            if tx.blocking_send(invocation).is_err() {
                break;
            }
        }
    });
    let mut jobs = JoinSet::new();
    loop {
        tokio::select! {
            Some(result) = jobs.join_next(), if !jobs.is_empty() => result??,
            request = rx.recv(), if jobs.len() < 32 => {
                let Some(Invocation {id, request}) = request else { break };
                let service = service.clone();
                jobs.spawn(async move {
                    // A malformed payload must fail only its own call. For example,
                    // JS can encode unpaired surrogates which Rust cannot represent.
                    let reply = match serde_json::from_str(&request) {
                        Ok(value) => service.handle(value).await.ok(),
                        Err(_) => Some(json!({"result":{"$variant":"Err","error":{"$variant":"Forbidden"}}})),
                    };
                    respond(id, reply)
                });
            }
        }
    }
    while let Some(result) = jobs.join_next().await {
        result??;
    }
    Ok(())
}

fn read_frame() -> Result<Option<Value>> {
    let mut frame = Vec::new();
    let bytes = io::stdin()
        .lock()
        .take(2 * 1024 * 1024)
        .read_until(b'\n', &mut frame)?;
    if bytes == 0 {
        return Ok(None);
    }
    ensure!(frame.last() == Some(&b'\n'), "invalid frame");
    Ok(Some(serde_json::from_slice(&frame)?))
}

fn respond(id: u64, reply: Option<Value>) -> Result<()> {
    let mut output = io::stdout().lock();
    serde_json::to_writer(&mut output, &json!({"id":id, "reply":reply}))?;
    output.write_all(b"\n")?;
    output.flush()?;
    Ok(())
}
