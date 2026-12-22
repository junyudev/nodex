import { useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { localCommitCursor, type LocalCommitApply } from "../../shared/local-commit-delivery";

/**
 * What the person asked for, kept beside Core's reads instead of written into them.
 *
 * Every list shows an intent over what it last read until it reads Core's commit of it. So the
 * change shows with the gesture, a read that began before it never brings the old state back,
 * several changes to one thing add up, and a refused one goes away by itself.
 */
export interface LocalIntent<Change> {
  readonly change: Change;
  /** The store position that holds the change, once Core has answered. */
  readonly commitSeq: number | null;
}

/** What Core answered, with the store position that holds it. */
export interface IntentReceipt<Value> {
  readonly value: Value;
  readonly commitSeq: number;
}

/** The answer of a command with the position of its commit. */
export async function commitReceipt<Value>(
  command: Promise<{ readonly value: Value; readonly acknowledgement: LocalCommitApply }>,
): Promise<IntentReceipt<Value>> {
  const { value, acknowledgement } = await command;
  return { value, commitSeq: localCommitCursor(acknowledgement).commitSeq };
}

/** Whether a list read through `revision` still needs the intent to show the change. */
export const awaitsIntent = (intent: LocalIntent<unknown>, revision: number): boolean =>
  intent.commitSeq === null || revision < intent.commitSeq;

/**
 * How long an answered intent still stands in for a list that has not read past it. Core's change
 * events reach every shown list well within this; one that cannot be read must not keep a past
 * change over newer ones forever.
 */
export const ANSWERED_INTENT_MS = 15_000;

export interface LocalIntentStore<Change> {
  readonly getSnapshot: () => readonly LocalIntent<Change>[];
  readonly subscribe: (listener: () => void) => () => void;
  /**
   * Shows the change now and sends it, after the earlier changes to the same subjects. Resolves
   * with Core's answer; a refused change is taken back before the promise rejects.
   */
  readonly submit: <Value>(input: {
    readonly change: Change;
    readonly subjects: readonly string[];
    readonly send: () => Promise<IntentReceipt<Value>>;
  }) => Promise<Value>;
  /** Shows a change Core has already made until the lists read it. */
  readonly show: (change: Change, commitSeq: number) => void;
}

export function createLocalIntentStore<Change>(): LocalIntentStore<Change> {
  let intents: readonly LocalIntent<Change>[] = [];
  const listeners = new Set<() => void>();
  const lastSentBySubject = new Map<string, Promise<void>>();

  const publish = (next: readonly LocalIntent<Change>[]) => {
    intents = next;
    for (const listener of listeners) listener();
  };
  const forget = (intent: LocalIntent<Change>) => {
    if (intents.includes(intent)) publish(intents.filter((candidate) => candidate !== intent));
  };
  /** The answered intent keeps its place, so later changes still apply over it. */
  const answer = (intent: LocalIntent<Change>, commitSeq: number) => {
    const answered = { ...intent, commitSeq };
    publish(intents.map((candidate) => (candidate === intent ? answered : candidate)));
    setTimeout(() => forget(answered), ANSWERED_INTENT_MS);
  };

  return {
    getSnapshot: () => intents,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    submit: async ({ change, subjects, send }) => {
      const intent: LocalIntent<Change> = { change, commitSeq: null };
      const earlier = subjects.flatMap((subject) => lastSentBySubject.get(subject) ?? []);
      publish([...intents, intent]);
      const sent = earlier.length > 0 ? Promise.all(earlier).then(send) : send();
      const settled = sent.then(
        () => undefined,
        () => undefined,
      );
      for (const subject of subjects) lastSentBySubject.set(subject, settled);
      void settled.then(() => {
        for (const subject of subjects)
          if (lastSentBySubject.get(subject) === settled) lastSentBySubject.delete(subject);
      });
      try {
        const { value, commitSeq } = await sent;
        answer(intent, commitSeq);
        return value;
      } catch (error) {
        forget(intent);
        throw error;
      }
    },
    show: (change, commitSeq) => {
      const intent: LocalIntent<Change> = { change, commitSeq };
      publish([...intents, intent]);
      setTimeout(() => forget(intent), ANSWERED_INTENT_MS);
    },
  };
}

/** The intents shown over one Query cache's reads: their store, and what a component renders. */
export function createCacheIntents<Change>(): {
  readonly storeFor: (queryClient: QueryClient) => LocalIntentStore<Change>;
  readonly useIntents: () => readonly LocalIntent<Change>[];
} {
  const stores = new WeakMap<QueryClient, LocalIntentStore<Change>>();
  const storeFor = (queryClient: QueryClient) => {
    let store = stores.get(queryClient);
    if (!store) {
      store = createLocalIntentStore<Change>();
      stores.set(queryClient, store);
    }
    return store;
  };
  const useIntents = () => {
    const { subscribe, getSnapshot } = storeFor(useQueryClient());
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  };
  return { storeFor, useIntents };
}
