import * as Schema from "effect/Schema";

export class MiniPetError extends Schema.TaggedError<MiniPetError>()("MiniPetError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
