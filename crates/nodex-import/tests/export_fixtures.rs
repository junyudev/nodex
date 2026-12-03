use std::fs::{self, File};
use std::io::{Cursor, Read, Seek, Write};
use std::path::{Path, PathBuf};

use nodex_import::{
    ContainerKind, ContainerMode, ImportErrorCode, NoticeCode, Plan, PlanItem, PlanOptions,
    PlanParent, PlanValue, PlanViewLayout, SequentialIds, SourceKind, SourcePath, WorkflowStage,
    detect, open_source, outline, plan,
};
use nodex_markdown::{Block, BlockKind, ReadOptions};
use serde::Serialize;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn snapshot(name: &str, value: &impl Serialize) {
    let path = fixtures().join(format!("{name}.json"));
    let actual = serde_json::to_string_pretty(value).unwrap() + "\n";
    if std::env::var("UPDATE_IMPORT_FIXTURES").as_deref() == Ok("1") {
        fs::write(&path, &actual).unwrap();
    }
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        actual,
        "{}",
        path.display()
    );
}

fn exact_bodies(plan: &Plan) {
    fn remove_ids(blocks: &mut [Block]) {
        for block in blocks {
            block.id = None;
            remove_ids(&mut block.children);
        }
    }
    for page in plan.items.iter().filter_map(|item| match item {
        PlanItem::Page(page) => Some(page),
        _ => None,
    }) {
        let mut body = page.body.clone();
        remove_ids(&mut body);
        nodex_markdown::normalize_blocks(&mut body);
        let written = nodex_markdown::write(&body);
        assert_eq!(
            nodex_markdown::read(&written, ReadOptions::EXACT),
            Ok(body),
            "{}: {written}",
            page.title
        );
    }
}

fn zip_tree<W: Write + Seek>(archive: &mut ZipWriter<W>, root: &Path, path: &Path) {
    let mut entries: Vec<_> = fs::read_dir(path)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .collect();
    entries.sort();
    for entry in entries {
        if entry.is_dir() {
            zip_tree(archive, root, &entry);
        } else {
            let name = entry
                .strip_prefix(root)
                .unwrap()
                .iter()
                .map(|segment| segment.to_str().unwrap())
                .collect::<Vec<_>>()
                .join("/");
            zip_entry(archive, &name, &fs::read(&entry).unwrap());
        }
    }
}

fn zip_entry<W: Write + Seek>(archive: &mut ZipWriter<W>, name: &str, bytes: &[u8]) {
    archive
        .start_file(
            name,
            SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
        )
        .unwrap();
    archive.write_all(bytes).unwrap();
}

fn check(
    name: &str,
    path: &Path,
    kind: SourceKind,
    convert: impl FnOnce(&nodex_import::Outline) -> PlanOptions,
) -> (Plan, Plan) {
    let detected = detect(path).unwrap();
    assert_eq!(detected.kind, kind);
    let source = detected.source.as_ref();
    let preview = outline(source, kind).unwrap();
    snapshot(&format!("{name}.outline"), &preview);
    let default_options = PlanOptions::default();
    let base = plan(
        source,
        kind,
        &default_options,
        &mut SequentialIds::default(),
    )
    .unwrap();
    assert_eq!(
        base,
        plan(
            source,
            kind,
            &default_options,
            &mut SequentialIds::default()
        )
        .unwrap()
    );
    assert_eq!(base.totals, preview.totals);
    exact_bodies(&base);
    snapshot(&format!("{name}.plan"), &base);
    let alternate = plan(
        source,
        kind,
        &convert(&preview),
        &mut SequentialIds::default(),
    )
    .unwrap();
    exact_bodies(&alternate);
    snapshot(&format!("{name}.alternate"), &alternate);
    for item in &base.items {
        if let PlanItem::File(file) = item {
            let mut bytes = Vec::new();
            source
                .open(&file.path)
                .unwrap()
                .read_to_end(&mut bytes)
                .unwrap();
            assert_eq!(bytes.len() as u64, file.size);
            assert_eq!(source.read(&file.path).unwrap(), bytes);
        }
    }
    (base, alternate)
}

#[test]
fn notion_html_split_archive_preserves_database_and_page_order() {
    let fixture = fixtures().join("notion-html");
    let parts = fixture.join("part");
    let mut part = ZipWriter::new(Cursor::new(Vec::new()));
    zip_tree(&mut part, &parts, &parts);
    zip_entry(&mut part, "Folder/.DS_Store", b"ignored");
    let part = part.finish().unwrap().into_inner();
    let exercise = tempfile::tempdir().unwrap();
    let path = exercise.path().join("Export.zip");
    let mut outer = ZipWriter::new(File::create(&path).unwrap());
    zip_entry(
        &mut outer,
        "index.html",
        &fs::read(fixture.join("index.html")).unwrap(),
    );
    zip_entry(&mut outer, "Export-workspace-Part-1.zip", &part);
    outer.finish().unwrap();
    let detected = detect(&path).unwrap();
    assert!(detected.source.entries().iter().all(
        |entry| !entry.path.as_str().contains(".DS_Store")
            && !entry.path.as_str().contains("__MACOSX")
            && !entry.path.as_str().contains("-Part-")
    ));
    let (base, alternate) = check("notion-html", &path, SourceKind::Notion, |outline| {
        assert_eq!(outline.name, "Home");
        assert_eq!(outline.root.kind, ContainerKind::Root);
        assert!(
            outline
                .root
                .children
                .iter()
                .all(|node| node.title != "Home")
        );
        let database = outline
            .root
            .walk()
            .into_iter()
            .find(|node| node.title == "Projects")
            .unwrap();
        assert_eq!(database.mode, ContainerMode::Database);
        let suggestion = database.database.as_ref().unwrap();
        assert!(suggestion.tracks_work);
        assert!(!suggestion.keeps_folder_page);
        let mut options = PlanOptions::default();
        options
            .modes
            .insert(database.key.clone(), ContainerMode::Pages);
        options
    });
    let home = base.root().unwrap();
    assert_eq!(home.title, "Home");
    assert_eq!(
        home.origin.source_id.as_deref(),
        Some("11111111111111111111111111111111")
    );
    assert_eq!(home.origin.created.as_deref(), Some("2024-02-01T08:00:00Z"));
    assert!(matches!(&home.body[0].kind, BlockKind::Table(table) if table.header_column));
    let image = home
        .body
        .iter()
        .find_map(|block| match &block.kind {
            BlockKind::Image { url, .. } => url.strip_prefix("nodex://files/"),
            _ => None,
        })
        .unwrap();
    assert!(matches!(&base.items[0], PlanItem::File(file) if file.id == image));
    let mut out_of_order = base.clone();
    out_of_order.items.swap(0, 1);
    assert_eq!(
        out_of_order.validate().unwrap_err().code,
        ImportErrorCode::InvalidPlan
    );
    let database = base
        .items
        .iter()
        .find_map(|item| match item {
            PlanItem::Database(db) => Some(db),
            _ => None,
        })
        .unwrap();
    assert_eq!(
        database.parent,
        PlanParent::Page {
            page_id: home.id.clone()
        }
    );
    assert_eq!(
        database.workflow.as_ref().unwrap().names[&WorkflowStage::Doing],
        "Investigating"
    );
    assert_eq!(database.views[1].layout, PlanViewLayout::Board);
    assert_eq!(database.views[1].group_by.as_deref(), Some("status"));
    assert!(
        base.notices
            .iter()
            .any(|notice| notice.code == NoticeCode::RelationOutsideImport)
    );
    assert!(matches!(base.items.last(), Some(PlanItem::Relations(_))));
    let rows: Vec<_> = base
        .items
        .iter()
        .filter_map(|item| match item {
            PlanItem::Page(page) if matches!(page.parent, PlanParent::DataSource { .. }) => {
                Some(page.title.as_str())
            }
            _ => None,
        })
        .collect();
    assert_eq!(rows, ["Project B", "Project A"]);
    assert!(
        alternate
            .items
            .iter()
            .all(|item| !matches!(item, PlanItem::Database(_) | PlanItem::Relations(_)))
    );
}

#[test]
fn notion_markdown_prefers_all_rows_and_keeps_csv_only_pages() {
    let fixture = fixtures().join("notion-markdown");
    let (base, _) = check("notion-markdown", &fixture, SourceKind::Notion, |outline| {
        let mut options = PlanOptions::default();
        let database = outline
            .root
            .children
            .iter()
            .find(|node| node.title == "Reading")
            .unwrap();
        options
            .modes
            .insert(database.key.clone(), ContainerMode::Pages);
        options
    });
    assert!(base.items.iter().any(|item| matches!(item, PlanItem::Page(page) if page.title == "Unwritten" && page.values.len() == 3)));
}

#[test]
fn a_single_notion_database_uses_its_review_key_at_the_root() {
    let fixture = fixtures().join("notion-markdown");
    let temp = tempfile::tempdir().unwrap();
    let path = temp
        .path()
        .join("Export-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.zip");
    let mut zip = ZipWriter::new(File::create(&path).unwrap());
    let database = "Reading 66666666666666666666666666666666";
    let csv = format!("{database}_all.csv");
    zip_entry(&mut zip, &csv, &fs::read(fixture.join(&csv)).unwrap());
    zip_tree(&mut zip, &fixture, &fixture.join(database));
    zip.finish().unwrap();

    let source = detect(&path).unwrap();
    let preview = outline(source.source.as_ref(), source.kind).unwrap();
    assert_eq!(preview.name, "Reading");
    assert_eq!(preview.root.kind, ContainerKind::Root);
    assert_eq!(preview.root.mode, ContainerMode::Database);
    assert_eq!(preview.root.key.as_str(), database);
    assert!(preview.root.database.as_ref().unwrap().keeps_folder_page);

    let import = |options| {
        plan(
            source.source.as_ref(),
            source.kind,
            &options,
            &mut SequentialIds::default(),
        )
        .unwrap()
    };
    let default = import(PlanOptions::default());
    let root = default.root().unwrap();
    assert_eq!(root.title, "Reading");
    assert_eq!(default.totals.pages, 3);
    assert_eq!(default.totals, preview.totals);
    let PlanItem::Database(database) = &default.items[1] else {
        panic!("A Database should sit inside the root Page");
    };
    let parent = PlanParent::Page {
        page_id: root.id.clone(),
    };
    assert_eq!(database.parent, parent);
    assert!(default.items[2..].iter().all(|item| matches!(item, PlanItem::Page(row)
        if row.parent == PlanParent::DataSource { data_source_id: database.data_source_id.clone() })));
    exact_bodies(&default);

    let options = PlanOptions {
        modes: [(preview.root.key, ContainerMode::Pages)].into(),
        ..PlanOptions::default()
    };
    let pages = import(options);
    assert_eq!(pages.root().unwrap().id, root.id);
    assert_eq!(pages.totals.pages, 3);
    assert_eq!(pages.totals.databases, 0);
    assert!(
        pages.items[1..]
            .iter()
            .all(|item| matches!(item, PlanItem::Page(row)
        if row.parent == parent && matches!(row.body[0].kind, BlockKind::Table(_))))
    );
    exact_bodies(&pages);
}

#[test]
fn multi_page_notion_exports_use_a_readable_archive_name() {
    let temp = tempfile::tempdir().unwrap();
    for (source_name, expected) in [
        ("Export-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "Notion"),
        (
            "Export-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa-Part-2",
            "Notion",
        ),
        (
            "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa_Export-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb-Part-1",
            "Notion",
        ),
        ("Export-Field notes-Part-1", "Export-Field notes-Part-1"),
    ] {
        let path = temp.path().join(format!("{source_name}.zip"));
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        zip_entry(
            &mut zip,
            "One 11111111111111111111111111111111.md",
            b"# One",
        );
        zip_entry(
            &mut zip,
            "Two 22222222222222222222222222222222.md",
            b"# Two",
        );
        zip.finish().unwrap();
        let source = detect(&path).unwrap();
        let preview = outline(source.source.as_ref(), source.kind).unwrap();
        let plan = plan(
            source.source.as_ref(),
            source.kind,
            &PlanOptions::default(),
            &mut SequentialIds::default(),
        )
        .unwrap();
        assert_eq!(preview.name, expected);
        assert_eq!(preview.root.title, expected);
        assert_eq!(plan.root().unwrap().title, expected);
        assert_eq!(plan.name, expected);
        exact_bodies(&plan);
    }
}

#[test]
fn evernote_resources_reopen_and_notebooks_can_become_collections() {
    let fixture = fixtures().join("evernote");
    let (base, alternate) = check("evernote", &fixture, SourceKind::Evernote, |outline| {
        let mut options = PlanOptions::default();
        let research = outline
            .root
            .children
            .iter()
            .find(|node| node.title == "Research")
            .unwrap();
        assert!(!research.database.as_ref().unwrap().keeps_folder_page);
        options
            .modes
            .insert(research.key.clone(), ContainerMode::Database);
        options
    });
    assert_eq!(base.totals.files, 3);
    assert!(
        base.notices
            .iter()
            .any(|notice| notice.code == NoticeCode::EncryptedContent)
    );
    let source = open_source(&fixture.join("Research.enex")).unwrap();
    assert!(
        source
            .entries()
            .iter()
            .any(|entry| entry.path.as_str().ends_with("/sample.png"))
    );
    let lab = alternate
        .items
        .iter()
        .find_map(|item| match item {
            PlanItem::Page(page) if page.title == "Field & lab" => Some(page),
            _ => None,
        })
        .unwrap();
    assert!(
        lab.values
            .iter()
            .any(|value| matches!(value, PlanValue::Tags { option_ids } if option_ids.len() == 2))
    );
    assert_eq!(lab.origin.created.as_deref(), Some("2024-01-05T10:15:00Z"));
}

#[test]
fn one_evernote_notebook_is_the_root_for_both_file_and_folder_sources() {
    let file = fixtures().join("evernote/Research.enex");
    let temp = tempfile::tempdir().unwrap();
    fs::copy(&file, temp.path().join("Research.enex")).unwrap();
    let import = |path: &Path| {
        let source = detect(path).unwrap();
        let preview = outline(source.source.as_ref(), source.kind).unwrap();
        assert_eq!(preview.name, "Research");
        assert_eq!(preview.root.kind, ContainerKind::Root);
        assert_eq!(preview.root.mode, ContainerMode::Pages);
        assert_eq!(preview.root.key.as_str(), "Research.enex");
        assert!(preview.root.database.as_ref().unwrap().keeps_folder_page);
        assert!(preview.root.children.is_empty());

        let import = |options| {
            plan(
                source.source.as_ref(),
                source.kind,
                &options,
                &mut SequentialIds::default(),
            )
            .unwrap()
        };
        let pages = import(PlanOptions::default());
        assert_eq!(pages.totals, preview.totals);
        assert_eq!(pages.totals.pages, 3);
        let root = pages.root().unwrap();
        assert_eq!(root.title, "Research");
        assert_eq!(root.origin.path.as_str(), "Research.enex");
        let parent = PlanParent::Page {
            page_id: root.id.clone(),
        };
        assert!(pages.items[1..].iter().all(|item| match item {
            PlanItem::Page(note) => note.parent == parent && note.title != "Research",
            _ => true,
        }));
        exact_bodies(&pages);

        let database = import(PlanOptions {
            modes: [(preview.root.key, ContainerMode::Database)].into(),
            ..PlanOptions::default()
        });
        assert_eq!(database.root().unwrap(), root);
        let PlanItem::Database(notebook) = &database.items[1] else {
            panic!("A Database should sit inside the root Page");
        };
        assert_eq!(notebook.parent, parent);
        assert_eq!(database.totals.pages, 3);
        assert!(database.items[2..].iter().all(|item| match item {
            PlanItem::Page(note) =>
                note.parent
                    == PlanParent::DataSource {
                        data_source_id: notebook.data_source_id.clone()
                    },
            _ => true,
        }));
        exact_bodies(&database);
        (pages, database)
    };
    assert_eq!(import(&file), import(temp.path()));
}

#[test]
fn zip_detects_vaults_and_markdown_and_refuses_paths_outside_the_root() {
    let temp = tempfile::tempdir().unwrap();
    for (file, extra, kind) in [
        (
            "vault.zip",
            ".obsidian/app.json",
            Some(SourceKind::Obsidian),
        ),
        ("folder.zip", "Extra/Note.md", Some(SourceKind::Markdown)),
        ("escape.zip", "../outside.md", None),
    ] {
        let path = temp.path().join(file);
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        zip_entry(&mut zip, "Nested/Cafe\u{301}.md", b"# Note");
        zip_entry(&mut zip, extra, b"{}");
        zip.finish().unwrap();
        if let Some(kind) = kind {
            let detection = detect(&path).unwrap();
            assert_eq!(detection.kind, kind);
            let note = SourcePath::new("Nested/Café.md").unwrap();
            assert_eq!(detection.source.read(&note).unwrap(), b"# Note");
            assert!(detection.source.entry(&note.parent().unwrap()).is_some());
        } else {
            assert_eq!(
                detect(&path).err().unwrap().code,
                ImportErrorCode::Unreadable
            );
        }
    }
}

#[test]
fn damaged_enex_keeps_completed_notes_and_warns() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("Damaged.enex");
    fs::write(&path, "<en-export><note><title>Complete</title><content><![CDATA[<en-note><p>Afterward</p></en-note>]]></content></note><note>").unwrap();
    let source = detect(&path).unwrap();
    let plan = plan(
        source.source.as_ref(),
        source.kind,
        &PlanOptions::default(),
        &mut SequentialIds::default(),
    )
    .unwrap();
    assert!(
        plan.items
            .iter()
            .any(|item| matches!(item, PlanItem::Page(page) if page.title == "Complete"))
    );
    assert!(
        plan.notices
            .iter()
            .any(|notice| notice.code == NoticeCode::UnreadableFile)
    );
    exact_bodies(&plan);
}
