use super::canvas_bindings::{CANVAS_ID, seed_canvas_at};
use super::*;
use nodex_core_contracts::ModuleReadRequest;
use nodex_core_contracts::library::{
    LibraryCanvasDestination, LibraryFileChange, LibraryFilePage, LibraryFileUsageFilter,
    LibraryPageSearchMatch, LibraryPictureCoverageState, LibraryProjectBlockSearchHit,
    LibraryProjectPageSearchHit, LibraryRead, LibraryReadValue, LibrarySearchSourceKind,
};
use nodex_search_kernel::ANALYZER_VERSION;

use crate::library::{LibraryModule, PictureReading, TextLine};

fn library(fixture: &Fixture) -> LibraryModule {
    LibraryModule::new("profile-1", "library-1", &fixture.kernel)
}

fn read(module: &LibraryModule, read: LibraryRead) -> LibraryReadValue {
    module
        .read(
            &bound_context(None),
            ModuleReadRequest {
                contract_version: LIBRARY_CONTRACT_VERSION,
                read,
            },
        )
        .unwrap()
        .value
}

fn pages(
    module: &LibraryModule,
    query: &str,
) -> (
    Vec<LibraryProjectPageSearchHit>,
    LibraryPictureCoverageState,
) {
    let LibraryReadValue::ProjectPageSearch {
        items,
        picture_coverage,
        ..
    } = read(
        module,
        LibraryRead::ProjectPageSearch {
            project_filter_ids: None,
            query: query.to_owned(),
            instant: false,
            exclude_page_ids: Vec::new(),
            data_source_ids: None,
            preferred_project_id: None,
            recent_page_ids: Vec::new(),
            limit: None,
        },
    )
    else {
        panic!("Page search");
    };
    (items, picture_coverage.state)
}

fn page_ids(module: &LibraryModule, query: &str) -> Vec<String> {
    let (hits, _) = pages(module, query);
    hits.into_iter().map(|hit| hit.page_id).collect()
}

fn blocks(module: &LibraryModule, query: &str) -> Vec<LibraryProjectBlockSearchHit> {
    let LibraryReadValue::ProjectBlockSearch { items, .. } = read(
        module,
        LibraryRead::ProjectBlockSearch {
            query: query.to_owned(),
            project_id: None,
            preferred_project_id: None,
            limit: None,
        },
    ) else {
        panic!("Block search");
    };
    items
}

fn files(module: &LibraryModule, query: &str) -> LibraryFilePage {
    let LibraryReadValue::Files { value } = read(
        module,
        LibraryRead::Files {
            query: Some(query.to_owned()),
            lifecycle: LibraryFileLifecycle::Live,
            usage: LibraryFileUsageFilter::All,
            cursor: None,
            limit: None,
        },
    ) else {
        panic!("Files");
    };
    value
}

/// Read every waiting picture the way a reader would, with the words its bytes stand for.
fn recognize(module: &LibraryModule, words: &[(&[u8], &[&str])]) {
    while let Some(picture) = module.next_waiting_picture(None, &[]).unwrap() {
        let bytes = fs::read(&picture.path).unwrap();
        let lines = words.iter().find(|(content, _)| *content == bytes).unwrap();
        let lines = lines.1.iter().enumerate().map(|(row, text)| TextLine {
            text: (*text).to_owned(),
            x: 0.0,
            y: row as f64 * 60.0,
            width: text.chars().count() as f64 * 10.0,
            height: 20.0,
        });
        module
            .publish_picture(picture.id, PictureReading::Lines(lines.collect()))
            .unwrap();
    }
}

fn picture_match(hit: &LibraryProjectPageSearchHit) -> (Option<String>, String) {
    let found = hit.matches.iter().find_map(|matched| match matched {
        LibraryPageSearchMatch::Picture {
            file_id,
            block_id,
            parts,
            ..
        } => {
            assert_eq!(file_id, "file-a");
            Some((
                block_id.clone(),
                parts.iter().map(|part| part.text.as_str()).collect(),
            ))
        }
        _ => None,
    });
    found.expect("a match in the picture")
}

fn attach(module: &LibraryModule, page: &str) {
    use nodex_core_contracts::library::{
        LibraryFileReadSource, LibraryPageFileCollisionPolicy, LibraryPageFileEntryChange,
    };
    apply_intent(
        module,
        &format!("attach-picture:{page}"),
        LibraryIntent::ApplyPageFileEntries {
            page_id: page.to_owned(),
            expected_manifest_revision: 0,
            changes: vec![LibraryPageFileEntryChange::Attach {
                file_id: "file-a".to_owned(),
                logical_path: "shared.png".to_owned(),
                source: LibraryFileReadSource::Direct,
                collision_policy: LibraryPageFileCollisionPolicy::Reject,
            }],
            turn_id: None,
        },
    );
}

#[test]
fn words_in_a_picture_find_where_it_is_shown_and_follow_its_file() {
    let fixture = fixture();
    let module = library(&fixture);
    create_image(&fixture, &module);
    let block = place_image(&fixture, &module, "page-a");
    let document = page_content(&module, "page-a");

    // Until someone can read the picture, the search says what it may miss.
    let coverage = || pages(&module, "quarterly").1;
    assert_eq!(coverage(), LibraryPictureCoverageState::Unavailable);
    module.set_picture_reader(true, 0);
    assert_eq!(coverage(), LibraryPictureCoverageState::Indexing);
    module.set_picture_reader(true, 1);
    assert_eq!(coverage(), LibraryPictureCoverageState::Partial);

    let sayings: &[(&[u8], &[&str])] = &[
        (b"alpha", &["Quarterly revenue", "季度营收 128 万"]),
        (b"beta", &["Hiring plan"]),
    ];
    recognize(&module, sayings);
    let (hits, state) = pages(&module, "quarterly");
    assert_eq!(state, LibraryPictureCoverageState::Complete);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].page_id, "page-a");
    assert_eq!(
        picture_match(&hits[0]),
        (
            Some(block.clone()),
            "Quarterly revenue\n季度营收 128 万".to_owned()
        )
    );
    // Both words are in the one picture, and a part of a word or a slip finds them too.
    for query in ["营收 quarterly", "uarterl", "quartrely"] {
        assert_eq!(page_ids(&module, query), ["page-a"], "{query}");
    }
    let found = blocks(&module, "revenue");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].block_id, block);
    assert_eq!(found[0].source, LibrarySearchSourceKind::Picture);
    // Nobody wrote the words, so the Page is as it was.
    assert_eq!(page_content(&module, "page-a"), document);

    // A replaced File shows another picture, so the old words lead nowhere.
    prepare(&fixture, "replace-image", "second-receipt", b"beta");
    apply_intent(
        &module,
        "replace-image",
        LibraryIntent::ApplyFileChange {
            change: LibraryFileChange::ReplaceContent {
                file_id: "file-a".to_owned(),
                expected_revision: 1,
                expected_head_version: 1,
                mime_type: "image/png".to_owned(),
                prepared_blob_receipt_id: "second-receipt".to_owned(),
            },
            turn_id: None,
        },
    );
    assert!(page_ids(&module, "quarterly").is_empty());
    recognize(&module, sayings);
    assert_eq!(page_ids(&module, "hiring"), ["page-a"]);
}

#[test]
fn a_picture_in_page_files_or_nowhere_is_found_without_a_block() {
    let fixture = fixture();
    let module = library(&fixture);
    create_image(&fixture, &module);
    recognize(&module, &[(b"alpha", &["Boarding pass", "Gate 42"])]);

    // Nothing uses it yet, but the Library's Files show why it matches.
    assert!(page_ids(&module, "boarding").is_empty());
    let found = files(&module, "gate boarding");
    assert_eq!(found.total, 1);
    assert_eq!(found.picture_matches[0].file_id, "file-a");
    assert!(
        found.picture_matches[0]
            .parts
            .iter()
            .any(|part| part.highlighted && part.text == "Gate")
    );
    assert!(files(&module, "shared").picture_matches.is_empty());
    assert_eq!(files(&module, "luggage").total, 0);

    attach(&module, "page-b");
    let (hits, _) = pages(&module, "boarding");
    assert_eq!(hits[0].page_id, "page-b");
    assert_eq!(picture_match(&hits[0]).0, None);
    // The line that matched leads, where a row may have room for only one.
    assert_eq!(picture_match(&pages(&module, "42").0[0]).1, "…Gate 42");
    assert!(blocks(&module, "boarding").is_empty());
}

#[test]
fn a_picture_on_a_canvas_leads_to_the_canvas_in_its_page() {
    let fixture = fixture();
    let module = library(&fixture);
    let page = page_content(&module, "page-a");
    seed_canvas_at(
        &fixture,
        LibraryCanvasDestination::Page {
            page_id: "page-a".to_owned(),
            expected_document_generation: page.document_generation,
            expected_document_head_seq: page.document_head_seq,
            insertion: nodex_core_contracts::library::LibraryPageInsertion::Append {
                parent_block_id: None,
            },
        },
    );
    recognize(&module, &[(b"alpha", &["Login flow"])]);
    let (hits, _) = pages(&module, "login");
    assert_eq!(hits.len(), 1);
    assert_eq!(
        picture_match(&hits[0]),
        (Some(CANVAS_ID.to_owned()), "Login flow".to_owned())
    );
}

#[test]
fn what_people_wrote_comes_before_what_a_picture_says() {
    let fixture = fixture();
    let module = library(&fixture);
    create_image(&fixture, &module);
    place_image(&fixture, &module, "page-a");
    // The picture is misread, and the Page says the word right.
    recognize(&module, &[(b"alpha", &["migartion checklist"])]);
    apply_intent(
        &module,
        "write-page",
        LibraryIntent::CreatePageFromText {
            values: Vec::new(),
            title_markdown: "Notes".to_owned(),
            markdown: "The migration checklist is ready".to_owned(),
            destination: nodex_core_contracts::library::LibraryPageWriteDestination::Library {
                at: None,
            },
        },
    );
    let titles = |query: &str| {
        let (hits, _) = pages(&module, query);
        hits.into_iter().map(|hit| hit.title).collect::<Vec<_>>()
    };
    assert_eq!(titles("checklist"), ["Notes", "page-a"]);
    // A misread word never hides the corrected spelling.
    assert_eq!(titles("migartion"), ["page-a", "Notes"]);
}

#[test]
fn a_picture_is_settled_once_and_leaves_nothing_behind() {
    let fixture = fixture();
    let module = library(&fixture);
    create_image(&fixture, &module);
    let waiting = module.next_waiting_picture(None, &[]).unwrap().unwrap();
    assert!(
        module
            .next_waiting_picture(None, &[waiting.id])
            .unwrap()
            .is_none()
    );
    assert!(
        module
            .next_waiting_picture(Some("2999-01-01T00:00:00.000Z"), &[])
            .unwrap()
            .is_none()
    );
    let line = |text: &str| {
        PictureReading::Lines(vec![TextLine {
            text: text.to_owned(),
            x: 0.0,
            y: 0.0,
            width: 200.0,
            height: 20.0,
        }])
    };
    module
        .publish_picture(waiting.id, line("receipt total"))
        .unwrap();
    // A late second answer changes nothing.
    module
        .publish_picture(waiting.id, line("something else"))
        .unwrap();
    assert_eq!(files(&module, "receipt").total, 1);
    assert_eq!(files(&module, "something").total, 0);

    // Another analyzer divides the kept words again, without reading the picture again.
    let store = |sql: &'static str| {
        fixture
            .kernel
            .writer()
            .call(move |connection| Ok(connection.execute_batch(sql)?))
            .unwrap();
    };
    store("UPDATE picture_texts SET analyzer_version = analyzer_version + 1");
    let unsure = files(&module, "receipt");
    assert_eq!(unsure.total, 0);
    assert_eq!(unsure.picture_coverage.waiting, 1);
    assert_eq!(
        pages(&module, "receipt").1,
        LibraryPictureCoverageState::Unavailable
    );
    while module.maintain_page_search().unwrap() {}
    assert_eq!(files(&module, "receipt").total, 1);
    assert_eq!(
        pages(&module, "receipt").1,
        LibraryPictureCoverageState::Complete
    );

    store("DELETE FROM picture_texts");
    module
        .publish_picture(waiting.id, line("too late"))
        .unwrap();
    fixture
        .kernel
        .readers()
        .read_default(|connection| {
            let left: i64 = connection.query_row(
                "SELECT (SELECT count(*) FROM picture_texts) + (SELECT count(*) FROM picture_dictionary)
                      + (SELECT count(*) FROM picture_dictionary_units)
                      + (SELECT count(*) FROM picture_words WHERE picture_words MATCH 'receipt OR late')",
                [],
                |row| row.get(0),
            )?;
            assert_eq!(left, 0, "analyzer {ANALYZER_VERSION}");
            Ok(())
        })
        .unwrap();
}

#[test]
fn pictures_from_before_they_were_read_wait_to_be_read() {
    let fixture = fixture();
    let module = library(&fixture);
    create_image(&fixture, &module);
    fixture
        .kernel
        .writer()
        .call(|connection| {
            connection.execute_batch(include_str!(
                "../../../../tests/fixtures/rewind-v247-to-v246.sql"
            ))?;
            Ok(connection.execute_batch(include_str!(
                "../../../../schema/migrations/v246_to_v247.sql"
            ))?)
        })
        .unwrap();
    assert!(module.next_waiting_picture(None, &[]).unwrap().is_some());
}
