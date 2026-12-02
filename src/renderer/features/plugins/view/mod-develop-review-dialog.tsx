import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useIntl } from "@/lib/i18n";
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
import { toast } from "@/components/ui/toast";
import { localPathPresentationContextQueryOptions } from "@/lib/query-options";
import type { ModDevelopReview } from "../../../../shared/codex-plugin-management";
import { abbreviateHomeDirectory } from "../../../../shared/local-path-presentation";
import { pluginMutationSucceeded } from "../model/mutation-result";
import type { PluginManagement } from "../plugin-management";
import { previewName, ReviewBody } from "./mod-review-dialog";

/**
 * Asks the person whether an Agent may load a folder as a Developing Mod. Closing it declines.
 * It can open while the person types, so no key reaches an answer until they move to one.
 */
export function ModDevelopReviewDialog({
  review,
  onAnswer,
}: {
  readonly review: ModDevelopReview;
  readonly onAnswer: PluginManagement["answerDevelop"];
}) {
  const intl = useIntl();
  const popup = useRef<HTMLDivElement>(null);
  const pathContext = useQuery(localPathPresentationContextQueryOptions()).data ?? null;
  const [answering, setAnswering] = useState(false);
  const { preview, chatTitle } = review;
  const name = previewName(preview, intl.locale);

  const answer = async (approved: boolean) => {
    if (answering) return;
    setAnswering(true);
    const result = await onAnswer({ reviewId: review.id, approved });
    setAnswering(false);
    if (!pluginMutationSucceeded(result)) toast.danger(result.error.message);
    else if (approved)
      toast.success(
        intl.formatMessage(
          { id: "mods.developReview.loaded", defaultMessage: "{name} Mod loaded" },
          { name },
        ),
      );
  };

  return (
    <NodexDialog
      open
      disablePointerDismissal
      onOpenChange={(next) => {
        if (!next) void answer(false);
      }}
    >
      <NodexDialogContent ref={popup} initialFocus={popup} showCloseButton={!answering}>
        <NodexDialogFrame>
          <NodexDialogHeader>
            <NodexDialogTitle>
              {intl.formatMessage(
                { id: "mods.developReview.title", defaultMessage: "Load {name}?" },
                { name },
              )}
            </NodexDialogTitle>
            <NodexDialogDescription>
              {chatTitle === null
                ? intl.formatMessage({
                    id: "mods.developReview.description",
                    defaultMessage: "An Agent wants to load this Mod while it writes it.",
                  })
                : intl.formatMessage(
                    {
                      id: "mods.developReview.chatDescription",
                      defaultMessage:
                        "The Agent in “{chat}” wants to load this Mod while it writes it.",
                    },
                    { chat: chatTitle },
                  )}
            </NodexDialogDescription>
          </NodexDialogHeader>
          <NodexDialogBody className="gap-3">
            <ReviewBody
              preview={preview}
              sourceText={abbreviateHomeDirectory(preview.folder, pathContext)}
              inPlace
            />
          </NodexDialogBody>
          <NodexDialogFooter>
            <NodexDialogAction disabled={answering} onClick={() => void answer(false)}>
              {intl.formatMessage({
                id: "mods.developReview.decline",
                defaultMessage: "Don’t load",
              })}
            </NodexDialogAction>
            <NodexDialogAction
              tone="primary"
              disabled={answering}
              aria-busy={answering || undefined}
              onClick={() => void answer(true)}
            >
              {intl.formatMessage({ id: "mods.developReview.load", defaultMessage: "Load Mod" })}
            </NodexDialogAction>
          </NodexDialogFooter>
        </NodexDialogFrame>
      </NodexDialogContent>
    </NodexDialog>
  );
}
