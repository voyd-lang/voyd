//! Version 1 of the portable callback traversal (packages/lib/scalar-entry).
//! Lanes are assigned in canonical type order. Named fields are then visited
//! in source order, so aliases keep their JSON order and error precedence.
use crate::{Metadata, Signature};
use anyhow::{Context, Result, ensure};

/// Unboxed inputs in the canonical lane order assigned by Layout. Arrays
/// contain consecutive rows. A row cannot itself contain a vector.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Lane {
    I32(i32),
    F32(f32),
    F64(f64),
}
pub struct Input {
    pub scalars: Vec<Lane>,
    pub vectors: Vec<Vec<Lane>>,
}

pub struct Layout {
    pub input: Option<Shape>,
    pub output: Shape,
    pub inputs: usize,
    pub results: usize,
    pub vectors: usize,
    pub widths: Vec<usize>,
}

pub enum Shape {
    Scalar {
        ty: String,
        index: usize,
    },
    Record(Vec<(String, Shape)>),
    Array {
        index: usize,
        element: Box<Shape>,
        width: usize,
    },
}

impl Layout {
    pub fn derive(
        meta: &Metadata,
        sig: &Signature,
        input: Option<&str>,
        output: &str,
    ) -> Result<Self> {
        let mut params = Tree::new(meta, true);
        let mut returns = Tree::new(meta, false);
        let input = input.map(|id| params.visit(id, 0)).transpose()?;
        ensure!(
            meta.canonical(output) == sig.result,
            "Invalid callback result shape"
        );
        let output = returns.visit(output, 0)?;
        Ok(Self {
            input,
            output,
            inputs: params.width,
            results: returns.width,
            vectors: params.widths.len(),
            widths: params.widths,
        })
    }
}
struct Tree<'a> {
    meta: &'a Metadata,
    width: usize,
    widths: Vec<usize>,
    remaining: usize,
    allow_array: bool,
}
impl<'a> Tree<'a> {
    fn new(meta: &'a Metadata, allow_array: bool) -> Self {
        Self {
            meta,
            width: 0,
            widths: vec![],
            remaining: 64,
            allow_array,
        }
    }
    fn visit(&mut self, id: &str, depth: usize) -> Result<Shape> {
        ensure!(
            self.remaining > 0 && depth <= 8,
            "Callback shape exceeds version 1 limits"
        );
        self.remaining -= 1;
        let meta = self.meta;
        let ty = meta.canonical(id);
        if matches!(ty, "bool" | "i32" | "f32" | "f64") {
            let index = self.width;
            self.width += 1;
            return Ok(Shape::Scalar {
                ty: ty.to_owned(),
                index,
            });
        }
        let row = meta.info(ty)?;
        let alias = meta.info(id)?;
        ensure!(
            row.custom.is_none() && alias.custom.is_none(),
            "Custom data in scalar entry"
        );
        if self.allow_array && row.kind == "builtin" && row.name == "Array" {
            ensure!(
                row.args.len() == 1
                    && alias.args.len() == 1
                    && meta.canonical(&alias.args[0]) == row.args[0],
                "Invalid callback array type"
            );
            let mut child = Self::new(meta, false);
            child.remaining = self.remaining;
            let element = Box::new(child.visit(&alias.args[0], 0)?);
            self.remaining = child.remaining;
            let index = self.widths.len();
            self.widths.push(child.width);
            return Ok(Shape::Array {
                index,
                element,
                width: child.width,
            });
        }
        ensure!(
            matches!(row.kind.as_str(), "object" | "record")
                && !row.fields.is_empty()
                && row.fields.len() == alias.fields.len()
                && row.fields.len() <= self.remaining,
            "Invalid scalar record {id}"
        );
        let mut fields = Vec::new();
        for f in &row.fields {
            let (i, field) = alias
                .fields
                .iter()
                .enumerate()
                .find(|(_, x)| x.name == f.name)
                .context("Missing scalar field")?;
            ensure!(
                !f.private
                    && !f.optional
                    && !field.private
                    && !field.optional
                    && meta.canonical(&field.ty) == f.ty,
                "Invalid scalar field {}",
                f.name
            );
            fields.push((i, f.name.clone(), self.visit(&field.ty, depth + 1)?));
        }
        fields.sort_by_key(|f| f.0);
        Ok(Shape::Record(
            fields.into_iter().map(|(_, k, v)| (k, v)).collect(),
        ))
    }
}
