//! Translate the wire representation at a typed boundary. Read records
//! through key projections so optimized and default layouts stay private.
use crate::bindings::{Local, Turn};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Map, Value, json};
use std::rc::Rc;
use voyd_abi::{
    TypeInfo,
    data::{self, failure, field_path, mismatch},
    kind,
};
use wasmtime::{ArrayRef, ArrayRefPre, Val};

impl<'a> Turn<'a> {
    pub fn string(&mut self, v: Local) -> Result<String> {
        Ok(String::from_utf8(self.read_bytes(v)?)?)
    }

    pub(crate) fn read_bytes(&mut self, v: Local) -> Result<Vec<u8>> {
        let len = self.byte_len(v)?;
        ensure!(len >= 0, "Invalid byte length");
        if self.api.byte_snapshot.is_some() && len >= 32 {
            let snapshot = self.byte_snapshot(v)?.context("Missing byte snapshot")?;
            let array = snapshot
                .as_array(&self.roots)?
                .context("Expected packed bytes")?;
            ensure!(
                array.len(&self.roots)? == len as u32,
                "Invalid byte snapshot"
            );
            let mut bytes = vec![0; len as usize];
            array.copy_to_i8_slice(&mut self.roots, &mut bytes)?;
            return Ok(bytes);
        }
        (0..len).map(|i| Ok(self.byte((v, i))? as u8)).collect()
    }

    pub(crate) fn make_text(&mut self, id: &str, bytes: &[u8]) -> Result<Local> {
        let len = i32::try_from(bytes.len())?;
        if self.api.byte_snapshot.is_some() && len >= 32 {
            let allocator = match self.roots.data().byte_allocator.clone() {
                Some(allocator) => allocator,
                None => {
                    // Learn the concrete array type through the public
                    // constructor, never by inspecting application objects.
                    let sample = self.bytes(0)?.context("Missing byte buffer")?;
                    let ty = sample
                        .as_array(&self.roots)?
                        .context("Expected packed bytes")?
                        .ty(&self.roots)?;
                    let allocator = Rc::new(ArrayRefPre::new(&mut self.roots, ty));
                    self.roots.data_mut().byte_allocator = Some(allocator.clone());
                    allocator
                }
            };
            let array = ArrayRef::new_from_i8_slice(&mut self.roots, &allocator, bytes)?;
            return self.text((self.meta.token(id)?, Some(array.to_eqref()), 0, len));
        }
        let buffer = self.bytes(len)?;
        for (i, b) in bytes.iter().enumerate() {
            self.store_byte((buffer, i as i32, i32::from(*b)))?;
        }
        self.text((self.meta.token(id)?, buffer, 0, len))
    }

    pub fn encode(&mut self, id: &str, v: &Value) -> Result<Local> {
        self.meta.check_data(id)?;
        self.pack::<false>(id, v, "$", 0)
    }
    pub fn encode_adapter(&mut self, id: &str, v: &Value) -> Result<Local> {
        self.pack::<true>(id, v, "$", 0)
    }
    fn pack<const TYPED: bool>(
        &mut self,
        id: &str,
        v: &Value,
        path: &str,
        depth: usize,
    ) -> Result<Local> {
        if depth > data::MAX_DEPTH {
            return Err(failure("LimitExceeded", path));
        }
        if TYPED {
            let tag = |key: &str| {
                v.as_object()
                    .filter(|fields| fields.len() == 1)
                    .and_then(|fields| fields.get(key))
                    .ok_or_else(|| mismatch(path))
            };
            match id {
                "u64" => {
                    let n = tag("$u64").or_else(|_| tag("$i64"))?;
                    if !n.is_string() {
                        return Err(mismatch(path));
                    }
                    return self.box_u64(data::u64_value(n, path)? as i64);
                }
                "i64" => {
                    let n = tag("$i64")?;
                    if !n.is_string() {
                        return Err(mismatch(path));
                    }
                    return self.box_i64(data::i64_value(n, path)?);
                }
                "Bytes" => {
                    let bytes: Vec<u8> = serde_json::from_value(tag("$bytes")?.clone())
                        .map_err(|_| mismatch(path))?;
                    return self.make_text(id, &bytes);
                }
                "f32" | "f64" if v.is_object() => {
                    let n = match tag("$float")?.as_str() {
                        Some("NaN") => f64::NAN,
                        Some("Infinity") => f64::INFINITY,
                        Some("-Infinity") => f64::NEG_INFINITY,
                        Some("-0") => -0.0,
                        _ => return Err(mismatch(path)),
                    };
                    return if id == "f32" {
                        self.box_f32(n as f32)
                    } else {
                        self.box_f64(n)
                    };
                }
                _ => {}
            }
        }
        if let Some(val) = native(id, v, path)? {
            return match (id, val) {
                ("bool", Val::I32(x)) => self.box_bool(x),
                ("u32", Val::I32(x)) => self.box_u32(x),
                ("u64", Val::I64(x)) => self.box_u64(x),
                (_, Val::I32(x)) => self.box_i32(x),
                (_, Val::I64(x)) => self.box_i64(x),
                (_, Val::F32(x)) => self.box_f32(f32::from_bits(x)),
                (_, Val::F64(x)) => self.box_f64(f64::from_bits(x)),
                _ => bail!("Unexpected scalar"),
            };
        }
        match id {
            "void" => {
                return if v.is_null() {
                    Ok(None)
                } else {
                    Err(mismatch(path))
                };
            }
            "String" => {
                return self.make_text(id, v.as_str().ok_or_else(|| mismatch(path))?.as_bytes());
            }
            "Bytes" => return self.make_text(id, &data::bytes(v, path)?),
            _ => {}
        }
        let meta = self.meta;
        let info = meta.info(id)?;
        let canonical = meta.canonical(id);
        if let Some(custom) = &info.custom {
            let rep = self.pack::<TYPED>(&custom.representation, v, path, depth)?;
            let answer = self.convert(&custom.read, rep)?;
            let tag = self.tag(answer)?;
            ensure!(
                tag.split('<').next() == Some("Ok"),
                data::DataError {
                    category: "CustomDtoFailure",
                    path: path.into()
                }
            );
            return self.field(answer, "value");
        }
        if canonical.starts_with("Array<") || info.kind == "tuple" {
            let items = v.as_array().ok_or_else(|| mismatch(path))?;
            let tuple = info.kind == "tuple";
            let types = info.items();
            if tuple && items.len() != types.len() {
                return Err(mismatch(path));
            }
            let vector = self.vec(items.len().try_into()?)?;
            for (i, item) in items.iter().enumerate() {
                let ty = types
                    .get(if tuple { i } else { 0 })
                    .context("Missing element type")?;
                let value = self.pack::<TYPED>(ty, item, &format!("{path}[{i}]"), depth + 1)?;
                self.put((vector, i as i32, value))?;
            }
            let token = meta.token(canonical)?;
            return if tuple {
                self.tuple((token, vector))
            } else {
                self.array((token, vector))
            };
        }
        let fields = v.as_object().ok_or_else(|| mismatch(path))?;
        if info.kind == "union" {
            let tag = fields.get("$variant").and_then(Value::as_str);
            let member = meta
                .variants(info)?
                .into_iter()
                .find(|m| Some(m.tag) == tag)
                .ok_or_else(|| failure("InvalidVariant", path))?;
            if member.wrapped {
                for name in fields.keys() {
                    if name != "$variant" && name != "value" {
                        return Err(failure("UnknownField", &field_path(path, name)));
                    }
                }
                let at = field_path(path, "value");
                let inner = fields
                    .get("value")
                    .ok_or_else(|| failure("MissingField", &at))?;
                return self.pack::<TYPED>(member.id, inner, &at, depth + 1);
            }
            return self.pack_fields::<TYPED>(member.id, fields, path, depth, true);
        }
        self.pack_fields::<TYPED>(id, fields, path, depth, false)
    }

    fn pack_fields<const TYPED: bool>(
        &mut self,
        id: &str,
        fields: &Map<String, Value>,
        path: &str,
        depth: usize,
        tagged: bool,
    ) -> Result<Local> {
        let info = self.meta.info(id)?;
        for key in fields.keys() {
            if tagged && key == "$variant" {
                continue;
            }
            if !info.fields.iter().any(|f| f.name == *key) {
                return Err(failure("UnknownField", &field_path(path, key)));
            }
        }
        let mut pairs = Vec::with_capacity(info.fields.len());
        for field in &info.fields {
            let key = &field.name;
            let at = field_path(path, key);
            let value = match fields.get(key) {
                Some(item) => {
                    let inner = self.pack::<TYPED>(&field.ty, item, &at, depth + 1)?;
                    if field.optional {
                        self.make_record(
                            &format!("Some<{}>", self.meta.canonical(&field.ty)),
                            &[("value", inner)],
                        )?
                    } else {
                        inner
                    }
                }
                None if field.optional => self.make_record("None", &[])?,
                None => return Err(failure("MissingField", &at)),
            };
            pairs.push((key.as_str(), value));
        }
        self.make_record(self.meta.canonical(id), &pairs)
    }
    pub(crate) fn make_record(&mut self, id: &str, pairs: &[(&str, Local)]) -> Result<Local> {
        match pairs {
            [] if self.api.unit.is_some() => return self.unit(self.meta.token(id)?),
            [(name, item)] if self.api.record1.is_some() => {
                return self.record1((self.meta.token(id)?, self.meta.token(name)?, *item));
            }
            _ => (),
        }
        let len = i32::try_from(pairs.len())?;
        let keys = self.vec(len)?;
        let values = self.vec(len)?;
        for (i, (name, value)) in pairs.iter().enumerate() {
            let token = self.box_i32(self.meta.token(name)?)?;
            self.put((keys, i as i32, token))?;
            self.put((values, i as i32, *value))?;
        }
        self.record((self.meta.token(id)?, keys, values))
    }
    pub(crate) fn convert(&mut self, target: &str, value: Local) -> Result<Local> {
        let args = self.vec(1)?;
        self.put((args, 0, value))?;
        self.sync((self.meta.token(target)?, args))
    }

    pub fn decode(&mut self, id: &str, value: Local) -> Result<Value> {
        self.meta.check_data(id)?;
        self.unpack::<false>(id, value, 0)
    }
    pub fn unpack<const TYPED: bool>(&mut self, id: &str, v: Local, depth: usize) -> Result<Value> {
        ensure!(depth <= data::MAX_DEPTH, "Excessive result depth");
        match id {
            "void" => return Ok(Value::Null),
            "bool" => return Ok(Value::Bool(self.unbox_bool(v)? != 0)),
            "i32" => return Ok(Value::from(self.unbox_i32(v)?)),
            "u32" => return Ok(Value::from(self.unbox_i32(v)? as u32)),
            "u64" if TYPED => {
                let n = self.unbox_i64(v)? as u64;
                return Ok(if n > i64::MAX as u64 {
                    json!({"$u64":n.to_string()})
                } else {
                    json!({"$i64":n.to_string()})
                });
            }
            "u64" => return Ok(Value::String((self.unbox_i64(v)? as u64).to_string())),
            "i64" if TYPED => return Ok(json!({"$i64":self.unbox_i64(v)?.to_string()})),
            "Bytes" if TYPED => return Ok(json!({"$bytes":self.read_bytes(v)?})),
            "f32" if TYPED => return typed_float(f64::from(self.unbox_f32(v)?)),
            "f64" if TYPED => return typed_float(self.unbox_f64(v)?),
            "i64" => return Ok(Value::String(self.unbox_i64(v)?.to_string())),
            "f32" => return decimal(f64::from(self.unbox_f32(v)?)),
            "f64" => return decimal(self.unbox_f64(v)?),
            "String" => return Ok(Value::String(self.string(v)?)),
            "Bytes" => return Ok(Value::String(data::base64(&self.read_bytes(v)?))),
            _ => {}
        }
        let meta = self.meta;
        let info = meta.info(id)?;
        if let Some(custom) = &info.custom {
            let rep = self.convert(&custom.write, v)?;
            return self.unpack::<TYPED>(&custom.representation, rep, depth);
        }
        if meta.canonical(id).starts_with("Array<") || info.kind == "tuple" {
            let tuple = info.kind == "tuple";
            let types = info.items();
            let seq = if tuple { self.values(v)? } else { v };
            let n = if tuple {
                self.len(seq)?
            } else {
                self.size(seq)?
            };
            let mut items = Vec::new();
            for i in 0..n {
                let item = if tuple {
                    self.at((seq, i))?
                } else {
                    self.item((seq, i))?
                };
                let ty = types
                    .get(if tuple { i as usize } else { 0 })
                    .context("Missing element type")?;
                items.push(self.unpack::<TYPED>(ty, item, depth + 1)?);
            }
            return Ok(Value::Array(items));
        }
        if info.kind == "union" {
            let tag = self.tag(v)?;
            let member = meta
                .variants(info)?
                .into_iter()
                .find(|m| same_nominal(meta.canonical(m.id), tag))
                .with_context(|| format!("Unexpected {id} variant {tag}"))?;
            let mut obj = Map::new();
            obj.insert("$variant".into(), member.tag.into());
            if member.wrapped {
                obj.insert(
                    "value".into(),
                    self.unpack::<TYPED>(member.id, v, depth + 1)?,
                );
            } else {
                self.unpack_fields::<TYPED>(meta.info(member.id)?, v, depth, &mut obj)?;
            }
            return Ok(Value::Object(obj));
        }
        let mut obj = Map::new();
        self.unpack_fields::<TYPED>(info, v, depth, &mut obj)?;
        Ok(Value::Object(obj))
    }
    fn unpack_fields<const TYPED: bool>(
        &mut self,
        info: &TypeInfo,
        v: Local,
        depth: usize,
        obj: &mut Map<String, Value>,
    ) -> Result<()> {
        let keys = self.keys(v)?;
        let values = self.values(v)?;
        let mut slots = Vec::new();
        for i in 0..self.len(keys)? {
            let key = self.at((keys, i))?;
            slots.push(self.unbox_i32(key)?);
        }
        for field in &info.fields {
            let token = self.meta.token(&field.name)?;
            let i = slots
                .iter()
                .position(|k| *k == token)
                .with_context(|| format!("Missing result field {}", field.name))?;
            let mut item = self.at((values, i as i32))?;
            if field.optional {
                let tag = self.tag(item)?;
                match tag.split('<').next() {
                    Some("None") => continue,
                    Some("Some") => item = self.field(item, "value")?,
                    _ => bail!("Unexpected optional field {tag}"),
                }
            }
            obj.insert(
                field.name.clone(),
                self.unpack::<TYPED>(&field.ty, item, depth + 1)?,
            );
        }
        Ok(())
    }

    pub(crate) fn tag(&mut self, v: Local) -> Result<&'a str> {
        ensure!(self.kind(v)? == kind::RECORD, "Expected a record");
        let token = self.type_id(v)?;
        self.meta.name(token)
    }
    pub(crate) fn field(&mut self, object: Local, name: &str) -> Result<Local> {
        let token = self.meta.token(name)?;
        if self.api.record_field.is_some() {
            return self.record_field((object, token));
        }
        let keys = self.keys(object)?;
        for i in 0..self.len(keys)? {
            let key = self.at((keys, i))?;
            if self.unbox_i32(key)? == token {
                let values = self.values(object)?;
                return self.at((values, i));
            }
        }
        bail!("Missing result field {name}")
    }
}

pub fn native(id: &str, v: &Value, path: &str) -> Result<Option<Val>> {
    let real = || v.as_f64().ok_or_else(|| mismatch(path));
    Ok(Some(match id {
        "bool" => Val::I32(v.as_bool().ok_or_else(|| mismatch(path))? as i32),
        "i32" => Val::I32(data::i32_value(v, path)?),
        "u32" => Val::I32(data::u32_value(v, path)? as i32),
        "u64" => Val::I64(data::u64_value(v, path)? as i64),
        "i64" => Val::I64(data::i64_value(v, path)?),
        "f32" => {
            let n = real()? as f32;
            if !n.is_finite() {
                return Err(mismatch(path));
            }
            Val::F32(n.to_bits())
        }
        "f64" => Val::F64(real()?.to_bits()),
        _ => return Ok(None),
    }))
}

pub fn decimal(n: f64) -> Result<Value> {
    ensure!(n.is_finite(), "Expected a finite JSON number");
    if n.abs() <= 9_007_199_254_740_991. && n.fract() == 0. && n.to_bits() != (-0.0f64).to_bits() {
        Ok(Value::from(n as i64))
    } else {
        Ok(json!(n))
    }
}
fn typed_float(n: f64) -> Result<Value> {
    let tag = if n.is_nan() {
        "NaN"
    } else if n == f64::INFINITY {
        "Infinity"
    } else if n == f64::NEG_INFINITY {
        "-Infinity"
    } else if n == 0. && n.is_sign_negative() {
        "-0"
    } else {
        return decimal(n);
    };
    Ok(json!({"$float":tag}))
}
pub(crate) fn same_nominal(a: &str, b: &str) -> bool {
    a == b
        || (matches!(b, "Some" | "Ok" | "Err")
            && a.strip_prefix(b).is_some_and(|s| s.starts_with('<')))
}
