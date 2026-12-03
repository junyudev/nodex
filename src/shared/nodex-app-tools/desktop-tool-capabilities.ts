import { z } from "zod";
import type { DesktopToolAttachment } from "../desktop-tool-attachment";

const unavailable = z.strictObject({ available: z.literal(false), reason: z.string() });
const available = z.strictObject({ available: z.literal(true), entry: z.string() });
const connectedBrowser = z.strictObject({ family: z.string().nullable(), name: z.string() });
const desktopToolsSchema = z.strictObject({
  browser: z.discriminatedUnion("available", [
    unavailable,
    available.extend({ connectedBrowsers: z.array(connectedBrowser) }),
  ]),
  computerUse: z.discriminatedUnion("available", [unavailable, available]),
});

type ConnectedBrowser = z.infer<typeof connectedBrowser>;
export type DesktopToolCapabilityEvidence =
  | { kind: "remote" | "wsl" | "headless" | "external_provider" | "unverified_runtime" }
  | {
      kind: "local";
      attachment: DesktopToolAttachment | null;
      browserBackends: readonly ("iab" | "chrome")[];
      computerUseReady: boolean;
      connectedBrowsers: readonly ConnectedBrowser[];
    };

const unavailableReasons = {
  remote:
    "This chat runs on another computer. Browser and desktop control work only in chats that run on this computer.",
  wsl: "This chat runs in WSL. Browser and desktop control need a chat that runs directly on this computer.",
  headless:
    "This chat runs on a headless host. Browser and desktop control need the Nodex desktop app.",
  external_provider:
    "This chat uses an external Agent server. Browser and desktop control need a chat that runs on this computer.",
  unverified_runtime: "This chat's Agent runtime doesn't support Nodex desktop tools.",
} as const;

export function projectDesktopToolCapabilities(evidence: DesktopToolCapabilityEvidence) {
  if (evidence.kind !== "local") {
    const unavailable = { available: false, reason: unavailableReasons[evidence.kind] };
    return desktopToolsSchema.parse({ browser: unavailable, computerUse: unavailable });
  }

  const { attachment, browserBackends, computerUseReady, connectedBrowsers } = evidence;
  const canUseInApp =
    attachment?.browserBackends.includes("iab") && browserBackends.includes("iab");
  const canUseExisting =
    attachment?.browserBackends.includes("chrome") &&
    browserBackends.includes("chrome") &&
    connectedBrowsers.length > 0;
  // Several profiles can connect from the same browser app.
  const browserNames = canUseExisting
    ? Array.from(
        new Map(
          connectedBrowsers.map(({ family, name }) => [
            JSON.stringify([family, name]),
            { family, name },
          ]),
        ).values(),
      )
    : [];
  return desktopToolsSchema.parse({
    browser:
      canUseInApp || canUseExisting
        ? {
            available: true,
            entry:
              "Use the `js` tool on the `node_repl` MCP server. Read the Browser skill first; it has the setup code.",
            connectedBrowsers: browserNames,
          }
        : {
            available: false,
            reason:
              browserBackends.length === 0
                ? "Browser control isn't set up on this computer yet. The user can check it in Settings → Browser."
                : "Browser control isn't available in this chat. A new chat can use it.",
          },
    computerUse:
      attachment?.computerUse && computerUseReady
        ? {
            available: true,
            entry:
              "Use the `js` tool on the `node_repl` MCP server. Read the Computer Use skill first.",
          }
        : {
            available: false,
            reason: computerUseReady
              ? "Computer Use isn't available in this chat. A new chat can use it."
              : "Computer Use isn't available on this computer.",
          },
  });
}
