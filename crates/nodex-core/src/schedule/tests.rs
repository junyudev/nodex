use chrono::{NaiveDate, NaiveDateTime, TimeZone, Utc};
use chrono_tz::{America::New_York, Asia::Shanghai, Tz};
use nodex_core_contracts::schedule::{
    PageScheduleChange as Change, ScheduleFrequency, ScheduleRepeat, ScheduleScope, ScheduleSlot,
};

use super::plan::{Applied, Moment, PageEffect, Record, Schedule, slot_value};
use super::rule::{Repeat, Rule};
use super::time::{Slot, instant};

fn day(text: &str) -> NaiveDate {
    text.parse().expect("day")
}

fn at(text: &str) -> NaiveDateTime {
    NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M").expect("time")
}

fn slot(start: &str, length: u32) -> ScheduleSlot {
    ScheduleSlot {
        start: start.to_owned(),
        length,
    }
}

fn repeat(frequency: ScheduleFrequency, interval: u32, weekdays: &[u8]) -> ScheduleRepeat {
    ScheduleRepeat {
        frequency,
        interval,
        weekdays: weekdays.to_vec(),
        until: None,
    }
}

fn rule(start: &str, repeat: &ScheduleRepeat) -> Rule {
    Rule::starting(
        Slot::parse(start, if start.len() == 10 { 1 } else { 60 }).expect("slot"),
        Repeat::from_contract(repeat).expect("repeat"),
    )
    .expect("rule")
}

fn days(rule: &Rule, from: &str, count: usize) -> Vec<String> {
    let mut from = day(from);
    let mut found = Vec::new();
    while found.len() < count {
        let Some(next) = rule.next(from) else { break };
        assert!(rule.includes(next));
        found.push(next.to_string());
        from = next.succ_opt().expect("next day");
    }
    found
}

/// A schedule changed by one person at one time, with readable keys for placed occurrences.
struct Plan {
    schedule: Schedule,
    now: &'static str,
    page_done: bool,
    has_status: bool,
    shared: bool,
    reader: Tz,
    minted: usize,
}

impl Plan {
    fn new(now: &'static str) -> Self {
        Self {
            schedule: Schedule::default(),
            now,
            page_done: false,
            has_status: true,
            shared: false,
            reader: Tz::UTC,
            minted: 0,
        }
    }

    fn change(&mut self, change: Change) -> Applied {
        self.try_change(change).expect("change the schedule")
    }

    fn try_change(
        &mut self,
        change: Change,
    ) -> Result<Applied, crate::infrastructure::sqlite::StoreError> {
        let minted = &mut self.minted;
        self.schedule.apply(
            &change,
            &mut Moment {
                now: instant(self.reader, at(self.now)),
                reader: self.reader,
                shared: self.shared,
                page_done: self.page_done,
                has_status: self.has_status,
                session: Some("chat"),
                mint: &mut || {
                    *minted += 1;
                    format!("placed-{minted}")
                },
            },
        )
    }

    fn set(&mut self, start: &str, length: u32, repeat: Option<ScheduleRepeat>) -> String {
        self.change(Change::Set {
            slot: slot(start, length),
            repeat,
        })
        .key
        .expect("key")
    }

    fn shown(&self, first: &str, last: &str) -> Vec<String> {
        self.schedule
            .between(day(first), day(last), false)
            .into_iter()
            .map(|item| {
                let mark = if item.done { " done" } else { "" };
                format!("{}{mark}", slot_value(item.slot, None))
            })
            .collect()
    }
}

#[test]
fn rules_keep_the_day_they_started_on() {
    let monthly = rule("2027-01-31", &repeat(ScheduleFrequency::Monthly, 1, &[]));
    assert_eq!(
        days(&monthly, "2027-01-01", 5),
        [
            "2027-01-31",
            "2027-02-28",
            "2027-03-31",
            "2027-04-30",
            "2027-05-31"
        ]
    );
    assert_eq!(monthly.previous(day("2027-03-30")), Some(day("2027-02-28")));
    assert_eq!(monthly.previous(day("2027-01-30")), None);

    let leap = rule("2028-02-29", &repeat(ScheduleFrequency::Yearly, 1, &[]));
    assert_eq!(
        days(&leap, "2028-03-01", 4),
        ["2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"]
    );

    // The first week counts from its Monday, and Sunday ends a week.
    let fortnight = rule(
        "2027-03-03",
        &repeat(ScheduleFrequency::Weekly, 2, &[1, 3, 0]),
    );
    assert_eq!(
        days(&fortnight, "2027-03-01", 6),
        [
            "2027-03-03",
            "2027-03-07",
            "2027-03-15",
            "2027-03-17",
            "2027-03-21",
            "2027-03-29"
        ]
    );

    let old = rule("1990-01-01", &repeat(ScheduleFrequency::Daily, 3, &[]));
    assert_eq!(days(&old, "2027-03-01", 2), ["2027-03-03", "2027-03-06"]);
}

#[test]
fn moving_one_occurrence_leaves_the_rest_and_moving_it_back_leaves_no_trace() {
    let mut plan = Plan::new("2027-03-01T08:00");
    let first = plan.set(
        "2027-03-01T09:00",
        60,
        Some(repeat(ScheduleFrequency::Weekly, 1, &[1, 3])),
    );
    assert_eq!(first, "2027-03-01");
    plan.change(Change::MoveOccurrence {
        key: "2027-03-03".to_owned(),
        slot: slot("2027-03-04T14:00", 30),
        scope: ScheduleScope::One,
    });
    plan.change(Change::RemoveOccurrence {
        key: "2027-03-08".to_owned(),
        scope: ScheduleScope::One,
    });
    assert_eq!(
        plan.shown("2027-03-01", "2027-03-10"),
        [
            "2027-03-01T09:00/2027-03-01T10:00",
            "2027-03-04T14:00/2027-03-04T14:30",
            "2027-03-10T09:00/2027-03-10T10:00",
        ]
    );
    plan.change(Change::MoveOccurrence {
        key: "2027-03-03".to_owned(),
        slot: slot("2027-03-03T09:00", 60),
        scope: ScheduleScope::One,
    });
    assert_eq!(
        plan.schedule.records.keys().collect::<Vec<_>>(),
        ["2027-03-08"]
    );
    assert!(
        plan.try_change(Change::RemoveOccurrence {
            key: "2027-03-08".to_owned(),
            scope: ScheduleScope::One,
        })
        .is_err(),
        "a skipped occurrence is gone"
    );
}

#[test]
fn moving_this_and_following_keeps_history_and_carries_later_changes() {
    let mut plan = Plan::new("2027-03-10T12:00");
    plan.set(
        "2027-03-01T09:00",
        60,
        Some(repeat(ScheduleFrequency::Weekly, 1, &[1, 3])),
    );
    plan.change(Change::SetOccurrenceDone {
        key: "2027-03-01".to_owned(),
        done: true,
    });
    plan.change(Change::RemoveOccurrence {
        key: "2027-03-17".to_owned(),
        scope: ScheduleScope::One,
    });
    // Wednesdays move to Thursday afternoon from the 10th on; Mondays stay on Monday.
    let moved = plan.change(Change::MoveOccurrence {
        key: "2027-03-10".to_owned(),
        slot: slot("2027-03-11T15:00", 90),
        scope: ScheduleScope::Following,
    });
    assert_eq!(moved.key.as_deref(), Some("2027-03-11"));
    assert_eq!(
        plan.shown("2027-03-01", "2027-03-25"),
        [
            "2027-03-01T09:00/2027-03-01T10:00 done",
            "2027-03-03T09:00/2027-03-03T10:00",
            "2027-03-08T09:00/2027-03-08T10:00",
            "2027-03-11T15:00/2027-03-11T16:30",
            "2027-03-15T15:00/2027-03-15T16:30",
            "2027-03-22T15:00/2027-03-22T16:30",
            "2027-03-25T15:00/2027-03-25T16:30",
        ],
        "the skipped Wednesday is the skipped Thursday now"
    );

    plan.change(Change::RemoveOccurrence {
        key: "2027-03-15".to_owned(),
        scope: ScheduleScope::Following,
    });
    assert_eq!(plan.shown("2027-03-12", "2027-12-31"), Vec::<String>::new());
    assert_eq!(
        plan.schedule.bounds(),
        Some((day("2027-03-01"), Some(day("2027-03-14"))))
    );
}

#[test]
fn a_new_rhythm_keeps_finished_occurrences_where_they_happened() {
    let mut plan = Plan::new("2027-03-04T12:00");
    plan.set(
        "2027-03-01",
        1,
        Some(repeat(ScheduleFrequency::Daily, 1, &[])),
    );
    for key in ["2027-03-01", "2027-03-02"] {
        plan.change(Change::SetOccurrenceDone {
            key: key.to_owned(),
            done: true,
        });
    }
    plan.change(Change::SetRepeat {
        key: "2027-03-04".to_owned(),
        repeat: Some(repeat(ScheduleFrequency::Weekly, 1, &[5])),
    });
    assert_eq!(
        plan.shown("2027-03-01", "2027-03-12"),
        [
            "2027-03-01 done",
            "2027-03-02 done",
            "2027-03-03",
            "2027-03-05",
            "2027-03-12"
        ]
    );
    plan.change(Change::SetRepeat {
        key: "2027-03-05".to_owned(),
        repeat: None,
    });
    assert!(!plan.schedule.repeats());
    assert_eq!(
        plan.shown("2027-03-01", "2027-12-31"),
        ["2027-03-01 done", "2027-03-02 done", "2027-03-05"]
    );
}

#[test]
fn finishing_the_only_open_occurrence_finishes_the_page() {
    let mut plan = Plan::new("2027-03-01T08:00");
    let first = plan.set("2027-03-01T09:00", 60, None);
    let second = plan
        .change(Change::AddOccurrence {
            slot: slot("2027-03-02T09:00", 60),
        })
        .key
        .expect("key");
    let finish = |key: &str, done| Change::SetOccurrenceDone {
        key: key.to_owned(),
        done,
    };
    assert_eq!(plan.change(finish(&first, true)).page, None);
    assert_eq!(
        plan.change(finish(&second, true)).page,
        Some(PageEffect::Complete)
    );
    assert_eq!(
        plan.schedule.records[&second],
        Record::Open(Slot::parse("2027-03-02T09:00", 60).unwrap()),
        "the Page's Status says it is done"
    );
    plan.page_done = true;
    assert_eq!(
        plan.change(finish(&second, false)).page,
        Some(PageEffect::Reopen)
    );

    // Without a Status the occurrence itself is what finishes.
    let mut plan = Plan::new("2027-03-01T08:00");
    plan.has_status = false;
    let only = plan.set("2027-03-01T09:00", 60, None);
    assert_eq!(plan.change(finish(&only, true)).page, None);
    assert_eq!(plan.schedule.done_count(), 1);
    assert_eq!(plan.change(finish(&only, false)).page, None);
    assert_eq!(plan.schedule.done_count(), 0);
}

#[test]
fn setting_a_schedule_never_guesses_which_occurrence_is_meant() {
    let mut plan = Plan::new("2027-03-01T08:00");
    let key = plan.set("2027-03-01T09:00", 60, None);
    assert_eq!(plan.set("2027-03-02", 2, None), key, "the only one moves");
    plan.change(Change::AddOccurrence {
        slot: slot("2027-03-05", 1),
    });
    assert!(
        plan.try_change(Change::Set {
            slot: slot("2027-03-06", 1),
            repeat: None,
        })
        .is_err()
    );
    plan.change(Change::Clear);
    assert!(plan.schedule.is_empty());
    plan.set(
        "2027-03-01",
        1,
        Some(repeat(ScheduleFrequency::Daily, 1, &[])),
    );
    assert!(
        plan.try_change(Change::Set {
            slot: slot("2027-03-06", 1),
            repeat: None,
        })
        .is_err()
    );
}

#[test]
fn a_shared_plan_keeps_its_moment_across_clocks_and_clock_changes() {
    let mut plan = Plan::new("2027-03-10T08:00");
    plan.shared = true;
    plan.reader = New_York;
    plan.set(
        "2027-03-12T20:00",
        60,
        Some(repeat(ScheduleFrequency::Weekly, 1, &[])),
    );
    assert_eq!(plan.schedule.zone, Some(New_York));
    let seen = plan
        .schedule
        .between(day("2027-03-12"), day("2027-03-19"), false)
        .into_iter()
        .map(|item| item.slot.between(New_York, Shanghai).start_text())
        .collect::<Vec<_>>();
    assert_eq!(
        seen,
        ["2027-03-13T09:00", "2027-03-20T08:00"],
        "New York changed its clock between them"
    );

    let mut personal = Plan::new("2027-03-10T08:00");
    personal.set("2027-03-12T20:00", 60, None);
    assert_eq!(personal.schedule.zone, None);

    // 02:30 does not exist that night, and 01:30 happens twice in November.
    assert_eq!(
        instant(New_York, at("2027-03-14T02:30")),
        Utc.with_ymd_and_hms(2027, 3, 14, 7, 30, 0).unwrap()
    );
    assert_eq!(
        instant(New_York, at("2027-11-07T01:30")),
        Utc.with_ymd_and_hms(2027, 11, 7, 5, 30, 0).unwrap()
    );
}

#[test]
fn the_current_occurrence_is_the_next_open_one_then_the_latest_missed() {
    let mut plan = Plan::new("2027-03-02T09:30");
    plan.set(
        "2027-03-01T09:00",
        60,
        Some(repeat(ScheduleFrequency::Daily, 1, &[])),
    );
    let current = |plan: &Plan, now: &str, closed| {
        plan.schedule
            .current(at(now), closed)
            .map(|item| item.key)
            .unwrap_or_default()
    };
    assert_eq!(current(&plan, "2027-03-02T09:30", false), "2027-03-02");
    assert_eq!(current(&plan, "2027-03-02T10:00", false), "2027-03-03");
    plan.change(Change::RemoveOccurrence {
        key: "2027-03-03".to_owned(),
        scope: ScheduleScope::Following,
    });
    assert_eq!(current(&plan, "2027-03-09T10:00", false), "2027-03-02");
    plan.change(Change::SetOccurrenceDone {
        key: "2027-03-01".to_owned(),
        done: true,
    });
    assert_eq!(
        current(&plan, "2027-03-09T10:00", true),
        "2027-03-01",
        "a closed Page shows what happened"
    );
}

#[test]
fn a_copy_takes_only_what_is_still_open() {
    let mut plan = Plan::new("2027-03-10T12:00");
    plan.set(
        "2027-03-01",
        1,
        Some(repeat(ScheduleFrequency::Daily, 1, &[])),
    );
    for (key, change) in [("2027-03-02", true), ("2027-03-12", false)] {
        let key = key.to_owned();
        plan.change(if change {
            Change::SetOccurrenceDone { key, done: true }
        } else {
            Change::RemoveOccurrence {
                key,
                scope: ScheduleScope::One,
            }
        });
    }
    let copy = plan
        .schedule
        .for_copy(at("2027-03-10T12:00"), &mut || "copied".to_owned());
    assert_eq!(copy.rules[0].first_day(), day("2027-03-10"));
    assert_eq!(copy.records.len(), 1);
    assert_eq!(copy.records["2027-03-12"], Record::Skipped);
}

#[test]
fn a_suggested_time_waits_for_an_answer_and_moves_the_plan_it_replaces() {
    let suggest = |starts: &[&str]| Change::Propose {
        slots: starts.iter().map(|start| slot(start, 60)).collect(),
        note: Some("  Before the review ".to_owned()),
    };
    let suggested = |plan: &Plan| {
        plan.schedule
            .proposed(at("2027-03-01T08:00"))
            .map(|item| (item.key, item.slot.start_text()))
            .collect::<Vec<_>>()
    };
    let mut plan = Plan::new("2027-03-01T08:00");
    let placed = plan.set("2027-03-05T09:00", 30, None);
    plan.change(suggest(&["2027-03-02T10:00"]));
    plan.change(suggest(&["2027-03-03T10:00", "2027-03-04T10:00"]));
    let keys = suggested(&plan);
    assert_eq!(keys.len(), 2, "a new suggestion replaces the one before");
    assert_eq!(
        plan.shown("2027-03-01", "2027-03-31"),
        ["2027-03-05T09:00/2027-03-05T09:30"]
    );
    assert_eq!(
        plan.schedule
            .current(at("2027-03-01T08:00"), false)
            .unwrap()
            .key,
        placed
    );
    let Record::Proposed { proposal, .. } = &plan.schedule.records[&keys[0].0] else {
        panic!("a suggestion")
    };
    assert_eq!(proposal.note.as_deref(), Some("Before the review"));
    assert_eq!(proposal.session_id.as_deref(), Some("chat"));

    // The first moves what was planned, wherever a person drops it; the second adds a sitting.
    let accepted = plan.change(Change::MoveOccurrence {
        key: keys[0].0.clone(),
        slot: slot("2027-03-03T11:00", 60),
        scope: ScheduleScope::One,
    });
    assert_eq!(accepted.key, Some(placed));
    plan.change(Change::AcceptProposal {
        key: keys[1].0.clone(),
    });
    assert_eq!(
        plan.shown("2027-03-01", "2027-03-31"),
        [
            "2027-03-03T11:00/2027-03-03T12:00",
            "2027-03-04T10:00/2027-03-04T11:00"
        ]
    );

    assert!(plan.try_change(suggest(&["2027-03-01T06:00"])).is_err());
    plan.change(suggest(&["2027-03-08T10:00"]));
    let late = |now| plan.schedule.proposed(at(now)).count();
    assert_eq!(late("2027-03-08T10:59"), 1);
    assert_eq!(
        late("2027-03-08T11:00"),
        0,
        "a suggestion lapses with its time"
    );
    let declined = suggested(&plan).remove(0).0;
    plan.change(Change::RemoveOccurrence {
        key: declined,
        scope: ScheduleScope::One,
    });
    assert!(suggested(&plan).is_empty());
    assert_eq!(plan.shown("2027-03-01", "2027-03-31").len(), 2);
    plan.page_done = true;
    assert!(plan.try_change(suggest(&["2027-03-09T10:00"])).is_err());
}

/// The same rules through the Library, where a schedule meets Status, history and Views. These
/// run on the real clock, so their days lie in 2055, whose weekdays are those of 2027.
pub(crate) mod store {
    use std::collections::BTreeSet;

    use nodex_core_contracts::database::{
        DatabaseViewAdvancedFilterOverrideInput, DatabaseViewPreferencesOverrideInput,
        DatabaseViewRulesOverrideInput,
    };
    use nodex_core_contracts::library::{
        LIBRARY_CONTRACT_VERSION, LibraryCommitValue, LibraryIntent, LibraryPageCopyValue,
        LibraryPageLifecycleMutation, LibraryPageLifecycleViewPlacement, LibraryPageWorkflowStatus,
        LibraryPageWriteDestination, LibraryRead, LibraryReadValue,
    };
    use nodex_core_contracts::schedule::{
        Calendar, CalendarFeedAnswer, CalendarFeedProblem, CalendarPlacement, CalendarScope,
        CalendarSources, PageScheduleDraft, PageScheduleEdit,
    };
    use nodex_core_contracts::{
        Actor, AdapterKind, BoundModuleContext, CoreError, CoreErrorCode, LibraryId,
        ModuleApplyRequest, ModuleReadRequest, ProfileId, ServiceKind, StoreEpoch,
    };
    use nodex_platform::test_support::{TempDir, tempdir};

    use super::*;
    use crate::infrastructure::store::SqliteStoreKernel;
    use crate::library::LibraryModule;
    use crate::workspace::ProjectWorkspaceModule;

    const PAGE: &str = "019b0000-0000-7000-8000-000000000001";
    const OTHER: &str = "019b0000-0000-7000-8000-000000000002";

    /// A Library with one Project Database.
    pub(crate) struct World {
        pub home: TempDir,
        pub kernel: SqliteStoreKernel,
        module: LibraryModule,
        context: BoundModuleContext,
        source: String,
        view: String,
    }

    impl World {
        pub fn new() -> Self {
            let home = tempdir().unwrap();
            let kernel = SqliteStoreKernel::open_test(home.path()).unwrap();
            kernel
                .writer()
                .call(|connection| {
                    connection.execute_batch(
                        "INSERT INTO profiles(id, created_at, updated_at) \
                           VALUES ('profile-1', '2055-01-01T00:00:00.000Z', '2055-01-01T00:00:00.000Z'); \
                         INSERT INTO libraries(id, profile_id, created_at, updated_at) \
                           VALUES ('library-1', 'profile-1', '2055-01-01T00:00:00.000Z', '2055-01-01T00:00:00.000Z'); \
                         INSERT INTO block_store_metadata(id, store_epoch, created_at, updated_at) \
                           VALUES (1, 'epoch-1', '2055-01-01T00:00:00.000Z', '2055-01-01T00:00:00.000Z');",
                    )?;
                    Ok(())
                })
                .unwrap();
            let (profile, library) = ("profile-1", "library-1");
            ProjectWorkspaceModule::new(profile, library, &kernel)
                .unwrap()
                .seed_rootless_default_project_for_test();
            let (source, view) = kernel
                .readers()
                .read_default(|connection| {
                    Ok(connection.query_row(
                        "SELECT data_source_id, id FROM database_views LIMIT 1",
                        [],
                        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                    )?)
                })
                .unwrap();
            Self {
                module: LibraryModule::new(profile, library, &kernel),
                home,
                kernel,
                context: BoundModuleContext {
                    actor: Actor::Service {
                        kind: ServiceKind::Maintenance,
                    },
                    authorizing_member_id: None,
                    editor_history_owner: None,
                    principal: None,
                    agent_attribution: None,
                    profile_id: ProfileId(profile.into()),
                    library_id: LibraryId(library.into()),
                    project_id: None,
                    connection_id: "schedule".into(),
                    adapter: AdapterKind::Test,
                },
                source,
                view,
            }
        }

        fn apply(
            &self,
            label: &str,
            intent: LibraryIntent,
        ) -> Result<LibraryCommitValue, CoreError> {
            let now = Utc::now().timestamp_millis();
            self.module
                .apply(
                    &self.context,
                    ModuleApplyRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        operation_id: format!(
                            "nodexop:v1:{now}:{}:{label}:{}",
                            now + 7 * 24 * 60 * 60 * 1_000,
                            crate::domain::identity::random_uuid_v7().unwrap()
                        ),
                        store_epoch: StoreEpoch("epoch-1".into()),
                        intent,
                    },
                )
                .map(|outcome| outcome.committed.value)
        }

        pub fn create(&self, page_id: &str, schedule: Option<PageScheduleDraft>) {
            let tags = self.query(
                "SELECT schema_revision FROM data_source_properties \
                 WHERE id = 'tags' AND data_source_id = ?1",
                &self.source,
            );
            self.apply(
                "create",
                LibraryIntent::ApplyPageLifecycle {
                    mutation: Box::new(LibraryPageLifecycleMutation::CreatePage {
                        page_id: page_id.into(),
                        title: format!("Page {page_id}"),
                        rich_title: None,
                        markdown: String::new(),
                        status: Some(LibraryPageWorkflowStatus::Plan),
                        priority: None,
                        estimate: None,
                        due_date: None,
                        schedule,
                        assignee: None,
                        run_in_target: "localProject".into(),
                        run_in_local_path: None,
                        run_in_base_branch: None,
                        run_in_worktree_path: None,
                        run_in_environment_path: None,
                        before_block_id: None,
                        view_placement: LibraryPageLifecycleViewPlacement::End,
                        data_source_id: self.source.clone(),
                        tag_option_ids: vec![],
                        new_tag_options: vec![],
                        expected_tags_property_revision: tags.parse().unwrap(),
                    }),
                },
            )
            .unwrap();
        }

        fn change(
            &self,
            operation_id: &str,
            page_id: &str,
            changes: Vec<Change>,
        ) -> LibraryCommitValue {
            self.apply(
                operation_id,
                LibraryIntent::ChangePageSchedules {
                    provenance: None,
                    zone: Some("UTC".into()),
                    edits: changes
                        .into_iter()
                        .map(|change| PageScheduleEdit {
                            page_id: page_id.into(),
                            change,
                        })
                        .collect(),
                },
            )
            .unwrap()
        }

        fn read(&self, read: LibraryRead) -> LibraryReadValue {
            self.module
                .read(
                    &self.context,
                    ModuleReadRequest {
                        contract_version: LIBRARY_CONTRACT_VERSION,
                        read,
                    },
                )
                .unwrap()
                .value
        }

        fn calendar(&self, scope: CalendarScope) -> Calendar {
            let LibraryReadValue::Calendar { value } = self.read(LibraryRead::Calendar {
                scope,
                first_day: "2055-03-01".into(),
                last_day: "2055-03-31".into(),
                zone: Some("UTC".into()),
            }) else {
                panic!("a calendar")
            };
            *value
        }

        fn waiting(&self) -> Vec<String> {
            self.waiting_in(CalendarScope::Library {
                assigned_to_me: true,
            })
        }

        fn place_by(&self, property_id: &'static str) {
            let view = self.view.clone();
            self.kernel
                .writer()
                .call(move |connection| {
                    connection.execute(
                        "UPDATE database_views SET config_json = json_set(config_json, \
                           '$.presentation.calendar.placeBy', ?1) WHERE id = ?2",
                        [property_id, &view],
                    )?;
                    Ok(())
                })
                .unwrap();
        }

        fn waiting_in(&self, scope: CalendarScope) -> Vec<String> {
            let LibraryReadValue::UnscheduledPages { value } =
                self.read(LibraryRead::UnscheduledPages {
                    scope,
                    query: None,
                    zone: Some("UTC".into()),
                })
            else {
                panic!("the unscheduled Pages")
            };
            value
                .items
                .into_iter()
                .map(|item| {
                    let missed = if item.missed.is_some() { " missed" } else { "" };
                    format!("{}{missed}", item.page.page_id)
                })
                .collect()
        }

        fn query(&self, sql: &'static str, parameter: &str) -> String {
            let parameter = parameter.to_owned();
            self.kernel
                .readers()
                .read_default(move |connection| {
                    Ok(connection.query_row(sql, [parameter], |row| {
                        row.get::<_, rusqlite::types::Value>(0)
                    })?)
                })
                .map(|value| match value {
                    rusqlite::types::Value::Integer(value) => value.to_string(),
                    rusqlite::types::Value::Text(value) => value,
                    other => format!("{other:?}"),
                })
                .unwrap()
        }

        fn status(&self, page_id: &str) -> String {
            self.query(
                "SELECT json_extract(database_values_json, '$.status') FROM page_read_model \
                 WHERE page_block_id = ?1",
                page_id,
            )
        }
    }

    fn draft(start: &str, length: u32) -> PageScheduleDraft {
        PageScheduleDraft {
            slot: slot(start, length),
            repeat: None,
            reminders: vec![15],
            zone: Some("UTC".into()),
        }
    }

    #[test]
    fn finishing_a_page_from_the_calendar_undoes_as_one_step() {
        let world = World::new();
        world.create(PAGE, Some(draft("2055-03-02T09:00", 60)));
        let before = world.calendar(CalendarScope::Library {
            assigned_to_me: false,
        });
        let CalendarPlacement::Occurrence { key, .. } = &before.entries[0].placement else {
            panic!("an occurrence")
        };
        let done = world.change(
            "finish",
            PAGE,
            vec![Change::SetOccurrenceDone {
                key: key.clone(),
                done: true,
            }],
        );
        assert_eq!(world.status(PAGE), "done");
        let after = world.calendar(CalendarScope::Library {
            assigned_to_me: false,
        });
        assert!(matches!(
            after.entries[0].placement,
            CalendarPlacement::Occurrence { done: true, .. }
        ));
        assert_eq!(after.pages[0].status.as_deref(), Some("done"));

        let restore = |operation: &str| {
            world.apply(
                operation,
                LibraryIntent::RestorePageSchedules {
                    zone: Some("UTC".into()),
                    snapshots: vec![done.page_schedules[0].undo.clone()],
                },
            )
        };
        let undone = restore("undo").unwrap();
        assert_eq!(world.status(PAGE), "plan");
        assert_eq!(
            world
                .calendar(CalendarScope::Library {
                    assigned_to_me: false
                })
                .entries,
            before.entries
        );
        assert_eq!(
            restore("undo-again").unwrap_err().code,
            CoreErrorCode::RevisionConflict,
            "an undo never overwrites a later change"
        );
        world
            .apply(
                "redo",
                LibraryIntent::RestorePageSchedules {
                    zone: Some("UTC".into()),
                    snapshots: vec![undone.page_schedules[0].undo.clone()],
                },
            )
            .unwrap();
        assert_eq!(world.status(PAGE), "done");
    }

    #[test]
    fn a_row_of_changes_is_undone_and_redone_one_after_another() {
        let world = World::new();
        world.create(PAGE, None);
        let placed = world.change(
            "place",
            PAGE,
            vec![Change::Set {
                slot: slot("2055-03-02T09:00", 60),
                repeat: None,
            }],
        );
        let key = placed.page_schedules[0].keys[0].clone();
        let moved = world.change(
            "move",
            PAGE,
            vec![Change::MoveOccurrence {
                key: key.clone(),
                slot: slot("2055-03-03T09:00", 60),
                scope: ScheduleScope::One,
            }],
        );
        let finished = world.change(
            "finish",
            PAGE,
            vec![Change::SetOccurrenceDone { key, done: true }],
        );
        let starts = || {
            world
                .calendar(CalendarScope::Library {
                    assigned_to_me: false,
                })
                .entries
                .iter()
                .map(|entry| entry.slot.start.clone())
                .collect::<Vec<_>>()
        };
        let restore = |operation: &str, commit: &LibraryCommitValue| {
            world
                .apply(
                    operation,
                    LibraryIntent::RestorePageSchedules {
                        zone: Some("UTC".into()),
                        snapshots: vec![commit.page_schedules[0].undo.clone()],
                    },
                )
                .unwrap()
        };
        let mut taken_back = Vec::new();
        for (operation, commit, left) in [
            ("undo-finish", &finished, vec!["2055-03-03T09:00"]),
            ("undo-move", &moved, vec!["2055-03-02T09:00"]),
            ("undo-place", &placed, vec![]),
        ] {
            taken_back.push(restore(operation, commit));
            assert_eq!(starts(), left);
        }
        for (operation, commit) in ["redo-place", "redo-move", "redo-finish"]
            .into_iter()
            .zip(taken_back.iter().rev())
        {
            restore(operation, commit);
        }
        assert_eq!(starts(), ["2055-03-03T09:00"]);
        assert_eq!(world.status(PAGE), "done");
    }

    #[test]
    fn a_suggestion_shows_beside_the_plan_and_every_answer_can_be_undone() {
        let world = World::new();
        world.create(PAGE, None);
        let all = || CalendarScope::Library {
            assigned_to_me: false,
        };
        world.change(
            "suggest",
            PAGE,
            vec![Change::Propose {
                slots: vec![slot("2055-03-02T09:00", 60)],
                note: None,
            }],
        );
        let suggested = world.calendar(all());
        let CalendarPlacement::Occurrence {
            key,
            proposal: Some(_),
            ..
        } = &suggested.entries[0].placement
        else {
            panic!("a suggestion")
        };
        assert_eq!(world.waiting_in(all()), [PAGE], "nothing is planned yet");
        for (operation, answer) in [
            ("accept", Change::AcceptProposal { key: key.clone() }),
            (
                "decline",
                Change::RemoveOccurrence {
                    key: key.clone(),
                    scope: ScheduleScope::One,
                },
            ),
        ] {
            let answered = world.change(operation, PAGE, vec![answer]);
            assert_ne!(world.calendar(all()).entries, suggested.entries);
            world
                .apply(
                    &format!("undo-{operation}"),
                    LibraryIntent::RestorePageSchedules {
                        zone: Some("UTC".into()),
                        snapshots: vec![answered.page_schedules[0].undo.clone()],
                    },
                )
                .unwrap();
            assert_eq!(world.calendar(all()).entries, suggested.entries);
        }
    }

    #[test]
    fn work_that_starts_by_itself_waits_for_its_time() {
        let world = World::new();
        world.create(PAGE, None);
        let library = world.context.library_id.0.clone();
        world
            .kernel
            .writer()
            .call(|connection| {
                connection.execute(
                    "INSERT INTO page_work_grants SELECT ?1, id FROM members LIMIT 1",
                    [PAGE],
                )?;
                connection.execute(
                    "UPDATE block_properties SET value_json = json_set(value_json, \
                       '$.assignee', json('{\"kind\":\"agent\",\"instance_id\":\"a\",\"model\":\"b\",\"effort\":null}'), \
                       '$.auto_start', json('true')) WHERE property_key = 'work'",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        let state = || {
            let library = library.clone();
            world
                .kernel
                .readers()
                .read_default(move |connection| {
                    let ready =
                        crate::database::work_graph::ready_page(connection, &library, PAGE)?;
                    let turn = crate::workspace::page_turn::turns(connection, &[PAGE.to_owned()])?;
                    Ok((ready.is_some(), turn[0].reason))
                })
                .unwrap()
        };
        use nodex_core_contracts::workspace::TurnReason;
        assert_eq!(state(), (true, Some(TurnReason::Starting)));
        let at = |hours: i64| {
            let start = Utc::now() + chrono::Duration::hours(hours);
            vec![
                Change::Set {
                    slot: slot(&start.format("%Y-%m-%dT%H:%M").to_string(), 60),
                    repeat: None,
                },
                Change::SetZone {
                    zone: Some("UTC".into()),
                },
            ]
        };
        world.change("later", PAGE, at(3));
        assert_eq!(state(), (false, Some(TurnReason::Scheduled)));
        world.change("now", PAGE, at(-3));
        assert_eq!(state(), (true, Some(TurnReason::Starting)));
    }

    #[test]
    fn a_subscribed_calendar_is_shown_and_never_becomes_work() {
        use std::io::Write as _;

        use base64::Engine as _;

        let world = World::new();
        world.create(PAGE, Some(draft("2055-03-02T09:00", 60)));
        let sources = || -> CalendarSources {
            let LibraryReadValue::CalendarSources { value } =
                world.read(LibraryRead::CalendarSources)
            else {
                panic!("sources")
            };
            value
        };
        let put = |operation: &str, id: &str, url: &str| {
            world.apply(
                operation,
                LibraryIntent::PutCalendarSubscription {
                    subscription_id: id.into(),
                    url: url.into(),
                    name: None,
                },
            )
        };
        let record = |operation: &str, answer: CalendarFeedAnswer| {
            world
                .apply(
                    operation,
                    LibraryIntent::RecordCalendarFeed {
                        subscription_id: "team".into(),
                        answer,
                    },
                )
                .unwrap();
        };
        let content = |text: &str| {
            let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
            gzip.write_all(text.as_bytes()).unwrap();
            CalendarFeedAnswer::Content {
                gzip: base64::engine::general_purpose::STANDARD.encode(gzip.finish().unwrap()),
                etag: Some("one".into()),
            }
        };
        put("put", "team", "webcal://calendar.example.com/team.ics").unwrap();
        assert!(put("again", "copy", "https://calendar.example.com/team.ics").is_err());
        assert!(put("file", "file", "file:///etc/hosts").is_err());
        let known = sources();
        assert_eq!(known.subscriptions[0].name, "calendar.example.com");
        assert!(known.databases.iter().any(|database| database.planned));
        assert!(!known.outside);

        record(
            "first",
            content(
                "BEGIN:VCALENDAR\r\nX-WR-CALNAME:Team\r\nBEGIN:VEVENT\r\nUID:a\r\nSUMMARY:Sync\r\n\
                 DTSTART:20270301T230000Z\r\nDTEND:20270301T233000Z\r\nRRULE:FREQ=WEEKLY\r\n\
                 END:VEVENT\r\nEND:VCALENDAR\r\n",
            ),
        );
        let LibraryReadValue::Calendar { value } = world.read(LibraryRead::Calendar {
            scope: CalendarScope::Library {
                assigned_to_me: true,
            },
            first_day: "2055-03-02".into(),
            last_day: "2055-03-09".into(),
            zone: Some("Asia/Shanghai".into()),
        }) else {
            panic!("a calendar")
        };
        let starts = value
            .events
            .iter()
            .map(|event| event.slot.start.as_str())
            .collect::<Vec<_>>();
        assert_eq!(starts, ["2055-03-02T07:00", "2055-03-09T07:00"]);

        // A failure keeps what was there, and so does an address that has nothing new.
        record(
            "failed",
            CalendarFeedAnswer::Failed {
                problem: CalendarFeedProblem::Unreachable,
            },
        );
        record("page", content("<html>Sign in</html>"));
        let known = sources().subscriptions.remove(0);
        assert_eq!(known.problem, Some(CalendarFeedProblem::NotACalendar));
        assert_eq!(
            (known.name.as_str(), known.etag.as_deref()),
            ("Team", Some("one"))
        );
        record("unchanged", CalendarFeedAnswer::Unchanged);
        assert_eq!(sources().subscriptions[0].problem, None);
        let events = "SELECT count(*) FROM calendar_events WHERE subscription_id = ?1";
        assert_eq!(world.query(events, "team"), "1");
        world
            .apply(
                "remove",
                LibraryIntent::RemoveCalendarSubscription {
                    subscription_id: "team".into(),
                },
            )
            .unwrap();
        assert_eq!(world.query(events, "team"), "0");
    }

    #[test]
    fn a_view_shows_its_pages_and_the_tray_holds_the_rest() {
        let world = World::new();
        world.create(PAGE, Some(draft("2055-03-02T09:00", 60)));
        world.create(OTHER, None);
        let view = || {
            world
                .calendar(CalendarScope::View {
                    view_id: world.view.clone(),
                    preferences_override: None,
                })
                .entries
                .into_iter()
                .map(|entry| (entry.page_id, entry.slot))
                .collect::<Vec<_>>()
        };
        assert_eq!(view(), [(PAGE.to_owned(), slot("2055-03-02T09:00", 60))]);
        assert_eq!(world.waiting(), [OTHER]);

        world.change(
            "repeat",
            OTHER,
            vec![Change::Set {
                slot: slot("2055-03-30", 1),
                repeat: Some(repeat(ScheduleFrequency::Daily, 1, &[])),
            }],
        );
        assert_eq!(
            view(),
            [
                (PAGE.to_owned(), slot("2055-03-02T09:00", 60)),
                (OTHER.to_owned(), slot("2055-03-30", 1)),
                (OTHER.to_owned(), slot("2055-03-31", 1)),
            ]
        );
        assert!(world.waiting().is_empty());
        world.change(
            "missed",
            PAGE,
            vec![Change::Set {
                slot: slot("2020-03-02T09:00", 60),
                repeat: None,
            }],
        );
        assert_eq!(world.waiting(), [format!("{PAGE} missed")]);
    }

    #[test]
    fn a_page_written_on_the_calendar_starts_with_its_time() {
        let world = World::new();
        let written = |label: &str, schedule, values| {
            let created = world
                .apply(
                    label,
                    LibraryIntent::CreatePageFromText {
                        title_markdown: r"Plan \*all\* \[things\]".into(),
                        markdown: String::new(),
                        destination: LibraryPageWriteDestination::DataSource {
                            data_source_id: world.source.clone(),
                            view_id: Some(world.view.clone()),
                            group: None,
                            at: None,
                        },
                        values,
                        schedule,
                    },
                )
                .unwrap()
                .page_create
                .unwrap();
            created.page_id
        };
        let planned = written("planned", Some(draft("2055-03-02T09:00", 60)), vec![]);
        assert_eq!(world.status(&planned), "plan");
        let value = |property_id: &str, value: &str| LibraryPageCopyValue {
            property_id: property_id.into(),
            value: serde_json::json!(value),
        };
        let due = written(
            "due",
            None,
            vec![value("status", "plan"), value("due_date", "2055-03-05")],
        );
        assert_eq!(
            world
                .calendar(CalendarScope::Library {
                    assigned_to_me: false
                })
                .pages
                .iter()
                .map(|page| page.title.as_str())
                .collect::<BTreeSet<_>>(),
            BTreeSet::from(["Plan *all* [things]"])
        );
        assert_eq!(world.waiting(), std::slice::from_ref(&due));

        // The same View placed by the due date offers the Page that has none.
        world.place_by("due_date");
        let view = CalendarScope::View {
            view_id: world.view.clone(),
            preferences_override: None,
        };
        let placed = world.calendar(view.clone()).entries;
        assert_eq!(
            placed
                .iter()
                .map(|entry| &entry.page_id)
                .collect::<Vec<_>>(),
            [&due]
        );
        assert_eq!(world.waiting_in(view), std::slice::from_ref(&planned));

        // A reader's own filter narrows what they see without changing the View.
        let only_done = DatabaseViewPreferencesOverrideInput {
            rules_override: DatabaseViewRulesOverrideInput {
                advanced_filter: Some(DatabaseViewAdvancedFilterOverrideInput::Filter {
                    filter: serde_json::from_value(serde_json::json!({
                        "kind": "clause", "propertyId": "status",
                        "operator": "select_is", "value": "done"
                    }))
                    .unwrap(),
                }),
                ..Default::default()
            },
            ..Default::default()
        };
        let mine = CalendarScope::View {
            view_id: world.view.clone(),
            preferences_override: Some(Box::new(only_done)),
        };
        assert!(world.calendar(mine).entries.is_empty());
    }

    #[test]
    fn clearing_a_schedule_leaves_nothing_and_still_undoes() {
        let world = World::new();
        world.create(PAGE, Some(draft("2055-03-02T09:00", 60)));
        let cleared = world.change("clear", PAGE, vec![Change::Clear]);
        assert!(cleared.page_schedules[0].schedule.is_none());
        assert_eq!(
            world.query(
                "SELECT count(*) FROM page_schedules WHERE page_id = ?1",
                PAGE
            ),
            "0"
        );
        let restored = world
            .apply(
                "undo",
                LibraryIntent::RestorePageSchedules {
                    zone: Some("UTC".into()),
                    snapshots: vec![cleared.page_schedules[0].undo.clone()],
                },
            )
            .unwrap();
        let schedule = restored.page_schedules[0].schedule.as_ref().unwrap();
        assert_eq!(schedule.reminders, [15]);
        assert_eq!(
            schedule.current.as_ref().unwrap().slot,
            slot("2055-03-02T09:00", 60)
        );
    }
}
