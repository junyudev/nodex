import { describeModUiElements } from "../../shared/mods/ui/elements";
import { MOD_UI_ICONS } from "../../shared/mods/ui/icons";

/** How to write a Nodex Mod, returned to Agents by the `mods` tool. Loaded only on request. */
export const AUTHORING_GUIDE = `# Writing a Nodex Mod

This guide is the whole contract. Nodex's source code says nothing more about it.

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
      "systemPrompts": { "editor": "页面编辑" },
      "themes": { "fern": "蕨绿" }
    }
  },
  "views": [
    {
      "id": "today",
      "title": "Today",
      "ui": "./ui/today.tsx",
      "in": ["sidebar", "rail"]
    },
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
  "systemPrompts": [
    {
      "id": "editor",
      "title": "Page editor",
      "file": "./prompts/editor.md",
      "instructions": false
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
for declared view, command, system prompt and theme IDs. Tags are BCP 47 language tags such as
\`zh-CN\`. Each field is optional. Nodex looks for a value in the exact display
language tag, then the bare language (such as \`zh\`), then the first declared tag
with the same primary language that provides the value. Matches ignore case.
Missing translations use the package's default description, name or title.

Each contribution needs a title and an id of up to 63 lowercase letters,
digits or hyphens, starting with a letter or digit. Ids must be unique within
their kind. Titles are at most 80 characters. The manifest accepts up to 16
\`views\`, 32 \`commands\`, 16 \`systemPrompts\` and 8 \`themes\`, and each array
may be omitted. A view's \`in\` names at least one placement:

- \`rail\`: an icon in the Workbench rail.
- \`chat\`: beside a chat. It is one of the tools in a new tab there, which the
  panel's **+** opens.
- \`page\`: beside a Page, from the menu at the top left of the Page.
- \`{ "files": [".outline"] }\`: **Open with** on a file with one of 1 to 32
  extensions.
- \`sidebar\`: a section in Home. Only a \`ui\` view can have it.

When you finish, tell the person where to find each view.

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

Each view declares one source:

- \`ui\`: a component you write in TypeScript or JavaScript. Nodex draws it with
  its own components, so it looks and behaves like the rest of the app. Choose
  this unless the view needs its own drawing. See [Native views](#native-views).
- \`resource\`: an HTML file in the package, for a canvas, a chart or a page you
  already have. See [HTML views](#html-views).
- \`server\` and \`tool\`: an MCP App that one of the Mod's servers returns. Use
  it for a package that also runs in other MCP hosts.

### Native views

\`ui\` names a \`.tsx\`, \`.jsx\`, \`.ts\` or \`.js\` file whose default export is a
React component. Nodex compiles it: there is no build step and nothing to
install. A view can import \`react\`, \`@nodex/mod-ui\`, and files of its own
package by relative path, including JSON and images. It cannot import other
packages.

\`\`\`tsx
import { useState } from "react";
import { Actions, Button, Empty, Input, Item, List, Stack, useStored } from "@nodex/mod-ui";

export default function Today({ surface }: { surface: string }) {
  const [tasks, setTasks] = useStored<string[]>("tasks", []);
  const [title, setTitle] = useState("");
  const add = () => {
    if (title.trim()) setTasks((all) => [...all, title.trim()]);
    setTitle("");
  };
  return (
    <Stack>
      {tasks.length > 0 && (
        <Actions>
          <Button icon="trash" label="Clear" onClick={() => setTasks([])} />
        </Actions>
      )}
      {tasks.length === 0 && surface !== "sidebar" && <Empty title="Nothing to do" />}
      <List>
        {tasks.map((task) => (
          <Item
            key={task}
            title={task}
            checked={false}
            onCheck={() => setTasks((all) => all.filter((other) => other !== task))}
          />
        ))}
      </List>
      <Input label="Add a task" hideLabel placeholder="Add a task" value={title} onChange={setTitle} onSubmit={add} />
    </Stack>
  );
}
\`\`\`

Write only the elements below. There are no HTML elements, \`className\` or
\`style\`: an element says what something is, and Nodex decides how it looks.
The view has no network. Get data from its server's tools, a Nodex tool or the
Page or file it is open for.

The component receives \`surface\` (\`"rail"\`, \`"chat"\`, \`"page"\`, \`"file"\` or
\`"sidebar"\`), \`page: { id, title, markdown }\` beside a Page, and
\`file: { name, resourceUri }\` for a file. \`page\` follows the Page: the view
renders again with the new text while the person edits. It cannot change the Page.
\`markdown\` is the Page's Nodex Markdown, the text that \`fetch\` returns for it.
A section in Home is narrow and always
in sight: keep it to one short list or status and leave the rest to a rail view.
It runs while the section is open.

\`@nodex/mod-ui\` also has:

- \`useStored(key, initial)\`: \`useState\` that is kept on this computer. All
  native views of the Mod read the same value and follow it live.
- \`useLoad(load, deps?)\`: \`{ data, error, loading, reload }\`.
- \`useFile()\`: the text of the file the view is open for, as \`useLoad\` returns
  it, read again when the file changes.
- \`useNodex()\`: \`{ surface, language, theme, timeZone }\`.
- \`callTool(name, args?)\`: a tool on the view's own \`server\`. Add
  \`"server": "page-tools"\` beside \`ui\`. Returns structured content or text.
- \`callNodex(name, args?)\`: a tool the Mod declares under \`nodex\`.
- \`sendMessage(text)\`: sends a message as the person to the chat the view is
  beside. It goes out at once, or waits its turn while the Agent works, and
  rejects when the chat cannot take it.
- \`startChat({ systemPrompt?, message? })\`: opens a new chat with one of the
  Mod's own [system prompts](#system-prompts) chosen, a message written, or both.
  The person reads it and sends it.
- \`toast(message, { tone? })\`, \`copyText(text)\`,
  \`saveFile({ name, text? | dataUrl?, mimeType? })\`,
  \`requestAccess("agent-history")\`, and \`openLink(href)\`.

\`sendMessage\`, \`startChat\` and \`openLink\` work only right after the person did
something in the view.

Mistakes appear in the Mod's diagnostics with the file and line. An open view
starts again by itself when its package changes; only \`useStored\` values stay.

Elements, with \`?\` after an optional prop:

${describeModUiElements()}

\`Icon\` is an imported image or one of these names: ${Object.keys(MOD_UI_ICONS)
  .map((name) => `\`${name}\``)
  .join(", ")}.

### HTML views

A static resource is an HTML file relative to the package root. Bundle its
scripts and styles into that HTML. It opens in the MCP App sandbox with no
network or server process and a 10 MB HTML limit. Both HTML sources receive
the same launch context. A static view also receives
\`{ content: [], structuredContent: <launch context> }\` as its tool result.

The \`server\` matches a key in the package's MCP configuration and \`tool\`
is the name returned by that server's \`tools/list\`. A view's tool declares
\`_meta.ui.resourceUri\`, such as \`ui://page-tools/outline.html\`. Serve the
matching resource from \`resources/read\` with MIME type
\`text/html;profile=mcp-app\`. Nodex calls the tool when it opens the view.
A view beside a Page receives \`page: { id, title, markdown }\` in its arguments,
as the Page was when the view opened.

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
- \`app.jyu.nodex/chats/new\` takes \`{ systemPrompt?, message? }\`, opens a new
  chat for the person to send, and returns \`{}\`.
- \`app.jyu.nodex/toast/show\` takes \`{ message, tone? }\` and shows one
  short line that goes away. \`tone\` is \`info\`, \`success\`, \`warning\` or \`danger\`.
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

To open a new chat instead, return
\`"_meta": { "app.jyu.nodex/new-chat": { "systemPrompt": "editor", "message": "Read [Field notes](nodex://pages/PAGE_ID) and suggest what to change first." } }\`.
Both fields are optional. \`systemPrompt\` is the id of one of the Mod's own. The
message stands in the chat's composer, after anything the person typed there, and
only they can send it. A Markdown link to a Page appears as the Page.

### System prompts

A system prompt is what a chat's Agent is told about who it is and how to work.
Give the Mod one when its work needs another kind of Agent, such as an editor, a
tutor or a reviewer. For knowledge that any chat can use when it comes up, write a
skill instead.

- \`file\` is a Markdown file of up to 64,000 characters. It stands in place of the
  Agent's own main prompt, so say who the Agent is, what it does and how. Leave
  \`file\` out to keep the Agent's own.
- \`nodex\`, \`mods\` and \`instructions\` are \`true\` unless you turn them off.
  \`nodex\` is Nodex's tools and guidance, \`mods\` the skills and tools of the
  person's other Mods, and \`instructions\` the person's own instructions and files
  such as \`AGENTS.md\`. The chat always has this Mod's own skills and tools, so the
  prompt can rely on them. Turn something off only when it gets in the way.

The person can read all of it before they install the Mod. They choose it for a new
chat, or a command or view of the Mod opens one with it chosen. It cannot change any
other chat, and there is no way to send the first message for them. A chat keeps the
words it started with, so an edit reaches new chats only. Claude Code and Codex can
start with one.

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
4. Read the words of each system prompt once more as the Agent that receives them.
5. Look at every \`ui\` view with \`operation: "preview"\`, as described below.
   Do not control the screen or the person's Nodex to see it. For an HTML view,
   open its file in a browser of your own.
6. Tell the person where the Mod appears. When they like it, they can **Keep** it
   in Customize, which installs a copy, so the source folder may then move or go
   away. You can unload it with \`operation: "remove"\` and its id, which leaves
   the source folder on disk.

### Preview a native view

\`\`\`json
{
  "operation": "preview",
  "id": "focus@nodex-mods",
  "view": "today",
  "surface": "rail",
  "theme": "dark",
  "stored": { "tasks": ["Write the report"] },
  "steps": [
    { "target": "Add a task", "event": "onSubmit", "value": "Call Sam" },
    { "target": "Write the report" }
  ]
}
\`\`\`

It runs the view out of sight and returns a picture of it, an outline of the
elements it drew, the problems it ran into and what it asked Nodex to do.
\`surface\`, \`theme\` and \`language\` choose how it opens; without them it opens in
its first place, light, in Nodex's language. A view beside a Page also needs a
sample \`page: { title, markdown }\`, and one for a file \`file: { name, text }\`.

Each of up to 30 steps does what a person would, to the element with that label,
title or text. \`event\` names the prop when the element has several, such as
\`onCheck\`. \`value\` is what the person enters or chooses. An Input is typed in
by default; \`onSubmit\` types the value and presses Enter.

A preview starts with nothing stored, or with the \`stored\` values you give, and
never touches the person's own. It calls the view's server for real. It writes
down messages, new chats, toasts, copies, saved files and links instead of doing them, and
\`callNodex\` fails in it, so it shows how the view looks when that happens.

Look at the view empty, with real-looking content and with a lot of it, in each
of its places and languages, and do the main action once with \`steps\`.

Mods cannot add new Block types. Use a view for custom interactive content.
`;
