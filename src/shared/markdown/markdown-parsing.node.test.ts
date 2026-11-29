import { describe, expect, test } from "vite-plus/test";
import { htmlToBlocks, readMarkdownFile } from "./index";
import {
  writeMarkdown,
  writePortableMarkdown,
  markdownBlockLines,
  readMarkdown,
} from "../nodex-markdown";
import {
  richHtmlPageMarkdown,
  richHtmlSpacerFixtures,
  richHtmlPlainText,
} from "./__fixtures__/rich-html-paste";
import { normalizeRichHtmlBlocks } from "./rich-html-blocks";
import { NODEX_STRUCTURAL_CLIPBOARD_MIME } from "../clipboard-paste";
import {
  readComposerPaste,
  readMarkdownPaste,
  readPageTextPaste,
  readPlainTextBlocks,
  type ClipboardPayload,
} from "./paste";

describe("html import", () => {
  const asMessage = (html: string) => writePortableMarkdown(htmlToBlocks(html));

  describe("HTML import", () => {
    test.each(richHtmlSpacerFixtures)("drops spacer paragraphs from $source", (fixture) => {
      const blocks = htmlToBlocks(fixture.html);
      expect(asMessage(fixture.html).markdown).toBe(
        "composer" in fixture ? fixture.composer : richHtmlPageMarkdown,
      );
      expect(blocks.every((block) => block.type === "paragraph")).toBe(true);
    });

    test("trims breaks across marks and links, preserving nested content and atomic Blocks", () => {
      expect(
        normalizeRichHtmlBlocks([
          {
            type: "paragraph",
            content: [{ type: "text", text: "\n", styles: { bold: true } }],
            children: [{ type: "paragraph", content: [{ type: "text", text: "Child" }] }],
          },
          {
            type: "paragraph",
            content: [
              {
                type: "link",
                href: "https://example.com",
                content: [{ type: "text", text: " \nLinked", styles: { italic: true } }],
              },
              { type: "text", text: "\n", styles: { bold: true } },
            ],
          },
          { type: "image" },
          { type: "paragraph", content: [{ type: "inlineImage", props: { url: "image.png" } }] },
          { type: "codeBlock", content: [{ type: "text", text: "\ncode\n\n" }] },
        ]),
      ).toEqual([
        { type: "paragraph", content: [{ type: "text", text: "Child" }] },
        {
          type: "paragraph",
          content: [
            {
              type: "link",
              href: "https://example.com",
              content: [{ type: "text", text: "Linked", styles: { italic: true } }],
            },
          ],
        },
        { type: "image" },
        { type: "paragraph", content: [{ type: "inlineImage", props: { url: "image.png" } }] },
        { type: "codeBlock", content: [{ type: "text", text: "\ncode\n\n" }] },
      ]);
    });
    test.each([
      [
        "chat line breaks",
        "<span>first line</span><br><span>second line</span>",
        "first line\nsecond line",
      ],
      [
        "interior breaks within one paragraph",
        "<p><br><span>first line<br>second line<br><br>third line</span><br></p>",
        "first line\nsecond line\n<br>third line",
      ],
      [
        "lines written as divs, with an empty line between paragraphs",
        "<div>Buy milk</div><div>Call Sam</div><div><br></div><div>Later</div>",
        "Buy milk\nCall Sam\n\nLater",
      ],
      [
        "mail nested in a direction wrapper",
        '<div dir="ltr">Hi team,<div><br></div><div>The build is <b>green</b>.</div><div>Thanks</div></div>',
        "Hi team,\n\nThe build is **green**.\nThanks",
      ],
      [
        "a document's CSS marks and its weight-resetting wrapper",
        '<b style="font-weight:normal;" id="docs-internal-guid-1"><p><span>Plain paragraph</span></p><p><span style="font-weight:700">Bold</span> and <span style="font-style:italic">slanted</span></p></b>',
        "Plain paragraph\n\n**Bold** and *slanted*",
      ],
      [
        "a web page's structure",
        '<h2>Install</h2><p>Run <code>npm i</code>, then read <a href="https://example.com/docs">the docs</a>.</p><ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul><pre><code class="language-sh">make\nmake test</code></pre>',
        "## Install\n\nRun `npm i`, then read [the docs](https://example.com/docs).\n- one\n- two\n  - nested\n\n```bash\nmake\nmake test\n```",
      ],
      [
        "a spreadsheet's cells",
        "<table><tr><th>Name</th><th>Qty</th></tr><tr><td>Apple</td><td>3</td></tr></table>",
        "| Name | Qty |\n| --- | --- |\n| Apple | 3 |",
      ],
      [
        "checklists",
        '<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo</li></ul>',
        "- [x] done\n- [ ] todo",
      ],
    ])("keeps %s", (_source, html, markdown) => {
      expect(asMessage(html).markdown).toBe(markdown);
    });
  });
});

describe("markdown paste", () => {
  const clipboard = (data: Record<string, string>): ClipboardPayload => ({
    types: Object.keys(data),
    getData: (format) => data[format] ?? "",
  });

  describe("Markdown paste", () => {
    test.each(richHtmlSpacerFixtures)("omits rich HTML spacer lines from $source", (fixture) => {
      expect(
        readMarkdownPaste(
          clipboard({
            "text/html": fixture.html,
            "text/plain": richHtmlPlainText,
          }),
        ),
      ).toBe("composer" in fixture ? fixture.composer : richHtmlPageMarkdown);
    });
    test("rich text from another app arrives as its Markdown, with every line", () => {
      expect(
        readMarkdownPaste(
          clipboard({
            "text/plain": "Steps\none\ntwo\nRead the docs",
            "text/html":
              '<p><b>Steps</b></p><ul><li>one</li><li>two</li></ul><p>Read <a href="https://e.x/docs">the docs</a></p>',
          }),
        ),
      ).toBe("**Steps**\n- one\n- two\n\nRead [the docs](https://e.x/docs)");
      expect(
        readMarkdownPaste(
          clipboard({
            "text/plain": "first line\nsecond line",
            "text/html": "first line<br>second line",
          }),
        ),
      ).toBe("first line\nsecond line");
    });

    test("Markdown a source provides, and Nodex's own copies, arrive as written", () => {
      expect(
        readMarkdownPaste(
          clipboard({
            "text/markdown": "# Title",
            "text/html": "<h1>Other</h1>",
            "text/plain": "x",
          }),
        ),
      ).toBe("# Title");
      expect(
        readMarkdownPaste(
          clipboard({
            "text/plain": "- [ ] task",
            "text/html": "<ul><li>task</li></ul>",
            [NODEX_STRUCTURAL_CLIPBOARD_MIME]: "{}",
          }),
        ),
      ).toBe("- [ ] task");
    });

    test("code from an editor or a code block keeps its exact text", () => {
      const code = "const a = 1;\n\nfunction b() {}";
      expect(
        readMarkdownPaste(
          clipboard({
            "text/plain": code,
            "text/html":
              "<div><div>const a = 1;</div><div><br></div><div>function b() {}</div></div>",
            "vscode-editor-data": '{"mode":"typescript"}',
          }),
        ),
      ).toBe(code);
      expect(
        readMarkdownPaste(
          clipboard({
            "text/plain": code,
            "text/html": `<meta charset="utf-8"><pre style="font-family:'JetBrains Mono'">${code}</pre>`,
          }),
        ),
      ).toBe(code);
    });

    test("plain text is kept when converting the rich copy would lose its words", () => {
      expect(
        readMarkdownPaste(
          clipboard({
            "text/plain": "visible words and more",
            "text/html": "<p>visible words</p>",
          }),
        ),
      ).toBe("visible words and more");
      expect(readMarkdownPaste(clipboard({ "text/plain": "just text" }))).toBe("just text");
      expect(readMarkdownPaste(clipboard({}))).toBeNull();
    });
    test("leaves inline HTML images to the attachment ingress", () => {
      const data = {
        "text/plain": "Before after",
        "text/html": '<p>Before <img src="badge.svg" alt="Badge">after</p>',
      };
      expect(
        readMarkdownPaste({
          types: Object.keys(data),
          getData: (format) => data[format as keyof typeof data] ?? "",
        }),
      ).toBe("Before after");
    });
  });

  const lines = (...texts: string[]) =>
    texts.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }));

  describe("Composer paste", () => {
    const nodexCopy = (plain: string, html: string) =>
      clipboard({ "text/plain": plain, "text/html": html, "blocknote/html": html });

    test("a Page image copied from Nodex joins the attachment row as its Library File", () => {
      expect(
        readComposerPaste(
          nodexCopy(
            "![Banner](nodex://files/banner)",
            '<img src="nodex://files/banner" alt="Banner">',
          ),
        ),
      ).toEqual({ text: null, images: [{ fileId: "banner", caption: "Banner" }] });
    });

    test("a copy made with local file paths still finds each image's File by its rich form", () => {
      expect(
        readComposerPaste(
          nodexCopy(
            "The banner is cut off\n\n![](/Users/me/.nodex/cache/file-exports/abc.png)\n\nSee ![icon](</Users/me/.nodex/cache/file-exports/d e.png>) here",
            '<p>The banner is cut off</p><img src="nodex://files/banner"><p>See <img src="nodex://files/icon" alt="icon"> here</p>',
          ),
        ),
      ).toEqual({
        text: "The banner is cut off\n\nSee here",
        images: [
          { fileId: "banner", caption: "" },
          { fileId: "icon", caption: "icon" },
        ],
      });
    });

    test("images that are not Library Files, and other apps' copies, paste as before", () => {
      const web = nodexCopy(
        "Logo ![logo](https://example.com/logo.png)",
        '<p>Logo <img src="https://example.com/logo.png" alt="logo"></p>',
      );
      expect(readComposerPaste(web)).toEqual({ text: readMarkdownPaste(web), images: [] });
      const other = clipboard({
        "text/plain": "Steps",
        "text/html": '<p><b>Steps</b><img src="nodex://files/banner"></p>',
      });
      expect(readComposerPaste(other)).toEqual({ text: "**Steps**", images: [] });
    });

    test("a copy whose rich form does not match its text keeps its text", () => {
      const copy = nodexCopy(
        "![](nodex://files/a)\n\n![](nodex://files/b)",
        '<img src="nodex://files/a">',
      );
      expect(readComposerPaste(copy)).toEqual({
        text: "![](nodex://files/a)\n\n![](nodex://files/b)",
        images: [],
      });
    });
  });

  describe("Page text paste", () => {
    test("plain text that is not Markdown becomes a Block per line, exactly as written", () => {
      expect(
        readPlainTextBlocks(
          "第一行\n第二行\r\n\n   \n\t缩进  两个空格\nsee https://e.x/a, www.e.x or a@b.co\n",
        ),
      ).toEqual([
        ...lines("第一行", "第二行", "\t缩进  两个空格"),
        ...readMarkdown("see https://e.x/a, www.e.x or a@b.co"),
      ]);
      expect(readPlainTextBlocks("Error: boom\n    at run (job.js:1:2)")).toEqual(
        lines("Error: boom", "    at run (job.js:1:2)"),
      );
      expect(readPlainTextBlocks("    indented first\nnext")).toEqual(
        lines("    indented first", "next"),
      );
      expect(readPlainTextBlocks("AT&amp;T \\* <!-- kept -->")).toEqual(
        lines("AT&amp;T \\* <!-- kept -->"),
      );
      expect(readPlainTextBlocks(" \n\n")).toEqual([]);
    });

    test("plain addresses gain links without changing line text, spacing, entities, or escapes", () => {
      const source =
        "  中文 https://example.com/a_(b)?x=1&y=2.  \n\twww.example.com, me+tag@example.com!\nAT&amp;T \\* https://e.x/?a=1&amp;b=2";
      const blocks = readPlainTextBlocks(source);
      expect(markdownBlockLines(blocks)).toBe(source);
      expect(blocks).toMatchObject([
        {
          content: [
            { text: "  中文 " },
            {
              type: "link",
              href: "https://example.com/a_(b)?x=1&y=2",
              content: [{ text: "https://example.com/a_(b)?x=1&y=2" }],
            },
            { text: ".  " },
          ],
        },
        {
          content: [
            { text: "\t" },
            { type: "link", href: "http://www.example.com" },
            { text: ", " },
            { type: "link", href: "mailto:me+tag@example.com" },
            { text: "!" },
          ],
        },
        {
          content: [{ text: "AT&amp;T \\* " }, { type: "link", href: "https://e.x/?a=1&amp;b=2" }],
        },
      ]);
      const portable = writePortableMarkdown(
        readPlainTextBlocks("see https://example.com or me@example.com"),
      );
      expect(portable).toEqual({
        markdown: "see https://example.com or me@example.com",
        exact: true,
      });
    });

    test.each([
      "# Plan\n\n- one\n- two",
      "**Ship** it\nwith a line break\n\nNext Block",
      "```ts\nconst a = 1;\n```",
      "> quoted",
      "Read [the docs](https://e.x/docs)",
      "| a | b |\n| - | - |\n| 1 | 2 |",
      "---",
    ])("plain text written in Markdown reads as its Blocks: %j", (text) => {
      expect(readPlainTextBlocks(text)).toEqual(readMarkdown(text, "boundary"));
    });

    test("Markdown a source provides reads as Markdown, and plain text alone by its own rule", () => {
      expect(
        readPageTextPaste(clipboard({ "text/markdown": "# Title", "text/plain": "Title" })),
      ).toEqual(readMarkdown("# Title", "boundary"));
      expect(readPageTextPaste(clipboard({ "text/plain": "one\ntwo" }))).toEqual(
        lines("one", "two"),
      );
    });

    test("rich text decides, unless its plain text writes a table", () => {
      expect(
        readPageTextPaste(
          clipboard({ "text/plain": "- a\n- b", "text/html": "<p>- a</p><p>- b</p>" }),
        ),
      ).toEqual([]);
      const table = "| a | b |\n| - | - |\n| 1 | 2 |";
      expect(
        readPageTextPaste(clipboard({ "text/plain": table, "text/html": `<pre>${table}</pre>` })),
      ).toEqual(readMarkdown(table, "boundary"));
    });

    test("code from an editor and Nodex's own copies keep their rich form", () => {
      const table = "| a | b |\n| - | - |\n| 1 | 2 |";
      expect(
        readPageTextPaste(
          clipboard({ "text/plain": table, "vscode-editor-data": '{"mode":"md"}' }),
        ),
      ).toEqual([]);
      expect(
        readPageTextPaste(
          clipboard({ "text/plain": table, "text/markdown": table, "blocknote/html": "<table />" }),
        ),
      ).toEqual([]);
    });
  });
});

describe("Markdown file reading", () => {
  const read = (text: string) => writeMarkdown(readMarkdownFile(text));

  test("reads a file as a document, keeping its front matter as YAML", () => {
    expect(read('\uFEFF---\ntitle: Notes\ncode: "```"\n---\n# Notes\nfirst\nsecond\n')).toBe(
      '````yaml\ntitle: Notes\ncode: "```"\n````\n\n# Notes\n\nfirst second',
    );
    // Empty front matter adds nothing.
    expect(read("---\n---\nBody")).toBe("Body");
  });

  test("leaves rules that only look like front matter as the document's own", () => {
    for (const text of ["---\nJust prose\n---\nAfter", "---\nkey: value\nno closing rule"])
      expect(readMarkdownFile(text)).toEqual(readMarkdown(text, "document"));
  });
});
