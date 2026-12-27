import type { NodexHoverCardTakeover } from "@/components/ui/hover-card";

type TakeCard = (takeover: NodexHoverCardTakeover) => void;

/**
 * Hands the card beside one chat on to another chat's row. A row takes part while it is on screen,
 * so a chat with no row there simply never takes the card.
 */
export interface SidebarCardRelay {
  readonly join: (threadKey: string, take: TakeCard) => () => void;
  readonly pass: (threadKey: string, takeover: NodexHoverCardTakeover) => void;
}

export function createSidebarCardRelay(): SidebarCardRelay {
  const rows = new Map<string, TakeCard>();
  return {
    join: (threadKey, take) => {
      rows.set(threadKey, take);
      return () => {
        if (rows.get(threadKey) === take) rows.delete(threadKey);
      };
    },
    pass: (threadKey, takeover) => rows.get(threadKey)?.(takeover),
  };
}
