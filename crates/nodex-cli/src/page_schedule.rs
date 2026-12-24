//! When a Page happens, and what else is planned around it.
use crate::cli::MutationArgs;
use crate::content_context::ProjectSelector;
use crate::deeplink::page_url;
use crate::error::{CliError, CliErrorCode};
use crate::runtime::{
    CommandOutput, map_client_error, map_core_error, resolve_page_selector, unwrap_library,
};
use chrono::{NaiveDate, NaiveDateTime};
use clap::{Args, Subcommand, ValueEnum};
use nodex_core_contracts::library::{
    LIBRARY_CONTRACT_VERSION, LibraryIntent, LibraryRead, LibraryReadValue,
};
use nodex_core_contracts::schedule::{
    CalendarScope, PageSchedule, PageScheduleChange, PageScheduleDraft, PageScheduleEdit,
    ScheduleFrequency, ScheduleRepeat, ScheduleSlot,
};
use nodex_core_contracts::{ModuleApplyRequest, StoreEpoch};
use nodex_core_protocol::{ResponseEnvelope, client::CoreClient};

#[derive(Clone, Debug, Args, PartialEq)]
pub struct PageScheduleArgs {
    #[command(subcommand)]
    pub command: PageScheduleCommand,
}

#[derive(Clone, Debug, PartialEq, Subcommand)]
pub enum PageScheduleCommand {
    /// Show when a Page happens, including suggested times.
    Show(PageScheduleShowArgs),
    /// Give a Page its time, replacing the times planned for it.
    Set(PageScheduleSetArgs),
    /// Suggest times that the person accepts or declines on their calendar.
    Suggest(PageScheduleSuggestArgs),
    /// Take a Page off the calendar; finished occurrences stay.
    Clear(PageScheduleClearArgs),
}

#[derive(Clone, Debug, Args, PartialEq)]
pub struct PageScheduleShowArgs {
    /// Page ID, Page key, or uniquely resolvable title path.
    pub page: String,
    /// IANA time zone to show times in; defaults to this computer's.
    #[arg(long)]
    pub timezone: Option<String>,
}

#[derive(Clone, Debug, Args, PartialEq)]
pub struct PageScheduleSetArgs {
    /// Page ID, Page key, or uniquely resolvable title path.
    pub page: String,
    /// 2026-03-02, 2026-03-02/2026-03-04 or 2026-03-02T09:00/2026-03-02T10:30.
    /// Repeat the option to split the work into sittings.
    #[arg(long, required = true, value_name = "WHEN", value_parser = parse_when)]
    pub at: Vec<ScheduleSlot>,
    /// Repeat the one time given.
    #[arg(long)]
    pub repeat: Option<RepeatEvery>,
    /// Last day the schedule may repeat on.
    #[arg(long, value_name = "YYYY-MM-DD", requires = "repeat")]
    pub until: Option<String>,
    /// Remind this many minutes before the start; an all-day time counts from 09:00.
    #[arg(long, value_name = "MINUTES")]
    pub remind: Vec<u32>,
    /// IANA time zone of --at; defaults to this computer's.
    #[arg(long)]
    pub timezone: Option<String>,
    #[command(flatten)]
    pub mutation: MutationArgs,
}

#[derive(Clone, Debug, Args, PartialEq)]
pub struct PageScheduleSuggestArgs {
    /// Page ID, Page key, or uniquely resolvable title path.
    pub page: String,
    /// 2026-03-02, 2026-03-02/2026-03-04 or 2026-03-02T09:00/2026-03-02T10:30.
    /// Repeat the option to suggest several sittings.
    #[arg(long, required = true, value_name = "WHEN", value_parser = parse_when)]
    pub at: Vec<ScheduleSlot>,
    /// Why this time, in one short sentence.
    #[arg(long)]
    pub note: Option<String>,
    /// IANA time zone of --at; defaults to this computer's.
    #[arg(long)]
    pub timezone: Option<String>,
    #[command(flatten)]
    pub mutation: MutationArgs,
}

#[derive(Clone, Debug, Args, PartialEq)]
pub struct PageScheduleClearArgs {
    /// Page ID, Page key, or uniquely resolvable title path.
    pub page: String,
    #[command(flatten)]
    pub mutation: MutationArgs,
}

#[derive(Clone, Debug, Args, PartialEq)]
pub struct CalendarArgs {
    /// First day to show.
    #[arg(long, value_name = "YYYY-MM-DD")]
    pub from: String,
    /// Last day to show, included.
    #[arg(long, value_name = "YYYY-MM-DD")]
    pub to: String,
    /// Include Pages assigned to other people.
    #[arg(long)]
    pub everyone: bool,
    /// Show the Pages of one Database View, placed the way it places them.
    #[arg(long, value_name = "VIEW_ID", conflicts_with = "everyone")]
    pub view: Option<String>,
    /// IANA time zone to show times in; defaults to this computer's.
    #[arg(long)]
    pub timezone: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, ValueEnum)]
pub enum RepeatEvery {
    Daily,
    /// Monday to Friday.
    Weekdays,
    Weekly,
    Monthly,
    Yearly,
}

impl RepeatEvery {
    fn rule(self, until: Option<String>) -> ScheduleRepeat {
        let (frequency, weekdays) = match self {
            Self::Daily => (ScheduleFrequency::Daily, vec![]),
            Self::Weekdays => (ScheduleFrequency::Weekly, vec![1, 2, 3, 4, 5]),
            Self::Weekly => (ScheduleFrequency::Weekly, vec![]),
            Self::Monthly => (ScheduleFrequency::Monthly, vec![]),
            Self::Yearly => (ScheduleFrequency::Yearly, vec![]),
        };
        ScheduleRepeat {
            frequency,
            interval: 1,
            weekdays,
            until,
        }
    }
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(crate) struct PageScheduleResult {
    page_id: String,
    url: String,
    schedule: Option<PageSchedule>,
}

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(crate) struct PageScheduleReceipt {
    operation_id: String,
    duplicate: bool,
    page_id: String,
    url: String,
    schedule: Option<PageSchedule>,
    #[serde(skip_serializing_if = "Option::is_none")]
    commit: Option<nodex_core_contracts::library::LibraryCommitValue>,
}

/// Reads a place on the calendar: whole days, or a time with its end.
pub(crate) fn parse_when(value: &str) -> Result<ScheduleSlot, String> {
    let expected =
        "use YYYY-MM-DD, YYYY-MM-DD/YYYY-MM-DD or YYYY-MM-DDTHH:MM/YYYY-MM-DDTHH:MM".to_owned();
    let (start, end) = value.split_once('/').unwrap_or((value, value));
    let day = |text: &str| NaiveDate::parse_from_str(text, "%Y-%m-%d").ok();
    let time = |text: &str| NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M").ok();
    let length = match (day(start), day(end), time(start), time(end)) {
        (Some(first), Some(last), ..) => (last - first).num_days() + 1,
        (_, _, Some(start), Some(end)) => (end - start).num_minutes(),
        _ => return Err(expected),
    };
    let length = u32::try_from(length).ok().filter(|length| *length > 0);
    let length = length.ok_or("the end must be after the start")?;
    Ok(ScheduleSlot {
        start: start.to_owned(),
        length,
    })
}

/// Times belong to the clock of whoever runs the command, wherever Core runs.
fn reader_zone(named: Option<String>) -> Option<String> {
    named.or_else(|| iana_time_zone::get_timezone().ok())
}

/// The schedule a new Page starts with, on this computer's clock.
pub(crate) fn draft(slot: ScheduleSlot) -> PageScheduleDraft {
    PageScheduleDraft {
        slot,
        repeat: None,
        reminders: vec![],
        zone: reader_zone(None),
    }
}

pub(crate) fn execute(
    client: &CoreClient,
    projects: &ProjectSelector,
    command: PageScheduleCommand,
) -> Result<CommandOutput, CliError> {
    match command {
        PageScheduleCommand::Show(arguments) => show(client, projects, arguments),
        PageScheduleCommand::Set(arguments) => {
            if arguments.repeat.is_some() && arguments.at.len() > 1 {
                return Err(CliError::new(
                    CliErrorCode::InvalidInput,
                    "--repeat takes one --at",
                ));
            }
            let mut slots = arguments.at.into_iter();
            let slot = slots.next().ok_or_else(|| internal("--at is required"))?;
            let repeat = arguments.repeat.map(|every| every.rule(arguments.until));
            let mut changes = vec![PageScheduleChange::Set { slot, repeat }];
            changes.extend(slots.map(|slot| PageScheduleChange::AddOccurrence { slot }));
            if !arguments.remind.is_empty() {
                changes.push(PageScheduleChange::SetReminders {
                    reminders: arguments.remind,
                });
            }
            change(
                client,
                projects,
                &arguments.page,
                changes,
                arguments.timezone,
                arguments.mutation,
            )
        }
        PageScheduleCommand::Suggest(arguments) => change(
            client,
            projects,
            &arguments.page,
            vec![PageScheduleChange::Propose {
                slots: arguments.at,
                note: arguments.note,
            }],
            arguments.timezone,
            arguments.mutation,
        ),
        PageScheduleCommand::Clear(arguments) => change(
            client,
            projects,
            &arguments.page,
            vec![PageScheduleChange::Clear],
            None,
            arguments.mutation,
        ),
    }
}

fn show(
    client: &CoreClient,
    projects: &ProjectSelector,
    arguments: PageScheduleShowArgs,
) -> Result<CommandOutput, CliError> {
    let context = projects.context(client)?;
    let page_id = resolve_page_selector(client, context.project_id(), &arguments.page)?;
    let read = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::PageSchedule {
            page_id: page_id.clone(),
            zone: reader_zone(arguments.timezone),
        },
    ))?;
    let LibraryReadValue::PageSchedule { value } = read.value else {
        return Err(internal("Core returned another read"));
    };
    output(PageScheduleResult {
        url: page_url(&page_id)?,
        page_id,
        schedule: value.map(|schedule| *schedule),
    })
}

fn change(
    client: &CoreClient,
    projects: &ProjectSelector,
    page: &str,
    changes: Vec<PageScheduleChange>,
    zone: Option<String>,
    mutation: MutationArgs,
) -> Result<CommandOutput, CliError> {
    let zone = reader_zone(zone);
    crate::page_mutation::validate_return_fields(&mutation.r#return)?;
    let context = projects.context(client)?;
    let page_id = resolve_page_selector(client, context.project_id(), page)?;
    let edits = changes
        .into_iter()
        .map(|change| PageScheduleEdit {
            page_id: page_id.clone(),
            change,
        })
        .collect::<Vec<_>>();
    let response = client
        .library_apply(
            context.project_id(),
            ModuleApplyRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                operation_id: crate::retry_key::admit(
                    client,
                    context.project_id(),
                    "page schedule",
                    mutation.idempotency_key.as_deref(),
                    (&edits, &zone),
                )?,
                store_epoch: StoreEpoch(client.handshake.store_epoch.clone()),
                intent: LibraryIntent::ChangePageSchedules {
                    zone,
                    edits,
                    provenance: None,
                },
            },
        )
        .map_err(map_client_error)?;
    let committed = match response.0 {
        ResponseEnvelope::Ok(value) => value,
        ResponseEnvelope::Error(error) => return Err(map_core_error(error)),
    };
    output(PageScheduleReceipt {
        operation_id: committed.receipt().mutation.operation_id.clone(),
        duplicate: committed.receipt().mutation.duplicate,
        url: page_url(&page_id)?,
        page_id,
        schedule: committed
            .outcome()
            .page_schedules
            .last()
            .and_then(|commit| commit.schedule.clone()),
        commit: mutation
            .r#return
            .iter()
            .any(|field| field == "commit")
            .then(|| committed.outcome().clone()),
    })
}

pub(crate) fn calendar(
    client: &CoreClient,
    projects: &ProjectSelector,
    arguments: CalendarArgs,
) -> Result<CommandOutput, CliError> {
    let context = projects.context(client)?;
    let read = unwrap_library(client.library_read(
        context.project_id(),
        LibraryRead::Calendar {
            scope: match arguments.view {
                Some(view_id) => CalendarScope::View {
                    view_id,
                    preferences_override: None,
                },
                None => CalendarScope::Library {
                    assigned_to_me: !arguments.everyone,
                },
            },
            first_day: arguments.from,
            last_day: arguments.to,
            zone: reader_zone(arguments.timezone),
        },
    ))?;
    let LibraryReadValue::Calendar { value } = read.value else {
        return Err(internal("Core returned another read"));
    };
    output(*value)
}

fn output(value: impl serde::Serialize) -> Result<CommandOutput, CliError> {
    serde_json::to_value(value)
        .map(CommandOutput::Json)
        .map_err(|error| internal(&error.to_string()))
}

fn internal(message: &str) -> CliError {
    CliError::new(CliErrorCode::Internal, message.to_owned())
}

#[cfg(test)]
mod tests {
    use super::parse_when;

    #[test]
    fn a_time_needs_its_end_and_days_include_their_last() {
        let length = |value: &str| parse_when(value).map(|slot| slot.length).ok();
        assert_eq!(length("2026-03-02"), Some(1));
        assert_eq!(length("2026-02-27/2026-03-02"), Some(4));
        assert_eq!(length("2026-03-02T23:00/2026-03-03T01:30"), Some(150));
        for refused in [
            "2026-03-02T09:00",
            "2026-03-04/2026-03-02",
            "2026-03-02T09:00/2026-03-02T09:00",
            "2026-03-02/2026-03-02T09:00",
            "tomorrow",
        ] {
            assert_eq!(length(refused), None, "{refused}");
        }
    }
}
