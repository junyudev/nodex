use std::path::{Path, PathBuf};

use nodex_import::{
    ContainerMode, NoticeCode, Plan, PlanItem, PlanOptions, PlanPage, PlanParent,
    PlanPropertySchema, PlanValue, SequentialIds, SourceKind, SourcePath, WorkflowStage, detect,
    outline, plan,
};
use nodex_markdown::{Block, BlockKind, Color, Inline, ReadOptions};
use serde::Serialize;

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn golden(group: &str, name: &str, data: &impl Serialize) {
    let path = fixture(group).join("expected").join(format!("{name}.json"));
    let received = format!("{}\n", serde_json::to_string_pretty(data).unwrap());
    if std::env::var("UPDATE_IMPORT_FIXTURES").as_deref() == Ok("1") {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, &received).unwrap();
    }
    let expected = std::fs::read_to_string(&path).unwrap_or_else(|error| {
        panic!(
            "{}: {error} (UPDATE_IMPORT_FIXTURES=1 refreshes snapshots)",
            path.display()
        )
    });
    assert_eq!(received, expected, "{}", path.display());
}

fn check_exact_page_bodies(plan: &Plan) {
    fn clear_ids(blocks: &mut [Block]) {
        for block in blocks {
            block.id = None;
            clear_ids(&mut block.children);
        }
    }
    for page in pages(plan) {
        let mut normalized = page.body.clone();
        clear_ids(&mut normalized);
        nodex_markdown::normalize_blocks(&mut normalized);
        let exact = nodex_markdown::write(&normalized);
        assert_eq!(
            nodex_markdown::read(&exact, ReadOptions::EXACT),
            Ok(normalized),
            "{} ({})\n{exact}",
            page.title,
            page.origin.path
        );
    }
}

fn pages(plan: &Plan) -> impl Iterator<Item = &PlanPage> {
    plan.items.iter().filter_map(|item| match item {
        PlanItem::Page(page) => Some(page),
        _ => None,
    })
}

fn page<'a>(plan: &'a Plan, name: &str) -> &'a PlanPage {
    pages(plan).find(|page| page.title == name).unwrap()
}

#[test]
fn obsidian_outline_and_page_import() {
    let source = detect(&fixture("obsidian/Research Vault")).unwrap();
    assert_eq!(source.kind, SourceKind::Obsidian);
    let preview = outline(source.source.as_ref(), source.kind).unwrap();
    golden("obsidian", "outline", &preview);
    let templates = SourcePath::new("Templates").unwrap();
    let template = preview
        .root
        .walk()
        .into_iter()
        .find(|node| node.key == templates)
        .unwrap();
    assert!(template.skipped_by_default);
    let books = preview
        .root
        .children
        .iter()
        .find(|node| node.title == "Books")
        .unwrap();
    assert_eq!(books.pages, 5);
    assert_eq!(books.mode, ContainerMode::Pages);
    let suggestion = books.database.as_ref().unwrap();
    assert!(suggestion.tracks_work);
    assert!(suggestion.keeps_folder_page);

    let mut options = PlanOptions::default();
    options.skipped.insert(templates);
    let imported = plan(
        source.source.as_ref(),
        source.kind,
        &options,
        &mut SequentialIds::default(),
    )
    .unwrap();
    assert_eq!(
        imported,
        plan(
            source.source.as_ref(),
            source.kind,
            &options,
            &mut SequentialIds::default()
        )
        .unwrap()
    );
    check_exact_page_bodies(&imported);
    golden("obsidian", "pages-plan", &imported);

    let root = imported.root().unwrap();
    assert_eq!(root.title, "Research Vault");
    assert_eq!(root.origin.created.as_deref(), Some("2025-01-06T00:00:00Z"));
    assert!(
        matches!(root.body[0].kind, BlockKind::Table(ref table) if table.header_column && table.rows.len() == 1)
    );
    let fieldwork = page(&imported, "Fieldwork");
    assert_eq!(fieldwork.origin.path.as_str(), "Fieldwork.md");
    assert_eq!(
        fieldwork.origin.updated.as_deref(),
        Some("2025-02-01T08:10:00+08:00")
    );
    assert!(matches!(&fieldwork.body[0].kind, BlockKind::Table(table)
        if table.rows.iter().any(|row| matches!(row[1].text.as_slice(), [Inline::PageMention { .. }]))));
    let site = page(&imported, "Site 2");
    let index = page(&imported, "Index");
    let heading = site
        .body
        .iter()
        .find(|block| matches!(block.kind, BlockKind::Heading { level: 1, .. }))
        .unwrap();
    let paragraph_anchor = |needle: &str| {
        site.body
            .iter()
            .find_map(|block| {
                let [Inline::Text { text, .. }] = block.text()? else {
                    return None;
                };
                (text == needle).then_some(block.id.as_deref()).flatten()
            })
            .unwrap()
    };
    let paragraph = paragraph_anchor("Rain and samples.");
    let own_heading = index
        .body
        .iter()
        .find(|block| matches!(block.kind, BlockKind::Heading { level: 1, .. }))
        .unwrap();
    let href = |label: &str| {
        index
            .body
            .iter()
            .filter_map(Block::text)
            .flatten()
            .find_map(|inline| {
                let Inline::Link { href, content } = inline else {
                    return None;
                };
                matches!(content.as_slice(), [run] if run.text == label).then_some(href.as_str())
            })
            .unwrap()
    };
    let first_visit = format!(
        "nodex://pages/{}#{}",
        site.id,
        heading.id.as_deref().unwrap()
    );
    assert_eq!(href("Site 2#First Visit!"), first_visit);
    assert_eq!(href("Relative note"), first_visit);
    assert_eq!(
        href("Site 2#^sample-one"),
        format!("nodex://pages/{}#{paragraph}", site.id)
    );
    assert_eq!(
        href("#Reading List"),
        format!(
            "nodex://pages/{}#{}",
            index.id,
            own_heading.id.as_deref().unwrap()
        )
    );
    let site_text = nodex_markdown::write(&site.body);
    assert!(!site_text.contains("^sample-one"));
    assert!(!site_text.contains("This is a comment"));
    assert!(site.body.iter().any(|block| matches!(
        block.kind,
        BlockKind::Image {
            width: Some(300),
            ..
        }
    )));
    assert!(
        index
            .body
            .iter()
            .any(|block| matches!(&block.kind, BlockKind::PageRef { page } if page == &site.id))
    );
    assert_eq!(
        index
            .body
            .iter()
            .filter(|block| matches!(block.kind, BlockKind::Callout { .. }))
            .count(),
        2
    );
    assert!(index.body.iter().any(|block| matches!(&block.kind, BlockKind::Callout { icon, .. }
        if icon == "💡" && block.children.first().and_then(Block::text).unwrap_or_default().iter()
            .any(|item| matches!(item, Inline::Text { style, .. } if style.background == Some(Color::Yellow))))));
    assert!(index.body.iter().any(|block| matches!(&block.kind, BlockKind::Code { code, .. }
        if code == "[[not a link]]\n==not highlight==\n%%keep code%%\n^code-id\n[^study]: literal code")));
    assert!(index.body.iter().filter_map(Block::text).flatten().any(|inline| {
        matches!(inline, Inline::Text { text, style } if style.code && text == "[[not a link]] ==not highlight== %%keep%%")
    }));
    assert!(
        index
            .body
            .iter()
            .any(|block| matches!(&block.kind, BlockKind::Code { code, .. }
        if code == "[[also code]] ==also code=="))
    );
    assert!(index.body.iter().any(|block| {
        matches!(block.kind, BlockKind::Quote { .. })
            && block.children.iter().any(|child| {
                matches!(&child.kind, BlockKind::Code { code, .. }
            if code == "![[not a page reference]]\n==not styled== %%keep nested code%%")
            })
    }));
    let index_inlines = || index.body.iter().filter_map(Block::text).flatten();
    assert!(
        index_inlines().any(|inline| matches!(inline, Inline::Text { text, style }
        if text == " stays plain." && style.background.is_none()))
    );
    assert!(
        index_inlines().any(|inline| matches!(inline, Inline::Text { text, style }
        if text == "[[code link]] ==code marker==" && style.code && style.background.is_none()))
    );
    assert!(
        index_inlines().any(|inline| matches!(inline, Inline::Text { text, style }
        if text == " inside the highlight" && style.background == Some(Color::Yellow)))
    );
    assert!(
        imported
            .notices
            .iter()
            .any(|notice| notice.code == NoticeCode::Footnotes && notice.count == 1)
    );
    assert!(
        imported
            .notices
            .iter()
            .any(|notice| notice.code == NoticeCode::LiveQuery && notice.count == 1)
    );
    assert!(
        imported
            .notices
            .iter()
            .any(|notice| notice.code == NoticeCode::UnreadableDrawing && notice.count == 1)
    );
    assert!(
        imported
            .items
            .iter()
            .any(|item| matches!(item, PlanItem::FileEntry(entry)
        if entry.page_id == fieldwork.id && entry.path == "Exports/measurements.csv"))
    );
    let drawing = imported
        .items
        .iter()
        .find_map(|item| match item {
            PlanItem::Canvas(drawing) if drawing.title == "Sampling plan" => Some(drawing),
            _ => None,
        })
        .unwrap();
    let image = imported
        .items
        .iter()
        .find_map(|item| match item {
            PlanItem::File(file) if file.path.as_str() == "Attachments/pixel.png" => Some(file),
            _ => None,
        })
        .unwrap();
    assert!(matches!(&imported.items[0], PlanItem::File(file) if file.id == image.id));
    assert!(root.body.iter().filter_map(Block::text).flatten().any(|inline| {
        matches!(inline, Inline::Image(inline_image) if inline_image.url == format!("nodex://files/{}", image.id))
    }));
    assert!(
        !imported
            .items
            .iter()
            .any(|item| matches!(item, PlanItem::FileEntry(entry)
        if entry.file_id == image.id))
    );
    assert!(index.body.iter().filter_map(Block::text).flatten().any(|inline| matches!(
        inline, Inline::Attachment(attachment) if attachment.link && attachment.name == "linked PDF"
    )));
    assert_eq!(drawing.elements[1]["text"], "Sampling area — 研究 🗺");
    let drawing_slot = drawing.elements[2]["fileId"].as_str().unwrap();
    assert_eq!(drawing.files.get(drawing_slot), Some(&image.id));

    let (network_index, network) = imported
        .items
        .iter()
        .enumerate()
        .find_map(|(index, item)| match item {
            PlanItem::Canvas(canvas) if canvas.title == "Network" => Some((index, canvas)),
            _ => None,
        })
        .unwrap();
    assert_eq!(
        network.parent,
        PlanParent::Page {
            page_id: fieldwork.id.clone()
        }
    );
    let (map_index, map) = imported
        .items
        .iter()
        .enumerate()
        .find_map(|(index, item)| match item {
            PlanItem::File(file) if file.path.as_str() == "Attachments/canvas-only.png" => {
                Some((index, file))
            }
            _ => None,
        })
        .unwrap();
    assert!(map_index < network_index);
    assert_eq!(network.elements[1]["type"], "image");
    assert_eq!(
        network
            .files
            .get(network.elements[1]["fileId"].as_str().unwrap()),
        Some(&map.id)
    );
    assert!(
        !imported
            .items
            .iter()
            .any(|item| matches!(item, PlanItem::FileEntry(entry) if entry.file_id == map.id))
    );
    assert_eq!(
        network.elements[2]["link"],
        format!(
            "nodex://pages/{}#{}",
            site.id,
            paragraph_anchor("An anchor only the Canvas uses.")
        )
    );
    assert_eq!(network.elements[4]["type"], "arrow");
    assert!(network.elements[4]["endArrowhead"].is_null());
    assert!(
        imported
            .items
            .iter()
            .any(|item| matches!(item, PlanItem::FileEntry(entry)
        if entry.page_id == root.id && entry.path == "Attachments/canvas-handout.txt"))
    );
}

#[test]
fn a_collection_folder_can_become_a_workflow_database() {
    let source = detect(&fixture("obsidian/Research Vault")).unwrap();
    let mut options = PlanOptions::default();
    options
        .modes
        .insert(SourcePath::new("Books").unwrap(), ContainerMode::Database);
    let imported = plan(
        source.source.as_ref(),
        source.kind,
        &options,
        &mut SequentialIds::default(),
    )
    .unwrap();
    check_exact_page_bodies(&imported);
    let database = imported
        .items
        .iter()
        .find_map(|item| match item {
            PlanItem::Database(database) => Some(database),
            _ => None,
        })
        .unwrap();
    let schema = |name| {
        &database
            .properties
            .iter()
            .find(|property| property.name == name)
            .unwrap()
            .schema
    };
    assert!(matches!(schema("author"), PlanPropertySchema::Select));
    assert!(matches!(schema("rating"), PlanPropertySchema::Number));
    assert!(matches!(schema("read date"), PlanPropertySchema::Date));
    assert!(matches!(schema("entered"), PlanPropertySchema::Datetime));
    assert!(matches!(schema("local check-in"), PlanPropertySchema::Text));
    assert!(imported.notices.iter().any(|notice| {
        notice.code == NoticeCode::PropertyBecameText
            && notice
                .samples
                .iter()
                .any(|sample| sample.detail.as_deref() == Some("local check-in"))
    }));

    assert!(matches!(schema("verified"), PlanPropertySchema::Checkbox));
    assert!(matches!(schema("topics"), PlanPropertySchema::MultiSelect));
    assert!(matches!(
        schema("related"),
        PlanPropertySchema::Relation { many: true, .. }
    ));
    assert!(matches!(schema("outside"), PlanPropertySchema::Text));
    assert_eq!(database.views[1].group_by.as_deref(), Some("status"));
    let root = imported.root().unwrap();
    let books = page(&imported, "Books");
    let parent = PlanParent::Page {
        page_id: books.id.clone(),
    };
    assert_eq!(
        books.parent,
        PlanParent::Page {
            page_id: root.id.clone()
        }
    );
    assert_eq!(
        nodex_markdown::write(&books.body),
        "The bookshelf folder note."
    );
    let children: Vec<_> = imported
        .items
        .iter()
        .filter(|item| match item {
            PlanItem::Database(database) => database.parent == parent,
            PlanItem::Page(page) => page.parent == parent,
            _ => false,
        })
        .collect();
    assert!(matches!(children.as_slice(),
        [PlanItem::Database(database), PlanItem::Page(archive)]
            if database.title == "Books" && archive.title == "Archive"));
    let book = page(&imported, "Atlas 2");
    assert_eq!(
        book.parent,
        PlanParent::DataSource {
            data_source_id: database.data_source_id.clone()
        }
    );
    assert!(book.values.contains(&PlanValue::Status {
        stage: WorkflowStage::Doing
    }));
    assert!(imported.items.iter().any(|item| matches!(item, PlanItem::Relations(relation)
        if relation.page_id == book.id && relation.target_page_ids == [page(&imported, "Field Guide").id.clone()])));
    golden("obsidian", "database-plan", &imported);
}

#[test]
fn database_folders_keep_a_page_only_when_the_source_needs_one() {
    let temp = tempfile::tempdir().unwrap();
    for folder in ["Flat", "Nested"] {
        std::fs::create_dir(temp.path().join(folder)).unwrap();
        for number in 1..=5 {
            std::fs::write(
                temp.path().join(format!("{folder}/Book {number}.md")),
                format!("---\nauthor: An author\nrating: {number}\n---\nBook {number}"),
            )
            .unwrap();
        }
    }
    std::fs::create_dir(temp.path().join("Nested/Archive")).unwrap();
    std::fs::write(temp.path().join("Nested/Archive/Old.md"), "Old note").unwrap();

    let source = detect(temp.path()).unwrap();
    let preview = outline(source.source.as_ref(), source.kind).unwrap();
    let [flat, nested] = preview.root.children.as_slice() else {
        panic!("Expected two folders");
    };
    assert!(!flat.database.as_ref().unwrap().keeps_folder_page);
    assert!(nested.database.as_ref().unwrap().keeps_folder_page);

    let imported = plan(
        source.source.as_ref(),
        source.kind,
        &PlanOptions {
            modes: [
                (flat.key.clone(), ContainerMode::Database),
                (nested.key.clone(), ContainerMode::Database),
            ]
            .into(),
            skipped: [nested.children[0].key.clone()].into(),
        },
        &mut SequentialIds::default(),
    )
    .unwrap();
    let root = imported.root().unwrap();
    let nested = page(&imported, "Nested");
    let parent = PlanParent::Page {
        page_id: root.id.clone(),
    };
    let top_level: Vec<_> = imported
        .items
        .iter()
        .filter(|item| match item {
            PlanItem::Database(database) => database.parent == parent,
            PlanItem::Page(page) => page.parent == parent,
            _ => false,
        })
        .collect();
    assert!(matches!(top_level.as_slice(),
        [PlanItem::Database(flat), PlanItem::Page(page)]
            if flat.title == "Flat" && page.id == nested.id));
    assert_eq!(imported.totals.pages, 12);
    assert_eq!(imported.totals.databases, 2);
}

#[test]
fn plain_markdown_resolves_wikilinks_and_relative_links() {
    let source = detect(&fixture("markdown/Project Notes")).unwrap();
    assert_eq!(source.kind, SourceKind::Markdown);
    let preview = outline(source.source.as_ref(), source.kind).unwrap();
    golden("markdown", "outline", &preview);
    let imported = plan(
        source.source.as_ref(),
        source.kind,
        &PlanOptions::default(),
        &mut SequentialIds::default(),
    )
    .unwrap();
    check_exact_page_bodies(&imported);
    golden("markdown", "plan", &imported);
    let root = imported.root().unwrap();
    assert_eq!(root.body, vec![Block::empty_paragraph()]);
    let readme = page(&imported, "Readme");
    assert!(readme.body.iter().filter_map(Block::text).flatten().any(|inline| {
        matches!(inline, Inline::Text { text, .. } if text.contains("[[Readme]] and ==plain text=="))
    }));
    let guide = page(&imported, "Local Guide");
    assert!(guide.body[0].id.is_some());
    assert!(
        readme
            .body
            .iter()
            .filter_map(Block::text)
            .flatten()
            .any(|inline| { matches!(inline, Inline::PageMention { page } if page == &guide.id) })
    );
    assert!(
        imported
            .notices
            .iter()
            .any(|notice| notice.code == NoticeCode::UnsupportedBlock)
    );
    assert_eq!(imported.totals.unresolved_links, 1);
}

#[test]
fn embedded_drawing_files_reopen_from_the_serialized_plan() {
    let source = detect(&fixture("obsidian/Research Vault")).unwrap();
    let imported = plan(
        source.source.as_ref(),
        source.kind,
        &PlanOptions::default(),
        &mut SequentialIds::default(),
    )
    .unwrap();
    let imported: Plan = serde_json::from_str(&serde_json::to_string(&imported).unwrap()).unwrap();
    let canvas = imported
        .items
        .iter()
        .find_map(|item| match item {
            PlanItem::Canvas(canvas) if canvas.title == "Portable sketch" => Some(canvas),
            _ => None,
        })
        .unwrap();
    let file_id = &canvas.files["inline-image"];
    let attachment = imported
        .items
        .iter()
        .find_map(|item| match item {
            PlanItem::File(file) if &file.id == file_id => Some(file),
            _ => None,
        })
        .unwrap();
    let mut stream = attachment.open(source.source.as_ref()).unwrap();
    let mut bytes = Vec::new();
    stream.read_to_end(&mut bytes).unwrap();
    assert_eq!(attachment.mime.as_deref(), Some("image/png"));
    assert_eq!(
        bytes,
        std::fs::read(fixture("obsidian/Research Vault/Attachments/pixel.png")).unwrap()
    );
    assert_eq!(attachment.size as usize, bytes.len());
}

#[test]
fn skipping_a_folder_also_leaves_out_its_sibling_folder_note() {
    let source = detect(&fixture("obsidian/Research Vault")).unwrap();
    let mut options = PlanOptions::default();
    options
        .skipped
        .insert(SourcePath::new("Fieldwork").unwrap());
    let imported = plan(
        source.source.as_ref(),
        source.kind,
        &options,
        &mut SequentialIds::default(),
    )
    .unwrap();
    assert!(pages(&imported).all(|page| !page.origin.path.as_str().starts_with("Fieldwork")));
    assert!(imported.notices.iter().any(|notice| {
        notice.code == NoticeCode::UnresolvedLink
            && notice
                .samples
                .iter()
                .any(|sample| sample.detail.as_deref() == Some("Fieldwork"))
    }));
}

#[test]
fn a_decomposed_filename_resolves_from_both_spellings() {
    // Git may normalize fixture filenames on macOS, so create the source spelling explicitly.
    let temp = tempfile::tempdir().unwrap();
    std::fs::write(
        temp.path().join("Cafe\u{301}.md"),
        "A decomposed source filename.",
    )
    .unwrap();
    std::fs::write(temp.path().join("Index.md"), "[[Café]], [[Cafe\u{301}]].").unwrap();
    let detected = detect(temp.path()).unwrap();
    let imported = plan(
        detected.source.as_ref(),
        detected.kind,
        &PlanOptions::default(),
        &mut SequentialIds::default(),
    )
    .unwrap();
    check_exact_page_bodies(&imported);
    let target = page(&imported, "Café");
    let mentions = page(&imported, "Index").body[0]
        .text()
        .unwrap()
        .iter()
        .filter(|inline| matches!(inline, Inline::PageMention { page } if page == &target.id))
        .count();
    assert_eq!(mentions, 2);
    assert_eq!(imported.totals.unresolved_links, 0);
}
