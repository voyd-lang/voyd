// Generated from apps/cli/policy.voyd by npm run generate:grants. Do not edit.
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StandardGrant {
    pub id: String,
    pub names: Vec<String>,
    pub operations: Vec<String>,
    pub capabilities: Vec<String>,
    pub request: bool,
    pub directory: bool,
}
