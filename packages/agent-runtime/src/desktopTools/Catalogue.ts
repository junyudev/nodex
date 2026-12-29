import { ListToolsResultSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import type { HostDesktopTools } from "@nodex/provider-core/server/ExecutionHost";
import { serverKey, type ReplPool } from "./ReplPool.ts";

type Server = HostDesktopTools["server"];

/** What a REPL tells a client that connects to it. */
export interface ReplCatalogue {
  readonly version: string;
  readonly instructions: string | undefined;
  readonly tools: readonly Tool[];
}

const maxPages = 32;

/**
 * Every provider session connects to Desktop Tools and lists them, but few chats run one. What
 * they read depends only on the host's launcher, so one short-lived lease answers for every
 * chat, and a chat holds one of its own only once it runs a tool.
 */
export function makeReplCatalogues(pool: ReplPool) {
  const catalogues = new Map<string, Promise<ReplCatalogue>>();

  const launch = async (server: Server): Promise<ReplCatalogue> => {
    const lease = pool.lease(server, null);
    try {
      await lease.ready;
      const { client } = lease;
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
      void lease.release();
    }
  };

  return {
    /** Concurrent readers share one launch. A failure is not kept, so the next reader retries. */
    read(server: Server): Promise<ReplCatalogue> {
      const key = serverKey(server);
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
  };
}
