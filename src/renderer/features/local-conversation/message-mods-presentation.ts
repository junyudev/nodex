import type { IntlShape } from "@/lib/i18n";
import type { AgentMessageMods } from "../../../shared/agent-runtime-api";
import { hiddenPart } from "../../../shared/mods/messages";

type Changes = AgentMessageMods["changes"];

/** A guard runs before and after a rewrite; what it hid both times reads as one change. */
function mergeChanges(changes: Changes): Changes {
  const merged = new Map<string, Changes[number]>();
  for (const change of changes) {
    const key = `${change.kind}:${change.modId}`;
    const earlier = merged.get(key);
    const counts = new Map(earlier?.hidden?.map(({ label, count }) => [label, count]));
    for (const { label, count } of change.hidden ?? [])
      counts.set(label, (counts.get(label) ?? 0) + count);
    merged.set(key, {
      ...earlier,
      ...change,
      ...(counts.size ? { hidden: [...counts].map(([label, count]) => ({ label, count })) } : {}),
    });
  }
  return [...merged.values()];
}

/** What Mods did to a message, one short phrase for each thing. */
export function messageChangeLabels(
  changes: Changes,
  intl: Pick<IntlShape, "formatMessage" | "formatList">,
): readonly string[] {
  return mergeChanges(changes).map(({ kind, name, hidden, reason }) => {
    if (kind === "rewrote")
      return intl.formatMessage(
        { id: "messageMods.rewrote", defaultMessage: "Rewritten by {name}" },
        { name },
      );
    if (kind === "noted")
      return intl.formatMessage(
        { id: "messageMods.noted", defaultMessage: "{name} added a note" },
        { name },
      );
    if (kind === "skipped")
      return reason
        ? intl.formatMessage(
            {
              id: "messageMods.skippedBecause",
              defaultMessage: "Sent without {name}: {reason}",
            },
            { name, reason },
          )
        : intl.formatMessage(
            { id: "messageMods.skipped", defaultMessage: "Sent without {name}" },
            { name },
          );
    return intl.formatMessage(
      { id: "messageMods.hid", defaultMessage: "{parts} hidden by {name}" },
      {
        name,
        parts: intl.formatList(
          (hidden ?? []).map(({ label, count }) => (count > 1 ? `${label} ×${count}` : label)),
          { type: "conjunction", style: "narrow" },
        ),
      },
    );
  });
}

export interface AgentWordsPart {
  readonly text: string;
  /** Stands where a Mod took something out. */
  readonly hidden: boolean;
}

/** Splits what the Agent reads around the parts Mods hid from it. */
export function agentWordsParts(text: string, changes: Changes): readonly AgentWordsPart[] {
  const markers = new Set(
    changes.flatMap(({ hidden }) => hidden?.map(({ label }) => hiddenPart(label)) ?? []),
  );
  let parts: readonly AgentWordsPart[] = [{ text, hidden: false }];
  for (const marker of markers)
    parts = parts.flatMap((part) =>
      part.hidden
        ? [part]
        : part.text
            .split(marker)
            .flatMap((words, index) => [
              ...(index > 0 ? [{ text: marker, hidden: true }] : []),
              ...(words ? [{ text: words, hidden: false }] : []),
            ]),
    );
  return parts;
}
