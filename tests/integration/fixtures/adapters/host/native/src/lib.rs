#[path = "../../generated/voyd_adapter.rs"]
mod bindings;
use anyhow::Result;

struct Wire;

impl bindings::Adapter for Wire {
    async fn copy_line(&self) -> Result<()> {
        #[cfg(target_arch = "wasm32")]
        {
            use bindings::{VoydStdInputReadLineResult as Line, host};
            match host::voyd_std_input_read_line().await? {
                Line::Some { value } => host::voyd_std_output_write(format!("{value}\n")).await?,
                Line::None => anyhow::bail!("End of input"),
            }
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
            let mut lines = BufReader::new(tokio::io::stdin()).lines();
            let line = lines
                .next_line()
                .await?
                .ok_or_else(|| anyhow::anyhow!("End of input"))?;
            let mut output = tokio::io::stdout();
            output.write_all(format!("{line}\n").as_bytes()).await?;
            output.flush().await?;
        }
        Ok(())
    }

    async fn delayed(&self, n: i32) -> Result<i32> {
        #[cfg(target_arch = "wasm32")]
        {
            let before = bindings::host::voyd_std_time_monotonic_now().await?;
            bindings::host::voyd_std_time_sleep(if n < 0 { 30000 } else { 1 }).await?;
            let after = bindings::host::voyd_std_time_monotonic_now().await?;
            anyhow::ensure!(after >= before, "Clock went backwards");
        }
        #[cfg(not(target_arch = "wasm32"))]
        tokio::time::sleep(std::time::Duration::from_millis(if n < 0 {
            30000
        } else {
            1
        }))
        .await;
        Ok(n + 2)
    }

    fn double_ids(&self, values: Vec<i32>) -> Result<Vec<i32>> {
        Ok(values.into_iter().map(|v| v * 2).collect())
    }

    fn mark(&self, value: bindings::MarkArg0) -> Result<bindings::MarkArg0> {
        Ok(value)
    }

    fn echo(&self, packet: bindings::EchoArg0) -> Result<bindings::EchoArg0> {
        Ok(packet)
    }

    fn reply(&self, data: bindings::ReplyArg0) -> Result<bindings::ReplyArg0> {
        Ok(data)
    }

    fn ping(&self) -> Result<()> {
        Ok(())
    }

    fn mirror(&self, data: Vec<u8>) -> Result<Vec<u8>> {
        Ok(data)
    }

    fn map(&self, mut data: Vec<i64>) -> Result<Vec<i64>> {
        data.reverse();
        Ok(data)
    }

    fn difference(&self, a: i32, b: i32) -> Result<i32> {
        anyhow::ensure!(a >= b, "negative difference");
        Ok(a - b)
    }
}

pub fn adapter() -> bindings::Bindings {
    bindings::bind(Wire)
}
