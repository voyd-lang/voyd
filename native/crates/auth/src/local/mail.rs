//! Executable hooks are trusted configuration. No address or code is used as
//! an argument, shell command, file name, environment variable or HTTP response.
use crate::Context;
use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    runtime::Builder,
    time::timeout,
};

pub(super) fn deliver(ctx: &Context, message: Value) -> Result<()> {
    #[cfg(test)]
    if ctx.config["mailer"].is_null() {
        OUTBOX.with_borrow_mut(|outbox| outbox.push(message));
        return Ok(());
    }
    run_hook(ctx, "mailer", message, false)?;
    Ok(())
}

pub(super) fn resolve(ctx: &Context, identifier: &str) -> Result<Option<String>> {
    if let Some(email) = super::normalize_email(identifier) {
        return Ok(Some(email));
    }
    if ctx.config["identifierResolver"].is_null()
        || identifier.is_empty()
        || identifier.len() > 254
        || identifier.contains('@')
        || identifier.chars().any(char::is_control)
    {
        return Ok(None);
    }
    let response = run_hook(
        ctx,
        "identifierResolver",
        json!({ "identifier":identifier }),
        true,
    )?;
    let email: Option<String> = serde_json::from_slice(&response)?;
    Ok(email.as_deref().and_then(super::normalize_email))
}

// Drive the pipes on the blocking worker. The listener's runtime can stop
// independently, even while this worker waits for a delivery hook.
fn run_hook(ctx: &Context, name: &str, input: Value, capture: bool) -> Result<Vec<u8>> {
    let path = Path::new(crate::field(&ctx.config, name)?);
    ensure!(path.is_absolute(), "Expected an absolute hook path");
    #[cfg(windows)]
    ensure!(
        path.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")),
        "Expected an executable"
    );
    let mut message = serde_json::to_vec(&input)?;
    message.push(b'\n');
    let run = async {
        let mut child = Command::new(path)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .stdin(Stdio::piped())
            .stdout(if capture {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        child.stdin.take().unwrap().write_all(&message).await?;
        let mut output = Vec::new();
        if let Some(pipe) = child.stdout.take() {
            pipe.take(1025).read_to_end(&mut output).await?;
            ensure!(output.len() <= 1024, "Oversized identifier resolver reply");
        }
        ensure!(child.wait().await?.success(), "Auth hook failed");
        Ok(output)
    };
    Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async { timeout(Duration::from_secs(10), run).await? })
}

#[cfg(test)]
thread_local! {
    pub(super) static OUTBOX: std::cell::RefCell<Vec<Value>> = const { std::cell::RefCell::new(Vec::new()) };
}
