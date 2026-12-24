#[path = "generated/voyd_adapter.rs"]
mod bindings;
use anyhow::Result;

struct Wire;

impl bindings::Adapter for Wire {
    fn echo(&self, packet: bindings::EchoArg0) -> Result<bindings::EchoArg0> {
        Ok(packet)
    }

    fn ping(&self) -> Result<()> {
        Ok(())
    }

    fn difference(&self, a: i32, b: i32) -> Result<i32> {
        Ok(a - b)
    }
}

pub fn adapter() -> bindings::Bindings {
    bindings::bind(Wire)
}
