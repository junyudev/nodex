import { useState, type KeyboardEvent } from "react";
import { ConnectionMarkIcon } from "@/components/shared/icons";
import { NODEX_SETTINGS_FIELD_CHROME_CLASS_NAME } from "@/components/ui/input";
import { NodexPopover, NodexPopoverContent, NodexPopoverTrigger } from "@/components/ui/popover";
import { defineMessages, useIntl, type IntlShape } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { CONNECTION_MARKS, type ConnectionMark } from "../../../shared/connection-marks";
import type { ProviderKeyConnection } from "../../../shared/provider-keys";

const MARK_NAMES = defineMessages({
  weave: { id: "providerKeys.connectionMark.weave", defaultMessage: "Weave" },
  bars: { id: "providerKeys.connectionMark.bars", defaultMessage: "Crossing" },
  lattice: { id: "providerKeys.connectionMark.lattice", defaultMessage: "Lattice" },
  rings: { id: "providerKeys.connectionMark.rings", defaultMessage: "Twin rings" },
  ring: { id: "providerKeys.connectionMark.ring", defaultMessage: "Ring" },
  trefoil: { id: "providerKeys.connectionMark.trefoil", defaultMessage: "Trefoil" },
  bight: { id: "providerKeys.connectionMark.bight", defaultMessage: "Bight" },
  arcs: { id: "providerKeys.connectionMark.arcs", defaultMessage: "Arcs" },
  loop: { id: "providerKeys.connectionMark.loop", defaultMessage: "Loop" },
  clasp: { id: "providerKeys.connectionMark.clasp", defaultMessage: "Clasp" },
  penta: { id: "providerKeys.connectionMark.penta", defaultMessage: "Cinquefoil" },
  rope: { id: "providerKeys.connectionMark.rope", defaultMessage: "Rope" },
  nested: { id: "providerKeys.connectionMark.nested", defaultMessage: "Swirl" },
  thread: { id: "providerKeys.connectionMark.thread", defaultMessage: "Thread" },
  chain: { id: "providerKeys.connectionMark.chain", defaultMessage: "Twist" },
  plait: { id: "providerKeys.connectionMark.plait", defaultMessage: "Plait" },
});

const COLUMNS = 8;
const KEY_STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowLeft: -1,
  ArrowDown: COLUMNS,
  ArrowUp: -COLUMNS,
};

/** Arrow keys move between marks without choosing one, so looking never changes the connection. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const step = KEY_STEPS[event.key];
  if (!step) return;
  const marks = [...event.currentTarget.children] as HTMLElement[];
  const next = marks[marks.indexOf(event.target as HTMLElement) + step];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/** Names a mark and, when others already have it, whose it is. */
function describeMark(mark: ConnectionMark, users: readonly string[], intl: IntlShape): string {
  const name = intl.formatMessage(MARK_NAMES[mark]);
  if (!users.length) return name;
  return intl.formatMessage(
    {
      id: "providerKeys.connectionMarkPicker.usedBy",
      defaultMessage: "{mark}, used by {connections}",
    },
    { mark: name, connections: intl.formatList(users, { type: "conjunction", style: "narrow" }) },
  );
}

/**
 * Changes a custom endpoint's mark. A click applies at once and leaves the marks open, so people
 * can see one in place and try another. Marks other connections use stay available, but recede.
 */
export function ConnectionMarkPicker({
  connection,
  mark,
  others,
  onChange,
}: {
  readonly connection: Pick<ProviderKeyConnection, "displayName">;
  readonly mark: ConnectionMark;
  readonly others: readonly Pick<ProviderKeyConnection, "displayName" | "mark">[];
  readonly onChange: (mark: ConnectionMark) => void;
}) {
  const intl = useIntl();
  const [looking, setLooking] = useState<ConnectionMark | null>(null);
  const describe = (candidate: ConnectionMark) =>
    describeMark(
      candidate,
      others.filter((other) => other.mark === candidate).map(({ displayName }) => displayName),
      intl,
    );
  const label = intl.formatMessage(
    { id: "providerKeys.connectionMarkPicker.icon", defaultMessage: "{name} icon" },
    { name: connection.displayName },
  );
  return (
    <NodexPopover onOpenChange={() => setLooking(null)}>
      <NodexPopoverTrigger>
        <button
          type="button"
          aria-label={label}
          className={cn(
            NODEX_SETTINGS_FIELD_CHROME_CLASS_NAME,
            "flex size-8 shrink-0 cursor-interaction items-center justify-center rounded-lg outline-none hover:bg-token-list-hover-background focus-visible:ring-2 focus-visible:ring-token-focus-border data-popup-open:bg-token-list-hover-background",
          )}
        >
          <ConnectionMarkIcon mark={mark} className="size-[18px]" />
        </button>
      </NodexPopoverTrigger>
      <NodexPopoverContent aria-label={label} sideOffset={6} className="w-auto p-1.5">
        <div
          role="group"
          aria-label={label}
          className="grid grid-cols-8"
          onKeyDown={moveFocus}
          onPointerLeave={() => setLooking(null)}
        >
          {CONNECTION_MARKS.map((candidate) => {
            const selected = candidate === mark;
            const used = others.some((other) => other.mark === candidate);
            return (
              <button
                key={candidate}
                type="button"
                aria-label={describe(candidate)}
                aria-pressed={selected}
                // The marks are one stop: Tab reaches the current one and arrow keys the rest.
                tabIndex={selected ? 0 : -1}
                onClick={() => {
                  if (!selected) onChange(candidate);
                }}
                onPointerEnter={() => setLooking(candidate)}
                onFocus={() => setLooking(candidate)}
                className={cn(
                  "flex size-9 cursor-interaction items-center justify-center rounded-lg outline-none hover:bg-token-list-hover-background focus-visible:ring-2 focus-visible:ring-token-focus-border focus-visible:ring-inset",
                  selected && "bg-token-foreground/10 hover:bg-token-foreground/10",
                )}
              >
                <ConnectionMarkIcon
                  mark={candidate}
                  className={cn("size-5", used && !selected && "opacity-35")}
                />
              </button>
            );
          })}
        </div>
        {/* Each button already carries these words, so assistive text reads them once. */}
        <p
          aria-hidden="true"
          className="m-0 max-w-72 truncate px-2 pt-1 pb-0.5 text-xs text-token-description-foreground"
        >
          {describe(looking ?? mark)}
        </p>
      </NodexPopoverContent>
    </NodexPopover>
  );
}
