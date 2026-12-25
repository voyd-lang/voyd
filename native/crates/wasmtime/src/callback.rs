//! Bind optional callback exports once per registration. The protocol
//! never retries an invocation: a failed handler can have modified state.
use crate::{
    Handle,
    bindings::Turn,
    calls::{as_val, scalar},
    values::native,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Map, Value};
use std::rc::Rc;
use voyd_abi::{
    Signature,
    data::{self, failure, field_path, mismatch},
    scalar::{Input, Lane, Layout, Shape},
};
use voyd_runtime::{Closure, Outcome};
use wasmtime::{Func, Val};

pub struct Callback {
    pub(super) closure: Closure<Handle>,
    pub(super) input: Option<String>,
    owner: Rc<()>,
    pub(super) entry: Option<Entry>,
}

pub(super) struct Entry {
    pub(super) layout: Layout,
    start: Func,
    writers: Vec<Writer>,
    project: Option<Func>,
    suspending: bool,
}

impl Callback {
    pub fn bind(
        t: &mut Turn<'_>,
        closure: Closure<Handle>,
        input: Option<&str>,
        output: &str,
    ) -> Result<Self> {
        let sig = t.meta.function(closure.target)?;
        let args = sig
            .params
            .get(closure.count..)
            .context("Invalid capture count")?;
        ensure!(
            args.len() == usize::from(input.is_some())
                && input.is_none_or(|id| t.meta.canonical(id) == args[0])
                && t.meta.canonical(output) == sig.result,
            "Invalid callback signature"
        );
        let captures = t.local(&closure.captures)?;
        ensure!(
            t.len(captures)? as usize == closure.count,
            "Invalid capture vector"
        );
        let entry = Entry::bind(t, sig, closure.count, input, output)?;
        Ok(Self {
            owner: t.owner.clone(),
            closure,
            input: input.map(str::to_owned),
            entry,
        })
    }
    pub fn check(&self, owner: &Rc<()>) -> Result<()> {
        ensure!(
            Rc::ptr_eq(&self.owner, owner),
            "Callback belongs to another instance"
        );
        Ok(())
    }
}

impl Entry {
    fn bind(
        t: &mut Turn<'_>,
        sig: &Signature,
        count: usize,
        input: Option<&str>,
        output: &str,
    ) -> Result<Option<Self>> {
        let closed = sig.callback.as_ref().filter(|c| {
            c.version == 1 && c.captures == count && !sig.suspending && sig.effects.is_empty()
        });
        let request = sig.request.as_ref().filter(|r| {
            r.version == 1 && r.captures == count && (sig.suspending || closed.is_some())
        });
        let Some(name) = request
            .map(|r| &r.start)
            .or_else(|| closed.and_then(|c| c.scalar.as_ref()))
        else {
            return Ok(None);
        };
        let layout = Layout::derive(t.meta, sig, input, output)?;
        let mut export = |key: &String| {
            t.instance
                .get_func(&mut t.roots, key)
                .with_context(|| format!("Missing callback export {key}"))
        };
        let start = export(name)?;
        let project = request.map(|r| export(&r.project)).transpose()?;
        let batches = request.map(|r| r.writers4.as_slice()).unwrap_or_default();
        ensure!(
            batches.is_empty() || batches.len() == layout.vectors,
            "Invalid batch writer count"
        );
        let writers = request
            .into_iter()
            .flat_map(|r| &r.writers)
            .enumerate()
            .map(|(i, key)| {
                Ok(Writer {
                    single: export(key)?,
                    batch: batches.get(i).map(&mut export).transpose()?,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        ensure!(
            writers.len() == layout.vectors,
            "Invalid vector writer count"
        );
        Ok(Some(Self {
            layout,
            start,
            project,
            writers,
            suspending: sig.suspending,
        }))
    }
    pub fn start(
        &self,
        t: &mut Turn<'_>,
        capture: &Handle,
        args: &[Value],
    ) -> Result<Outcome<Handle>> {
        let layout = &self.layout;
        let mut params = vec![Val::I32(0); 1 + layout.inputs + layout.vectors];
        params[0] = as_val(t.local(capture)?);
        match (&layout.input, args) {
            (None, []) => {}
            (Some(tree), [value]) => fill(
                t,
                tree,
                value,
                &mut params[1..],
                layout.inputs,
                &self.writers,
            )?,
            _ => bail!("Invalid callback arity"),
        }
        self.invoke(t, &params)
    }
    pub fn start_scalars(
        &self,
        t: &mut Turn<'_>,
        capture: &Handle,
        input: &Input,
    ) -> Result<Outcome<Handle>> {
        ensure!(
            input.scalars.len() == self.layout.inputs && input.vectors.len() == self.writers.len(),
            "Invalid callback layout"
        );
        let mut params = Vec::with_capacity(1 + self.layout.inputs + self.layout.vectors);
        params.push(as_val(t.local(capture)?));
        params.extend(input.scalars.iter().map(lane));
        for (index, rows) in input.vectors.iter().enumerate() {
            let width = self.layout.widths[index];
            ensure!(rows.len() % width == 0, "Incomplete callback row");
            let count = rows.len() / width;
            let vector = self.writers[index].write(t, count, width, |_, i, target| {
                for (to, value) in target.iter_mut().zip(&rows[i * width..]) {
                    *to = lane(value);
                }
                Ok(())
            })?;
            params.push(vector);
        }
        self.invoke(t, &params)
    }
    fn invoke(&self, t: &mut Turn<'_>, params: &[Val]) -> Result<Outcome<Handle>> {
        if self.project.is_none() {
            return Ok(Outcome::Done(self.results(t, self.start, params)?));
        }
        let mut result = [Val::I32(0)];
        self.start.call(&mut t.roots, params, &mut result)?;
        let Val::AnyRef(v) = result[0] else {
            bail!("Expected a request result")
        };
        let val = t.eq(v)?;
        t.outcome(val, self.suspending)
    }
    pub fn project(&self, t: &mut Turn<'_>, value: Handle) -> Result<Handle> {
        let Some(project) = self.project else {
            return Ok(value);
        };
        let result = as_val(t.local(&value)?);
        self.results(t, project, &[result])
    }
    fn results(&self, t: &mut Turn<'_>, function: Func, args: &[Val]) -> Result<Handle> {
        let mut results = vec![Val::I32(0); self.layout.results];
        function.call(&mut t.roots, args, &mut results)?;
        Ok(Handle::scalar(output(&self.layout.output, &results)?))
    }
}

struct Writer {
    single: Func,
    batch: Option<Func>,
}

impl Writer {
    fn write(
        &self,
        t: &mut Turn<'_>,
        count: usize,
        width: usize,
        mut read: impl FnMut(&mut Turn<'_>, usize, &mut [Val]) -> Result<()>,
    ) -> Result<Val> {
        let vector = as_val(t.vec(count.try_into()?)?);
        let capacity = if self.batch.is_some() && count >= 4 {
            4
        } else {
            1
        };
        let mut args = vec![Val::I32(0); 2 + width * capacity];
        args[0] = vector;
        let mut i = 0;
        while i < count {
            let (store, size) = match self.batch {
                Some(batch) if count - i >= 4 => (batch, 4),
                _ => (self.single, 1),
            };
            let args = &mut args[..2 + width * size];
            args[1] = Val::I32(i as i32);
            for row in args[2..].chunks_exact_mut(width) {
                read(t, i, row)?;
                i += 1;
            }
            store.call(&mut t.roots, args, &mut [])?;
        }
        Ok(vector)
    }
}

fn lane(value: &Lane) -> Val {
    match value {
        Lane::I32(n) => Val::I32(*n),
        Lane::F32(n) => Val::F32(n.to_bits()),
        Lane::F64(n) => Val::F64(n.to_bits()),
    }
}

// Construct an error path only on failure. Shape-relative paths are
// prefixed on unwind, including the exact array index and source field.
fn at(err: anyhow::Error, prefix: String) -> anyhow::Error {
    match err.downcast::<data::DataError>() {
        Ok(mut data) => {
            data.path.replace_range(..1, &prefix);
            data.into()
        }
        Err(other) => other,
    }
}

fn fill(
    t: &mut Turn<'_>,
    shape: &Shape,
    value: &Value,
    lanes: &mut [Val],
    vectors: usize,
    writers: &[Writer],
) -> Result<()> {
    match shape {
        Shape::Scalar { ty, index } => {
            lanes[*index] = native(ty, value, "$")?.context("Unsupported scalar lane")?;
        }
        Shape::Record(fields) => {
            let obj = value.as_object().ok_or_else(|| mismatch("$"))?;
            for key in obj.keys() {
                if !fields.iter().any(|(k, _)| k == key) {
                    return Err(failure("UnknownField", &field_path("$", key)));
                }
            }
            for (key, child) in fields {
                let v = obj
                    .get(key)
                    .ok_or_else(|| failure("MissingField", &field_path("$", key)))?;
                fill(t, child, v, lanes, vectors, writers)
                    .map_err(|e| at(e, field_path("$", key)))?;
            }
        }
        Shape::Array {
            index,
            element,
            width,
        } => {
            let items = value.as_array().ok_or_else(|| mismatch("$"))?;
            let vector = writers[*index].write(t, items.len(), *width, |t, i, target| {
                fill(t, element, &items[i], target, 0, &[]).map_err(|e| at(e, format!("$[{i}]")))
            })?;
            lanes[vectors + *index] = vector;
        }
    }
    Ok(())
}

fn output(shape: &Shape, values: &[Val]) -> Result<Value> {
    match shape {
        Shape::Scalar { ty, index } => scalar(ty, &values[*index]),
        Shape::Record(fields) => {
            let mut object = Map::with_capacity(fields.len());
            for (name, child) in fields {
                object.insert(name.clone(), output(child, values)?);
            }
            Ok(Value::Object(object))
        }
        Shape::Array { .. } => bail!("Unexpected array in scalar result"),
    }
}
