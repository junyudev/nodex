import type { InboxScope } from "@nodex/mobile-protocol";

import type { InboxFilter, LocalImage } from "../../runtime";
import { createLocalStore } from "../../ui/local-store";
import type { ChatAgentPick } from "../pickers/agent-choice";

export type HomeMode = "inbox" | "chats";

export interface ComposerDraft {
  readonly text: string;
  readonly images: readonly LocalImage[];
}

const EMPTY_DRAFT: ComposerDraft = { text: "", images: [] };

/** A draft belongs to one Composer of one Space and Member: `inbox`, `new-chat`, or a chat. */
export const composerDraftKey = (spaceKey: string | null, composer: string): string =>
  JSON.stringify([spaceKey, composer]);

/** The Turn the Inbox Composer answers instead of capturing a new thought. */
export interface ReplyTarget {
  readonly spaceKey?: string | null;
  readonly entryId: string;
  readonly episode: string;
  readonly title: string;
}

interface HomeState {
  readonly mode: HomeMode;
  /** The Inbox each Space shows, by (Space, Member). One never chosen shows its Library's. */
  readonly scopes: Readonly<Record<string, InboxScope>>;
  readonly filter: InboxFilter;
  /** Keyed by (Space, Member, Composer): `inbox`, `new-chat`, or a chat's Session. */
  readonly drafts: Readonly<Record<string, ComposerDraft>>;
  /** The model and effort picked for a chat's next messages, by its Composer's draft key. */
  readonly chatAgents: Readonly<Record<string, ChatAgentPick>>;
  /** How many captures this phone has sent, so the stream can return to its end for each. */
  readonly capturesSent: number;
  readonly replyTo: ReplyTarget | null;
  readonly setReplyTo: (target: ReplyTarget | null) => void;
  /** The chat search, while it is open. */
  readonly search: string | null;
  readonly noteCaptureSent: () => void;
  readonly setMode: (mode: HomeMode) => void;
  readonly setScope: (spaceKey: string, scope: InboxScope) => void;
  /** The Space whose lists the filter and searches here narrow. */
  readonly space: string | null;
  /** Another Space starts with its lists whole: what narrowed the last one's does not follow. */
  readonly enterSpace: (spaceKey: string | null) => void;
  readonly setFilter: (filter: InboxFilter) => void;
  readonly setSearch: (search: string | null) => void;
  readonly setDraft: (key: string, patch: Partial<ComposerDraft>) => void;
  readonly clearDraft: (key: string) => void;
  /** Null returns the chat to what its host reports. */
  readonly setChatAgent: (key: string, pick: ChatAgentPick | null) => void;
  readonly forgetSpace: (spaceKey: string) => void;
}

/** What is kept by Composer, without the Composers of one Space. */
const withoutSpace = <Value>(
  byComposer: Readonly<Record<string, Value>>,
  spaceKey: string,
): Record<string, Value> =>
  Object.fromEntries(
    Object.entries(byComposer).filter(([key]) => {
      try {
        return JSON.parse(key)[0] !== spaceKey;
      } catch {
        return true;
      }
    }),
  );

/** What the person was doing on this phone; none of it is a Host's state. */
export const useHomeState = createLocalStore<HomeState>({
  mode: "inbox",
  scopes: {},
  filter: "inbox",
  drafts: {},
  chatAgents: {},
  capturesSent: 0,
  replyTo: null,
  setReplyTo: (replyTo) => useHomeState.setState({ replyTo }),
  search: null,
  noteCaptureSent: () =>
    useHomeState.setState(({ capturesSent }) => ({ capturesSent: capturesSent + 1 })),
  setMode: (mode) => useHomeState.setState({ mode }),
  setScope: (spaceKey, scope) =>
    useHomeState.setState(({ scopes }) => ({
      scopes: { ...scopes, [spaceKey]: scope },
      filter: "inbox",
      replyTo: null,
    })),
  space: null,
  enterSpace: (space) =>
    useHomeState.setState((current) =>
      current.space === space ? {} : { space, filter: "inbox", search: null },
    ),
  setFilter: (filter) => useHomeState.setState({ filter }),
  setSearch: (search) => useHomeState.setState({ search }),
  setDraft: (key, patch) =>
    useHomeState.setState(({ drafts }) => ({
      drafts: { ...drafts, [key]: { ...(drafts[key] ?? EMPTY_DRAFT), ...patch } },
    })),
  forgetSpace: (spaceKey) =>
    useHomeState.setState(
      ({ drafts, chatAgents, replyTo, scopes: { [spaceKey]: _forgotten, ...scopes } }) => ({
        scopes,
        drafts: withoutSpace(drafts, spaceKey),
        chatAgents: withoutSpace(chatAgents, spaceKey),
        replyTo: replyTo?.spaceKey === spaceKey ? null : replyTo,
      }),
    ),
  clearDraft: (key) =>
    useHomeState.setState(({ drafts }) => {
      const { [key]: _removed, ...rest } = drafts;
      return { drafts: rest };
    }),
  setChatAgent: (key, pick) =>
    useHomeState.setState(({ chatAgents: { [key]: _previous, ...chatAgents } }) => ({
      chatAgents: pick === null ? chatAgents : { ...chatAgents, [key]: pick },
    })),
});

export const useDraft = (key: string): ComposerDraft =>
  useHomeState((state) => state.drafts[key] ?? EMPTY_DRAFT);
