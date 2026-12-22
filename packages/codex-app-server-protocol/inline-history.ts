import type { ThreadItemEntry } from "./src/v2/ThreadItemEntry";
import type { ThreadItemsListParams } from "./src/v2/ThreadItemsListParams";
import type { ThreadItemsListResponse } from "./src/v2/ThreadItemsListResponse";
import type { ThreadItemsReadResponse } from "./src/v2/ThreadItemsReadResponse";
import type { ThreadListTurn } from "./src/v2/ThreadListTurn";
import type { ThreadItem } from "./src/v2/ThreadItem";
import type { ThreadTurnsListParams } from "./src/v2/ThreadTurnsListParams";
import type { ThreadTurnsListResponse } from "./src/v2/ThreadTurnsListResponse";

/**
 * History requested without `deferImages` carries ordinary Thread items, never the image
 * references the shared response schema also admits. Nodex reads all of its history this way.
 */
export type InlineThreadTurnsListParams = Omit<ThreadTurnsListParams, "deferImages">;
export type InlineThreadItemsListParams = Omit<ThreadItemsListParams, "deferImages">;

export type InlineThreadTurnsListResponse = Omit<ThreadTurnsListResponse, "data"> & {
  data: Array<Omit<ThreadListTurn, "items"> & { items: Array<ThreadItem> }>;
};
export type InlineThreadItemsListResponse = Omit<ThreadItemsListResponse, "data"> & {
  data: Array<ThreadItemEntry>;
};
export type InlineThreadItemsReadResponse = Omit<ThreadItemsReadResponse, "data"> & {
  data: Array<ThreadItemEntry>;
};
