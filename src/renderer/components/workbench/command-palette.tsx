import type { WorkbenchModRailNavigation } from "@/lib/workbench-mod-rail";
import type { ModCommandEntry } from "../../../shared/agent-plugins/ipc";
import { useOfferedAppComponentIds } from "@/features/app-components/use-app-components";
import { settingsSearchIndex } from "./workbench-settings-search-catalog";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { createCommandKeymapState } from "../../../shared/command-keybindings";
import { customizeItemKey, type CustomizeItem } from "@/features/plugins/customize-navigation";
import { CustomizeItemOpenerContext } from "./customize-item-opener-context";
import type { FileSearchScope, FileSearchMatch } from "../../../shared/file-search";
import {
  lazy,
  type ComponentProps,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  NodexDialog as Dialog,
  NodexDialogContent as DialogContent,
  NodexDialogTitle as DialogTitle,
} from "@/components/ui/dialog";
import { flushSync } from "react-dom";
import {
  captureCommandPaletteFocus,
  readCommandPaletteSelectionQuery,
  type CommandPaletteFocusSnapshot,
} from "@/lib/command-palette-focus";
import type { WorkspaceTextSearchMatch } from "../../../shared/workspace-text-search";
import {
  type CommandMenuMode,
  type CommandPaletteCommand,
  type CommandPalettePage,
  type CommandPaletteChat,
  type CommandPaletteFile,
  type CommandPaletteText,
} from "@/lib/command-palette";
import {
  buildCommandPaletteCommands,
  buildModPaletteCommands,
  executeCommandPaletteShellCommand,
  isCommandPaletteShellCommandId,
  type CommandPaletteShellCommandContext,
  type CommandPaletteShellCommandHandlers,
} from "@/lib/command-palette-commands";
import { EXTERNAL_CHATS_OFFER_ID } from "@/lib/command-palette-sections";
import { appScope, useScopeHandle } from "@/lib/maitai";
import { openModal } from "@/lib/modal-registry";
import { configureInteractivePageSearch } from "@/lib/interactive-page-search";
import type { SpaceSwitchCommands } from "@/features/spaces/space-switching";
import { readSnoozeCommand, type SnoozeCommand } from "@/lib/snooze-palette-commands";
import type { Project } from "@/lib/types";
import type { RecentPageSession } from "@/lib/use-workbench-profile-preferences";
import { useCommandPaletteTheme } from "./command-palette-theme";
import { CommandPaletteSurface, type CommandPaletteSurfaceHandle } from "./command-palette-surface";

import {
  resolveSettingsCommandTarget,
  resolveVisibleSettingsSections,
  settingsCommandId,
  type SettingsSectionId,
} from "./workbench-settings-sections";

const ExternalHistoryAccessDialog = lazy(async () => ({
  default: (await import("@/features/external-history/external-history-access"))
    .ExternalHistoryAccessDialog,
}));

export interface CustomizePaletteResult {
  readonly item: Extract<
    CustomizeItem,
    { kind: "skill" | "instruction" | "system_prompt" | "instruction_file" }
  >;
  readonly title: string;
  readonly subtitle?: string;
  readonly description?: string;
  readonly iconUrl?: string;
}

interface CommandPaletteProps {
  customizeResults?: readonly CustomizePaletteResult[];
  fileSearchScope?: FileSearchScope | null;
  onOpenFile?: (file: FileSearchMatch, hostId: string) => void;
  onOpenTextMatch?: (match: WorkspaceTextSearchMatch, hostId: string) => void;
  priorityFolders?: readonly string[];
  onOpenSettingsSection?: (section: SettingsSectionId, anchor?: string) => void;
  open: boolean;
  openTriggerTick: number;
  initialMode?: CommandMenuMode;
  initialQuery?: string;
  projects: readonly Project[];
  activeProjectId: string | null;
  recentPageSessions: readonly RecentPageSession[];
  commandContext: Omit<CommandPaletteShellCommandContext, "isMac" | "now">;
  commandHandlers: CommandPaletteShellCommandHandlers;
  modRail?: WorkbenchModRailNavigation;
  modCommands?: readonly ModCommandEntry[];
  onExecuteMod?: (commandId: string) => void;
  /** Runs a chosen snooze on the chat on screen. */
  onSnooze: (command: SnoozeCommand) => void;
  /** Opens each Space other than this window's. */
  spaceCommands?: SpaceSwitchCommands;
  onOpenChange: (open: boolean) => void;
  onOpenPage: (
    projectId: string | null,
    pageId: string,
    titleSnapshot?: string,
    reveal?: import("@/lib/page-search-reveal").PageSearchReveal,
  ) => void;
  onOpenChat: (
    sessionId: string,
    reveal?: import("@/lib/chat-search-reveal").ChatSearchReveal,
  ) => void;
}

type PaletteItem =
  | CommandPaletteCommand
  | CommandPalettePage
  | CommandPaletteChat
  | CommandPaletteFile
  | CommandPaletteText;

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
}

export function CommandPalette(props: CommandPaletteProps) {
  const {
    open,
    openTriggerTick,
    initialMode = "root",
    initialQuery,
    onOpenChange,
    fileSearchScope = null,
  } = props;
  useEffect(() => configureInteractivePageSearch(), []);
  const [mode, setMode] = useState<CommandMenuMode>(initialMode);
  const contextScopeKey = JSON.stringify([fileSearchScope?.hostId, fileSearchScope?.roots]);
  const [workspaceSelection, setWorkspaceSelection] = useState<{
    open: boolean;
    initialMode: CommandMenuMode;
    openTriggerTick: number;
    override: { contextKey: string; scope: FileSearchScope } | null;
  }>({ open, initialMode, openTriggerTick, override: null });
  if (
    workspaceSelection.open !== open ||
    workspaceSelection.initialMode !== initialMode ||
    workspaceSelection.openTriggerTick !== openTriggerTick
  ) {
    if (open) setMode(initialMode);
    setWorkspaceSelection({
      open,
      initialMode,
      openTriggerTick,
      override: open && initialMode !== "text" ? null : workspaceSelection.override,
    });
  }
  const scopeOverride = workspaceSelection.override;
  const workspaceSelectionForContext =
    scopeOverride?.contextKey === contextScopeKey
      ? { kind: "directory" as const, scope: scopeOverride.scope }
      : { kind: "context" as const };
  const surfaceRef = useRef<CommandPaletteSurfaceHandle>(null);
  const focusSnapshot = useRef<CommandPaletteFocusSnapshot | null>(null);
  const lastQuery = useRef("");
  const [openingQuery, setOpeningQuery] = useState(initialQuery ?? "");
  const openingRequestRef = useRef<{ tick: number; query: string | undefined } | null>(null);
  useLayoutEffect(() => {
    if (open) {
      if (focusSnapshot.current === null) {
        focusSnapshot.current = captureCommandPaletteFocus();
      }
      if (
        openingRequestRef.current?.tick === openTriggerTick &&
        openingRequestRef.current.query === initialQuery
      )
        return;
      openingRequestRef.current = { tick: openTriggerTick, query: initialQuery };
      setOpeningQuery(initialQuery ?? readCommandPaletteSelectionQuery() ?? lastQuery.current);
      return;
    }
    openingRequestRef.current = null;
    focusSnapshot.current?.restore();
    focusSnapshot.current = null;
  }, [open, initialQuery, openTriggerTick]);
  const close = () => {
    const snapshot = focusSnapshot.current;
    focusSnapshot.current = null;
    flushSync(() => onOpenChange(false));
    snapshot?.restore();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen && details.reason === "escape" && surfaceRef.current?.isComposing()) {
          details.cancel();
          return;
        }
        if (!nextOpen && surfaceRef.current?.dismissNested()) {
          details.cancel();
          return;
        }
        if (nextOpen) onOpenChange(true);
        else close();
      }}
    >
      <DialogContent
        unstyledContent
        showCloseButton={false}
        overlayClassName="bg-black/[0.1333]"
        initialFocus={false}
        finalFocus={false}
        className="command-menu-dialog top-[max(calc(16px/var(--codex-window-zoom,1)),calc((100vh/var(--codex-window-zoom,1)-var(--command-menu-height))/2))] w-[min(768px,calc(92vw/var(--codex-window-zoom,1)))] max-w-none translate-y-0 border-none bg-transparent p-0 shadow-none [--command-menu-height:calc(min(440px,max(120px,90vh/var(--codex-window-zoom,1)-64px))+64px)]"
      >
        <DialogTitle className="sr-only">
          <FormattedMessage
            id="workbench.commandPalette.title"
            defaultMessage={"Command palette"}
          />
        </DialogTitle>
        <CommandPaletteContents
          palette={props}
          ref={surfaceRef}
          mode={mode}
          initialQuery={openingQuery}
          onQueryChange={(query) => {
            lastQuery.current = query;
          }}
          workspaceSelection={workspaceSelectionForContext}
          onWorkspaceSelectionChange={(selection) =>
            setWorkspaceSelection((current) => ({
              ...current,
              override:
                selection.kind === "context"
                  ? null
                  : { contextKey: contextScopeKey, scope: selection.scope },
            }))
          }
          onChangeMode={setMode}
          onRequestClose={close}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Keep the query and focus in the host. The mounted dialog owns its searchable commands. */
function CommandPaletteContents({
  palette,
  ...surface
}: { palette: CommandPaletteProps } & Pick<
  ComponentProps<typeof CommandPaletteSurface>,
  | "ref"
  | "mode"
  | "initialQuery"
  | "onQueryChange"
  | "workspaceSelection"
  | "onWorkspaceSelectionChange"
  | "onChangeMode"
  | "onRequestClose"
>) {
  const {
    open,
    recentPageSessions,
    commandContext,
    commandHandlers,
    onSnooze,
    modRail,
    modCommands,
    onExecuteMod,
    customizeResults,
    spaceCommands,
    onOpenPage,
    onOpenChat,
    onOpenFile,
    onOpenTextMatch,
    onOpenSettingsSection,
  } = palette;
  const intl = useIntl();
  const appHandle = useScopeHandle(appScope);
  const openCustomizeItem = useContext(CustomizeItemOpenerContext);
  const offeredComponents = useOfferedAppComponentIds(open && onOpenSettingsSection !== undefined);
  const isMac = isMacPlatform();
  const [openedAt] = useState(() => new Date());
  const theme = useCommandPaletteTheme();
  const recentPageIds = [...new Set(recentPageSessions.map((session) => session.pageId))];
  const commandKeymapState =
    commandContext.commandKeymapState ?? createCommandKeymapState({}, isMac ? "macOS" : "windows");
  const customizeResultsById = new Map(
    customizeResults?.map((result) => [customizeItemKey(result.item), result] as const),
  );
  const commands = [
    ...buildCommandPaletteCommands(
      { ...commandContext, commandKeymapState, isMac, now: openedAt },
      intl,
    ),
    ...(onOpenSettingsSection
      ? resolveVisibleSettingsSections()
          .filter((section) => !section.disabled)
          .map((section): CommandPaletteCommand => ({
            kind: "command",
            id: settingsCommandId(section.id),
            title: intl.formatMessage(section.labelMessage),
            subtitle: "",
            keywords: [
              "settings",
              String(section.labelMessage.defaultMessage),
              ...section.searchMessages,
              ...settingsSearchIndex(section.id, intl, offeredComponents).keys(),
            ],
            group: "Settings",
            priority: 700,
          }))
      : []),
    ...Array.from(
      customizeResultsById,
      ([id, { item, title, subtitle, description, iconUrl }]): CommandPaletteCommand => ({
        kind: "command",
        id,
        title,
        subtitle: subtitle ?? "",
        description,
        iconUrl,
        keywords:
          item.kind === "skill"
            ? ["skills"]
            : item.kind === "instruction_file"
              ? ["instructions", "CLAUDE.md", "AGENTS.md", "GEMINI.md"]
              : item.kind === "system_prompt"
                ? ["instructions", "system prompt"]
                : ["instructions"],
        group: item.kind === "skill" ? "Skills" : "Instructions",
        priority: 100,
      }),
    ),
    ...(spaceCommands?.commands ?? []),
    ...(modRail?.entries ?? []).map(({ id, label, binding }, index): CommandPaletteCommand => {
      const presentation = binding.presentation;
      const iconUrl =
        presentation?.glyphUrl ??
        presentation?.composerIconUrl ??
        presentation?.logoUrl ??
        presentation?.logoDarkUrl;
      return {
        kind: "command",
        id,
        title: intl.formatMessage(
          { id: "workbench.commandPalette.goToModView", defaultMessage: "Go to {label}" },
          { label },
        ),
        subtitle: "",
        keywords: ["mod", "open", label],
        group: "Navigation",
        priority: 610 - index,
        ...(iconUrl ? { iconUrl, maskIcon: Boolean(presentation?.glyphUrl) } : {}),
      };
    }),
    ...buildModPaletteCommands(modCommands ?? [], intl.locale),
  ];

  const handleExecute = (item: PaletteItem, query: string) => {
    if (item.kind === "file") {
      onOpenFile?.(item.file, item.hostId);
      return;
    }
    if (item.kind === "text") {
      if (!item.disabled) onOpenTextMatch?.(item.match, item.hostId);
      return;
    }
    if (item.kind === "page") {
      const args = [item.projectId, item.page.id, item.page.title] as const;
      if (item.reveal) onOpenPage(...args, item.reveal);
      else onOpenPage(...args);
      return;
    }
    if (item.kind === "chat") {
      if (item.reveal) onOpenChat(item.chat.sessionId, item.reveal);
      else onOpenChat(item.chat.sessionId);
      return;
    }
    if (item.disabled) return;
    if (item.id === EXTERNAL_CHATS_OFFER_ID) {
      // Saying yes returns to the words that were being searched, which the palette remembers.
      openModal(appHandle, ExternalHistoryAccessDialog, {
        granting: true,
        onGranted: () => palette.onOpenChange(true),
      });
      return;
    }
    const customizeResult = customizeResultsById.get(item.id);
    if (customizeResult) {
      openCustomizeItem?.(customizeResult.item, { title: customizeResult.title });
      return;
    }
    if (item.id.startsWith("mod:")) {
      onExecuteMod?.(item.id);
      return;
    }
    const modView = modRail?.entries.find(({ id }) => id === item.id);
    if (modView) {
      modRail?.open(modView.binding, modView.label);
      return;
    }
    if (spaceCommands?.execute(item.id)) return;
    if (item.id.startsWith("settings:")) {
      const target = resolveSettingsCommandTarget(item.id, query, offeredComponents);
      if (target) onOpenSettingsSection?.(target.sectionId, target.anchor);
      return;
    }
    const snooze = readSnoozeCommand(item.id, new Date());
    if (snooze) {
      onSnooze(snooze);
      return;
    }
    if (!isCommandPaletteShellCommandId(item.id)) return;
    executeCommandPaletteShellCommand(item.id, commandHandlers);
  };

  return (
    <CommandPaletteSurface
      {...surface}
      open={open}
      openTriggerTick={palette.openTriggerTick}
      projects={palette.projects}
      activeProjectId={palette.activeProjectId}
      priorityFolders={palette.priorityFolders}
      fileSearchScope={palette.fileSearchScope}
      commands={[...commands, theme.parentCommand]}
      recentPageIds={recentPageIds}
      onExecute={handleExecute}
    />
  );
}
