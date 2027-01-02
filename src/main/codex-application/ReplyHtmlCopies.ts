import { createHash } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReplyHtmlPictures } from "../../host/ReplyHtmlPictures";
import { buildStandaloneReplyHtml } from "../../shared/reply-html-document/document";
import { isReplyHtmlDocument, replyHtmlName } from "../../shared/reply-html";
import type {
  CodexVisualizationDocument,
  CodexVisualizationReadInput,
  ReplyHtmlCopy,
  ReplyHtmlCopyInput,
} from "../../shared/types";
import { MainConfig } from "../app/MainConfig";
import { getMainIntl } from "../i18n/main-intl";
import { ElectronHtmlPictures } from "../platform/electron/ElectronHtmlPictures";
import { NodeVisualizationFiles } from "../platform/node/NodeVisualizationFiles";
import { CodexVisualizationError, CodexVisualizations } from "./CodexVisualizations";

/** Changes whenever the same view would be drawn differently. */
const PICTURE_STYLE = "1";
const contentHash = (...parts: readonly string[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

/**
 * A reply's view outside its chat: a page that opens in any browser, and a picture for a surface
 * that cannot run one. Both are kept beside the reply's own copy and go when its chat is deleted.
 */
export class ReplyHtmlCopies extends Context.Service<
  ReplyHtmlCopies,
  {
    readonly page: (
      input: ReplyHtmlCopyInput,
    ) => Effect.Effect<ReplyHtmlCopy, CodexVisualizationError>;
  }
>()("nodex/main/codex-application/ReplyHtmlCopies") {}

export const live: Layer.Layer<
  ReplyHtmlCopies | ReplyHtmlPictures,
  never,
  CodexVisualizations | ElectronHtmlPictures | MainConfig | NodeVisualizationFiles
> = Layer.effectContext(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const files = yield* NodeVisualizationFiles;
    const pictures = yield* ElectronHtmlPictures;
    const views = yield* CodexVisualizations;
    const failed = (operation: string) => (cause: unknown) =>
      cause instanceof CodexVisualizationError
        ? cause
        : new CodexVisualizationError({ operation, cause });

    const readView = Effect.fnUntraced(function* (input: CodexVisualizationReadInput) {
      const view = yield* views.read(input);
      if (view.contents === null)
        return yield* failed("copy")(new Error(`This view is ${view.reason}`));
      return view;
    });
    const copies = (input: CodexVisualizationReadInput) =>
      views
        .chatThread(input)
        .pipe(
          Effect.map((threadId) =>
            files.copies(config.nodexHome, { hostId: input.hostId, threadId }),
          ),
        );
    const writePage = Effect.fnUntraced(function* (
      input: ReplyHtmlCopyInput,
      view: CodexVisualizationDocument,
    ) {
      const name = replyHtmlName(view.path);
      const contents = buildStandaloneReplyHtml(
        { contents: view.contents, title: input.title || name },
        getMainIntl(),
      );
      const path = yield* (yield* copies(input)).write(
        [contentHash(contents), name],
        Buffer.from(contents, "utf8"),
      );
      return { name, contents, path, hostId: "local" } satisfies ReplyHtmlCopy;
    });

    const page = Effect.fn("ReplyHtmlCopies.page")(
      function* (input: ReplyHtmlCopyInput) {
        const view = yield* readView(input);
        // A complete page that has not changed since opens from where it is, beside what it loads.
        if (isReplyHtmlDocument(view.contents)) {
          const { turnId: _turnId, preserve: _preserve, ...current } = input;
          const original = yield* views.read(current).pipe(Effect.orElseSucceed(() => null));
          if (original?.contents === view.contents)
            return {
              name: replyHtmlName(original.path),
              contents: original.contents,
              path: original.path,
              hostId: input.hostId,
            };
        }
        return yield* writePage(input, view);
      },
      Effect.mapError(failed("copy")),
    );

    const picture = Effect.fn("ReplyHtmlCopies.picture")(function* (input: ReplyHtmlCopyInput) {
      const view = yield* readView(input);
      const kept = yield* copies(input);
      const name = [`${contentHash(PICTURE_STYLE, view.contents)}.png`];
      const existing = yield* kept.read(name);
      if (existing) return existing;
      const drawn = yield* pictures.draw((yield* writePage(input, view)).path);
      yield* kept
        .write(name, drawn)
        .pipe(Effect.catch((cause) => Effect.logDebug("A view's picture was not kept", cause)));
      return drawn;
    });

    return Context.make(ReplyHtmlCopies, { page }).pipe(
      Context.add(ReplyHtmlPictures, {
        read: ({ threadId, runId, file, title }) =>
          picture({
            hostId: "local",
            sourceThreadId: threadId,
            file,
            title,
            ...(runId ? { turnId: runId } : {}),
          }).pipe(
            Effect.catch((cause) =>
              Effect.logDebug("A reply's view has no picture", cause).pipe(Effect.as(null)),
            ),
          ),
      }),
    );
  }),
);
