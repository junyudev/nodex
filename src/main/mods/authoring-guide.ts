/** How to write a Nodex Mod, returned to Agents by the `mods` tool. Loaded only on request. */
export const AUTHORING_GUIDE = `# Writing a Nodex Mod

Make a folder for the Mod. A portable package has \`plugin.json\` at the root with
\`"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"\` and a
lowercase package \`name\`, such as \`page-tools\`. You can also start with an
existing \`.codex-plugin/plugin.json\` or \`.claude-plugin/plugin.json\` package
and keep its layout.

- Put each Agent skill in \`skills/<name>/SKILL.md\` with \`name\` and
  \`description\` in its frontmatter. Keep referenced files inside the package.
- In a portable package, declare MCP servers in root \`mcp.json\` with
  \`"$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"\` and
  an \`mcpServers\` object. For a local Node server, an entry named \`page-tools\`
  can use \`{"type":"stdio","command":"node","args":["\${PLUGIN_ROOT}/server.mjs"]}\`.
  Packages using a compatibility layout can keep their root \`.mcp.json\` or
  existing MCP declaration. Serve newline-delimited MCP messages on
  stdin/stdout and log to stderr.

## What the Mod adds to Nodex

Place this v1 manifest at \`app.jyu.nodex/mod.json\` in the package.

\`\`\`json
{
  "version": 1,
  "displayName": "Page Tools",
  "icon": "./icon.svg",
  "glyph": "./glyph.svg",
  "localizations": {
    "zh-CN": {
      "displayName": "页面工具",
      "description": "查看页面大纲和字数。",
      "views": { "outline": "页面大纲" },
      "commands": { "count-words": "统计字数" },
      "themes": { "fern": "蕨绿" }
    }
  },
  "views": [
    {
      "id": "outline",
      "title": "Page outline",
      "server": "page-tools",
      "tool": "page_outline",
      "in": ["rail", "chat", "page", { "files": [".outline"] }]
    },
    {
      "id": "help",
      "title": "Help",
      "resource": "./views/help.html",
      "in": ["rail"]
    }
  ],
  "commands": [
    {
      "id": "count-words",
      "title": "Count words",
      "server": "page-tools",
      "tool": "count_words",
      "context": ["page"]
    }
  ],
  "themes": [
    {
      "id": "fern",
      "title": "Fern",
      "accent": { "light": "#34654b", "dark": "#7dc79a" }
    }
  ]
}
\`\`\`

\`displayName\` and \`icon\` name the Mod in the rail and Customize when the package
manifest has no display name or logo of its own; the icon is a package path to an
SVG or PNG. Provide an optional \`glyph\` as a single-color SVG package path.
Nodex tints the glyph for the rail, palette and menus.

Use optional \`localizations\` to provide a Mod name, a description, and titles
for declared view, command and theme IDs. Tags are BCP 47 language tags such as
\`zh-CN\`. Each field is optional. Nodex looks for a value in the exact display
language tag, then the bare language (such as \`zh\`), then the first declared tag
with the same primary language that provides the value. Matches ignore case.
Missing translations use the package's default description, name or title.

Each contribution needs a title and an id of up to 63 lowercase letters,
digits or hyphens, starting with a letter or digit. Ids must be unique within
their kind. Titles are at most 80 characters. The manifest accepts up to 16
\`views\`, 32 \`commands\` and 8 \`themes\`, and each array may be omitted. A
view's \`in\` names at least one placement. Use \`rail\` for the Workbench rail,
\`chat\` or \`page\` for an app beside that surface, and
\`{ "files": [".outline"] }\` for **Open with** on one to 32 file extensions.
A view may have an \`icon\` path relative to the package, such as \`./icon.svg\`.
Themes use six-digit hex accent colors. They show while the Mod applies to all Projects.
\`accent.light\` is required and \`accent.dark\` is optional.

Nodex reads the manifest part by part. It leaves out a contribution with a
mistake, or one that repeats an earlier id, and the rest still works. The same
goes for one translated string, such as a title for an undeclared id. It ignores
kinds, fields, placements and Nodex tools it does not know, which are typos or
belong to a newer Nodex. Diagnostics name both, and mark the second sort \`unknown\`. Only
malformed JSON or another \`version\` keeps the whole manifest from adding
anything.

### Views

Each view declares one source: a \`resource\` or a \`server\` and \`tool\` pair.
A static resource is an HTML file relative to the package root. Bundle its
scripts and styles into that HTML. It opens in the MCP App sandbox with no
network or server process and a 10 MB HTML limit. Both sources receive the
same launch context. A static view also receives
\`{ content: [], structuredContent: <launch context> }\` as its tool result.

The \`server\` matches a key in the package's MCP configuration and \`tool\`
is the name returned by that server's \`tools/list\`. A view's tool declares
\`_meta.ui.resourceUri\`, such as \`ui://page-tools/outline.html\`. Serve the
matching resource from \`resources/read\` with MIME type
\`text/html;profile=mcp-app\`. Nodex calls the tool when it opens the view.
A view beside a Page receives \`page: { id, title, markdown }\` in its arguments.

The view talks to Nodex over MCP Apps JSON-RPC on \`postMessage\`. Send
\`ui/initialize\` and then \`ui/notifications/initialized\`. Handle
\`ui/notifications/tool-input\`, \`ui/notifications/tool-result\`, and
\`ui/resource-teardown\`. Apply \`hostContext.theme\` and
\`hostContext.styles.variables\` from initialization, and update them on
\`ui/notifications/host-context-changed\`. Use CSS tokens such as
\`--color-background-primary\` and \`--color-text-primary\` with fallbacks.

Use the methods the host advertises for the surface. File views receive a
\`file.resourceUri\` and can request \`resources/read\` with text
representation, plus \`resources/subscribe\` and \`resources/unsubscribe\` for
supported files. A file update arrives as \`notifications/resources/updated\`.
Chat views can use \`ui/message\` and \`ui/update-model-context\` when the
composer is available. Use \`ui/open-link\` for links.

### Nodex host methods

Declare the Nodex tools the views need in the top-level \`nodex\` array,
for example \`"nodex": ["get_usage_history"]\`. Each name appears in the
Mod review. Omit tools the views do not use.

- \`app.jyu.nodex/tools/call\` takes \`{ name, arguments? }\` and returns
  an MCP tool result. The current Nodex tool is \`get_usage_history\`.
- \`app.jyu.nodex/clipboard/write\` takes \`{ text }\` or
  \`{ image: "data:image/png;base64,..." }\` and returns \`{}\`.
- \`app.jyu.nodex/files/save\` takes \`{ text, suggestedName, mimeType? }\`
  or \`{ dataUrl, suggestedName, mimeType? }\`. Nodex opens a native save
  dialog and returns \`{ status: "saved" | "cancelled" }\`.
- \`app.jyu.nodex/access/set\` takes \`{ access: "agent-history", granted }\`
  and returns \`{ access }\` after Nodex asks the person.
- A server-backed view can use \`tools/call\` for tools on its own server.
  Command tools are reserved for commands in Nodex.

After initializing the view, send host requests over the MCP App connection.
For example, in an iframe using \`postMessage\`:

\`\`\`js
let nextRequest = 0;
function request(method, params) {
  const id = "mod:" + ++nextRequest;
  return new Promise((resolve, reject) => {
    function receive(event) {
      const reply = event.data;
      if (event.source !== parent || reply?.jsonrpc !== "2.0" || reply.id !== id) return;
      window.removeEventListener("message", receive);
      if (reply.error) reject(new Error(reply.error.message));
      else resolve(reply.result);
    }
    window.addEventListener("message", receive);
    parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  });
}
\`\`\`

### Commands

A command runs from the command palette. Its \`context\` array selects
\`page\`, \`chat\`, and/or \`project\`. An omitted array requests no context.
The arguments contain only the requested context available where the person
ran the command. Declare the corresponding shape in the tool's input schema.

\`\`\`ts
{
  context: {
    page?: { id: string; title: string; markdown: string };
    chat?: { sessionId: string };
    project?: { projectId: string };
  };
}
\`\`\`

Text in the tool result appears as a notification. To also open a view in
this Mod, put its id in the result metadata, for example
\`"_meta": { "app.jyu.nodex/open": "outline" }\`. Nodex keeps command tools
out of the Agent's tool list.

## Load and iterate

1. Call \`mods\` with \`operation: "develop"\` and the absolute \`folder\` path.
   A Mod's servers run as local code with the person's operating system
   permissions, so in a chat without Full access Nodex first shows the person
   what the Mod adds and runs, and the call returns once they answer. Tell them
   it is coming. \`review_declined\` means they chose not to load it.
2. Check the returned contributions, skills, servers, and diagnostics.
3. Edit the source folder in place. Nodex picks up changes automatically and
   does not ask again, unless the Mod's name or folder changes.
   Use \`operation: "diagnostics"\` with the Mod id after each change, or
   call \`develop\` again to reload and inspect the package.
4. Try the contributions in Nodex. When finished, the person can **Keep**
   the Mod, or you can unload it with \`operation: "remove"\` and its id.
   The source folder stays on disk.

Mods cannot add new Block types. Use a view for custom interactive content.
`;
