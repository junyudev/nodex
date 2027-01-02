import { antigravityAgent } from "../../../shared/agents/antigravity";
import { claudeAgent } from "../../../shared/agents/claude";
import { PROFILE_NATIVE_HISTORIES } from "../../../shared/agents/definition";
import { agentProfilesFor } from "../../../shared/agents/profiles";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { NativeSessionCatalogInput } from "../../../shared/native-session-catalog";
import { NativeAutomationImport } from "../../agent-backend/NativeAutomationImport";
import {
  NativeSessionCatalog,
  prepareNativeSessionImport,
} from "../../agent-backend/NativeSessionCatalog";
import { discoverProjects } from "../../agent-backend/project-discovery";
import {
  AgentRuntimeApplication,
  AgentRuntimeApplicationError,
} from "../../agent-runtime/AgentRuntimeApplication";
import { MainConfig } from "../../app/MainConfig";
import { probeGitRepository } from "../../platform/node/GitRepositoryProbe";
import { ApplicationSettings } from "../../settings/ApplicationSettings";
import { ElectronIpc, mapElectronIpcHandlers } from "../../platform/electron/ElectronIpc";
import { requireTrustedAppRendererSender } from "../../platform/electron/TrustedRendererSender";
import {
  folderPlacementPlaces,
  readFolderPlacements,
  resolveAndEnsureFolderProject,
} from "../../project-application/FolderPlacement";
import { ProjectWorkspace } from "../../project-application/ProjectWorkspace";
import { WindowRuntime } from "../../window-runtime/WindowRuntime";

/** The most identities one Runtime lookup accepts. */
const NATIVE_IMPORT_LOOKUP_SIZE = 100;
const identity = z.string().trim().min(1).max(512);
const cursor = z.string().min(1).max(8192).optional();
const CodexSource = { backendKind: z.literal("codex") };
const ProfileSource = { backendKind: z.enum(PROFILE_NATIVE_HISTORIES), instanceConfigId: identity };
const ListInput = z.discriminatedUnion("backendKind", [
  z.strictObject({ ...CodexSource, cursor }),
  z.strictObject({ ...ProfileSource, cursor }),
]);
const previewReference = z.string().trim().min(1).max(8192);
const ImportPreviewInput = z.union([
  z.strictObject({
    backendKind: z.undefined().optional(),
    instanceConfigId: identity.optional(),
    reference: previewReference,
  }),
  z.strictObject({ ...CodexSource, reference: previewReference }),
  z.strictObject({ ...ProfileSource, reference: previewReference }),
  z.strictObject({ backendKind: ProfileSource.backendKind, reference: previewReference }),
]);
const ImportFields = {
  requestId: z.uuid(),
  acceptedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  expectedHome: z.string().min(1).max(4096),
  cwd: z
    .string()
    .min(1)
    .max(4096)
    .refine((path) => path.trim().length > 0),
};
const FolderPath = ImportFields.cwd;
const FolderPaths = z.array(FolderPath).max(2000);
const nativeSessionId = z.uuid().transform((id) => id.toLowerCase());
const ImportInput = z.discriminatedUnion("backendKind", [
  z.strictObject({ ...ImportFields, ...CodexSource, nativeSessionId }),
  z.strictObject({ ...ImportFields, ...ProfileSource, nativeSessionId }),
]);

export class NativeSessionCatalogIpcError extends Schema.TaggedError<NativeSessionCatalogIpcError>()(
  "NativeSessionCatalogIpcError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}

export const live = Layer.effectDiscard(
  Effect.gen(function* () {
    const catalog = yield* NativeSessionCatalog;
    const automations = yield* NativeAutomationImport;
    const runtime = yield* AgentRuntimeApplication;
    const config = yield* MainConfig;
    const ipc = yield* ElectronIpc;
    const windows = yield* WindowRuntime;
    const settings = yield* ApplicationSettings;
    const projects = yield* ProjectWorkspace;
    const places = folderPlacementPlaces(config);
    const parse = <T>(operation: string, schema: z.ZodType<T>, input: unknown) =>
      Effect.try({
        try: () => schema.parse(input),
        catch: (cause) => new NativeSessionCatalogIpcError({ operation, cause }),
      });
    const authorize = (event: IpcMainInvokeEvent) =>
      Effect.try({
        try: () => {
          requireTrustedAppRendererSender(event, "Native conversations", config.rendererUrl);
          if (!windows.has(event.sender.id)) throw new Error("An active Nodex window is required.");
        },
        catch: (cause) => new NativeSessionCatalogIpcError({ operation: "authorize", cause }),
      });
    const { handlePlainCommand, handleQuery } = mapElectronIpcHandlers(
      ipc,
      (_channel, handler) =>
        (event, ...args) =>
          authorize(event).pipe(
            Effect.andThen(
              // Electron's erased callback failure is immediately translated to this adapter error.
              handler(event, ...args).pipe(
                Effect.mapError(
                  (cause) => new NativeSessionCatalogIpcError({ operation: "request", cause }),
                ),
              ),
            ),
          ),
    );
    const readCatalogPage = (input: NativeSessionCatalogInput) =>
      Effect.gen(function* () {
        const page = yield* catalog.list(input);
        const lookups = yield* Effect.forEach(
          Arr.chunksOf(
            page.entries.map((entry) => entry.nativeSessionId),
            NATIVE_IMPORT_LOOKUP_SIZE,
          ),
          (nativeThreadIds) =>
            runtime.findNativeImports({
              backendKind: input.backendKind,
              sourceHome: page.nativeHome,
              nativeThreadIds,
            }),
        );
        const imported = new Map(lookups.flat().map((copy) => [copy.nativeSessionId, copy]));
        return {
          ...page,
          entries: page.entries.map((entry) => ({
            ...entry,
            ...imported.get(entry.nativeSessionId),
          })),
        };
      });
    yield* handleQuery("native-sessions:list", (_, input) =>
      Effect.try({
        try: () => ListInput.parse(input),
        catch: (cause) => new NativeSessionCatalogIpcError({ operation: "list.input", cause }),
      }).pipe(Effect.flatMap(readCatalogPage)),
    );
    yield* handleQuery("native-automations:list", () => automations.catalog);
    yield* handlePlainCommand("native-automations:import", (_, input) =>
      parse(
        "automation.import.input",
        z.strictObject({
          sourceKey: z.uuid(),
          folders: z.array(FolderPath).min(1).max(128),
        }),
        input,
      ).pipe(Effect.flatMap(automations.importSelection)),
    );
    yield* handleQuery("native-sessions:discover-projects", () =>
      Effect.gen(function* () {
        const { agentProfiles } = yield* settings.snapshot();
        const now = yield* Clock.currentTimeMillis;
        const imported = yield* automations.catalog.pipe(
          Effect.orElseSucceed(() => ({ rows: [], cronConversationKeys: [] })),
        );
        const antigravity = agentProfilesFor(agentProfiles, antigravityAgent.driver).find(
          (instance) => instance.enabled,
        );
        return yield* discoverProjects({
          sources: [
            { backendKind: "codex" as const },
            ...agentProfilesFor(agentProfiles, claudeAgent.driver)
              .filter((instance) => instance.enabled)
              .map((instance) => ({
                backendKind: claudeAgent.capabilities.nativeHistory,
                instanceConfigId: instance.id,
              })),
            ...(antigravity
              ? [
                  {
                    backendKind: antigravityAgent.capabilities.nativeHistory,
                    instanceConfigId: antigravity.id,
                  },
                ]
              : []),
          ],
          places,
          now,
          cronConversationKeys: new Set(imported.cronConversationKeys),
          automations: imported.rows.filter(({ status }) => status.kind === "ready"),
          readPage: (source, cursor) =>
            readCatalogPage({ ...source, ...(cursor ? { cursor } : {}) }),
          probe: (cwd) => Effect.promise(() => probeGitRepository(cwd)),
        });
      }),
    );
    yield* handleQuery("native-sessions:preview-import", (_, input) =>
      Effect.gen(function* () {
        const parsed = yield* Effect.try({
          try: () => ImportPreviewInput.parse(input),
          catch: (cause) =>
            new NativeSessionCatalogIpcError({ operation: "import.preview.input", cause }),
        });
        const preview = yield* catalog.previewImport(parsed);
        const matches = yield* Effect.forEach(preview.matches, (match) =>
          Effect.gen(function* () {
            const copies = yield* runtime.findNativeImports({
              backendKind: match.backendKind,
              sourceHome: match.nativeHome,
              nativeThreadIds: [match.nativeSessionId],
            });
            return { ...match, ...copies[0] };
          }),
        );
        return { matches };
      }),
    );
    yield* handleQuery("native-sessions:preview-placement", (_, folders) =>
      parse("placement.preview.input", FolderPaths, folders).pipe(
        Effect.flatMap((paths) => readFolderPlacements(projects, places, paths)),
      ),
    );
    yield* handlePlainCommand("projects:ensure-folder", (_, folder) =>
      parse("placement.ensure.input", FolderPath, folder).pipe(
        Effect.flatMap((path) =>
          resolveAndEnsureFolderProject({ projects, places, folder: path, explicit: true }),
        ),
      ),
    );
    yield* handlePlainCommand("native-sessions:import", (_, input) =>
      Effect.gen(function* () {
        const parsed = yield* Effect.try({
          try: () => ImportInput.parse(input),
          catch: (cause) => new NativeSessionCatalogIpcError({ operation: "import.input", cause }),
        });
        return yield* runtime.submitNativeImport(
          parsed,
          prepareNativeSessionImport(catalog, parsed),
          resolveAndEnsureFolderProject({ projects, places, folder: parsed.cwd }).pipe(
            Effect.flatMap((placement) => {
              if (placement.kind === "missing")
                return Effect.fail(
                  new AgentRuntimeApplicationError({
                    operation: "import",
                    message: "This folder is no longer available. Refresh and choose another one.",
                    admissionRejected: true,
                  }),
                );
              return Effect.succeed(placement.kind === "project" ? placement.projectId : null);
            }),
          ),
        );
      }),
    );
  }),
);
