//! Package adapter ABI v1. Independent of the engine and the version of the
//! guest metadata. Field order within DTOs is part of the contract.
use crate::{Metadata, Operation, Site, data::MAX_DEPTH};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{cmp::Ordering, collections::HashSet};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contract {
    pub abi_version: u32,
    pub package_name: String,
    pub interfaces: Vec<Interface>,
    pub functions: Vec<Function>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Interface {
    pub interface_id: String,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Function {
    pub kind: Kind,
    pub interface_id: String,
    pub function_name: String,
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub operations: Vec<Port>,
    pub params: Vec<Schema>,
    pub result: Schema,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct Port {
    pub id: String,
    pub effect: String,
    pub params: Vec<Schema>,
    pub result: Schema,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Sync,
    Async,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Schema {
    Bool,
    I32,
    I64,
    U32,
    U64,
    F32,
    F64,
    Void,
    String,
    Bytes,
    Array { element: Box<Schema> },
    Record { fields: Vec<Field> },
    Union { variants: Vec<Variant> },
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct Field {
    pub name: String,
    pub schema: Schema,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub optional: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct Variant {
    pub name: String,
    pub fields: Vec<Field>,
}

impl Contract {
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        let mut contract: Self =
            serde_json::from_slice(bytes).context("Invalid Voyd package adapter contract")?;
        ensure!(
            contract.abi_version == 1,
            "Unsupported adapter ABI {}",
            contract.abi_version
        );
        ensure!(
            !contract.package_name.trim().is_empty(),
            "Missing adapter package name"
        );
        let mut keys = HashSet::new();
        for f in &mut contract.functions {
            let key = (&f.interface_id, &f.function_name);
            ensure!(
                !f.function_name.trim().is_empty() && keys.insert(key),
                "Invalid or duplicate adapter function {}::{}",
                key.0,
                key.1
            );
            normalize(&mut f.capabilities)?;
            ensure!(
                f.capabilities.is_empty() == (f.kind == Kind::Sync),
                "Invalid adapter kind for {}::{}",
                key.0,
                key.1
            );
            let mut ports = HashSet::new();
            for port in &f.operations {
                ensure!(
                    !port.id.trim().is_empty()
                        && ports.insert(&port.id)
                        && f.capabilities.contains(&port.effect),
                    "Invalid or duplicate portable operation"
                );
                for ty in port.params.iter().chain([&port.result]) {
                    ty.validate()?;
                }
            }
            for ty in f.params.iter().chain([&f.result]) {
                ty.validate()?;
            }
        }
        let mut ids = HashSet::new();
        for interface in &contract.interfaces {
            let id = &interface.interface_id;
            let functions = contract
                .functions
                .iter()
                .filter(|f| &f.interface_id == id)
                .collect::<Vec<_>>();
            ensure!(
                valid_id(id) && ids.insert(id) && !functions.is_empty(),
                "Invalid or duplicate adapter interface {id}"
            );
            ensure!(
                fingerprint(functions)? == interface.fingerprint,
                "Invalid adapter fingerprint for {id}"
            );
        }
        ensure!(
            contract
                .functions
                .iter()
                .all(|f| ids.contains(&f.interface_id)),
            "Missing adapter interface fingerprint"
        );
        Ok(contract)
    }
}

fn valid_id(id: &str) -> bool {
    id.split_once('@').is_some_and(|(name, major)| {
        !name.is_empty()
            && !name.contains(char::is_whitespace)
            && !major.is_empty()
            && (major == "0" || !major.starts_with('0'))
            && major.bytes().all(|c| c.is_ascii_digit())
    })
}

fn normalize(ids: &mut Vec<String>) -> Result<()> {
    ensure!(
        ids.iter().all(|id| !id.trim().is_empty()),
        "Invalid adapter capability"
    );
    ids.sort_by(|a, b| compare(a, b));
    ids.dedup();
    Ok(())
}

// Match @voyd-lang/package-adapter exactly, including UTF-16 ordering and
// surrogate pairs. This detects stale bindings, it is not authentication.
fn compare(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn fingerprint(mut functions: Vec<&Function>) -> Result<String> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Signature<'a> {
        kind: Kind,
        function_name: &'a str,
        capabilities: &'a [String],
        params: &'a [Schema],
        result: &'a Schema,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        operations: &'a Vec<Port>,
    }
    functions.sort_by(|a, b| compare(&a.function_name, &b.function_name));
    let signatures = functions
        .iter()
        .map(|f| Signature {
            kind: f.kind,
            function_name: &f.function_name,
            capabilities: &f.capabilities,
            params: &f.params,
            result: &f.result,
            operations: &f.operations,
        })
        .collect::<Vec<_>>();
    let mut left = 0x811c9dc5_u32;
    let mut right = 0x9e3779b9_u32;
    for code in serde_json::to_string(&signatures)?.encode_utf16() {
        left = (left ^ u32::from(code)).wrapping_mul(0x01000193);
        right = (right ^ u32::from(code)).wrapping_mul(0x85ebca6b);
    }
    Ok(format!("{left:08x}{right:08x}"))
}

impl Port {
    /// Materialize the operation's data contract independently of local type
    /// names. Built-in handlers and portable ports use the same comparison.
    pub fn from_operation(meta: &Metadata, op: &Operation) -> Result<Self> {
        ensure!(
            !op.mutable && op.external.is_none() && op.ports.is_empty(),
            "Invalid host operation"
        );
        Ok(Self {
            id: op.id.clone(),
            effect: op.effect.clone(),
            params: op
                .params
                .iter()
                .map(|id| schema(meta, id))
                .collect::<Result<_>>()?,
            result: schema(meta, &op.result)?,
        })
    }
}

fn schema(meta: &Metadata, id: &str) -> Result<Schema> {
    meta.check_data(id)?;
    describe(meta, id, &mut HashSet::new())
}

impl Function {
    pub fn from_site(meta: &Metadata, site: &Site) -> Result<Self> {
        let op = site
            .operation
            .as_ref()
            .context("Missing external operation")?;
        let mut capabilities = op
            .effects
            .clone()
            .context("Missing required external capabilities")?;
        normalize(&mut capabilities)?;
        ensure!(
            meta.canonical(&site.ty) == meta.canonical(&op.result) && !op.mutable,
            "Invalid adapter result or mutable parameter"
        );
        Ok(Self {
            interface_id: op.external.clone().context("Missing external interface")?,
            function_name: site
                .name
                .clone()
                .context("Missing external function name")?,
            kind: if capabilities.is_empty() {
                Kind::Sync
            } else {
                Kind::Async
            },
            operations: op
                .ports
                .iter()
                .map(|p| {
                    ensure!(
                        capabilities.contains(&p.effect),
                        "Invalid external host operation"
                    );
                    Port::from_operation(meta, p)
                })
                .collect::<Result<_>>()?,
            capabilities,
            params: op
                .params
                .iter()
                .map(|id| schema(meta, id))
                .collect::<Result<_>>()?,
            result: schema(meta, &op.result)?,
        })
    }
}

impl Schema {
    fn validate(&self) -> Result<()> {
        let fields = |fields: &[Field]| -> Result<()> {
            let mut names = HashSet::new();
            for field in fields {
                ensure!(
                    !field.name.is_empty() && names.insert(&field.name),
                    "Invalid or duplicate adapter field {}",
                    field.name
                );
                field.schema.validate()?;
            }
            Ok(())
        };
        match self {
            Self::Array { element } => element.validate()?,
            Self::Record { fields: fs } => fields(fs)?,
            Self::Union { variants } => {
                let mut names = HashSet::new();
                for variant in variants {
                    ensure!(
                        !variant.name.is_empty() && names.insert(&variant.name),
                        "Invalid or duplicate adapter variant {}",
                        variant.name
                    );
                    fields(&variant.fields)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
}

fn describe<'a>(meta: &'a Metadata, id: &'a str, active: &mut HashSet<&'a str>) -> Result<Schema> {
    let id = meta.representation(id)?;
    ensure!(
        active.len() < MAX_DEPTH && active.insert(id),
        "Recursive or excessively deep adapter type {id}"
    );
    let schema = match id {
        "bool" => Schema::Bool,
        "i32" => Schema::I32,
        "i64" => Schema::I64,
        "u32" => Schema::U32,
        "u64" => Schema::U64,
        "f32" => Schema::F32,
        "f64" => Schema::F64,
        "void" => Schema::Void,
        "String" => Schema::String,
        "Bytes" => Schema::Bytes,
        _ if meta.canonical(id).starts_with("Array<") => Schema::Array {
            element: Box::new(describe(meta, &meta.info(id)?.args[0], active)?),
        },
        _ => {
            let info = meta.info(id)?;
            match info.kind.as_str() {
                "object" | "record" => Schema::Record {
                    fields: fields(meta, id, active)?,
                },
                "union" => Schema::Union {
                    variants: meta
                        .variants(info)?
                        .into_iter()
                        .map(|v| {
                            Ok(Variant {
                                name: v.tag.to_owned(),
                                fields: if v.wrapped {
                                    vec![Field {
                                        name: "value".to_owned(),
                                        schema: describe(meta, v.id, active)?,
                                        optional: None,
                                    }]
                                } else {
                                    fields(meta, v.id, active)?
                                },
                            })
                        })
                        .collect::<Result<_>>()?,
                },
                _ => bail!("Unsupported adapter DTO {id}"),
            }
        }
    };
    active.remove(id);
    Ok(schema)
}
fn fields<'a>(meta: &'a Metadata, id: &str, active: &mut HashSet<&'a str>) -> Result<Vec<Field>> {
    meta.info(id)?
        .fields
        .iter()
        .map(|f| {
            Ok(Field {
                name: f.name.clone(),
                schema: describe(meta, &f.ty, active)?,
                optional: f.optional.then_some(true),
            })
        })
        .collect()
}
