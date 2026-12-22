import { useIntl } from "@/lib/i18n";
import { CloseIcon, FolderIcon, FolderOpenIcon, PlusIcon } from "@/components/shared/icons";
import { useRef, useState } from "react";
import { requestComposerFocus } from "@/lib/composer-draft-intents";
import { useNewChatProjectPickerRequests } from "@/lib/new-chat-project-picker";
import { toastFailure } from "@/lib/failure-toast";
import { chooseSessionFolder, pickSessionFolder, resetSessionFolder } from "@/lib/session-folders";
import type { SessionFolder } from "@/lib/types";

import { ProjectMarker } from "@/components/workbench/project-marker";
import {
  filterNewChatProjectSelectorOptions,
  resolveSelectedNewChatProjectSelectorOption,
} from "@/lib/new-chat-project-selector";
import type { NewChatProjectSelectorModel, ThreadStageActions } from "../../thread-stage-types";
import { COMPOSER_PICKER_ITEM_CLASS_NAME } from "../shared/inline-composer-picker";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownMessage,
  NodexDropdownScrollList,
  NodexDropdownSection,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
  NodexDropdownTitle,
  NodexTooltip,
} from "./local-conversation-thread-composer-deps";

interface NewChatProjectSelectorProps {
  model: NewChatProjectSelectorModel;
  actions: ThreadStageActions;
  disabled?: boolean;
  variant?: "footer" | "heading";
}

const PROJECT_SELECTOR_MENU_CLASS_NAME = "w-[260px] max-w-[calc(100vw-1rem)]";

const folderName = (path: string) => path.split(/[\\/]/).findLast(Boolean) ?? path;

/**
 * The Chat folder of a draft in no Project. The menu's own choice shows at once; the Session's
 * record takes over when the draft is reopened.
 */
function useDraftChatFolder(model: NewChatProjectSelectorModel) {
  const intl = useIntl();
  const [local, setLocal] = useState<{
    sessionId: string | undefined;
    folder: SessionFolder | null;
  } | null>(null);
  const folder =
    model.selectedProjectId !== null
      ? null
      : local && local.sessionId === model.sessionId
        ? local.folder
        : (model.folder ?? null);
  const sessionId = model.sessionId;
  const chooseFolder = async () => {
    if (!sessionId) return;
    try {
      const path = await pickSessionFolder();
      if (!path) return;
      setLocal({ sessionId, folder: await chooseSessionFolder(sessionId, path) });
    } catch (error) {
      toastFailure(
        intl.formatMessage({
          id: "conversation.newChatProjectSelector.useFolderFailed",
          defaultMessage: "Couldn’t use that folder",
        }),
        error,
      );
    }
  };
  const resetToNewFolder = async () => {
    if (!sessionId || folder?.origin !== "chosen") return;
    try {
      await resetSessionFolder(sessionId);
      setLocal({ sessionId, folder: null });
    } catch (error) {
      toastFailure(
        intl.formatMessage({
          id: "conversation.newChatProjectSelector.changeFolderFailed",
          defaultMessage: "Couldn’t change this chat’s folder",
        }),
        error,
      );
    }
  };
  return { folder, chooseFolder, resetToNewFolder, canChoose: Boolean(sessionId) };
}

/** Where the keyboard goes when the menu closes: the message about to be written, or the chip. */
type CloseTarget = "composer" | "trigger";

export function NewChatProjectSelector({
  model,
  actions,
  disabled = false,
  variant = "footer",
}: NewChatProjectSelectorProps) {
  const intl = useIntl();
  const [search, setSearch] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const closeTargetRef = useRef<CloseTarget>("trigger");
  // Choosing a Project moves it to the front of the list. The closing menu keeps the order the
  // choice was made from.
  const [listedProjects, setListedProjects] = useState(model.projects);
  if (menuOpen && listedProjects !== model.projects) setListedProjects(model.projects);
  const selectedOption = resolveSelectedNewChatProjectSelectorOption(
    model.projects,
    model.selectedProjectId,
  );
  const selectorDisabled = disabled || model.disabled || !actions.onNewThreadProjectChange;
  const chatFolder = useDraftChatFolder(model);
  const chosenFolder = chatFolder.folder?.origin === "chosen" ? chatFolder.folder : null;
  // With no Project the chip names where the chat works: the folder picked for it, or a new one.
  const triggerLabel =
    selectedOption?.label ??
    (chosenFolder
      ? folderName(chosenFolder.path)
      : intl.formatMessage({
          id: "conversation.newChatProjectSelector.newFolder",
          defaultMessage: "New folder",
        }));
  // The heading names the same choice, so only the chip answers a request to open it.
  useNewChatProjectPickerRequests(
    variant === "footer" && !selectorDisabled ? (model.sessionId ?? null) : null,
    () => {
      closeTargetRef.current = "composer";
      setMenuOpen(true);
    },
  );
  const menuProps = {
    disabled: selectorDisabled,
    open: menuOpen,
    onOpenChange: (open: boolean) => {
      if (open) closeTargetRef.current = "trigger";
      setMenuOpen(open);
    },
    search: {
      query: search,
      onQueryChange: setSearch,
      placeholder: intl.formatMessage({
        id: "conversation.newChatProjectSelector.search",
        defaultMessage: "Search projects",
      }),
    },
    finalFocus: () => {
      if (closeTargetRef.current === "trigger" || !model.sessionId) return true;
      // A click that closed the menu may already have put the keyboard somewhere else.
      const active = document.activeElement;
      if (active && active !== document.body && !active.closest('[data-slot="dropdown-content"]'))
        return false;
      requestComposerFocus({ kind: "session", sessionId: model.sessionId });
      return false;
    },
    side: "top",
    contentWidth: "workspace",
    contentMaxHeight: "tall",
    contentClassName: PROJECT_SELECTOR_MENU_CLASS_NAME,
    children: (
      <ProjectSelectorMenuContent
        model={model}
        actions={actions}
        projects={listedProjects}
        search={search}
        chatFolder={chatFolder}
        onChoose={() => {
          closeTargetRef.current = "composer";
        }}
      />
    ),
  } as const;

  if (variant === "heading") {
    return (
      <NodexDropdownMenu
        {...menuProps}
        align="center"
        triggerButton={
          <button
            type="button"
            aria-label={intl.formatMessage({
              id: "conversation.newChatProjectSelector.selectProject",
              defaultMessage: "Select project",
            })}
            data-new-chat-project-selector-trigger="true"
            className="outline-hidden cursor-interaction inline-block max-w-full break-words whitespace-normal underline decoration-token-text-tertiary decoration-dotted decoration-[1px] underline-offset-4 hover:text-token-text-secondary focus-visible:text-token-text-secondary disabled:cursor-not-allowed disabled:opacity-50"
            disabled={selectorDisabled}
          >
            {triggerLabel}
          </button>
        }
      />
    );
  }

  return (
    <div className="group/project-selector relative inline-flex w-fit max-w-56">
      <NodexDropdownMenu
        {...menuProps}
        align="start"
        sideOffset={1}
        triggerTooltipShortcutLabel={model.shortcutLabel}
        triggerTooltipContent={
          selectedOption
            ? intl.formatMessage({
                id: "conversation.newChatProjectSelector.changeProjectHint",
                defaultMessage: "Change the project for this chat",
              })
            : chosenFolder
              ? chosenFolder.path
              : intl.formatMessage({
                  id: "conversation.newChatProjectSelector.ownFolderHint",
                  defaultMessage: "This chat works in a new folder of its own",
                })
        }
        triggerButton={
          <button
            type="button"
            disabled={selectorDisabled}
            aria-label={intl.formatMessage({
              id: "conversation.newChatProjectSelector.selectProject",
              defaultMessage: "Select project",
            })}
            data-new-chat-project-selector-trigger="true"
            className="inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-transparent px-2 text-sm text-token-foreground outline-hidden hover:bg-token-foreground/5 focus-visible:ring-2 focus-visible:ring-token-focus-border data-popup-open:bg-token-foreground/5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {selectedOption ? (
              <ProjectMarker
                appearance={selectedOption.appearance}
                className={
                  selectorDisabled || menuOpen
                    ? "size-4"
                    : "size-4 group-hover/project-selector:invisible"
                }
              />
            ) : chosenFolder ? (
              <FolderOpenIcon className="icon-xs shrink-0" />
            ) : (
              <FolderIcon className="icon-xs shrink-0" />
            )}
            <span className="min-w-0 truncate whitespace-nowrap text-left">{triggerLabel}</span>
          </button>
        }
      />
      {selectedOption && !selectorDisabled && !menuOpen ? (
        <NodexTooltip
          tooltipContent={intl.formatMessage({
            id: "conversation.newChatProjectSelector.noProjectAction",
            defaultMessage: "Don't work in a project",
          })}
          side="top"
        >
          <button
            type="button"
            tabIndex={-1}
            aria-label={intl.formatMessage({
              id: "conversation.newChatProjectSelector.noProjectAction",
              defaultMessage: "Don't work in a project",
            })}
            className="invisible absolute top-0 left-[3px] inline-flex size-7 items-center justify-center rounded-lg text-token-text-secondary outline-hidden group-hover/project-selector:visible hover:text-token-foreground"
            onClick={() => actions.onNewThreadProjectChange?.(null)}
          >
            <CloseIcon className="icon-xs shrink-0" />
          </button>
        </NodexTooltip>
      ) : null}
    </div>
  );
}

function ProjectSelectorMenuContent({
  model,
  actions,
  projects,
  search,
  chatFolder,
  onChoose,
}: {
  model: NewChatProjectSelectorModel;
  actions: ThreadStageActions;
  projects: NewChatProjectSelectorModel["projects"];
  search: string;
  chatFolder: ReturnType<typeof useDraftChatFolder>;
  /** The person settled where the chat works, so they are ready to write. */
  onChoose: () => void;
}) {
  const intl = useIntl();
  const options = filterNewChatProjectSelectorOptions(projects, search);
  const query = search.trim().toLocaleLowerCase();
  const matches = (label: string) => label.toLocaleLowerCase().includes(query);
  const chosenFolder = chatFolder.folder?.origin === "chosen" ? chatFolder.folder : null;
  const noProjectLabel = intl.formatMessage({
    id: "conversation.newChatProjectSelector.clearProject",
    defaultMessage: "Don't work in a project",
  });
  const newFolderLabel = intl.formatMessage({
    id: "conversation.newChatProjectSelector.newFolder",
    defaultMessage: "New folder",
  });
  const chooseFolderLabel = chosenFolder
    ? intl.formatMessage({
        id: "conversation.newChatProjectSelector.chooseAnotherFolder",
        defaultMessage: "Choose another folder",
      })
    : intl.formatMessage({
        id: "conversation.newChatProjectSelector.chooseFolder",
        defaultMessage: "Choose folder",
      });
  // A search that finds no Project still offers to make one. That row comes last, so whatever the
  // search did find is highlighted before it.
  const showNewProject = model.canAddProject && Boolean(actions.onRequestNewChatProjectCreate);
  const showNoProject = model.selectedProjectId !== null && matches(noProjectLabel);
  const choosesFolder = model.selectedProjectId === null && chatFolder.canChoose;
  const showNewFolder = choosesFolder && matches(newFolderLabel);
  const showChosenFolder =
    choosesFolder && chosenFolder !== null && matches(folderName(chosenFolder.path));
  const showChooseFolder = choosesFolder && matches(chooseFolderLabel);

  return (
    <>
      <NodexDropdownScrollList className="vertical-scroll-fade-mask max-h-[calc((1lh+var(--padding-row-y)*2)*5)] shrink-0">
        {options.length === 0 ? (
          <NodexDropdownMessage compact>
            {intl.formatMessage({
              id: "conversation.newChatProjectSelector.noMatches",
              defaultMessage: "No projects found",
            })}
          </NodexDropdownMessage>
        ) : (
          options.map((option) => {
            const selected = option.id === model.selectedProjectId;
            return (
              <NodexDropdownItem
                className={COMPOSER_PICKER_ITEM_CLASS_NAME}
                key={option.id}
                leftSlot={
                  <ProjectMarker
                    appearance={option.appearance}
                    className="size-4 text-token-description-foreground"
                  />
                }
                rightSlot={selected ? <NodexDropdownSelectedIcon /> : null}
                tooltipText={option.primaryWorkspaceRoot ?? undefined}
                onSelect={() => {
                  onChoose();
                  if (!selected) actions.onNewThreadProjectChange?.(option.id);
                }}
                data-new-chat-project-option={option.id}
                data-selected={selected ? "true" : undefined}
              >
                {option.label}
              </NodexDropdownItem>
            );
          })
        )}
      </NodexDropdownScrollList>

      {showNewFolder || showChosenFolder || showChooseFolder ? (
        <>
          <NodexDropdownSeparator />
          <NodexDropdownSection className="flex flex-col">
            <NodexDropdownTitle>
              {intl.formatMessage({
                id: "conversation.newChatProjectSelector.noProject",
                defaultMessage: "No project",
              })}
            </NodexDropdownTitle>
            {showNewFolder ? (
              <NodexDropdownItem
                className={COMPOSER_PICKER_ITEM_CLASS_NAME}
                leftSlot={<FolderIcon className="icon-xs text-token-description-foreground" />}
                rightSlot={chosenFolder ? null : <NodexDropdownSelectedIcon />}
                tooltipText={intl.formatMessage({
                  id: "conversation.newChatProjectSelector.newFolderHint",
                  defaultMessage: "Nodex makes a folder for this chat when it first needs one",
                })}
                onSelect={() => {
                  onChoose();
                  void chatFolder.resetToNewFolder();
                }}
                data-new-chat-folder-new="true"
                data-selected={chosenFolder ? undefined : "true"}
              >
                {newFolderLabel}
              </NodexDropdownItem>
            ) : null}
            {showChosenFolder && chosenFolder ? (
              <NodexDropdownItem
                className={COMPOSER_PICKER_ITEM_CLASS_NAME}
                leftSlot={<FolderOpenIcon className="icon-xs text-token-description-foreground" />}
                rightSlot={<NodexDropdownSelectedIcon />}
                tooltipText={chosenFolder.path}
                onSelect={onChoose}
                data-new-chat-folder-chosen="true"
                data-selected="true"
              >
                {folderName(chosenFolder.path)}
              </NodexDropdownItem>
            ) : null}
            {showChooseFolder ? (
              <NodexDropdownItem
                className={COMPOSER_PICKER_ITEM_CLASS_NAME}
                leftSlot={<FolderOpenIcon className="icon-xs text-token-description-foreground" />}
                onSelect={() => {
                  onChoose();
                  void chatFolder.chooseFolder();
                }}
                data-new-chat-folder-choose="true"
              >
                {chooseFolderLabel}
              </NodexDropdownItem>
            ) : null}
          </NodexDropdownSection>
        </>
      ) : null}

      {showNewProject || showNoProject ? (
        <>
          <NodexDropdownSeparator />
          <NodexDropdownSection className="flex flex-col">
            {showNoProject ? (
              <NodexDropdownItem
                className={COMPOSER_PICKER_ITEM_CLASS_NAME}
                leftSlot={<CloseIcon className="icon-xs text-token-description-foreground" />}
                onSelect={() => {
                  onChoose();
                  actions.onNewThreadProjectChange?.(null);
                }}
                data-new-chat-project-clear="true"
              >
                {noProjectLabel}
              </NodexDropdownItem>
            ) : null}
            {showNewProject ? (
              <NodexDropdownItem
                className={COMPOSER_PICKER_ITEM_CLASS_NAME}
                leftSlot={<PlusIcon className="icon-xs text-token-description-foreground" />}
                onSelect={() => {
                  // Handing the keyboard back to the chip would take it from the opening dialog.
                  onChoose();
                  actions.onRequestNewChatProjectCreate?.();
                }}
                data-new-chat-project-add="true"
              >
                {intl.formatMessage({
                  id: "conversation.newChatProjectSelector.newProject",
                  defaultMessage: "New project",
                })}
              </NodexDropdownItem>
            ) : null}
          </NodexDropdownSection>
        </>
      ) : null}
    </>
  );
}
