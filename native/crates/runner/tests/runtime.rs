//! The runtime/adapter program is shared with the JS integration and
//! standalone Wasmtime drivers.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    path::PathBuf,
    rc::Rc,
    time::Duration,
};
use tokio::sync::Notify;
use voyd_runner::{Action, Adapter, Collection, Grants, Program, Registry, Runtime, VoydExit};

#[tokio::test]
#[ignore = "npm run test:native compiles runtime/src/main.voyd"]
async fn runtime() -> Result<()> {
    let dir = PathBuf::from(std::env::var("VOYD_NATIVE_FIXTURES")?);
    for mode in ["debug", "optimized"] {
        let wasm = std::fs::read(dir.join(format!("adapter.{mode}.wasm")))?;
        for collector in [Collection::Copying, Collection::Deferred] {
            let p = Program::compile(&wasm, collector)?;
            for (name, args, expected) in [
                ("constant_shared", vec![], json!(42)),
                ("descendants", vec![json!(1024)], json!(42)),
                ("inherited", vec![json!(false)], json!(42)),
                ("isolated", vec![], json!(42)),
                ("observed", vec![], json!("child failed")),
                ("detached", vec![], json!(42)),
                ("cancel_on_return", vec![json!(true)], json!(true)),
                ("cancel_on_return", vec![json!(false)], json!(true)),
                ("self_action", vec![json!(true)], json!("cancelled")),
                (
                    "self_action",
                    vec![json!(false)],
                    json!("Task cannot wait on itself"),
                ),
                ("shared_panic", vec![], json!(42)),
            ] {
                let got = run(&p, name, &args, Grants::default())
                    .await
                    .with_context(|| name.to_string())?;
                assert_eq!(got, expected, "{mode} {name} {args:?}");
            }
            for (name, args, reason) in [
                ("inherited", vec![json!(true)], "Inherited handler"),
                ("unobserved", vec![], "child failed"),
                ("terminal", vec![], "No handler granted"),
                ("via_adapter", vec![], "native package adapter"),
            ] {
                fails(run(&p, name, &args, Grants::default()).await, reason);
            }
            signals(&p).await?;
            adapters(&p, &std::fs::read(dir.join("generated/contract.json"))?).await?;
            cancelled_response(&p).await?;
            for cancel in [false, true] {
                observers(&p, cancel).await?;
            }
            for name in [
                "installed_access",
                "blocked_sibling",
                "end_waiting",
                "pending",
            ] {
                cancellation(&p, name)
                    .await
                    .with_context(|| name.to_owned())?;
            }
        }
    }
    Ok(())
}
async fn run(p: &Program, name: &str, args: &[Value], grants: Grants) -> Result<Value> {
    let app = Runtime::new(p.instantiate()?);
    tokio::time::timeout(Duration::from_secs(4), app.run(name, args, grants, None))
        .await
        .with_context(|| format!("timeout in {name}"))?
}
fn fails(result: Result<Value>, message: &str) {
    let err = result.unwrap_err();
    assert!(
        format!("{err:#}").contains(message),
        "expected {message}, got {err:#}"
    );
}

async fn signals(p: &Program) -> Result<()> {
    for detached in [true, false] {
        let mut grants = Grants::default();
        grants.exit()?;
        let lines = Rc::new(RefCell::new(Vec::new()));
        let output = lines.clone();
        grants.grant_sync("voyd.std.stderr.write", move |args| {
            output
                .borrow_mut()
                .push(args[0].as_str().unwrap().to_owned());
            Ok(Value::Null)
        })?;
        let exit = run(p, "exit_child", &[json!(detached)], grants)
            .await
            .unwrap_err();
        assert_eq!(exit.downcast::<VoydExit>()?.0, -7);
        lines.borrow_mut().sort();
        assert_eq!(*lines.borrow(), ["child\n", "owner\n"]);
    }
    let mut exit = Grants::default();
    exit.exit()?;
    fails(run(p, "exit_failure", &[], exit).await, "release failed");
    let mut grants = Grants::default();
    grants.grant("database.query", |_| async { Ok(json!(8)) })?;
    grants.grant_sync("database.lookup", |_| Ok(json!(10)))?;
    ensure!(
        grants
            .grant_sync("database.lookup", |_| Ok(json!(0)))
            .is_err()
    );
    assert_eq!(run(p, "forwarded", &[], grants.clone()).await?, 42);
    assert_eq!(run(p, "abandon", &[], grants.clone()).await?, 14);
    assert_eq!(run(p, "cancel_after_sibling", &[], grants).await?, true);
    let mut clock = Grants::default();
    clock.clock()?;
    assert_eq!(run(p, "cancel_child", &[], clock).await?, 1);
    let mut invalid = Grants::default();
    invalid.grant("database.query", |_| async { Ok(json!("bad")) })?;
    fails(run(p, "terminal", &[], invalid).await, "TypeMismatch");
    let mut wide = Grants::default();
    wide.grant_sync("format.measure", |args| {
        assert_eq!(args[0], true);
        assert_eq!(args[1], "1152921504606846977");
        assert_eq!(args[2].as_f64().unwrap(), f64::from(1.0f32 / 3.0));
        assert_eq!(args[3].as_f64().unwrap().to_bits(), (-0.0f64).to_bits());
        Ok(args[1].clone())
    })?;
    let args = [
        json!(true),
        json!("1152921504606846977"),
        json!(1.0 / 3.0),
        json!(-0.0),
    ];
    assert_eq!(run(p, "measure", &args, wide).await?, args[1]);
    Ok(())
}

// The parent cancels its child after completing the child's pending
// operation, but before delivery. A stale End must never win this race.
async fn cancelled_response(p: &Program) -> Result<()> {
    let mut grants = Grants::default();
    let seen = Rc::new(RefCell::new(Vec::new()));
    let log = seen.clone();
    let ready = Rc::new(Notify::new());
    let gate = ready.clone();
    grants.control("database.query", move |args| {
        log.borrow_mut().push(args[0].clone());
        let gate = gate.clone();
        async move {
            gate.notified().await;
            Ok(Action::End(json!(7)))
        }
    })?;
    let log = seen.clone();
    grants.grant_sync("database.lookup", move |args| {
        log.borrow_mut().push(args[0].clone());
        if args[0] == 2 {
            ready.notify_one();
        }
        Ok(json!(0))
    })?;
    assert_eq!(run(p, "cancelled_response", &[], grants).await?, 42);
    assert_eq!(*seen.borrow(), vec![json!(1), json!(2), json!(3)]);
    Ok(())
}

async fn observers(p: &Program, cancel: bool) -> Result<()> {
    let mut grants = Grants::default();
    let ready = Rc::new(Notify::new());
    let gate = ready.clone();
    grants.grant("database.query", move |_| {
        let gate = gate.clone();
        async move {
            gate.notified().await;
            Ok(json!(0))
        }
    })?;
    grants.grant_sync("database.lookup", move |_| {
        ready.notify_one();
        Ok(json!(0))
    })?;
    let result = run(p, "sibling_observer", &[json!(cancel)], grants).await;
    if cancel {
        fails(result, "child failed")
    } else {
        assert_eq!(result?, 42)
    }
    Ok(())
}

struct Pending(Rc<Cell<usize>>);
impl Drop for Pending {
    fn drop(&mut self) {
        self.0.set(self.0.get() + 1)
    }
}
async fn cancellation(p: &Program, name: &str) -> Result<()> {
    let mut grants = Grants::default();
    let drops = Rc::new(Cell::new(0));
    let counter = drops.clone();
    let seen = Rc::new(RefCell::new(Vec::new()));
    let log = seen.clone();
    let started = Rc::new(Notify::new());
    let ready = started.clone();
    grants.control("database.query", move |args| {
        let guard = counter.clone();
        let started = ready.clone();
        log.borrow_mut().push(args[0].clone());
        async move {
            if args[0] == 9 {
                return Ok(Action::End(json!(42)));
            }
            let _pending = Pending(guard);
            started.notify_one();
            std::future::pending().await
        }
    })?;
    grants.grant_sync("database.lookup", |_| Ok(json!(1)))?;
    if name == "pending" {
        let app = Runtime::new(p.instantiate()?);
        let active = app.run(name, &[], grants, None);
        tokio::select! {
            _=started.notified()=>{},
            result=active=>anyhow::bail!("Expected blocked run, got {result:?}"),
            _=tokio::time::sleep(Duration::from_secs(3))=>anyhow::bail!("Task did not start"),
        }
        // A cancelled guest stack must not poison later calls on this instance.
        assert_eq!(
            app.run("shared_panic", &[], Grants::default(), None)
                .await?,
            42
        );
    } else {
        let result = run(p, name, &[], grants).await;
        if name == "blocked_sibling" {
            fails(result, "child failed")
        } else {
            assert_eq!(result?, 42)
        }
        if name == "installed_access" {
            assert_eq!(*seen.borrow(), vec![json!(41)]);
        }
    }
    assert_eq!(drops.get(), 1, "{name}");
    Ok(())
}

async fn adapters(p: &Program, contract: &[u8]) -> Result<()> {
    const ID: &str = "tests:runtime/math@1";
    let calls = Rc::new(Cell::new(0));
    let bind = |fail: bool| {
        let calls = calls.clone();
        Adapter::new(
            contract,
            vec![(
                ID,
                "triple",
                Box::new(move |args| {
                    ensure!(!fail, "adapter failed");
                    Ok(json!(args[0].as_i64().unwrap() * 3))
                }),
            )],
            vec![(
                ID,
                "remote",
                Box::new(move |args| {
                    calls.set(calls.get() + 1);
                    Box::pin(async move {
                        tokio::task::yield_now().await;
                        Ok(json!(args[0].as_i64().unwrap() * 2))
                    })
                }),
            )],
        )
    };
    let mut registry = Registry::default();
    registry.install(bind(false)?, &[ID])?;
    ensure!(registry.install(bind(false)?, &[ID]).is_err());
    registry.check(p.metadata())?;
    let mut grants = Grants::default();
    registry.grant(&mut grants.adapters, ID, Default::default())?;
    fails(
        run(p, "via_adapter", &[], grants.clone()).await,
        "External function denied",
    );
    assert_eq!(calls.get(), 0);
    registry.grant(
        &mut grants.adapters,
        ID,
        voyd_runtime::AdapterGrant {
            functions: Some(&["remote".into()]),
            capabilities: &["voyd.tests.database".into()],
            ..Default::default()
        },
    )?;
    assert_eq!(run(p, "via_adapter", &[], grants).await?, 42);
    assert_eq!(calls.get(), 1);

    let mut registry = Registry::default();
    registry.install(bind(true)?, &[ID])?;
    let mut grants = Grants::default();
    registry.grant(&mut grants.adapters, ID, Default::default())?;
    grants.grant("database.query", |_| async {
        tokio::task::yield_now().await;
        Ok(json!(42))
    })?;
    assert_eq!(run(p, "adapter_failure", &[], grants).await?, 42);
    cancel_adapter(p, contract).await?;
    Ok(())
}

async fn cancel_adapter(p: &Program, contract: &[u8]) -> Result<()> {
    const ID: &str = "tests:runtime/math@1";
    let started = Rc::new(Notify::new());
    let ready = started.clone();
    let drops = Rc::new(Cell::new(0));
    let counter = drops.clone();
    let adapter = Adapter::new(
        contract,
        vec![(ID, "triple", Box::new(|_| Ok(json!(21))))],
        vec![(
            ID,
            "remote",
            Box::new(move |_| {
                let guard = Pending(counter.clone());
                ready.notify_one();
                Box::pin(async move {
                    let _guard = guard;
                    std::future::pending().await
                })
            }),
        )],
    )?;
    let mut registry = Registry::default();
    registry.install(adapter, &[ID])?;
    let mut grants = Grants::default();
    registry.grant(&mut grants.adapters, ID, Default::default())?;
    registry.grant(
        &mut grants.adapters,
        ID,
        voyd_runtime::AdapterGrant {
            functions: Some(&["remote".into()]),
            capabilities: &["voyd.tests.database".into()],
            ..Default::default()
        },
    )?;
    let app = Runtime::new(p.instantiate()?);
    let active = app.run("via_adapter", &[], grants, None);
    tokio::select! {
        _ = started.notified() => {},
        result = active => anyhow::bail!("Expected pending adapter, got {result:?}"),
        _ = tokio::time::sleep(Duration::from_secs(3)) => anyhow::bail!("Adapter did not start"),
    }
    // Cancellation must release the native future and its grant scope,
    // including after a synchronous provider initialized a shared constant.
    assert_eq!(drops.get(), 1);
    fails(
        app.run("via_adapter", &[], Grants::default(), None).await,
        "Missing native package adapter",
    );
    assert_eq!(
        app.run("shared_panic", &[], Grants::default(), None)
            .await?,
        42
    );
    Ok(())
}
