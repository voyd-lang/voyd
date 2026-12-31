use crate::{
    Callback, Guest,
    bindings::{Local, Turn},
    values::{decimal, native},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;
use std::rc::Rc;
use voyd_abi::{Metadata, kind, outcome_status, task_status};
use voyd_runtime::{Closure, Machine, Outcome, Reply, TaskId};
use wasmtime::{AsContext, EqRef, ExternRef, OwnedRooted, Val};

#[derive(Clone, Default)]
pub struct Handle {
    root: Option<(Rc<()>, OwnedRooted<EqRef>)>,
    // A direct scalar result need not have a guest boxing export at all.
    scalar: Option<Value>,
}

impl Handle {
    pub(super) fn scalar(v: Value) -> Self {
        Self {
            root: None,
            scalar: Some(v),
        }
    }
}

impl Machine for Guest {
    type Callback = Callback;
    fn with_adapters<T>(
        &mut self,
        adapters: &voyd_runtime::Adapters,
        turn: impl FnOnce(&mut Self) -> Result<T>,
    ) -> Result<T> {
        let previous = self.store.data_mut().active.replace(adapters.clone());
        let answer = turn(self);
        self.store.data_mut().active = previous;
        answer
    }
    fn bind(
        &mut self,
        closure: Closure<Handle>,
        input: Option<&str>,
        output: &str,
    ) -> Result<Callback> {
        let callback = self.turn(|t| Callback::bind(t, closure, input, output))?;
        // Bound handlers keep their captures alive across requests. A small
        // copying heap can collect on every call without deciding to grow.
        // Leave growth to Wasmtime if the host declines this reservation.
        const CALLBACK_HEAP_BYTES: usize = 256 * 1024;
        let extra = CALLBACK_HEAP_BYTES.saturating_sub(self.heap_capacity());
        if extra > 0 {
            let _ = self.store.gc_heap_grow(extra as u64);
        }
        Ok(callback)
    }
    fn begin(&mut self, callback: &Callback, args: &[Value]) -> Result<Outcome<Handle>> {
        callback.check(&self.link.owner)?;
        match &callback.entry {
            Some(entry) => self.transfer(|t| entry.start(t, &callback.closure.captures, args)),
            None => self.apply(&callback.closure, args, callback.input.as_deref()),
        }
    }
    fn scalar_layout(callback: &Callback) -> Option<&voyd_abi::scalar::Layout> {
        Some(&callback.entry.as_ref()?.layout)
    }
    fn begin_scalars(
        &mut self,
        callback: &Callback,
        input: &voyd_abi::scalar::Input,
    ) -> Result<Outcome<Handle>> {
        callback.check(&self.link.owner)?;
        let entry = callback.entry.as_ref().context("Missing scalar entry")?;
        self.transfer(|t| entry.start_scalars(t, &callback.closure.captures, input))
    }
    fn project(&mut self, callback: &Callback, value: Handle) -> Result<Handle> {
        callback.check(&self.link.owner)?;
        match &callback.entry {
            Some(entry) => self.turn(|t| entry.project(t, value)),
            None => Ok(value),
        }
    }
    type Handle = Handle;
    #[cfg(feature = "components")]
    fn begin_adapter(
        &mut self,
        binding: &dyn std::any::Any,
        site: usize,
        token: &Handle,
    ) -> Result<voyd_runtime::AdapterStep<Self>> {
        let method = binding
            .downcast_ref::<crate::portable::Method>()
            .context("Invalid component method")?;
        self.turn(|t| {
            let v = t.local(token)?;
            let args = t.args(v)?;
            method.start(t, site, args)
        })
    }
    fn metadata(&self) -> Rc<Metadata> {
        self.link.meta.clone()
    }
    fn start(&mut self, entry: &str, args: &[Value]) -> Result<Outcome<Handle>> {
        self.transfer(|t| {
            let sig = t.meta.entry(entry)?;
            ensure!(
                args.len() == sig.params.len(),
                "Entry {entry} expects {} arguments",
                sig.params.len()
            );
            let name = sig.wasm_name.as_deref().unwrap_or(entry);
            let f = t
                .instance
                .get_func(&mut t.roots, name)
                .context("Invalid public function")?;
            let mut params = Vec::new();
            for (id, value) in sig.params.iter().zip(args) {
                params.push(match native(id, value, "$")? {
                    Some(val) => val,
                    None => as_val(t.encode(id, value)?),
                });
            }
            // A diverging entry can suspend or trap but never transfers a result.
            if sig.result != "never" {
                t.meta.check_data(&sig.result)?;
            }
            let mut result = [Val::I32(0)];
            let count =
                usize::from(sig.suspending || !matches!(sig.result.as_str(), "void" | "never"));
            f.call(&mut t.roots, &params, &mut result[..count])?;
            if count == 0 {
                return Ok(Outcome::Done(Handle::default()));
            }
            if let Val::AnyRef(v) = result[0] {
                let raw = t.eq(v)?;
                return t.outcome(raw, sig.suspending);
            }
            ensure!(!sig.suspending, "Invalid suspended result");
            let scalar = scalar(&sig.result, &result[0])?;
            Ok(Outcome::Done(Handle {
                root: None,
                scalar: Some(scalar),
            }))
        })
    }
    fn apply(
        &mut self,
        closure: &Closure<Handle>,
        args: &[Value],
        input_shape: Option<&str>,
    ) -> Result<Outcome<Handle>> {
        self.transfer(|t| {
            let sig = t.meta.function(closure.target)?;
            let captures = t.local(&closure.captures)?;
            let n = t.len(captures)? as usize;
            ensure!(
                n == closure.count && n + args.len() == sig.params.len(),
                "Invalid closure arity"
            );
            let vector = if args.is_empty() {
                captures
            } else {
                let vector = t.vec(sig.params.len().try_into()?)?;
                for i in 0..n as i32 {
                    let v = t.at((captures, i))?;
                    t.put((vector, i, v))?;
                }
                for (i, v) in args.iter().enumerate() {
                    let ty = &sig.params[n + i];
                    let shape = input_shape.unwrap_or(ty);
                    ensure!(t.meta.canonical(shape) == ty, "Unexpected request shape");
                    let value = t.encode(shape, v)?;
                    t.put((vector, (n + i) as i32, value))?;
                }
                vector
            };
            let answer = t.apply((closure.target, vector))?;
            t.outcome(answer, sig.suspending)
        })
    }

    fn typed_value(&mut self, handle: &Handle, ty: &str) -> Result<Value> {
        self.turn(|t| {
            t.meta.check_data(ty)?;
            let v = t.local(handle)?;
            t.unpack::<true>(ty, v, 0)
        })
    }

    fn type_id(&mut self, handle: &Handle) -> Result<String> {
        self.turn(|t| {
            let v = t.local(handle)?;
            let token = t.type_id(v)?;
            Ok(t.meta.name(token)?.to_owned())
        })
    }

    fn value(&mut self, handle: Handle, ty: &str) -> Result<Value> {
        if let Some(raw) = handle.scalar {
            return Ok(raw);
        }
        self.turn(|t| {
            let raw = t.local(&handle)?;
            t.decode(ty, raw)
        })
    }
    fn argument(&mut self, token: &Handle, index: usize, ty: &str) -> Result<Value> {
        self.turn(|t| {
            let arg = t.arg(token, index)?;
            t.decode(ty, arg)
        })
    }
    fn arguments(&mut self, token: &Handle, operation: &voyd_abi::Operation) -> Result<Vec<Value>> {
        self.turn(|t| {
            let v = t.local(token)?;
            let args = t.args(v)?;
            t.decode_arguments(args, operation)
        })
    }
    fn closure(&mut self, token: &Handle, index: usize) -> Result<Closure<Handle>> {
        self.turn(|t| {
            let value = t.arg(token, index)?;
            ensure!(t.kind(value)? == kind::CLOSURE, "Expected a Voyd closure");
            let target = t.target(value)?;
            let captures = t.captures(value)?;
            let count = t.len(captures)? as usize;
            ensure!(
                count <= t.meta.function(target)?.params.len(),
                "Invalid closure captures"
            );
            Ok(Closure {
                target,
                captures: t.keep(captures)?,
                count,
            })
        })
    }
    fn task(&mut self, token: &Handle) -> Result<TaskId> {
        self.turn(|t| {
            let value = t.arg(token, 0)?;
            let host = t.host(value)?.context("Missing task")?;
            host.data(t.roots.as_context())?
                .and_then(|v| v.downcast_ref::<TaskId>())
                .cloned()
                .context("Expected a Voyd task")
        })
    }
    fn fork(&mut self, token: &Handle) -> Result<Outcome<Handle>> {
        self.transfer(|t| {
            let request = t.local(token)?;
            let value = t.fork(request)?;
            t.outcome(value, true)
        })
    }
    fn resume(
        &mut self,
        token: &Handle,
        site: usize,
        answer: Reply<Handle>,
    ) -> Result<Outcome<Handle>> {
        self.transfer(|t| {
            let request = t.local(token)?;
            let site_info = t.meta.site(site)?;
            let ty = &site_info.ty;
            let reply = match answer {
                Reply::Adapter(value) => {
                    ensure!(site_info.op == "external", "Unexpected adapter result");
                    t.local(&value)?
                }
                Reply::Data(data) if site_info.op == "external" => {
                    let op = site_info
                        .operation
                        .as_ref()
                        .context("Missing adapter operation")?;
                    t.encode_adapter(&op.result, &data)?
                }
                Reply::Data(data) => t.encode(ty, &data)?,
                Reply::Task(id) => {
                    let object = ExternRef::new(&mut t.roots, id)?;
                    t.opaque((t.meta.token(ty)?, Some(object)))?
                }
                Reply::Joined { status, value } => {
                    let result = t.local(&value)?;
                    t.task_result((site as i32, status, result))?
                }
                Reply::Failed(error) => {
                    let message = t.encode("String", &Value::String(error))?;
                    t.task_result((site as i32, task_status::ERROR, message))?
                }
            };
            let next = t.resume((request, reply))?;
            t.outcome(next, true)
        })
    }
    fn cancel_after(&mut self, token: &Handle) -> Result<()> {
        self.turn(|t| {
            let request = t.local(token)?;
            t.cancel_after(request)
        })
    }
    fn abandon(&mut self, token: &Handle) -> Result<Outcome<Handle>> {
        self.transfer(|t| {
            let request = t.local(token)?;
            if t.status(request)? == outcome_status::REQUEST {
                if t.api.abandon.is_some() {
                    let outcome = t.abandon(request)?;
                    return t.outcome(outcome, true);
                }
                t.cancel(request)?;
            }
            Ok(Outcome::Done(Handle::default()))
        })
    }
    fn cancel(&mut self, token: &Handle) -> Result<()> {
        self.turn(|t| {
            let live = t.local(token)?;
            if t.status(live)? == outcome_status::REQUEST {
                t.cancel(live)?;
            }
            Ok(())
        })
    }
}

impl Turn<'_> {
    pub(super) fn eq(
        &mut self,
        value: Option<wasmtime::Rooted<wasmtime::AnyRef>>,
    ) -> Result<Local> {
        value
            .map(|r| {
                r.as_eqref(&mut self.roots)?
                    .context("Expected an eqref result")
            })
            .transpose()
    }
    fn arg(&mut self, token: &Handle, index: usize) -> Result<Local> {
        let raw = self.local(token)?;
        let args = self.args(raw)?;
        ensure!(index < self.len(args)? as usize, "Invalid argument index");
        self.at((args, index as i32))
    }

    pub(super) fn local(&mut self, v: &Handle) -> Result<Local> {
        if let Some((owner, r)) = &v.root {
            ensure!(
                Rc::ptr_eq(self.owner, owner),
                "Value belongs to another instance"
            );
            return Ok(Some(r.to_rooted(&mut self.roots)));
        }
        ensure!(v.scalar.is_none(), "Expected a guest-owned value");
        Ok(None)
    }
    pub(super) fn keep(&mut self, v: Local) -> Result<Handle> {
        let root = v
            .map(|r| r.to_owned_rooted(&mut self.roots))
            .transpose()?
            .map(|r| (self.owner.clone(), r));
        Ok(Handle { root, scalar: None })
    }
    pub(super) fn outcome(&mut self, value: Local, suspending: bool) -> Result<Outcome<Handle>> {
        let status = if suspending {
            self.status(value)?
        } else {
            outcome_status::DONE
        };
        let handle = self.keep(value)?;
        match status {
            outcome_status::DONE => Ok(Outcome::Done(handle)),
            outcome_status::REQUEST => {
                let index = self.site(value)? as usize;
                self.meta.site(index)?;
                Ok(Outcome::Waiting {
                    token: handle,
                    site: index,
                    cleaning: self.api.cleaning.is_some() && self.cleaning(value)? != 0,
                    failure: None,
                })
            }
            _ => bail!("Continuation has already been consumed"),
        }
    }
}

pub fn as_val(value: Local) -> Val {
    Val::AnyRef(value.map(|r| r.to_anyref()))
}
pub fn scalar(id: &str, value: &Val) -> Result<Value> {
    Ok(match (id, value) {
        ("i32", Val::I32(v)) => Value::from(*v),
        ("bool", Val::I32(v @ (0 | 1))) => Value::Bool(*v != 0),
        ("u32", Val::I32(v)) => Value::from(*v as u32),
        ("u64", Val::I64(v)) => Value::String((*v as u64).to_string()),
        ("i64", Val::I64(v)) => Value::String(v.to_string()),
        ("f32", Val::F32(v)) => decimal(f64::from(f32::from_bits(*v)))?,
        ("f64", Val::F64(v)) => decimal(f64::from_bits(*v))?,
        _ => bail!("Unexpected return type for {id}"),
    })
}
