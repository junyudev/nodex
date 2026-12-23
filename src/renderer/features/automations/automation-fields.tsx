import { FormattedMessage, getIntl, useIntl, type IntlShape } from "@/lib/i18n";
import { forwardRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import {
  AutomationLoadingIcon,
  AutomationTemplateColorIcon,
  CompactChevronDownIcon,
  ConfigStatusIcon,
} from "@/components/shared/icons";
import {
  NodexDropdownItem,
  NodexDropdownMenu,
  NodexDropdownMessage,
  NodexDropdownSelectedIcon,
  NodexDropdownSeparator,
  NodexDropdownTitle,
  NodexOptionPicker,
  type NodexOptionPickerOption,
} from "@/components/ui/dropdown";
import { NodexTooltip } from "@/components/ui/tooltip";
import { useLocalEnvironmentOptions } from "@/lib/use-local-environment-queries";
import { useLibraryCatalog, useLibraryPath } from "@/lib/use-library-navigation";
import type { AutomationMode, Project, WorktreeEnvironmentOption } from "@/lib/types";
import { AUTOMATION_MODE_LABELS } from "./automation-model";
import { formatAutomationScriptInterval } from "@/lib/automation-display";
import { basename } from "@/lib/file-path";
import {
  buildWorkbenchAutomationScheduleRrule,
  formatWorkbenchAutomationScheduleModeLabel,
  formatWorkbenchAutomationScheduleTimeLabel,
  resolveWorkbenchAutomationScheduleConfig,
  updateWorkbenchAutomationScheduleConfig,
  WORKBENCH_AUTOMATION_ALL_WEEKDAYS,
  formatWorkbenchAutomationWeekdayLabel,
  type WorkbenchAutomationScheduleConfig,
  type WorkbenchAutomationScheduleIntervalStyle,
  type WorkbenchAutomationScheduleMode,
  type WorkbenchAutomationWeekdayCode,
} from "@/components/workbench/workbench-automation-schedule";
import {
  buildWorkbenchAutomationProjectOptions,
  formatWorkbenchAutomationProjectTriggerLabel,
  resolveWorkbenchAutomationProjectForRoot,
  selectWorkbenchAutomationProjectRoot,
} from "@/components/workbench/workbench-automation-project-options";

/** The trailing control of a settings row: the current value and a chevron. */
export const AUTOMATION_FIELD_TRIGGER_CLASS =
  "no-drag inline-flex h-10 min-w-0 max-w-full cursor-interaction items-center gap-1.5 rounded-xl px-2.5 text-base text-token-text-secondary outline-hidden hover:text-token-foreground hover:bg-token-foreground/5 focus-visible:ring-2 focus-visible:ring-token-focus-border data-[state=open]:bg-token-foreground/5 disabled:cursor-not-allowed disabled:opacity-40";

export function AutomationFieldRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-4 ps-4 pe-1">
      <span className="shrink-0 text-base text-token-foreground">{label}</span>
      <div className="flex min-w-0 items-center justify-end">{children}</div>
    </div>
  );
}

/** Menu triggers receive the menu's props and ref, so this forwards both to its button. */
export const AutomationFieldTrigger = forwardRef<
  HTMLButtonElement,
  Omit<ComponentPropsWithoutRef<"button">, "aria-label"> & {
    ariaLabel: string;
    pending?: boolean;
  }
>(function AutomationFieldTrigger({ ariaLabel, pending = false, children, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      {...props}
      aria-label={ariaLabel}
      className={AUTOMATION_FIELD_TRIGGER_CLASS}
    >
      <span className="min-w-0 truncate">{children}</span>
      {pending ? (
        <AutomationLoadingIcon className="icon-2xs shrink-0 text-token-text-tertiary" />
      ) : (
        <CompactChevronDownIcon className="icon-2xs shrink-0 text-token-text-tertiary" />
      )}
    </button>
  );
});

function AutomationPickerField({
  label,
  value,
  options,
  disabled,
  searchable = false,
  display,
  onValueChange,
}: {
  label: string;
  value: string;
  options: readonly NodexOptionPickerOption[];
  disabled: boolean;
  searchable?: boolean;
  display?: ReactNode;
  onValueChange: (value: string) => void;
}) {
  const intl = useIntl();
  return (
    <AutomationFieldRow label={label}>
      <NodexOptionPicker
        value={value}
        options={options}
        onValueChange={onValueChange}
        title={label}
        align="end"
        side="bottom"
        contentWidth="sm"
        contentMaxHeight="list"
        search={searchable ? "filter" : "none"}
        searchAriaLabel={intl.formatMessage(
          { id: "automations.automationFields.searchValue", defaultMessage: "Search {value1}" },
          { value1: label.toLocaleLowerCase() },
        )}
        disabled={disabled}
        triggerButton={
          <AutomationFieldTrigger ariaLabel={label} disabled={disabled}>
            {display ?? options.find((option) => option.value === value)?.label ?? value}
          </AutomationFieldTrigger>
        }
      />
    </AutomationFieldRow>
  );
}

const SCHEDULE_MODES: readonly WorkbenchAutomationScheduleMode[] = [
  "hourly",
  "daily",
  "weekdays",
  "weekly",
  "custom",
];
const SCHEDULE_TIMES = Array.from({ length: 96 }, (_, index) => {
  const minutes = index * 15;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});
const CRON_INTERVAL_MINUTES = [60, 120, 180, 240, 360, 480, 720];
const HEARTBEAT_INTERVAL_MINUTES = [5, 10, 15, 30, 60, 120, 240, 480, 720, 1_440];

function timeZoneName(timeZone: string, locale: string): string {
  const part = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "longGeneric" })
    .formatToParts(new Date())
    .find((entry) => entry.type === "timeZoneName");
  return part?.value ?? "";
}

function formatIntervalAmount(minutes: number, intl: IntlShape = getIntl()): string {
  const [amount, unit] =
    minutes % 1_440 === 0
      ? [minutes / 1_440, "day"]
      : minutes % 60 === 0
        ? [minutes / 60, "hour"]
        : [minutes, "minute"];
  return intl.formatMessage(
    {
      id: "automations.automationFields.intervalAmount",
      defaultMessage:
        "{unit, select, day {{amount, plural, one {# day} other {# days}}} hour {{amount, plural, one {# hour} other {# hours}}} other {{amount, plural, one {# minute} other {# minutes}}}}",
    },
    { amount, unit },
  );
}

function withCurrentOption(values: readonly number[], current: number): number[] {
  return values.includes(current) ? [...values] : [...values, current].toSorted((a, b) => a - b);
}

/**
 * Repeat, its day, time, or interval, and a custom rule: the rows of the schedule card. A schedule
 * switched to Custom stays Custom even when its rule happens to read as a simpler mode.
 */
export function AutomationScheduleFields({
  rrule,
  timezone,
  intervalStyle,
  disabled,
  onRruleChange,
}: {
  rrule: string;
  timezone: string;
  intervalStyle: WorkbenchAutomationScheduleIntervalStyle;
  disabled: boolean;
  onRruleChange: (rrule: string) => void;
}) {
  const intl = useIntl();
  const [customRrule, setCustomRrule] = useState<string | null>(null);
  const parsed = resolveWorkbenchAutomationScheduleConfig({ rrule, intervalStyle });
  const config: WorkbenchAutomationScheduleConfig =
    customRrule !== null && customRrule === rrule
      ? { ...parsed, mode: "custom", customRrule: rrule }
      : parsed;
  const update = (patch: Partial<WorkbenchAutomationScheduleConfig>) => {
    const next = updateWorkbenchAutomationScheduleConfig({ config, patch, intervalStyle });
    const nextRrule = buildWorkbenchAutomationScheduleRrule({ config: next, intervalStyle });
    setCustomRrule(next.mode === "custom" ? nextRrule : null);
    onRruleChange(nextRrule);
  };
  const intervalMinutes =
    intervalStyle === "heartbeat"
      ? (config.intervalMinutes ?? 30)
      : Math.max(1, config.intervalHours) * 60;
  const intervalChoices = withCurrentOption(
    intervalStyle === "heartbeat" ? HEARTBEAT_INTERVAL_MINUTES : CRON_INTERVAL_MINUTES,
    intervalMinutes,
  );
  const hasTime = config.mode === "daily" || config.mode === "weekdays" || config.mode === "weekly";
  const timeZone = timeZoneName(timezone, intl.locale);

  return (
    <>
      <AutomationPickerField
        label={intl.formatMessage({
          id: "automations.automationFields.repeat",
          defaultMessage: "Repeat",
        })}
        value={config.mode}
        disabled={disabled}
        options={SCHEDULE_MODES.map((mode) => ({
          value: mode,
          label: formatWorkbenchAutomationScheduleModeLabel(mode, intl),
        }))}
        onValueChange={(mode) => update({ mode: mode as WorkbenchAutomationScheduleMode })}
      />
      {config.mode === "hourly" ? (
        <AutomationPickerField
          label={intl.formatMessage({
            id: "automations.automationFields.every",
            defaultMessage: "Every",
          })}
          value={String(intervalMinutes)}
          disabled={disabled}
          options={intervalChoices.map((minutes) => ({
            value: String(minutes),
            label: formatIntervalAmount(minutes, intl),
          }))}
          onValueChange={(value) => {
            const minutes = Number.parseInt(value, 10);
            update(
              intervalStyle === "heartbeat"
                ? { intervalMinutes: minutes }
                : { intervalHours: Math.max(1, Math.round(minutes / 60)) },
            );
          }}
        />
      ) : null}
      {config.mode === "weekly" ? (
        <AutomationPickerField
          label={intl.formatMessage({
            id: "automations.automationFields.on",
            defaultMessage: "On",
          })}
          value={config.weekdays[0] ?? "MO"}
          disabled={disabled}
          options={WORKBENCH_AUTOMATION_ALL_WEEKDAYS.map((weekday) => ({
            value: weekday,
            label: formatWorkbenchAutomationWeekdayLabel(weekday, intl),
          }))}
          onValueChange={(weekday) =>
            update({ weekdays: [weekday as WorkbenchAutomationWeekdayCode] })
          }
        />
      ) : null}
      {hasTime ? (
        <AutomationPickerField
          label={intl.formatMessage({
            id: "automations.automationFields.time",
            defaultMessage: "Time",
          })}
          value={config.time}
          disabled={disabled}
          searchable
          options={(SCHEDULE_TIMES.includes(config.time)
            ? SCHEDULE_TIMES
            : [...SCHEDULE_TIMES, config.time].toSorted()
          ).map((time) => ({
            value: time,
            label: formatWorkbenchAutomationScheduleTimeLabel(time, intl),
          }))}
          display={[formatWorkbenchAutomationScheduleTimeLabel(config.time, intl), timeZone]
            .filter(Boolean)
            .join(" ")}
          onValueChange={(time) => update({ time })}
        />
      ) : null}
      {config.mode === "custom" ? (
        <div className="px-4 pb-3">
          <input
            aria-label={intl.formatMessage({
              id: "automations.automationFields.customRule",
              defaultMessage: "Custom rule",
            })}
            value={config.customRrule}
            disabled={disabled}
            spellCheck={false}
            placeholder="FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=9;BYMINUTE=0"
            className="h-9 w-full rounded-xl bg-token-foreground/5 px-3 font-mono text-xs text-token-foreground outline-none placeholder:text-token-text-tertiary focus-visible:ring-2 focus-visible:ring-token-focus-border"
            onChange={(event) => update({ customRrule: event.currentTarget.value })}
          />
        </div>
      ) : null}
    </>
  );
}

const SCRIPT_INTERVALS_MS = [
  30_000, 60_000, 300_000, 900_000, 1_800_000, 3_600_000, 21_600_000, 86_400_000,
];

/**
 * The command a script trigger runs, how often, and in which of the Automation's folders. Its
 * folder is chosen only when there is more than one; otherwise it runs in the first.
 */
export function AutomationScriptFields({
  command,
  intervalMs,
  workingDirectory,
  folders,
  disabled,
  onChange,
}: {
  command: string;
  intervalMs: number;
  workingDirectory: string | null;
  folders: readonly string[];
  disabled: boolean;
  onChange: (patch: {
    command?: string;
    intervalMs?: number;
    workingDirectory?: string | null;
  }) => void;
}) {
  const intl = useIntl();
  const folder =
    workingDirectory !== null && folders.includes(workingDirectory)
      ? workingDirectory
      : (folders[0] ?? "");
  return (
    <>
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <input
          aria-label={intl.formatMessage({
            id: "automations.automationFields.script",
            defaultMessage: "Script",
          })}
          value={command}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder={intl.formatMessage({
            id: "automations.automationFields.scriptPlaceholder",
            defaultMessage: "scripts/new-issues.sh",
          })}
          className="h-9 w-full rounded-xl bg-token-foreground/5 px-3 font-mono text-xs text-token-foreground outline-none placeholder:text-token-text-tertiary focus-visible:ring-2 focus-visible:ring-token-focus-border"
          onChange={(event) => onChange({ command: event.currentTarget.value })}
        />
        <span className="text-xs text-token-description-foreground">
          <FormattedMessage
            id="automations.automationFields.scriptContract"
            defaultMessage="The script runs on this computer even in Ask first. Print one JSON object with an id per line, or plain text for a single record."
          />
        </span>
      </div>
      <AutomationPickerField
        label={intl.formatMessage({
          id: "automations.automationFields.every",
          defaultMessage: "Every",
        })}
        value={String(intervalMs)}
        disabled={disabled}
        options={withCurrentOption(SCRIPT_INTERVALS_MS, intervalMs).map((interval) => ({
          value: String(interval),
          label: formatAutomationScriptInterval(interval, intl),
        }))}
        onValueChange={(value) => onChange({ intervalMs: Number.parseInt(value, 10) })}
      />
      {folders.length > 1 ? (
        <AutomationPickerField
          label={intl.formatMessage({
            id: "automations.automationFields.folder",
            defaultMessage: "Folder",
          })}
          value={folder}
          disabled={disabled}
          options={folders.map((path) => ({
            value: path,
            label: basename(path) || path,
            subText: path,
          }))}
          display={basename(folder) || folder}
          onValueChange={(workingDirectory) => onChange({ workingDirectory })}
        />
      ) : null}
    </>
  );
}

const MODE_CHOICES = ["dry_run", "ask_first", "run"] as const satisfies readonly AutomationMode[];

/** A matched condition records what would happen, waits in the Inbox or starts work. */
export function AutomationModeField({
  mode,
  disabled,
  canChooseRun,
  onModeChange,
}: {
  mode: AutomationMode;
  disabled: boolean;
  canChooseRun: boolean;
  onModeChange: (mode: AutomationMode) => void;
}) {
  const intl = useIntl();
  return (
    <AutomationPickerField
      label={intl.formatMessage({
        id: "automations.automationFields.mode",
        defaultMessage: "Mode",
      })}
      value={mode}
      disabled={disabled}
      options={MODE_CHOICES.map((value) => ({
        value,
        label: intl.formatMessage(AUTOMATION_MODE_LABELS[value]),
        disabled: value === "run" && !canChooseRun,
      }))}
      display={intl.formatMessage(AUTOMATION_MODE_LABELS[mode])}
      onValueChange={(value) => {
        if (value === "run" && !canChooseRun) return;
        onModeChange(value === "dry_run" || value === "run" ? value : "ask_first");
      }}
    />
  );
}

const NO_PAGE = "";

/** A Page chosen for every run, with its title when it is known. */
export interface AutomationStandingPage {
  readonly pageId: string | null;
  readonly title: string | null;
}

/** The title of a Page known only by its identity, such as one an Agent proposed. */
function useStandingPageTitle({ pageId, title }: AutomationStandingPage): string | null {
  const known = title?.trim() || null;
  const path = useLibraryPath(
    { kind: "page", pageId: pageId ?? "" },
    pageId !== null && known === null,
  );
  if (known) return known;
  const node = path.data?.nodes.find(
    (candidate) => candidate.kind === "page" && candidate.pageId === pageId,
  );
  return node?.title.trim() || null;
}

/** A Page every run follows or keeps up to date, chosen from the Library's Pages. */
export function AutomationPageField({
  label,
  page,
  disabled,
  onChange,
}: {
  label: string;
  page: AutomationStandingPage;
  disabled: boolean;
  onChange: (page: AutomationStandingPage) => void;
}) {
  const intl = useIntl();
  const [query, setQuery] = useState("");
  const catalog = useLibraryCatalog({
    query: query.trim() || undefined,
    kinds: ["page"],
    lifecycle: "active",
    limit: 20,
  });
  const none = intl.formatMessage({
    id: "automations.automationFields.none",
    defaultMessage: "None",
  });
  const pageOptions: NodexOptionPickerOption[] = (catalog.data?.items ?? []).flatMap((entry) =>
    entry.target.kind === "page"
      ? [
          {
            value: entry.target.pageId,
            label:
              entry.title.trim() ||
              intl.formatMessage({
                id: "automations.automationFields.untitledPage",
                defaultMessage: "Untitled",
              }),
            subText: entry.locationLabel || undefined,
          },
        ]
      : [],
  );
  const shownTitle =
    useStandingPageTitle(page) ??
    intl.formatMessage({
      id: "automations.automationFields.chosenPage",
      defaultMessage: "Chosen Page",
    });
  if (page.pageId !== null && !pageOptions.some((option) => option.value === page.pageId)) {
    pageOptions.unshift({ value: page.pageId, label: shownTitle });
  }
  return (
    <AutomationFieldRow label={label}>
      <NodexOptionPicker
        value={page.pageId ?? NO_PAGE}
        options={[{ value: NO_PAGE, label: none }, ...pageOptions]}
        onValueChange={(value) => {
          if (value === NO_PAGE) {
            onChange({ pageId: null, title: null });
            return;
          }
          const option = pageOptions.find((candidate) => candidate.value === value);
          onChange({
            pageId: value,
            title: typeof option?.label === "string" ? option.label : null,
          });
        }}
        title={label}
        align="end"
        side="bottom"
        contentWidth="workspace"
        contentMaxHeight="list"
        search="filter"
        filterOptions={false}
        onSearchChange={setQuery}
        searchPlaceholder={intl.formatMessage({
          id: "automations.automationFields.searchPages",
          defaultMessage: "Search pages",
        })}
        searchAriaLabel={intl.formatMessage({
          id: "automations.automationFields.searchPages",
          defaultMessage: "Search pages",
        })}
        disabled={disabled}
        triggerButton={
          <AutomationFieldTrigger ariaLabel={label} disabled={disabled}>
            {page.pageId === null ? none : shownTitle}
          </AutomationFieldTrigger>
        }
      />
    </AutomationFieldRow>
  );
}

export function AutomationProjectField({
  projects,
  selectedRoots,
  selectedProjectId,
  disabled,
  onSelectionChange,
}: {
  projects: readonly Project[];
  selectedRoots: readonly string[];
  selectedProjectId: string | null;
  disabled: boolean;
  onSelectionChange: (selection: { projectId: string | null; cwds: string[] }) => void;
}) {
  const intl = useIntl();
  const options = buildWorkbenchAutomationProjectOptions({
    projects,
    selectedRoots,
    selectedProjectId,
  });
  const selectedRootSet = new Set(selectedRoots);
  return (
    <AutomationFieldRow
      label={intl.formatMessage({
        id: "automations.automationFields.project",
        defaultMessage: "Project",
      })}
    >
      <NodexDropdownMenu
        align="end"
        side="bottom"
        contentWidth="workspace"
        contentMaxHeight="tall"
        disabled={disabled}
        triggerButton={
          <AutomationFieldTrigger
            ariaLabel={intl.formatMessage({
              id: "automations.automationFields.project",
              defaultMessage: "Project",
            })}
            disabled={disabled}
          >
            {formatWorkbenchAutomationProjectTriggerLabel({
              selectedRoots,
              selectedProjectId,
              options,
            })}
          </AutomationFieldTrigger>
        }
      >
        <NodexDropdownTitle>
          <FormattedMessage id="automations.automationFields.project" defaultMessage="Project" />
        </NodexDropdownTitle>
        <NodexDropdownItem
          rightSlot={
            selectedProjectId === null && selectedRoots.length === 0 ? (
              <NodexDropdownSelectedIcon />
            ) : null
          }
          onSelect={() => onSelectionChange({ projectId: null, cwds: [] })}
        >
          <FormattedMessage
            id="automations.automationFields.noProject"
            defaultMessage="No project"
          />
        </NodexDropdownItem>
        {options.length === 0 ? (
          <NodexDropdownMessage compact>
            <FormattedMessage
              id="automations.automationFields.noProjectFoldersAvailable"
              defaultMessage="No project folders available"
            />
          </NodexDropdownMessage>
        ) : (
          options.map((option) => (
            <NodexDropdownItem
              key={JSON.stringify([option.projectId, option.value])}
              disabled={option.isFallback || option.projectId === null}
              subText={option.description}
              rightSlot={
                selectedProjectId === option.projectId && selectedRootSet.has(option.value) ? (
                  <NodexDropdownSelectedIcon />
                ) : null
              }
              tooltipText={
                option.isFallback
                  ? intl.formatMessage({
                      id: "automations.automationFields.thisSavedFolderIsNot",
                      defaultMessage: "This saved folder is not in the current project list.",
                    })
                  : undefined
              }
              onSelect={(event) => {
                event.preventDefault();
                if (!option.projectId) return;
                onSelectionChange(
                  selectWorkbenchAutomationProjectRoot({
                    selectedProjectId,
                    selectedRoots,
                    projectId: option.projectId,
                    root: option.value,
                  }),
                );
              }}
            >
              {option.label}
            </NodexDropdownItem>
          ))
        )}
      </NodexDropdownMenu>
    </AutomationFieldRow>
  );
}

const DEFAULT_LOCAL_ENVIRONMENT_FILE_NAME = "environment.toml";

function environmentPathFileName(value: string): string {
  const parts = value.trim().split(/[\\/]/u).filter(Boolean);
  return parts.at(-1) ?? value.trim();
}

function environmentLabel(option: WorktreeEnvironmentOption): string {
  return option.name.trim() || environmentPathFileName(option.path);
}

/** A worktree task may start each run from one of its Project's local environments. */
export function AutomationEnvironmentField({
  projects,
  selectedRoot,
  selectedConfigPath,
  disabled,
  onSelectedConfigPathChange,
  onOpenSettings,
}: {
  projects: readonly Project[];
  selectedRoot: string;
  selectedConfigPath: string;
  disabled: boolean;
  onSelectedConfigPathChange: (configPath: string) => void;
  onOpenSettings?: (input: { projectId: string | null; configPath: string | null }) => void;
}) {
  const intl = useIntl();
  const project = resolveWorkbenchAutomationProjectForRoot({
    projects,
    root: selectedRoot,
    projectId: projects[0]?.id ?? null,
  });
  const environmentsQuery = useLocalEnvironmentOptions(project?.id ?? "", {
    enabled: project !== null,
  });
  const environments = environmentsQuery.data ?? [];
  const selectedPath = selectedConfigPath.trim();
  const selected =
    environments.find((environment) => environment.path.trim() === selectedPath) ?? null;
  const preferred =
    environments.find(
      (environment) =>
        environmentPathFileName(environment.path) === DEFAULT_LOCAL_ENVIRONMENT_FILE_NAME,
    ) ??
    environments[0] ??
    null;
  const ordered = preferred
    ? [preferred, ...environments.filter((environment) => environment !== preferred)]
    : environments;
  const loading = project !== null && environmentsQuery.isLoading;

  return (
    <AutomationFieldRow
      label={intl.formatMessage({
        id: "automations.automationFields.environment",
        defaultMessage: "Environment",
      })}
    >
      <NodexDropdownMenu
        align="end"
        side="bottom"
        contentClassName="w-64"
        disabled={disabled}
        triggerButton={
          <AutomationFieldTrigger
            ariaLabel={intl.formatMessage({
              id: "automations.automationFields.environment",
              defaultMessage: "Environment",
            })}
            disabled={disabled}
            pending={loading}
          >
            {loading
              ? intl.formatMessage({
                  id: "automations.automationFields.loading",
                  defaultMessage: "Loading…",
                })
              : selected
                ? environmentLabel(selected)
                : intl.formatMessage({
                    id: "automations.automationFields.noEnvironment",
                    defaultMessage: "No environment",
                  })}
          </AutomationFieldTrigger>
        }
      >
        <NodexDropdownTitle>
          <FormattedMessage
            id="automations.automationFields.localEnvironment"
            defaultMessage="Local environment"
          />
        </NodexDropdownTitle>
        <div className="vertical-scroll-fade-mask flex max-h-[220px] flex-col overflow-y-auto">
          {environmentsQuery.isError ? (
            <NodexDropdownMessage compact tone="error">
              <FormattedMessage
                id="automations.automationFields.errorLoadingEnvironments"
                defaultMessage="Error loading environments"
              />
            </NodexDropdownMessage>
          ) : loading ? null : (
            <>
              <NodexDropdownItem
                rightSlot={selectedPath.length === 0 ? <NodexDropdownSelectedIcon /> : null}
                onSelect={() => onSelectedConfigPathChange("")}
              >
                <FormattedMessage
                  id="automations.automationFields.noEnvironment"
                  defaultMessage="No environment"
                />
              </NodexDropdownItem>
              {ordered.map((environment) => (
                <NodexDropdownItem
                  key={environment.path}
                  leftSlot={
                    environment === preferred ? (
                      <NodexTooltip
                        tooltipContent={intl.formatMessage({
                          id: "automations.automationFields.defaultEnvironment",
                          defaultMessage: "Default environment",
                        })}
                      >
                        <span>
                          <AutomationTemplateColorIcon
                            iconName="star-app"
                            className="icon-xxs shrink-0"
                          />
                        </span>
                      </NodexTooltip>
                    ) : null
                  }
                  rightSlot={
                    selectedPath.length > 0 && environment.path.trim() === selectedPath ? (
                      <NodexDropdownSelectedIcon />
                    ) : null
                  }
                  onSelect={() => onSelectedConfigPathChange(environment.path)}
                >
                  {environmentLabel(environment)}
                </NodexDropdownItem>
              ))}
            </>
          )}
        </div>
        {onOpenSettings ? (
          <>
            <NodexDropdownSeparator />
            <NodexDropdownItem
              leftSlot={<ConfigStatusIcon className="icon-xs shrink-0" />}
              onSelect={() =>
                onOpenSettings({
                  projectId: project?.id ?? null,
                  configPath: selectedPath.length > 0 ? selectedPath : null,
                })
              }
            >
              <FormattedMessage
                id="conversation.environmentSelectorPopover.settings"
                defaultMessage="Environment settings"
              />
            </NodexDropdownItem>
          </>
        ) : null}
      </NodexDropdownMenu>
    </AutomationFieldRow>
  );
}

/** A Chat a Heartbeat can run in. */
export interface AutomationChatOption {
  readonly id: string;
  readonly title: string;
  readonly projectName: string | null;
}

export function AutomationChatField({
  chats,
  selectedChatId,
  disabled,
  onSelectedChatIdChange,
}: {
  chats: readonly AutomationChatOption[];
  selectedChatId: string;
  disabled: boolean;
  onSelectedChatIdChange: (chatId: string) => void;
}) {
  const intl = useIntl();
  const options =
    chats.some((chat) => chat.id === selectedChatId) || !selectedChatId
      ? chats
      : [
          {
            id: selectedChatId,
            title: intl.formatMessage({
              id: "automations.automationFields.selectedChat",
              defaultMessage: "Selected chat",
            }),
            projectName: null,
          },
          ...chats,
        ];
  return (
    <AutomationFieldRow
      label={intl.formatMessage({
        id: "automations.automationFields.runsIn",
        defaultMessage: "Runs in",
      })}
    >
      <NodexOptionPicker
        value={selectedChatId}
        title={intl.formatMessage({
          id: "automations.automationFields.chat",
          defaultMessage: "Chat",
        })}
        align="end"
        side="bottom"
        contentWidth="menuWide"
        contentMaxHeight="tall"
        search="filter"
        searchAriaLabel="Search chats"
        searchPlaceholder="Search chats"
        emptyMessage={intl.formatMessage({
          id: "automations.automationFields.noChatsYet",
          defaultMessage: "No chats yet",
        })}
        noResultsMessage="No matching chats"
        disabled={disabled}
        options={options.map((chat) => ({
          value: chat.id,
          label: chat.title,
          subText: chat.projectName ?? undefined,
          searchText: `${chat.title} ${chat.projectName ?? ""}`,
        }))}
        onValueChange={onSelectedChatIdChange}
        triggerButton={
          <AutomationFieldTrigger
            ariaLabel={intl.formatMessage({
              id: "automations.automationFields.chat",
              defaultMessage: "Chat",
            })}
            disabled={disabled}
          >
            {options.find((chat) => chat.id === selectedChatId)?.title ?? (
              <span className="text-token-text-tertiary">
                <FormattedMessage
                  id="automations.automationFields.selectChat"
                  defaultMessage="Select chat"
                />
              </span>
            )}
          </AutomationFieldTrigger>
        }
      />
    </AutomationFieldRow>
  );
}
