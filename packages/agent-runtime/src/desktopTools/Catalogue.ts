import { createHash } from "node:crypto";
import { ListToolsResultSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import type { HostDesktopTools } from "@nodex/provider-core/server/ExecutionHost";
import { makeRepl } from "./Repl.ts";

type Server = HostDesktopTools["server"];

/** What a REPL tells a client that connects to it. */
export interface ReplCatalogue {
  readonly version: string;
  readonly instructions: string | undefined;
  readonly tools: readonly Tool[];
}

const maxPages = 32;
const sessionId = createHash("sha256").update("nodex:desktop-tool-catalogue").digest("hex");

/**
 * Every provider session connects to Desktop Tools and lists them, but few chats run one. What
 * they read depends only on the host's launcher, so one short-lived REPL answers for every chat
 * and a chat owns a process tree only once it runs a tool.
 */
export function makeReplCatalogues(home: string, environment: NodeJS.ProcessEnv) {
  const catalogues = new Map<string, Promise<ReplCatalogue>>();
  const repls = new Set<ReturnType<typeof makeRepl>>();
  let closed = false;

  const launch = async (server: Server): Promise<ReplCatalogue> => {
    if (closed) throw new Error("Desktop Tool runtime closed");
    const repl = makeRepl({
      home,
      sessionId,
      server,
      environment,
      cwd: null,
      elicit: async () => ({ action: "decline" }),
    });
    repls.add(repl);
    try {
      const client = await repl.get();
      const tools: Tool[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < maxPages; page++) {
        const result = await client.request(
          { method: "tools/list", params: cursor === undefined ? undefined : { cursor } },
          ListToolsResultSchema,
        );
        tools.push(...result.tools);
        cursor = result.nextCursor;
        if (cursor === undefined) break;
      }
      return {
        version: client.getServerVersion()?.version ?? "1",
        instructions: client.getInstructions(),
        tools,
      };
    } finally {
      void repl.close().finally(() => repls.delete(repl));
    }
  };

  return {
    /** Concurrent readers share one launch. A failure is not kept, so the next reader retries. */
    read(server: Server): Promise<ReplCatalogue> {
      const key = JSON.stringify([
        server.command,
        server.args,
        Object.entries(server.env).sort(([a], [b]) => (a < b ? -1 : 1)),
      ]);
      const known = catalogues.get(key);
      if (known) return known;
      const reading = launch(server).catch((error: unknown) => {
        catalogues.delete(key);
        throw error;
      });
      // A reader that left before its launch failed must not surface as an unhandled rejection.
      reading.catch(() => {});
      catalogues.set(key, reading);
      return reading;
    },
    async close() {
      closed = true;
      await Promise.all([...repls].map((repl) => repl.close()));
    },
  };
}
