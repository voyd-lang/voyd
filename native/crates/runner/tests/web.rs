use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{cell::RefCell, path::PathBuf, rc::Rc, time::Duration};
use tokio::sync::{Notify, oneshot};
use voyd_runner::{Collection, Grants, Program, Runtime, Web, WebOptions};

#[tokio::test]
#[ignore = "npm run test:native builds the shared HTTP fixtures"]
async fn web() -> Result<()> {
    let dir = PathBuf::from(std::env::var("VOYD_NATIVE_FIXTURES")?);
    for mode in ["debug", "optimized"] {
        for fixture in ["mismatch", "routes", "views", "payload", "reading"] {
            let file = dir.join(format!("{fixture}.{mode}.wasm"));
            tokio::time::timeout(Duration::from_secs(30), check(file, fixture == "mismatch"))
                .await?
                .with_context(|| format!("{fixture} {mode}"))?;
        }
    }
    Ok(())
}

async fn check(file: PathBuf, mismatch: bool) -> Result<()> {
    let program = Program::compile(&std::fs::read(&file)?, Collection::Copying)?;
    let runtime = Runtime::new(program.instantiate()?);
    let (send, ready) = oneshot::channel();
    let sender = RefCell::new(Some(send));
    let mut startup = Grants::default();
    startup.grant("voyd.test.startup.read", |_| async { Ok(json!("private")) })?;
    let web = Web::new(WebOptions {
        port: Some(0),
        expose_openapi: true,
        max_body_bytes: 256,
        client: Some("export {};".into()),
        listening: Box::new(move |addr| {
            sender.take().unwrap().send(addr).unwrap();
        }),
        request: readers()?,
        ..WebOptions::default()
    });
    let run = runtime.run("main", &[], startup, Some(web.clone()));
    if mismatch {
        let err = run.await.unwrap_err();
        ensure!(
            web.address().is_none() && format!("{err:#}").contains("path parameters"),
            "{err:#}"
        );
        return Ok(());
    }
    let client = async {
        let addr = ready.await?;
        let capacity = runtime.turn(|guest| Ok(guest.heap_capacity()))?;
        ensure!(
            capacity >= 256 * 1024,
            "Only {capacity} bytes of GC heap after binding request handlers"
        );
        let status = tokio::task::spawn_blocking(move || {
            std::process::Command::new("node")
                .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../../.."))
                .args([
                    "--conditions=voyd-source",
                    "--import",
                    "tsx",
                    "scripts/native/web.mjs",
                ])
                .arg(file)
                .arg(format!("http://{addr}"))
                .status()
        })
        .await??;
        ensure!(status.success(), "HTTP differential test failed");
        web.stop();
        Ok::<_, anyhow::Error>(())
    };
    let (v, _) = tokio::try_join!(run, client)?;
    ensure!(v.is_null());
    Ok(())
}

struct Pending(Rc<Notify>);
impl Drop for Pending {
    fn drop(&mut self) {
        self.0.notify_one()
    }
}
fn readers() -> Result<Grants> {
    let mut grants = Grants::default();
    let started = Rc::new(Notify::new());
    let dropped = Rc::new(Notify::new());
    grants.grant("voyd.test.user-reader.read", move |args| {
        let (started, dropped) = (started.clone(), dropped.clone());
        async move {
            let id = args
                .first()
                .and_then(Value::as_i64)
                .context("Expected id")?;
            match id {
                300 => bail!("child read failed"),
                1001 => {
                    let _pending = Pending(dropped);
                    started.notify_one();
                    std::future::pending::<()>().await;
                }
                1002 => started.notified().await,
                1003 => dropped.notified().await,
                _ => tokio::task::yield_now().await,
            }
            Ok(json!(id))
        }
    })?;
    Ok(grants)
}
