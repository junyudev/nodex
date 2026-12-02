import { expect, test } from "vite-plus/test";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { parseModManifest } from "../mods/manifest";
import {
  deriveModAppEntrypoints,
  derivePluginAppEntrypoints,
  selectPluginAppEntries,
} from "./app-entrypoints";

function tool(name: string, entrypoints: unknown[]): Tool {
  return {
    name,
    inputSchema: { type: "object" },
    annotations: { title: "Annotated title" },
    _meta: { ui: { resourceUri: `ui://notes/${name}` }, "openai/ui": { entrypoints } },
  };
}

test("derives only supported app placements and ignores malformed extension declarations", () => {
  const entries = derivePluginAppEntrypoints("notes", [
    tool("open", [
      { type: "global" },
      { type: "global" },
      { type: "thread" },
      { type: "unknown" },
      { type: "file", extensions: [".txt", "invalid"] },
      { type: "file", extensions: [".Fieldnote", ".fieldnote", ".daily.note"] },
    ]),
    {
      name: "no-ui",
      inputSchema: { type: "object" },
      _meta: { "openai/ui": { entrypoints: [{ type: "global" }] } },
    },
  ]);
  expect(entries).toMatchObject([
    { id: '["notes","open","global"]', kind: "global", title: "Annotated title" },
    { id: '["notes","open","thread"]', kind: "thread" },
    { id: '["notes","open","file"]', kind: "file", extensions: [".daily.note", ".fieldnote"] },
  ]);
});

test("chooses the same entry within a plugin regardless of discovery order", () => {
  const tools = ["zulu", "alpha"].map((name) =>
    tool(name, [{ type: "global" }, { type: "file", extensions: [".note"] }]),
  );
  const entries = derivePluginAppEntrypoints("notes", tools);
  const catalog = ["one", "two"].flatMap((pluginId) =>
    entries.map((entry) => ({
      pluginId,
      pluginName: pluginId,
      entryTitle: entry.title,
      entry,
    })),
  );
  for (const target of [{ kind: "global" }, { kind: "file", name: "FIELD.NOTE" }] as const) {
    const chosen = selectPluginAppEntries(catalog, target);
    expect(chosen).toEqual(selectPluginAppEntries([...catalog].reverse(), target));
    expect(chosen.map(({ entry }) => entry.toolName)).toEqual(
      target.kind === "global" ? ["alpha", "zulu", "alpha", "zulu"] : ["alpha", "alpha"],
    );
  }
  expect(selectPluginAppEntries(catalog, { kind: "file", name: "field.note.old" })).toEqual([]);
});

test("uses the Mod declaration to place its MCP App and diagnoses a tool without UI", () => {
  const parsed = parseModManifest({
    version: 1,
    views: [
      {
        id: "notes",
        title: "Field Notes",
        server: "notes",
        tool: "open",
        in: ["rail", "chat", "page", { files: [".Note", ".note", ".Daily.Note"] }],
      },
      { id: "missing-ui", title: "Missing UI", server: "notes", tool: "no-ui", in: ["page"] },
    ],
  });
  if (parsed.status !== "valid") throw new Error("Invalid Mod fixture");
  const diagnostics: string[] = [];
  const entries = deriveModAppEntrypoints(
    "notes",
    [
      {
        name: "open",
        inputSchema: { type: "object" },
        _meta: { ui: { resourceUri: "ui://notes/open" } },
      },
      { name: "no-ui", inputSchema: { type: "object" } },
    ],
    parsed.manifest.views,
    (message) => diagnostics.push(message),
  );
  expect(entries).toMatchObject([
    { kind: "global" },
    { kind: "thread" },
    {
      kind: "page",
      id: '["notes","mod","notes","page"]',
      title: "Field Notes",
      resourceUri: "ui://notes/open",
    },
    { kind: "file", extensions: [".daily.note", ".note"] },
  ]);
  expect(diagnostics).toEqual(['View "missing-ui" requires an MCP App resource on notes/no-ui.']);
});

test("validates Mod view sources, Nodex tool declarations and glyphs at their fields", () => {
  const view = { id: "usage", title: "Usage", in: ["rail"] };
  const resource = "./views/usage.html";
  const valid = {
    version: 1,
    views: [{ ...view, resource }],
    nodex: ["get_usage_history"],
    glyph: "./glyph.svg",
  };
  expect(parseModManifest(valid)).toMatchObject({ status: "valid", manifest: valid });

  const cases = [
    [{ views: [view] }, "views.0.resource", "Declare a resource"],
    [
      { views: [{ ...view, resource, server: "usage", tool: "open" }] },
      "views.0.resource",
      "either",
    ],
    [{ views: [{ ...view, server: "usage" }] }, "views.0.tool", "launch tool"],
    [{ views: [{ ...view, resource: "./../outside.html" }] }, "views.0.resource", "inside"],
    [{ nodex: ["other_tool"] }, "nodex.0", "get_usage_history"],
    [{ nodex: ["get_usage_history", "get_usage_history"] }, "nodex.1", "already declared"],
    [{ glyph: "./glyph.png" }, "glyph", "SVG"],
    [{ glyph: "./../glyph.svg" }, "glyph", "inside"],
  ] as const;
  for (const [patch, field, message] of cases)
    expect(parseModManifest({ ...valid, ...patch })).toMatchObject({
      status: "invalid",
      issues: expect.arrayContaining([{ field, message: expect.stringContaining(message) }]),
    });
});

test("validates localized Mod metadata against declared contribution IDs", () => {
  const manifest = {
    version: 1,
    views: [{ id: "outline", title: "Outline", resource: "./outline.html", in: ["rail"] }],
    commands: [{ id: "count", title: "Count", server: "notes", tool: "count_words" }],
    themes: [{ id: "fern", title: "Fern", accent: { light: "#34654b" } }],
  };
  const localizations = {
    "zh-CN": {
      displayName: "页面工具",
      description: "查看页面大纲和字数。",
      views: { outline: "页面大纲" },
      commands: { count: "统计字数" },
      themes: { fern: "蕨绿" },
    },
    "en-GB": { views: { outline: "Page outline" } },
  };
  expect(parseModManifest({ ...manifest, localizations })).toMatchObject({
    status: "valid",
    manifest: { localizations },
  });
  expect(
    parseModManifest({
      ...manifest,
      localizations: {
        "zh-CN": {
          views: { unknown: "大纲" },
          commands: { outline: "统计" },
          themes: { missing: "绿色" },
        },
      },
    }),
  ).toMatchObject({
    status: "invalid",
    issues: [
      { field: "localizations.zh-CN.views.unknown" },
      { field: "localizations.zh-CN.commands.outline" },
      { field: "localizations.zh-CN.themes.missing" },
    ],
  });
  expect(parseModManifest({ ...manifest, localizations: { zh_CN: {} } })).toMatchObject({
    status: "invalid",
    issues: [{ field: "localizations.zh_CN" }],
  });
});

test("orders a Mod's static and server views by its manifest after discovery", () => {
  const parsed = parseModManifest({
    version: 1,
    views: [
      { id: "one", title: "Zebra", resource: "./views/zebra.html", in: ["rail"] },
      { id: "two", title: "Second", server: "notes", tool: "open", in: ["rail"] },
      { id: "three", title: "Aardvark", resource: "./views/aardvark.html", in: ["rail"] },
    ],
  });
  if (parsed.status !== "valid") throw new Error("Invalid Mod fixture");
  const { views } = parsed.manifest;
  const entries = [
    ...deriveModAppEntrypoints("notes", [tool("open", [])], views, () => {}),
    ...deriveModAppEntrypoints(null, [], views, () => {}),
  ].map((entry) => ({ pluginId: "notes", pluginName: "Notes", entryTitle: entry.title, entry }));
  const selected = selectPluginAppEntries(entries.reverse(), { kind: "global" });
  expect(selected.map(({ entry }) => entry.id)).toEqual([
    '[null,"mod","one","global"]',
    '["notes","mod","two","global"]',
    '[null,"mod","three","global"]',
  ]);
});
