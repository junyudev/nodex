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

test("a newer manifest version adds nothing and asks for a newer Nodex", () => {
  const views = [view("outline", ["rail"])];
  expect(parseModManifest({ version: 2, views })).toMatchObject({
    status: "rejected",
    message: expect.stringContaining("Update Nodex"),
  });
  expect(parseModManifest({ views })).toMatchObject({ status: "rejected" });
});
