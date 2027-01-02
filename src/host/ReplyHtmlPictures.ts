import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

export interface ReplyHtmlPictureInput {
  readonly threadId: string;
  /** The Run that wrote the reply, whose kept copy of the view is the one it showed. */
  readonly runId: string | null;
  readonly file: string;
  readonly title: string;
}

/**
 * Pictures of the HTML views replies show, for a surface that cannot run one, such as a phone. A
 * desktop draws them; a headless host has nothing to draw with and provides none.
 */
export class ReplyHtmlPictures extends Context.Service<
  ReplyHtmlPictures,
  {
    /** A PNG, or null when the view or its picture cannot be had. */
    readonly read: (input: ReplyHtmlPictureInput) => Effect.Effect<Uint8Array | null>;
  }
>()("nodex/host/ReplyHtmlPictures") {}
