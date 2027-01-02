/** What the background module and the view both read. */
export interface DoneChat {
  readonly id: string;
  readonly title: string;
  readonly at: number;
  readonly failed: boolean;
}

/** How long a finished chat counts as today's. */
const DAY = 86_400_000;
export const recent = (chats: readonly DoneChat[], now: number) =>
  chats.filter(({ at }) => now - at < DAY);
