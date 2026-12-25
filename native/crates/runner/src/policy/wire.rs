// Generated from apps/cli/policy.voyd by npm run generate:grants. Do not edit.
use super::{optional_object, present};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Selection {
    External {
        external: String,
        #[serde(default, deserialize_with = "present")]
        provider: Option<String>,
        #[serde(default, deserialize_with = "present")]
        capabilities: Option<Vec<String>>,
        #[serde(default, deserialize_with = "present")]
        grants: Option<Vec<String>>,
    },
    Adapter {
        adapter: String,
        #[serde(default, deserialize_with = "present")]
        functions: Option<Vec<String>>,
        #[serde(default, deserialize_with = "present")]
        provider: Option<String>,
        #[serde(default, deserialize_with = "present")]
        capabilities: Option<Vec<String>>,
        #[serde(default, deserialize_with = "present")]
        grants: Option<Vec<String>>,
    },
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum Grant {
    Name(String),
    Select(Selection),
}

#[derive(Default, Deserialize)]
#[cfg_attr(test, derive(serde::Serialize))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct ExecutionLimits {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(default, deserialize_with = "present")]
    pub(super) timeout_ms: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(default, deserialize_with = "present")]
    pub(super) max_tasks: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[serde(default, deserialize_with = "present")]
    pub(super) max_output_bytes: Option<usize>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    #[serde(default, deserialize_with = "present")]
    pub(super) grants: Option<Vec<Grant>>,
    #[serde(default, deserialize_with = "optional_object")]
    pub(super) limits: Option<ExecutionLimits>,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Policy {
    #[serde(default, deserialize_with = "present")]
    pub(super) grants: Option<Vec<Grant>>,
    #[serde(default, deserialize_with = "optional_object")]
    pub(super) limits: Option<ExecutionLimits>,
    #[serde(default, deserialize_with = "optional_object")]
    pub(super) request: Option<Request>,
}

impl Selection {
    pub(super) fn shorthand(name: &str) -> Option<Self> {
        let (kind, id) = name.split_once(':')?;
        match kind {
            "external" => Some(Self::External {
                external: id.into(),
                provider: None,
                capabilities: None,
                grants: None,
            }),
            "adapter" => Some(Self::Adapter {
                adapter: id.into(),
                functions: None,
                provider: None,
                capabilities: None,
                grants: None,
            }),
            _ => None,
        }
    }
}

impl ExecutionLimits {
    pub(super) fn rules(&self) -> [super::LimitRule; 3] {
        [
            super::LimitRule {
                name: "timeoutMs",
                value: self.timeout_ms,
                bounds: 1..=2147483647,
                http: false,
            },
            super::LimitRule {
                name: "maxTasks",
                value: self.max_tasks,
                bounds: 0..=9007199254740991,
                http: true,
            },
            super::LimitRule {
                name: "maxOutputBytes",
                value: self.max_output_bytes,
                bounds: 0..=9007199254740991,
                http: true,
            },
        ]
    }
}
