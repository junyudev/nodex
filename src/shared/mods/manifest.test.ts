import { expect, test } from "vitest";
import { isModHostOnlyTool, parseModManifest } from "./manifest";

const read = (value: unknown) => {
  const parsed = parseModManifest(value);
  if (parsed.status === "rejected") throw new Error(parsed.message);
  return parsed;
};
const view = (id: string, placements: unknown) => ({
  id,
  title: id,
  server: "notes",
  tool: id,
  in: placements,
});
const command = (id: string, context: unknown) => ({
  id,
  title: id,
  server: "notes",
  tool: id,
  context,
});

test("a mistake, or a part from a newer Nodex, costs only itself", () => {
  const { manifest, issues } = read({
    version: 1,
    icon: "../outside.svg",
    displayName: "Notes",
    futureParts: [{ id: "later" }],
    views: [
      { ...view("outline", ["rail", "future-place", { files: [".outline"] }]), futureField: true },
      view("nowhere", ["future-place"]),
      view("outline", ["page"]),
    ],
    commands: [
      command("count", ["page"]),
      command("broken", ["selection"]),
      "not a command",
      { ...command("count", ["page"]), tool: "recount" },
    ],
    themes: { id: "not-a-list" },
  });

  expect(manifest).toEqual({
    version: 1,
    displayName: "Notes",
    views: [view("outline", ["rail", { files: [".outline"] }])],
    commands: [command("count", ["page"])],
    themes: [],
    systemPrompts: [],
    skippedCommandTools: [
      { server: "notes", tool: "broken" },
      { server: "notes", tool: "recount" },
    ],
  });
  expect(issues.map(({ kind, field }) => `${kind} ${field}`).toSorted()).toEqual([
    "skipped commands.1.context.0",
    "skipped commands.2",
    "skipped commands.3.id",
    "skipped icon",
    "skipped themes",
    "skipped views.1.in",
    "skipped views.2.id",
    "unknown futureParts",
    "unknown views.0.futureField",
    "unknown views.0.in.1",
    "unknown views.1.in.0",
  ]);
  // Only the person runs commands, so a command Nodex skipped must not hand its tool to Agents.
  expect(isModHostOnlyTool(manifest, "notes", "broken")).toBe(true);
  expect(isModHostOnlyTool(manifest, "notes", "recount")).toBe(true);
  const many = Array.from({ length: 33 }, (_, index) => command(`c${index}`, ["page"]));
  const { manifest: full } = read({ version: 1, commands: many });
  expect(full.commands).toHaveLength(32);
  expect(isModHostOnlyTool(full, "notes", "c32")).toBe(true);
  expect(isModHostOnlyTool(manifest, "notes", "outline")).toBe(false);
});

test("each Nodex tool, view source and translated string is read on its own", () => {
  const { manifest, issues } = read({
    version: 1,
    glyph: "./glyph.png",
    nodex: ["get_usage_history", "future_tool", "get_usage_history"],
    views: [
      { id: "help", title: "Help", resource: "./help.html", in: ["rail"] },
      { id: "torn", title: "Torn", resource: "./torn.html", server: "notes", in: ["rail"] },
    ],
    localizations: {
      "zh-CN": {
        displayName: "笔记",
        description: 7,
        tone: "calm",
        views: { help: "帮助", torn: "残缺", missing: "不存在" },
        commands: ["not a map"],
      },
      "not a tag": { displayName: "Notes" },
      fr: "Notes",
    },
  });

  expect(manifest).toEqual({
    version: 1,
    nodex: ["get_usage_history"],
    views: [{ id: "help", title: "Help", resource: "./help.html", in: ["rail"] }],
    commands: [],
    themes: [],
    systemPrompts: [],
    localizations: { "zh-CN": { displayName: "笔记", views: { help: "帮助", torn: "残缺" } } },
  });
  // A title for a view Nodex left out is not a second mistake.
  expect(issues.map(({ kind, field }) => `${kind} ${field}`).toSorted()).toEqual([
    "skipped glyph",
    "skipped localizations.fr",
    "skipped localizations.not a tag",
    "skipped localizations.zh-CN.commands",
    "skipped localizations.zh-CN.description",
    "skipped localizations.zh-CN.views.missing",
    "skipped nodex.2",
    "skipped views.1.resource",
    "unknown localizations.zh-CN.tone",
    "unknown nodex.1",
  ]);
});

test("a view names exactly one source", () => {
  const base = { id: "usage", title: "Usage", in: ["rail"] };
  const resource = "./views/usage.html";
  const cases = [
    [base, "ui", "Declare a ui"],
    [{ ...base, ui: "./usage.tsx", resource }, "resource", "no other source"],
    [{ ...base, ui: "./usage.tsx", server: "usage", tool: "open" }, "tool", "no other source"],
    [{ ...base, ui: "./usage.html" }, "ui", ".tsx"],
    [{ ...base, resource, server: "usage", tool: "open" }, "resource", "either"],
    [{ ...base, server: "usage" }, "tool", "launch tool"],
    [{ ...base, tool: "open" }, "server", "MCP server"],
    [{ ...base, resource: "./../outside.html" }, "resource", "inside"],
  ] as const;
  for (const [item, field, message] of cases)
    expect(read({ version: 1, views: [item] })).toMatchObject({
      manifest: { views: [] },
      issues: [{ field: `views.0.${field}`, message: expect.stringContaining(message) }],
    });
});

test("a system prompt is a Markdown file of the package or leaves something out", () => {
  const prompt = { id: "reviewer", title: "Code reviewer" };
  const everything = { nodex: true, mods: true, instructions: true };
  const { manifest, issues } = read({
    version: 1,
    systemPrompts: [
      { ...prompt, file: "./prompts/reviewer.md", mods: false },
      { ...prompt, id: "agent-only", nodex: false },
      { ...prompt, id: "standard" },
      { ...prompt, id: "outside", file: "../reviewer.md" },
      { ...prompt, id: "script", file: "./reviewer.js" },
      { ...prompt, id: "inline", text: "Review the change." },
    ],
  });
  expect(manifest.systemPrompts).toMatchObject([
    { ...prompt, file: "./prompts/reviewer.md", ...everything, mods: false },
    { ...prompt, id: "agent-only", ...everything, nodex: false },
  ]);
  expect(issues.map(({ kind, field }) => `${kind} ${field}`)).toEqual([
    "skipped systemPrompts.2.file",
    "skipped systemPrompts.3.file",
    "skipped systemPrompts.4.file",
    "unknown systemPrompts.5.text",
    // Without the words it meant to bring, it is the standard one.
    "skipped systemPrompts.5.file",
  ]);
});

test("only a native view opens in the sidebar", () => {
  const ui = { id: "today", title: "Today", ui: "./today.tsx", server: "notes" };
  const { manifest, issues } = read({
    version: 1,
    views: [{ ...ui, in: ["sidebar", "rail"] }, view("outline", ["sidebar", "page"])],
  });
  expect(manifest.views).toEqual([{ ...ui, in: ["sidebar", "rail"] }, view("outline", ["page"])]);
  expect(issues).toMatchObject([{ kind: "skipped", field: "views.1.in.0" }]);
});

test("a newer manifest version adds nothing and asks for a newer Nodex", () => {
  const views = [view("outline", ["rail"])];
  expect(parseModManifest({ version: 2, views })).toMatchObject({
    status: "rejected",
    message: expect.stringContaining("Update Nodex"),
  });
  expect(parseModManifest({ views })).toMatchObject({ status: "rejected" });
});
