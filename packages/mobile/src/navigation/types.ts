import type { ChatShelf, InboxEntry, InboxMessageDraft } from "@nodex/mobile-protocol";
import { createNavigationContainerRef, useNavigation } from "@react-navigation/native";
import type {
  NativeStackNavigationProp,
  NativeStackScreenProps,
} from "@react-navigation/native-stack";

/** A chat picture as the full-screen viewer receives it: only what it reads and names. */
export type GalleryImage = { readonly ref: string; readonly name: string };

export type RootStack = {
  Welcome: { readonly uri?: string } | undefined;
  Home: undefined;
  ChatHistory: { readonly shelf: Exclude<ChatShelf, "open"> };
  Pair: { readonly uri?: string } | undefined;
  Chat: { readonly sessionId: string; readonly title?: string };
  Message: {
    readonly pageId: string;
    readonly initial?: InboxEntry;
    /** A chat this message is starting; the screen opens it once its host has started it. */
    readonly openChat?: string;
    /** The Project chosen for a chat started from this message, or null for none. */
    readonly projectId?: string | null;
  };
  /** The message being rewritten, as the `edit` it was read with. It stays what a save replaces. */
  EditMessage: {
    readonly pageId: string;
    readonly originalBody: string;
    readonly draft: InboxMessageDraft;
  };
  InboxViewPicker: undefined;
  InboxSnoozePicker: {
    readonly pageId: string;
    readonly expired?: boolean;
    /** The work has a chat, so it can also wait until its Member wakes it. */
    readonly untilWoken?: boolean;
    readonly proposal?: { readonly proposalId: string; readonly revision: number };
  };
  Suggestion: { readonly pageId: string; readonly initial?: InboxEntry };
  ChatItem: { readonly sessionId: string; readonly itemId: string };
  /** A message's or step's pictures, full screen, opened at one of them. */
  Images: { readonly images: readonly GalleryImage[]; readonly index: number };
  ScopePicker: undefined;
  /**
   * `projectOnly` when what is being started has no choice of where to run. `forMessage` chooses
   * for one message's chat and leaves the phone's New chat default alone.
   */
  ProjectPicker:
    | {
        readonly projectOnly?: boolean;
        readonly forMessage?: { readonly pageId: string; readonly projectId: string | null };
      }
    | undefined;
  AgentPicker: undefined;
  /** The model an open chat continues on. */
  ChatModelPicker: { readonly sessionId: string };
  Usage: undefined;
  Settings: undefined;
};

export type ScreenProps<Name extends keyof RootStack> = NativeStackScreenProps<RootStack, Name>;

export const useRootNavigation = () => useNavigation<NativeStackNavigationProp<RootStack>>();

/**
 * The app's one navigation container. Switching Spaces remounts the stack inside it, so work that
 * outlives one screen instance, such as linking a Space, navigates through this instead.
 */
export const navigationRef = createNavigationContainerRef<RootStack>();
