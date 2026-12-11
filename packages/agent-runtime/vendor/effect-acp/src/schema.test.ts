import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import * as V1 from "./_generated/schema-v1.gen.ts";
import * as V2 from "./schema.ts";

describe("pinned ACP wire schemas", () => {
  it("validates known content variants without accepting malformed ones as future content", () => {
    const accepts = Schema.is(V2.ContentBlock);
    expect(accepts({ type: "text", text: "hello" })).toBe(true);
    expect(accepts({ type: "text" })).toBe(false);
    expect(accepts({ type: "image", data: "aGVsbG8=" })).toBe(false);
    expect(accepts({ type: "future_content", payload: { value: 1 } })).toBe(true);
  });

  it("requires both the elicitation scope and the selected mode's fields", () => {
    const accepts = Schema.is(V2.CreateElicitationRequest);
    const form = {
      sessionId: "session-1",
      mode: "form",
      message: "Choose a branch",
      requestedSchema: { type: "object", properties: {} },
    };
    expect(accepts(form)).toBe(true);
    expect(accepts({ ...form, requestedSchema: undefined })).toBe(false);
    expect(accepts({ ...form, sessionId: undefined })).toBe(false);
    expect(accepts({ sessionId: "session-1", mode: "url", message: "Sign in" })).toBe(false);
  });

  it("keeps v1 command inputs compatible with native agents", () => {
    const command = { name: "plan", description: "Make a plan", input: { hint: "Task" } };
    expect(Schema.is(V1.AvailableCommand)(command)).toBe(true);
    const v2Command = { ...command, input: { type: "text", hint: "Task" } };
    expect(Schema.is(V2.AvailableCommand)({ type: "command", ...v2Command })).toBe(true);
    expect(Schema.is(V2.AvailableCommand)(v2Command)).toBe(false);
  });

  it.each([V1.MessageMcpRequest, V2.MessageMcpRequest])(
    "requires a session for a tool-attributed MCP message",
    (schema) => {
      const accepts = Schema.is(schema);
      const request = { serverId: "mcp-1", requestId: "request-1", method: "tools/list" };
      expect(accepts(request)).toBe(true);
      expect(accepts({ ...request, toolCallId: null })).toBe(true);
      expect(accepts({ ...request, toolCallId: "tool-1", sessionId: "session-1" })).toBe(true);
      expect(accepts({ ...request, toolCallId: "tool-1" })).toBe(false);
      expect(accepts({ ...request, toolCallId: "tool-1", sessionId: null })).toBe(false);
    },
  );

  it("rejects v1 string values explicitly tagged as boolean", () => {
    const accepts = Schema.is(V1.SetSessionConfigOptionRequest);
    const request = { sessionId: "session-1", configId: "option" };
    expect(accepts({ ...request, value: "model" })).toBe(true);
    expect(accepts({ ...request, type: "future-type", value: "model" })).toBe(true);
    expect(accepts({ ...request, type: "boolean", value: false })).toBe(true);
    expect(accepts({ ...request, type: "boolean", value: "false" })).toBe(false);
  });

  it("rejects a notice without a title in either generation", () => {
    const notice = {
      sessionId: "session-1",
      update: { sessionUpdate: "notice", severity: "info" },
    };
    expect(Schema.is(V1.SessionNotification)(notice)).toBe(false);
    expect(Schema.is(V2.UpdateSessionNotification)(notice)).toBe(false);
  });

  it("keeps an elicitation to exactly one scope", () => {
    const form = {
      mode: "form",
      message: "Choose a branch",
      requestedSchema: { type: "object", properties: {} },
    };
    const accepts = Schema.is(V2.CreateElicitationRequest);
    expect(accepts({ ...form, requestId: 7 })).toBe(true);
    expect(accepts({ ...form, requestId: 7, sessionId: "session-1" })).toBe(false);
  });
});
