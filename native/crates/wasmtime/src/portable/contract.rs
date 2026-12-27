//! Verify the actual WIT signatures before instantiating anything. The Voyd
//! descriptor ties names back to source, not evidence of the component's type.
use anyhow::{Context, Result, bail, ensure};
use voyd_abi::adapter::{Contract, Field, Function, Kind, Schema};
use wasmtime::component::{
    Component, ComponentExportIndex, Type,
    types::{ComponentFunc, ComponentItem},
};

pub(super) struct Exports {
    pub start: ComponentExportIndex,
    pub resume: Option<ComponentExportIndex>,
}

pub(super) fn validate(component: &Component, contract: &Contract) -> Result<Vec<Exports>> {
    let ty = component.component_type();
    let engine = component.engine();
    ensure!(
        ty.imports(engine).len() == 0,
        "Portable components cannot import host services"
    );
    ensure!(
        !contract.functions.is_empty() && ty.exports(engine).len() == contract.interfaces.len(),
        "Unexpected component exports"
    );
    let mut declared = std::collections::HashSet::new();
    for (id, item) in ty.exports(engine) {
        let ComponentItem::ComponentInstance(api) = item.ty else {
            bail!("Unexpected component export {id}")
        };
        for (name, item) in api.exports(engine) {
            match item.ty {
                ComponentItem::ComponentFunc(_) => {
                    declared.insert((id.to_owned(), name.to_owned()));
                }
                ComponentItem::Type(_) => (),
                _ => bail!("Unexpected interface export {id}#{name}"),
            }
        }
    }
    let methods = contract
        .functions
        .iter()
        .map(|f| {
            let id = interface(&f.interface_id)?;
            let name = identifier(&f.function_name);
            ensure!(
                declared.remove(&(id.clone(), name.clone())),
                "Missing or duplicate WIT export {id}#{name}"
            );
            let Some(ComponentItem::ComponentInstance(api)) =
                ty.get_export(engine, &id).map(|e| e.ty)
            else {
                bail!("Missing component interface {id}");
            };
            let interface = component
                .get_export_index(None, id.as_str())
                .context("Missing WIT interface")?;
            let resolve = |name: &str| -> Result<_> {
                let Some(ComponentItem::ComponentFunc(signature)) =
                    api.get_export(engine, name).map(|e| e.ty)
                else {
                    bail!("Missing component function {id}#{name}")
                };
                let index = component
                    .get_export_index(Some(&interface), name)
                    .context("Missing WIT method")?;
                Ok((index, signature))
            };
            let (start, signature) = resolve(&name)?;
            check(f, signature, false)
                .with_context(|| format!("Component signature mismatch for {id}#{name}"))?;
            let resume = if f.operations.is_empty() {
                None
            } else {
                let name = format!("resume-{name}");
                ensure!(
                    declared.remove(&(id.clone(), name.clone())),
                    "Missing or duplicate WIT export {id}#{name}"
                );
                let (index, signature) = resolve(&name)?;
                check(f, signature, true)
                    .with_context(|| format!("Component signature mismatch for {id}#{name}"))?;
                Some(index)
            };
            Ok(Exports { start, resume })
        })
        .collect::<Result<Vec<_>>>()?;
    ensure!(declared.is_empty(), "Unexpected component methods");
    Ok(methods)
}

fn check(f: &Function, signature: ComponentFunc, resume: bool) -> Result<()> {
    ensure!(!signature.async_(), "Unexpected async function");
    if resume {
        let mut params = signature.params();
        let Some((_, Type::Variant(answers))) = params.next() else {
            bail!("Expected typed replies")
        };
        ensure!(
            params.len() == 0 && answers.cases().len() == f.operations.len(),
            "Invalid reply cases"
        );
        for (i, (case, op)) in answers.cases().zip(&f.operations).enumerate() {
            ensure!(case.name == format!("op{i}"), "Unexpected reply tag");
            payload(&op.result, case.ty)?;
        }
    } else {
        ensure!(
            signature.params().len() == f.params.len(),
            "Unexpected arity"
        );
        for ((_, ty), schema) in signature.params().zip(&f.params) {
            check_type(schema, ty)?;
        }
    }
    let mut results = signature.results();
    let Some(Type::Result(result)) = results.next() else {
        bail!("Expected a WIT result")
    };
    ensure!(
        results.len() == 0 && result.err() == Some(Type::String),
        "Expected a string failure"
    );
    if f.kind == Kind::Sync {
        return payload(&f.result, result.ok());
    }
    let Some(Type::Variant(step)) = result.ok() else {
        bail!("Expected a typed step")
    };
    let mut cases = step.cases();
    let done = cases.next().context("Missing done case")?;
    ensure!(
        done.name == "done" && cases.len() == f.operations.len(),
        "Invalid step cases"
    );
    payload(&f.result, done.ty)?;
    for (i, (case, op)) in cases.zip(&f.operations).enumerate() {
        ensure!(case.name == format!("op{i}"), "Unexpected request tag");
        match case.ty {
            None if op.params.is_empty() => (),
            Some(Type::Tuple(tuple))
                if !op.params.is_empty() && tuple.types().len() == op.params.len() =>
            {
                for (ty, schema) in tuple.types().zip(&op.params) {
                    check_type(schema, ty)?;
                }
            }
            _ => bail!("Invalid request tuple"),
        }
    }
    Ok(())
}

fn payload(schema: &Schema, ty: Option<Type>) -> Result<()> {
    match (schema, ty) {
        (Schema::Void, None) => Ok(()),
        (schema, Some(ty)) => check_type(schema, ty),
        _ => bail!("Missing result type"),
    }
}

fn check_type(schema: &Schema, ty: Type) -> Result<()> {
    match (schema, ty) {
        (Schema::Bool, Type::Bool)
        | (Schema::I32, Type::S32)
        | (Schema::I64, Type::S64)
        | (Schema::U32, Type::U32)
        | (Schema::U64, Type::U64)
        | (Schema::F32, Type::Float32)
        | (Schema::F64, Type::Float64)
        | (Schema::String, Type::String) => Ok(()),
        (Schema::Bytes, Type::List(l)) if l.ty() == Type::U8 => Ok(()),
        (Schema::Array { element }, Type::List(l)) => check_type(element, l.ty()),
        (Schema::Record { fields }, Type::Enum(e))
            if fields.is_empty() && e.names().eq(["unit"]) =>
        {
            Ok(())
        }
        (Schema::Record { fields }, Type::Record(r)) => check_fields(fields, r),
        (Schema::Union { variants }, Type::Variant(v)) => {
            ensure!(variants.len() == v.cases().len(), "Wrong case count");
            for (variant, case) in variants.iter().zip(v.cases()) {
                ensure!(
                    identifier(&variant.name) == case.name,
                    "Unexpected WIT case {}",
                    case.name
                );
                match (variant.fields.is_empty(), case.ty) {
                    (true, None) => (),
                    (false, Some(Type::Record(record))) => check_fields(&variant.fields, record)?,
                    _ => bail!("Invalid WIT variant payload"),
                }
            }
            Ok(())
        }
        _ => bail!("Expected {schema:?}"),
    }
}

fn check_fields(fields: &[Field], record: wasmtime::component::types::Record) -> Result<()> {
    ensure!(fields.len() == record.fields().len(), "Wrong field count");
    for (field, actual) in fields.iter().zip(record.fields()) {
        ensure!(
            identifier(&field.name) == actual.name,
            "Unexpected WIT field {}",
            actual.name
        );
        let ty = if field.optional == Some(true) {
            let Type::Option(o) = actual.ty else {
                bail!("Expected optional field")
            };
            o.ty()
        } else {
            actual.ty
        };
        check_type(&field.schema, ty)?;
    }
    Ok(())
}

fn interface(id: &str) -> Result<String> {
    let (name, major) = id.rsplit_once('@').context("Missing version")?;
    let (ns, path) = name.split_once(':').context("Missing namespace")?;
    let (package, api) = path.split_once('/').context("Missing interface")?;
    Ok(format!(
        "{}:{}/{}@{major}.0.0",
        identifier(ns),
        identifier(package),
        identifier(api)
    ))
}

// Match witName in package-adapter. Keywords are only escaped in WIT source.
pub(super) fn identifier(name: &str) -> String {
    let mut output = String::new();
    let mut prev = None;
    for c in name.bytes() {
        if !c.is_ascii_alphanumeric() {
            prev = Some(false);
            continue;
        }
        if !output.is_empty()
            && (prev == Some(false) || (prev == Some(true) && c.is_ascii_uppercase()))
        {
            output.push('-');
        }
        output.push(c.to_ascii_lowercase() as char);
        prev = if c.is_ascii_uppercase() {
            None
        } else {
            Some(true)
        };
    }
    output
}
