import { hiddenPart } from "../../shared/mods/messages";
import type { ModGuardedPart } from "../../shared/mods/places";

/** A part of a text to hide, and whose guard found it. */
export interface FoundPart<By> {
  readonly by: By;
  readonly range: ModGuardedPart["hide"][number];
}

/**
 * Cuts what guards found out of a text and leaves each label in its place. Parts that overlap
 * become one, under the label of the first, so no end of a hidden part is left standing. Every
 * guard must have read this same text: one that reads what another left would miss a whole that
 * the other had cut into.
 */
export function cutHidden<By>(
  text: string,
  found: readonly FoundPart<By>[],
): { readonly text: string; readonly hidden: readonly { by: By; label: string }[] } {
  const cuts: { by: By; label: string; start: number; end: number }[] = [];
  for (const { by, range } of found.toSorted(
    (a, b) => a.range[0] - b.range[0] || b.range[1] - a.range[1],
  )) {
    const [start, stop, label] = range;
    const end = Math.min(stop, text.length);
    if (end <= start) continue;
    const last = cuts.at(-1);
    if (last && start < last.end) last.end = Math.max(last.end, end);
    else cuts.push({ by, label, start, end });
  }
  let cut = "";
  let at = 0;
  for (const { start, end, label } of cuts) {
    cut += `${text.slice(at, start)}${hiddenPart(label)}`;
    at = end;
  }
  return { text: cut + text.slice(at), hidden: cuts.map(({ by, label }) => ({ by, label })) };
}

const LINK_TARGET = /\]\(\s*(?:<([^>\n]+)>|((?:[^\s()\\]|\\.|\([^\s()]*\))+))/gu;

/**
 * Mentions, Pages, files and skills travel in a message as Markdown links. Returns the first one
 * that a rewrite lost.
 */
export function lostReference(before: string, after: string): string | undefined {
  return [...before.matchAll(LINK_TARGET)]
    .map(([, bracketed, bare]) => bracketed ?? bare ?? "")
    .find((target) => !after.includes(target));
}
