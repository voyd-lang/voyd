#[path = "../../generated/voyd_adapter.rs"]
mod bindings;
use anyhow::Result;
use bindings::ReverseArg0Item as Row;

struct Values;

impl bindings::Adapter for Values {
    fn increment(&self, value: i32) -> Result<i32> {
        Ok(value + 1)
    }

    fn invert(&self, mut data: Vec<u8>) -> Result<Vec<u8>> {
        for byte in &mut data {
            *byte = !*byte;
        }
        Ok(data)
    }

    fn reverse(&self, mut rows: Vec<Row>) -> Result<Vec<Row>> {
        rows.reverse();
        Ok(rows)
    }
}

pub fn adapter() -> bindings::Bindings {
    bindings::bind(Values)
}
