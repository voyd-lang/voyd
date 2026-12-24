//! Resolve Voyd type IDs, projections and WIT field names once per call site.
//! Only typed component values cross the store boundary. No JSON data tree,
//! WasmGC references or borrowed provider memory survive a conversion.
use super::contract::identifier;
use crate::bindings::{Local, Turn};
use crate::values::same_nominal;
use anyhow::{Context, Result, bail, ensure};
use voyd_abi::{
    Metadata, Operation, TypeInfo,
    data::{DataError, MAX_DEPTH},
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
    F32,
    F64,
    Text,
    Bytes,
    Array(i32, Box<Shape>),
    Record(String, Vec<Field>),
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
impl Budget {
    pub fn new() -> Self {
        Self(LIMIT)
    }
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
            Shape::I32 | Shape::F32 => 4,
            Shape::I64 | Shape::F64 => 8,
            Shape::Custom { representation, .. } => return self.list(representation, count),
            _ => 1,
        };
        self.take(count.saturating_mul(width))
    }
}

impl Shape {
    fn new(meta: &Metadata, id: &str, depth: usize) -> Result<Self> {
        ensure!(depth <= MAX_DEPTH, "Excessive adapter depth");
        Ok(match id {
            "void" => Self::Void,
            "bool" => Self::Bool,
            "i32" => Self::I32,
            "i64" => Self::I64,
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
                    Self::Record(name.to_owned(), Self::fields(meta, info, depth)?)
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
            Self::I32 => Val::S32(t.unbox_i32(v)?),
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
            Self::Record(_, fields) => {
                let keys = t.keys(v)?;
                let values = t.values(v)?;
                let mut out = Vec::with_capacity(fields.len());
                for (index, field) in fields.iter().enumerate() {
                    // Wider records can supply the same projected fields in a
                    // different order. Always check the key before using a slot.
                    let key = t.at((keys, index as i32))?;
                    let mut value = if t.unbox_i32(key)? == field.key {
                        t.at((values, index as i32))?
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
                    .find(|case| same_nominal(&case.id, &tag))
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

    pub fn lift(&self, t: &mut Turn<'_>, value: Val, budget: &mut Budget) -> Result<Local> {
        match (self, value) {
            (Self::Bool, Val::Bool(n)) => t.box_bool(n.into()),
            (Self::I32, Val::S32(n)) => t.box_i32(n),
            (Self::I64, Val::S64(n)) => t.box_i64(n),
            (Self::F32, Val::Float32(n)) => t.box_f32(n),
            (Self::F64, Val::Float64(n)) => t.box_f64(n),
            (Self::Text, Val::String(s)) => {
                budget.take(s.len())?;
                t.make_text("String", s.as_bytes())
            }
            (Self::Bytes, Val::List(items)) => {
                budget.take(items.len())?;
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
                budget.list(element, items.len())?;
                let vec = t.vec(items.len().try_into()?)?;
                for (i, item) in items.into_iter().enumerate() {
                    let item = element.lift(t, item, budget)?;
                    t.put((vec, i as i32, item))?;
                }
                t.array((*token, vec))
            }
            (Self::Record(id, fields), Val::Record(values)) => {
                ensure!(fields.len() == values.len(), "Wrong WIT field count");
                let mut entries = Vec::with_capacity(fields.len());
                for (field, (_, v)) in fields.iter().zip(values) {
                    let item = match (&field.some, v) {
                        (Some(_), Val::Option(None)) => t.make_record("None", &[])?,
                        (Some(some), Val::Option(Some(item))) => {
                            let item = field.shape.lift(t, *item, budget)?;
                            t.make_record(some, &[("value", item)])?
                        }
                        (None, v) => field.shape.lift(t, v, budget)?,
                        _ => bail!("Expected optional field"),
                    };
                    entries.push((field.name.as_str(), item));
                }
                t.make_record(id, &entries)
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
                case.payload.lift(t, value, budget)
            }
            (
                Self::Custom {
                    read,
                    representation,
                    ..
                },
                value,
            ) => {
                let rep = representation.lift(t, value, budget)?;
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
        !self.wrapped && matches!(&self.payload,Shape::Record(_,fields) if fields.is_empty())
    }
}
