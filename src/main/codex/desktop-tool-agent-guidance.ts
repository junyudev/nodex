/**
 * Everything an Agent is told about Nodex's desktop tools: the Browser skill and plugin
 * description, the Computer Use additions, and the `node_repl` tool and server text.
 *
 * An Agent finds browser control from its tool list and skill list, so each of those
 * surfaces names the capability in the words people use and points to the next step with an
 * absolute path. Nothing here asks the Agent to infer a path or search for another route.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { BROWSER_CONNECTIONS_COMMAND } from "../browser-use/chrome/browser-connection-facts";

/** The materialized Browser skill's name. It covers the in-app Browser and connected browsers. */
export const BROWSER_SKILL_NAME = "control-browsers";
export const BROWSER_SKILL_PATH = path.join("skills", BROWSER_SKILL_NAME, "SKILL.md");
export const COMPUTER_USE_SKILL_PATH = path.join("skills", "computer-use", "SKILL.md");

type ExistingBrowser = { readonly family: string; readonly name: string };

const MAC_EXISTING_BROWSERS: readonly ExistingBrowser[] = [
  { family: "chrome", name: "Chrome" },
  { family: "edge", name: "Edge" },
  { family: "brave", name: "Brave" },
  { family: "opera", name: "Opera" },
  { family: "vivaldi", name: "Vivaldi" },
  { family: "dia", name: "Dia" },
  { family: "arc", name: "Arc" },
];
const WINDOWS_EXISTING_BROWSERS: readonly ExistingBrowser[] = MAC_EXISTING_BROWSERS.slice(0, 2);

const existingBrowsers = (platform: NodeJS.Platform) =>
  platform === "win32" ? WINDOWS_EXISTING_BROWSERS : MAC_EXISTING_BROWSERS;

const series = (items: readonly string[], conjunction: "and" | "or") =>
  items.length <= 2
    ? items.join(` ${conjunction} `)
    : `${items.slice(0, -1).join(", ")} ${conjunction} ${items.at(-1)}`;

/** "Chrome, Edge, …, Dia or Arc" for the platform's supported existing browsers. */
export const existingBrowserNames = (
  platform: NodeJS.Platform,
  conjunction: "and" | "or" = "or",
): string =>
  series(
    existingBrowsers(platform).map(({ name }) => name),
    conjunction,
  );

/** Node's Windows ESM loader needs a file URL for a drive-letter path. */
function moduleSpecifier(modulePath: string, platform: NodeJS.Platform): string {
  if (platform !== "win32") return modulePath;
  return process.platform === "win32"
    ? pathToFileURL(modulePath).href
    : encodeURI(`file:///${modulePath.replaceAll("\\", "/")}`);
}

const YAML_FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/u;
const BROWSER_SKILL_EOF_MARKER =
  "<!-- BROWSER_SKILL_EOF: This is the complete Browser skill. Do not request additional lines. -->";

function browserSkillDescription(platform: NodeJS.Platform): string {
  return [
    `Control web browsers for browser use (browser-use): the in-app Browser, or the user's own ${existingBrowserNames(platform)} with their sign-ins.`,
    "Use it to open and navigate pages, read what a page shows, click, type, take screenshots and test local web apps.",
    "For semantic operations on linked resources, prefer a purpose-built connector, API or CLI when available.",
    "To read only the active in-app Browser page, call the `js` tool on the `node_repl` server directly with nodeRepl.write(JSON.stringify(await nodeRepl.rpc('browser',{method:'execute',params:{type:'browser_user_get_tab_context',browser_id:'iab'}}))).",
    "Every other browser action needs this skill.",
  ].join(" ");
}

function browserClientSpecifier(platform: NodeJS.Platform, pluginRoot: string): string {
  const pathModule = platform === "win32" ? path.win32 : path.posix;
  return moduleSpecifier(pathModule.join(pluginRoot, "scripts", "browser-client.mjs"), platform);
}

/** First in the skill, so the one call that starts browser work is the first thing an Agent reads. */
function browserSkillStart(platform: NodeJS.Platform, pluginRoot: string): string {
  return `## Start here

Browser work runs through one tool that is already in your tool list: \`mcp__node_repl__js\` (some Agents show it as \`js\` under \`node_repl\`). MCP resource listings and the shell don't show it; call it directly. When a task needs a browser, your first browser step is this call:

\`\`\`js
const { setupBrowserRuntime } = await import(${JSON.stringify(browserClientSpecifier(platform, pluginRoot))});
const agent = await setupBrowserRuntime();
\`\`\`

Then choose a browser as described in **Choosing a browser**. Keep setup out of what you tell the user: call it connecting to the browser, and mention the JavaScript session, module imports or these instructions only when the user asks about them.`;
}

function browserSkillSections(platform: NodeJS.Platform): string {
  const browsers = existingBrowsers(platform);
  const families = series(
    browsers.map(({ family }) => `\`${family}\``),
    "and",
  );
  const example = platform === "win32" ? "Edge" : "Dia";
  const exampleFamily = example.toLowerCase();
  const appIdentity =
    platform === "darwin"
      ? " The connection facts identify Dia and Arc even when their extension reports Chrome."
      : "";
  return `## Setup

If \`mcp__node_repl__js\` isn't in your tool list and you have a tool search, search for \`node_repl js\`. If you still can't find it, call \`get_app_capabilities\`. When it says this chat has the Browser, the tool is still starting, which can take some seconds after Nodex opens: wait a little and look for it again. Otherwise browser control isn't attached to this chat: tell the user the reason it gives, and stop. Never launch \`node_repl\`, a browser, or an MCP client yourself. The \`nodex\` CLI has no browser commands, nothing in the application bundle or running processes needs inspecting, and no browser needs to be started with remote debugging.

Use \`const\` for handles that stay and \`let\` for values that change. Reassign instead of redeclaring, and never use \`globalThis\`. If the import fails, stop and tell the user that browser control in Nodex needs repair; never substitute another \`browser-client\` library.

The connection lasts across turns. Reuse \`agent\` and the \`browser\` you selected, and don't read these instructions or a browser's documentation again unless you select a different browser. Bind tabs from the selected browser, for example \`const tab = await browser.tabs.new()\`. If a tab is reported missing, stale, closed or outside this session, drop that tab and get or open a fresh one from the same \`browser\`. An empty \`browser.tabs.list()\` is normal after cleanup. Only an explicit browser-disconnected error ends a \`browser\` binding; never call \`agent.browsers.get*\` to recover a tab.

If you call \`js\` from a code-mode \`exec\` tool, start the outer \`exec\` script that reads documentation with \`// @exec: {"max_output_tokens": 20000}\`.

## Choosing a browser

Nodex can drive two kinds of browser:

- **The in-app Browser**, \`agent.browsers.get("iab")\`. It opens beside the chat and keeps its own sign-ins. \`browser.tabs.list()\` shows every page open there, the user's own too, and \`browser.tabs.selected()\` the one in front of them. When the request is about one of those pages, work in it instead of opening it again; otherwise open a new tab and leave theirs alone. Their pages stay open when you finish.
- **The user's own ${existingBrowserNames(platform)}**, connected through the ChatGPT extension. You use that browser profile with its sign-ins.

A browser the user names is a requirement, and so is “my browser” for their own default browser. “Browser”, “browser use” and “browser-use” name this skill, not a browser. In-app Browser context such as an open tab is not a request to switch browsers; only the user's words choose one.

With no browser named, account work prefers a connected profile that already has the site open (match its origin in \`browser.user.openTabs()\` and confirm access on the requested page), then a connected profile of the system default browser, then the in-app Browser. Other work reuses a binding that fits or uses \`agent.browsers.getForUrl(url)\` or \`agent.browsers.getDefault()\`.

To use the user's own browser, read the live connections and match them to the browser inventory:

\`\`\`js
const connections = await nodeRepl.rpc("browser", {
  method: "execute",
  params: { type: "${BROWSER_CONNECTIONS_COMMAND}", browser_id: "iab" },
});
const inventory = await agent.browsers.list();
const connectedProfiles = (family) =>
  connections.connectedBrowsers
    .filter((connected) => connected.family === family)
    .map((connected) =>
      inventory.find(
        (entry) => entry.metadata?.extensionInstanceId === connected.extensionInstanceId,
      ),
    )
    .filter(Boolean);
nodeRepl.write({
  defaultBrowser: connections.defaultBrowser,
  connectedBrowsers: connections.connectedBrowsers,
});
\`\`\`

Then select by inventory id, for example \`const browser = await agent.browsers.get(connectedProfiles("${exampleFamily}")[0].id);\`. The families are ${families}; they are not browser ids.${appIdentity} Use that exact profile for every action. If several profiles match and the account matters, ask which one to use.

After selecting a browser, read its complete documentation in one call before using it: \`nodeRepl.write(await browser.documentation());\`. Don't store, slice or summarize it first; read smaller parts only if the tool output says it was truncated.

### When the browser you need isn't available

- If the user named it, explain why from the connection facts (not supported, not running, extension not connected, or host setup blocked) and how to fix it. Wait for it to connect or for the user to choose another browser; don't fall back on your own.
- Otherwise say once which browser you used instead, why, and what the user can do. For example: “${example} is your default browser, but its ChatGPT extension isn't connected to Nodex, so I used the in-app Browser, which is asking you to sign in to GitHub. Turn on the ChatGPT extension in ${example} to use your ${example} session, or sign in here.”
- If a browser is connected but missing from \`inventory\`, list the browsers once more. If it is still missing, control of the user's browsers was set up after this chat started; ask the user to retry in a new chat. When the app identity is unknown, say so.
- If sign-in stops a task in a browser the user chose, ask them to sign in there or choose another browser. Never read cookies, storage, history or profile data to choose a browser or to get past a sign-in, and don't swap the requested site for a search or another source to avoid signing in.

## After setup

If setup or selection fails, read \`await agent.documentation.get("bootstrap-troubleshooting")\` before resetting the JavaScript session or trying anything else. For the user's own browser, use the connection facts to tell an unsupported browser, blocked host setup and a disconnected extension apart. If the browser is closed, ask the user to open it. Send the user to Browser Settings in Nodex for host setup, or to the browser itself to turn on the ChatGPT extension.

When you chose the browser yourself and navigation shows it lacks the sign-in the task needs, you may select another available browser in the same session before asking the user to sign in. Keep bindings that are still useful; existing tabs stay with the browser that created them.

To type into a field in a frame from another origin, such as an embedded checkout or editor, use the field's locator through \`tab.playwright.frameLocator(...)\`, or click the field and send keys with \`tab.cua.keypress\`. In the in-app Browser, \`tab.cua.type\` works there too. In the user's own browser it reaches only the page itself and frames of its own origin; in any other frame it types nothing and reports no error.

The opened list of a select box never shows for you, so choose an option with the locator's \`selectOption\`.

When a link or a script in an in-app Browser page you control opens another tab, that tab is yours to work in too: \`browser.tabs.selected()\` returns it, or find it in \`browser.tabs.list()\`. If the page it came from was one you opened, it closes at the end of the turn like that page, unless you mark it.

Only the \`js\` tool controls these browsers. Don't use other browser-control MCP servers, separate automation tools or other browser skills for them. References to Playwright mean the documented \`tab.playwright\` API.`;
}

const NODEX_OWNED_BROWSER_SECTIONS = new Set(["Bootstrap", "Browser selection", "After setup"]);
const BROWSER_SKILL_EOF = /^<!-- BROWSER_SKILL_EOF:.*-->\s*$/mu;

/**
 * Nodex owns the Browser skill's name, description, setup, selection and recovery. The vendor
 * keeps the surface-choice policy and setup topics before them and any sections after them.
 */
export function nodexBrowserSkill(
  vendorSkill: string,
  options: { readonly platform: NodeJS.Platform; readonly pluginRoot: string },
): string {
  const frontmatter = `---\nname: ${BROWSER_SKILL_NAME}\ndescription: ${JSON.stringify(browserSkillDescription(options.platform))}\n---\n`;
  const body = vendorSkill
    .replace(YAML_FRONTMATTER, "")
    .replace(BROWSER_SKILL_EOF, "")
    .replace(/^- `chrome-troubleshooting`:.*\n/mu, "");
  const headings = [...body.matchAll(/^## (.+?)\s*$/gmu)].map((match) => ({
    index: match.index,
    owned: NODEX_OWNED_BROWSER_SECTIONS.has(match[1]!),
  }));
  const first = headings.findIndex(({ owned }) => owned);
  const last = headings.findLastIndex(({ owned }) => owned);
  const before = first < 0 ? body : body.slice(0, headings[first]!.index);
  const after = last < 0 ? "" : body.slice(headings[last + 1]?.index ?? body.length);
  const title = /^# .+$/mu.exec(before);
  const start = browserSkillStart(options.platform, options.pluginRoot);
  const head = title
    ? `${before.slice(0, title.index + title[0].length)}\n\n${start}\n\n${before.slice(title.index + title[0].length).trimStart()}`
    : `${start}\n\n${before}`;
  const sections = browserSkillSections(options.platform);
  return [frontmatter + head.trimEnd(), sections, after.trim(), BROWSER_SKILL_EOF_MARKER]
    .filter((part) => part.length > 0)
    .join("\n\n")
    .concat("\n");
}

/** The plugin entry Agents and the composer see beside the skill. */
export function nodexBrowserPluginManifest(
  manifest: Record<string, unknown>,
  platform: NodeJS.Platform,
): Record<string, unknown> {
  const browsers = existingBrowserNames(platform);
  const identity =
    manifest.interface && typeof manifest.interface === "object" ? manifest.interface : {};
  return {
    ...manifest,
    description: `Browser / browser-use plugin\n\nControl the in-app Browser or the user's own ${browsers} through the ChatGPT extension: open and navigate pages, read what they show, click, type, take screenshots and test local web apps. Read the ${BROWSER_SKILL_NAME} skill before browser work.`,
    interface: {
      ...identity,
      shortDescription: "Control the in-app Browser and your own browsers",
      longDescription: `Browser lets Agents open and control the in-app Browser and your own ${browsers} through the ChatGPT extension. Use it to navigate, inspect, click, type and take screenshots.`,
    },
  };
}

export function nodexComputerUseSkill(source: string): string {
  const guidance = `## Web pages and safe actions in Nodex

Use the Browser skill, not Computer Use, for work inside a web page in the in-app Browser or in ${existingBrowserNames("darwin")}. The Browser skill reads and operates the page itself, so text cannot land in the wrong field and its element references stay tied to the page.

- If the browser the task needs isn't connected to Nodex, tell the user how to connect it (turn on the ChatGPT extension in that browser) rather than operating its pages through Computer Use. Use Computer Use on a web page only when the user asks for it, or for the browser's own windows, menus and dialogs.
- To open a URL in a particular browser, run \`open -a "<App name>" "<url>"\` in a terminal instead of typing into its address bar.

Element indexes, focus and screenshots can change between reading an app and acting on it:

- Read the app state again after a keyboard shortcut, a focus change, an opened menu or popup, or an error saying the user changed the app. Never reuse earlier element indexes.
- Before acting on an \`element_index\`, check that the element in the latest state still has the role and name you expect. If it doesn't, read the state again instead of acting.
- Before \`type_text\`, or \`press_key\` with printable keys, confirm in the latest state that the intended field has focus. Prefer \`set_value\` when the field is settable. If you can't confirm focus, stop rather than type.
- Never enter passwords, tokens or other secrets with Computer Use.
- A screenshot can lag behind the app, especially while the app is in the background. When the screenshot and the accessibility text disagree, treat the screenshot as possibly stale and say so before showing it to the user as evidence.
`;
  const policy = /^# Computer Use Confirmations Policy\r?$/mu.exec(source);
  if (!policy) return `${source.trimEnd()}\n\n${guidance}`;
  return `${source.slice(0, policy.index)}${guidance}\n${source.slice(policy.index)}`;
}

/** The pinned runtime's own `js` description; Nodex leads it with what the tool controls. */
const NODE_REPL_JS_DESCRIPTION =
  'Execute JavaScript in a persistent `node_repl` with top-level await. Top-level bindings persist until `js_reset` or an idle reset and can be redeclared. Use `const` for stable values and `let` for changing values. Use dynamic imports such as `await import("playwright")`; top-level static imports and `node:process` are unavailable. Use `nodeRepl.write(value)` for output and `await nodeRepl.emitImage(image)` for images. Execution context is available through `nodeRepl.cwd`, `nodeRepl.homeDir`, `nodeRepl.tmpDir`, and `nodeRepl.requestMeta`. The default timeout is 30000 ms (30 seconds); increase `timeout_ms` for longer operations. Use `js_add_node_module_dir` when an additional package directory is required.';

/** For a chat whose Agent offers a model that hears audio. */
const NODE_REPL_AUDIO =
  "Use `await nodeRepl.emitAudio(dataUrl)` to hear audio, such as a local file read as `data:audio/wav;base64,...`. From a code-mode `exec` tool, pass the returned audio content on with `audio(...)`. Do not print the bytes or data URL.";

const COMPUTER_AUDIO =
  "To listen to computer playback, use `sky.start_audio_recording({ max_duration_ms: 15000 })`, then `var audio = await sky.stop_audio_recording()` after playback. Return the recording with `await nodeRepl.emitAudio(audio.data_url)`. Preserve the user's system volume and mute state. Do not unmute or change system volume to capture audio.";

const MAC_NODE_REPL_POLICY = [
  "On macOS the effective chat permission mode governs JavaScript and child commands:",
  "",
  "| Mode | Reads | Writes | Direct network |",
  "| --- | --- | --- | --- |",
  "| Ask for approval or Approve for me | Paths allowed by the sandbox | Execution workspace, Project Sources, attachments and scratch, subject to sandbox protections | Blocked |",
  "| Full access | OS-account access | OS-account access | Allowed within host policy |",
  "| Codex read-only context | Paths allowed by the sandbox | Blocked by default | Blocked by default |",
  "",
  "Codex also honors writable roots in its native workspace policy. Browser and app access have separate consent.",
  "`nodeRepl.cwd` and `nodeRepl.tmpDir` report paths. Chats can share a REPL process: each has its own bindings and permissions, scratch is common to them and is removed when the process exits, and one call runs at a time, so split long waits into short calls. Host-managed sessions are released after 30 minutes idle. Bindings clear on kernel reset or when its effective policy or working directory changes.",
].join("\n");

const NODE_REPL_BINDINGS =
  "Use `js` for persistent, redeclarable top-level bindings, `js_reset` to clear bindings, and `js_add_node_module_dir` to add package directories.";

const SECRET_HANDOFF = [
  "For a secret handoff, keep the value in a binding. Spawn the intended executable with an argument array and piped stdin. Pass the value using `child.stdin.end(value)`. `gh secret set NAME --repo owner/repo` reads the value from stdin.",
  "Never put the value in tool arguments, environment variables, output, logs, files or the clipboard. If an independent value is available, compare a short SHA-256 prefix locally and report only match or no match. Report the command outcome separately.",
].join("\n");

export type NodeReplToolOverrides = {
  readonly server_instructions: string;
  readonly tools: { readonly js: { readonly description: string } };
};

/**
 * Leads the `js` tool and its server with what they control and where the setup code is. Only
 * capabilities this chat actually received are named. The text says nothing about which browsers
 * are open right now: a chat keeps it while they come and go.
 */
export function nodeReplToolOverrides(options: {
  readonly platform: NodeJS.Platform;
  readonly inAppBrowser: boolean;
  readonly existingBrowsers: boolean;
  /** Absolute path of the materialized Browser skill, when a browser backend is available. */
  readonly browserSkillPath: string | null;
  /** Absolute path of the materialized Computer Use skill, when Computer Use is available. */
  readonly computerUseSkillPath: string | null;
  /** Whether a model this chat can use hears audio. */
  readonly audio: boolean;
}): NodeReplToolOverrides {
  const browsers = [
    options.inAppBrowser ? "the in-app Browser" : null,
    options.existingBrowsers
      ? `the user's own browsers (${existingBrowserNames(options.platform)}) that are connected through the ChatGPT extension`
      : null,
  ].filter((part) => part !== null);
  const controls = [
    browsers.length > 0 ? `Controls ${series(browsers, "and")}.` : null,
    options.computerUseSkillPath
      ? `${browsers.length > 0 ? "Also controls" : "Controls"} apps on this computer through Computer Use.`
      : null,
  ];
  const skills = [
    options.browserSkillPath
      ? `Before browser work, read the Browser skill at \`${options.browserSkillPath}\`; it has the setup code.`
      : null,
    options.computerUseSkillPath
      ? `Before using apps, read the Computer Use skill at \`${options.computerUseSkillPath}\`.`
      : null,
  ].filter((sentence) => sentence !== null);
  const lead = [...controls, ...skills].filter((sentence) => sentence !== null).join(" ");
  const description = [
    lead,
    NODE_REPL_JS_DESCRIPTION,
    options.audio ? NODE_REPL_AUDIO : "",
    options.audio && options.computerUseSkillPath ? COMPUTER_AUDIO : "",
  ];
  const route = options.browserSkillPath
    ? "The Browser skill and this tool are the whole route to a browser: the `nodex` CLI has no browser commands, nothing in the application bundle or running processes needs inspecting, and no browser needs to be started with remote debugging."
    : null;
  const server = [
    [lead, route].filter(Boolean).join(" "),
    NODE_REPL_BINDINGS,
    options.platform === "darwin" ? MAC_NODE_REPL_POLICY : null,
    SECRET_HANDOFF,
  ]
    .filter((paragraph) => paragraph !== null && paragraph.length > 0)
    .join("\n\n");
  return {
    server_instructions: server,
    tools: {
      js: {
        description: description.filter(Boolean).join("\n\n"),
      },
    },
  };
}
