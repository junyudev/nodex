import type { IpcMainInvokeEvent, OpenDialogOptions } from "electron";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { posix, win32 } from "node:path";
import { z } from "zod";
import {
  LIBRARY_IMPORT_SOURCE_KINDS,
  type LibraryImportSourceKind,
} from "../../../shared/library-import";
import { rendererSpaceParameter } from "../../../shared/space-ipc-policy";
import { createUuidV7, isUuidV7 } from "../../../shared/uuid-v7";
import { readActionableErrorMessage } from "../../actionable-error-message";
import { MainConfig } from "../../app/MainConfig";
import { CoreModuleResponseError } from "../../core-client/core-client";
import type { LibraryImportIntent } from "../../core-client/types";
import { CoreRuntimeError } from "../../core-runtime/CoreRuntimeError";
import { defineMessages, getMainIntl } from "../../i18n/main-intl";
import { LibraryModule, LibraryModuleError } from "../../library-application/LibraryModule";
import { ElectronDesktop } from "../../platform/electron/ElectronDesktop";
import { ElectronIpc, mapElectronIpcHandlers } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

const SourceKind = z.enum(LIBRARY_IMPORT_SOURCE_KINDS);
const Identity = z.string().length(36).refine(isUuidV7);
// The empty key addresses the root container. Core also caps the encoded choices at 1 MiB.
const ContainerKey = z
  .string()
  .max(4096)
  .refine((value) => !value.includes("\0"));
const ImportOptions = z
  .strictObject({
    modes: z.record(ContainerKey, z.enum(["pages", "database"])),
    skipped: z.array(ContainerKey).max(4096),
  })
  .refine(
    (options) =>
      Object.keys(options.modes).length <= 4096 &&
      Buffer.byteLength(JSON.stringify(options)) <= 1024 * 1024,
  );
const titles = defineMessages({
  obsidian: { id: "main.libraryImport.chooseVault", defaultMessage: "Choose an Obsidian vault" },
  markdown: {
    id: "main.libraryImport.chooseMarkdown",
    defaultMessage: "Choose a folder of Markdown notes",
  },
  notion: { id: "main.libraryImport.chooseNotion", defaultMessage: "Choose a Notion export" },
  evernote: {
    id: "main.libraryImport.chooseEvernote",
    defaultMessage: "Choose an Evernote notebook",
  },
  evernoteMac: {
    id: "main.libraryImport.chooseEvernoteMac",
    defaultMessage: "Choose an Evernote notebook or folder of notebooks",
  },
});

const sourceDialogOptions = (
  kind: LibraryImportSourceKind,
  platform: string,
): OpenDialogOptions => {
  const intl = getMainIntl();
  const title = intl.formatMessage(titles[kind]);
  switch (kind) {
    case "obsidian":
    case "markdown":
      return { title, properties: ["openDirectory"] };
    case "notion":
      return {
        title,
        properties: ["openFile"],
        filters: [{ name: "ZIP", extensions: ["zip"] }],
      };
    case "evernote": {
      const allowFolder = platform === "darwin";
      return {
        title: allowFolder ? intl.formatMessage(titles.evernoteMac) : title,
        properties: allowFolder ? ["openFile", "openDirectory"] : ["openFile"],
        filters: [{ name: "ENEX", extensions: ["enex"] }],
      };
    }
  }
};

const decode = <T>(
  schema: z.ZodType<T>,
  input: unknown,
  message: string,
): Effect.Effect<T, Error> => {
  const result = schema.safeParse(input);
  return result.success ? Effect.succeed(result.data) : Effect.fail(new Error(message));
};

const readableError = (cause: unknown) =>
  new Error(
    readActionableErrorMessage(cause, { fallback: "Nodex could not complete the import request." }),
    { cause },
  );

export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* MainConfig;
    const desktop = yield* ElectronDesktop;
    const ipc = yield* ElectronIpc;
    const library = yield* LibraryModule;
    const windows = yield* WindowRuntime;

    const paths = config.platform === "win32" ? win32 : posix;
    const sourcePathSchema = z
      .string()
      .max(4096)
      .refine((value) => {
        if (!paths.isAbsolute(value) || value.includes("\0")) return false;
        // A leading slash alone on Windows still needs the current drive.
        return paths !== win32 || paths.parse(value).root.length > 1;
      });
    const startInput = z.strictObject({
      sourcePath: sourcePathSchema,
      kind: SourceKind,
      destination: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("library") }),
        z.strictObject({ kind: z.literal("page"), pageId: Identity }),
      ]),
      options: ImportOptions,
    });

    const authorize = (event: IpcMainInvokeEvent) =>
      Effect.try({
        try: () => {
          requireTrustedAppRendererSender(event, "Notes import", config.rendererUrl);
          if (
            !windows.has(event.sender.id) ||
            rendererSpaceParameter(event.senderFrame?.url ?? "") !== null
          ) {
            throw new Error("Importing notes requires a personal Nodex window.");
          }
        },
        catch: (cause) => new Error("Importing notes requires a personal Nodex window.", { cause }),
      });

    const { handlePlainCommand, handleQuery } = mapElectronIpcHandlers(
      ipc,
      (_channel, handler) =>
        (event, ...args) =>
          authorize(event).pipe(
            Effect.flatMap(() => handler(event, ...args)),
            Effect.mapError(readableError),
          ),
    );
    const apply = (intent: LibraryImportIntent) => library.applyImport(createUuidV7(), intent);
    const importId = (id: unknown) => decode(Identity, id, "Choose a valid import.");

    yield* handlePlainCommand("library-import:pick-source", (event, input) =>
      Effect.gen(function* () {
        const kind = yield* decode(SourceKind, input, "Choose a supported import source.");
        const owner = windows.get(event.sender.id);
        if (!owner || owner.isDestroyed()) {
          return yield* Effect.fail(new Error("Importing notes requires an open Nodex window."));
        }
        const result = yield* Effect.tryPromise({
          try: () =>
            desktop.dialog.showOpenDialog(owner, sourceDialogOptions(kind, config.platform)),
          catch: (cause) => new Error("Nodex could not open the import picker.", { cause }),
        });
        const selected = result.filePaths[0];
        if (result.canceled || selected === undefined) return null;
        return yield* decode(
          sourcePathSchema,
          selected,
          "Choose a valid path to the notes to import.",
        );
      }),
    );
    yield* handleQuery("library-import:preview", (_, input) =>
      Effect.gen(function* () {
        const sourcePath = yield* decode(
          sourcePathSchema,
          input,
          "Choose a valid path to the notes to import.",
        );
        const result = yield* library.readImport({
          kind: "import_preview",
          source_path: sourcePath,
        });
        if (result.kind === "import_preview") return result.value;
        return yield* Effect.fail(new Error("Nodex could not read the import preview."));
      }),
    );
    yield* handleQuery("library-import:list", () =>
      Effect.gen(function* () {
        const result = yield* library.readImport({ kind: "imports" });
        if (result.kind === "imports") return result.items;
        return yield* Effect.fail(new Error("Nodex could not list recent imports."));
      }),
    );
    yield* handleQuery("library-import:read", (_, id) =>
      Effect.gen(function* () {
        const result = yield* library.readImport({
          kind: "import",
          import_id: yield* importId(id),
        });
        if (result.kind === "import") return result.value;
        return yield* Effect.fail(new Error("Nodex could not read this import."));
      }).pipe(
        Effect.catch((error) => {
          const cause = error instanceof LibraryModuleError ? error.cause : error;
          const response = cause instanceof CoreRuntimeError ? cause.cause : cause;
          return response instanceof CoreModuleResponseError &&
            response.coreError.code === "not_found"
            ? Effect.succeed(null)
            : Effect.fail(error);
        }),
      ),
    );
    yield* handlePlainCommand("library-import:start", (_, input) =>
      Effect.gen(function* () {
        const { sourcePath, kind, destination, options } = yield* decode(
          startInput,
          input,
          "The import choices are invalid or too large.",
        );
        return yield* apply({
          kind: "start_import",
          source_kind: kind,
          source_path: sourcePath,
          destination:
            destination.kind === "page"
              ? { kind: "page", page_id: destination.pageId }
              : { kind: "library" },
          options,
        });
      }),
    );
    yield* handlePlainCommand("library-import:cancel", (_, id) =>
      importId(id).pipe(Effect.flatMap((id) => apply({ kind: "cancel_import", import_id: id }))),
    );
    yield* handlePlainCommand("library-import:retry", (_, id) =>
      importId(id).pipe(Effect.flatMap((id) => apply({ kind: "retry_import", import_id: id }))),
    );
  }),
);
