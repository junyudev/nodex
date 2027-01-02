import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { COMPOSER_FOOTER_GHOST_ICON_BUTTON_CLASS_NAME } from "@/components/composer/composer-footer-controls";
import { ActivitySpinnerIcon, PluginsIcon } from "@/components/shared/icons";
import { NodexButton, NodexSwitch } from "@/components/ui/button";
import {
  NodexPopover,
  NodexPopoverContent,
  NodexPopoverTitle,
  NodexPopoverTrigger,
} from "@/components/ui/popover";
import { NodexTooltip } from "@/components/ui/tooltip";
import { PluginAppGlyph, PluginLogoImage } from "@/features/plugins/view/plugin-logo";
import { FormattedMessage, useIntl, type IntlShape } from "@/lib/i18n";
import { messagePreviewQueryOptions } from "@/lib/plugin-app-adapter";
import { cn } from "@/lib/utils";
import type { MessageModEntry, MessagePreview } from "../../../../../shared/mods/messages";
import { messageChangeLabels } from "../../message-mods-presentation";
import type { MessageModsChoice } from "../../thread-stage-types";
import { AgentWords } from "../shared/message-mods";

function modDoes(
  { hides, rewrites }: MessageModEntry,
  intl: Pick<IntlShape, "formatMessage" | "formatList">,
) {
  return [
    ...(hides.length
      ? [
          intl.formatMessage(
            { id: "messageMods.hides", defaultMessage: "Hides {parts}" },
            { parts: intl.formatList([...hides], { type: "conjunction", style: "narrow" }) },
          ),
        ]
      : []),
    ...(rewrites
      ? [
          intl.formatMessage({
            id: "messageMods.rewrites",
            defaultMessage: "Rewrites your messages",
          }),
        ]
      : []),
  ].join(" · ");
}

function ModRow({
  mod,
  on,
  setOn,
}: {
  readonly mod: MessageModEntry;
  readonly on: boolean;
  readonly setOn: (on: boolean) => void;
}) {
  const intl = useIntl();
  return (
    <div className="flex items-center gap-2 px-2 py-1.5">
      {mod.glyphUrl ? (
        <PluginAppGlyph url={mod.glyphUrl} className="icon-sm text-token-text-secondary" />
      ) : (
        <PluginLogoImage
          source={{ logoUrl: mod.logoUrl, logoDarkUrl: null, name: mod.name }}
          className="icon-sm shrink-0 rounded-2xs"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">{mod.name}</div>
        <div className="text-xs break-words text-token-description-foreground">
          {modDoes(mod, intl)}
        </div>
      </div>
      <NodexSwitch
        size="compact"
        ariaLabel={intl.formatMessage(
          { id: "messageMods.useInChat", defaultMessage: "Use {name} in this chat" },
          { name: mod.name },
        )}
        checked={on}
        onCheckedChange={setOn}
      />
    </div>
  );
}

function PreviewResult({ preview }: { readonly preview: MessagePreview }) {
  const intl = useIntl();
  if (preview.status === "held")
    return (
      <p className="text-xs break-words whitespace-pre-line text-token-text-secondary">
        <span className="text-danger">
          <FormattedMessage id="messageMods.wouldHold" defaultMessage="This would not be sent" />
        </span>
        {preview.message ? ` · ${preview.message}` : null}
      </p>
    );
  const labels = messageChangeLabels(preview.changes, intl);
  return (
    <>
      <p className="text-xs text-token-description-foreground">
        <FormattedMessage
          id="messageMods.agentWouldRead"
          defaultMessage="What the Agent would read"
        />
      </p>
      <AgentWords text={preview.text} notes={preview.notes} changes={preview.changes} />
      <p className="pt-0.5 text-xs break-words text-token-description-foreground">
        {labels.length > 0 ? (
          labels.join(" · ")
        ) : (
          <FormattedMessage
            id="messageMods.unchanged"
            defaultMessage="Nothing changes in this message"
          />
        )}
      </p>
    </>
  );
}

/** Mounted for one draft and one choice of Mods. Unmounting stops what the Mods are doing for it. */
function DraftPreview({
  text,
  choice,
}: {
  readonly text: string;
  readonly choice: MessageModsChoice;
}) {
  const [asked, setAsked] = useState(false);
  const preview = useQuery({
    ...messagePreviewQueryOptions({
      projectId: choice.projectId,
      text,
      withoutMods: choice.without,
    }),
    enabled: asked,
  });
  return (
    <div className="flex flex-col gap-1.5 border-t-[0.5px] border-token-border px-2 py-2">
      {preview.isFetching ? (
        <p
          role="status"
          className="flex items-center gap-1.5 text-xs text-token-description-foreground"
        >
          <ActivitySpinnerIcon className="icon-2xs" />
          <FormattedMessage id="messageMods.previewing" defaultMessage="Previewing…" />
        </p>
      ) : preview.data ? (
        <PreviewResult preview={preview.data} />
      ) : (
        <div className="flex items-center justify-between gap-2">
          {preview.error ? (
            <p role="alert" className="min-w-0 text-xs break-words text-danger">
              {preview.error.message}
            </p>
          ) : (
            <p className="min-w-0 text-xs text-token-description-foreground">
              <FormattedMessage
                id="messageMods.previewHint"
                defaultMessage="See what the Agent would read"
              />
            </p>
          )}
          <NodexButton
            size="xs"
            variant="outline"
            className="shrink-0"
            onClick={() => {
              if (asked) void preview.refetch();
              else setAsked(true);
            }}
          >
            {preview.error ? (
              <FormattedMessage id="messageMods.previewAgain" defaultMessage="Try again" />
            ) : (
              <FormattedMessage id="messageMods.preview" defaultMessage="Preview" />
            )}
          </NodexButton>
        </div>
      )}
    </div>
  );
}

/** The Mods that take part in this chat's messages, a switch for each, and a preview of the draft. */
export function ComposerMessageMods({
  choice,
  draft,
}: {
  readonly choice: MessageModsChoice;
  readonly draft: string;
}) {
  const intl = useIntl();
  const [open, setOpen] = useState(false);
  const on = choice.mods.filter(({ id }) => !choice.without.includes(id));
  const state = on.length
    ? intl.formatList(
        on.map(({ name }) => name),
        { type: "conjunction", style: "narrow" },
      )
    : intl.formatMessage({ id: "messageMods.allOff", defaultMessage: "Off in this chat" });
  const text = draft.trim();
  return (
    <NodexPopover open={open} onOpenChange={setOpen}>
      <NodexTooltip
        disabled={open}
        tooltipContent={
          <span>
            <FormattedMessage id="messageMods.title" defaultMessage="Mods in your messages" />{" "}
            <span className="text-token-description-foreground">{state}</span>
          </span>
        }
      >
        <NodexPopoverTrigger>
          <button
            type="button"
            aria-label={intl.formatMessage(
              { id: "messageMods.control", defaultMessage: "Mods in your messages: {state}" },
              { state },
            )}
            className={cn(
              COMPOSER_FOOTER_GHOST_ICON_BUTTON_CLASS_NAME,
              "aria-expanded:bg-token-list-hover-background",
            )}
          >
            <PluginsIcon aria-hidden className="icon-xs" />
          </button>
        </NodexPopoverTrigger>
      </NodexTooltip>
      <NodexPopoverContent side="top" align="start" className="w-80">
        <NodexPopoverTitle className="px-2 pt-1.5 pb-0.5 text-xs font-normal text-token-description-foreground">
          <FormattedMessage id="messageMods.title" defaultMessage="Mods in your messages" />
        </NodexPopoverTitle>
        {choice.mods.map((mod) => (
          <ModRow
            key={mod.id}
            mod={mod}
            on={!choice.without.includes(mod.id)}
            setOn={(next) => choice.setOn(mod.id, next)}
          />
        ))}
        {text && on.length > 0 ? (
          <DraftPreview key={JSON.stringify([choice.without, text])} text={text} choice={choice} />
        ) : null}
      </NodexPopoverContent>
    </NodexPopover>
  );
}
