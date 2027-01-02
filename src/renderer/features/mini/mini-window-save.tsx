import { useIntl, type IntlShape } from "@/lib/i18n";
import { motion } from "motion/react";
import { useState, type ReactNode } from "react";
import {
  ActivitySpinnerIcon,
  CheckmarkIcon,
  CloseIcon,
  ComposerAppshotIcon,
  PermissionFullAccessWarningIcon,
} from "@/components/shared/icons";
import { useSaveWindowCommand } from "@/lib/use-mini-settings";
import { cn } from "@/lib/utils";
import type {
  MiniWindowSave,
  MiniWindowSaveAction,
  WindowSavePermission,
} from "../../../shared/mini";
import { usePausableTimeout } from "../readback/readback-timing";
import { MINI_FADE, MINI_STACK_SPRING } from "./mini-motion";
import { CENTERED_ON_DOCK, MINI_SURFACE_CLASS } from "./mini-surface";

/** How long each outcome stays unless the pointer rests on it; the others wait to be answered. */
const VISIBLE_MS = { saved: 6_000, explained: 12_000 } as const;

const ACTION_CLASS =
  "cursor-interaction inline-flex h-7 shrink-0 items-center rounded-full px-2.5 text-xs text-token-foreground hover:bg-token-foreground/[0.08]";

interface WindowSaveView {
  readonly glyph: ReactNode;
  readonly title: string;
  readonly detail: string;
  /** More to know than one line holds. */
  readonly explains: boolean;
  readonly picture: string | null;
  readonly actions: readonly {
    readonly action: MiniWindowSaveAction | "open";
    readonly label: string;
  }[];
  /** Null stays until the person answers it. */
  readonly visibleMs: number | null;
}

/**
 * How saving the window in front of the person to the Inbox stands: that it is under way, that it
 * is in the Inbox with a way back, or what stopped it and what to do about that. It sits over the
 * app the person is still working in, so an outcome that needs nothing leaves by itself.
 */
export function MiniWindowSaveNotice({
  save,
  onAct,
  onOpen,
}: {
  readonly save: MiniWindowSave;
  readonly onAct: (action: MiniWindowSaveAction) => void;
  readonly onOpen: () => void;
}) {
  const intl = useIntl();
  const shortcut = useSaveWindowCommand().shortcut?.label ?? null;
  const [hovered, setHovered] = useState(false);
  const view = windowSaveView(save, shortcut, intl);
  return (
    <motion.div
      className={cn(CENTERED_ON_DOCK, "w-[360px] max-w-[calc(100vw-24px)] shrink-0")}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={MINI_FADE}
    >
      <motion.div
        role="status"
        data-mini-drawn
        data-mini-content
        data-mini-window-save={save.kind}
        initial={{ scale: 0.94 }}
        animate={{ scale: 1 }}
        transition={MINI_STACK_SPRING}
        className={cn(
          "flex min-h-[52px] items-center gap-2.5 rounded-2xl py-2 pr-2 pl-2.5",
          MINI_SURFACE_CLASS,
        )}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {view.picture ? (
          <img
            src={view.picture}
            alt=""
            draggable={false}
            className="h-9 w-12 shrink-0 rounded-md object-cover object-top ring-[0.5px] ring-token-border"
          />
        ) : (
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-token-foreground/[0.05] text-token-text-secondary">
            <ComposerAppshotIcon />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[13px] leading-[1.35] font-medium">
            {view.glyph}
            <span className={view.explains ? "text-pretty" : "truncate"}>{view.title}</span>
          </div>
          <div
            className={cn(
              "text-xs leading-[1.35] text-token-text-secondary",
              view.explains ? "text-pretty" : "truncate",
            )}
          >
            {view.detail}
          </div>
        </div>
        <div className="flex shrink-0 items-center">
          {view.actions.map(({ action, label }) => (
            <button
              key={action}
              type="button"
              className={ACTION_CLASS}
              onClick={() => (action === "open" ? onOpen() : onAct(action))}
            >
              {label}
            </button>
          ))}
          {save.kind === "saving" || save.kind === "saved" ? null : (
            <button
              type="button"
              aria-label={intl.formatMessage({
                id: "mini.windowSave.dismiss",
                defaultMessage: "Dismiss",
              })}
              className="cursor-interaction flex size-7 items-center justify-center rounded-full text-token-text-secondary hover:bg-token-foreground/[0.08] hover:text-token-foreground"
              onClick={() => onAct("dismiss")}
            >
              <CloseIcon className="icon-2xs" />
            </button>
          )}
        </div>
      </motion.div>
      {view.visibleMs === null ? null : (
        <Expiry
          key={`${save.id}:${save.kind}`}
          after={view.visibleMs}
          paused={hovered}
          onExpire={() => onAct("dismiss")}
        />
      )}
    </motion.div>
  );
}

/** Each outcome gets its own full time, though one surface tells them all. */
function Expiry({
  after,
  paused,
  onExpire,
}: {
  readonly after: number;
  readonly paused: boolean;
  readonly onExpire: () => void;
}) {
  usePausableTimeout(after, paused, onExpire);
  return null;
}

function windowSaveView(
  save: MiniWindowSave,
  shortcut: string | null,
  intl: IntlShape,
): WindowSaveView {
  const warning = (
    <PermissionFullAccessWarningIcon className="icon-xs shrink-0 text-warning" aria-hidden />
  );
  const explained = {
    glyph: warning,
    explains: true,
    picture: null,
    actions: [],
    visibleMs: VISIBLE_MS.explained,
  } as const;
  switch (save.kind) {
    case "saving":
      return {
        glyph: <ActivitySpinnerIcon className="icon-2xs shrink-0 text-token-text-secondary" />,
        title: intl.formatMessage({
          id: "mini.windowSave.saving",
          defaultMessage: "Saving window…",
        }),
        detail: save.appName,
        explains: false,
        picture: null,
        actions: [],
        visibleMs: null,
      };
    case "saved": {
      const permission = save.missing?.permission ?? null;
      return {
        glyph: <CheckmarkIcon className="icon-2xs shrink-0 text-token-charts-green" />,
        title: intl.formatMessage({ id: "mini.notice.saved", defaultMessage: "Saved to Inbox" }),
        detail: save.missing ? missingDetail(save.missing, intl) : save.title,
        explains: save.missing !== null,
        picture: save.picture,
        actions: [
          permission
            ? { action: "allow", label: allowLabel(intl) }
            : {
                action: "undo",
                label: intl.formatMessage({
                  id: "inbox.useInboxActions.undo",
                  defaultMessage: "Undo",
                }),
              },
          {
            action: "open",
            label: intl.formatMessage({ id: "mini.notice.open", defaultMessage: "Open" }),
          },
        ],
        visibleMs: save.missing ? VISIBLE_MS.explained : VISIBLE_MS.saved,
      };
    }
    case "kept":
      return {
        ...explained,
        title: intl.formatMessage({
          id: "mini.windowSave.kept",
          defaultMessage: "Not in the Inbox yet",
        }),
        detail: intl.formatMessage({
          id: "mini.windowSave.keptDetail",
          defaultMessage: "This window is kept on this computer, and Nodex keeps trying.",
        }),
        picture: save.picture,
        actions: [
          {
            action: "retry",
            label: intl.formatMessage({ id: "mini.start.retry", defaultMessage: "Try again" }),
          },
        ],
        visibleMs: null,
      };
    case "needs-permission":
      return {
        ...explained,
        title:
          save.permission === "screen-recording"
            ? intl.formatMessage({
                id: "mini.windowSave.needsScreenRecording",
                defaultMessage: "Can’t see this window",
              })
            : intl.formatMessage({
                id: "mini.windowSave.needsAccessibility",
                defaultMessage: "Can’t read this window",
              }),
        detail: permissionDetail(save.permission, intl),
        actions: [{ action: "allow", label: allowLabel(intl) }],
      };
    case "failed":
      return { ...explained, ...failure(save.reason, shortcut, intl) };
  }
}

const allowLabel = (intl: IntlShape): string =>
  intl.formatMessage({ id: "mini.windowSave.allow", defaultMessage: "Allow…" });

const permissionDetail = (permission: WindowSavePermission, intl: IntlShape): string =>
  permission === "screen-recording"
    ? intl.formatMessage({
        id: "mini.windowSave.screenRecordingDetail",
        defaultMessage:
          "Allow Screen Recording in System Settings. Nodex looks at a window only when you save it.",
      })
    : intl.formatMessage({
        id: "mini.windowSave.accessibilityDetail",
        defaultMessage:
          "Allow Accessibility in System Settings. Nodex reads a window only when you save it.",
      });

const missingDetail = (
  { part, permission }: NonNullable<Extract<MiniWindowSave, { kind: "saved" }>["missing"]>,
  intl: IntlShape,
): string => {
  if (part === "picture")
    return permission
      ? intl.formatMessage({
          id: "mini.windowSave.textOnlyPermission",
          defaultMessage: "Text only. Its picture needs Screen Recording.",
        })
      : intl.formatMessage({
          id: "mini.windowSave.textOnly",
          defaultMessage: "Text only. This window’s picture couldn’t be taken.",
        });
  return permission
    ? intl.formatMessage({
        id: "mini.windowSave.pictureOnlyPermission",
        defaultMessage: "Picture only. Its text needs Accessibility.",
      })
    : intl.formatMessage({
        id: "mini.windowSave.pictureOnly",
        defaultMessage: "Picture only. This app doesn’t share its text.",
      });
};

function failure(
  reason: Extract<MiniWindowSave, { kind: "failed" }>["reason"],
  shortcut: string | null,
  intl: IntlShape,
): Pick<WindowSaveView, "title" | "detail"> {
  switch (reason) {
    case "nodex-in-front":
      return {
        title: intl.formatMessage({
          id: "mini.windowSave.nodexInFront",
          defaultMessage: "Nodex is in front",
        }),
        detail: shortcut
          ? intl.formatMessage(
              {
                id: "mini.windowSave.nodexInFrontShortcut",
                defaultMessage: "Switch to the window you want to save, then press {shortcut}.",
              },
              { shortcut },
            )
          : intl.formatMessage({
              id: "mini.windowSave.switchWindow",
              defaultMessage: "Switch to the window you want to save, then try again.",
            }),
      };
    case "no-window":
      return {
        title: intl.formatMessage({
          id: "mini.windowSave.noWindow",
          defaultMessage: "No window to save",
        }),
        detail: intl.formatMessage({
          id: "mini.windowSave.switchWindow",
          defaultMessage: "Switch to the window you want to save, then try again.",
        }),
      };
    case "unreadable":
      return {
        title: intl.formatMessage({
          id: "mini.windowSave.unreadable",
          defaultMessage: "Couldn’t read this window",
        }),
        detail: intl.formatMessage({
          id: "mini.windowSave.unreadableDetail",
          defaultMessage: "It gave no picture or text, so nothing was saved.",
        }),
      };
    case "not-kept":
      return {
        title: intl.formatMessage({
          id: "mini.windowSave.notKept",
          defaultMessage: "Couldn’t save this window",
        }),
        detail: intl.formatMessage({
          id: "mini.windowSave.notKeptDetail",
          defaultMessage: "Check that this computer has free space, then save it again.",
        }),
      };
  }
}
