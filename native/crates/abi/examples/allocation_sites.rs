//! Find instruction boundaries for the disposable compiler allocation probe.
//! Use the workspace Wasm decoder so that data, immediates and custom sections
//! cannot be mistaken for instructions.
use anyhow::Result;
use std::io::{self, Read};
use wasmparser::{Operator::*, Parser, Payload};

fn main() -> Result<()> {
    let mut wasm = Vec::new();
    io::stdin().read_to_end(&mut wasm)?;
    let mut sites = Vec::new();
    for payload in Parser::new(0).parse_all(&wasm) {
        if let Payload::CodeSectionEntry(body) = payload? {
            let mut ops = body.get_operators_reader()?;
            while !ops.eof() {
                let name = match ops.read()? {
                    StructNew { .. } => "struct.new",
                    StructNewDefault { .. } => "struct.new_default",
                    ArrayNew { .. } => "array.new",
                    ArrayNewFixed { .. } => "array.new_fixed",
                    ArrayNewDefault { .. } => "array.new_default",
                    ArrayNewData { .. } => "array.new_data",
                    ArrayNewElem { .. } => "array.new_elem",
                    _ => continue,
                };
                sites.push((ops.original_position(), name));
            }
        }
    }
    serde_json::to_writer(io::stdout().lock(), &sites)?;
    Ok(())
}
