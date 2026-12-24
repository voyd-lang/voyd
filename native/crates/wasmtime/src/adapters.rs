//! Reenter the caller through its public accessors only. The import uses
//! Wasmtime's caller root scope so its result stays live through the return.
use crate::bindings::{Bindings, Local, Turn};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::rc::Rc;
use voyd_abi::Metadata;
use voyd_runtime::Adapters;
use wasmtime::{Caller, Instance, StoreContextMut};

#[derive(Default)]
pub struct State {
    pub link: Option<Rc<Link>>,
    pub active: Option<Adapters>,
}

pub struct Link {
    pub owner: Rc<()>,
    pub instance: Instance,
    pub api: Bindings,
    pub meta: Rc<Metadata>,
}

impl Link {
    pub fn turn<'a>(&'a self, roots: StoreContextMut<'a, State>) -> Turn<'a> {
        Turn {
            roots,
            owner: &self.owner,
            api: &self.api,
            meta: &self.meta,
            instance: self.instance,
        }
    }
}

pub fn external(caller: Caller<'_, State>, index: i32, args: Local) -> wasmtime::Result<Local> {
    invoke(caller, index as usize, args).map_err(wasmtime::Error::from_anyhow)
}

fn invoke(caller: Caller<'_, State>, index: usize, args: Local) -> Result<Local> {
    let link = caller
        .data()
        .link
        .clone()
        .context("Adapter call during instantiation")?;
    let access = caller
        .data()
        .active
        .clone()
        .context("Missing adapter invocation scope")?;
    let site = link.meta.site(index)?;
    let f = link.meta.external(index)?;
    let op = site
        .operation
        .as_ref()
        .context("Missing adapter operation")?;
    let run = || {
        let handler = access.synchronous(f)?;
        let mut turn = link.turn(caller.into());
        let values = turn.decode_arguments(args, op)?;
        turn.encode_adapter(&op.result, &handler(values)?)
    };
    run().with_context(|| format!("{}::{} at {}", f.interface_id, f.function_name, site.span))
}

impl Turn<'_> {
    pub fn decode_arguments(
        &mut self,
        args: Local,
        operation: &voyd_abi::Operation,
    ) -> Result<Vec<Value>> {
        let types = &operation.params;
        ensure!(
            self.len(args)? as usize == types.len(),
            "Unexpected operation arity"
        );
        types
            .iter()
            .enumerate()
            .map(|(i, ty)| {
                let value = self.at((args, i as i32))?;
                if operation.external.is_some() {
                    self.unpack::<true>(ty, value, 0)
                } else {
                    self.decode(ty, value)
                }
            })
            .collect()
    }
}
