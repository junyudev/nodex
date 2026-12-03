import type { LibraryImportRuntime } from "../features/library-import/library-import-owner";
import { defineRendererCommand, invokePlainCommand, invokeRendererQuery } from "./renderer-command";

const command = <
  const Key extends string,
  const Channel extends Parameters<typeof invokePlainCommand>[0]["channel"],
>(
  key: Key,
  channel: Channel,
) =>
  defineRendererCommand({
    key,
    channel,
    authority: "main",
    owner: "LibraryImport",
    protocol: { kind: "returned_value" },
  });

const pickSource = defineRendererCommand({
  key: "library_import.pick_source",
  channel: "library-import:pick-source",
  authority: "external",
  owner: "LibraryImport",
  protocol: { kind: "returned_value" },
});
const start = command("library_import.start", "library-import:start");
const cancel = command("library_import.cancel", "library-import:cancel");
const retry = command("library_import.retry", "library-import:retry");

/** Imports cross Main, which binds this window's Space and asks Core to read the source. */
export const libraryImportRuntime: LibraryImportRuntime = {
  pickSource: (kind) => invokePlainCommand(pickSource, kind),
  preview: (sourcePath) => invokeRendererQuery("library-import:preview", sourcePath),
  start: (input) => invokePlainCommand(start, input),
  list: () => invokeRendererQuery("library-import:list"),
  read: (importId) => invokeRendererQuery("library-import:read", importId),
  cancel: (importId) => invokePlainCommand(cancel, importId),
  retry: (importId) => invokePlainCommand(retry, importId),
};
