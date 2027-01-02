import { describe, expect, test } from "vitest";
import type { ModUiWireNode } from "./protocol";
import { MOD_UI_LIMITS, readModUiTree, type ModUiNode, type ModUiTree } from "./tree";

let nextId = 1;
const node = (
  t: string,
  p: ModUiWireNode["p"] = {},
  ...c: readonly (ModUiWireNode | string)[]
): ModUiWireNode => ({ i: nextId++, t, p, c });
const read = (tree: unknown, previous?: ModUiTree) => {
  const result = readModUiTree(tree, previous);
  if (result.status === "rejected") throw new Error(result.message);
  return result;
};

describe("a tree from a Mod's view", () => {
  test("a mistake costs the element or prop it is in", () => {
    const { tree, problems } = read([
      node(
        "div",
        { style: { position: "fixed" }, onClick: true },
        node("Text", { tone: "loud", size: "small", className: "fixed inset-0" }, "Kept"),
      ),
      node("Image", { src: "https://example.com/pixel.png", alt: "Chart" }),
      node("Link", { href: "javascript:alert(1)" }, "Run"),
      node("Link", { href: "file:///etc/passwd" }, "Read"),
      node("Button", { icon: "constructor", onClick: "alert(1)" }, "Go"),
      node("Progress", { label: "Tests", value: -1, max: "12" }, "ignored"),
      node("Select", { label: "Length", options: [{ value: 5 }, { value: "5" }, "10", {}] }),
    ]);
    const group = tree[0] as ModUiNode;
    expect(group).toMatchObject({ type: "Group", props: {} });
    expect(group.children).toMatchObject([
      { type: "Text", props: { size: "small" }, children: ["Kept"] },
    ]);
    expect(tree.slice(1).map((drawn) => (drawn as ModUiNode).props)).toEqual([
      { alt: "Chart" },
      {},
      {},
      {},
      { label: "Tests", max: 12 },
      {
        label: "Length",
        options: [
          { value: "5", label: "5" },
          { value: "10", label: "10" },
        ],
      },
    ]);
    expect((tree[5] as ModUiNode).children).toEqual([]);
    expect(problems).toEqual(
      expect.arrayContaining([
        "<div> is HTML. Use Nodex elements such as Stack, Row and Text.",
        "Text takes no className. Nodex decides how elements look.",
        'Image needs "src".',
        'Link "href" expects an https:, nodex: or mailto: address, not "javascript:alert(1)".',
      ]),
    );
  });

  test("only what changed gets a new identity", () => {
    const row = node("Item", { title: "Same", onClick: true });
    const options = () => [{ value: "a", label: "A" }];
    const select = node("Select", { label: "Kind", options: options() });
    const list = node("List", {}, row, node("Item", { title: "Before" }));
    const first = read([list, select]);
    const changed = {
      ...list,
      c: [row, { ...(list.c?.[1] as ModUiWireNode), p: { title: "After" } }],
    };
    const sameSelect = { ...select, p: { label: "Kind", options: options() } };
    const second = read([changed, sameSelect], first.tree);
    const rows = ({ tree }: typeof first) => (tree[0] as ModUiNode).children;
    expect(rows(second)[0]).toBe(rows(first)[0]);
    expect(rows(second)[1]).not.toBe(rows(first)[1]);
    expect(second.tree[1]).toBe(first.tree[1]);
    expect(read([changed, sameSelect], second.tree).tree).toBe(second.tree);
  });

  test("a tree Nodex cannot hold is refused as a whole", () => {
    const deep = Array.from({ length: MOD_UI_LIMITS.depth + 1 }).reduce<ModUiWireNode>(
      (child) => node("Stack", {}, child),
      node("Text"),
    );
    const repeated = node("Text");
    const refused = [
      "text",
      [null],
      [{ t: "Text" }],
      [repeated, repeated],
      [deep],
      Array.from({ length: MOD_UI_LIMITS.nodes + 1 }, () => node("Text")),
      [node("Code", {}, "x".repeat(MOD_UI_LIMITS.text + 1))],
    ];
    for (const tree of refused) expect(readModUiTree(tree).status).toBe("rejected");
  });
});
