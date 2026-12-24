//! Verify the actual WIT signatures before instantiating anything. The Voyd
//! descriptor ties names back to source, not evidence of the component's type.
use anyhow::{Context, Result, bail, ensure};
use voyd_abi::adapter::{Contract, Field, Function, Kind, Schema};
use wasmtime::component::{
    Component, ComponentExportIndex, Type,
    types::{ComponentFunc, ComponentItem},
};

pub(super) fn validate(
    component: &Component,
    contract: &Contract,
) -> Result<Vec<ComponentExportIndex>> {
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
    ensure!(
        declared.len() == contract.functions.len(),
        "Unexpected component methods"
    );
    contract
        .functions
        .iter()
        .map(|f| {
            ensure!(
                f.kind == Kind::Sync,
                "Portable adapters support pure synchronous functions only"
            );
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
            let Some(ComponentItem::ComponentFunc(signature)) =
                api.get_export(engine, &name).map(|e| e.ty)
            else {
                bail!("Missing component function {id}#{name}");
            };
            check(f, signature)
                .with_context(|| format!("Component signature mismatch for {id}#{name}"))?;
            let interface = component
                .get_export_index(None, id.as_str())
                .context("Missing WIT interface")?;
            component
                .get_export_index(Some(&interface), name.as_str())
                .context("Missing WIT method")
        })
        .collect()
}

fn check(f: &Function, signature: ComponentFunc) -> Result<()> {
    ensure!(
        !signature.async_() && signature.params().len() == f.params.len(),
        "Unexpected async function or arity"
    );
    for ((_, ty), schema) in signature.params().zip(&f.params) {
        check_type(schema, ty)?;
    }
    let mut results = signature.results();
    let Some(Type::Result(result)) = results.next() else {
        bail!("Expected a WIT result")
    };
    ensure!(
        results.len() == 0 && result.err() == Some(Type::String),
        "Expected a string failure"
    );
    match (&f.result, result.ok()) {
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
