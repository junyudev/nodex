import { describe, expect, it } from "vitest";
import type { JsonSchemaType } from "@modelcontextprotocol/sdk/validation";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { McpSchema } from "effect/ai";
import { advertiseMcpTool } from "../mcp/McpToolAdvertisement.ts";
import {
  flattenToolInputSchema,
  portableToolInputSchema,
  toolInputSchemaProblem,
} from "./ToolInputSchema.ts";

const object = (properties: Record<string, unknown>, required: ReadonlyArray<string>) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

describe("MCP tool advertisement", () => {
  it("drops schema noise and validation-only bounds, keeping required nulls, meaningful bounds and descriptions", () => {
    const integer = { type: "integer", minimum: Number.MIN_SAFE_INTEGER, maximum: 30 };
    const nullSchema = { type: "null" };
    const schema = new McpSchema.Tool({
      name: "example",
      inputSchema: {
        type: "object",
        $schema: "https://json-schema.org/draft/2020-12/schema",
        additionalProperties: true,
        properties: {
          count: { description: "Maximum count.", anyOf: [integer, nullSchema] },
          value: {
            anyOf: [text, { anyOf: [integer, { type: "boolean", enum: [true] }] }, nullSchema],
          },
          amount: {
            anyOf: [{ type: "number" }, { type: "string", enum: ["Infinity", "-Infinity", "NaN"] }],
          },
          requiredNullable: { anyOf: [text, nullSchema] },
          id: { type: "string", title: "ID", minLength: 1, maxLength: 512, pattern: "\\S" },
        },
        required: ["requiredNullable"],
      },
    });

    expect(advertiseMcpTool(schema).inputSchema).toEqual({
      type: "object",
      properties: {
        count: { type: "integer", maximum: 30, description: "Maximum count." },
        value: { anyOf: [text, { type: "integer", maximum: 30 }, { type: "boolean" }] },
        amount: { type: "number" },
        requiredNullable: { anyOf: [text, nullSchema] },
        id: { type: "string" },
      },
      required: ["requiredNullable"],
    });
  });

  it("merges a tagged union of objects and keeps only the tag and common fields required", () => {
    const tool = new McpSchema.Tool({
      name: "example",
      inputSchema: {
        type: "object",
        properties: {
          target: {
            oneOf: [
              object(
                {
                  kind: { ...literal("url"), description: "Target kind." },
                  name: text,
                  address: { ...text, description: "Remote address." },
                  port: { type: "integer", maximum: Number.MAX_SAFE_INTEGER },
                },
                ["kind", "name", "address"],
              ),
              object(
                {
                  kind: { type: "string", enum: ["file"] },
                  name: text,
                  address: { ...text, description: "Local file path." },
                },
                ["kind", "name"],
              ),
            ],
          },
        },
      },
    });

    expect(advertiseMcpTool(tool).inputSchema.properties?.target).toEqual(
      object(
        {
          kind: { type: "string", enum: ["url", "file"], description: "Target kind." },
          name: text,
          address: {
            anyOf: [
              { ...text, description: "Remote address." },
              { ...text, description: "Local file path." },
            ],
          },
          port: { type: "integer" },
        },
        ["kind", "name"],
      ),
    );
  });

  it("advertises an options map and drops an alternate JSON-string representation", () => {
    const map = { type: "object", additionalProperties: { anyOf: [text, { type: "boolean" }] } };
    const tool = new McpSchema.Tool({
      name: "example",
      inputSchema: {
        type: "object",
        properties: {
          options: {
            description: "Options by name.",
            anyOf: [
              { type: "array", items: object({ key: text, value: text }, ["key", "value"]) },
              map,
              { type: "string", contentMediaType: "application/json", contentSchema: map },
            ],
          },
          jsonText: {
            anyOf: [{ type: "string", contentMediaType: "application/json" }, { type: "null" }],
          },
        },
      },
    });

    const advertised = advertiseMcpTool(tool);
    expect(advertised.inputSchema.properties?.options).toEqual({
      ...map,
      description: "Options by name.",
    });
    expect(advertised.inputSchema.properties?.jsonText).toEqual({
      type: "string",
      contentMediaType: "application/json",
    });
  });

  it("keeps recursive references, example values and tool metadata intact", () => {
    const ref = { $ref: "#/$defs/Tree" };
    const tree = {
      type: "object",
      properties: { name: text, child: { anyOf: [ref, { type: "null" }] } },
      required: ["name"],
      additionalProperties: true,
    };
    const examples = [
      { name: "leaf", maximum: Number.MAX_SAFE_INTEGER, additionalProperties: true },
    ];
    const tool = new McpSchema.Tool({
      name: "example",
      description: "Write a tree.",
      annotations: { title: "Tree", readOnlyHint: true },
      _meta: { "antigravity/alwaysLoad": true },
      inputSchema: {
        type: "object",
        properties: { tree: { ...ref, examples } },
        $defs: { Tree: tree },
      },
    });

    const advertised = advertiseMcpTool(tool);
    expect(advertised).toMatchObject({
      description: tool.description,
      annotations: tool.annotations,
      _meta: tool._meta,
    });
    expect(advertised.inputSchema.properties?.tree).toEqual({ ...ref, examples });
    expect(tool.inputSchema.$defs).toEqual({ Tree: tree });
    const validate = new AjvJsonSchemaValidator().getValidator(
      advertised.inputSchema as JsonSchemaType,
    );
    expect(validate({ tree: { name: "root", child: { name: "leaf" } } }).valid).toBe(true);
    expect(validate({ tree: { name: "root", child: {} } }).valid).toBe(false);
    expect(validate({ tree: { name: "root", child: null } }).valid).toBe(false);
  });
});
const literal = (value: string) => ({ type: "string", const: value });
const text = { type: "string", maxLength: 80 };

describe("tool input schemas every provider accepts", () => {
  it("names what would make a provider drop a tool", () => {
    expect(toolInputSchemaProblem(object({ name: text }, ["name"]))).toBeUndefined();
    expect(toolInputSchemaProblem({ properties: {} })).toBe("does not declare type object");
    expect(toolInputSchemaProblem({ type: "object", oneOf: [] })).toBe(
      "uses oneOf at the top level",
    );
    expect(toolInputSchemaProblem({ type: "object", anyOf: [], allOf: [] })).toBe(
      "uses anyOf, allOf at the top level",
    );
    expect(toolInputSchemaProblem([])).toBe("is not a JSON object");
  });

  it("keeps advertised patterns to the syntax every Agent's regular expressions share", () => {
    const keyed = (pattern: string) =>
      toolInputSchemaProblem(object({ key: { type: "string", pattern } }, []));
    expect(keyed("^[a-z][a-z0-9_-]{0,63}$")).toBeUndefined();
    expect(keyed("^[^\\s]+$")).toBeUndefined();
    for (const pattern of [
      "^a{1,128}(?![\\s\\S])",
      "^(?=a)",
      "(?<!a)b",
      "(?<name>a)",
      "(a)\\1",
      "^[^\\uD800-\\uDFFF]$",
    ])
      expect(keyed(pattern)).toContain("regular expression engines reject");
    expect(
      toolInputSchemaProblem(
        object({ list: { type: "array", items: { type: "string", pattern: "(?!x)" } } }, []),
      ),
    ).toContain("reject");
    expect(
      toolInputSchemaProblem(object({ fixed: { type: "string", const: "(?!data)" } }, [])),
    ).toBeUndefined();
  });

  it("writes escaped characters literally so every engine reads them", () => {
    const titled = (pattern: string) =>
      portableToolInputSchema(object({ title: { type: "string", pattern } }, [])).properties
        .title as { pattern: string };
    const { pattern } = titled("^[^\\s\\u2028\\u2029][^\\u0009]*$");
    expect(pattern).toBe("^[^\\s\u2028\u2029][^\\x09]*$");
    expect(new RegExp(pattern, "u").test("a\u2028b")).toBe(true);
    expect(new RegExp(pattern, "u").test("\u2028b")).toBe(false);
    // An escaped backslash before `u` is a backslash and a letter, not an escape.
    expect(titled("^\\\\u$").pattern).toBe("^\\\\u$");
    expect(
      toolInputSchemaProblem(object({ title: titled("^\\\\u[^\\u00e9]$") }, [])),
    ).toBeUndefined();
    // A surrogate names no character, so it stays escaped and stays refused.
    expect(toolInputSchemaProblem(object({ title: titled("^[^\\uD800-\\uDFFF]$") }, []))).toContain(
      "reject",
    );
  });

  it("leaves a single object as it is", () => {
    const schema = object({ name: text }, ["name"]);
    expect(flattenToolInputSchema(schema)).toBe(schema);
  });

  it("covers every alternative of a nested discriminated union with one object", () => {
    const flattened = flattenToolInputSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      oneOf: [
        object({ operation: literal("list"), cursor: text }, ["operation"]),
        {
          oneOf: [
            object({ operation: literal("create"), kind: literal("cron"), cwd: text }, [
              "operation",
              "kind",
              "cwd",
            ]),
            object({ operation: literal("create"), kind: literal("heartbeat"), target: text }, [
              "operation",
              "kind",
            ]),
          ],
        },
        object({ operation: literal("delete"), id: { ...text, description: "Exact ID" } }, [
          "operation",
          "id",
        ]),
      ],
    });

    expect(toolInputSchemaProblem(flattened)).toBeUndefined();
    expect(flattened).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        operation: { type: "string", enum: ["list", "create", "delete"] },
        cursor: { ...text, description: "Only with operation list." },
        kind: {
          type: "string",
          enum: ["cron", "heartbeat"],
          description: "Required with operation create.",
        },
        cwd: { ...text, description: "Required with operation create and kind cron." },
        target: { ...text, description: "Only with operation create and kind heartbeat." },
        id: { ...text, description: "Exact ID. Required with operation delete." },
      },
      required: ["operation"],
      additionalProperties: false,
    });
  });

  it("keeps every shape of a field that alternatives define differently", () => {
    const flattened = flattenToolInputSchema({
      anyOf: [
        object({ section: text, items: { type: "array" } }, ["section", "items"]),
        object({ section: text, items: { type: "string" } }, ["section"]),
      ],
    });
    expect(flattened.properties).toEqual({
      section: text,
      items: { anyOf: [{ type: "array" }, { type: "string" }] },
    });
    expect(flattened.required).toEqual(["section"]);
  });

  it("refuses alternatives that are not objects", () => {
    expect(() => flattenToolInputSchema({ oneOf: [{ type: "string" }] })).toThrow("not an object");
  });
});
