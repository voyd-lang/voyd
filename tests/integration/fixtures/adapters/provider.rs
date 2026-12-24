#[path = "generated/voyd_adapter.rs"]
mod bindings;
use anyhow::Result;

struct Wire;

impl bindings::Adapter for Wire {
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
