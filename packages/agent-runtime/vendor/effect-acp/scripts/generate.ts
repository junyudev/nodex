#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { make as makeJsonSchemaGenerator } from "@effect/openapi-generator/JsonSchemaGenerator";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const V2_SCHEMA_RELEASE = "schema-v2.0.0-beta.7";
const V1_SCHEMA_RELEASE = "schema-v1.38.0";

interface GenerateCommandError {
  readonly _tag: "GenerateCommandError";
  readonly message: string;
}

interface GeneratedPaths {
  readonly generatedDir: string;
  readonly upstreamSchemaPath: string;
  readonly upstreamMetaPath: string;
  readonly upstreamV1SchemaPath: string;
  readonly upstreamV1MetaPath: string;
  readonly schemaOutputPath: string;
  readonly v1SchemaOutputPath: string;
  readonly metaOutputPath: string;
}

const UpstreamJsonSchemaSchema = Schema.Struct({
  $defs: Schema.Record(Schema.String, Schema.Json),
});
const MetaJsonSchema = Schema.Struct({
  agentMethods: Schema.Record(Schema.String, Schema.String),
  clientMethods: Schema.Record(Schema.String, Schema.String),
  version: Schema.Union([Schema.Number, Schema.String]),
});
const encodeAgentMethods = Schema.encodeEffect(
  Schema.fromJsonString(MetaJsonSchema.fields.agentMethods),
);
const encodeClientMethods = Schema.encodeEffect(
  Schema.fromJsonString(MetaJsonSchema.fields.clientMethods),
);
const encodeVersion = Schema.encodeEffect(Schema.fromJsonString(MetaJsonSchema.fields.version));

const decodeUpstreamSchema = Schema.decodeEffect(Schema.fromJsonString(UpstreamJsonSchemaSchema));
const decodeMetaJson = Schema.decodeEffect(Schema.fromJsonString(MetaJsonSchema));

const getGeneratedPaths = Effect.fn("getGeneratedPaths")(function* () {
  const path = yield* Path.Path;
  const generatedDir = path.join(import.meta.dirname, "..", "src", "_generated");
  return {
    generatedDir,
    upstreamSchemaPath: path.join(generatedDir, "upstream-schema.json"),
    upstreamMetaPath: path.join(generatedDir, "upstream-meta.json"),
    upstreamV1SchemaPath: path.join(generatedDir, "upstream-schema-v1.json"),
    upstreamV1MetaPath: path.join(generatedDir, "upstream-meta-v1.json"),
    schemaOutputPath: path.join(generatedDir, "schema.gen.ts"),
    v1SchemaOutputPath: path.join(generatedDir, "schema-v1.gen.ts"),
    metaOutputPath: path.join(generatedDir, "meta.gen.ts"),
  } satisfies GeneratedPaths;
});

const ensureGeneratedDir = Effect.fn("ensureGeneratedDir")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { generatedDir } = yield* getGeneratedPaths();

  yield* fs.makeDirectory(generatedDir, { recursive: true });
});

const downloadFile = Effect.fn("downloadFile")(function* (url: string, outputPath: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  yield* fs.makeDirectory(path.dirname(outputPath), { recursive: true });

  const text = yield* HttpClient.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
  );

  yield* fs.writeFileString(outputPath, text);
});

const downloadSchemas = Effect.fn("downloadSchemas")(function* (
  tag: string,
  paths: { readonly schema: string; readonly meta: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const baseUrl = `https://github.com/agentclientprotocol/agent-client-protocol/releases/download/${tag}`;

  yield* Effect.all(
    [
      downloadFile(`${baseUrl}/schema.unstable.json`, paths.schema),
      downloadFile(`${baseUrl}/meta.unstable.json`, paths.meta),
    ],
    { concurrency: 2 },
  );

  yield* Effect.addFinalizer(() =>
    Effect.all([fs.remove(paths.schema), fs.remove(paths.meta)]).pipe(
      Effect.ignoreCause({ log: true }),
    ),
  );
});

const readFileString = Effect.fn("readJsonFile")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(filePath);
});

const writeGeneratedFiles = Effect.fn("writeGeneratedFiles")(function* (
  schemaOutput: string,
  v1SchemaOutput: string,
  metaOutput: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const { metaOutputPath, schemaOutputPath, v1SchemaOutputPath } = yield* getGeneratedPaths();

  yield* fs.writeFileString(schemaOutputPath, schemaOutput);
  yield* fs.writeFileString(v1SchemaOutputPath, v1SchemaOutput);
  yield* fs.writeFileString(metaOutputPath, metaOutput);
});

function collectSchemaEntries(
  chunk: string,
): ReadonlyArray<{ readonly name: string; readonly code: string }> {
  const lines = chunk
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("//"));
  const entries: Array<{ name: string; code: string }> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const typeLine = lines[index];
    if (!typeLine?.startsWith("export type ")) {
      continue;
    }

    const constLine = lines[index + 1];
    if (!constLine?.startsWith("export const ")) {
      throw new Error(`Malformed generator output near: ${typeLine}`);
    }

    const match = /^export type ([A-Za-z0-9_]+)/.exec(typeLine);
    if (!match?.[1]) {
      throw new Error(`Could not extract schema name from: ${typeLine}`);
    }

    entries.push({
      name: match[1],
      code: `${typeLine}\n${constLine}`,
    });
    index += 1;
  }

  return entries;
}

function isJsonArray(value: Schema.Json | undefined): value is ReadonlyArray<Schema.Json> {
  return Array.isArray(value);
}

function isSchemaObject(
  value: Schema.Json | undefined,
): value is Readonly<Record<string, Schema.Json>> {
  return value !== undefined && value !== null && typeof value === "object" && !isJsonArray(value);
}

function singleRequiredProperty(schema: Schema.Json | undefined) {
  if (!isSchemaObject(schema) || !isSchemaObject(schema.properties)) return undefined;
  if (Object.keys(schema).length !== 2 || Object.keys(schema.properties).length !== 1)
    return undefined;
  const [entry] = Object.entries(schema.properties);
  const required = schema.required;
  if (
    entry === undefined ||
    !isJsonArray(required) ||
    required.length !== 1 ||
    required[0] !== entry[0]
  )
    return undefined;
  return entry;
}

// A string toolCallId requires a string sessionId. Keep the unattributed and
// attributed forms as disjoint branches so both validation and generated types
// express the requirement.
function normalizeStringPropertyImplication(
  schema: Record<string, Schema.Json>,
): Record<string, Schema.Json> {
  const { if: condition, then: consequence, properties, ...base } = schema;
  const antecedent = singleRequiredProperty(condition);
  const consequent = singleRequiredProperty(consequence);
  if (
    !isSchemaObject(properties) ||
    antecedent === undefined ||
    consequent === undefined ||
    JSON.stringify(antecedent[1]) !== '{"type":"string"}' ||
    JSON.stringify(consequent[1]) !== '{"type":"string"}' ||
    base.else !== undefined ||
    base.anyOf !== undefined ||
    base.oneOf !== undefined
  )
    throw new Error("Unsupported ACP conditional schema");

  const [when] = antecedent;
  const [required] = consequent;
  const nonNullProperty = (key: string) => {
    const property = properties[key];
    if (!isSchemaObject(property) || !isJsonArray(property.anyOf) || property.anyOf.length !== 2)
      throw new Error("Expected a nullable ACP attribution property");
    const [reference, nil] = property.anyOf;
    if (
      !isSchemaObject(reference) ||
      typeof reference.$ref !== "string" ||
      JSON.stringify(nil) !== '{"type":"null"}'
    )
      throw new Error("Expected a nullable ACP identifier reference");
    const { anyOf: _alternatives, ...annotations } = property;
    return { ...reference, ...annotations };
  };
  return {
    ...base,
    properties,
    anyOf: [
      { properties: { [when]: { type: "null" } } },
      {
        properties: { [when]: nonNullProperty(when), [required]: nonNullProperty(required) },
        required: [when, required],
      },
    ],
  };
}

// Keywords whose value maps names to subschemas, so a property named `anyOf` or
// `type` is never read as a keyword of the map itself.
const SCHEMA_MAP_KEYWORDS = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
]);
const DATA_KEYWORDS = new Set(["const", "enum", "required"]);

function mapSubschemas(
  value: Readonly<Record<string, Schema.Json>>,
  transform: (schema: Schema.Json) => Schema.Json,
): Record<string, Schema.Json> {
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      if (DATA_KEYWORDS.has(key) || isAnnotationKeyword(key)) return [key, child];
      if (
        SCHEMA_MAP_KEYWORDS.has(key) &&
        child !== null &&
        typeof child === "object" &&
        !isJsonArray(child)
      ) {
        return [
          key,
          Object.fromEntries(
            Object.entries(child).map(([name, schema]) => [name, transform(schema)]),
          ),
        ];
      }
      return [key, transform(child)];
    }),
  );
}

// ACP forbids the keys of a sibling variant, such as an elicitation scope that
// names both a session and a request, with `propertyNames: { not: ... }`.
// Express each forbidden key as an optional property that admits no value.
function withForbiddenPropertyNames(
  value: Readonly<Record<string, Schema.Json>>,
): Readonly<Record<string, Schema.Json>> {
  const propertyNames = value.propertyNames;
  if (propertyNames === undefined) return value;
  const exclusion =
    propertyNames !== null && typeof propertyNames === "object" && !isJsonArray(propertyNames)
      ? propertyNames.not
      : undefined;
  if (
    exclusion === null ||
    typeof exclusion !== "object" ||
    isJsonArray(exclusion) ||
    Object.keys(propertyNames as object).length !== 1
  )
    throw new Error("Unsupported ACP property name constraint");
  const forbidden =
    typeof exclusion.const === "string"
      ? [exclusion.const]
      : isJsonArray(exclusion.enum) && exclusion.enum.every((name) => typeof name === "string")
        ? (exclusion.enum as ReadonlyArray<string>)
        : undefined;
  const properties = value.properties ?? {};
  if (
    forbidden === undefined ||
    properties === null ||
    typeof properties !== "object" ||
    isJsonArray(properties) ||
    forbidden.some((name) => Object.hasOwn(properties, name))
  )
    throw new Error("Unsupported ACP property name exclusion");
  const { propertyNames: _propertyNames, ...rest } = value;
  return {
    ...rest,
    properties: {
      ...properties,
      ...Object.fromEntries(forbidden.map((name) => [name, { not: {} }])),
    },
  };
}

// The Effect generator accepts `not: {}` as Never but lacks other exclusions.
// Translate ACP's discriminator exclusions into equivalent string patterns.
function normalizeExclusions(normalizedObject: Record<string, Schema.Json>): void {
  const exclusion = normalizedObject.not;
  if (exclusion === undefined) return;
  if (!isSchemaObject(exclusion)) throw new Error("Unsupported ACP schema exclusion");
  if (Object.keys(normalizedObject).length === 1 && Object.keys(exclusion).length === 0) return;

  const propertyExclusion = singleRequiredProperty(exclusion);
  if (propertyExclusion !== undefined) {
    const [key, denied] = propertyExclusion;
    const properties = normalizedObject.properties;
    if (
      !isSchemaObject(denied) ||
      Object.keys(denied).length !== 1 ||
      typeof denied.const !== "string" ||
      !isSchemaObject(properties) ||
      Object.hasOwn(properties, key)
    )
      throw new Error("Unsupported ACP property value exclusion");
    // The v1 string-value setter accepts omitted or unrecognized tags, but
    // a request explicitly tagged boolean must carry a boolean value.
    normalizedObject.properties = {
      ...properties,
      [key]: {
        anyOf: [
          { type: "string", pattern: `^(?!${RegExp.escape(denied.const)}$)[\\s\\S]*$` },
          { type: "boolean" },
          { type: "number" },
          { type: "null" },
          { type: "array", items: {} },
          { type: "object", additionalProperties: true },
        ],
      },
    };
    delete normalizedObject.not;
    return;
  }

  if (!isJsonArray(exclusion.anyOf)) throw new Error("Unsupported ACP schema exclusion");
  const excluded = exclusion.anyOf.map((variant) => {
    if (!isSchemaObject(variant)) throw new Error("Invalid ACP excluded variant");
    const properties = variant.properties;
    if (!isSchemaObject(properties)) throw new Error("Invalid ACP excluded properties");
    const entries = Object.entries(properties);
    const entry = entries[0];
    if (entries.length !== 1 || entry === undefined) throw new Error("Invalid ACP discriminator");
    const [key, schema] = entry;
    if (!isSchemaObject(schema) || typeof schema.const !== "string")
      throw new Error("Invalid ACP discriminator value");
    return { key, value: schema.const };
  });
  const discriminator = excluded[0]?.key;
  const properties = normalizedObject.properties;
  if (
    discriminator === undefined ||
    excluded.some((entry) => entry.key !== discriminator) ||
    !isSchemaObject(properties)
  )
    throw new Error("Unsupported ACP discriminator exclusion");
  const property = properties[discriminator];
  if (!isSchemaObject(property)) throw new Error("Missing ACP discriminator property");
  normalizedObject.properties = {
    ...properties,
    [discriminator]: {
      ...property,
      pattern: `^(?!(?:${excluded.map(({ value }) => RegExp.escape(value)).join("|")})$)[\\s\\S]*$`,
    },
  };
  delete normalizedObject.not;
}

function normalizeSchemaKeywords(value: Schema.Json): Schema.Json {
  if (isJsonArray(value)) {
    return value.map(normalizeSchemaKeywords);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }

  const normalizedObject = mapSubschemas(
    withForbiddenPropertyNames(value),
    normalizeSchemaKeywords,
  );
  normalizeExclusions(normalizedObject);
  // An unconstrained anyOf arm admits every JSON value. Decode it first so
  // a structured arm cannot strip fields from a value ACP preserves as sent.
  const alternatives = normalizedObject.anyOf;
  if (isJsonArray(alternatives)) {
    const openIndex = alternatives.findIndex(
      (member) => isSchemaObject(member) && Object.keys(member).every(isAnnotationKeyword),
    );
    if (openIndex > 0) {
      normalizedObject.anyOf = [
        alternatives[openIndex]!,
        ...alternatives.slice(0, openIndex),
        ...alternatives.slice(openIndex + 1),
      ];
    }
  }
  // ACP narrows an error's `data` for particular codes with `if`/`then`. Effect
  // has no conditional schema. Error data stays open and preserves the payload.
  if (normalizedObject.if !== undefined || normalizedObject.then !== undefined) {
    const condition = normalizedObject.if;
    const code =
      condition !== null && typeof condition === "object" && !isJsonArray(condition)
        ? condition.properties
        : undefined;
    if (
      code === null ||
      typeof code !== "object" ||
      isJsonArray(code) ||
      Object.keys(code).join() !== "code" ||
      normalizedObject.else !== undefined
    )
      return normalizeStringPropertyImplication(normalizedObject);
    delete normalizedObject.if;
    delete normalizedObject.then;
  }
  if (normalizedObject.unevaluatedProperties !== undefined) {
    if (normalizedObject.unevaluatedProperties !== true)
      throw new Error("Unsupported ACP unevaluated properties constraint");
    normalizedObject.additionalProperties = true;
    delete normalizedObject.unevaluatedProperties;
  }
  if (isJsonArray(normalizedObject.oneOf)) {
    const discriminator = normalizedObject.discriminator;
    const propertyName =
      discriminator !== null && typeof discriminator === "object" && !isJsonArray(discriminator)
        ? discriminator.propertyName
        : undefined;
    const values = normalizedObject.oneOf.map((entry) => {
      if (entry === null || typeof entry !== "object" || isJsonArray(entry)) return undefined;
      if (typeof entry.const === "string") return entry.const;
      const properties = entry.properties;
      if (
        typeof propertyName !== "string" ||
        properties === null ||
        typeof properties !== "object" ||
        isJsonArray(properties)
      )
        return undefined;
      const property = properties[propertyName];
      return property !== null && typeof property === "object" && !isJsonArray(property)
        ? property.const
        : undefined;
    });
    if (
      values.every((entry) => typeof entry === "string") &&
      new Set(values).size === values.length
    ) {
      normalizedObject.anyOf = normalizedObject.oneOf;
      delete normalizedObject.oneOf;
    }
  }
  const typeValue = normalizedObject.type;

  if (!isJsonArray(typeValue)) {
    return normalizedObject;
  }

  const normalizedTypes = typeValue.filter((entry): entry is string => typeof entry === "string");
  if (normalizedTypes.length !== typeValue.length || !normalizedTypes.includes("null")) {
    return normalizedObject;
  }

  const nonNullTypes = normalizedTypes.filter((entry) => entry !== "null");
  if (nonNullTypes.length !== 1) {
    return normalizedObject;
  }
  const nonNullType = nonNullTypes[0]!;

  const nextObject: Record<string, Schema.Json> = {};
  for (const [key, child] of Object.entries(normalizedObject)) {
    if (key !== "type") {
      nextObject[key] = child;
    }
  }

  return {
    anyOf: [
      {
        ...nextObject,
        type: nonNullType,
      },
      { type: "null" },
    ],
  };
}

// Compare plain types, references, string literals, and unions when an
// intersection narrows a declared property.
function propertyTypes(schema: Schema.Json): ReadonlySet<string> | undefined {
  if (schema === null || typeof schema !== "object" || isJsonArray(schema)) return undefined;
  if (typeof schema.const === "string") return new Set(["string"]);
  if (typeof schema.type === "string") return new Set([schema.type]);
  if (typeof schema.$ref === "string") return new Set([schema.$ref]);
  if (!isJsonArray(schema.anyOf)) return undefined;
  const types = new Set<string>();
  for (const member of schema.anyOf) {
    const memberTypes = propertyTypes(member);
    if (memberTypes === undefined) return undefined;
    for (const type of memberTypes) types.add(type);
  }
  return types;
}

// A variant may narrow a property its base declares, as an idle state's
// `stopReason` is a nullable string narrowed to each known reason.
function isPropertyRefinement(declared: Schema.Json, refined: Schema.Json): boolean {
  const declaredTypes = propertyTypes(declared);
  const refinedTypes = propertyTypes(refined);
  return (
    declaredTypes !== undefined &&
    refinedTypes !== undefined &&
    [...refinedTypes].every((type) => declaredTypes.has(type))
  );
}

const isAnnotationKeyword = (key: string): boolean =>
  ["description", "title", "$comment", "default", "examples", "discriminator"].includes(key) ||
  key.startsWith("x-");

// Distribute object intersections over unions before handing schemas to Effect.
// ACP uses sibling `properties`/`anyOf` and `allOf` references for elicitation scopes.
function flattenCompositions(
  value: Schema.Json,
  definitions: Readonly<Record<string, Schema.Json>>,
): Schema.Json {
  if (isJsonArray(value)) return value.map((child) => flattenCompositions(child, definitions));
  if (value === null || typeof value !== "object") return value;
  const normalized = mapSubschemas(value, (child) => flattenCompositions(child, definitions));
  const { allOf, anyOf, oneOf, ...rest } = normalized;
  // Exclusive alternatives, such as an elicitation's session or request scope,
  // accept the same values as a union, which Effect can intersect.
  const exclusiveOneOf =
    isJsonArray(oneOf) && hasExclusiveBranches(oneOf, definitions) ? oneOf : undefined;
  const base = oneOf !== undefined && exclusiveOneOf === undefined ? { ...rest, oneOf } : rest;
  const merge = (left: Schema.Json, right: Schema.Json): Schema.Json => {
    if (
      left === null ||
      typeof left !== "object" ||
      isJsonArray(left) ||
      right === null ||
      typeof right !== "object" ||
      isJsonArray(right)
    )
      throw new Error("Unsupported ACP schema intersection");
    if (typeof right.$ref === "string") {
      // Keep references when the sibling only describes the referenced schema.
      // Inlining these repeats entire protocol unions in every request schema.
      if (Object.keys(left).every(isAnnotationKeyword)) return { ...right, ...left };
      const target = definitions[right.$ref.replace("#/$defs/", "")];
      if (target === undefined) throw new Error(`Missing ACP definition ${right.$ref}`);
      return merge(left, flattenCompositions(normalizeSchemaKeywords(target), definitions));
    }
    if (isJsonArray(left.anyOf)) return { anyOf: left.anyOf.map((branch) => merge(branch, right)) };
    if (isJsonArray(right.anyOf))
      return { anyOf: right.anyOf.map((branch) => merge(left, branch)) };
    for (const key of Object.keys(left)) {
      if (key === "properties" || key === "required" || isAnnotationKeyword(key)) continue;
      if (right[key] !== undefined && JSON.stringify(left[key]) !== JSON.stringify(right[key])) {
        throw new Error(`Unsupported conflicting ACP schema constraint: ${key}`);
      }
    }
    const result = { ...left, ...right };
    if (
      left.properties &&
      right.properties &&
      typeof left.properties === "object" &&
      !isJsonArray(left.properties) &&
      typeof right.properties === "object" &&
      !isJsonArray(right.properties)
    ) {
      for (const key of Object.keys(left.properties)) {
        const declared = left.properties[key];
        const refined = right.properties[key];
        if (
          declared !== undefined &&
          refined !== undefined &&
          JSON.stringify(declared) !== JSON.stringify(refined) &&
          !isPropertyRefinement(declared, refined)
        ) {
          throw new Error(`Unsupported overlapping ACP schema property: ${key}`);
        }
      }
      result.properties = { ...left.properties, ...right.properties };
    }
    if (isJsonArray(left.required) || isJsonArray(right.required)) {
      result.required = [
        ...new Set([
          ...(isJsonArray(left.required) ? left.required : []),
          ...(isJsonArray(right.required) ? right.required : []),
        ]),
      ];
    }
    return result;
  };
  let combined: Schema.Json = base;
  if (isJsonArray(allOf)) for (const part of allOf) combined = merge(combined, part);
  const alternatives = [anyOf, exclusiveOneOf].filter(isJsonArray);
  if (
    alternatives.length === 1 &&
    !isJsonArray(allOf) &&
    Object.keys(base).every(isAnnotationKeyword)
  ) {
    return { ...base, anyOf: alternatives[0]! };
  }
  for (const branches of alternatives) combined = merge(combined, { anyOf: branches });
  return combined;
}

// Two alternatives are exclusive when one requires a key the other forbids.
function hasExclusiveBranches(
  branches: ReadonlyArray<Schema.Json>,
  definitions: Readonly<Record<string, Schema.Json>>,
): boolean {
  const keys = branches.map((branch) => {
    let resolved = branch;
    while (
      resolved !== null &&
      typeof resolved === "object" &&
      !isJsonArray(resolved) &&
      typeof resolved.$ref === "string"
    ) {
      const target = definitions[resolved.$ref.replace("#/$defs/", "")];
      if (target === undefined) throw new Error(`Missing ACP definition ${resolved.$ref}`);
      resolved = flattenCompositions(normalizeSchemaKeywords(target), definitions);
    }
    if (resolved === null || typeof resolved !== "object" || isJsonArray(resolved))
      return undefined;
    const properties = resolved.properties;
    return {
      required: new Set(
        isJsonArray(resolved.required)
          ? resolved.required.filter((key) => typeof key === "string")
          : [],
      ),
      forbidden: new Set(
        properties !== null && typeof properties === "object" && !isJsonArray(properties)
          ? Object.entries(properties)
              .filter(([, schema]) => JSON.stringify(schema) === '{"not":{}}')
              .map(([key]) => key)
          : [],
      ),
    };
  });
  return keys.every(
    (left, index) =>
      left !== undefined &&
      keys
        .slice(index + 1)
        .every(
          (right) =>
            right !== undefined &&
            ([...left.required].some((key) => right.forbidden.has(key)) ||
              [...right.required].some((key) => left.forbidden.has(key))),
        ),
  );
}

// Effect keeps undeclared fields of an object that does not mention
// `additionalProperties`. ACP receivers ignore unknown fields, so decoded
// protocol values keep only declared fields unless a schema opts into more.
function closeDeclaredObjects(value: Schema.Json): Schema.Json {
  if (isJsonArray(value)) return value.map(closeDeclaredObjects);
  if (value === null || typeof value !== "object") return value;
  const closed = mapSubschemas(value, closeDeclaredObjects);
  const properties = closed.properties;
  return properties !== null &&
    typeof properties === "object" &&
    !isJsonArray(properties) &&
    Object.keys(properties).length > 0 &&
    closed.additionalProperties === undefined
    ? { ...closed, additionalProperties: false }
    : closed;
}

function generateSchemaOutput(
  upstreamSchema: { readonly $defs: Readonly<Record<string, Schema.Json>> },
  release: string,
): { readonly output: string; readonly count: number } {
  const normalizedDefinitions = Object.fromEntries(
    Object.entries(upstreamSchema.$defs).map(([name, schema]) => [
      name,
      closeDeclaredObjects(
        flattenCompositions(normalizeSchemaKeywords(schema), upstreamSchema.$defs),
      ),
    ]),
  );
  const sortedEntries = Object.entries(normalizedDefinitions).toSorted(([left], [right]) =>
    left.localeCompare(right),
  );
  const generatedEntries = new Map<string, string>();
  const generator = makeJsonSchemaGenerator();

  for (const [name, schema] of sortedEntries) {
    generator.addSchema(name, schema as never);
  }

  const generated = generator.generate("openapi-3.1", normalizedDefinitions as never, false).trim();
  if (generated.length > 0) {
    for (const entry of collectSchemaEntries(generated)) {
      if (!generatedEntries.has(entry.name)) {
        generatedEntries.set(entry.name, entry.code);
      }
    }
  }

  return {
    output: [
      "// This file is generated by the effect-acp package. Do not edit manually.",
      `// Current ACP schema release: ${release}`,
      "",
      'import * as Schema from "effect/Schema";',
      "",
      [...generatedEntries.values()].join("\n\n"),
      "",
    ].join("\n"),
    count: generatedEntries.size,
  };
}

const generateSchemas = Effect.fn("generateSchemas")(function* (skipDownload: boolean) {
  const { upstreamMetaPath, upstreamSchemaPath, upstreamV1MetaPath, upstreamV1SchemaPath } =
    yield* getGeneratedPaths();

  yield* ensureGeneratedDir();

  if (!skipDownload) {
    yield* Effect.log(
      `Downloading ACP schema assets for ${V2_SCHEMA_RELEASE} and ${V1_SCHEMA_RELEASE}`,
    );
    yield* Effect.all(
      [
        downloadSchemas(V2_SCHEMA_RELEASE, {
          schema: upstreamSchemaPath,
          meta: upstreamMetaPath,
        }),
        downloadSchemas(V1_SCHEMA_RELEASE, {
          schema: upstreamV1SchemaPath,
          meta: upstreamV1MetaPath,
        }),
      ],
      { concurrency: 2 },
    );
  }

  const upstreamSchema = yield* readFileString(upstreamSchemaPath).pipe(
    Effect.flatMap(decodeUpstreamSchema),
  );
  const upstreamV1Schema = yield* readFileString(upstreamV1SchemaPath).pipe(
    Effect.flatMap(decodeUpstreamSchema),
  );
  const upstreamMeta = yield* readFileString(upstreamMetaPath).pipe(Effect.flatMap(decodeMetaJson));
  const v2Schema = generateSchemaOutput(upstreamSchema, V2_SCHEMA_RELEASE);
  const v1Schema = generateSchemaOutput(upstreamV1Schema, V1_SCHEMA_RELEASE);

  const prelude = [
    `// This file is generated by the effect-acp package. Do not edit manually.`,
    `// Current ACP schema release: ${V2_SCHEMA_RELEASE}`,
    "",
  ];

  const metaOutput = [
    ...prelude,
    `export const AGENT_METHODS = ${yield* encodeAgentMethods(upstreamMeta.agentMethods)} as const;`,
    "",
    `export const CLIENT_METHODS = ${yield* encodeClientMethods(upstreamMeta.clientMethods)} as const;`,
    "",
    `export const PROTOCOL_VERSION = ${yield* encodeVersion(upstreamMeta.version)} as const;`,
    "",
  ].join("\n");

  yield* writeGeneratedFiles(v2Schema.output, v1Schema.output, metaOutput);
  yield* Effect.log(
    `Generated ${v2Schema.count} ACP v2 schemas and ${v1Schema.count} ACP v1 compatibility schemas`,
  );

  const { generatedDir } = yield* getGeneratedPaths();
  // The workspace formatter ignores vendored packages, so format the generated
  // files with the formatter's defaults instead of the repository config.
  const fs = yield* FileSystem.FileSystem;
  const formatterConfig = yield* fs.makeTempFileScoped({ suffix: ".json" });
  yield* fs.writeFileString(formatterConfig, "{}\n");
  yield* Effect.service(ChildProcessSpawner.ChildProcessSpawner).pipe(
    Effect.flatMap((spawner) =>
      spawner.spawn(
        ChildProcess.make("vp", ["fmt", "--config", formatterConfig, generatedDir, "--write"], {
          stdin: "ignore",
          stdout: "inherit",
          stderr: "inherit",
        }),
      ),
    ),
    Effect.flatMap((child) => child.exitCode),
    Effect.tap((code) =>
      code === 0
        ? Effect.void
        : Effect.fail<GenerateCommandError>({
            _tag: "GenerateCommandError",
            message: `vp fmt failed with exit code ${code}`,
          }),
    ),
  );
});

const generateCommand = Command.make(
  "generate",
  {
    skipDownload: Flag.Boolean("skip-download").pipe(Flag.withDefault(false)),
  },
  ({ skipDownload }) => generateSchemas(skipDownload),
).pipe(Command.withDescription("Generate Effect ACP schemas from the pinned ACP release assets."));

const layerRuntime = Layer.mergeAll(
  Logger.layer([Logger.consolePretty()]),
  NodeServices.layer,
  FetchHttpClient.layer,
);

Command.run(generateCommand, { version: "0.0.0" }).pipe(
  Effect.scoped,
  Effect.provide(layerRuntime),
  NodeRuntime.runMain,
);
