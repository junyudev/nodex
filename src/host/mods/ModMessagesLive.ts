import type { CheckedMessage } from "@nodex/agent-runtime/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { defineMessages, getMainIntl, type MessageDescriptor } from "../../main/i18n/main-intl";
import type { AgentMessageMods } from "../../shared/agent-runtime-api";
import type { ModMessageSender } from "../../shared/mods/manifest";
import type { ModPlaceResult } from "../../shared/mods/places";
import {
  ModBackground,
  type AppliedMods,
  type BackgroundMod,
  type ModRunOptions,
  type ModTrialRun,
} from "./ModBackground";
import type { ModCodeError } from "./ModEngine";
import { cutHidden, lostReference, type FoundPart } from "./message-text";
import { MessageHeld, ModMessages, type ModMessageCheckInput } from "./ModMessages";

type Change = AgentMessageMods["changes"][number];
type Sender = ModMessageCheckInput["from"];
type RewriteInput = Parameters<ModMessages["Service"]["rewrite"]>[0];

const words = defineMessages({
  unread: {
    id: "mods.message.unread",
    defaultMessage:
      "Nodex could not read your Mods, so it cannot tell whether one checks messages.",
  },
  stopped: { id: "mods.message.stopped", defaultMessage: "{name}: {reason}" },
  held: { id: "mods.message.held", defaultMessage: "{name} held it." },
  unchecked: {
    id: "mods.message.unchecked",
    defaultMessage: "{name} could not check the message: {reason}",
  },
  unreadable: {
    id: "mods.message.unreadable",
    defaultMessage: "Nodex cannot read its files.",
  },
  broken: { id: "mods.message.broken", defaultMessage: "Its code has a mistake." },
  tooLong: { id: "mods.message.tooLong", defaultMessage: "It took too long." },
  tooLarge: { id: "mods.message.tooLarge", defaultMessage: "The message is too large for it." },
  lostLink: {
    id: "mods.message.lostLink",
    defaultMessage: "It lost a link or mention: {link}",
  },
  empty: { id: "mods.message.empty", defaultMessage: "It left no words." },
  refused: {
    id: "mods.message.refused",
    defaultMessage: "{name} did not allow the new words.",
  },
  skipped: { id: "mods.message.skipped", defaultMessage: "You sent it without the change." },
});
const say = (message: MessageDescriptor, values?: Readonly<Record<string, string>>) =>
  getMainIntl().formatMessage(message, values);

const reasonOf = ({ message, limit }: ModCodeError) => {
  if (limit === "time") return say(words.tooLong);
  if (limit === "memory") return say(words.tooLarge);
  return message;
};

/** Whether a Mod that asks for these senders gets this one's messages. The person's are always meant. */
const meant = (senders: readonly ModMessageSender[], from: Sender) =>
  from === "person" || senders.includes(from === "agent" ? "agents" : "automations");

const MAX_SKIPS = 1_000;

const identity = ({ id, name }: Pick<BackgroundMod, "id" | "name">) => ({ modId: id, name });

const make = Effect.gen(function* () {
  const background = yield* ModBackground;
  /** Messages the person sends without waiting for a rewrite, whether or not it has begun. */
  const skips = new Map<string, Deferred.Deferred<void>>();
  const skipOf = (messageId: string) =>
    Effect.suspend(() => {
      const known = skips.get(messageId);
      if (known) return Effect.succeed(known);
      return Effect.map(Deferred.make<void>(), (skip) => {
        skips.set(messageId, skip);
        // A message that never reaches its Agent leaves its request behind.
        const [oldest] = skips.keys();
        if (skips.size > MAX_SKIPS && oldest !== undefined) skips.delete(oldest);
        return skip;
      });
    });

  /** Runs every guard over the same parts, then cuts out what all of them found. */
  const guard = Effect.fnUntraced(function* (
    mods: readonly BackgroundMod[],
    parts: readonly string[],
    { projectId, trial }: Pick<ModRunOptions, "projectId" | "trial">,
  ) {
    const hide = parts.map((): FoundPart<BackgroundMod>[] => []);
    const held: { readonly mod: BackgroundMod; readonly message: string }[] = [];
    for (const mod of mods) {
      if (!mod.manifest.message?.guard) continue;
      const unchecked = (error: ModCodeError) => {
        // What went wrong exactly is for whoever works on the Mod.
        const reason = error.thrown && !trial ? say(words.broken) : reasonOf(error);
        held.push({ mod, message: say(words.unchecked, { name: mod.name, reason }) });
        return null;
      };
      const found: ModPlaceResult<"guard"> | null = yield* background
        .run(mod, "guard", parts, { projectId, cause: "event", trial })
        .pipe(Effect.catch((error) => Effect.sync(() => unchecked(error))));
      if (!found) continue;
      const stopped = found.find(({ stop }) => stop !== null)?.stop;
      if (stopped !== undefined && stopped !== null) {
        held.push({
          mod,
          message: say(stopped.trim() ? words.stopped : words.held, {
            name: mod.name,
            reason: stopped,
          }),
        });
        continue;
      }
      for (const [index, part] of found.entries())
        hide[index]!.push(...part.hide.map((range) => ({ by: mod, range })));
    }
    if (held.length > 0)
      return yield* new MessageHeld({
        message: held.map(({ message }) => message).join("\n"),
        heldBy: held.map(({ mod }) => identity(mod)),
      });
    const cuts = parts.map((text, index) => cutHidden(text, hide[index]!));
    const counts = new Map<BackgroundMod, Map<string, number>>();
    for (const { by, label } of cuts.flatMap(({ hidden }) => hidden)) {
      const labels = counts.get(by) ?? new Map<string, number>();
      counts.set(by, labels.set(label, (labels.get(label) ?? 0) + 1));
    }
    return {
      parts: cuts.map(({ text }) => text),
      changes: mods.flatMap((mod): Change[] => {
        const labels = counts.get(mod);
        if (!labels) return [];
        const hidden = [...labels].map(([label, count]) => ({ label, count }));
        return [{ ...identity(mod), kind: "hid", hidden }];
      }),
    };
  });

  /** The Mods this message goes through. A guard Nodex cannot read has failed already. */
  const taking = ({
    projectId,
    from,
    without,
  }: Pick<ModMessageCheckInput, "projectId" | "from" | "without">) =>
    background.modsFor(projectId).pipe(
      Effect.map(({ mods, unreadable }) => ({
        mods: mods.filter(
          ({ id, manifest: { message } }) =>
            message !== undefined && meant(message.from, from) && !without.includes(id),
        ),
        unreadable: unreadable.filter(
          ({ id, senders }) => meant(senders, from) && !without.includes(id),
        ),
      })),
    );

  const unreadableReason = (unreadable: AppliedMods["unreadable"]) =>
    unreadable
      .map(({ name }) => say(words.unchecked, { name, reason: say(words.unreadable) }))
      .join("\n");

  const checkWith = Effect.fnUntraced(function* (
    { mods, unreadable }: AppliedMods,
    { text, parts, rewritable }: Pick<ModMessageCheckInput, "text" | "parts" | "rewritable">,
    run: Pick<ModRunOptions, "projectId" | "trial">,
  ): Effect.fn.Return<CheckedMessage, MessageHeld> {
    if (unreadable.length > 0)
      return yield* new MessageHeld({
        message: unreadableReason(unreadable),
        heldBy: unreadable.map(identity),
      });
    if (mods.length === 0) return { text, parts };
    const {
      parts: [checked = "", ...rest],
      changes,
    } = yield* guard(mods, [text, ...parts], run);
    const rewriting =
      rewritable && checked.trim()
        ? mods.filter(({ manifest }) => manifest.message?.rewrite).map(identity)
        : [];
    return {
      text: checked,
      parts: rest,
      ...((changes.length > 0 || rewriting.length > 0) && {
        mods: { changes, ...(rewriting.length > 0 && { rewriting }) },
      }),
    };
  });

  const rewriteWith = Effect.fnUntraced(function* (
    mods: readonly BackgroundMod[],
    { text, rewriting }: Pick<RewriteInput, "text" | "rewriting">,
    run: ModRunOptions,
    skipped: Effect.Effect<void>,
  ) {
    const notes: { modId: string; name: string; text: string }[] = [];
    const changes: Change[] = [];
    let current = text;

    const one = Effect.fnUntraced(function* (mod: BackgroundMod) {
      const proposed = yield* background
        .run(mod, "rewrite", { text: current }, run)
        .pipe(Effect.mapError(reasonOf));
      const next = proposed.text ?? current;
      const note = proposed.note?.trim();
      if (next === current && !note) return;
      if (!next.trim()) return yield* Effect.fail(say(words.empty));
      const lost = lostReference(current, next);
      if (lost !== undefined) return yield* Effect.fail(say(words.lostLink, { link: lost }));
      const checked = yield* guard(mods, [next, note ?? ""], run).pipe(
        Effect.mapError(({ heldBy }) =>
          say(words.refused, { name: heldBy.map(({ name }) => name).join(", ") }),
        ),
      );
      const [rewritten = "", noted = ""] = checked.parts;
      if (next !== current) changes.push({ ...identity(mod), kind: "rewrote" });
      if (note) {
        changes.push({ ...identity(mod), kind: "noted" });
        notes.push({ ...identity(mod), text: noted });
      }
      changes.push(...checked.changes);
      current = rewritten;
    });

    yield* Effect.forEach(
      rewriting,
      ({ modId, name }) =>
        Effect.suspend(() => {
          const mod = mods.find(({ id }) => id === modId);
          // A Mod that was removed or turned off since has nothing more to do here.
          return mod ? one(mod) : Effect.void;
        }).pipe(
          Effect.raceFirst(skipped.pipe(Effect.andThen(Effect.fail(say(words.skipped))))),
          Effect.catch((reason) =>
            Effect.sync(() => void changes.push({ modId, name, kind: "skipped", reason })),
          ),
        ),
      { discard: true },
    );
    return { text: current, notes, changes };
  });

  const check = Effect.fn("ModMessages.check")(function* (input: ModMessageCheckInput) {
    const applied = yield* taking(input).pipe(
      Effect.mapError(() => new MessageHeld({ message: say(words.unread), heldBy: [] })),
    );
    return yield* checkWith(applied, input, { projectId: input.projectId });
  });

  const rewrite = Effect.fn("ModMessages.rewrite")(function* (input: RewriteInput) {
    const { projectId, messageId, from, text, rewriting } = input;
    const unchanged = (reason: string) => ({
      text,
      notes: [],
      changes: rewriting.map((mod): Change => ({ ...mod, kind: "skipped", reason })),
    });
    return yield* taking(input).pipe(
      Effect.flatMap(({ mods, unreadable }) =>
        // Without every guard, nobody could tell whether new words may reach the Agent.
        unreadable.length > 0
          ? Effect.succeed(unchanged(unreadableReason(unreadable)))
          : rewriteWith(
              mods,
              input,
              { projectId, cause: from === "person" ? "person" : "event" },
              skipOf(messageId).pipe(Effect.flatMap(Deferred.await)),
            ),
      ),
      Effect.orElseSucceed(() => unchanged(say(words.unread))),
      Effect.ensuring(Effect.sync(() => skips.delete(messageId))),
    );
  });

  /** Runs a message the whole way without sending it or keeping anything. */
  const previewWith = (
    applied: AppliedMods,
    text: string,
    run: { readonly projectId: string | null; readonly trial: ModTrialRun },
    checksOnly = false,
  ) =>
    Effect.gen(function* () {
      const checked = yield* checkWith(
        applied,
        { text, parts: [], rewritable: !checksOnly && !text.startsWith("/") },
        run,
      );
      const { changes = [], rewriting = [] } = checked.mods ?? {};
      const rewritten = yield* rewriteWith(
        applied.mods,
        { text: checked.text, rewriting },
        { ...run, cause: "person" },
        Effect.never,
      );
      return {
        status: "ready" as const,
        text: rewritten.text,
        notes: rewritten.notes.map(({ name, text: note }) => ({ name, text: note })),
        changes: [...changes, ...rewritten.changes],
      };
    }).pipe(
      Effect.catch(({ message, heldBy }) =>
        Effect.succeed({ status: "held" as const, message, heldBy }),
      ),
    );

  return ModMessages.of({
    list: (projectId) =>
      background.modsFor(projectId).pipe(
        Effect.map(({ mods }) =>
          mods.flatMap(({ id, name, manifest: { message } }) =>
            message
              ? [{ id, name, hides: message.guard ?? [], rewrites: message.rewrite === true }]
              : [],
          ),
        ),
        Effect.orElseSucceed(() => []),
      ),
    check,
    rewrite,
    skipRewrite: (messageId) =>
      skipOf(messageId).pipe(
        Effect.flatMap((skip) => Deferred.succeed(skip, undefined)),
        Effect.asVoid,
      ),
    preview: Effect.fn("ModMessages.preview")(function* (input) {
      const { projectId, text, withoutMods, checksOnly } = input;
      const applied = yield* taking({ projectId, from: "person", without: withoutMods }).pipe(
        Effect.option,
      );
      if (Option.isNone(applied))
        return { status: "held" as const, message: say(words.unread), heldBy: [] };
      return yield* previewWith(applied.value, text, { projectId, trial: {} }, checksOnly);
    }),
    trial: (mod, text, trial) =>
      previewWith({ mods: [mod], unreadable: [] }, text, { projectId: null, trial }),
  });
});

export const live = Layer.effect(ModMessages, make);
