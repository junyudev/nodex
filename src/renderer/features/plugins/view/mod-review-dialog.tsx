import { resolveModLocalization } from "../../../../shared/mods/localize";
import { getIntl, useIntl } from "@/lib/i18n";
import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { ActivitySpinnerIcon, ChevronRightIcon } from "@/components/shared/icons";
import { GuidanceText } from "@/features/instructions/view/guidance-text";
import {
  NodexDialog,
  NodexDialogAction,
  NodexDialogBody,
  NodexDialogContent,
  NodexDialogDescription,
  NodexDialogFooter,
  NodexDialogForm,
  NodexDialogFrame,
  NodexDialogHeader,
  NodexDialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { localPathPresentationContextQueryOptions } from "@/lib/query-options";
import { cn } from "@/lib/utils";
import { abbreviateHomeDirectory } from "../../../../shared/local-path-presentation";
import type {
  FolderPluginPreview,
  FolderPluginPreviewResult,
  ModPackagePreview,
  ModUpdateResult,
  PluginMutationResult,
  PluginRow,
  PluginSelector,
} from "../../../../shared/codex-plugin-management";
import { pluginMutationSucceeded } from "../model/mutation-result";
import { describeAgentSupport } from "../model/plugin-agent-support";
import { pluginDisplayName } from "../model/plugin-labels";
import {
  EMPTY_MOD_GIT_SOURCE,
  modGitSourceLabel,
  parseModGitSource,
  type ModGitSourceValues,
} from "../model/mod-git-source";
import { usePluginManagement, type PluginContext } from "../plugin-management";
import { modContributionLines, ModThemeSwatch } from "./mod-contributions";
import { PluginLogoTile } from "./plugin-logo";

export interface InstalledMod {
  readonly pluginId: string;
  readonly selector: PluginSelector;
}

/**
 * What a review starts from: a folder the person picks, a repository they name, or an
 * installed Mod whose source may have changed.
 */
export type ModReviewRequest =
  | { readonly kind: "folder" }
  | { readonly kind: "github" }
  | { readonly kind: "update"; readonly row: PluginRow }
  /** Installs a Developing Mod's folder as a reviewed copy, which replaces the Developing Mod. */
  | { readonly kind: "keep"; readonly folder: string };

/** A folder review opens once the person has picked the folder. */
type OpenReview =
  | Exclude<ModReviewRequest, { kind: "folder" | "keep" }>
  | { readonly kind: "folder"; readonly folder: string; readonly keeping?: true };

type ReviewState =
  | { readonly phase: "source"; readonly values: ModGitSourceValues; readonly error: string | null }
  | { readonly phase: "reading"; readonly label: string }
  | { readonly phase: "result"; readonly result: FolderPluginPreviewResult; readonly label: string }
  | { readonly phase: "failed"; readonly message: string; readonly label: string };

export const FIELD_LABEL_CLASS = "flex flex-col gap-1.5 text-sm text-token-description-foreground";
export const FIELD_CLASS =
  "min-w-0 w-full rounded-md border border-(--color-border-primary-outline) bg-(--color-background-primary-soft) px-2.5 text-sm text-token-foreground outline-none placeholder:text-tertiary focus:border-(--color-ring) disabled:cursor-not-allowed disabled:bg-text/5 disabled:text-(--color-text-secondary) aria-invalid:border-(--color-text-danger) aria-invalid:ring-2 aria-invalid:ring-(--color-text-danger)/20";

/** One label/value line of the review. Values wrap; labels hold a fixed column. */
function ReviewRow({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 py-1 text-sm leading-5">
      <dt className="text-token-description-foreground">{label}</dt>
      <dd className="m-0 min-w-0 wrap-anywhere text-token-foreground">{children}</dd>
    </div>
  );
}

/** Where a reviewed copy came from, as one line. */
function sourceLabel(source: FolderPluginPreview["source"], folder: string) {
  return source?.kind === "git" ? modGitSourceLabel(source) : folder;
}

/** What the person calls the Mod, in their language. */
export const previewName = (preview: ModPackagePreview, locale: string) =>
  resolveModLocalization(preview.mod?.localizations, locale, (entry) => entry.displayName) ??
  preview.displayName ??
  preview.name;

/** What a Mod adds and runs, in the order the person weighs it. */
export function ReviewBody({
  preview,
  sourceText,
  inPlace = false,
}: {
  readonly preview: ModPackagePreview;
  readonly sourceText: string;
  /** Nodex reads the folder as it changes, so this answer also covers what comes later. */
  readonly inPlace?: boolean;
}) {
  const intl = useIntl();
  const title = previewName(preview, intl.locale);
  const description =
    resolveModLocalization(preview.mod?.localizations, intl.locale, (entry) => entry.description) ??
    preview.description;
  const byline = [preview.version, preview.developer].filter(Boolean).join(" · ");
  const { agents, codexOnly } = describeAgentSupport(preview.agentSupport, undefined, intl);
  const contributions = modContributionLines(preview.mod, title, intl);
  const runsCode = preview.mcpServers.length > 0 || preview.hookCount > 0;
  const lines = (kind: string) => contributions.filter(({ key }) => key.startsWith(kind + ":"));
  const contributionRow = (
    kind: "message" | "background" | "view" | "command" | "system-prompt" | "theme" | "nodex",
    label: string,
  ) =>
    lines(kind).length === 0 ? null : (
      <ReviewRow label={label}>
        <ul className="flex flex-col gap-1">
          {lines(kind).map(({ key, title: name, detail, swatch, text }) => {
            const line = (
              <span className="min-w-0">
                <span className="text-token-foreground">{name}</span>{" "}
                {detail ? (
                  <span className="text-token-description-foreground">{detail}</span>
                ) : null}
              </span>
            );
            return text ? (
              <li key={key} className="min-w-0">
                <details className="group">
                  <summary className="flex cursor-interaction list-none items-start gap-1 select-none">
                    {line}
                    <ChevronRightIcon className="icon-2xs mt-1 shrink-0 text-token-description-foreground group-open:rotate-90" />
                  </summary>
                  <GuidanceText className="my-1.5 max-h-60 overflow-y-auto overscroll-contain">
                    {text}
                  </GuidanceText>
                </details>
              </li>
            ) : (
              <li key={key} className="flex min-w-0 items-center gap-2">
                {swatch ? <ModThemeSwatch theme={swatch} size="sm" /> : null}
                {line}
              </li>
            );
          })}
        </ul>
      </ReviewRow>
    );
  return (
    <>
      <div className="flex items-center gap-3">
        <PluginLogoTile source={{ logoUrl: preview.logoUrl, logoDarkUrl: null, name: title }} />
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-base font-medium text-token-foreground">{title}</span>
          <span className="truncate text-sm text-token-description-foreground">
            {byline || sourceText}
          </span>
        </div>
      </div>
      {description == null ? null : (
        <p className="line-clamp-3 text-sm text-token-text-secondary">{description}</p>
      )}
      {preview.replacesPluginId == null ? null : (
        <p className="text-sm text-token-text-secondary">
          {intl.formatMessage(
            {
              id: "plugins.folderPluginDialog.replacesInstalled",
              defaultMessage: "This replaces the installed copy of {plugin}.",
            },
            { plugin: title },
          )}
        </p>
      )}
      <dl className="flex flex-col">
        {byline ? (
          <ReviewRow
            label={intl.formatMessage({ id: "mods.review.source", defaultMessage: "From" })}
          >
            <span className="font-mono text-xs break-all text-token-description-foreground">
              {sourceText}
            </span>
          </ReviewRow>
        ) : null}
        {contributionRow(
          "message",
          intl.formatMessage({ id: "mods.review.messages", defaultMessage: "Messages" }),
        )}
        {contributionRow(
          "view",
          intl.formatMessage({ id: "mods.review.views", defaultMessage: "Views" }),
        )}
        {contributionRow(
          "command",
          intl.formatMessage({ id: "mods.review.commands", defaultMessage: "Commands" }),
        )}
        {contributionRow(
          "system-prompt",
          intl.formatMessage({
            id: "mods.review.systemPrompts",
            defaultMessage: "System prompts",
          }),
        )}
        {contributionRow(
          "theme",
          intl.formatMessage({ id: "mods.review.themes", defaultMessage: "Themes" }),
        )}
        {contributionRow(
          "background",
          intl.formatMessage({ id: "mods.review.background", defaultMessage: "Background" }),
        )}
        {contributionRow(
          "nodex",
          intl.formatMessage({
            id: "mods.contributions.getsFromNodex",
            defaultMessage: "Gets from Nodex",
          }),
        )}
        {preview.skills.length === 0 ? null : (
          <ReviewRow
            label={intl.formatMessage({
              id: "plugins.folderPluginDialog.skills",
              defaultMessage: "Skills",
            })}
          >
            {preview.skills.map((skill) => skill.name).join(", ")}
          </ReviewRow>
        )}
        {preview.mcpServers.length === 0 ? null : (
          <ReviewRow
            label={intl.formatMessage({
              id: "plugins.folderPluginDialog.runs",
              defaultMessage: "Runs",
            })}
          >
            <ul className="flex flex-col gap-1">
              {preview.mcpServers.map((server) => (
                <li key={server.key} className="min-w-0">
                  <span className="text-token-foreground">{server.key}</span>{" "}
                  <code className="font-mono text-xs break-all text-token-description-foreground">
                    {server.launch}
                  </code>
                </li>
              ))}
            </ul>
          </ReviewRow>
        )}
        {preview.hookCount === 0 ? null : (
          <ReviewRow
            label={intl.formatMessage({
              id: "plugins.folderPluginDialog.hooks",
              defaultMessage: "Hooks",
            })}
          >
            {preview.agentSupport.claudeCode
              ? intl.formatMessage(
                  {
                    id: "mods.review.claudeHookCount",
                    defaultMessage:
                      "{count, plural, one {# hook, runs in Claude Code chats} other {# hooks, run in Claude Code chats}}",
                  },
                  { count: preview.hookCount },
                )
              : intl.formatMessage(
                  {
                    id: "plugins.folderPluginDialog.hookCount",
                    defaultMessage:
                      "{count, plural, one {# hook} other {# hooks}}, reviewed in Codex before they run",
                  },
                  { count: preview.hookCount },
                )}
          </ReviewRow>
        )}
        {preview.connectedAppCount === 0 ? null : (
          <ReviewRow
            label={intl.formatMessage({
              id: "plugins.folderPluginDialog.apps",
              defaultMessage: "Apps",
            })}
          >
            {intl.formatMessage(
              {
                id: "plugins.folderPluginDialog.connectedAppCount",
                defaultMessage: "{count, plural, one {# connected app} other {# connected apps}}",
              },
              { count: preview.connectedAppCount },
            )}
          </ReviewRow>
        )}
        {preview.nodexOnly ? null : (
          <ReviewRow
            label={intl.formatMessage({
              id: "plugins.folderPluginDialog.agents",
              defaultMessage: "Agents",
            })}
          >
            {agents}
            {codexOnly == null ? null : (
              <span className="block text-token-description-foreground">{codexOnly}</span>
            )}
          </ReviewRow>
        )}
      </dl>
      {inPlace ? (
        <p className="text-sm text-token-description-foreground">
          {intl.formatMessage({
            id: "mods.review.inPlace",
            defaultMessage: "Later changes to this folder load without asking again.",
          })}
        </p>
      ) : null}
      {runsCode ? (
        <p className="text-sm text-token-description-foreground">
          {intl.formatMessage(
            {
              id: "mods.review.runsCode",
              defaultMessage:
                "{parts, select, both {Its servers and hooks run} hooks {Its hooks run} other {Its servers run}} as code on this computer{inPlace, select, true {, outside the chat’s permissions. Load} other {. Install}} Mods you trust.",
            },
            {
              inPlace: String(inPlace),
              parts:
                preview.mcpServers.length > 0 && preview.hookCount > 0
                  ? "both"
                  : preview.hookCount > 0
                    ? "hooks"
                    : "servers",
            },
          )}
        </p>
      ) : null}
      {preview.warnings.length === 0 ? null : (
        <details className="text-sm text-token-description-foreground">
          <summary className="cursor-interaction select-none hover:text-token-foreground">
            {intl.formatMessage(
              {
                id: "plugins.folderPluginDialog.warningCount",
                defaultMessage: "{count, plural, one {# warning} other {# warnings}}",
              },
              { count: preview.warnings.length },
            )}
          </summary>
          <ul className="mt-1 flex list-disc flex-col gap-0.5 ps-5">
            {preview.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** Repository, optional branch or tag, optional folder: what to check out for review. */
function GitHubSourceFields({
  values,
  error,
  onChange,
}: {
  readonly values: ModGitSourceValues;
  readonly error: string | null;
  readonly onChange: (values: ModGitSourceValues) => void;
}) {
  const intl = useIntl();
  // A pasted GitHub tree link already names its branch and folder; show them as the defaults.
  const linked = parseModGitSource({ ...values, ref: "", subdirectory: "" });
  const field = (name: keyof ModGitSourceValues) => ({
    value: values[name],
    onChange: (event: { target: { value: string } }) =>
      onChange({ ...values, [name]: event.target.value }),
  });
  return (
    <>
      <label className={FIELD_LABEL_CLASS} htmlFor="mod-git-repository">
        {intl.formatMessage({ id: "mods.review.repository", defaultMessage: "Repository" })}
        <input
          id="mod-git-repository"
          type="text"
          // The repository is the only required field.
          autoFocus
          spellCheck={false}
          aria-invalid={error != null}
          aria-describedby={error == null ? undefined : "mod-git-repository-error"}
          placeholder={intl.formatMessage({
            id: "mods.review.repositoryPlaceholder",
            defaultMessage: "owner/repo or a Git URL",
          })}
          className={cn(FIELD_CLASS, "h-9")}
          {...field("repository")}
        />
        {error == null ? null : (
          <span id="mod-git-repository-error" className="text-danger">
            {error}
          </span>
        )}
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className={FIELD_LABEL_CLASS} htmlFor="mod-git-ref">
          {intl.formatMessage({ id: "mods.review.ref", defaultMessage: "Branch or tag" })}
          <input
            id="mod-git-ref"
            type="text"
            spellCheck={false}
            placeholder={
              linked?.ref ??
              intl.formatMessage({
                id: "mods.review.refPlaceholder",
                defaultMessage: "Default branch",
              })
            }
            className={cn(FIELD_CLASS, "h-9")}
            {...field("ref")}
          />
        </label>
        <label className={FIELD_LABEL_CLASS} htmlFor="mod-git-folder">
          {intl.formatMessage({ id: "mods.review.folder", defaultMessage: "Folder" })}
          <input
            id="mod-git-folder"
            type="text"
            spellCheck={false}
            placeholder={
              linked?.subdirectory ??
              intl.formatMessage({
                id: "mods.review.folderPlaceholder",
                defaultMessage: "Repository root",
              })
            }
            className={cn(FIELD_CLASS, "h-9")}
            {...field("subdirectory")}
          />
        </label>
      </div>
    </>
  );
}

/**
 * Reviews a Mod before it is installed. Nodex copies the folder or checks out the repository
 * first, so the person reviews and installs the same files; closing the dialog discards the copy.
 */
function ModReviewDialog({
  context,
  request,
  onDone,
  onInstalled,
}: {
  readonly context: PluginContext;
  readonly request: OpenReview;
  readonly onDone: () => void;
  readonly onInstalled: (installed: InstalledMod) => void;
}) {
  const intl = useIntl();
  const management = usePluginManagement(context);
  const pathContext = useQuery(localPathPresentationContextQueryOptions()).data ?? null;
  const updating = request.kind === "update" ? pluginDisplayName(request.row, intl.locale) : null;
  const [state, setState] = useState<ReviewState>(() =>
    request.kind === "github"
      ? { phase: "source", values: EMPTY_MOD_GIT_SOURCE, error: null }
      : {
          phase: "reading",
          label:
            request.kind === "folder"
              ? abbreviateHomeDirectory(request.folder, pathContext)
              : (updating ?? ""),
        },
  );
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const staged = useRef<string | null>(null);
  const open = useRef(true);
  const started = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const settle = (result: PluginMutationResult<ModUpdateResult>, label: string) => {
    if (!pluginMutationSucceeded(result)) {
      if (open.current) setState({ phase: "failed", message: result.error.message, label });
      return;
    }
    const value = result.value;
    if (value.status === "current") {
      toast.info(
        intl.formatMessage(
          { id: "mods.review.upToDate", defaultMessage: "{name} is up to date" },
          { name: updating ?? label },
        ),
      );
      onDone();
      return;
    }
    if (value.status === "ready") {
      if (!open.current) {
        void management.discardFolder({ stagingId: value.preview.stagingId });
        return;
      }
      staged.current = value.preview.stagingId;
    }
    if (open.current) setState({ phase: "result", result: value, label });
  };

  const prepare = useEffectEvent(() => {
    if (request.kind === "github") return;
    if (request.kind === "update") {
      void management
        .updateMod({ pluginId: request.row.nativeId })
        .then((result) => settle(result, pluginDisplayName(request.row)));
      return;
    }
    const label = abbreviateHomeDirectory(request.folder, pathContext);
    void management
      .prepareFolder({ folder: request.folder })
      .then((result) => settle(result, label));
  });
  useEffect(() => {
    // A review prepares one copy, even when development mounts the dialog twice.
    if (started.current) return;
    started.current = true;
    prepare();
  }, []);

  const submitSource = (event: FormEvent) => {
    event.preventDefault();
    if (state.phase !== "source") return;
    const input = parseModGitSource(state.values);
    if (input == null) {
      setState({
        ...state,
        error: intl.formatMessage({
          id: "mods.review.invalidRepository",
          defaultMessage: "Enter owner/repo, a GitHub link, or an HTTPS or SSH Git URL.",
        }),
      });
      return;
    }
    const label = modGitSourceLabel(input);
    setState({ phase: "reading", label });
    void management.prepareGit(input).then((result) => settle(result, label));
  };

  const close = () => {
    if (installing) return;
    if (staged.current != null) void management.discardFolder({ stagingId: staged.current });
    staged.current = null;
    onDone();
  };

  const install = async (preview: FolderPluginPreview) => {
    setInstalling(true);
    setInstallError(null);
    const result = await management.installFolder({ stagingId: preview.stagingId });
    setInstalling(false);
    if (!pluginMutationSucceeded(result)) {
      // The reviewed copy stays staged, so the person can try again or cancel.
      setInstallError(result.error.message);
      return;
    }
    staged.current = null;
    const currentIntl = getIntl();
    const name = previewName(preview, currentIntl.locale);
    toast.success(
      updating
        ? currentIntl.formatMessage(
            { id: "mods.review.updated", defaultMessage: "{name} updated" },
            { name },
          )
        : currentIntl.formatMessage(
            { id: "plugins.folderPluginDialog.installed", defaultMessage: "{name} Mod installed" },
            { name },
          ),
    );
    onInstalled(result.value);
    onDone();
  };

  const preview =
    state.phase === "result" && state.result.status === "ready" ? state.result.preview : null;
  const rejected = state.phase === "result" && state.result.status === "rejected";
  const title = rejected
    ? intl.formatMessage({
        id: "plugins.folderPluginDialog.invalidFolder",
        defaultMessage: "This folder isn’t a Mod",
      })
    : state.phase === "failed"
      ? intl.formatMessage({
          id: "plugins.folderPluginDialog.addFailed",
          defaultMessage: "Couldn’t add this Mod",
        })
      : request.kind === "folder" && request.keeping
        ? intl.formatMessage(
            { id: "mods.review.keepTitle", defaultMessage: "Keep {name}" },
            {
              name: preview
                ? previewName(preview, intl.locale)
                : "label" in state
                  ? state.label
                  : "",
            },
          )
        : updating
          ? intl.formatMessage(
              { id: "mods.review.updateTitle", defaultMessage: "Update {name}" },
              { name: updating },
            )
          : request.kind === "github"
            ? intl.formatMessage({
                id: "mods.review.githubTitle",
                defaultMessage: "Add Mod from GitHub",
              })
            : intl.formatMessage({
                id: "plugins.folderPluginDialog.addTitle",
                defaultMessage: "Add Mod from folder",
              });

  const body =
    state.phase === "source" ? (
      <GitHubSourceFields
        values={state.values}
        error={state.error}
        onChange={(values) => setState({ phase: "source", values, error: null })}
      />
    ) : state.phase === "reading" ? (
      <div
        role="status"
        className="flex items-center gap-2 py-6 text-sm text-token-description-foreground"
      >
        <ActivitySpinnerIcon className="icon-xs" />
        {intl.formatMessage(
          { id: "plugins.folderPluginDialog.reading", defaultMessage: "Reading {folder}" },
          { folder: updating ?? state.label },
        )}
      </div>
    ) : preview != null ? (
      <>
        <ReviewBody
          preview={preview}
          sourceText={sourceLabel(
            preview.source,
            abbreviateHomeDirectory(preview.folder, pathContext),
          )}
        />
        {installError == null ? null : (
          <p role="alert" className="text-sm text-danger">
            {installError}
          </p>
        )}
      </>
    ) : (
      <div className="flex flex-col gap-2 text-sm">
        <span className="font-mono text-xs break-all text-token-description-foreground">
          {updating ?? state.label}
        </span>
        {state.phase === "failed" ? (
          <p role="alert" className="text-danger">
            {state.message}
          </p>
        ) : state.result.status === "rejected" ? (
          <ul className="flex list-disc flex-col gap-0.5 ps-5 text-token-foreground">
            {state.result.reasons.map((reason, index) => (
              <li key={index}>{reason}</li>
            ))}
          </ul>
        ) : null}
      </div>
    );

  const cancelLabel =
    preview == null && (state.phase === "result" || state.phase === "failed")
      ? intl.formatMessage({ id: "plugins.folderPluginDialog.close", defaultMessage: "Close" })
      : intl.formatMessage({ id: "plugins.folderPluginDialog.cancel", defaultMessage: "Cancel" });
  const footer = (
    <NodexDialogFooter>
      <NodexDialogAction disabled={installing} onClick={close}>
        {cancelLabel}
      </NodexDialogAction>
      {state.phase === "source" ? (
        <NodexDialogAction
          tone="primary"
          type="submit"
          disabled={state.values.repository.trim().length === 0}
        >
          {intl.formatMessage({ id: "mods.review.continue", defaultMessage: "Continue" })}
        </NodexDialogAction>
      ) : preview == null ? null : (
        <NodexDialogAction
          tone="primary"
          disabled={installing}
          aria-busy={installing || undefined}
          onClick={() => void install(preview)}
        >
          {installing
            ? intl.formatMessage({
                id: "plugins.folderPluginDialog.installing",
                defaultMessage: "Installing",
              })
            : updating
              ? intl.formatMessage({ id: "mods.review.update", defaultMessage: "Update" })
              : intl.formatMessage({
                  id: "plugins.folderPluginDialog.install",
                  defaultMessage: "Install",
                })}
        </NodexDialogAction>
      )}
    </NodexDialogFooter>
  );
  const header = (
    <NodexDialogHeader>
      <NodexDialogTitle>{title}</NodexDialogTitle>
      {state.phase === "source" ? (
        <NodexDialogDescription>
          {intl.formatMessage({
            id: "mods.review.githubDescription",
            defaultMessage:
              "Nodex checks out the repository and shows what the Mod adds before you install it.",
          })}
        </NodexDialogDescription>
      ) : null}
    </NodexDialogHeader>
  );

  return (
    <NodexDialog
      open
      disablePointerDismissal={installing}
      onOpenChange={(next, details) => {
        if (installing) {
          details.cancel();
          return;
        }
        if (!next) close();
      }}
    >
      <NodexDialogContent showCloseButton={!installing}>
        {state.phase === "source" ? (
          <NodexDialogForm onSubmit={submitSource}>
            {header}
            <NodexDialogBody className="gap-3">{body}</NodexDialogBody>
            {footer}
          </NodexDialogForm>
        ) : (
          <NodexDialogFrame>
            {header}
            <NodexDialogBody className="gap-3">{body}</NodexDialogBody>
            {footer}
          </NodexDialogFrame>
        )}
      </NodexDialogContent>
    </NodexDialog>
  );
}

const ModReviewContext = createContext<((request: ModReviewRequest) => void) | null>(null);

/**
 * Owns the one Mod review Customize can show at a time. Adding from a folder or GitHub and
 * updating an installed Mod all start here.
 */
export function ModReviewProvider({
  context,
  onInstalled,
  children,
}: {
  readonly context: PluginContext;
  readonly onInstalled: (installed: InstalledMod) => void;
  readonly children: ReactNode;
}) {
  const { pickFolder } = usePluginManagement(context);
  const [active, setActive] = useState<{
    readonly id: number;
    readonly request: OpenReview;
  } | null>(null);
  const start = useCallback(
    (request: ModReviewRequest) => {
      const show = (open: OpenReview) =>
        setActive((current) => ({ id: (current?.id ?? 0) + 1, request: open }));
      if (request.kind === "keep") {
        show({ kind: "folder", folder: request.folder, keeping: true });
        return;
      }
      if (request.kind !== "folder") {
        show(request);
        return;
      }
      void pickFolder().then((folder) => {
        if (folder != null) show({ kind: "folder", folder });
      });
    },
    [pickFolder],
  );
  return (
    <ModReviewContext.Provider value={start}>
      {children}
      {active == null ? null : (
        <ModReviewDialog
          key={active.id}
          context={context}
          request={active.request}
          onDone={() => setActive(null)}
          onInstalled={onInstalled}
        />
      )}
    </ModReviewContext.Provider>
  );
}

/** Starts a Mod review. Outside Customize there is nowhere to show one, so it does nothing. */
export function useModReview(): (request: ModReviewRequest) => void {
  return useContext(ModReviewContext) ?? (() => {});
}
