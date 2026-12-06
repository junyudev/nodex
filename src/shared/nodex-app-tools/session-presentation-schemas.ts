import { idempotencyKeySchema } from "./idempotency-key";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { WorkbenchWindowReferenceSchema } from "./workbench";
import { toolInputSchema } from "./tool-input-schema";

const identity = z.string().min(1).max(512);
const path = z.string().min(1).max(4_096);
// Whether a file URL names this device takes URL parsing JSON Schema can't publish; the host
// checks that before opening it.
const browserUrl = z
  .string()
  .max(16_384)
  .url()
  .regex(/^(https?|file):\/\//i, "Use an HTTP, HTTPS or local file URL");
// The published pattern names the shape of an issue or pull request link; which subroutes and
// anchors open natively takes URL parsing JSON Schema can't publish, so the host decides that.
const gitHubThreadUrl = z
  .string()
  .max(16_384)
  .regex(
    /^https?:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+\/(?:pull|issues)\/[1-9]\d*(?:[/?#]\S*)?$/i,
    "Use a GitHub issue or pull request URL",
  );
const common = {
  window: WorkbenchWindowReferenceSchema.optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
};
export const sessionPresentationSchemas = {
  navigate_to_session: z.strictObject({ ...common, sessionId: identity }),
  open_in_nodex: z.strictObject({
    ...common,
    sessionId: identity.optional(),
    placement: z.enum(["right", "bottom"]).default("right"),
    target: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("file"),
        path,
        line: z.number().int().min(1).max(10_000_000).optional(),
      }),
      z
        .strictObject({
          kind: z.literal("browser"),
          url: browserUrl.optional(),
          tabId: identity.optional(),
        })
        .refine(
          (input) => Number(input.url !== undefined) + Number(input.tabId !== undefined) === 1,
          "Choose a URL or an existing Browser tab identity",
        ),
      z.strictObject({
        kind: z.literal("github"),
        url: gitHubThreadUrl,
      }),
      z.strictObject({ kind: z.literal("terminal"), terminalId: identity.optional() }),
      z
        .strictObject({
          kind: z.literal("review"),
          view: z.enum(["last-turn", "branch", "unstaged", "staged"]).optional(),
          baseBranch: identity.optional(),
          path: path.optional(),
        })
        .refine(
          (input) =>
            input.baseBranch === undefined || input.view === undefined || input.view === "branch",
          "A base branch requires branch review",
        ),
      z.strictObject({ kind: z.literal("page"), pageId: identity }),
      z.strictObject({ kind: z.literal("view"), viewId: identity }),
      z.strictObject({ kind: z.literal("canvas"), canvasId: identity }),
    ]),
  }),
};

const descriptions: Record<keyof typeof sessionPresentationSchemas, string> = {
  navigate_to_session:
    "Show a Session in your Turn's submission window and wait until it is shown. Without a submission window, pass a window reference returned by Workbench context.",
  open_in_nodex:
    "Show a file (optionally at a line), Browser URL or tab, GitHub issue or pull request, Terminal, Review, Page, View or Canvas beside the chat. Use it after creating or editing an artifact when seeing the result helps. A local HTML file opens rendered; set line to open its source. Set sessionId only for an explicitly requested other Session. Status queued means it opens when that Session is next shown.",
};
export const sessionPresentationToolCatalog: readonly Tool[] = Object.entries(
  sessionPresentationSchemas,
).map(([name, schema]) => ({
  name,
  description: descriptions[name as keyof typeof descriptions],
  inputSchema: toolInputSchema(schema),
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
}));
