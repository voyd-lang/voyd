//! Strict success path for a single required body. The callback layout
//! bounds depth and record width. Fall back to the diagnostic parser on any
//! mismatch, including escaped keys that cannot be borrowed from the input.
use serde::de::{DeserializeSeed, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use std::fmt;
use voyd_abi::scalar::{Input, Lane, Layout, Shape};

pub fn decode(layout: &Layout, bytes: &[u8]) -> Option<Input> {
    let Shape::Record(fields) = layout.input.as_ref()? else {
        return None;
    };
    let [(name, body)] = fields.as_slice() else {
        return None;
    };
    if name != "body" {
        return None;
    }
    let mut input = Input {
        scalars: vec![Lane::I32(0); layout.inputs],
        vectors: vec![Vec::new(); layout.vectors],
    };
    let mut d =
        serde_json::Deserializer::from_slice(bytes.strip_prefix(&[239, 187, 191]).unwrap_or(bytes));
    Node {
        shape: body,
        lanes: &mut input.scalars,
        vectors: &mut input.vectors,
    }
    .deserialize(&mut d)
    .ok()?;
    d.end().ok()?;
    Some(input)
}

struct Node<'a> {
    shape: &'a Shape,
    lanes: &'a mut [Lane],
    vectors: &'a mut [Vec<Lane>],
}

impl<'de> DeserializeSeed<'de> for Node<'_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        match self.shape {
            Shape::Record(_) => d.deserialize_map(self),
            Shape::Array { .. } => d.deserialize_seq(self),
            Shape::Scalar { ty, index } => {
                use serde::Deserialize;
                self.lanes[*index] = match ty.as_str() {
                    "bool" => Lane::I32(bool::deserialize(d)? as i32),
                    "i32" => Lane::I32(i32::deserialize(d)?),
                    "f32" => {
                        // Match the regular decoder's f64 -> f32 rounding.
                        let n = f64::deserialize(d)? as f32;
                        if !n.is_finite() {
                            return Err(D::Error::custom("nonfinite"));
                        }
                        Lane::F32(n)
                    }
                    "f64" => Lane::F64(f64::deserialize(d)?),
                    _ => return Err(D::Error::custom("scalar")),
                };
                Ok(())
            }
        }
    }
}

impl<'de> Visitor<'de> for Node<'_> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("typed callback input")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let Shape::Record(fields) = self.shape else {
            return Err(A::Error::custom("record"));
        };
        // Version 1 has at most 64 nodes, including the root.
        let mut seen = 0u64;
        while let Some(key) = map.next_key::<&str>()? {
            let i = fields
                .iter()
                .position(|(name, _)| name == key)
                .ok_or_else(|| A::Error::custom("unknown field"))?;
            let bit = 1u64 << i;
            if seen & bit != 0 {
                return Err(A::Error::custom("duplicate key"));
            }
            seen |= bit;
            map.next_value_seed(Node {
                shape: &fields[i].1,
                lanes: self.lanes,
                vectors: self.vectors,
            })?;
        }
        if seen.count_ones() as usize != fields.len() {
            return Err(A::Error::custom("missing field"));
        }
        Ok(())
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<(), A::Error> {
        let Shape::Array {
            index,
            element,
            width,
        } = self.shape
        else {
            return Err(A::Error::custom("array"));
        };
        let rows = &mut self.vectors[*index];
        while seq
            .next_element_seed(Row {
                rows,
                element,
                width: *width,
            })?
            .is_some()
        {}
        Ok(())
    }
}

// Allocate each row only after the parser sees another element. Version 1
// admits scalars and records of scalars as elements, never nested vectors.
struct Row<'a> {
    rows: &'a mut Vec<Lane>,
    element: &'a Shape,
    width: usize,
}
impl<'de> DeserializeSeed<'de> for Row<'_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<(), D::Error> {
        let start = self.rows.len();
        self.rows.resize(start + self.width, Lane::I32(0));
        Node {
            shape: self.element,
            lanes: &mut self.rows[start..],
            vectors: &mut [],
        }
        .deserialize(d)
    }
}
