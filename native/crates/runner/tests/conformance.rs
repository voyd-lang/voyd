//! Reuse the executable language manifest and native declarations. No
//! compiler invocations or extra language fixtures live in this crate.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{cell::RefCell, collections::HashSet, fs, path::PathBuf, rc::Rc, time::Duration};
use voyd_runtime::{Action, Grants, Runtime};
use voyd_wasmtime::{Collection, Program};

#[tokio::test]
#[ignore = "npm run test:native prepares the portable fixtures"]
async fn portable() -> Result<()> {
    let dir = PathBuf::from(std::env::var("VOYD_NATIVE_FIXTURES")?);
    let builds: Vec<Value> = serde_json::from_slice(&fs::read(dir.join("builds.json"))?)?;
    let mut totals = [0; 2];
    for b in builds {
        // This one exercises a JS package adapter, outside the native host contract.
        if b["adapter"] == true {
            continue;
        }
        let file = b["file"].as_str().unwrap();
        let program = Program::compile(&fs::read(dir.join(file))?, Collection::Copying)
            .context(file.to_owned())?;
        let cases = b["cases"].as_array().cloned().unwrap_or_else(|| {
            program
                .metadata()
                .tests
                .iter()
                .map(|t| json!({"entryName":t.entry_name,"expect":{"kind":"equals","value":null}}))
                .collect()
        });
        ensure!(!cases.is_empty(), "No executable cases in {file}");
        for case in cases {
            let name = case["entryName"].as_str().unwrap();
            tokio::time::timeout(Duration::from_secs(10), check(&program, &case, name))
                .await
                .with_context(|| format!("Timed out in {file} {name}"))?
                .with_context(|| format!("{file} {name}"))?;
            totals[usize::from(b["mode"] == "optimized")] += 1;
        }
    }
    ensure!(totals[0] != 0 && totals[0] == totals[1]);
    println!(
        "Native Voyd passed {} default and {} optimized cases",
        totals[0], totals[1]
    );
    Ok(())
}
async fn check(program: &Program, case: &Value, name: &str) -> Result<()> {
    let mut grants = Grants::default();
    let trace = Rc::new(RefCell::new(Vec::new()));
    if let Some(effects) = case["host"]["effects"].as_object() {
        for (label, rule) in effects {
            let ids = program
                .metadata()
                .sites
                .iter()
                .filter_map(|s| s.operation.as_ref())
                .filter(|op| op.label == *label || op.label.ends_with(&format!("::{label}")))
                .map(|op| &op.id)
                .collect::<HashSet<_>>();
            ensure!(ids.len() == 1, "Ambiguous grant {label}");
            let label = label.clone();
            let trace = trace.clone();
            let end = rule["action"] == "end";
            let value = rule["value"].clone();
            let cancel = rule["cancelAt"]
                .as_u64()
                .map(|at| (grants.cancellation(), at));
            grants.control(ids.into_iter().next().unwrap(), move |args| {
                trace
                    .borrow_mut()
                    .push(json!({"kind":"effect","args":args,"label":label}));
                if let Some((token, at)) = &cancel
                    && trace.borrow().len() as u64 == *at
                {
                    token.cancel();
                }
                std::future::ready(Ok(if end {
                    Action::End(value.clone())
                } else {
                    Action::Resume(value.clone())
                }))
            })?;
        }
    }
    let runtime = Runtime::new(program.instantiate()?);
    let value = runtime.run(name, &[], grants, None).await;
    let expected = &case["expect"];
    if expected["kind"] == "panic" || expected["kind"] == "cancelled" {
        let error = value.expect_err("Expected failure");
        let error = match error.downcast::<voyd_runtime::CleanupFailure>() {
            Ok(failure) => {
                let expected = expected["suppressed"]
                    .as_array()
                    .context("Unexpected cleanup failure")?;
                assert_eq!(failure.suppressed.len(), expected.len());
                for (err, message) in failure.suppressed.iter().zip(expected) {
                    assert!(format!("{err:#}").contains(message.as_str().unwrap()));
                }
                format!("{:#}", failure.primary)
            }
            Err(error) => {
                ensure!(
                    expected["suppressed"].is_null(),
                    "Missing cleanup failures: {error:#}"
                );
                format!("{error:#}")
            }
        };
        let reason = if expected["kind"] == "cancelled" {
            "cancelled voyd task"
        } else {
            expected["reason"].as_str().unwrap()
        };
        ensure!(error.to_lowercase().contains(reason), "{error}");
    } else {
        let value = value?;
        ensure!(
            value == expected["value"],
            "Expected {expected}, got {value}"
        );
    }
    assert_eq!(
        *trace.borrow(),
        case["interactions"].as_array().cloned().unwrap_or_default()
    );
    Ok(())
}
