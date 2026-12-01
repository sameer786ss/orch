use rig::tool::{Tool, ToolExecutionError};
use schemars::JsonSchema;
use serde::Deserialize;

use crate::cached_schema;
use crate::skills::read_embedded_skill;
use crate::tools::{tool_failure, ToolError, READ_SKILL};

#[derive(Deserialize, JsonSchema)]
pub struct ReadSkillArgs {
    #[schemars(description = "Name of a skill shown in the system prompt's available-skills list. Use the listed name; matching is case-insensitive after trimming whitespace. Do not guess a skill name that is not listed.")]
    pub name: String,
}

pub struct ReadSkill;

impl Tool for ReadSkill {
    const NAME: &'static str = READ_SKILL;
    type Error = ToolError;
    type Args = ReadSkillArgs;
    type Output = String;

    fn description(&self) -> String {
        "Load and return the full step-by-step guide for a listed skill. When the user's task matches a listed skill, read the guide before starting implementation, follow its applicable workflow and checks, and keep the user's request authoritative. Unknown names return an error."
            .to_string()
    }

    fn parameters(&self) -> serde_json::Value {
        cached_schema!(ReadSkillArgs)
    }

    fn map_error(&self, error: Self::Error) -> ToolExecutionError {
        tool_failure(error)
    }

    async fn call(&self, _ctx: &mut rig::tool::ToolContext, args: Self::Args) -> Result<Self::Output, Self::Error> {
        read_embedded_skill(&args.name).map_err(ToolError::msg)
    }
}
