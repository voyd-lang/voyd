//! Checked, engine-independent description of a Voyd artifact.
pub mod adapter;
pub mod data;
mod generated;
pub mod scalar;
pub use generated::*;

use anyhow::{Context, Result, bail, ensure};
use std::collections::HashMap;
use std::ops::Deref;
use wasmparser::{Parser, Payload};

pub fn section(wasm: &[u8]) -> Result<&[u8]> {
    custom_section(wasm, SECTION)
}

/// The portable profile embeds one core module with the Voyd descriptor.
/// Ignore nested component metadata and never accept a core program here.
#[cfg(feature = "components")]
pub fn component_contract(wasm: &[u8]) -> Result<&[u8]> {
    let mut module = None;
    let mut depth = 0;
    for payload in Parser::new(0).parse_all(wasm) {
        match payload? {
            Payload::Version { encoding, .. } => {
                ensure!(
                    depth > 0 || encoding == wasmparser::Encoding::Component,
                    "Expected a Wasm component. Rebuild the portable adapter."
                );
                depth += 1;
            }
            Payload::ModuleSection {
                unchecked_range, ..
            } => {
                ensure!(
                    depth == 1 && module.is_none(),
                    "Expected one portable core module"
                );
                module = wasm.get(
                    usize::try_from(unchecked_range.start)?..usize::try_from(unchecked_range.end)?,
                );
            }
            Payload::ImportSection(imports) => ensure!(
                imports.count() == 0,
                "Portable core modules cannot import host functions or memory"
            ),
            Payload::End(_) => depth -= 1,
            _ => {}
        }
    }
    let core = module.context("Missing portable core module")?;
    custom_section(core, "voyd.adapter.1")
}

pub fn custom_section<'a>(wasm: &'a [u8], name: &str) -> Result<&'a [u8]> {
    let mut found = None;
    for payload in Parser::new(0).parse_all(wasm) {
        match payload? {
            Payload::CustomSection(s) if s.name() == name => {
                ensure!(
                    found.replace(s.data()).is_none(),
                    "Duplicate {name} section"
                );
            }
            Payload::Version {
                encoding: wasmparser::Encoding::Component,
                ..
            } => bail!("Expected a core Voyd module"),
            _ => {}
        }
    }
    found.with_context(|| format!("Missing {name} metadata. Recompile with this version of Voyd"))
}

/// The two integer namespaces (string tokens and operation sites) are local
/// to one module. Never use a token from one program in another.
pub struct Metadata {
    artifact: Artifact,
    tokens: HashMap<String, i32>,
    externals: HashMap<usize, adapter::Function>,
}

impl Deref for Metadata {
    type Target = Artifact;
    fn deref(&self) -> &Artifact {
        &self.artifact
    }
}

impl Metadata {
    pub fn parse(section: &[u8]) -> Result<Self> {
        let artifact: Artifact =
            serde_json::from_slice(section).context("Invalid Voyd metadata")?;
        ensure!(
            artifact.strings.first().is_some_and(String::is_empty),
            "Missing empty string token"
        );
        let tokens = artifact
            .strings
            .iter()
            .enumerate()
            .map(|(i, s)| (s.clone(), i as i32))
            .collect::<HashMap<_, _>>();
        ensure!(
            tokens.len() == artifact.strings.len(),
            "Duplicate string token"
        );
        for site in &artifact.sites {
            if matches!(site.op.as_str(), "perform" | "external") {
                let op = site
                    .operation
                    .as_ref()
                    .context("Missing operation contract")?;
                ensure!(
                    matches!(op.mode.as_str(), "tail" | "resume") && !op.id.is_empty(),
                    "Invalid operation {}",
                    op.id
                );
            }
        }
        let mut meta = Self {
            artifact,
            tokens,
            externals: HashMap::new(),
        };
        let mut seen = HashMap::new();
        for (i, site) in meta.artifact.sites.iter().enumerate() {
            if site.op != "external" {
                continue;
            }
            let f = adapter::Function::from_site(&meta, site)?;
            let key = (f.interface_id.clone(), f.function_name.clone());
            if let Some(previous) = seen.insert(key, i) {
                ensure!(
                    meta.external(previous)? == &f,
                    "Conflicting adapter contracts for {}::{}",
                    f.interface_id,
                    f.function_name
                );
            }
            meta.externals.insert(i, f);
        }
        Ok(meta)
    }
    pub fn external(&self, index: usize) -> Result<&adapter::Function> {
        self.externals
            .get(&index)
            .context("Invalid external adapter site")
    }
    pub fn externals(&self) -> impl Iterator<Item = &adapter::Function> {
        self.externals.values()
    }
    pub fn name(&self, token: i32) -> Result<&str> {
        self.strings
            .get(token as usize)
            .map(String::as_str)
            .context("Invalid Voyd token")
    }
    pub fn token(&self, name: &str) -> Result<i32> {
        self.tokens
            .get(name)
            .copied()
            .with_context(|| format!("Unknown Voyd token {name}"))
    }
    pub fn site(&self, index: usize) -> Result<&Site> {
        self.sites.get(index).context("Invalid operation site")
    }
    pub fn entry(&self, name: &str) -> Result<&Signature> {
        self.exports
            .get(name)
            .with_context(|| format!("Unknown public entry {name}"))
    }
    pub fn function(&self, token: i32) -> Result<&Signature> {
        self.functions
            .get(self.name(token)?)
            .context("Invalid closure target")
    }
    pub fn info(&self, id: &str) -> Result<&TypeInfo> {
        self.types
            .get(id)
            .with_context(|| format!("Unknown Voyd type {id}"))
    }
    pub fn canonical<'a>(&'a self, id: &'a str) -> &'a str {
        self.types
            .get(id)
            .and_then(|info| info.canonical.as_deref())
            .unwrap_or(id)
    }
    pub fn field<'a>(&'a self, key: &str, id: &'a str) -> Result<&'a FieldInfo> {
        self.info(id)?
            .fields
            .iter()
            .find(|f| f.name == key)
            .with_context(|| format!("Missing {key} field in {id}"))
    }
}

impl std::fmt::Display for Span {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}:{}..{}", self.file, self.start, self.end)
    }
}
