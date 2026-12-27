import * as Effect from "effect/Effect";
import { Buffer } from "node:buffer";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { CalendarFeedAnswer, CalendarSubscription } from "../../../shared/page-schedule";

const compress = promisify(gzip);

/** Far more than years of a busy calendar. A larger answer is something else. */
const MAX_BYTES = 10 * 1024 * 1024;
/** The longest text one Core request carries. */
const MAX_ENCODED = 1024 * 1024;
const TIMEOUT_MS = 30_000;

/** The address no longer shares anything with whoever holds it. */
const REFUSED = new Set([401, 403, 404, 410]);

export type CalendarFeedFetch = (url: string, init: RequestInit) => Promise<Response>;

class TooLarge extends Error {}

const readBody = async (body: ReadableStream<Uint8Array>): Promise<Buffer> => {
  const reader = body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, bytes);
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw new TooLarge();
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
};

/**
 * Asks a subscribed address for its events. It sends no cookies and says nothing about who asks:
 * the address itself is the only credential.
 */
export const makeCalendarFeedRequest =
  (fetch: CalendarFeedFetch) =>
  ({ url, etag }: Pick<CalendarSubscription, "url" | "etag">): Effect.Effect<CalendarFeedAnswer> =>
    Effect.tryPromise(async (signal): Promise<CalendarFeedAnswer> => {
      const response = await fetch(url, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        headers: {
          accept: "text/calendar, text/plain;q=0.8, */*;q=0.1",
          "user-agent": "Nodex",
          ...(etag ? { "if-none-match": etag } : {}),
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      if (response.status === 304) return { kind: "unchanged" };
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return {
          kind: "failed",
          problem: REFUSED.has(response.status) ? "refused" : "unreachable",
        };
      }
      const content = (await compress(await readBody(response.body))).toString("base64");
      if (content.length > MAX_ENCODED) return { kind: "failed", problem: "too_large" };
      const version = response.headers.get("etag");
      return { kind: "content", gzip: content, ...(version ? { etag: version } : {}) };
    }).pipe(
      Effect.catch(({ cause }) =>
        Effect.succeed<CalendarFeedAnswer>({
          kind: "failed",
          problem: cause instanceof TooLarge ? "too_large" : "unreachable",
        }),
      ),
    );
