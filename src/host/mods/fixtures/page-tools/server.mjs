import { createInterface } from "node:readline";

const serverInfo = { name: "Page Tools", version: "1.0.0" };
const uri = "ui://page-tools/outline.html";
const resource = {
  uri,
  name: "Page outline",
  mimeType: "text/html;profile=mcp-app",
};

const page = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    markdown: { type: "string" },
  },
  required: ["id", "title", "markdown"],
};

const outlineTool = {
  name: "page_outline",
  description: "Read the headings in a Nodex Page.",
  inputSchema: {
    type: "object",
    properties: {
      page,
      file: {
        type: "object",
        properties: { name: { type: "string" }, resourceUri: { type: "string" } },
        required: ["name", "resourceUri"],
      },
    },
  },
  _meta: { ui: { resourceUri: uri } },
};

const pageCommandInput = {
  type: "object",
  properties: { context: { type: "object", properties: { page } } },
  required: ["context"],
};

const countTool = {
  name: "count_words",
  description: "Count words and headings in the Page.",
  inputSchema: pageCommandInput,
};

const editTool = {
  name: "edit_page",
  description: "Open a new chat with the Page editor about the Page.",
  inputSchema: pageCommandInput,
};

/** Recognize Markdown headings and skip examples inside fenced code. */
function headingsFrom(markdown) {
  const headings = [];
  let fence;
  for (const line of markdown.split(/\r?\n/u)) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/u.exec(line)?.[1];
      if (close?.[0] === fence[0] && close.length >= fence.length) fence = undefined;
      continue;
    }
    fence = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) continue;
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/u.exec(line);
    if (!heading) continue;
    const text = heading[2].replace(/[ \t]+#+$/u, "").trim();
    if (text) headings.push({ level: heading[1].length, text });
  }
  return headings;
}

function textContent(text) {
  return [{ type: "text", text }];
}

function countWords(args) {
  const markdown = args.context?.page?.markdown;
  if (typeof markdown !== "string") {
    return { content: textContent("Open a Page to count its words.") };
  }
  const words = markdown.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[’'-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*/gu)?.length ?? 0;
  const headings = headingsFrom(markdown).length;
  return {
    content: textContent(`${words} ${words === 1 ? "word" : "words"}, ${headings} ${headings === 1 ? "heading" : "headings"}`),
    _meta: { "app.jyu.nodex/open": "outline" },
  };
}

/** Opens a new chat on the Mod's own system prompt. The person reads the message and sends it. */
function editPage(args) {
  const subject = args.context?.page;
  if (!subject) return { content: textContent("Open a Page to edit it.") };
  return {
    content: [],
    _meta: {
      "app.jyu.nodex/new-chat": {
        systemPrompt: "editor",
        message: `Read [${subject.title}](nodex://pages/${subject.id}) and suggest what to change first.`,
      },
    },
  };
}

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page outline</title>
<style>
  :root {
    color-scheme: light dark;
    background: var(--color-background-primary, Canvas);
    color: var(--color-text-primary, CanvasText);
    font: 14px/1.5 var(--font-sans, system-ui);
  }
  body { margin: 0; }
  main { max-width: 40rem; padding: 20px 16px; margin-inline: auto; overflow-wrap: anywhere; }
  h1 { margin: 0 0 12px; font-size: 15px; font-weight: 600; }
  p { margin: 0; color: var(--color-text-secondary, GrayText); }
  main:has(ul[hidden]) p { padding-top: 32vh; text-align: center; }
  ul { list-style: none; padding: 0; margin: 0; border-inline-start: 1px solid color-mix(in srgb, currentColor 14%, transparent); }
  li { padding: 3px 0 3px calc(12px + var(--depth) * 14px); }
  li[data-nested] { color: var(--color-text-secondary, GrayText); }
</style>
</head>
<body>
<main aria-label="Page outline">
  <h1 hidden></h1>
  <p role="status">Open a Page and choose Page outline from its Apps, or open an .outline file.</p>
  <ul role="list" aria-label="Headings" hidden></ul>
</main>
<script type="module">
${headingsFrom.toString()}

const title = document.querySelector("h1");
const status = document.querySelector("[role=status]");
const list = document.querySelector("ul");
const pending = new Map();
let nextId = 0;
let file;

const post = (message) => parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
const request = (method, params) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, { resolve, reject });
  post({ id, method, params });
});

function applyTheme(context) {
  const style = document.documentElement.style;
  if (context?.theme === "light" || context?.theme === "dark") style.colorScheme = context.theme;
  for (const [token, value] of Object.entries(context?.styles?.variables ?? {})) {
    if (token.startsWith("--")) style.setProperty(token, value);
  }
}

function render(name, headings) {
  title.textContent = name;
  title.hidden = !name;
  const rows = headings.map(({ level, text }) => {
    const row = document.createElement("li");
    row.style.setProperty("--depth", String(level - 1));
    row.toggleAttribute("data-nested", level > 1);
    row.textContent = text;
    return row;
  });
  list.replaceChildren(...rows);
  list.hidden = !rows.length;
  status.hidden = !!rows.length;
  status.textContent = "No headings.";
}

async function readFile(activeFile) {
  try {
    const result = await request("resources/read", {
      uri: activeFile.resourceUri,
      _meta: { "openai/resource": { representation: "text" } },
    });
    if (file !== activeFile) return;
    const markdown = result.contents[0]?.text;
    if (typeof markdown !== "string") throw new Error("No text resource.");
    render(activeFile.name, headingsFrom(markdown));
  } catch {
    if (file === activeFile) status.textContent = "Could not read this file.";
  }
}

window.addEventListener("message", ({ source, data }) => {
  if (source !== parent || data?.jsonrpc !== "2.0") return;
  const waiter = pending.get(data.id);
  if (waiter && !data.method) {
    pending.delete(data.id);
    if (data.error) waiter.reject(new Error(data.error.message));
    else waiter.resolve(data.result);
    return;
  }

  switch (data.method) {
    case "ui/notifications/host-context-changed":
      applyTheme(data.params);
      break;
    case "ui/notifications/tool-input": {
      const args = data.params.arguments;
      if (args?.page) render(args.page.title, headingsFrom(args.page.markdown));
      if (!args?.file?.resourceUri) break;
      file = args.file;
      void request("resources/subscribe", { uri: file.resourceUri }).catch(() => {});
      void readFile(file);
      break;
    }
    case "notifications/resources/updated":
      if (file?.resourceUri === data.params.uri) void readFile(file);
      break;
    case "ui/resource-teardown":
      file = undefined;
      post({ id: data.id, result: {} });
      break;
  }
});

try {
  const initialized = await request("ui/initialize", {
    appInfo: ${JSON.stringify(serverInfo)},
    appCapabilities: {},
    protocolVersion: "2026-01-26",
  });
  applyTheme(initialized.hostContext);
  post({ method: "ui/notifications/initialized" });
} catch {
  status.textContent = "Could not open the outline.";
}
</script>
</body>
</html>`;

function handle(method, params) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params.protocolVersion,
        serverInfo,
        capabilities: { tools: {}, resources: {} },
      };
    case "tools/list":
      return { tools: [outlineTool, countTool, editTool] };
    case "tools/call": {
      const args = params.arguments ?? {};
      if (params.name === outlineTool.name) {
        const markdown = args.page?.markdown;
        if (typeof markdown !== "string") return { content: [] };
        const headings = headingsFrom(markdown);
        return {
          content: textContent(headings.length ? headings.map(({ text }) => text).join("\n") : "No headings."),
          structuredContent: { headings },
        };
      }
      if (params.name === countTool.name) return countWords(args);
      if (params.name === editTool.name) return editPage(args);
      return undefined;
    }
    case "resources/list":
      return { resources: [resource] };
    case "resources/read":
      return params.uri === uri ? { contents: [{ uri, mimeType: resource.mimeType, text: html }] } : undefined;
    case "ping":
      return {};
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON." } }) + "\n");
    continue;
  }
  if (request?.id === undefined) continue;
  const { id, method, params = {} } = request;
  const result = handle(method, params);
  const reply = result
    ? { result }
    : { error: { code: -32601, message: `Unsupported request: ${method}` } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...reply }) + "\n");
}
