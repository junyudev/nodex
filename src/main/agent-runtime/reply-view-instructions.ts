import { dirname, join, sep } from "node:path";
import type { MainConfigValue } from "../app/MainConfig";
import { nodexCliPaths } from "../platform/node/NodexCliBootstrap";
import { replyViewsFolder } from "./agent-runtime-folders";

/**
 * What a chat's Agent is told about drawing. The rule that an embedded HTML file shows in place is
 * part of every runtime's own instructions; only the chat knows its folder and the bundled guide.
 */
export function replyViewInstructions(config: MainConfigValue, sessionId: string): string {
  const folder = replyViewsFolder(config.nodexHome, sessionId);
  // Written with `/` everywhere, because Markdown takes the `\.` in a Windows path for an escape.
  const file = join(folder, "retry-flow.html").replaceAll(sep, "/");
  const guide = join(dirname(nodexCliPaths(config).skill), "references", "html-views.md");
  const destination = /[\s()]/u.test(file) ? `<${file}>` : file;
  return [
    "Your replies can show live, interactive HTML views, so show what the person would understand faster by seeing. When they want to try, adjust, simulate, compare or picture something, or the answer is how parts connect, how something unfolds or how numbers relate, draw it as part of that reply without waiting to be asked for a page. Answer ordinary questions in words, and use a Markdown table for a table.",
    `To draw, read '${guide}' once for how a view is written, write it into '${folder}' (create the folder if it is missing) and embed it on its own line where your reply refers to it, such as ![Retry flow](${destination}).`,
  ].join(" ");
}
