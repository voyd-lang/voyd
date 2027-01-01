use anyhow::{Context, Result};
use serde::de::{Error, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};
use std::path::Path;

pub fn read(file: &Path) -> Result<Config> {
    let bytes = std::fs::read(file).with_context(|| format!("Cannot read {}", file.display()))?;
    // Parse failures may include snippets of private configuration.
    serde_json::from_slice::<Config>(&bytes)
        .ok()
        .filter(|config| {
            config.0["path"]
                .as_str()
                .is_some_and(|s| !s.is_empty() && !s.contains('\0'))
        })
        .context("Invalid authentication configuration")
}

// Match the CLI policy parser. Value alone would silently drop duplicate
// keys. Check nested objects too, including provider and redirect settings.
pub struct Config(Value);

impl Config {
    pub fn path(&self) -> &Path {
        Path::new(self.0["path"].as_str().unwrap())
    }

    pub fn open(self) -> Result<voyd_web::AuthService> {
        voyd_web::AuthService::open(self.0)
            .map_err(|_| anyhow::anyhow!("Cannot open authentication service"))
    }
}

impl<'de> Deserialize<'de> for Config {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Json;
        impl<'de> Visitor<'de> for Json {
            type Value = Config;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a configuration value")
            }
            fn visit_unit<E: Error>(self) -> Result<Config, E> {
                Ok(Config(Value::Null))
            }
            fn visit_bool<E: Error>(self, b: bool) -> Result<Config, E> {
                Ok(Config(b.into()))
            }
            fn visit_u64<E: Error>(self, n: u64) -> Result<Config, E> {
                if n > (1 << 53) - 1 {
                    return Err(E::custom("Expected a safe integer"));
                }
                Ok(Config(n.into()))
            }
            fn visit_str<E: Error>(self, s: &str) -> Result<Config, E> {
                Ok(Config(s.into()))
            }
            fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> Result<Config, S::Error> {
                let mut values = Vec::new();
                while let Some(Config(value)) = seq.next_element()? {
                    values.push(value);
                }
                Ok(Config(Value::Array(values)))
            }
            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Config, M::Error> {
                let mut values = Map::new();
                while let Some(key) = map.next_key::<String>()? {
                    let Config(value) = map.next_value()?;
                    if values.insert(key, value).is_some() {
                        return Err(M::Error::custom("Duplicate authentication field"));
                    }
                }
                Ok(Config(Value::Object(values)))
            }
        }
        deserializer.deserialize_any(Json)
    }
}
