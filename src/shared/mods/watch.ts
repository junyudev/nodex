/** What a Mod that watches chats hears: what the chat does from now on. */
export interface ModChatEvent {
  readonly watch: "chats";
  /**
   * `started`: its Agent works, also after an answer it waited for. `waiting`: it needs the person.
   * `finished`: it stopped working, done or stopped by the person. `failed`: an error stopped it.
   */
  readonly type: "started" | "waiting" | "finished" | "failed";
  readonly chat: {
    readonly id: string;
    readonly title: string;
    readonly projectId: string | null;
  };
  readonly spaceId: string;
}

/** What a Mod that watches Pages hears, a few seconds after the last of several edits in a row. */
export interface ModPageEvent {
  readonly watch: "pages";
  /** `removed` covers a Page that was archived or deleted. */
  readonly type: "created" | "changed" | "removed";
  readonly page: {
    readonly id: string;
    /** Empty for a Page that was deleted before Nodex could read its title. */
    readonly title: string;
    readonly projectId: string | null;
  };
  readonly spaceId: string;
}

export type ModWatchEvent = ModChatEvent | ModPageEvent;
