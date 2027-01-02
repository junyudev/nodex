import * as Schema from "effect/Schema";

export class NoWritingAgentError extends Schema.TaggedError<NoWritingAgentError>()(
  "NoWritingAgentError",
  {
    code: Schema.Literal("no_writing_agent"),
    message: Schema.String,
  },
) {}
