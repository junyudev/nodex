import { createContext, useContext, useState } from "react";
import { PluginsIcon } from "@/components/shared/icons";
import {
  NodexPopover,
  NodexPopoverContent,
  NodexPopoverTitle,
  NodexPopoverTrigger,
} from "@/components/ui/popover";
import { toastFailure } from "@/lib/failure-toast";
import { FormattedMessage, useIntl } from "@/lib/i18n";
import { skipMessageRewrite, useMessageMods } from "@/lib/plugin-app-adapter";
import type { AgentMessageMods } from "../../../../../shared/agent-runtime-api";
import type { ModNote, SentMessageMods } from "../../../../../shared/mods/messages";
import { agentWordsParts, messageChangeLabels } from "../../message-mods-presentation";
import { CopyMessageActionButton } from "./thread-message-actions";

/** The Project whose Mods take part in the transcript's messages. */
export const MessageModsProjectContext = createContext<string | null>(null);

function Words({
  text,
  changes,
}: {
  readonly text: string;
  readonly changes: AgentMessageMods["changes"];
}) {
  return (
    <div className="break-words whitespace-pre-wrap select-text">
      {agentWordsParts(text, changes).map((part, index) =>
        part.hidden ? (
          <mark
            key={index}
            className="rounded-sm bg-token-foreground/8 box-decoration-clone px-0.5 text-token-text-secondary"
          >
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </div>
  );
}

/** Exactly what an Agent reads for a message: its words, then the notes Mods added beside them. */
export function AgentWords({
  text,
  notes,
  changes,
}: {
  readonly text: string;
  readonly notes: readonly ModNote[];
  readonly changes: AgentMessageMods["changes"];
}) {
  const intl = useIntl();
  return (
    <div className="flex max-h-80 flex-col gap-2 overflow-y-auto text-sm">
      <Words text={text} changes={changes} />
      {notes.map((note, index) => (
        <div
          key={index}
          className="flex flex-col gap-0.5 border-t-[0.5px] border-token-border pt-2"
        >
          <span className="text-xs text-token-description-foreground">
            {intl.formatMessage(
              { id: "messageMods.noteFrom", defaultMessage: "Note from {name}" },
              { name: note.name },
            )}
          </span>
          <Words text={note.text} changes={changes} />
        </div>
      ))}
    </div>
  );
}

function AgentWordsPopover({ mods }: { readonly mods: SentMessageMods }) {
  const intl = useIntl();
  const available = useMessageMods(useContext(MessageModsProjectContext));
  const leftOut = available.filter(({ id }) => mods.without?.includes(id)).map(({ name }) => name);
  // The line below the message may cut a reason short.
  const reasons = messageChangeLabels(
    mods.changes.filter(({ reason }) => reason),
    intl,
  );
  return (
    <NodexPopoverContent
      side="bottom"
      align="end"
      className="w-96 max-w-[calc(100vw-16px)] gap-1.5 px-3 pt-2 pb-3"
    >
      <div className="flex items-center justify-between gap-2">
        <NodexPopoverTitle className="text-xs font-normal text-token-description-foreground">
          <FormattedMessage id="messageMods.agentReads" defaultMessage="What the Agent reads" />
        </NodexPopoverTitle>
        <CopyMessageActionButton
          text={[mods.text, ...mods.notes.map((note) => note.text)].join("\n\n")}
          label={intl.formatMessage({
            id: "messageMods.copyAgentWords",
            defaultMessage: "Copy what the Agent reads",
          })}
          className="-me-1"
        />
      </div>
      <AgentWords text={mods.text} notes={mods.notes} changes={mods.changes} />
      {reasons.map((reason) => (
        <p key={reason} className="text-xs break-words text-token-description-foreground">
          {reason}
        </p>
      ))}
      {leftOut.length > 0 ? (
        <p className="text-xs text-token-description-foreground">
          {intl.formatMessage(
            { id: "messageMods.leftOut", defaultMessage: "You left out {names}" },
            { names: intl.formatList(leftOut, { type: "conjunction" }) },
          )}
        </p>
      ) : null}
    </NodexPopoverContent>
  );
}

/** Says that Mods are rewriting a message, and lets the person send it as it stands. */
function RewritingStatus({
  messageId,
  rewriting,
}: {
  readonly messageId: string;
  readonly rewriting: NonNullable<AgentMessageMods["rewriting"]>;
}) {
  const intl = useIntl();
  const [skipping, setSkipping] = useState(false);
  const skip = async () => {
    setSkipping(true);
    try {
      await skipMessageRewrite(messageId);
    } catch (error) {
      setSkipping(false);
      toastFailure(
        intl.formatMessage({
          id: "messageMods.skipFailed",
          defaultMessage: "Could not send this message as it is",
        }),
        error,
        { id: "message-rewrite-skip-failed" },
      );
    }
  };
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span role="status" className="truncate">
        {intl.formatMessage(
          {
            id: "messageMods.rewriting",
            defaultMessage:
              "{count, plural, one {{names} is rewriting…} other {{names} are rewriting…}}",
          },
          {
            count: rewriting.length,
            names: intl.formatList(
              rewriting.map(({ name }) => name),
              { type: "conjunction" },
            ),
          },
        )}
      </span>
      {skipping ? null : (
        <button
          type="button"
          className="cursor-interaction shrink-0 rounded-sm text-token-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          onClick={() => void skip()}
        >
          {intl.formatMessage(
            {
              id: "messageMods.sendAsIs",
              defaultMessage: "{count, plural, one {Send without it} other {Send without them}}",
            },
            { count: rewriting.length },
          )}
        </button>
      )}
    </span>
  );
}

/** What is left to say of a message's Mods once its turn is over: nobody rewrites it any more. */
export const settledMessageMods = (mods: SentMessageMods): SentMessageMods => ({
  ...mods,
  rewriting: undefined,
});

/** Whether a message has something of its Mods to say below it. */
export const showsMessageMods = (mods: SentMessageMods | undefined): mods is SentMessageMods =>
  mods !== undefined && (mods.changes.length > 0 || (mods.rewriting?.length ?? 0) > 0);

/** What Mods did to a message the person sent, in one quiet line that opens the Agent's words. */
export function MessageModsStatus({ mods }: { readonly mods: SentMessageMods }) {
  const intl = useIntl();
  const labels = messageChangeLabels(mods.changes, intl);
  return (
    <span className="me-1 flex min-w-0 items-center gap-1.5 text-xs text-token-text-tertiary">
      <PluginsIcon aria-hidden className="icon-2xs shrink-0" />
      {labels.length > 0 ? (
        <NodexPopover>
          <NodexPopoverTrigger>
            <button
              type="button"
              className="cursor-interaction min-w-0 truncate rounded-sm hover:text-token-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-popup-open:text-token-foreground"
            >
              {labels.join(" · ")}
            </button>
          </NodexPopoverTrigger>
          <AgentWordsPopover mods={mods} />
        </NodexPopover>
      ) : null}
      {mods.rewriting?.length ? (
        <RewritingStatus messageId={mods.messageId} rewriting={mods.rewriting} />
      ) : null}
    </span>
  );
}
