import { useIntl } from "@/lib/i18n";
import { runWithCleanup } from "@/lib/run-with-cleanup";
import { useState } from "react";
import { CopyIcon, DeleteIcon, FolderIcon, MoveToIcon } from "@/components/shared/icons";
import { NativeMenuIcon } from "@/components/shared/icons/native-menu-icon";
import { TryInChatIcon } from "@/components/shared/icons/plugin-detail-icons";
import {
  NodexDropdownFlyoutSubmenuItem,
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownSeparator,
} from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import { MoreActionsButton, type MoreActionsVariant } from "@/components/ui/toolbar-button";
import { writeTextToClipboard } from "@/lib/clipboard";
import { getFileManagerRevealMessage } from "../../../../shared/file-link-openers";
import { useFileReferenceRouter } from "@/lib/file-reference-router";
import type {
  SkillInventoryContext,
  SkillInventoryEntry,
  SkillLocation,
} from "../../../../shared/skill-inventory";
import { useSkillCommands } from "../skill-inventory";
import {
  availableSkillSlug,
  describeSkillReaders,
  displaySkillDirectory,
  displaySkillLocation,
  skillSlugFromInput,
} from "../skill-presentation";

function directoryName(skill: Pick<SkillInventoryEntry, "directory" | "name">): string {
  const last = skill.directory.split(/[\\/]/u).at(-1) ?? "";
  return skillSlugFromInput(last) ?? skillSlugFromInput(skill.name) ?? "skill";
}

export interface SkillActionsMenuProps {
  readonly context: SkillInventoryContext;
  readonly skill: SkillInventoryEntry;
  readonly location: SkillLocation;
  /** Every folder a skill can be copied or moved into. */
  readonly destinations: readonly SkillLocation[];
  readonly variant?: MoreActionsVariant;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /** Called with the skill a copy or move produced, so the caller can show it. */
  readonly beforeTransfer?: () => Promise<boolean>;
  readonly onRelocated?: (skillId: string, mode: "copy" | "move") => void;
  readonly onDeleted?: () => void;
  readonly onTry?: () => void;
}

/**
 * What can be done with a skill as a folder: try it, duplicate it, put it where another Agent
 * reads, find it on disk, or delete it. Copying and moving name the folder and its Agents, since
 * the folder a skill lives in is what decides who can use it.
 */
export function SkillActionsMenu({
  context,
  skill,
  location,
  destinations,
  variant = "toolbar",
  open,
  onOpenChange,
  beforeTransfer,
  onRelocated,
  onDeleted,
  onTry,
}: SkillActionsMenuProps) {
  const intl = useIntl();
  const commands = useSkillCommands(context);
  const router = useFileReferenceRouter();
  const [busy, setBusy] = useState(false);
  const local = context.hostId === "local";
  const others = destinations.filter((candidate) => candidate.id !== location.id);
  // A link here is the skill itself, which lives elsewhere: moving or deleting belongs there.
  const linkHere = skill.id in location.links;
  // Moving a skill other folders link to would leave their links leading nowhere.
  const movable = skill.writable && !linkHere && skill.linkedFrom.length === 0;
  const deletable = skill.writable && !linkHere;

  const transfer = async (target: SkillLocation, mode: "copy" | "move") => {
    setBusy(true);
    await runWithCleanup(
      async () => {
        if (beforeTransfer && !(await beforeTransfer())) {
          toast.danger(
            intl.formatMessage({
              id: "skills.skillActionsMenu.saveBeforeCopyMove",
              defaultMessage: "Save this skill's edits before copying or moving it",
            }),
          );
          return;
        }
        const base = directoryName(skill);
        const result = await commands.transfer({
          skillId: skill.id,
          locationId: target.id,
          slug: availableSkillSlug(target, base),
          mode,
        });
        if (result.status !== "ok") {
          toast.danger(result.message);
          return;
        }
        const where = displaySkillLocation(target);
        if (result.value.warning) toast.danger(result.value.warning);
        else if (target.id === location.id)
          toast.success(
            intl.formatMessage(
              { id: "skills.skillActionsMenu.duplicated", defaultMessage: "Duplicated {skill}" },
              { skill: skill.name },
            ),
          );
        else
          toast.success(
            intl.formatMessage(
              {
                id: "skills.skillActionsMenu.copyMoveSuccess",
                defaultMessage:
                  "{mode, select, move {Moved {skill} to {folder}} other {Copied {skill} to {folder}}}",
              },
              { mode, skill: skill.name, folder: where },
            ),
          );
        onRelocated?.(result.value.skillId, result.value.sourceRetained ? "copy" : mode);
      },
      {
        onError: () => {
          toast.danger(
            intl.formatMessage(
              {
                id: "skills.skillActionsMenu.copyMoveFailed",
                defaultMessage:
                  "{mode, select, move {Couldn't move {name}} other {Couldn't copy {name}}}",
              },
              { mode, name: skill.name },
            ),
          );
        },
        cleanup: () => setBusy(false),
      },
    );
  };

  const trash = async () => {
    setBusy(true);
    await runWithCleanup(
      async () => {
        const result = await commands.trash({ skillId: skill.id });
        if (result.status !== "ok") {
          toast.danger(result.message);
          return;
        }
        toast.success(
          intl.formatMessage(
            { id: "skills.skillActionsMenu.trashed", defaultMessage: "Moved {skill} to the Trash" },
            { skill: skill.name },
          ),
        );
        onDeleted?.();
      },
      {
        onError: () => {
          toast.danger(
            intl.formatMessage(
              {
                id: "skills.skillActionsMenu.deleteFailed",
                defaultMessage: "Couldn't delete {name}",
              },
              { name: skill.name },
            ),
          );
        },
        cleanup: () => setBusy(false),
      },
    );
  };

  const destinationItems = (mode: "copy" | "move") =>
    others.map((target) => (
      <NodexDropdownItem
        key={target.id}
        leftSlot={<FolderIcon />}
        disabled={busy}
        subText={describeSkillReaders(target.readers)}
        onSelect={() => void transfer(target, mode)}
      >
        {displaySkillLocation(target)}
      </NodexDropdownItem>
    ));

  return (
    <NodexDropdownMenu
      align="end"
      open={open}
      onOpenChange={onOpenChange}
      triggerButton={
        <MoreActionsButton
          variant={variant}
          aria-label={intl.formatMessage({
            id: "skills.skillActionsMenu.actions",
            defaultMessage: "Skill actions",
          })}
        />
      }
    >
      {onTry ? (
        <NodexDropdownItem leftSlot={<TryInChatIcon />} onSelect={onTry}>
          {intl.formatMessage({
            id: "skills.skillActionsMenu.tryInNewChat",
            defaultMessage: "Try in a new chat",
          })}
        </NodexDropdownItem>
      ) : null}
      {onTry ? <NodexDropdownSeparator /> : null}
      {local ? (
        <NodexDropdownItem
          leftSlot={<FolderIcon />}
          onSelect={() =>
            void router.open(
              { path: skill.manifestPath },
              { external: true, opener: "fileManager" },
            )
          }
        >
          {intl.formatMessage(getFileManagerRevealMessage(navigator.platform))}
        </NodexDropdownItem>
      ) : null}
      <NodexDropdownItem
        leftSlot={<CopyIcon />}
        onSelect={() => {
          void writeTextToClipboard(skill.directory).then((copied) => {
            if (copied)
              toast.success(
                intl.formatMessage({
                  id: "skills.skillActionsMenu.copiedPath",
                  defaultMessage: "Copied path",
                }),
              );
          });
        }}
      >
        {intl.formatMessage({
          id: "skills.skillActionsMenu.copyPath",
          defaultMessage: "Copy path",
        })}
      </NodexDropdownItem>
      {location.writable || others.length > 0 ? <NodexDropdownSeparator /> : null}
      {location.writable ? (
        <NodexDropdownItem
          leftSlot={<NativeMenuIcon iconKey="duplicate" />}
          disabled={busy}
          onSelect={() => void transfer(location, "copy")}
        >
          {intl.formatMessage({
            id: "skills.skillActionsMenu.duplicate",
            defaultMessage: "Duplicate",
          })}
        </NodexDropdownItem>
      ) : null}
      {others.length > 0 ? (
        <NodexDropdownFlyoutSubmenuItem
          leftSlot={<CopyIcon />}
          label={intl.formatMessage({
            id: "skills.skillActionsMenu.copyTo",
            defaultMessage: "Copy to",
          })}
          disabled={busy}
        >
          {destinationItems("copy")}
        </NodexDropdownFlyoutSubmenuItem>
      ) : null}
      {others.length > 0 && movable ? (
        <NodexDropdownFlyoutSubmenuItem
          leftSlot={<MoveToIcon />}
          label={intl.formatMessage({
            id: "skills.skillActionsMenu.moveTo",
            defaultMessage: "Move to",
          })}
          disabled={busy}
        >
          {destinationItems("move")}
        </NodexDropdownFlyoutSubmenuItem>
      ) : null}
      {deletable ? (
        <>
          <NodexDropdownSeparator />
          <NodexDropdownItem
            leftSlot={<DeleteIcon />}
            tone="danger"
            disabled={busy}
            subText={
              skill.linkedFrom.length > 0
                ? intl.formatMessage(
                    {
                      id: "skills.skillActionsMenu.deleteLinked",
                      defaultMessage: "Also gone from {folders}, which link to it",
                    },
                    {
                      folders: new Intl.ListFormat(intl.locale, { style: "long" }).format(
                        skill.linkedFrom.map((link) =>
                          displaySkillDirectory(link.replace(/[\\/][^\\/]+$/u, "")),
                        ),
                      ),
                    },
                  )
                : undefined
            }
            onSelect={() => void trash()}
          >
            {intl.formatMessage({ id: "skills.skillActionsMenu.delete", defaultMessage: "Delete" })}
          </NodexDropdownItem>
        </>
      ) : null}
    </NodexDropdownMenu>
  );
}
