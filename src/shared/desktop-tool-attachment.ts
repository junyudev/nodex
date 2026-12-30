import { z } from "zod";
import { windowsJobEnvironment } from "./windows-job-command.ts";

export const desktopToolAttachmentSchema = z.strictObject({
  browserBackends: z.array(z.enum(["iab", "chrome"])),
  computerUse: z.boolean(),
});

export type DesktopToolAttachment = z.infer<typeof desktopToolAttachmentSchema>;

const environmentSchema = z.record(z.string(), z.string());
const replConfigSchema = z.object({
  enabled: z.boolean().optional(),
  args: z.array(z.string()).optional(),
  env: environmentSchema,
});

function parseJson(text: string | undefined): unknown {
  try {
    return JSON.parse(text ?? "{}");
  } catch {
    return undefined;
  }
}

function trustsComputerUse(services: string | undefined): boolean {
  const parsed = parseJson(services);
  return typeof parsed === "object" && parsed !== null && "sky" in parsed;
}

export function desktopToolAttachmentFromRepl(config: unknown): DesktopToolAttachment | null {
  const result = replConfigSchema.safeParse(config);
  if (!result.success || result.data.enabled === false) return null;
  // Windows starts the REPL in a closed environment that travels in the launcher's arguments.
  const closed = windowsJobEnvironment(result.data.args ?? []);
  const env =
    closed === undefined
      ? result.data.env
      : (environmentSchema.safeParse(parseJson(closed)).data ?? {});
  if (env.NODE_REPL_TRUSTED_RPC_ENABLED !== "1") return null;
  const browserBackends = env.BROWSER_USE_AVAILABLE_BACKENDS?.split(",") ?? [];
  return {
    browserBackends: browserBackends.filter((backend) => backend === "iab" || backend === "chrome"),
    // The REPL trusts the Computer Use service only when this Thread received Computer Use.
    computerUse: trustsComputerUse(env.NODE_REPL_TRUSTED_SERVICES),
  };
}

const threadResponse = z.object({ thread: z.object({ id: z.string() }) });
const threadRequest = z.object({
  config: z.record(z.string(), z.unknown()).nullish(),
  threadId: z.string().optional(),
});

/** The REPL override that reached this physical Codex connection for each Thread. */
export function makeCodexDesktopToolAttachments() {
  const attached = new Map<string, DesktopToolAttachment>();
  return {
    read: (threadId: string) => attached.get(threadId) ?? null,
    record(method: string, request: unknown, response: unknown) {
      if (
        method !== "thread/start" &&
        method !== "thread/fork" &&
        method !== "thread/resume" &&
        method !== "thread/archive" &&
        method !== "thread/unsubscribe"
      )
        return;
      const input = threadRequest.safeParse(request);
      if (!input.success) return;
      if (method === "thread/archive" || method === "thread/unsubscribe") {
        if (input.data.threadId) attached.delete(input.data.threadId);
        return;
      }
      const output = threadResponse.safeParse(response);
      if (!output.success) return;
      const threadId = output.data.thread.id;
      const config = input.data.config;
      // Metadata-only resumes can reuse a Thread that is already loaded.
      if (method === "thread/resume" && !Object.hasOwn(config ?? {}, "mcp_servers.node_repl"))
        return;
      const tools = desktopToolAttachmentFromRepl(config?.["mcp_servers.node_repl"]);
      if (tools) attached.set(threadId, tools);
      else attached.delete(threadId);
    },
  };
}
