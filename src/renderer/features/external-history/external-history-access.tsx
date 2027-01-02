import { NodexSwitch } from "@/components/ui/button";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { NodexSettingsRow } from "@/components/ui/settings";
import { settingsMessages } from "@/components/workbench/workbench-settings-search-catalog";
import {
  externalHistoryDeclinedAtom,
  useExternalHistoryState,
  useSetExternalHistoryAccess,
} from "@/lib/external-history";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { appScope, useScopeHandle, useSetPersistedAtom } from "@/lib/maitai";
import { openModal, type ModalCloseProps } from "@/lib/modal-registry";

/**
 * Reading what someone wrote to Claude Code is a question of its own. Access to count tokens in the
 * same files answers it for nobody, so this says what is kept, who can read it and how it ends.
 */
export function ExternalHistoryAccessDialog({
  granting,
  onGranted,
  onClose,
}: ModalCloseProps & { readonly granting: boolean; readonly onGranted?: () => void }) {
  const access = useSetExternalHistoryAccess();
  const setDeclined = useSetPersistedAtom(externalHistoryDeclinedAtom);
  const decline = () => {
    // Settings still offers it, so a failed write only means search may ask once more.
    if (granting) void setDeclined(true).catch(() => undefined);
    onClose();
  };
  const confirm = () =>
    access.mutate(granting, {
      onSuccess: () => {
        onClose();
        if (granting) onGranted?.();
      },
    });
  return (
    <NodexDialog open onOpenChange={(open) => !open && !access.isPending && onClose()}>
      <NodexDialogContent size="default">
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>
              {granting ? (
                <FormattedMessage
                  id="externalHistory.access.grantTitle"
                  defaultMessage="Search your Claude Code chats?"
                />
              ) : (
                <FormattedMessage
                  id="externalHistory.access.withdrawTitle"
                  defaultMessage="Stop searching Claude Code chats?"
                />
              )}
            </NodexDialogTitle>
            <NodexDialogDescription>
              {granting ? (
                <FormattedMessage
                  id="externalHistory.access.grantDescription"
                  defaultMessage="Nodex reads the chats you have with Claude Code in a terminal or another app, and keeps a copy on this computer to search. The copy holds your messages, Claude’s replies, the commands it ran and the names of files it changed."
                />
              ) : (
                <FormattedMessage
                  id="externalHistory.access.withdrawDescription"
                  defaultMessage="Nodex deletes its copy of these chats now. Those Claude Code has already deleted can’t be read again. Chats you continued in Nodex stay."
                />
              )}
            </NodexDialogDescription>
          </NodexDialogHeader>
          {granting || access.isError ? (
            <NodexDialogBody>
              {granting ? (
                <ul className="flex list-disc flex-col gap-1.5 ps-4 text-sm text-pretty text-token-text-secondary marker:text-token-text-tertiary">
                  <li>
                    <FormattedMessage
                      id="externalHistory.access.grantAgents"
                      defaultMessage="Your agents can find and read these chats too. What an agent reads goes to its model provider."
                    />
                  </li>
                  <li>
                    <FormattedMessage
                      id="externalHistory.access.grantKept"
                      defaultMessage="A chat stays here after Claude Code deletes the original."
                    />
                  </li>
                  <li>
                    <FormattedMessage
                      id="externalHistory.access.grantWithdraw"
                      defaultMessage="You can turn this off in Settings any time. Nodex then deletes the whole copy."
                    />
                  </li>
                </ul>
              ) : null}
              {access.isError ? (
                <p role="alert" className="text-sm text-token-error-foreground">
                  <FormattedMessage
                    id="externalHistory.access.failed"
                    defaultMessage="That didn’t work, and nothing changed. Try again."
                  />
                </p>
              ) : null}
            </NodexDialogBody>
          ) : null}
          <NodexDialogFooter>
            <NodexDialogAction disabled={access.isPending} onClick={decline}>
              {granting ? (
                <FormattedMessage id="externalHistory.access.notNow" defaultMessage="Not now" />
              ) : (
                <FormattedMessage
                  id="externalHistory.access.keepSearching"
                  defaultMessage="Keep searching"
                />
              )}
            </NodexDialogAction>
            <NodexDialogAction
              tone={granting ? "primary" : "danger"}
              disabled={access.isPending}
              onClick={confirm}
            >
              {granting ? (
                <FormattedMessage
                  id="externalHistory.access.searchChats"
                  defaultMessage="Search my chats"
                />
              ) : (
                <FormattedMessage
                  id="externalHistory.access.stopAndDelete"
                  defaultMessage="Stop and delete"
                />
              )}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}

/** Settings › General › Privacy: where this grant is given, followed and withdrawn. */
export function ExternalHistorySettingRow({ open }: { readonly open: boolean }) {
  const intl = useIntl();
  const appHandle = useScopeHandle(appScope);
  const state = useExternalHistoryState(open);
  const label = intl.formatMessage(settingsMessages.generalExternalHistoryLabel);
  const scan = state?.access === "granted" && !state.covered ? state.scan : null;
  const failed = state?.access === "granted" && !scan ? state.failed : 0;
  return (
    <NodexSettingsRow
      label={label}
      description={
        <>
          {intl.formatMessage(settingsMessages.generalExternalHistoryDescription)}
          {scan?.total ? (
            <span role="status" className="mt-1 block tabular-nums">
              <FormattedMessage
                id="externalHistory.settings.reading"
                defaultMessage="Reading your chats, newest first: {done, number} of {total, number}"
                values={scan}
              />
            </span>
          ) : null}
          {failed > 0 ? (
            <span role="status" className="mt-1 block">
              <FormattedMessage
                id="externalHistory.settings.failed"
                defaultMessage="{failed, plural, one {One chat} other {# chats}} couldn’t be read. Nodex will try again."
                values={{ failed }}
              />
            </span>
          ) : null}
        </>
      }
    >
      <NodexSwitch
        ariaLabel={label}
        checked={state?.access === "granted"}
        disabled={state === undefined}
        onCheckedChange={(granting) =>
          openModal(appHandle, ExternalHistoryAccessDialog, { granting })
        }
      />
    </NodexSettingsRow>
  );
}
