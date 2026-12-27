//! Resolve Voyd type IDs, projections and WIT field names once per call site.
//! Only typed component values cross the store boundary. No JSON data tree,
//! WasmGC references or borrowed provider memory survive a conversion.
use super::contract::identifier;
use crate::bindings::{Local, Turn};
use crate::values::same_nominal;
use anyhow::{Context, Result, bail, ensure};
use std::collections::HashMap;
use voyd_abi::{
    Metadata, Operation, TypeInfo,
    data::{DataError, MAX_DEPTH, field_path},
};
use wasmtime::component::Val;

pub(crate) struct Plan {
    pub(super) params: Vec<Shape>,
    pub(super) output: Shape,
}

impl Plan {
    pub fn new(meta: &Metadata, op: &Operation) -> Result<Self> {
        Ok(Self {
            params: op
                .params
                .iter()
                .map(|id| Shape::new(meta, id, 0))
                .collect::<Result<_>>()?,
            output: Shape::new(meta, &op.result, 0)?,
        })
    }
}

pub(super) enum Shape {
    Void,
    Bool,
    I32,
    I64,
    U32,
    U64,
    F32,
    F64,
    Text,
    Bytes,
    Array(i32, Box<Shape>),
    Record {
        id: String,
        nominal: bool,
        fields: Vec<Field>,
    },
    Union(Vec<Case>),
    Custom {
        read: String,
        write: String,
        representation: Box<Shape>,
    },
}

pub(super) struct Case {
    id: String,
    name: String,
    payload: Shape,
    wrapped: bool,
}

pub(super) struct Field {
    name: String,
    key: i32,
    wit: String,
    some: Option<String>,
    shape: Shape,
}

pub(super) const LIMIT: usize = 64 * 1024 * 1024;
pub(super) struct Budget(usize);
impl Default for Budget {
    fn default() -> Self {
        Self(LIMIT)
    }
}
impl Budget {
    fn take(&mut self, size: usize) -> Result<()> {
        self.0 = self
            .0
            .checked_sub(size)
            .context("Portable adapter transfer too large")?;
        Ok(())
    }

    // Match the numeric typed arrays used by Jco. For other lists charge
    // one slot per element, plus any nested text, buffers and lists.
    fn list(&mut self, element: &Shape, count: usize) -> Result<()> {
        let width = match element {
            Shape::I32 | Shape::U32 | Shape::F32 => 4,
            Shape::I64 | Shape::U64 | Shape::F64 => 8,
            Shape::Custom { representation, .. } => return self.list(representation, count),
            _ => 1,
        };
        self.take(count.saturating_mul(width))
    }
}

// Field names are immutable. A list can reuse a key vector for each
// layout, but a GC root cannot leave the Turn in which it was created.
#[derive(Default)]
pub(super) struct Lift<'a> {
    budget: Budget,
    keys: HashMap<&'a str, Local>,
}

impl<'a> Lift<'a> {
    fn keys(&mut self, t: &mut Turn<'_>, id: &'a str, fields: &[Field]) -> Result<Local> {
        if let Some(keys) = self.keys.get(id) {
            return Ok(*keys);
        }
        let keys = t.vec(fields.len().try_into()?)?;
        for (i, field) in fields.iter().enumerate() {
            let key = t.box_i32(field.key)?;
            t.put((keys, i as i32, key))?;
        }
        self.keys.insert(id, keys);
        Ok(keys)
    }
}

impl Shape {
    fn new(meta: &Metadata, id: &str, depth: usize) -> Result<Self> {
        ensure!(depth <= MAX_DEPTH, "Excessive adapter depth");
        Ok(match id {
            "void" => Self::Void,
            "bool" => Self::Bool,
            "i32" => Self::I32,
            "u32" => Self::U32,
            "i64" => Self::I64,
            "u64" => Self::U64,
            "f32" => Self::F32,
            "f64" => Self::F64,
            "String" => Self::Text,
            "Bytes" => Self::Bytes,
            _ => {
                let info = meta.info(id)?;
                let name = meta.canonical(id);
                if let Some(custom) = &info.custom {
                    Self::Custom {
                        read: custom.read.clone(),
                        write: custom.write.clone(),
                        representation: Box::new(Self::new(
                            meta,
                            &custom.representation,
                            depth + 1,
                        )?),
                    }
                } else if name.starts_with("Array<") {
                    Self::Array(
                        meta.token(name)?,
                        Box::new(Self::new(meta, &info.args[0], depth + 1)?),
                    )
                } else if info.kind == "union" {
                    let mut cases = Vec::new();
                    for member in meta.variants(info)? {
                        cases.push(Case {
                            id: meta.canonical(member.id).into(),
                            name: identifier(member.tag),
                            payload: Self::new(meta, member.id, depth + 1)?,
                            wrapped: member.wrapped,
                        })
                    }
                    Self::Union(cases)
                } else {
                    Self::Record {
                        id: id.to_owned(),
                        nominal: info.kind == "object",
                        fields: Self::fields(meta, info, depth)?,
                    }
                }
            }
        })
    }

    fn fields(meta: &Metadata, info: &TypeInfo, depth: usize) -> Result<Vec<Field>> {
        info.fields
            .iter()
            .map(|f| {
                Ok(Field {
                    name: f.name.clone(),
                    key: meta.token(&f.name)?,
                    wit: identifier(&f.name),
                    some: f
                        .optional
                        .then(|| format!("Some<{}>", meta.canonical(&f.ty))),
                    shape: Self::new(meta, &f.ty, depth + 1)?,
                })
            })
            .collect()
    }

    pub fn lower(&self, t: &mut Turn<'_>, v: Local, budget: &mut Budget) -> Result<Val> {
        Ok(match self {
            Self::Void => bail!("Unexpected void argument"),
            Self::Bool => Val::Bool(t.unbox_bool(v)? != 0),
            Self::U32 => Val::U32(t.unbox_i32(v)? as u32),
            Self::I32 => Val::S32(t.unbox_i32(v)?),
            Self::U64 => Val::U64(t.unbox_i64(v)? as u64),
            Self::I64 => Val::S64(t.unbox_i64(v)?),
            Self::F32 => Val::Float32(t.unbox_f32(v)?),
            Self::F64 => Val::Float64(t.unbox_f64(v)?),
            Self::Text | Self::Bytes => {
                budget.take(t.byte_len(v)? as usize)?;
                if matches!(self, Self::Text) {
                    Val::String(t.string(v)?)
                } else {
                    Val::List(t.read_bytes(v)?.into_iter().map(Val::U8).collect())
                }
            }
            Self::Array(_, element) => {
                let size = t.size(v)?;
                budget.list(element, size as usize)?;
                let mut list = Vec::with_capacity(size as usize);
                for i in 0..size {
                    let item = t.item((v, i))?;
                    list.push(element.lower(t, item, budget)?);
                }
                Val::List(list)
            }
            Self::Record {
                id,
                nominal,
                fields,
            } => {
                if *nominal {
                    ensure!(
                        same_nominal(t.meta.canonical(id), t.tag(v)?),
                        "Unexpected component record"
                    );
                }
                if fields.is_empty() {
                    return Ok(Val::Enum("unit".into()));
                }
                let mut out = Vec::with_capacity(fields.len());
                for field in fields {
                    let mut value = if t.api.record_field.is_some() {
                        t.record_field((v, field.key))?
                    } else {
                        t.field(v, &field.name)?
                    };
                    let item = if field.some.is_some() {
                        match t.tag(value)?.split('<').next() {
                            Some("None") => Val::Option(None),
                            Some("Some") => {
                                value = t.field(value, "value")?;
                                Val::Option(Some(Box::new(field.shape.lower(t, value, budget)?)))
                            }
                            _ => bail!("Invalid optional field"),
                        }
                    } else {
                        field.shape.lower(t, value, budget)?
                    };
                    out.push((field.wit.clone(), item));
                }
                Val::Record(out)
            }
            Self::Union(cases) => {
                let tag = t.tag(v)?;
                let case = cases
                    .iter()
                    .find(|case| same_nominal(&case.id, tag))
                    .context("Invalid variant")?;
                let payload = if case.empty() {
                    None
                } else {
                    let item = case.payload.lower(t, v, budget)?;
                    Some(Box::new(if case.wrapped {
                        Val::Record(vec![("value".into(), item)])
                    } else {
                        item
                    }))
                };
                Val::Variant(case.name.clone(), payload)
            }
            Self::Custom {
                write,
                representation,
                ..
            } => {
                let value = t.convert(write, v)?;
                representation.lower(t, value, budget)?
            }
        })
    }

    pub fn lift<'a>(&'a self, t: &mut Turn<'_>, value: Val, scope: &mut Lift<'a>) -> Result<Local> {
        match (self, value) {
            (Self::Bool, Val::Bool(n)) => t.box_bool(n.into()),
            (Self::U32, Val::U32(n)) => t.box_u32(n as i32),
            (Self::I32, Val::S32(n)) => t.box_i32(n),
            (Self::U64, Val::U64(n)) => t.box_u64(n as i64),
            (Self::I64, Val::S64(n)) => t.box_i64(n),
            (Self::F32, Val::Float32(n)) => t.box_f32(n),
            (Self::F64, Val::Float64(n)) => t.box_f64(n),
            (Self::Text, Val::String(s)) => {
                scope.budget.take(s.len())?;
                t.make_text("String", s.as_bytes())
            }
            (Self::Bytes, Val::List(items)) => {
                scope.budget.take(items.len())?;
                let bytes = items
                    .into_iter()
                    .map(|v| match v {
                        Val::U8(n) => Ok(n),
                        _ => bail!("Expected byte"),
                    })
                    .collect::<Result<Vec<_>>>()?;
                t.make_text("Bytes", &bytes)
            }
            (Self::Array(token, element), Val::List(items)) => {
                scope.budget.list(element, items.len())?;
                let vec = t.vec(items.len().try_into()?)?;
                for (i, item) in items.into_iter().enumerate() {
                    let item = element
                        .lift(t, item, scope)
                        .map_err(|e| at(e, || format!("$[{i}]")))?;
                    t.put((vec, i as i32, item))?;
                }
                t.array((*token, vec))
            }
            (Self::Record { id, fields, .. }, Val::Enum(name))
                if fields.is_empty() && name == "unit" =>
            {
                t.make_record(t.meta.canonical(id), &[])
            }
            (Self::Record { id, fields, .. }, Val::Record(values)) => {
                ensure!(fields.len() == values.len(), "Wrong WIT field count");
                let keys = scope.keys(t, id, fields)?;
                let out = t.vec(fields.len().try_into()?)?;
                for (i, (field, (_, v))) in fields.iter().zip(values).enumerate() {
                    let mut convert = |v| {
                        field
                            .shape
                            .lift(t, v, scope)
                            .map_err(|e| at(e, || field_path("$", &field.name)))
                    };
                    let item = match (&field.some, v) {
                        (Some(_), Val::Option(None)) => t.make_record("None", &[])?,
                        (Some(some), Val::Option(Some(item))) => {
                            let item = convert(*item)?;
                            t.make_record(some, &[("value", item)])?
                        }
                        (None, v) => convert(v)?,
                        _ => bail!("Expected optional field"),
                    };
                    t.put((out, i as i32, item))?;
                }
                t.record((t.meta.token(t.meta.canonical(id))?, keys, out))
            }
            (Self::Union(cases), Val::Variant(name, payload)) => {
                let case = cases
                    .iter()
                    .find(|c| c.name == name)
                    .context("Unexpected WIT variant")?;
                if case.empty() {
                    return t.make_record(&case.id, &[]);
                }
                let item = *payload.context("Missing WIT payload")?;
                let value = if case.wrapped {
                    let Val::Record(mut record) = item else {
                        bail!("Expected wrapped variant")
                    };
                    record.pop().context("Missing wrapped payload")?.1
                } else {
                    item
                };
                let result = case.payload.lift(t, value, scope);
                if case.wrapped {
                    return result.map_err(|e| at(e, || "$.value".into()));
                }
                result
            }
            (
                Self::Custom {
                    read,
                    representation,
                    ..
                },
                value,
            ) => {
                let rep = representation.lift(t, value, scope)?;
                let answer = t.convert(read, rep)?;
                ensure!(
                    t.tag(answer)?.split('<').next() == Some("Ok"),
                    DataError {
                        category: "CustomDtoFailure",
                        path: "$".into()
                    }
                );
                t.field(answer, "value")
            }
            _ => bail!("Incorrect WIT result type"),
        }
    }
}

impl Case {
    fn empty(&self) -> bool {
        !self.wrapped && matches!(&self.payload, Shape::Record { fields, .. } if fields.is_empty())
    }
}

// Reconstruct a failing custom DTO's path during unwinding only.
fn at(mut error: anyhow::Error, prefix: impl FnOnce() -> String) -> anyhow::Error {
    if let Some(failure) = error.downcast_mut::<DataError>() {
        failure.path.replace_range(..1, &prefix());
    }
    error
}
