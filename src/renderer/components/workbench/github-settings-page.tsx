import type { ReactNode } from "react";
import { useLinkOpeningSettings } from "@/lib/link-opening-settings";
import { settingsMessages } from "./workbench-settings-search-catalog";
import { defineMessage, useIntl } from "@/lib/i18n";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SourceRepositoryHealth,
  SourcesSettingsSnapshot,
  UpdateSourceSettingsInput,
} from "../../../shared/sources";
import { createBoundedOperationId } from "../../../shared/operation-identity";
import { connectGitHubSource, readSourcesSettings, updateSourcesSettings } from "@/lib/sources";
import { retryInboxProblem } from "@/lib/inbox-runtime";
import { NodexButton, NodexSwitch } from "@/components/ui/button";
import {
  NodexCheckbox,
  NodexSettingsPageSurface,
  NodexSettingsRow,
  NodexSettingsSection,
} from "@/components/ui/settings";
const queryKey = ["sources-settings"] as const;
const discoveryLabels = {
  assigned: defineMessage({ id: "settings.github.assignedToMe", defaultMessage: "Assigned to me" }),
  review_requests: defineMessage({
    id: "settings.github.reviewRequests",
    defaultMessage: "Review requests",
  }),
  mentions: defineMessage({ id: "settings.github.mentions", defaultMessage: "Mentions" }),
} as const;
const elapsedUnits = [
  { unit: "minute", size: 60_000, limit: 3_600_000 },
  { unit: "hour", size: 3_600_000, limit: 86_400_000 },
  { unit: "day", size: 86_400_000, limit: Infinity },
] as const;
/** One repository's polling health, relative to the Host's clock when it was read. */
function RepositoryHealthText({
  health,
  readAtMs,
}: {
  health: SourceRepositoryHealth;
  readAtMs: number;
}) {
  const intl = useIntl();
  const when = (atMs: number) => {
    const elapsed = Math.max(0, readAtMs - atMs);
    const unit = elapsedUnits.find((entry) => elapsed < entry.limit) ?? elapsedUnits[2];
    return elapsed < 60_000
      ? intl.formatRelativeTime(0, "second", { numeric: "auto" })
      : intl.formatRelativeTime(-Math.floor(elapsed / unit.size), unit.unit, { numeric: "auto" });
  };
  const { lastSuccessAtMs, consecutiveFailures, problem } = health;
  if (consecutiveFailures > 0)
    return (
      <span className="text-warning">
        {lastSuccessAtMs
          ? intl.formatMessage(
              {
                id: "settings.github.repositoryFailing",
                defaultMessage: "Couldn’t be checked · last checked {when}",
              },
              { when: when(lastSuccessAtMs) },
            )
          : intl.formatMessage({
              id: "settings.github.repositoryNeverChecked",
              defaultMessage: "Couldn’t be checked yet",
            })}
      </span>
    );
  if (!lastSuccessAtMs)
    return intl.formatMessage({
      id: "settings.github.waitingForFirstPoll",
      defaultMessage: "Waiting for first check",
    });
  const checked = intl.formatMessage(
    { id: "settings.github.repositoryChecked", defaultMessage: "Checked {when}" },
    { when: when(lastSuccessAtMs) },
  );
  const thread = problem?.evidence;
  const number =
    thread && typeof thread === "object" && "number" in thread ? Number(thread.number) : NaN;
  return Number.isInteger(number) ? (
    <>
      {checked} ·{" "}
      <span className="text-warning">
        {intl.formatMessage(
          {
            id: "settings.github.repositoryThreadUnreadable",
            defaultMessage: "#{number} couldn’t be read",
          },
          { number },
        )}
      </span>
    </>
  ) : (
    checked
  );
}
/** GitHub is Nodex’s Source: the account it reads, the repositories it watches, and what it finds. */
export function GitHubSettingsView({
  snapshot,
  pending,
  error,
  onConnect,
  onUpdate,
  onRetry,
  linkPreference,
}: {
  snapshot: SourcesSettingsSnapshot;
  pending: boolean;
  error: string | null;
  onConnect: () => void;
  onUpdate: (input: UpdateSourceSettingsInput) => void;
  /** Retries one repository's Problem. */
  onRetry: (problemId: string) => void;
  linkPreference?: ReactNode;
}) {
  const intl = useIntl();
  const source = snapshot.source;
  const change = (
    patch: Partial<Pick<UpdateSourceSettingsInput, "enabled" | "repositories" | "discovery">>,
  ) => {
    if (!source) return;
    onUpdate({
      sourceId: source.id,
      expectedRevision: source.revision,
      enabled: source.enabled,
      repositories: snapshot.repositories.map(({ id, enabled }) => ({ id, enabled })),
      discovery: source.config.discovery,
      ...patch,
    });
  };
  const credential = snapshot.problems.some((problem) => problem.kind === "credential_invalid");
  const unreadable = snapshot.problems.some((problem) => problem.scope.includes(":quarantine:"));
  return (
    <NodexSettingsPageSurface
      title={intl.formatMessage(settingsMessages.githubTitle)}
      subtitle={intl.formatMessage(settingsMessages.githubSubtitle)}
    >
      <NodexSettingsSection>
        <NodexSettingsRow
          label={intl.formatMessage({ id: "settings.github.account", defaultMessage: "Account" })}
          description={
            snapshot.connection === "connected" && snapshot.account
              ? intl.formatMessage(
                  { id: "settings.github.connectedAs", defaultMessage: "Connected as {login}" },
                  { login: snapshot.account.login },
                )
              : intl.formatMessage({
                  id: "settings.github.installGitHubCLIAndRunGh",
                  defaultMessage: "Install GitHub CLI and run gh auth login.",
                })
          }
        >
          <NodexButton size="toolbar" variant="secondary" disabled={pending} onClick={onConnect}>
            {snapshot.connection === "connected"
              ? source
                ? intl.formatMessage({ id: "settings.github.refresh", defaultMessage: "Refresh" })
                : intl.formatMessage({ id: "settings.github.connect", defaultMessage: "Connect" })
              : intl.formatMessage({
                  id: "settings.github.reconnect",
                  defaultMessage: "Reconnect",
                })}
          </NodexButton>
        </NodexSettingsRow>
        {source ? (
          <NodexSettingsRow
            label={intl.formatMessage({
              id: "settings.github.watchGitHub",
              defaultMessage: "Watch GitHub",
            })}
          >
            <NodexSwitch
              ariaLabel={intl.formatMessage({
                id: "settings.github.watchGitHub",
                defaultMessage: "Watch GitHub",
              })}
              checked={source.enabled}
              disabled={pending}
              onCheckedChange={(enabled) => change({ enabled })}
            />
          </NodexSettingsRow>
        ) : null}
        {linkPreference}
      </NodexSettingsSection>
      {source ? (
        <>
          <NodexSettingsSection
            title={intl.formatMessage({
              id: "settings.github.repositories",
              defaultMessage: "Repositories",
            })}
          >
            {snapshot.repositories.length ? (
              snapshot.repositories.map((repo) => (
                <NodexSettingsRow
                  key={repo.id}
                  label={repo.name}
                  description={
                    source.enabled && repo.enabled ? (
                      <RepositoryHealthText health={repo.health} readAtMs={snapshot.readAtMs} />
                    ) : undefined
                  }
                >
                  {repo.enabled && repo.health.problem?.fix === "retry" ? (
                    <NodexButton
                      size="toolbar"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => onRetry(repo.health.problem!.id)}
                    >
                      {intl.formatMessage({ id: "settings.github.retry", defaultMessage: "Retry" })}
                    </NodexButton>
                  ) : null}
                  <NodexSwitch
                    ariaLabel={intl.formatMessage(
                      { id: "settings.github.watch", defaultMessage: "Watch {name}" },
                      { name: repo.name },
                    )}
                    checked={repo.enabled}
                    disabled={pending}
                    onCheckedChange={(enabled) =>
                      change({
                        repositories: snapshot.repositories.map((r) => ({
                          id: r.id,
                          enabled: r.id === repo.id ? enabled : r.enabled,
                        })),
                      })
                    }
                  />
                </NodexSettingsRow>
              ))
            ) : (
              <p className="px-3 py-2 text-sm text-token-text-secondary">
                {intl.formatMessage({
                  id: "settings.github.addAGitRepositoryToA",
                  defaultMessage: "Add a git repository to a Project.",
                })}
              </p>
            )}
          </NodexSettingsSection>
          <NodexSettingsSection
            title={intl.formatMessage({
              id: "settings.github.discovery",
              defaultMessage: "Discovery",
            })}
          >
            {Object.entries(discoveryLabels).map(([key, label]) => (
              <NodexSettingsRow key={key} label={intl.formatMessage(label)}>
                <NodexCheckbox
                  ariaLabel={intl.formatMessage(label)}
                  checked={source.config.discovery[key as keyof typeof discoveryLabels]}
                  disabled={pending}
                  onCheckedChange={(checked) =>
                    change({ discovery: { ...source.config.discovery, [key]: checked } })
                  }
                />
              </NodexSettingsRow>
            ))}
          </NodexSettingsSection>
          {credential || unreadable || !source.enabled ? (
            <p className="px-1 text-sm text-token-text-secondary" role="status">
              {credential
                ? intl.formatMessage({
                    id: "settings.github.gitHubNeedsToReconnect",
                    defaultMessage: "GitHub needs to reconnect.",
                  })
                : unreadable
                  ? intl.formatMessage({
                      id: "settings.github.someGitHubActivityCouldNotBe",
                      defaultMessage: "Some GitHub activity could not be read.",
                    })
                  : intl.formatMessage({ id: "settings.github.paused", defaultMessage: "Paused" })}
            </p>
          ) : null}
        </>
      ) : null}
      {error ? (
        <p role="alert" className="px-1 text-sm text-token-error-foreground">
          {error}
        </p>
      ) : null}
    </NodexSettingsPageSurface>
  );
}
function GitHubLinkPreferenceRow() {
  const intl = useIntl();
  const { settings, updateSettings, isLoading } = useLinkOpeningSettings();
  const label = intl.formatMessage(settingsMessages.githubOpenThreadsInNodex);
  return (
    <NodexSettingsRow
      label={label}
      description={intl.formatMessage(settingsMessages.githubOpenThreadsInNodexDescription)}
    >
      <NodexSwitch
        ariaLabel={label}
        checked={settings.openGitHubThreadsInNodex}
        disabled={isLoading}
        onCheckedChange={(openGitHubThreadsInNodex) => {
          void updateSettings({ ...settings, openGitHubThreadsInNodex }).catch(() => undefined);
        }}
      />
    </NodexSettingsRow>
  );
}

export function GitHubSettingsPage() {
  const intl = useIntl();
  const client = useQueryClient();
  const query = useQuery({ queryKey, queryFn: readSourcesSettings, refetchInterval: 15000 });
  const mutation = useMutation({
    mutationFn: async (
      action:
        | { kind: "connect" }
        | { kind: "update"; input: UpdateSourceSettingsInput }
        | { kind: "retry"; problemId: string },
    ) => {
      if (action.kind === "connect") return await connectGitHubSource();
      if (action.kind === "update") return await updateSourcesSettings(action.input);
      return await retryInboxProblem({
        operationId: createBoundedOperationId("sources.retry-problem"),
        problemId: action.problemId,
      });
    },
    onSettled: () => client.invalidateQueries({ queryKey }),
  });
  if (!query.data)
    return (
      <NodexSettingsPageSurface
        title={intl.formatMessage(settingsMessages.githubTitle)}
        subtitle={intl.formatMessage(settingsMessages.githubSubtitle)}
      >
        <NodexSettingsSection>
          <GitHubLinkPreferenceRow />
        </NodexSettingsSection>
        <p className="text-sm text-token-text-secondary" role="status">
          {query.error
            ? intl.formatMessage({
                id: "settings.github.gitHubIsUnavailable",
                defaultMessage: "GitHub is unavailable.",
              })
            : intl.formatMessage({ id: "settings.github.loading", defaultMessage: "Loading…" })}
        </p>
      </NodexSettingsPageSurface>
    );
  return (
    <GitHubSettingsView
      snapshot={query.data}
      linkPreference={<GitHubLinkPreferenceRow />}
      pending={mutation.isPending}
      error={mutation.error?.message ?? null}
      onConnect={() => mutation.mutate({ kind: "connect" })}
      onUpdate={(input) => mutation.mutate({ kind: "update", input })}
      onRetry={(problemId) => mutation.mutate({ kind: "retry", problemId })}
    />
  );
}
