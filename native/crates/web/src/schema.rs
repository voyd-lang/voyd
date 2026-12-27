//! Build OpenAPI from the same metadata used for decoding. Intern nominal
//! definitions before visiting their fields so recursive edges become refs.
use anyhow::{Result, bail, ensure};
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use voyd_abi::{FieldInfo, Metadata, data};

pub struct Document {
    pub json: Value,
    components: HashMap<String, String>,
}
impl Default for Document {
    fn default() -> Self {
        Self {
            json: json!({"openapi":"3.1.0","info":{"title":"Voyd application","version":"1.0.0"},"paths":{},"components":{"schemas":{}}}),
            components: HashMap::new(),
        }
    }
}

pub fn describe(mut schema: Value, doc: &Option<String>) -> Value {
    if let Some(text) = doc
        && !text.is_empty()
    {
        schema["description"] = json!(text);
    }
    schema
}

impl Document {
    pub fn schema(&mut self, meta: &Metadata, id: &str) -> Result<Value> {
        meta.check_data(id)?;
        self.visit(meta, id, 0)
    }
    fn visit(&mut self, meta: &Metadata, id: &str, depth: usize) -> Result<Value> {
        if data::primitive(id) {
            return scalar(id);
        }
        if let Some(name) = self.components.get(id) {
            return Ok(reference(name));
        }
        ensure!(depth <= data::MAX_DEPTH, "Schema exceeds data depth");
        let info = meta.info(id)?;
        if let Some(custom) = &info.custom {
            if data::primitive(&custom.representation) {
                return scalar(&custom.representation);
            }
        } else if meta.canonical(id).starts_with("Array<") {
            return Ok(json!({"type":"array","items":self.visit(meta,&info.args[0],depth+1)?}));
        } else if info.kind == "tuple" {
            let mut items = vec![];
            for ty in info.items() {
                items.push(self.visit(meta, ty, depth + 1)?);
            }
            return Ok(
                json!({"type":"array","prefixItems":items,"minItems":items.len(),"maxItems":items.len()}),
            );
        } else if info.kind == "record" {
            return self.record(meta, &info.fields, None, depth);
        }

        let base: String = info
            .name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || "_.-".contains(c) {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let base = if base.is_empty() { "Data" } else { &base };
        let mut name = base.to_owned();
        let mut index = 1;
        let schemas = &mut self.json["components"]["schemas"];
        while schemas.get(&name).is_some() {
            index += 1;
            name = format!("{base}_{index}");
        }
        self.components.insert(id.into(), name.clone());
        schemas[&name] = json!({});
        let result = if let Some(custom) = &info.custom {
            self.visit(meta, &custom.representation, depth + 1)?
        } else if info.kind == "object" {
            self.record(meta, &info.fields, None, depth)?
        } else {
            let mut choices = vec![];
            for v in meta.variants(info)? {
                let record = if v.wrapped {
                    let fields = [FieldInfo {
                        name: "value".into(),
                        ty: v.id.into(),
                        private: false,
                        optional: false,
                        doc: None,
                    }];
                    self.record(meta, &fields, Some(v.tag), depth)?
                } else {
                    self.record(meta, &meta.info(v.id)?.fields, Some(v.tag), depth)?
                };
                choices.push(record);
            }
            json!({"oneOf":choices,"discriminator":{"propertyName":"$variant"}})
        };
        self.json["components"]["schemas"][&name] = describe(result, &info.doc);
        Ok(reference(&name))
    }
    fn record(
        &mut self,
        meta: &Metadata,
        fields: &[FieldInfo],
        tag: Option<&str>,
        depth: usize,
    ) -> Result<Value> {
        let mut properties = Map::new();
        let mut required = vec![];
        if let Some(tag) = tag {
            properties.insert("$variant".into(), json!({"const":tag}));
            required.push("$variant");
        }
        for f in fields {
            if !f.optional {
                required.push(&f.name);
            }
            properties.insert(
                f.name.clone(),
                describe(self.visit(meta, &f.ty, depth + 1)?, &f.doc),
            );
        }
        Ok(
            json!({"type":"object","properties":properties,"required":required,"additionalProperties":false}),
        )
    }
}

fn reference(name: &str) -> Value {
    json!({"$ref":format!("#/components/schemas/{name}")})
}
fn scalar(id: &str) -> Result<Value> {
    Ok(match id {
        "String" => json!({"type":"string"}),
        "bool" => json!({"type":"boolean"}),
        "i32" => json!({"type":"integer","format":"int32"}),
        "u32" => json!({"type":"integer","format":"uint32","minimum":0,"maximum":4294967295u32}),
        "u64" => json!({"type":"string","format":"uint64","pattern":"^[0-9]+$"}),
        "i64" => json!({"type":"string","format":"int64","pattern":"^-?[0-9]+$"}),
        "f32" => json!({"type":"number","format":"float"}),
        "f64" => json!({"type":"number","format":"double"}),
        "Bytes" => json!({"type":"string","contentEncoding":"base64"}),
        "void" => json!({"type":"null"}),
        _ => bail!("Unsupported scalar {id}"),
    })
}
