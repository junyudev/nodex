//! A Page move changes its placement, never its owned Document.
//! Each structural replay captures the return trip before detaching any root.

use super::*;
use nodex_core_contracts::library::LibraryStructuralEditResult;

struct PageRelocationSiblingPlacement {
    parent_block_id: Option<String>,
    previous_sibling_id: Option<String>,
    next_sibling_id: Option<String>,
}

fn materialized_sibling_placement(
    blocks: &[MaterializedBlockNode],
    target_block_id: &str,
    parent_block_id: Option<&str>,
) -> Option<PageRelocationSiblingPlacement> {
    for (index, block) in blocks.iter().enumerate() {
        if block.id == target_block_id {
            return Some(PageRelocationSiblingPlacement {
                parent_block_id: parent_block_id.map(str::to_owned),
                previous_sibling_id: index
                    .checked_sub(1)
                    .and_then(|previous| blocks.get(previous))
                    .map(|sibling| sibling.id.clone()),
                next_sibling_id: blocks.get(index + 1).map(|sibling| sibling.id.clone()),
            });
        }
        if let Some(placement) =
            materialized_sibling_placement(&block.children, target_block_id, Some(&block.id))
        {
            return Some(placement);
        }
    }
    None
}

fn materialized_child_ids(
    blocks: &[MaterializedBlockNode],
    parent_block_id: &str,
) -> Option<Vec<String>> {
    for block in blocks {
        if block.id == parent_block_id {
            return Some(
                block
                    .children
                    .iter()
                    .map(|child| child.id.clone())
                    .collect(),
            );
        }
        if let Some(children) = materialized_child_ids(&block.children, parent_block_id) {
            return Some(children);
        }
    }
    None
}

const PAGE_RELOCATION_UNDO_RECIPE_VERSION: u32 = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Delivery {
    Timeline,
    MovePage,
    Decision,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Recipe {
    version: u32,
    pub(super) delivery: Delivery,
    pub(super) project_id: Option<String>,
    pub(super) library_id: String,
    pub(super) store_epoch: String,
    pub(super) page_ids: Vec<String>,
    pub(super) source: Placement,
    pub(super) current: LibraryBlockTransferSource,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Placement {
    Library {
        runs: Vec<Run>,
    },
    Page {
        page_id: String,
        document_id: String,
        generation: i64,
        runs: Vec<Run>,
        shells: BTreeMap<String, MaterializedBlockNode>,
        placeholder_block_id: Option<String>,
    },
    DataSource {
        data_source_id: String,
        positions: BTreeMap<String, ViewPositions>,
        retained_values: BTreeMap<String, RowValues>,
    },
}

#[derive(Deserialize, Serialize)]
pub(super) struct ViewPositions {
    semantic_reset_epoch: i64,
    runs: Vec<Run>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct Run {
    page_ids: Vec<String>,
    parent_block_id: Option<String>,
    previous: Option<String>,
    next: Option<String>,
}

// Join adjacent selected siblings before detaching anything. The selection's drag
// order can differ from the order in the Document, Library and each individual View.
fn runs(
    roots: &[PreparedPageOwnershipRoot],
    mut placement: impl FnMut(&str) -> Result<PageRelocationSiblingPlacement, StoreError>,
) -> Result<Vec<Run>, StoreError> {
    let mut positions = BTreeMap::new();
    for root in roots {
        check_request_interruption()?;
        positions.insert(root.page_id.clone(), placement(&root.page_id)?);
    }
    let mut result = Vec::new();
    for root in roots {
        let first = &positions[&root.page_id];
        if first
            .previous_sibling_id
            .as_ref()
            .is_some_and(|id| positions.contains_key(id))
        {
            continue;
        }
        let mut page_ids = vec![root.page_id.clone()];
        let mut next = first.next_sibling_id.as_ref();
        while let Some((id, position)) = next.and_then(|id| positions.get_key_value(id)) {
            page_ids.push(id.clone());
            next = position.next_sibling_id.as_ref();
        }
        result.push(Run {
            page_ids,
            parent_block_id: first.parent_block_id.clone(),
            previous: first.previous_sibling_id.clone(),
            next: next.cloned(),
        });
    }
    Ok(result)
}

impl PageOwnershipHistory {
    pub(super) fn capture(
        &self,
        connection: &Connection,
        library_id: &str,
        prepared: &PreparedPageOwnershipTransfer,
    ) -> Result<Option<(Delivery, Placement)>, StoreError> {
        let delivery = match self {
            Self::RecordRelocation(delivery) => *delivery,
            Self::UndoRelocation { recipe, .. } if recipe.delivery == Delivery::Timeline => {
                Delivery::Timeline
            }
            _ => return Ok(None),
        };
        if delivery == Delivery::Timeline
            && let PreparedPageOwnershipSource::DataSource { data_source_id } = &prepared.source
        {
            // Reordering in place belongs to Database history. A change of
            // membership also removes Parent edges, including other rows' links.
            if matches!(&prepared.target, PreparedPageOwnershipTarget::DataSource { destination } if destination.data_source_id == *data_source_id)
                || removes_parent_edges(connection, data_source_id, &prepared.roots)?
            {
                if matches!(self, Self::UndoRelocation { .. }) {
                    return Err(conflict("A moved Page acquired a Parent or Subtask"));
                }
                return Ok(None);
            }
        }
        let placement = Placement::capture(connection, library_id, prepared)?;
        Ok(Some((delivery, placement)))
    }

    pub(super) fn library_anchors(
        &self,
        connection: &Connection,
        library_id: &str,
    ) -> Result<BTreeMap<String, Option<String>>, StoreError> {
        let mut anchors = BTreeMap::new();
        let Self::UndoRelocation { recipe, .. } = self else {
            return Ok(anchors);
        };
        let Placement::Library { runs } = &recipe.source else {
            return Ok(anchors);
        };
        for run in runs {
            let before = resolve_library_page_relocation_anchor(
                connection,
                library_id,
                run.previous.as_deref(),
                run.next.as_deref(),
            )?;
            for id in &run.page_ids {
                anchors.insert(id.clone(), before.clone());
            }
        }
        Ok(anchors)
    }

    pub(super) fn structural_result(
        &self,
        result: &LibraryBlockTransferResult,
        affected_pages: &[String],
    ) -> Option<LibraryStructuralEditResult> {
        let Self::UndoRelocation { recipe, .. } = self else {
            return None;
        };
        if recipe.delivery != Delivery::Timeline {
            return None;
        }
        Some(history::structural_result(
            affected_pages.to_vec(),
            result.source_root_block_ids.clone(),
            result.result_root_block_ids.clone(),
            result.document_commits.clone(),
            result.history.clone(),
            result.affected_database_ids.clone(),
        ))
    }
}

fn removes_parent_edges(
    connection: &Connection,
    source: &str,
    roots: &[PreparedPageOwnershipRoot],
) -> Result<bool, StoreError> {
    let mut edges = connection.prepare(
        "SELECT EXISTS(SELECT 1 FROM data_source_relation_edges
           WHERE property_id = 'task_parent' AND source_data_source_id = ?1 AND source_membership_id = ?2)
             OR EXISTS(SELECT 1 FROM data_source_relation_edges
           WHERE property_id = 'task_parent' AND source_data_source_id = ?1 AND target_page_block_id = ?3)",
    )?;
    for root in roots {
        let member = root
            .source_membership
            .as_ref()
            .ok_or_else(|| corrupt("Missing Page membership"))?;
        if edges.query_row(params![source, member.membership_id, root.page_id], |row| {
            row.get(0)
        })? {
            return Ok(true);
        }
    }
    Ok(false)
}

impl Placement {
    fn capture(
        connection: &Connection,
        library_id: &str,
        prepared: &PreparedPageOwnershipTransfer,
    ) -> Result<Self, StoreError> {
        let roots = &prepared.roots;
        match &prepared.source {
            PreparedPageOwnershipSource::Library => Ok(Self::Library {
                runs: runs(roots, |id| {
                    let (previous_sibling_id, next_sibling_id) =
                        library_sibling_anchors(connection, library_id, id)?;
                    Ok(PageRelocationSiblingPlacement {
                        parent_block_id: None,
                        previous_sibling_id,
                        next_sibling_id,
                    })
                })?,
            }),
            PreparedPageOwnershipSource::Document {
                document_id,
                page_id,
            } => {
                let document = prepared
                    .source_document
                    .as_ref()
                    .ok_or_else(|| corrupt("Page relocation lost its source Document"))?;
                Ok(Self::Page {
                    page_id: page_id.clone(),
                    document_id: document_id.clone(),
                    generation: document.authority.head.generation,
                    runs: runs(roots, |id| {
                        materialized_sibling_placement(
                            &document.base_materialization.block_tree,
                            id,
                            None,
                        )
                        .ok_or_else(|| conflict("Page no longer has its source placement"))
                    })?,
                    shells: roots
                        .iter()
                        .map(|root| (root.page_id.clone(), root.shell.clone()))
                        .collect(),
                    placeholder_block_id: document.placeholder_block_id.clone(),
                })
            }
            PreparedPageOwnershipSource::DataSource { data_source_id } => {
                let mut positions = BTreeMap::new();
                for view_id in active_views(connection, data_source_id)? {
                    let mut semantic_reset_epoch = 0;
                    let runs = runs(roots, |id| {
                        let anchors =
                            crate::database::capture_page_order_anchors(connection, &view_id, id)?;
                        semantic_reset_epoch = anchors.semantic_reset_epoch;
                        Ok(PageRelocationSiblingPlacement {
                            parent_block_id: None,
                            previous_sibling_id: anchors.previous_page_id,
                            next_sibling_id: anchors.next_page_id,
                        })
                    })?;
                    positions.insert(
                        view_id,
                        ViewPositions {
                            semantic_reset_epoch,
                            runs,
                        },
                    );
                }
                Ok(Self::DataSource {
                    data_source_id: data_source_id.clone(),
                    positions,
                    retained_values: roots
                        .iter()
                        .map(|root| {
                            let values = row_values(connection, data_source_id, &root.page_id)?;
                            Ok((root.page_id.clone(), values))
                        })
                        .collect::<Result<_, StoreError>>()?,
                })
            }
        }
    }

    fn target(
        &self,
        connection: &Connection,
        library_id: &str,
    ) -> Result<LibraryBlockTransferTarget, StoreError> {
        Ok(match self {
            Self::Library { .. } => LibraryBlockTransferTarget::Library {
                library_id: library_id.into(),
                before_block_id: None,
            },
            Self::Page { page_id, .. } => LibraryBlockTransferTarget::Page {
                page_id: page_id.clone(),
                parent_block_id: None,
                before_block_id: None,
            },
            Self::DataSource { data_source_id, .. } => LibraryBlockTransferTarget::DataSource {
                data_source_id: data_source_id.clone(),
                placement: Box::new(LibraryBlockTransferDataSourcePlacement::Direct {
                    view_id: active_views(connection, data_source_id)?
                        .into_iter()
                        .next()
                        .ok_or_else(|| conflict("Page has no View to restore"))?,
                    preferences_override: DatabaseViewPreferencesOverrideInput::default(),
                    group_key: None,
                    before_page_id: None,
                    sorted_property_values: Vec::new(),
                }),
            },
        })
    }

    pub(super) fn document_operations(
        &self,
        base: &PageOwnershipDocumentBase,
    ) -> Result<Vec<DocumentBlockOperation>, StoreError> {
        let Self::Page {
            document_id,
            generation,
            runs,
            shells,
            placeholder_block_id,
            ..
        } = self
        else {
            return Err(corrupt("Missing Page placement"));
        };
        if *document_id != base.authority.head.id || *generation != base.authority.head.generation {
            return Err(conflict("Page relocation source Document changed"));
        }
        let tree = &base.base_materialization.block_tree;
        let mut operations = Vec::new();
        for run in runs {
            let siblings = match &run.parent_block_id {
                Some(parent) => materialized_child_ids(tree, parent)
                    .ok_or_else(|| conflict("Subpage parent is no longer available"))?,
                None => tree.iter().map(|block| block.id.clone()).collect(),
            };
            let before = resolve_page_relocation_sibling_anchor(
                &siblings,
                run.previous.as_deref(),
                run.next.as_deref(),
            )?;
            for page in &run.page_ids {
                operations.push(DocumentBlockOperation::InsertBlock {
                    block: shells[page].clone(),
                    parent_block_id: run.parent_block_id.clone(),
                    before_block_id: before.clone(),
                });
            }
        }
        if let Some(id) = placeholder_block_id {
            if !tree.contains(&empty_paragraph(id)) {
                return Err(conflict("Page relocation placeholder changed"));
            }
            operations.push(DocumentBlockOperation::DeleteBlock {
                block_id: id.clone(),
            });
        }
        Ok(operations)
    }
}

fn active_views(connection: &Connection, source: &str) -> Result<Vec<String>, StoreError> {
    Ok(connection
        .prepare(
            "SELECT id FROM database_views
             WHERE data_source_id = ?1 AND lifecycle = 'active' ORDER BY id",
        )?
        .query_map([source], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

type RowValues = BTreeMap<String, (String, Value)>;

// Memberships retain their values when a Page leaves. An unset Property
// has the same logical value as an explicit null.
fn row_values(connection: &Connection, source: &str, page: &str) -> Result<RowValues, StoreError> {
    check_request_interruption()?;
    let mut statement = connection.prepare_cached(
        "SELECT property.id, property.value_type, coalesce(value.value_json, 'null')
         FROM data_source_page_memberships membership
         JOIN data_source_properties property ON property.data_source_id = membership.data_source_id
           AND property.lifecycle = 'active'
         LEFT JOIN data_source_property_values value ON value.data_source_id = property.data_source_id
           AND value.membership_id = membership.id AND value.property_id = property.id
         WHERE membership.data_source_id = ?1 AND membership.page_block_id = ?2",
    )?;
    let mut rows = statement.query(params![source, page])?;
    let mut values = RowValues::new();
    while let Some(row) = rows.next()? {
        let value = serde_json::from_str(&row.get::<_, String>(2)?)
            .map_err(|_| corrupt("Invalid retained Property value"))?;
        values.insert(row.get(0)?, (row.get(1)?, value));
    }
    Ok(values)
}

impl Recipe {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn seal(
        operation_id: &str,
        store_epoch: &str,
        library_id: &str,
        project_id: Option<&str>,
        target: &PreparedPageOwnershipTarget,
        page_ids: &[String],
        delivery: Delivery,
        source: Placement,
    ) -> Result<history::Prepared, StoreError> {
        let current = match target {
            PreparedPageOwnershipTarget::Library { .. } => LibraryBlockTransferSource::Library {
                library_id: library_id.to_owned(),
            },
            PreparedPageOwnershipTarget::Document { page_id, .. } => {
                LibraryBlockTransferSource::Page {
                    page_id: page_id.clone(),
                }
            }
            PreparedPageOwnershipTarget::DataSource { destination } => {
                LibraryBlockTransferSource::DataSource {
                    data_source_id: destination.data_source_id.clone(),
                }
            }
        };
        let recipe = Self {
            version: PAGE_RELOCATION_UNDO_RECIPE_VERSION,
            delivery,
            project_id: project_id.map(str::to_owned),
            library_id: library_id.into(),
            store_epoch: store_epoch.into(),
            page_ids: page_ids.to_vec(),
            source,
            current,
        };
        history::prepare_relocation(operation_id, &recipe)
    }

    // Only the returning rows are about to become visible again. The current
    // destination's values and positions are captured for the opposite move.
    fn check_retained_values(&self, connection: &Connection) -> Result<(), StoreError> {
        let Placement::DataSource {
            data_source_id,
            retained_values,
            ..
        } = &self.source
        else {
            return Ok(());
        };
        for (page, expected) in retained_values {
            let current = row_values(connection, data_source_id, page)?;
            if expected
                .iter()
                .any(|(id, value)| current.get(id) != Some(value))
            {
                return Err(conflict(
                    "A retained Property value changed after the Page moved",
                ));
            }
        }
        Ok(())
    }

    pub(super) fn restore_positions(
        &self,
        connection: &Connection,
        now: &str,
    ) -> Result<(Vec<String>, BTreeMap<String, i64>), StoreError> {
        let Placement::DataSource {
            data_source_id,
            positions,
            ..
        } = &self.source
        else {
            return Ok((Vec::new(), BTreeMap::new()));
        };
        let mut revisions = BTreeMap::new();
        let active = active_views(connection, data_source_id)?;
        // Membership re-entry has already placed the rows in any new Views.
        for view_id in &active {
            let Some(view) = positions.get(view_id) else {
                continue;
            };
            for run in &view.runs {
                let mut anchors = crate::database::PageOrderAnchors {
                    semantic_reset_epoch: view.semantic_reset_epoch,
                    previous_page_id: run.previous.clone(),
                    next_page_id: run.next.clone(),
                };
                for id in &run.page_ids {
                    let position = crate::database::restore_page_order_anchors(
                        connection, view_id, id, &anchors, now,
                    )?;
                    revisions.insert(format!("viewPosition:{view_id}:{id}"), position.revision);
                    anchors.previous_page_id = Some(id.clone());
                    anchors.next_page_id = None;
                }
            }
        }
        for page in &self.page_ids {
            let member: String = connection.query_row(
                "SELECT id FROM data_source_page_memberships
                 WHERE data_source_id = ?1 AND page_block_id = ?2 AND removed_at IS NULL",
                params![data_source_id, page],
                |row| row.get(0),
            )?;
            crate::database::refresh_copied_page_projection(
                connection,
                page,
                Some(&member),
                Some(data_source_id),
                now,
            )?;
        }
        Ok((active, revisions))
    }

    fn intent(
        &self,
        connection: &Connection,
    ) -> Result<LibraryBlockTransferLogicalIntent, StoreError> {
        // Library placement inserts each Page before its run's resolved anchor.
        // Documents and Views instead compile their own independent run order.
        let root_block_ids = match &self.source {
            Placement::Library { runs } => runs
                .iter()
                .flat_map(|run| run.page_ids.iter().cloned())
                .collect(),
            _ => self.page_ids.clone(),
        };
        Ok(LibraryBlockTransferLogicalIntent {
            actor: Value::Null,
            mode: LibraryBlockTransferMode::Move,
            root_block_ids,
            causal_dependencies: Vec::new(),
            source: self.current.clone(),
            target: self.source.target(connection, &self.library_id)?,
            promotion_policy: LibraryPagePromotionPolicy::Literal,
        })
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn reverse(
    connection: &Connection,
    context: &BoundModuleContext,
    library_id: &str,
    operation_id: &str,
    store_epoch: &str,
    request_hash: &str,
    token: &LibraryBlockTransferUndoToken,
    project_id: Option<&str>,
    recipe: Recipe,
    assets_root: &Path,
    attached_scope: Option<&DurableMutationScope<'_>>,
) -> Result<LibraryApplyOutcome, StoreError> {
    if context.library_id.0 != library_id {
        return Err(unauthorized("Page relocation belongs to another Library"));
    }
    if recipe.version != PAGE_RELOCATION_UNDO_RECIPE_VERSION
        || recipe.project_id.as_deref() != project_id
        || recipe.library_id != library_id
        || recipe.store_epoch != store_epoch
    {
        return Err(corrupt("Page relocation history identity changed"));
    }
    let intent = recipe.intent(connection)?;
    let authority = PageOwnershipTransferContext::ProductRoute {
        project_id: routing_project_id(context),
    };
    let prepared = prepare_page_ownership_transfer(
        connection,
        library_id,
        operation_id,
        &intent,
        authority,
        PagePlacement::Restore(&recipe.source),
        None,
    )?;
    recipe.check_retained_values(connection)?;
    apply_with_authority(
        connection,
        context,
        library_id,
        operation_id,
        store_epoch,
        request_hash,
        &intent,
        assets_root,
        authority,
        PageOwnershipHistory::UndoRelocation {
            recipe: Box::new(recipe),
            token: token.clone(),
        },
        attached_scope,
        PreparedBlockTransfer::PageOwnership(Box::new(prepared)),
    )
}

// Replay has no caller-supplied placement to correct. A vanished anchor, a new
// ownership cycle or a changed schema is a lasting conflict with the saved move.
pub(super) fn replay_error(error: StoreError) -> StoreError {
    match error.code {
        StoreErrorCode::NotFound
        | StoreErrorCode::InvalidInput
        | StoreErrorCode::RevisionConflict => {
            StoreError::new(StoreErrorCode::RevisionConflict, error.message, false)
        }
        _ => error,
    }
}
