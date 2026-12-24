//! A suspended call owns a private component instance and the next export.
//! No mutable application store or guest reference is held while the host waits.
use super::{Budget, Lift, Local, Method, Plan, Shape, Turn};
use crate::Guest;
use anyhow::{Context, Result, bail, ensure};
use voyd_runtime::AdapterStep;
use wasmtime::{
    Store,
    component::{Func, Linker, Val},
};

struct Invocation {
    site: usize,
    store: Store<()>,
    resume: Option<Func>,
    output: Shape,
}

impl Method {
    pub(crate) fn start(
        &self,
        t: &mut Turn<'_>,
        site: usize,
        args: Local,
    ) -> Result<AdapterStep<Guest>> {
        let op = t
            .meta
            .site(site)?
            .operation
            .as_ref()
            .context("Missing adapter method")?;
        let plan = Plan::new(t.meta, op)?;
        ensure!(
            t.len(args)? as usize == plan.params.len(),
            "Invalid component arity"
        );
        let mut budget = Budget::default();
        let inputs = plan
            .params
            .iter()
            .enumerate()
            .map(|(i, shape)| {
                let arg = t.at((args, i as i32))?;
                shape.lower(t, arg, &mut budget)
            })
            .collect::<Result<Vec<_>>>()?;
        let component = &self.provider.component;
        let engine = component.engine();
        let mut store = Store::new(engine, ());
        let instance = Linker::new(engine).instantiate(&mut store, component)?;
        let exports = &self.provider.exports[self.index];
        let start = instance
            .get_func(&mut store, exports.start)
            .context("Missing start export")?;
        let resume = exports
            .resume
            .as_ref()
            .and_then(|index| instance.get_func(&mut store, index));
        Invocation {
            site,
            store,
            resume,
            output: plan.output,
        }
        .call(t, start, &inputs)
    }
}

impl Invocation {
    fn call(mut self, t: &mut Turn<'_>, f: Func, args: &[Val]) -> Result<AdapterStep<Guest>> {
        let mut results = [Val::Bool(false)];
        f.call(&mut self.store, args, &mut results)?;
        let [Val::Result(result)] = results else {
            bail!("Expected provider result")
        };
        let step = match result {
            Ok(Some(v)) => *v,
            Err(Some(e)) => match *e {
                Val::String(message) => bail!(message),
                _ => bail!("Invalid provider failure"),
            },
            _ => bail!("Missing step payload"),
        };
        let Val::Variant(tag, value) = step else {
            bail!("Expected component step")
        };
        if tag == "done" {
            let output = match value {
                Some(v) => self.output.lift(t, *v, &mut Lift::default())?,
                None if matches!(self.output, Shape::Void) => None,
                _ => bail!("Missing component result"),
            };
            return Ok(AdapterStep::Done(t.keep(output)?));
        }
        let port = tag
            .strip_prefix("op")
            .context("Unexpected step")?
            .parse::<usize>()?;
        let op = t
            .meta
            .site(self.site)?
            .operation
            .as_ref()
            .and_then(|op| op.ports.get(port))
            .context("Undeclared component operation")?;
        let values = match value.map(|v| *v) {
            Some(Val::Tuple(values)) => values,
            None => vec![],
            _ => bail!("Invalid operation payload"),
        };
        let plan = Plan::new(t.meta, op)?;
        ensure!(
            values.len() == plan.params.len(),
            "Incorrect operation arity"
        );
        let mut lift = Lift::default();
        let args = values
            .into_iter()
            .zip(&plan.params)
            .zip(&op.params)
            .map(|((v, shape), ty)| {
                let arg = shape.lift(t, v, &mut lift)?;
                t.decode(ty, arg)
            })
            .collect::<Result<_>>()?;
        let ty = op.result.clone();
        let resume = self.resume.context("Missing component resume export")?;
        Ok(AdapterStep::Request {
            port,
            args,
            resume: Box::new(move |guest, value| {
                guest.turn(|t| {
                    let answer = t.encode(&ty, &value)?;
                    let payload = match plan.output {
                        Shape::Void => None,
                        shape => Some(Box::new(shape.lower(t, answer, &mut Budget::default())?)),
                    };
                    self.call(t, resume, &[Val::Variant(tag, payload)])
                })
            }),
        })
    }
}
