import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { gunzipSync } from "node:zlib";
import type { CalendarFeedAnswer, CalendarSubscription } from "../../shared/page-schedule";
import { CoreModules } from "../core-runtime/CoreModules";
import { makeCalendarFeedRequest } from "../platform/electron/CalendarFeedNetwork";
import { CalendarFeeds, layer } from "./CalendarFeeds";

const subscription = (id: string, etag: string | null = null): CalendarSubscription => ({
  subscription_id: id,
  name: id,
  url: `https://calendar.example/${id}.ics`,
  refreshed_at: null,
  problem: null,
  etag,
});

const answered = (response: () => Response | Promise<Response>, etag: string | null = null) => {
  const requests: { readonly url: string; readonly init: RequestInit }[] = [];
  const ask = makeCalendarFeedRequest(async (url, init) => {
    requests.push({ url, init });
    return response();
  });
  return ask(subscription("work", etag)).pipe(Effect.map((answer) => ({ answer, requests })));
};

it.live("asks an address for what changed and says nothing about who asks", () =>
  Effect.gen(function* () {
    const { answer, requests } = yield* answered(
      () => new Response("BEGIN:VCALENDAR", { headers: { etag: '"2"' } }),
      '"1"',
    );
    assert.equal(answer.kind, "content");
    if (answer.kind !== "content") return;
    assert.equal(
      gunzipSync(Buffer.from(answer.gzip, "base64")).toString("utf8"),
      "BEGIN:VCALENDAR",
    );
    assert.equal(answer.etag, '"2"');
    const headers = new Headers(requests[0]!.init.headers);
    assert.equal(headers.get("if-none-match"), '"1"');
    assert.equal(headers.get("user-agent"), "Nodex");
    assert.equal(requests[0]!.init.credentials, "omit");
  }),
);

it.live("tells apart an address with nothing new, one that is gone and one that is too much", () =>
  Effect.gen(function* () {
    const kinds: readonly (readonly [() => Response | Promise<Response>, CalendarFeedAnswer])[] = [
      [() => new Response(null, { status: 304 }), { kind: "unchanged" }],
      [() => new Response(null, { status: 404 }), { kind: "failed", problem: "refused" }],
      [() => new Response(null, { status: 503 }), { kind: "failed", problem: "unreachable" }],
      [() => Promise.reject(new Error("offline")), { kind: "failed", problem: "unreachable" }],
      [
        () => new Response(new Uint8Array(10 * 1024 * 1024 + 1)),
        { kind: "failed", problem: "too_large" },
      ],
    ];
    for (const [response, expected] of kinds)
      assert.deepEqual((yield* answered(response)).answer, expected);
  }),
);

it.effect("asks every address now and again later, and a new one at once", () =>
  Effect.gen(function* () {
    const asked = yield* Queue.unbounded<string>();
    const recorded: unknown[] = [];
    const gone = yield* Deferred.make<void>();
    const core = {
      library: {
        read: () =>
          Effect.succeed({
            value: {
              kind: "calendar_sources",
              value: {
                databases: [],
                outside: false,
                subscriptions: [subscription("gone"), subscription("work")],
              },
            },
          }),
        apply: ({ intent }: { readonly intent: { readonly subscription_id: string } }) =>
          intent.subscription_id === "gone"
            ? Deferred.succeed(gone, undefined).pipe(
                Effect.andThen(Effect.fail(new Error("No such subscription"))),
              )
            : Effect.sync(() => recorded.push(intent)),
      },
    } as unknown as CoreModules["Service"];
    const context = yield* Layer.build(
      layer((item) =>
        Queue.offer(asked, item.subscription_id).pipe(Effect.as({ kind: "unchanged" as const })),
      ).pipe(Layer.provide(Layer.succeed(CoreModules, core))),
    );
    const take = (count: number) =>
      Queue.takeN(asked, count).pipe(Effect.map((ids) => ids.toSorted()));
    assert.deepEqual(yield* take(2), ["gone", "work"]);
    // One address that fails keeps none of the others from being recorded.
    yield* Deferred.await(gone);
    yield* Context.get(context, CalendarFeeds).refresh("work");
    assert.deepEqual(yield* take(1), ["work"]);
    yield* TestClock.adjust("30 minutes");
    assert.deepEqual(yield* take(2), ["gone", "work"]);
    assert.deepEqual(recorded[0], {
      kind: "record_calendar_feed",
      subscription_id: "work",
      answer: { kind: "unchanged" },
    });
  }),
);
