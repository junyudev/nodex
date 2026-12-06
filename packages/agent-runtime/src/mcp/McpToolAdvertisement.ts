import { isObject } from "effect/Predicate";
import * as Schema from "effect/Schema";
import { McpSchema } from "effect/ai";

type JsonObject = Readonly<Record<string, unknown>>;

const isBareAnyOf = (value: unknown): value is { readonly anyOf: readonly unknown[] } =>
  isObject(value) && Array.isArray(value.anyOf) && Object.keys(value).length === 1;

const isNull = (value: unknown) =>
  isObject(value) && value.type === "null" && Object.keys(value).length === 1;

const isJsonString = (value: unknown) =>
  isObject(value) && value.type === "string" && value.contentMediaType === "application/json";

const isNonFiniteNumber = (value: unknown) => {
  if (!isObject(value) || value.type !== "string" || !Array.isArray(value.enum)) return false;
  const values = value.enum;
  return (
    values.length === 3 && ["NaN", "Infinity", "-Infinity"].every((item) => values.includes(item))
  );
};

const descriptions = (schemas: readonly JsonObject[]) => {
  const text = [...new Set(schemas.map((schema) => schema.description))].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return text.length === 0 ? {} : { description: text.join(" ") };
};

const tagValue = (property: unknown): string | undefined => {
  if (!isObject(property)) return undefined;
  if (typeof property.const === "string") return property.const;
  if (
    Array.isArray(property.enum) &&
    property.enum.length === 1 &&
    typeof property.enum[0] === "string"
  )
    return property.enum[0];
  return undefined;
};

const taggedObjectKeys = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "description",
]);
const isObjectVariant = (
  value: unknown,
): value is JsonObject & { properties: JsonObject; required: readonly string[] } =>
  isObject(value) &&
  value.type === "object" &&
  isObject(value.properties) &&
  Array.isArray(value.required) &&
  (value.additionalProperties === undefined || value.additionalProperties === false) &&
  Object.keys(value).every((key) => taggedObjectKeys.has(key));

/** A tag names the available variants. Only fields required in every variant stay required. */
const mergeTaggedObjects = (branches: readonly unknown[]): JsonObject | undefined => {
  if (branches.length < 2 || !branches.every(isObjectVariant)) return undefined;
  const [first, ...others] = branches;
  if (first === undefined) return undefined;
  const tag = first.required.find((name) => {
    const values = branches.map((branch) => tagValue(branch.properties[name]));
    return (
      !values.includes(undefined) &&
      new Set(values).size === branches.length &&
      others.every((branch) => branch.required.includes(name))
    );
  });
  if (tag === undefined) return undefined;
  const fields = new Map<string, unknown[]>();
  for (const { properties } of branches) {
    for (const [name, property] of Object.entries(properties)) {
      fields.set(name, [...(fields.get(name) ?? []), property]);
    }
  }
  const mergeField = (name: string, options: readonly unknown[]): unknown => {
    if (name === tag) {
      return {
        type: "string",
        enum: options.map(tagValue),
        ...descriptions(options.filter(isObject)),
      };
    }
    const alternatives = options.flatMap((option) =>
      isBareAnyOf(option) ? option.anyOf : [option],
    );
    const unique = [
      ...new Map(alternatives.map((option) => [JSON.stringify(option), option])).values(),
    ];
    return unique.length === 1 ? unique[0] : { anyOf: unique };
  };
  return {
    type: "object",
    properties: Object.fromEntries(
      [...fields].map(([name, options]) => [name, mergeField(name, options)]),
    ),
    required: [
      tag,
      ...first.required.filter(
        (name) => name !== tag && others.every((branch) => branch.required.includes(name)),
      ),
    ],
    ...(branches.every((branch) => branch.additionalProperties === false)
      ? { additionalProperties: false }
      : {}),
    ...descriptions(branches),
  };
};

const isObjectMap = (value: unknown): value is JsonObject =>
  isObject(value) &&
  value.type === "object" &&
  (value.properties === undefined ||
    (isObject(value.properties) && Object.keys(value.properties).length === 0));

const isArrayOfObjects = (value: unknown) =>
  isObject(value) &&
  value.type === "array" &&
  isObject(value.items) &&
  (value.items.type === "object" || typeof value.items.$ref === "string");

const preferObjectMap = (branches: readonly unknown[]) =>
  branches.length === 2 && branches.some(isArrayOfObjects) ? branches.find(isObjectMap) : undefined;

const compactUnion = (
  schema: JsonObject,
  key: "anyOf" | "oneOf",
  optional: boolean,
): JsonObject => {
  const { [key]: union, ...siblings } = schema;
  if (!Array.isArray(union)) return schema;
  const flattened =
    key === "anyOf"
      ? union.flatMap((branch) => (isBareAnyOf(branch) ? branch.anyOf : [branch]))
      : union;
  const nonNull = optional ? flattened.filter((branch) => !isNull(branch)) : flattened;
  const candidates = nonNull.length > 0 ? nonNull : flattened;
  const hasNumber = candidates.some((branch) => isObject(branch) && branch.type === "number");
  const hasNativeInput = candidates.some((branch) => !isJsonString(branch) && !isNull(branch));
  const branches = candidates.filter(
    (branch) =>
      !(hasNativeInput && isJsonString(branch)) && !(hasNumber && isNonFiniteNumber(branch)),
  );
  const replacement =
    branches.length === 1
      ? branches[0]
      : (mergeTaggedObjects(branches) ?? preferObjectMap(branches));
  if (!isObject(replacement)) return { ...siblings, [key]: branches };
  if (
    Object.keys(replacement).some(
      (name) =>
        name !== "description" &&
        Object.hasOwn(siblings, name) &&
        siblings[name] !== replacement[name],
    )
  )
    return { ...siblings, [key]: branches };
  return { ...replacement, ...siblings, ...descriptions([siblings, replacement]) };
};

const schemaMaps = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);
const schemaLists = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const schemaKeywords = new Set([
  "additionalItems",
  "additionalProperties",
  "contains",
  "contentSchema",
  "else",
  "if",
  "items",
  "not",
  "propertyNames",
  "then",
  "unevaluatedItems",
  "unevaluatedProperties",
]);

/**
 * Bounds a model never comes near and the non-blank check only reject what no Agent writes; the
 * decoder still enforces them. A bound a model can meet, such as a title limit, stays advertised.
 */
const NEGLIGIBLE_MAX_LENGTH = 512;
const isValidationOnly = (key: string, value: unknown) =>
  (key === "pattern" && value === "\\S") ||
  (key === "minLength" && value === 1) ||
  (key === "maxLength" && typeof value === "number" && value >= NEGLIGIBLE_MAX_LENGTH) ||
  key === "title";

const compact = (schema: unknown, optional = false): unknown => {
  if (!isObject(schema)) return schema;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const entries = Object.entries(schema).flatMap(([key, value]) => {
    if (key === "additionalProperties" && value === true) return [];
    if (key === "minimum" && value === Number.MIN_SAFE_INTEGER) return [];
    if (key === "maximum" && value === Number.MAX_SAFE_INTEGER) return [];
    if (isValidationOnly(key, value)) return [];
    // Gemini rejects enums that contain non-string values.
    if (key === "enum" && Array.isArray(value) && value.some((item) => typeof item !== "string"))
      return [];
    if (schemaMaps.has(key) && isObject(value)) {
      return [
        [
          key,
          Object.fromEntries(
            Object.entries(value).map(([name, child]) => [
              name,
              compact(child, key === "properties" && !required.has(name)),
            ]),
          ),
        ],
      ];
    }
    if ((schemaLists.has(key) || key === "items") && Array.isArray(value))
      return [[key, value.map((child) => compact(child))]];
    // Defaults, examples and extension values are data, even if they look like schemas.
    return [[key, schemaKeywords.has(key) ? compact(value) : value]];
  });
  return compactUnion(
    compactUnion(Object.fromEntries(entries), "anyOf", optional),
    "oneOf",
    optional,
  );
};

/** Fill in hints for string fields whose codec (such as trimming) has a separate encoded AST. */
const restoreStringHints = (wire: unknown, decoded: unknown): unknown => {
  if (!isObject(wire) || !isObject(decoded) || wire.type !== decoded.type) return wire;
  if (wire.type === "string") {
    const { description, minLength, maxLength } = decoded;
    return {
      ...(description === undefined ? {} : { description }),
      ...(minLength === undefined ? {} : { minLength }),
      ...(maxLength === undefined ? {} : { maxLength }),
      ...wire,
    };
  }
  if (!isObject(wire.properties) || !isObject(decoded.properties)) return wire;
  const decodedFields = decoded.properties;
  return {
    ...wire,
    properties: Object.fromEntries(
      Object.entries(wire.properties).map(([name, property]) => [
        name,
        restoreStringHints(
          property,
          Object.hasOwn(decodedFields, name) ? decodedFields[name] : undefined,
        ),
      ]),
    ),
  };
};

/** Compact the MCP declaration. The registered handler keeps its own full parameter schema. */
export const advertiseMcpTool = (
  tool: McpSchema.Tool,
  parameters?: Schema.Constraint,
): McpSchema.Tool => {
  const { $schema: _dialect, ...input } = tool.inputSchema;
  const compactInput = compact(input);
  // Effect emits the encoded AST's annotations. Read same-shape string hints from the decoded AST.
  const advertisedInput =
    parameters === undefined
      ? compactInput
      : restoreStringHints(
          compactInput,
          compact(
            Schema.toJsonSchemaDocument(Schema.toType(parameters), {
              referencePolicy: () => undefined,
            }).schema,
          ),
        );
  return new McpSchema.Tool({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: advertisedInput as McpSchema.ToolJson,
    outputSchema: tool.outputSchema,
    annotations: tool.annotations,
    icons: tool.icons,
    _meta: tool._meta,
  });
};
