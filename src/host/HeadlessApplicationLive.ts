import { live as sessionFoldersLive } from "../main/agent-backend/SessionFolders";
import * as PhoneApplication from "./mobile/MobileApplication";
import { MobileRpc } from "./mobile/rpc";
import * as PhoneFiles from "../main/platform/node/PhoneFiles";
import * as MobilePushRelay from "../main/platform/node/MobilePushRelay";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { MainShutdown } from "../main/app/MainShutdown";
import { MainConfig } from "../main/app/MainConfig";
import { resolveCoreExecutable } from "../main/core-client/core-launcher";
import { hostSecretEncryption } from "../main/platform/node/HostSecretEncryption";
import { live as appComponents } from "../main/app-components/AppComponents";
import { AppComponentActivation } from "../main/app-components/AppComponentActivation";
import { claudeCodeActivator } from "../main/app-components/activation/claude-code";
import { codexActivator } from "../main/app-components/activation/codex";
import { documentToolsActivator } from "../main/app-components/activation/document-tools";
import { live as appComponentFetch } from "../main/platform/node/AppComponentFetch";
import { hostRepositories } from "../main/platform/node/HostRepositories";
import { HostWorkspace } from "./HostWorkspace";
import { AgentRuntimeApplication } from "../main/agent-runtime/AgentRuntimeApplication";
import { AgentRuntimeSessionActivity } from "../main/agent-runtime/AgentRuntimeSessionActivity";
import { AgentsMap } from "../main/agent-runtime/AgentsMap";
import { ChatSearch, live as chatSearch } from "../main/chat-search/ChatSearch";
import { live as backendRegistry } from "../main/agent-backend/AgentBackendRegistry";
import { live as imageFitting } from "../main/platform/node/ImageFitting";
import { CodexGitProbe, make as makeGitProbe } from "../main/codex-application/CodexGitProbe";
import { live as chatWorktrees } from "../main/codex-application/AgentChatWorktrees";
import {
  CodexRendererPresentationRegistry,
  make as makePresentationRegistry,
} from "../main/codex-application/CodexRendererPresentationRegistry";
import { CoreEventHub } from "../main/core-runtime/CoreEventHub";
import { CoreModules } from "../main/core-runtime/CoreModules";
import { live as temporaryAssets } from "../main/local-store/TemporaryAssets";
import { ApplicationSettings, make as makeSettings } from "../main/settings/ApplicationSettings";
import {
  HostShellEnvironment,
  inheritedHostShellEnvironment,
  live as loginShellEnvironment,
} from "../main/host-runtime/HostShellEnvironment";
import { live as appToolAuthority } from "../main/app-tools/NodexAppToolAuthority";
import { layer as scopedAgentCore } from "../main/platform/node/ScopedAgentCoreServer";
import { HostAgentPolicy, scrubHostAgentEnvironment, type AgentRunner } from "./HostAgentPolicy";
import * as Core from "./CoreLive";
import * as Providers from "./ProviderConfigurationLive";
import * as Workspace from "./WorkspaceRuntimeLive";
import * as WorkspaceDependencies from "./WorkspaceDependenciesLive";
import * as AgentRuntime from "./AgentRuntimeLive";
import * as Kernel from "./HostKernel";
import * as Presence from "./UserPresence";
import * as HostMarkdown from "./HostMarkdown";
import * as SessionSnoozes from "./SessionSnoozes";
import { headless as desktopTools } from "./HostDesktopTools";
import { headless as notificationPresentation } from "./NotificationIntents";
import { HostAppToolCatalog, HostToolExecutor } from "./HostToolExecutor";
import { make as makeAppTools, hostAppToolCatalog } from "./HostApplicationTools";
import { WorkApplication } from "./work-application/WorkApplication";
import { MemberMessages } from "./MemberMessages";
import { ChatAttachments } from "./ChatAttachments";
import { InboxApplication } from "./inbox-application/InboxApplication";
import {
  CodexUserInputAutoResolution,
  make as makeQuestionDeadlines,
} from "../main/codex-application/CodexUserInputAutoResolution";

export class HeadlessHost extends Context.Service<
  HeadlessHost,
  {
    readonly work: WorkApplication["Service"];
    readonly sessions: AgentRuntimeApplication["Service"];
    readonly messages: MemberMessages["Service"];
    readonly attachments: ChatAttachments["Service"];
    readonly inbox: InboxApplication["Service"];
    readonly activity: AgentRuntimeSessionActivity["Service"];
    readonly agentsMap: AgentsMap["Service"];
    readonly phone: MobileRpc["Service"];
    readonly settings: ApplicationSettings["Service"];
    readonly chats: ChatSearch["Service"];
  }
>()("nodex/host/HeadlessHost") {}

export class HeadlessHostError extends Schema.TaggedError<HeadlessHostError>()(
  "HeadlessHostError",
  {
    cause: Schema.Defect(),
  },
) {}

/**
 * A team Space's Host serves Members over an operator listener from a separate execution home,
 * with a scrubbed Agent environment and mapped repository clones. A personal Profile's background
 * Host keeps that Profile's own Agents working after Nodex quits: one home, the person's login
 * environment and local folders, as the Desktop runs them.
 */
export type HeadlessHostMode =
  | {
      readonly kind: "space";
      readonly listenerAddress: string;
      readonly agentRunner?: AgentRunner;
      readonly repositories: Readonly<Record<string, string>>;
    }
  | { readonly kind: "personal" };

/** One headless Host shares its producers and execution writer with the embedded desktop Host. */
export const live = (input: {
  readonly coreHome: string;
  readonly workerDirectory: string;
  readonly mode: HeadlessHostMode;
}): Layer.Layer<
  HeadlessHost,
  HeadlessHostError,
  MainConfig | MainShutdown | FileSystem.FileSystem
> => {
  const { mode } = input;
  const settings = Layer.effect(
    ApplicationSettings,
    Effect.gen(function* () {
      const config = yield* MainConfig;
      // Personal secrets are sealed by the Desktop's system keychain access, which a process
      // without Electron cannot open: those Agents stay unavailable until Nodex opens again.
      const secretEncryption =
        mode.kind === "space"
          ? yield* Effect.tryPromise(() =>
              hostSecretEncryption(
                input.coreHome,
                resolveCoreExecutable({
                  environment: config.environment,
                  isPackaged: config.isPackaged,
                  appResourcesPath: config.resourcesPath,
                  repositoryRoot: config.projectRootPath,
                }),
              ),
            )
          : undefined;
      return yield* makeSettings({
        hostHomeDirectory: config.homeDirectory,
        environment: config.environment,
        // A personal background Host reads the Profile's settings as its Desktop does.
        ...(mode.kind === "personal" ? { isPackaged: config.isPackaged } : {}),
        settingsPath: config.profileSettingsPath,
        ...(secretEncryption ? { secretEncryption } : {}),
      });
    }),
  );
  const shell = Layer.unwrap(
    Effect.gen(function* () {
      const config = yield* MainConfig;
      return mode.kind === "space"
        ? Layer.succeed(
            HostShellEnvironment,
            inheritedHostShellEnvironment(
              scrubHostAgentEnvironment(config.environment, input.coreHome),
            ),
          )
        : loginShellEnvironment({
            baseEnvironment: config.environment,
            platform: config.platform as NodeJS.Platform,
          });
    }),
  );
  const git = Layer.effect(
    CodexGitProbe,
    Effect.gen(function* () {
      const config = yield* MainConfig;
      return makeGitProbe({
        environment:
          mode.kind === "space"
            ? scrubHostAgentEnvironment(config.environment, input.coreHome)
            : config.environment,
      });
    }),
  );
  // Personal Projects resolve their own local folders through the default workspace.
  const spacePolicy =
    mode.kind === "space"
      ? Layer.merge(
          Layer.effect(
            HostWorkspace,
            Effect.gen(function* () {
              const config = yield* MainConfig;
              return yield* Effect.tryPromise(() =>
                hostRepositories({
                  coreHome: input.coreHome,
                  executionHome: config.nodexHome,
                  repositories: mode.repositories,
                  environment: config.environment,
                }),
              );
            }),
          ),
          Layer.succeed(HostAgentPolicy, {
            coreHome: input.coreHome,
            agentRunner: mode.agentRunner,
          }),
        )
      : Layer.empty;
  const platform = Layer.mergeAll(
    HostMarkdown.live,
    spacePolicy,
    settings,
    shell,
    git,
    temporaryAssets,
    chatWorktrees,
    appToolAuthority,
    desktopTools,
    imageFitting,
    notificationPresentation,
    Layer.effect(CodexUserInputAutoResolution, makeQuestionDeadlines).pipe(
      Layer.provideMerge(Layer.effect(CodexRendererPresentationRegistry, makePresentationRegistry)),
    ),
    Layer.succeed(HostAppToolCatalog, hostAppToolCatalog),
    scopedAgentCore(input.coreHome),
  );
  const core = Layer.merge(
    Core.live(input.coreHome, mode.kind === "space" ? mode.listenerAddress : null),
    Providers.live,
  ).pipe(
    Layer.provideMerge(platform),
    Layer.tap((context) =>
      Effect.gen(function* () {
        if (mode.kind !== "space") return;
        const modules = Context.get(context, CoreModules);
        const paths = Context.get(context, HostWorkspace);
        let after: string | null = null;
        do {
          const read: import("../main/core-client/types").ProjectWorkspaceReadSnapshot =
            yield* modules.workspace.read(
              { kind: "project_window", include_archived: false, window: { first: 100, after } },
              undefined,
              null,
            );
          if (read.value.kind !== "project_window")
            return yield* Effect.fail(new Error("Host Project admission is unavailable"));
          yield* Effect.forEach(
            read.value.projects.items,
            (project) => paths.resolve(project.sources),
            { concurrency: 4, discard: true },
          );
          after = read.value.projects.next_cursor ?? null;
        } while (after);
      }),
    ),
  );
  const activation = Layer.effect(
    AppComponentActivation,
    Effect.gen(function* () {
      const claudeCode = yield* claudeCodeActivator;
      const documentTools = yield* documentToolsActivator;
      const desktop = {
        activate: Effect.succeed({
          status: "rejected",
          message: "Desktop Tools require the desktop app.",
        } as const),
        isActive: Effect.succeed(false),
      };
      const activators = {
        "claude-code": claudeCode,
        codex: yield* codexActivator,
        "document-tools": documentTools,
        "desktop-tools": desktop,
      };
      return AppComponentActivation.of({
        activate: (id) => activators[id].activate,
        isActive: (id) => activators[id].isActive,
      });
    }),
  );
  const components = appComponents.pipe(
    Layer.provide(Layer.merge(activation, appComponentFetch)),
    Layer.provideMerge(core),
  );
  const workspace = Workspace.live({ workerDirectory: input.workerDirectory }).pipe(
    Layer.provideMerge(WorkspaceDependencies.live.pipe(Layer.provideMerge(components))),
  );
  const presence = Presence.headless.pipe(
    Layer.provideMerge(sessionFoldersLive.pipe(Layer.provideMerge(workspace))),
  );
  const runtime = AgentRuntime.runtime.pipe(Layer.provideMerge(presence));
  // Members search the chats they may read here, as a desktop searches its own.
  const chats = chatSearch({ workerPath: `${input.workerDirectory}/chat-search-worker.js` }).pipe(
    Layer.provideMerge(runtime),
  );
  const work = Kernel.workApplication.pipe(Layer.provideMerge(chats));
  const applications = Kernel.applications.pipe(
    Layer.provideMerge(backendRegistry.pipe(Layer.provideMerge(work))),
  );
  const tools = AgentRuntime.hostTools.pipe(
    Layer.provide(
      Layer.effect(HostToolExecutor, makeAppTools.pipe(Effect.map((execute) => ({ execute })))),
    ),
    Layer.provideMerge(applications),
  );
  // A desktop delivers its own Member's reminders; this host delivers every Member's.
  const kernel = SessionSnoozes.hostedLive.pipe(
    Layer.provideMerge(Kernel.live.pipe(Layer.provideMerge(tools))),
  );
  const phone = PhoneApplication.live.pipe(
    Layer.provide(Layer.merge(PhoneFiles.live, MobilePushRelay.live)),
    Layer.provideMerge(kernel),
  );
  return Layer.effect(
    HeadlessHost,
    Effect.gen(function* () {
      const kernel = yield* Kernel.HostKernel;
      const events = yield* CoreEventHub;
      yield* SubscriptionRef.changes(events.connection).pipe(
        Stream.filter((state) => state.kind === "ready"),
        Stream.take(1),
        Stream.runDrain,
        Effect.timeout("30 seconds"),
      );
      yield* kernel.synchronize;
      yield* kernel.activate;
      return {
        work: yield* WorkApplication,
        sessions: yield* AgentRuntimeApplication,
        messages: yield* MemberMessages,
        attachments: yield* ChatAttachments,
        inbox: yield* InboxApplication,
        activity: yield* AgentRuntimeSessionActivity,
        agentsMap: yield* AgentsMap,
        phone: yield* MobileRpc,
        settings: yield* ApplicationSettings,
        chats: yield* ChatSearch,
      };
    }),
  ).pipe(
    Layer.provide(phone),
    Layer.catch((cause) => Layer.effect(HeadlessHost, new HeadlessHostError({ cause }))),
  );
};
