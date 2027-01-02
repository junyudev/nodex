import { expect, test } from "vite-plus/test";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { modManifestFixture } from "../mods/manifest.testkit";
import {
  derivePluginAppEntrypoints,
  packagedModEntrypoints,
  selectPluginAppEntries,
  serverModEntrypoints,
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
    expect(chosen.map(({ entry }) => entry.source)).toMatchObject(
      (target.kind === "global" ? ["alpha", "zulu", "alpha", "zulu"] : ["alpha", "alpha"]).map(
        (toolName) => ({ toolName }),
      ),
    );
  }
  expect(selectPluginAppEntries(catalog, { kind: "file", name: "field.note.old" })).toEqual([]);
});

test("uses the Mod declaration to place its MCP App and diagnoses a tool without UI", () => {
  const mod = modManifestFixture({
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
  const diagnostics: string[] = [];
  const entries = serverModEntrypoints(
    "notes",
    [
      {
        name: "open",
        inputSchema: { type: "object" },
        _meta: { ui: { resourceUri: "ui://notes/open" } },
      },
      { name: "no-ui", inputSchema: { type: "object" } },
    ],
    mod.views,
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

test("orders a Mod's static and server views by its manifest after discovery", () => {
  const { views } = modManifestFixture({
    version: 1,
    views: [
      { id: "one", title: "Zebra", resource: "./views/zebra.html", in: ["rail"] },
      { id: "two", title: "Second", server: "notes", tool: "open", in: ["rail"] },
      { id: "three", title: "Aardvark", resource: "./views/aardvark.html", in: ["rail"] },
    ],
  });
  const entries = [
    ...serverModEntrypoints("notes", [tool("open", [])], views, () => {}),
    ...packagedModEntrypoints(views),
  ].map((entry) => ({ pluginId: "notes", pluginName: "Notes", entryTitle: entry.title, entry }));
  const selected = selectPluginAppEntries(entries.reverse(), { kind: "global" });
  expect(selected.map(({ entry }) => entry.id)).toEqual([
    '[null,"mod","one","global"]',
    '["notes","mod","two","global"]',
    '[null,"mod","three","global"]',
  ]);
});
