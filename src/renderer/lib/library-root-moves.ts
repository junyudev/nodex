import { useCallback } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { LibraryWriteParent, MoveLibraryBlockOperation } from "../../shared/library-module";
import { toastFailure } from "./failure-toast";
import { getIntl } from "./i18n";
import { buildLibraryMoveOperation } from "./library-operations";
import { awaitsIntent, createCacheIntents, type LocalIntent } from "./local-intents";
import { useApplyLibraryOperation } from "./use-library-navigation";

/** Where a person just put a Page or Database of the Library's top level. */
export interface LibraryRootMove {
  readonly blockId: string;
  readonly parent: LibraryWriteParent;
}

const { storeFor: libraryRootMovesFor, useIntents: useLibraryRootMoves } =
  createCacheIntents<LibraryRootMove>();
export { useLibraryRootMoves };

/** Moves place content relative to each other, so Core receives them in the order they were made. */
const LIBRARY_ORDER = "library-order";

/**
 * The loaded top level of the Library, with what was just moved in its new place. Core counts each
 * move in the location revision the next one has to name.
 */
export function presentLibraryRoots<Root>(
  roots: readonly Root[],
  moves: readonly LocalIntent<LibraryRootMove>[],
  read: {
    readonly blockIdOf: (root: Root) => string;
    readonly relocated: (root: Root) => Root;
    readonly commitSeq: number;
    readonly hasMore: boolean;
  },
): readonly Root[] {
  return moves.reduce((shown, move) => {
    if (!awaitsIntent(move, read.commitSeq)) return shown;
    const { blockId, parent } = move.change;
    const root = shown.find((candidate) => read.blockIdOf(candidate) === blockId);
    if (!root) return shown;
    const moved = read.relocated(root);
    const others = shown.filter((candidate) => candidate !== root);
    if (parent.kind !== "library") return others;
    const { before } = parent;
    // The end of the Library is below the loaded rows while more of them follow.
    if (!before) return read.hasMore ? others : [...others, moved];
    const index = others.findIndex((other) => read.blockIdOf(other) === before.blockId);
    return index < 0 ? shown : [...others.slice(0, index), moved, ...others.slice(index)];
  }, roots);
}

type LibraryMoveInput = Parameters<typeof buildLibraryMoveOperation>[0];

/** Shows the row where it was dropped while `apply` sends the move, or takes it back and says so. */
async function moveLibraryRoot(
  queryClient: QueryClient,
  input: LibraryMoveInput,
  apply: (operation: MoveLibraryBlockOperation) => Promise<{ readonly commitSeq: number }>,
): Promise<void> {
  const operation: MoveLibraryBlockOperation = buildLibraryMoveOperation(input);
  const { target, parent } = input;
  try {
    await libraryRootMovesFor(queryClient).submit({
      change: { blockId: target.kind === "page" ? target.pageId : target.databaseId, parent },
      subjects: [LIBRARY_ORDER],
      send: async () => {
        const value = await apply(operation);
        return { value, commitSeq: value.commitSeq };
      },
    });
  } catch (error) {
    toastFailure(
      getIntl().formatMessage({
        id: "lib.libraryRootMoves.moveFailed",
        defaultMessage: "Could not move content",
      }),
      error,
    );
  }
}

/** Moves a Page or Database of the Library's top level; its row moves with the drop. */
export function useMoveLibraryRoot() {
  const queryClient = useQueryClient();
  const { mutateAsync } = useApplyLibraryOperation().mutation;
  return useCallback(
    (input: LibraryMoveInput) => moveLibraryRoot(queryClient, input, mutateAsync),
    [mutateAsync, queryClient],
  );
}
