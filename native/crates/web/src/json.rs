//! Strict JSON for request bodies. A map's decoded key must be unique,
//! including escaped spellings. Never let a permissive parser erase this.
pub mod scalar;
use crate::response::bad;
use anyhow::Result;
use serde::de::{DeserializeSeed, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use std::{cell::Cell, fmt};
use voyd_abi::data::MAX_DEPTH;

pub fn parse(bytes: &[u8]) -> Result<Value> {
    parse_bounded(
        bytes.strip_prefix(&[239, 187, 191]).unwrap_or(bytes),
        MAX_DEPTH,
    )
}

pub fn parse_bounded(bytes: &[u8], depth_limit: usize) -> Result<Value> {
    let mut decoder = serde_json::Deserializer::from_slice(bytes);
    // Our visitor enforces the bound, including array depth.
    decoder.disable_recursion_limit();
    let issue = Cell::new("Invalid JSON at $.body");
    let seed = Node {
        depth: MAX_DEPTH.saturating_sub(depth_limit),
        issue: &issue,
    };
    let result = seed
        .deserialize(&mut decoder)
        .and_then(|v| decoder.end().map(|_| v));
    result.map_err(|_| bad(issue.get()))
}

#[derive(Clone, Copy)]
struct Node<'a> {
    depth: usize,
    issue: &'a Cell<&'static str>,
}
impl<'de> DeserializeSeed<'de> for Node<'_> {
    type Value = Value;
    fn deserialize<D: Deserializer<'de>>(self, d: D) -> std::result::Result<Value, D::Error> {
        if self.depth > MAX_DEPTH {
            self.issue.set("JSON nesting limit exceeded at $.body");
            return Err(D::Error::custom("depth"));
        }
        d.deserialize_any(self)
    }
}
impl<'de> Visitor<'de> for Node<'_> {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("JSON value")
    }
    fn visit_i64<E: Error>(self, v: i64) -> std::result::Result<Value, E> {
        Ok(v.into())
    }
    fn visit_u64<E: Error>(self, v: u64) -> std::result::Result<Value, E> {
        Ok(v.into())
    }
    fn visit_f64<E: Error>(self, v: f64) -> std::result::Result<Value, E> {
        Ok(v.into())
    }
    fn visit_bool<E: Error>(self, v: bool) -> std::result::Result<Value, E> {
        Ok(v.into())
    }
    fn visit_unit<E: Error>(self) -> std::result::Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_str<E: Error>(self, v: &str) -> std::result::Result<Value, E> {
        Ok(v.into())
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> std::result::Result<Value, A::Error> {
        let child = Self {
            depth: self.depth + 1,
            ..self
        };
        let mut out = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if out.insert(key, map.next_value_seed(child)?).is_some() {
                self.issue.set("Duplicate field in $.body");
                return Err(A::Error::custom("duplicate key"));
            }
        }
        Ok(Value::Object(out))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Value, A::Error> {
        let child = Self {
            depth: self.depth + 1,
            ..self
        };
        let mut out = Vec::new();
        while let Some(item) = seq.next_element_seed(child)? {
            out.push(item)
        }
        Ok(Value::Array(out))
    }
}
