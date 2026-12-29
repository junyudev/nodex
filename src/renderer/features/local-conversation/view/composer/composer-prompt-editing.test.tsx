import { history, redo, undo } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { pressWorkbenchChords } from "@/test/workbench-chords";
import { handleComposerPaste, promptClipboardPlugin } from "./composer-prompt-clipboard";
import { buildPromptDoc, promptNodes, readPromptDocText } from "./composer-prompt-document";
import { handlePromptEditingKey, promptEditingPlugins } from "./composer-prompt-editing";

/** Reads a document the way its author sees it: `|` is the caret. */
class Composer {
  static readonly open: Composer[] = [];
  readonly view: EditorView;

  constructor(text = "") {
    const doc = buildPromptDoc(text);
    this.view = new EditorView(document.body.appendChild(document.createElement("div")), {
      state: EditorState.create({
        doc,
        selection: TextSelection.atEnd(doc),
        plugins: [history(), ...promptEditingPlugins, promptClipboardPlugin],
      }),
      handleKeyDown: handlePromptEditingKey,
    });
    Composer.open.push(this);
  }

  get text(): string {
    return readPromptDocText(this.view.state.doc);
  }

  get shape(): string {
    return shapeOf(this.view.state.doc);
  }

  type(text: string): this {
    for (const character of text) {
      const { from, to } = this.view.state.selection;
      const insert = () => this.view.state.tr.insertText(character, from, to);
      if (!this.view.someProp("handleTextInput", (f) => f(this.view, from, to, character, insert)))
        this.view.dispatch(insert());
    }
    return this;
  }

  press(...chords: readonly string[]): this {
    for (const chord of chords) {
      const parts = chord.split("-");
      const key = parts.pop()!;
      const event = new KeyboardEvent("keydown", {
        key,
        code: /^\d$/u.test(key) ? `Digit${key}` : "",
        keyCode: /^\d$/u.test(key) ? key.charCodeAt(0) : 0,
        shiftKey: parts.includes("Shift"),
        ctrlKey: parts.includes("Mod"),
        bubbles: true,
        cancelable: true,
      });
      this.view.someProp("handleKeyDown", (f) => f(this.view, event));
    }
    return this;
  }

  undo(): this {
    undo(this.view.state, this.view.dispatch);
    return this;
  }

  redo(): this {
    redo(this.view.state, this.view.dispatch);
    return this;
  }

  /** Selects from the start of one piece of text to the end of another. */
  select(from: string, to = from): this {
    let start = -1;
    let end = -1;
    this.view.state.doc.descendants((node, position) => {
      if (!node.isText) return;
      const first = node.text!.indexOf(from);
      const last = node.text!.indexOf(to);
      if (first >= 0 && start < 0) start = position + first;
      if (last >= 0) end = position + last + to.length;
    });
    if (start < 0 || end < 0) throw new Error(`Not in the draft: ${from} … ${to}`);
    const { doc, tr } = this.view.state;
    this.view.dispatch(tr.setSelection(TextSelection.create(doc, start, end)));
    return this;
  }

  selectAll(): this {
    const { doc, tr } = this.view.state;
    this.view.dispatch(
      tr.setSelection(TextSelection.between(doc.resolve(0), doc.resolve(doc.content.size))),
    );
    return this;
  }

  copy(kind: "copy" | "cut" = "copy"): Map<string, string> {
    const data = new Map<string, string>();
    this.dispatchClipboard(kind, data);
    return data;
  }

  paste(data: Iterable<readonly [string, string]>): this {
    this.dispatchClipboard("paste", new Map(data));
    return this;
  }

  private dispatchClipboard(type: string, data: Map<string, string>): void {
    const event = new Event(type, { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", {
      value: {
        get types() {
          return [...data.keys()];
        },
        getData: (format: string) => data.get(format) ?? "",
        setData: (format: string, value: string) => data.set(format, value),
        clearData: () => data.clear(),
      },
    });
    if (type === "paste") handleComposerPaste(this.view, event, {});
    else this.view.someProp("handleDOMEvents", (h) => h[type as "copy"]?.(this.view, event));
  }
}

function shapeOf(node: ProseMirrorNode): string {
  if (node.type === promptNodes.mention) return `@${node.attrs.name}`;
  if (node.isText)
    return node.marks.reduce(
      (text, mark) => `${mark.type.name}(${text}${mark.attrs.href ? ` ${mark.attrs.href}` : ""})`,
      node.text!,
    );
  const children = node.children.map(shapeOf);
  switch (node.type) {
    case promptNodes.doc:
      return children.join(" / ");
    case promptNodes.paragraph:
      return children.join("");
    case promptNodes.code_block:
      return `code:${node.attrs.info}<${node.textContent.replaceAll("\n", "⏎")}>`;
    case promptNodes.blockquote:
      return `quote<${children.join(" / ")}>`;
    case promptNodes.list_item: {
      const { checked } = node.attrs;
      return `${checked === null ? "" : checked ? "[x] " : "[ ] "}${children.join(" / ")}`;
    }
    default:
      return `${node.type === promptNodes.ordered_list ? node.attrs.start : ""}list<${children.join(" | ")}>`;
  }
}

afterEach(() => {
  for (const { view } of Composer.open.splice(0)) {
    view.dom.parentElement?.remove();
    view.destroy();
  }
});

describe("typing", () => {
  test.each([
    ["- milk", "list<milk>", "- milk"],
    ["* milk", "list<milk>", "- milk"],
    ["3. milk", "3list<milk>", "3. milk"],
    ["[] milk", "list<[ ] milk>", "- [ ] milk"],
    ["- [x] milk", "list<[x] milk>", "- [x] milk"],
    ["> said", "quote<said>", "> said"],
    ["```ts let a", "code:ts<let a>", "```ts\nlet a\n```"],
    ["a **bold** b", "a strong(bold) b", "a **bold** b"],
    ["a *soft* b", "a em(soft) b", "a *soft* b"],
    ["~~gone~~ b", "strike(gone) b", "~~gone~~ b"],
    ["run `ls *` now", "run code(ls *) now", "run `ls *` now"],
    ["[docs](https://a.dev) b", "link(docs https://a.dev) b", "[docs](https://a.dev) b"],
    ["[notes.md](/repo/notes.md) b", "@notes.md b", "[notes.md](/repo/notes.md) b"],
    // Neither math, names nor calls are formatting.
    ["2 * 3 * 4", "2 * 3 * 4", "2 * 3 * 4"],
    ["__init__.py", "__init__.py", "__init__.py"],
    ["rows[i](a) b", "rows[i](a) b", "rows\\[i](a) b"],
    // Kept as the source it takes effect from.
    ["# Title", "# Title", "# Title"],
    ["| a | b |", "| a | b |", "| a | b |"],
  ])("%s", (typed, shape, text) => {
    const composer = new Composer().type(typed);
    expect(composer.shape).toBe(shape);
    expect(composer.text).toBe(text);
  });

  test("one undo brings back the characters a conversion replaced", () => {
    const composer = new Composer().type("a **b**");
    expect(composer.undo().shape).toBe("a **b**");
    // What is on the screen is what is sent.
    expect(composer.text).toBe("a \\*\\*b**");
    expect(composer.redo().shape).toBe("a strong(b)");
    expect(new Composer().type("- ").undo().type("x").shape).toBe("- x");
  });

  test("a fence opens code with Enter, and a closing one leaves it", () => {
    const composer = new Composer().type("```py").press("Enter").type("def f():");
    composer.press("Shift-Enter").type("  return 1").press("Shift-Enter").type("x");
    expect(composer.shape).toBe("code:py<def f():⏎  return 1⏎  x>");
    composer.press("Shift-Enter").type("```after");
    expect(composer.shape).toBe("code:py<def f():⏎  return 1⏎  x> / after");
  });
});

describe("lists", () => {
  test("Shift+Enter goes on with the list, and leaves it from an empty item", () => {
    const composer = new Composer().type("1. one").press("Shift-Enter").type("two");
    expect(composer.text).toBe("1. one\n2. two");
    expect(composer.press("Shift-Enter", "Shift-Enter").type("done").shape).toBe(
      "1list<one | two> / done",
    );
    expect(composer.text).toBe("1. one\n2. two\n\ndone");
  });

  test("a new task starts undone", () => {
    const composer = new Composer().type("- [x] a").press("Shift-Enter").type("b");
    expect(composer.text).toBe("- [x] a\n- [ ] b");
  });

  test("Tab and Shift+Tab move an item, and never leave the message", () => {
    const composer = new Composer().type("- a").press("Shift-Enter").type("b").press("Tab");
    expect(composer.text).toBe("- a\n  - b");
    expect(composer.press("Tab").text).toBe("- a\n  - b");
    expect(composer.press("Shift-Tab").text).toBe("- a\n- b");
    expect(composer.press("Shift-Tab").shape).toBe("list<a> / b");
  });

  test("Backspace at the start of an item takes it out of the list", () => {
    const composer = new Composer().type("- a").press("Shift-Enter").press("Backspace").type("b");
    expect(composer.shape).toBe("list<a> / b");
  });

  test("a numbered list goes on past what is taken out of it", () => {
    const composer = new Composer("1. a\n2. b\n3. c").select("b").press("Backspace");
    composer.press("Backspace").press("Backspace");
    expect(composer.text).toBe("1. a\n2. c");
  });
});

describe("keys", () => {
  test.each([
    ["Mod-b", "**b**"],
    ["Mod-i", "*b*"],
    ["Mod-Shift-x", "~~b~~"],
    ["Mod-e", "`b`"],
  ])("%s formats the selection and takes it back", (chord, text) => {
    const composer = new Composer("a b c").select("b").press(chord);
    expect(composer.text).toBe(`a ${text} c`);
    expect(composer.press(chord).text).toBe("a b c");
  });

  test("a message keeps only Bold of the workbench's chords", () => {
    const composer = new Composer();
    const text = "- a\n- b c\n\n```\ncode\n```";
    for (const at of ["b", "code"]) {
      const kept = pressWorkbenchChords(composer.view.dom, () => {
        const { doc, tr } = composer.view.state;
        composer.view.dispatch(tr.replaceWith(0, doc.content.size, buildPromptDoc(text).content));
        composer.select(at);
      });
      expect(kept).toEqual(["CmdOrCtrl+B"]);
    }
  });

  test.each([
    ["Mod-Shift-7", "1. a\n2. b"],
    ["Mod-Shift-8", "- a\n- b"],
    ["Mod-Shift-9", "- [ ] a\n- [ ] b"],
  ])("%s makes the selected lines a list and takes it back", (chord, text) => {
    const composer = new Composer("a\nb").selectAll().press(chord);
    expect(composer.text).toBe(text);
    expect(composer.press(chord).text).toBe("a\nb");
  });

  test("clearing a whole message leaves nothing of its formatting", () => {
    const composer = new Composer("- a\n- b\n\n```\ncode\n```").selectAll().press("Backspace");
    expect(composer.shape).toBe("");
    expect(composer.text).toBe("");
  });
});

const RICH = [
  "Look at [notes one.md](/repo/notes one.md) and **fix *this* [@Browser](plugin://browser@x)**:",
  "",
  "  indented",
  "1. first",
  "   - [ ] nested `a|b`",
  "   - [x] done",
  "2. second",
  "",
  "",
  "> quoted __init__.py",
  "> again",
  "",
  "```ts",
  "const a = `x`; // [m.md](/repo/m.md)",
  "",
  "\tif (a) b();",
  "```",
  "| a | b |",
  "| - | - |",
  "end \\* of $x_1$ &amp; it",
].join("\n");

describe("copying", () => {
  test.each([
    ["a\n\nb\nc\n\n\nd"],
    ["  two\n    four\n\ttab"],
    ["1. a\n2. b\n\n3. c"],
    [RICH],
    [`${RICH}\n`],
  ])("another Composer gets exactly the message copied: %j", (text) => {
    const data = new Composer(text).selectAll().copy();
    expect(data.get("text/plain")).toBe(text);
    expect(new Composer().paste(data).text).toBe(text);
    // An app that passes on only text says the same.
    expect(new Composer().paste([["text/plain", data.get("text/plain")!]]).text).toBe(text);
  });

  test("copies part of a line as only its words", () => {
    const composer = new Composer("- one **two** three\n- four");
    expect(composer.select("one", "three").copy().get("text/plain")).toBe("one **two** three");
    expect(composer.select("wo").copy().get("text/plain")).toBe("**wo**");
    expect(new Composer("say ").paste(composer.select("two").copy()).text).toBe("say **two**");
  });

  test("items join the list they are pasted into", () => {
    const data = new Composer("- a\n- b").selectAll().copy();
    expect(new Composer("- x").type("").press("Shift-Enter").paste(data).text).toBe(
      "- x\n- a\n- b",
    );
  });

  test("cutting takes the selection out", () => {
    const composer = new Composer("a\n- b\n- c").select("b", "c");
    const data = composer.copy("cut");
    expect(data.get("text/plain")).toBe("- b\n- c");
    expect(composer.undo().text).toBe("a\n- b\n- c");
  });

  test("other apps get formatting they can read", () => {
    const html = new Composer(RICH).selectAll().copy().get("text/html")!;
    const page = new DOMParser().parseFromString(html, "text/html");
    expect(page.querySelector("strong")!.textContent).toContain("fix this");
    expect(page.querySelectorAll("ol > li > ul > li input[type=checkbox]")).toHaveLength(2);
    expect(page.querySelector("pre > code.language-ts")!.textContent).toContain("\tif (a) b();");
    expect(page.body.textContent).not.toContain("plugin://");
  });
});

describe("pasting", () => {
  test("leaves what is already written character for character", () => {
    const before = "*  odd   spacing\n\n\n1) paren\n\n__x__ \\\\ `` ` ``\n\n***\n";
    const composer = new Composer(before).paste([["text/plain", "- new"]]);
    expect(composer.text).toBe(`${before}- new`);
    expect(composer.undo().text).toBe(before);
  });

  test("shows the lists, code and emphasis of a web page", () => {
    const html =
      "<p>Try <b>this</b>:</p><ul><li>one</li><li>two<ul><li>deep</li></ul></li></ul><pre><code class='language-js'>a();\nb();</code></pre>";
    expect(new Composer().paste([["text/html", html]]).shape).toBe(
      "Try strong(this): / list<one | two / list<deep>> / code:javascript<a();⏎b();>",
    );
    // A note has an element for each line, and an empty one for a line left blank.
    const note =
      "<div><b>Release</b> notes</div><div>second line</div><div><br></div><ul><li>one</li></ul>";
    expect(new Composer().paste([["text/html", note]]).shape).toBe(
      "strong(Release) notes / second line / list<one>",
    );
    expect(new Composer().paste([["text/html", "<p>First<br>second</p>"]]).shape).toBe(
      "First / second",
    );
  });

  test("lines copied from a code editor are a code block, and one line is only text", () => {
    const copy = (text: string, mode = "typescript"): [string, string][] => [
      ["text/plain", text],
      ["text/html", `<div style="font-family: Menlo, monospace;">${text}</div>`],
      ["vscode-editor-data", JSON.stringify({ version: 1, mode })],
    ];
    expect(new Composer("see ").paste(copy("a * b * c")).text).toBe("see a * b * c");
    const composer = new Composer().paste(copy("if (a) {\n  b();\n}"));
    expect(composer.type("why?").shape).toBe("code:typescript<if (a) {⏎  b();⏎}> / why?");
    expect(new Composer().paste(copy("- a\n- b", "markdown")).shape).toBe("list<a | b>");
  });

  test("inside code, text goes in as it is", () => {
    const composer = new Composer("```\nx\n```").select("x");
    composer.paste([
      ["text/plain", "- **a**\n  [b](/c)"],
      ["text/html", "<ul><li>a</li></ul>"],
    ]);
    expect(composer.shape).toBe("code:<- **a**⏎  [b](/c)>");
  });

  test("an address pasted over words links them", () => {
    const composer = new Composer("read the docs").select("docs");
    expect(composer.paste([["text/plain", "https://a.dev/b"]]).text).toBe(
      "read the [docs](https://a.dev/b)",
    );
  });
});
