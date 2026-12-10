// @effect-diagnostics nodeBuiltinImport:off -- Pure synchronous hashing keeps page matching bounded without a runtime dependency.
import * as NodeCrypto from "node:crypto";
import type { ProviderInstanceId, ThreadId } from "@nodex/runtime-contracts";
import type { HtmlRenderReference } from "@nodex/runtime-shared/htmlRender";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { McpProviderSessionConfig } from "./mcpSession.ts";

// Other providers may never consume these references.
const MAX_KEPT_HTML_RENDERS = 64;

// Antigravity truncates long HTML arguments to a marked tail of at most 8,000 characters.
const BOUNDED_TEXT_MARKER = "[Earlier output truncated]\n\n";
const KEPT_HTML_END_LENGTH = 8_000;

interface KeptHtmlRender {
  readonly path: string | undefined;
  readonly title: string;
  readonly height: number;
  readonly htmlLength: number;
  readonly htmlHash: string;
  readonly htmlEnd: string;
  readonly reference: HtmlRenderReference;
}

const hashHtml = (html: string) => NodeCrypto.createHash("sha256").update(html).digest("hex");

export class McpProviderSessions extends Context.Service<
  McpProviderSessions,
  {
    readonly set: (config: McpProviderSessionConfig) => Effect.Effect<void>;
    readonly read: (
      threadId: ThreadId,
      providerInstanceId: ProviderInstanceId,
    ) => Effect.Effect<McpProviderSessionConfig | undefined>;
    readonly clear: (
      threadId: ThreadId,
      providerInstanceId: ProviderInstanceId,
      expectedCredentialId?: string,
    ) => Effect.Effect<void>;
    readonly clearThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly recordHtmlRender: (
      threadId: ThreadId,
      providerInstanceId: ProviderInstanceId,
      input: {
        readonly html: string;
        readonly path?: string | undefined;
        readonly title: string;
        readonly height: number;
      },
      reference: HtmlRenderReference,
    ) => Effect.Effect<void>;
    // A reported attachment consumes that exact page; otherwise the oldest page for a path, or a
    // unique inline match.
    readonly takeHtmlRender: (
      threadId: ThreadId,
      providerInstanceId: ProviderInstanceId,
      input: PageInput,
      reported?: HtmlRenderReference,
    ) => Effect.Effect<HtmlRenderReference | undefined>;
  }
>()("@nodex/provider-core/server/McpProviderSessions") {}

interface PageInput {
  readonly html?: unknown;
  readonly path?: unknown;
  readonly title?: unknown;
  readonly height?: unknown;
}

const matchingPageIndex = (kept: ReadonlyArray<KeptHtmlRender>, input: PageInput): number => {
  const height =
    typeof input.height === "string" && input.height.trim() !== ""
      ? Number(input.height)
      : input.height;
  const sameFrame = (page: KeptHtmlRender) => page.title === input.title && page.height === height;
  const path = input.path;
  // The handler refuses a call with both sources, so it published nothing to recover. Its decoder
  // reads null as an omitted source.
  if (path !== undefined && path !== null && input.html !== undefined && input.html !== null) {
    return -1;
  }
  if (typeof path === "string" && path.length > 0) {
    // An edited file is published again under the same path; completions arrive in publish order.
    return kept.findIndex((page) => page.path === path && sameFrame(page));
  }
  const html = input.html;
  if (typeof html !== "string" || html.length === 0) {
    return -1;
  }
  const htmlHash = hashHtml(html);
  const tail = html.startsWith(BOUNDED_TEXT_MARKER)
    ? html.slice(BOUNDED_TEXT_MARKER.length)
    : undefined;
  const matches = kept.flatMap((page, index) =>
    page.path === undefined &&
    sameFrame(page) &&
    (page.htmlHash === htmlHash ||
      (tail !== undefined &&
        tail.length > 0 &&
        tail.length < page.htmlLength &&
        page.htmlEnd.endsWith(tail)))
      ? [index]
      : [],
  );
  // Identical pages are interchangeable, so repeats are taken in publish order.
  if (matches.length > 1 && matches.every((index) => kept[index]!.htmlHash === htmlHash)) {
    return matches[0]!;
  }
  return matches.length === 1 ? matches[0]! : -1;
};

interface ProviderSessionState {
  config?: McpProviderSessionConfig;
  htmlRenders: ReadonlyArray<KeptHtmlRender>;
}

const make = Effect.sync(() => {
  const sessions = new Map<ThreadId, Map<ProviderInstanceId, ProviderSessionState>>();
  const getOrCreate = (threadId: ThreadId, providerInstanceId: ProviderInstanceId) => {
    let instances = sessions.get(threadId);
    if (instances === undefined) {
      instances = new Map();
      sessions.set(threadId, instances);
    }
    let session = instances.get(providerInstanceId);
    if (session === undefined) {
      session = { htmlRenders: [] };
      instances.set(providerInstanceId, session);
    }
    return session;
  };

  return McpProviderSessions.of({
    set: Effect.fn("McpProviderSessions.set")(function (config) {
      return Effect.sync(() => {
        const session = getOrCreate(config.threadId, config.providerInstanceId);
        if (session.config?.providerSessionId !== config.providerSessionId) {
          session.htmlRenders = [];
        }
        session.config = config;
      });
    }),
    read: Effect.fn("McpProviderSessions.read")(function (threadId, providerInstanceId) {
      return Effect.sync(() => sessions.get(threadId)?.get(providerInstanceId)?.config);
    }),
    clear: Effect.fn("McpProviderSessions.clear")(function (
      threadId,
      providerInstanceId,
      expectedCredentialId,
    ) {
      return Effect.sync(() => {
        const instances = sessions.get(threadId);
        if (instances === undefined) return;
        if (
          expectedCredentialId !== undefined &&
          instances.get(providerInstanceId)?.config?.providerSessionId !== expectedCredentialId
        )
          return;
        instances.delete(providerInstanceId);
        if (instances.size === 0) sessions.delete(threadId);
      });
    }),
    clearThread: Effect.fn("McpProviderSessions.clearThread")(function (threadId) {
      return Effect.sync(() => {
        sessions.delete(threadId);
      });
    }),
    recordHtmlRender: Effect.fn("McpProviderSessions.recordHtmlRender")(
      function (threadId, providerInstanceId, input, reference) {
        return Effect.sync(() => {
          const session = getOrCreate(threadId, providerInstanceId);
          session.htmlRenders = [
            ...session.htmlRenders,
            {
              path: input.path,
              title: input.title,
              height: input.height,
              htmlLength: input.html.length,
              htmlHash: hashHtml(input.html),
              // Copy the tail so its backing storage cannot retain the entire HTML string.
              htmlEnd: Buffer.from(input.html.slice(-KEPT_HTML_END_LENGTH), "utf16le").toString(
                "utf16le",
              ),
              reference,
            },
          ].slice(-MAX_KEPT_HTML_RENDERS);
        });
      },
    ),
    takeHtmlRender: Effect.fn("McpProviderSessions.takeHtmlRender")(
      function (threadId, providerInstanceId, input, reported) {
        return Effect.sync(() => {
          const session = sessions.get(threadId)?.get(providerInstanceId);
          if (session === undefined) return undefined;
          const kept = session.htmlRenders;
          const index =
            reported === undefined
              ? matchingPageIndex(kept, input)
              : kept.findIndex((page) => page.reference.attachmentId === reported.attachmentId);
          if (index === -1) return undefined;
          session.htmlRenders = kept.filter((_, keptIndex) => keptIndex !== index);
          return kept[index]!.reference;
        });
      },
    ),
  });
});

export const layer = Layer.effect(McpProviderSessions, make);
