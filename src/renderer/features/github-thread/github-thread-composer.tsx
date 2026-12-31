import { useIntl } from "@/lib/i18n";
import type { FormEvent, KeyboardEvent } from "react";
import {
  ComposerAdaptiveFooter,
  ComposerInput,
} from "@/components/composer/composer-adaptive-footer";
import { ComposerAttachments } from "@/components/composer/composer-attachments";
import { COMPOSER_PRIMARY_ACTION_BUTTON_CLASS_NAME } from "@/components/composer/composer-footer-controls";
import {
  COMPOSER_PROMPT_SCROLL_CLASS_NAME,
  COMPOSER_PROMPT_TEXT_CLASS_NAME,
  COMPOSER_SURFACE_CLASS_NAME,
} from "@/components/composer/composer-surface";
import { UpArrowIcon } from "@/components/shared/icons";
import { NodexTooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { tabDrafts, useWorkbenchTabDraft } from "@/lib/workbench-tab-draft";
import { gitHubThreadKey, type GitHubThreadDetail } from "../../../shared/github-thread";
import { gitHubThreadKindLabel } from "./github-thread-copy";
import type { GitHubThreadCommandRunner, GitHubThreadTab } from "./github-thread-surface-types";

const comments = tabDrafts<{ text: string; posting: boolean }>("github-thread-comment");

/**
 * Writing back on the thread, as the connected account. The draft stays until GitHub has it, so
 * a failed post loses nothing.
 */
export function GitHubThreadComposer({
  tab: { sceneKey, surfaceId },
  detail,
  run,
  onPosted,
}: {
  readonly tab: GitHubThreadTab;
  readonly detail: GitHubThreadDetail;
  readonly run: GitHubThreadCommandRunner;
  readonly onPosted?: () => void;
}) {
  const intl = useIntl();
  const thread = gitHubThreadKey(detail.ref);
  const [comment, setComment] = useWorkbenchTabDraft(
    comments,
    JSON.stringify([sceneKey, surfaceId, thread, detail.viewer.login]),
    ({ windowState }) => {
      const surface = windowState.scenesByOwnerKey[sceneKey]?.panelSurfacesById[surfaceId];
      return surface?.kind === "github_thread" && gitHubThreadKey(surface.config.thread) === thread;
    },
  );
  const draft = comment?.text ?? "";
  const posting = comment?.posting ?? false;
  const locked = !detail.viewer.canComment;
  const canSend = !locked && !posting && draft.trim().length > 0;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    setComment({ text: draft, posting: true });
    const posted = await run.run({ type: "comment", body: draft.trim() });
    setComment(posted ? null : { text: draft, posting: false });
    if (!posted) return;
    onPosted?.();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.repeat) return;
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey) return;
    event.preventDefault();
    void submit();
  };

  const sendLabel = intl.formatMessage({
    id: "githubThread.composer.comment",
    defaultMessage: "Comment",
  });
  return (
    <form
      data-github-thread-composer=""
      onSubmit={(event) => void submit(event)}
      className={cn("relative flex flex-col", COMPOSER_SURFACE_CLASS_NAME)}
    >
      {/* Empty, it keeps the top inset every composer has above its text. */}
      <ComposerAttachments />
      <ComposerAdaptiveFooter
        layout="multiline"
        input={
          <ComposerInput layout="multiline">
            <textarea
              aria-label={intl.formatMessage(
                { id: "githubThread.composer.label", defaultMessage: "Comment on this {kind}" },
                { kind: gitHubThreadKindLabel(intl, detail.kind) },
              )}
              rows={1}
              readOnly={locked || posting}
              value={draft}
              placeholder={
                locked
                  ? intl.formatMessage({
                      id: "githubThread.composer.locked",
                      defaultMessage: "This conversation is locked",
                    })
                  : intl.formatMessage(
                      {
                        id: "githubThread.composer.placeholder",
                        defaultMessage: "Comment as {login}",
                      },
                      { login: detail.viewer.login },
                    )
              }
              onChange={(event) => {
                const text = event.currentTarget.value;
                setComment(text ? { text, posting: false } : null);
              }}
              onKeyDown={handleKeyDown}
              className={cn(
                COMPOSER_PROMPT_TEXT_CLASS_NAME,
                COMPOSER_PROMPT_SCROLL_CLASS_NAME,
                "block min-h-11 w-full resize-none bg-transparent outline-none [field-sizing:content] placeholder:text-token-input-placeholder-foreground placeholder:opacity-50",
              )}
            />
          </ComposerInput>
        }
        leadingControls={null}
        trailingControls={
          <div className="flex justify-end">
            <NodexTooltip tooltipContent={sendLabel} shortcutLabel="⌘↵" side="top">
              <button
                type="submit"
                aria-label={sendLabel}
                disabled={!canSend}
                className={cn(COMPOSER_PRIMARY_ACTION_BUTTON_CLASS_NAME, !canSend && "opacity-50")}
              >
                <UpArrowIcon className="icon-sm" />
              </button>
            </NodexTooltip>
          </div>
        }
      />
    </form>
  );
}
