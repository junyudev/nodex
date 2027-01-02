import type { WorkbenchModRailNavigation } from "@/lib/workbench-mod-rail";
import type { PluginAppDestination } from "../../../shared/agent-plugins/app-binding";
import type { ModCommandInvocation, ModCommandResult } from "../../../shared/agent-plugins/ipc";
import { resourceLocationProjectId } from "../../../shared/resource-locations";
import { useResourceLocation } from "@/lib/resource-location-queries";
import { resolveModLocalization } from "../../../shared/mods/localize";
import { useOpenModNewChat } from "@/lib/mod-new-chat";
import { runPluginModCommand, useModCommands } from "@/lib/plugin-app-adapter";
import { useLibraryImportLauncher } from "@/features/library-import/library-import-launcher";
import { getIntl, useIntl } from "@/lib/i18n";
import { displaySkillDirectory, inventorySkills } from "@/features/skills/skill-presentation";
import {
  systemPromptReceives,
  systemPromptSummary,
} from "@/features/instructions/system-prompt-presentation";
import { useAgentInstructions, useSystemPrompts } from "@/features/instructions/use-agent-guidance";
import { useSystemPromptOptions } from "@/lib/system-prompt-options";
import { systemPromptTitle } from "../../../shared/system-prompts";
import { fileName, useInstructionFiles } from "@/features/instructions/instruction-files";
import {
  instructionTitle,
  instructionSummary,
} from "@/features/instructions/instruction-presentation";
import type { CustomizeContext } from "@/features/plugins/customize-navigation";
import { useAgentRuntimeProviders } from "@/lib/use-agent-runtime-providers";
import { useSkillInventory } from "@/features/skills/skill-inventory";
import { isRemoteSpace } from "@/lib/renderer-space";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useFirstRunEntry } from "@/features/first-run/first-run-state";
import { useOpenContentSearch } from "@/features/content-search/content-search-context";
import { useFileReferenceRouter } from "@/lib/file-reference-router";
import { toast } from "@/components/ui/toast";
import {
  useSelectedConversationSkillsReloadControl,
  useSelectedWorkspaceSearchContext,
} from "@/lib/workbench-ui-scopes";
import {
  useEffect,
  useEffectEvent,
  useRef,
  type ComponentProps,
  type Dispatch,
  type SetStateAction,
} from "react";
import { flushSync } from "react-dom";
import { listenForAppShortcuts, matchesKeyboardActionCommand } from "@/lib/keyboard-action-runtime";
import { resolveCodexRendererCommandPlatform } from "@/lib/codex-window-runtime";
import { copySessionConversationMarkdown } from "@/lib/session-conversation-markdown";
import type { useWorkbenchPanelCommandRouter } from "@/lib/use-workbench-panel-command-router";
import type { useWorkbenchPanelOpeners } from "@/lib/use-workbench-panel-openers";
import type { useWorkbenchSessionCommands } from "@/lib/use-workbench-session-commands";
import type { WorkbenchSessionRenderProjection } from "@/lib/workbench-session-presentation";
import type { Project } from "@/lib/types";
import type { RecentPageSession } from "@/lib/use-workbench-profile-preferences";
import type { WorkbenchNavigationDirection } from "../../../shared/window-navigation";
import {
  CAPTURE_TO_INBOX_COMMAND_ID,
  TOGGLE_BOTTOM_PANEL_COMMAND_ID,
  TOGGLE_FULL_VIEW_COMMAND_ID,
  TOGGLE_SIDE_PANEL_COMMAND_ID,
  type WorkbenchCommandInvocation,
} from "../../../shared/workbench-commands";
import {
  createCommandKeymapState,
  type CommandKeymapState,
} from "../../../shared/command-keybindings";
import type { CommandMenuMode } from "@/lib/command-palette";
import {
  modCommandPaletteId,
  type CommandPaletteShellCommandContext,
  type CommandPaletteShellCommandHandlers,
} from "@/lib/command-palette-commands";
import { useOpenCustomSnooze, type SnoozePlace } from "@/components/shared/snooze-menu";
import { useSnoozeOptions } from "@/lib/snooze-options";
import type { SnoozeCommand } from "@/lib/snooze-palette-commands";
import type { useWorkbenchSidebarController } from "./use-workbench-sidebar-controller";
import { CommandPalette, type CustomizePaletteResult } from "./command-palette";
import {
  hasSessionConversation,
  resolveSessionExecution,
  resolveSessionMarkdownExport,
} from "@/lib/session-execution";

import type { SettingsSectionId } from "./workbench-settings-sections";
import { useWorkspaceFileActiveLineBlame } from "@/features/workspace-files/workspace-file-preferences";
import { useSpaceSwitchCommands } from "@/features/spaces/space-switching";

type ProjectSession = WorkbenchSessionRenderProjection;
type SessionCommands = Pick<
  ReturnType<typeof useWorkbenchSessionCommands>,
  "openProjectSessionById" | "startNewChatInProject" | "chooseNewChatProject"
>;
type PanelCommands = Pick<
  ReturnType<typeof useWorkbenchPanelCommandRouter>,
  "dispatchPanelAction" | "resolveActivePanelCapabilities"
>;
type PanelOpeners = Pick<
  ReturnType<typeof useWorkbenchPanelOpeners>,
  "openPageTab" | "openWorkspaceFileTab"
>;
type SidebarCommands = Pick<
  ReturnType<typeof useWorkbenchSidebarController>,
  | "archiveSession"
  | "openRenameSessionDialog"
  | "setSessionSnooze"
  | "toggleSessionSettled"
  | "toggleSessionPin"
  | "toggleSessionUnread"
>;

interface WorkbenchCommandPaletteHostProps {
  readonly open: boolean;
  readonly openRequest: {
    readonly tick: number;
    readonly mode: CommandMenuMode;
    readonly initialQuery: string | undefined;
  };
  readonly projects: readonly Project[];
  readonly openProjectFolder: () => Promise<void>;
  readonly activeProjectId: string | null;
  readonly projectTasks: boolean;
  readonly canOpenProjectView: boolean;
  readonly customizeContext: CustomizeContext;
  readonly activeSession: ProjectSession | null;
  readonly modContext: Omit<ModCommandInvocation, "pluginId" | "commandId">;
  readonly modRail: WorkbenchModRailNavigation;
  readonly openModView: (binding: PluginAppDestination) => Promise<void> | void;
  readonly recentPageSessions: readonly RecentPageSession[];
  readonly canNavigateBack: boolean;
  readonly canNavigateForward: boolean;
  readonly canOpenSessionInNewWindow: boolean;
  readonly commandKeymapState?: CommandKeymapState | null;
  readonly sessionCommands: SessionCommands;
  readonly panelCommands: PanelCommands;
  readonly panelOpeners: PanelOpeners;
  readonly openLibraryPage: (
    pageId: string,
    titleSnapshot?: string,
    reveal?: import("@/lib/page-search-reveal").PageSearchReveal,
  ) => void;
  readonly sidebarCommands: SidebarCommands;
  readonly setOpen: Dispatch<SetStateAction<boolean>>;
  readonly executeNavigation: (direction: WorkbenchNavigationDirection) => void;
  readonly executeWorkbenchCommand: (invocation: WorkbenchCommandInvocation) => void;
  readonly toggleSidebar: () => void;
  readonly openAutomations: () => void;
  readonly openInbox: () => void;
  readonly openAgentsTab: (() => void) | null;
  /** Creates a Page where the current place's work lives, or null where there is none. */
  readonly newPage: (() => void) | null;
  readonly openLibraryFiles: () => void;
  readonly openProcessManager: () => void;
  readonly openSettings: () => void;
  readonly openSettingsSection?: (section: SettingsSectionId, anchor?: string) => void;
  readonly openKeyboardShortcuts: () => void;
  readonly onOpenSessionInNewWindow?: (session: ProjectSession) => Promise<void>;
  /** Where New chat starts: where the person is when Home shows it, else the scope's first place. */
  readonly newChatProjectId: string | null;
  readonly homeScopeNarrowed: boolean;
  readonly canReturnToHomeScope: boolean;
  readonly chooseHomeScope: () => void;
  readonly toggleHomeScope: () => void;
}

/** The custom snooze goes on where the palette stood, below its top edge. */
function commandPalettePlace(): SnoozePlace {
  const palette = document.querySelector("[data-command-palette-surface]");
  return {
    x: window.innerWidth / 2,
    y: palette?.getBoundingClientRect().top ?? window.innerHeight / 4,
    align: "center",
  };
}

export function WorkbenchCommandPaletteHost({
  open,
  openRequest,
  projects,
  openProjectFolder,
  activeProjectId,
  projectTasks,
  canOpenProjectView,
  customizeContext,
  activeSession,
  modContext,
  modRail,
  openModView,
  recentPageSessions,
  canNavigateBack,
  canNavigateForward,
  canOpenSessionInNewWindow,
  commandKeymapState,
  sessionCommands,
  panelCommands,
  panelOpeners,
  openLibraryPage,
  sidebarCommands,
  setOpen,
  executeNavigation,
  executeWorkbenchCommand,
  toggleSidebar,
  openAutomations,
  openInbox,
  openAgentsTab,
  newPage,
  openLibraryFiles,
  openProcessManager,
  openSettings,
  openSettingsSection,
  openKeyboardShortcuts,
  onOpenSessionInNewWindow,
  newChatProjectId,
  homeScopeNarrowed,
  canReturnToHomeScope,
  chooseHomeScope,
  toggleHomeScope,
}: WorkbenchCommandPaletteHostProps) {
  const { data: pageLocation, loading: findingPage } = useResourceLocation(
    open && modContext.pageId && !isRemoteSpace()
      ? { kind: "page", pageId: modContext.pageId }
      : null,
  );
  const projectId =
    pageLocation?.status === "available"
      ? resourceLocationProjectId(pageLocation.segments)
      : modContext.projectId;
  const modCommands = useModCommands(projectId, open && !findingPage);
  const openModNewChat = useOpenModNewChat();
  const openModDestination = async ({ view, newChat }: ModCommandResult) => {
    if (view) await openModView(view);
    if (newChat) await openModNewChat?.(projectId, newChat);
  };
  const executeMod = async (id: string) => {
    const command = modCommands.find((entry) => modCommandPaletteId(entry) === id);
    if (!command) return;
    const commandModName = () =>
      resolveModLocalization(
        command.localizations,
        getIntl().locale,
        (entry) => entry.displayName,
      ) ?? command.pluginName;
    try {
      const result = await runPluginModCommand({
        ...modContext,
        projectId,
        pluginId: command.pluginId,
        commandId: command.id,
      });
      if (!result.ok) {
        toast.danger(commandModName(), { description: result.error.message });
        return;
      }
      if (result.value.text.trim()) toast.info(result.value.text);
      await openModDestination(result.value);
    } catch {
      toast.danger(commandModName(), {
        description: getIntl().formatMessage({
          id: "workbench.workbenchCommandPaletteHost.modCommandFailed",
          defaultMessage: "Could not complete the command.",
        }),
      });
    }
  };
  const workspaceSearchContext = useSelectedWorkspaceSearchContext();
  const fileRouter = useFileReferenceRouter();
  const skillsReloadControl = useSelectedConversationSkillsReloadControl();
  const { runSetupAgain } = useFirstRunEntry();
  const openContentSearch = useOpenContentSearch();
  const spaceCommands = useSpaceSwitchCommands();
  const openingFolder = useRef(false);
  const openFolder = async () => {
    if (openingFolder.current) return;
    openingFolder.current = true;
    await runWithCleanup(
      async () => {
        await openProjectFolder();
      },
      {
        onError: (cause) => {
          toast.danger(
            cause instanceof Error
              ? cause.message
              : getIntl().formatMessage({
                  id: "workbench.workbenchCommandPaletteHost.openFolderFailed",
                  defaultMessage: "Couldn’t open folder",
                }),
          );
        },
        cleanup: () => {
          openingFolder.current = false;
        },
      },
    );
  };
  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    const keymap =
      commandKeymapState ?? createCommandKeymapState({}, resolveCodexRendererCommandPlatform());
    if (!matchesKeyboardActionCommand(event, keymap, "openFolder")) return;
    event.preventDefault();
    flushSync(() => setOpen(false));
    void openFolder();
  });
  useEffect(
    () =>
      listenForAppShortcuts(resolveCodexRendererCommandPlatform(), (event) =>
        handleShortcut(event),
      ),
    [],
  );
  const libraryImport = useLibraryImportLauncher();
  const snoozeOptions = useSnoozeOptions();
  const openCustomSnooze = useOpenCustomSnooze();
  const panelCapabilities = panelCommands.resolveActivePanelCapabilities("right");
  const activeLineBlame = useWorkspaceFileActiveLineBlame();
  const commandContext: Omit<CommandPaletteShellCommandContext, "isMac" | "now"> = {
    projectTasks,
    canReloadSkills: skillsReloadControl !== null,
    canSearchFiles: true,
    canSearchText: true,
    canGoBack: canNavigateBack,
    canGoForward: canNavigateForward,
    canStartNewChat: true,
    canStartNewChatInProject: Boolean(activeProjectId),
    canCreatePage: newPage !== null,
    canImportNotes: libraryImport !== null,
    hasActiveSession: Boolean(activeSession),
    activeSessionPinned: activeSession?.pinned ?? false,
    activeSessionCanManage: activeSession?.canManage ?? true,
    activeSessionUnread: activeSession?.unread ?? false,
    activeSessionSettled: activeSession?.settledAt != null,
    activeSessionSnoozed: activeSession?.snooze != null,
    snoozeOptions,
    hasAttachedThread: hasSessionConversation(activeSession),
    canExportConversationMarkdown: activeSession
      ? resolveSessionMarkdownExport(resolveSessionExecution(activeSession)) !== null
      : false,
    panelActionAvailability: {
      ...(Object.fromEntries(
        Object.entries(panelCapabilities.actions).map(([kind, capability]) => [
          kind,
          capability.available,
        ]),
      ) as CommandPaletteShellCommandContext["panelActionAvailability"]),
      db_view: canOpenProjectView,
      agents: openAgentsTab !== null,
    },
    canOpenSessionInNewWindow,
    commandKeymapState,
    gitBlameEnabled: activeLineBlame.enabled,
    homeScopeNarrowed,
    canReturnToHomeScope,
  };
  const snoozeThread = (command: SnoozeCommand) => {
    if (!activeSession) return;
    if (command.kind === "custom")
      void openCustomSnooze({
        place: commandPalettePlace(),
        onChoose: (until) => void sidebarCommands.setSessionSnooze(activeSession, { until }),
      });
    else void sidebarCommands.setSessionSnooze(activeSession, { until: command.until });
  };

  const commandHandlers: CommandPaletteShellCommandHandlers = {
    openFolder: () => {
      void openFolder();
    },
    navigateBack: () => {
      void executeNavigation("back");
    },
    navigateForward: () => {
      void executeNavigation("forward");
    },
    newThread: () => {
      void sessionCommands.startNewChatInProject(newChatProjectId);
    },
    chooseNewChatProject: () => {
      void sessionCommands.chooseNewChatProject(newChatProjectId);
    },
    newThreadInProject: () => {
      void sessionCommands.startNewChatInProject(newChatProjectId);
    },
    chooseHomeScope,
    toggleHomeScope,
    captureToInbox: () => {
      executeWorkbenchCommand({
        commandId: CAPTURE_TO_INBOX_COMMAND_ID,
        source: "command_palette",
      });
    },
    newPage: () => newPage?.(),
    renameThread: () => {
      if (!activeSession) return;
      sidebarCommands.openRenameSessionDialog(activeSession);
    },
    archiveThread: () => {
      if (!activeSession) return;
      void sidebarCommands.archiveSession(activeSession);
    },
    copyConversationMarkdown: () => {
      if (!activeSession) return;
      void copySessionConversationMarkdown(activeSession, activeSession.displayTitle);
    },
    toggleThreadPin: () => {
      if (!activeSession) return;
      void sidebarCommands.toggleSessionPin(activeSession);
    },
    toggleThreadUnread: () => {
      if (!activeSession) return;
      void sidebarCommands.toggleSessionUnread(activeSession);
    },
    settleThread: () => {
      if (!activeSession) return;
      void sidebarCommands.toggleSessionSettled(activeSession);
    },
    wakeThread: () => {
      if (!activeSession) return;
      void sidebarCommands.setSessionSnooze(activeSession, null);
    },
    openThreadInNewWindow: () => {
      if (!activeSession) return;
      void onOpenSessionInNewWindow?.(activeSession);
    },
    toggleSidebar,
    toggleSidePanel: () => {
      executeWorkbenchCommand({
        commandId: TOGGLE_SIDE_PANEL_COMMAND_ID,
        source: "command_palette",
      });
    },
    toggleBottomPanel: () => {
      executeWorkbenchCommand({
        commandId: TOGGLE_BOTTOM_PANEL_COMMAND_ID,
        source: "command_palette",
      });
    },
    toggleFullView: () => {
      executeWorkbenchCommand({
        commandId: TOGGLE_FULL_VIEW_COMMAND_ID,
        source: "command_palette",
      });
    },
    toggleGitBlame: activeLineBlame.toggle,
    toggleFileTreePanel: () => {
      void panelCommands.dispatchPanelAction("files", { panelId: "right" });
    },
    openBrowserTab: () => {
      void panelCommands.dispatchPanelAction("browser", { panelId: "right" });
    },
    openAgentsTab: () => openAgentsTab?.(),
    openReviewTab: () => {
      void panelCommands.dispatchPanelAction("review", { panelId: "right" });
    },
    toggleTerminal: () => {
      void panelCommands.dispatchPanelAction("terminal", {
        panelId: "bottom",
        terminalBehavior: "focus_or_create",
      });
    },
    openDbViewTab: () => {
      void panelCommands.dispatchPanelAction("db_view", { panelId: "right" });
    },
    openSideChat: () => {
      void panelCommands.dispatchPanelAction("side_chat", { panelId: "right" });
    },
    findInThread: () => {
      setOpen(false);
      openContentSearch();
    },
    forceReloadSkills: () => {
      if (!skillsReloadControl) return;
      void skillsReloadControl.reload().catch((error: unknown) => {
        toast.danger(
          error instanceof Error
            ? error.message
            : getIntl().formatMessage({
                id: "workbench.workbenchCommandPaletteHost.reloadSkillsFailed",
                defaultMessage: "Could not reload skills",
              }),
        );
      });
    },
    manageTasks: openAutomations,
    openInbox,
    openLibraryFiles,
    importNotes: () => libraryImport?.open({ kind: "choose" }),
    openProcessManager,
    settings: openSettings,
    showKeyboardShortcuts: openKeyboardShortcuts,
    runSetupAgain: () => void runSetupAgain(),
  };

  const Palette = isRemoteSpace() ? CommandPalette : LocalCommandPalette;
  return (
    <Palette
      customizeContext={customizeContext}
      open={open}
      modRail={modRail}
      modCommands={modCommands}
      onExecuteMod={(id) => void executeMod(id)}
      openTriggerTick={openRequest.tick}
      initialMode={openRequest.mode}
      initialQuery={openRequest.initialQuery}
      projects={projects}
      activeProjectId={activeProjectId}
      recentPageSessions={recentPageSessions}
      fileSearchScope={workspaceSearchContext}
      onOpenFile={(file, hostId) => {
        void fileRouter
          .open(
            { path: file.fsPath },
            {
              hostId,
              title: file.label,
              kind: file.kind,
              workspaceRoot: file.root,
              mode: "preview",
            },
          )
          .then((opened) => {
            if (!opened)
              toast.danger(
                getIntl().formatMessage({
                  id: "workbench.workbenchCommandPaletteHost.openFileFailed",
                  defaultMessage: "Couldn’t open file",
                }),
              );
          })
          .catch((cause: unknown) =>
            toast.danger(
              cause instanceof Error
                ? cause.message
                : getIntl().formatMessage({
                    id: "workbench.workbenchCommandPaletteHost.openFileFailed",
                    defaultMessage: "Couldn’t open file",
                  }),
            ),
          );
      }}
      onOpenTextMatch={(match, hostId) => {
        void fileRouter
          .open(
            { path: match.path, line: match.line, column: match.column },
            {
              hostId,
              workspaceRoot: match.root,
              mode: "preview",
            },
          )
          .then((opened) => {
            if (!opened)
              toast.danger(
                getIntl().formatMessage({
                  id: "workbench.workbenchCommandPaletteHost.openFileFailed",
                  defaultMessage: "Couldn’t open file",
                }),
              );
          })
          .catch((cause: unknown) =>
            toast.danger(
              cause instanceof Error
                ? cause.message
                : getIntl().formatMessage({
                    id: "workbench.workbenchCommandPaletteHost.openFileFailed",
                    defaultMessage: "Couldn’t open file",
                  }),
            ),
          );
      }}
      onOpenSettingsSection={openSettingsSection}
      commandContext={commandContext}
      commandHandlers={commandHandlers}
      onSnooze={snoozeThread}
      spaceCommands={spaceCommands}
      onOpenChange={setOpen}
      onOpenPage={(projectId, pageId, titleSnapshot, reveal) => {
        if (projectId === null) {
          openLibraryPage(pageId, titleSnapshot, reveal);
          return;
        }
        if (reveal) void panelOpeners.openPageTab(projectId, pageId, titleSnapshot, { reveal });
        else void panelOpeners.openPageTab(projectId, pageId, titleSnapshot);
      }}
      onOpenChat={(sessionId, reveal) => {
        void Promise.resolve(sessionCommands.openProjectSessionById(sessionId, reveal)).catch(
          (cause: unknown) => {
            toast.danger(
              cause instanceof Error
                ? cause.message
                : getIntl().formatMessage({
                    id: "workbench.workbenchCommandPaletteHost.openChatFailed",
                    defaultMessage: "Couldn’t open chat",
                  }),
            );
          },
        );
      }}
    />
  );
}

/** Only the desktop palette subscribes to its Customize inventories and Profile instructions. */
function LocalCommandPalette({
  customizeContext,
  ...props
}: ComponentProps<typeof CommandPalette> & { readonly customizeContext: CustomizeContext }) {
  const intl = useIntl();
  const providers = useAgentRuntimeProviders().data ?? [];
  const instructions = useAgentInstructions();
  const systemPrompts = useSystemPrompts();
  const { options: promptOptions } = useSystemPromptOptions(customizeContext.projectId, props.open);
  const localHost = customizeContext.hostId === "local";
  const skills = useSkillInventory(customizeContext, props.open && localHost);
  const files = useInstructionFiles(customizeContext, props.open && localHost);
  const customizeResults: CustomizePaletteResult[] = props.open
    ? [
        ...(instructions.ready
          ? instructions.items.map((instruction): CustomizePaletteResult => ({
              item: { kind: "instruction", instructionId: instruction.id },
              title: instructionTitle(instruction, providers, intl),
              description: instructionSummary(instruction, intl),
            }))
          : []),
        ...systemPrompts.items.map((prompt): CustomizePaletteResult => ({
          item: { kind: "system_prompt", systemPromptId: prompt.id },
          title: systemPromptTitle(prompt, intl),
          description: systemPromptSummary(prompt, intl),
        })),
        ...promptOptions
          .filter(({ prompt }) => prompt.mod)
          .map(({ id, prompt, from }): CustomizePaletteResult => ({
            item: { kind: "system_prompt", systemPromptId: id },
            title: prompt.name,
            subtitle: prompt.mod?.name,
            description: systemPromptReceives(prompt, intl),
            iconUrl: from?.logoUrl ?? undefined,
          })),
        ...(localHost && files.data?.status === "ok"
          ? files.data.value.files.map((file): CustomizePaletteResult => ({
              item: { kind: "instruction_file", fileId: file.id, path: file.path },
              title: fileName(file),
              subtitle: file.displayPath,
            }))
          : []),
        ...(localHost && skills.data?.status === "ok"
          ? inventorySkills(skills.data.value).map((skill): CustomizePaletteResult => ({
              item: { kind: "skill", skillId: skill.id, manifestPath: skill.manifestPath },
              title: skill.name,
              subtitle: displaySkillDirectory(skill.directory),
              description: skill.description,
            }))
          : []),
      ]
    : [];
  return <CommandPalette {...props} customizeResults={customizeResults} />;
}
