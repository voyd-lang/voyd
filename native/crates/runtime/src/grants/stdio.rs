//! Binary pipelines and line input share the host streams. A cancelled read
//! must not keep a run alive, so blocking calls stay off Tokio's joined pool.
use super::Grants;
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::{
    io::{self, BufRead, Write},
    sync::mpsc,
};
use tokio::sync::oneshot;
use voyd_abi::data;

pub(super) enum Input {
    Line,
    Bytes(i32),
}

pub(super) type Requests<T> = mpsc::Sender<(T, oneshot::Sender<Result<Value>>)>;

impl Grants {
    pub fn input(&mut self) -> Result<()> {
        let reader = self.stdin()?;
        self.grant("voyd.std.input.read_line", move |_| {
            request(&reader, Ok(Input::Line))
        })
    }

    /// Unstable. Grant bounded binary reads independently from line input.
    pub fn input_bytes(&mut self) -> Result<()> {
        let reader = self.stdin()?;
        self.grant("voyd.std.input.read_bytes", move |args| {
            let max = args
                .first()
                .context("Expected read size")
                .and_then(|v| data::i32_value(v, "$"));
            request(&reader, max.map(Input::Bytes))
        })
    }

    fn stdin(&mut self) -> Result<Requests<Input>> {
        if let Some(reader) = &self.stdin {
            return Ok(reader.clone());
        }
        // Acquire the shared stdin lock only for a read, never while idle.
        let reader = worker("voyd-stdin", |op| read(&mut io::stdin().lock(), op))?;
        self.stdin = Some(reader.clone());
        Ok(reader)
    }

    /// Unstable. Grant raw byte writes independently from text output.
    pub fn output_bytes(&mut self) -> Result<()> {
        self.write_bytes_to(io::stdout())
    }

    /// Unstable. Wait for the entire chunk before the next guest write.
    pub fn write_bytes_to(&mut self, mut writer: impl Write + Send + 'static) -> Result<()> {
        let output = worker("voyd-stdout", move |bytes: Vec<u8>| {
            Ok(
                match writer.write_all(&bytes).and_then(|()| writer.flush()) {
                    Ok(()) => json!({"$variant":"Ok", "value": bytes.len()}),
                    Err(_) => error("EIO", "Could not write standard output"),
                },
            )
        })?;
        self.grant("voyd.std.output.write_bytes", move |args| {
            let bytes = args
                .first()
                .context("Expected bytes")
                .and_then(|v| data::bytes(v, "$"));
            request(&output, bytes)
        })
    }
}

fn read(reader: &mut impl BufRead, op: Input) -> Result<Value> {
    match op {
        Input::Line => {
            let mut line = Vec::new();
            if reader.read_until(b'\n', &mut line)? == 0 {
                return Ok(json!({"$variant":"None"}));
            }
            if line.last() == Some(&b'\n') {
                line.pop();
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
            }
            Ok(json!({"$variant":"Some", "value":String::from_utf8_lossy(&line)}))
        }
        Input::Bytes(max) => {
            if max <= 0 {
                return Ok(error("EINVAL", "Expected a positive read size"));
            }
            let mut bytes = vec![0; (max as usize).min(65536)];
            let value = loop {
                match reader.read(&mut bytes) {
                    Ok(0) => break json!({"$variant":"None"}),
                    Ok(n) => break json!({"$variant":"Some", "value":data::base64(&bytes[..n])}),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => return Ok(error("EIO", "Could not read standard input")),
                }
            };
            Ok(json!({"$variant":"Ok", "value":value}))
        }
    }
}

fn error(code: &str, message: &str) -> Value {
    json!({"$variant":"Err", "error":{"code":code, "message":message}})
}

fn worker<T: Send + 'static>(
    name: &str,
    mut run: impl FnMut(T) -> Result<Value> + Send + 'static,
) -> Result<Requests<T>> {
    let (send, receive) = mpsc::channel::<(T, oneshot::Sender<Result<Value>>)>();
    std::thread::Builder::new()
        .name(name.into())
        .spawn(move || {
            for (op, reply) in receive {
                if !reply.is_closed() {
                    let _ = reply.send(run(op));
                }
            }
        })?;
    Ok(send)
}

fn request<T>(sender: &Requests<T>, op: Result<T>) -> impl Future<Output = Result<Value>> + use<T> {
    let (answer, reply) = oneshot::channel();
    let sent = op.and_then(|op| {
        sender
            .send((op, answer))
            .map_err(|_| anyhow::anyhow!("Stream closed"))
    });
    async move {
        sent?;
        reply.await?
    }
}
