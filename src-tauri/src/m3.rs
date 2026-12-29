mod hearing_sources;
pub(crate) mod hearing_alerts;
mod agent_config;
mod skill_markdown;
pub(crate) mod pi_paths;
mod ai_runtime;
mod model_output;
mod docx_ops;
mod render;

pub(crate) fn safe_slug(id: &str) -> String {
    crate::canonical_case_storage_key(id)
}

pub use agent_config::*;
pub use ai_runtime::*;
pub use docx_ops::*;
pub use render::*;
