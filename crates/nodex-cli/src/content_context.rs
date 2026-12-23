//! Where a content command runs.
//!
//! Pages, Databases and Files belong to the Library, so a command that names its resources runs
//! anywhere. A Project only supplies what the command leaves out: a default Database, and the
//! Follow-ups that receive a message. Ask for a default through [`ContentContext`] at the point
//! that needs it, never on the way into a command.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use nodex_core_contracts::collection::CollectionWindowRequest;
use nodex_core_contracts::workspace::{
    ProjectLifecycle, ProjectWorkspaceProject, ProjectWorkspaceRead, ProjectWorkspaceReadValue,
};
use nodex_core_protocol::client::CoreClient;

use crate::error::{CliError, CliErrorCode};
use crate::runtime::{looks_like_uuid, unwrap_workspace};

/// Who decides the Project a command runs in.
#[derive(Clone, Debug)]
pub(crate) enum ProjectSelector {
    /// `--project`, by ID or unique name.
    Flag(String),
    /// The chat's own Project. A chat without one stays in the Library wherever its shell goes,
    /// so changing directory never changes what a command means.
    Chat(Option<String>),
    /// Outside a chat, the Project whose source or managed worktree contains this directory.
    WorkingDirectory(PathBuf),
}

#[derive(Debug)]
pub(crate) struct ResolvedProject {
    pub project: ProjectWorkspaceProject,
    /// How the working directory matched; absent when the Project was named.
    pub matched_by: Option<&'static str>,
    pub matched_root: Option<String>,
}

impl ProjectSelector {
    pub fn source(&self) -> &'static str {
        match self {
            Self::Flag(_) => "flag",
            Self::Chat(_) => "host_binding",
            Self::WorkingDirectory(_) => "working_directory",
        }
    }

    pub fn flag(&self) -> Option<&str> {
        match self {
            Self::Flag(selector) => Some(selector),
            Self::Chat(_) | Self::WorkingDirectory(_) => None,
        }
    }

    /// The selected Project, or `None` when the command runs in the Library alone.
    pub fn resolve(&self, client: &CoreClient) -> Result<Option<ResolvedProject>, CliError> {
        let named = match self {
            Self::Flag(selector) | Self::Chat(Some(selector)) => selector,
            Self::Chat(None) => return Ok(None),
            Self::WorkingDirectory(cwd) => return project_containing(client, cwd),
        };
        Ok(Some(ResolvedProject {
            project: named_project(client, named)?,
            matched_by: None,
            matched_root: None,
        }))
    }

    /// The Project named by the caller or its chat. Reads that span the Library either way use it
    /// to rank results, and skip looking up the working directory.
    pub fn declared(&self, client: &CoreClient) -> Result<Option<String>, CliError> {
        match self {
            Self::WorkingDirectory(_) => Ok(None),
            Self::Flag(_) | Self::Chat(_) => {
                Ok(self.context(client)?.project_id().map(str::to_owned))
            }
        }
    }

    pub fn context(&self, client: &CoreClient) -> Result<ContentContext, CliError> {
        let project = match self.resolve(client) {
            // Nobody asked for this Project, so it only matters to a command that needs a default.
            Err(error)
                if self.flag().is_none()
                    && matches!(
                        error.code,
                        CliErrorCode::ProjectNotFound | CliErrorCode::ProjectAmbiguous
                    ) =>
            {
                return Ok(ContentContext {
                    project_id: None,
                    default_database: Err(error),
                });
            }
            resolved => resolved?,
        };
        Ok(self.context_in(project.as_ref().map(|resolved| &resolved.project)))
    }

    /// The context an already resolved Project gives, or the Library's own.
    pub fn context_in(&self, project: Option<&ProjectWorkspaceProject>) -> ContentContext {
        ContentContext {
            project_id: project.map(|project| project.id.clone()),
            default_database: project
                .map(|project| project.database_id.clone())
                .ok_or_else(|| self.no_project()),
        }
    }

    fn no_project(&self) -> CliError {
        CliError::new(
            CliErrorCode::ProjectRequired,
            match self {
                Self::WorkingDirectory(cwd) => format!(
                    "{} is not inside a Project, so there is no default Database",
                    cwd.display()
                ),
                Self::Flag(_) | Self::Chat(_) => {
                    "This chat has no Project, so there is no default Database".to_owned()
                }
            },
        )
    }
}

/// The Library, plus the defaults its selected Project supplies.
#[derive(Debug)]
pub(crate) struct ContentContext {
    project_id: Option<String>,
    /// The error explains why there is no default.
    default_database: Result<String, CliError>,
}

impl ContentContext {
    /// Routes the request through the selected Project; the Library needs none.
    pub fn project_id(&self) -> Option<&str> {
        self.project_id.as_deref()
    }

    /// Use the Database a command selects with `--database` in place of the Project's.
    pub fn with_database(
        mut self,
        client: &CoreClient,
        selector: Option<&str>,
    ) -> Result<Self, CliError> {
        if let Some(selector) = selector {
            self.default_database = Ok(crate::data_source::resolve_database(
                client,
                self.project_id(),
                selector,
            )?);
        }
        Ok(self)
    }

    /// The Database a command means when it names none. `instead` says what to pass without one.
    pub fn default_database(&self, instead: &str) -> Result<&str, CliError> {
        self.default_database.as_deref().map_err(|error| {
            let mut error = error.clone();
            error.message = format!("{}. {instead}", error.message);
            error
        })
    }

    /// The default Database, or `None` when the command runs in the Library alone.
    pub fn default_scope(&self) -> Result<Option<&str>, CliError> {
        match self.default_database("Name a scope, or pass --project.") {
            Ok(database_id) => Ok(Some(database_id)),
            Err(error) if error.code == CliErrorCode::ProjectRequired => Ok(None),
            Err(error) => Err(error),
        }
    }
}

/// One active Project, by ID or unique name.
pub(crate) fn named_project(
    client: &CoreClient,
    selector: &str,
) -> Result<ProjectWorkspaceProject, CliError> {
    if looks_like_uuid(selector) {
        let snapshot = unwrap_workspace(client.workspace_read(
            None,
            ProjectWorkspaceRead::Project {
                project_id: selector.to_owned(),
            },
        ))
        .map_err(|mut error| {
            if error.code == CliErrorCode::ScopeNotFound {
                error.code = CliErrorCode::ProjectNotFound;
            }
            error
        })?;
        let ProjectWorkspaceReadValue::Project { project } = snapshot.value else {
            return Err(internal("Core returned the wrong Project identity"));
        };
        if project.lifecycle == ProjectLifecycle::Archived {
            return Err(CliError::new(
                CliErrorCode::ProjectNotFound,
                format!("no active Project has identity '{selector}'"),
            ));
        }
        return Ok(project);
    }
    let mut matches = active_projects(client)?
        .into_iter()
        .filter(|project| project.id == selector || project.name == selector);
    match (matches.next(), matches.next()) {
        (None, _) => Err(CliError::new(
            CliErrorCode::ProjectNotFound,
            format!("no Project matches '{selector}'"),
        )),
        (Some(project), None) => Ok(project),
        (Some(_), Some(_)) => Err(CliError::new(
            CliErrorCode::ProjectAmbiguous,
            format!("multiple Projects are named '{selector}'"),
        )),
    }
}

fn active_projects(client: &CoreClient) -> Result<Vec<ProjectWorkspaceProject>, CliError> {
    let mut projects = Vec::new();
    let mut after = None;
    loop {
        let snapshot = unwrap_workspace(client.workspace_read(
            None,
            ProjectWorkspaceRead::ProjectWindow {
                include_archived: Some(false),
                window: CollectionWindowRequest {
                    after,
                    first: Some(200),
                },
            },
        ))?;
        let ProjectWorkspaceReadValue::ProjectWindow { projects: window } = snapshot.value else {
            return Err(internal("Core returned the wrong Project window"));
        };
        projects.extend(window.items);
        after = window.next_cursor;
        if after.is_none() {
            return Ok(projects);
        }
    }
}

fn project_containing(
    client: &CoreClient,
    cwd: &Path,
) -> Result<Option<ResolvedProject>, CliError> {
    let cwd = cwd
        .canonicalize()
        .map_err(|error| CliError::new(CliErrorCode::CoreUnavailable, error.to_string()))?;
    let mut source_candidates = Vec::new();
    let mut worktree_candidates = Vec::new();
    for project in active_projects(client)? {
        for source in &project.sources {
            let Some(path) = source.local_path() else {
                continue;
            };
            add_path_candidate(&mut source_candidates, &project, &cwd, path, "source");
        }
        let mut after = None;
        loop {
            let worktrees = unwrap_workspace(client.workspace_read(
                Some(&project.id),
                ProjectWorkspaceRead::ManagedWorktreeWindow {
                    project_id: Some(project.id.clone()),
                    window: CollectionWindowRequest {
                        after,
                        first: Some(200),
                    },
                },
            ))?;
            let ProjectWorkspaceReadValue::ManagedWorktreeWindow { worktrees } = worktrees.value
            else {
                return Err(internal("Core returned the wrong managed-worktree window"));
            };
            for worktree in worktrees.items {
                add_path_candidate(
                    &mut worktree_candidates,
                    &project,
                    &cwd,
                    &worktree.path,
                    "managed_worktree",
                );
            }
            after = worktrees.next_cursor;
            if after.is_none() {
                break;
            }
        }
    }
    select_path_candidate(if worktree_candidates.is_empty() {
        source_candidates
    } else {
        worktree_candidates
    })
}

#[derive(Clone, Debug)]
struct ProjectCandidate {
    project: ProjectWorkspaceProject,
    root: String,
    kind: &'static str,
    depth: usize,
}

fn select_path_candidate(
    candidates: Vec<ProjectCandidate>,
) -> Result<Option<ResolvedProject>, CliError> {
    let Some(maximum) = candidates.iter().map(|candidate| candidate.depth).max() else {
        return Ok(None);
    };
    let mut winners = candidates
        .into_iter()
        .filter(|candidate| candidate.depth == maximum)
        .fold(BTreeMap::new(), |mut winners, candidate| {
            winners
                .entry(candidate.project.id.clone())
                .or_insert(candidate);
            winners
        });
    if winners.len() > 1 {
        return Err(CliError::new(
            CliErrorCode::ProjectAmbiguous,
            format!(
                "The working directory matches multiple Projects at the same root depth: {}",
                winners.into_keys().collect::<Vec<_>>().join(", ")
            ),
        ));
    }
    Ok(winners.pop_first().map(|(_, winner)| ResolvedProject {
        project: winner.project,
        matched_by: Some(winner.kind),
        matched_root: Some(winner.root),
    }))
}

fn add_path_candidate(
    candidates: &mut Vec<ProjectCandidate>,
    project: &ProjectWorkspaceProject,
    cwd: &Path,
    root: &str,
    kind: &'static str,
) {
    let root = Path::new(root);
    if !root.is_absolute() {
        return;
    }
    let Ok(root) = root.canonicalize() else {
        return;
    };
    if !cwd.starts_with(&root) {
        return;
    }
    candidates.push(ProjectCandidate {
        project: project.clone(),
        root: root.to_string_lossy().into_owned(),
        kind,
        depth: root.components().count(),
    });
}

fn internal(message: &str) -> CliError {
    CliError::new(CliErrorCode::Internal, message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nodex_core_contracts::workspace::{ProjectAppearance, ProjectSource};
    use nodex_platform::test_support::tempdir;

    fn project(id: &str, name: &str, root: &Path) -> ProjectWorkspaceProject {
        ProjectWorkspaceProject {
            id: id.to_owned(),
            library_id: "library".to_owned(),
            database_id: format!("database-{id}"),
            default_database_view_id: Some(format!("view-{id}")),
            lifecycle: ProjectLifecycle::Active,
            binding_revision: 1,
            name: name.to_owned(),
            description: String::new(),
            appearance: ProjectAppearance::default(),
            sources: vec![ProjectSource::Directory {
                path: root.to_string_lossy().into_owned(),
                order: 0,
            }],
            primary_workspace_root: Some(root.to_string_lossy().into_owned()),
            pinned: false,
            pinned_order: None,
            created_at: "2026-07-20T00:00:00Z".to_owned(),
            updated_at: "2026-07-20T00:00:00Z".to_owned(),
        }
    }

    #[test]
    fn path_candidates_use_component_boundaries_and_longest_depth() {
        let directory = tempdir().expect("root");
        let root = directory.path().join("project");
        let nested = root.join("packages/nested");
        let cwd = nested.join("src");
        std::fs::create_dir_all(&cwd).expect("nested cwd");
        let cwd = cwd.canonicalize().expect("canonical cwd");
        let root_project = project("root", "Root", &root);
        let nested_project = project("nested", "Nested", &nested);
        let mut candidates = Vec::new();
        add_path_candidate(
            &mut candidates,
            &root_project,
            &cwd,
            &root.to_string_lossy(),
            "source",
        );
        add_path_candidate(
            &mut candidates,
            &nested_project,
            &cwd,
            &nested.to_string_lossy(),
            "source",
        );
        let selected = select_path_candidate(candidates.clone())
            .expect("one Project")
            .expect("deepest source");
        assert_eq!(selected.project.id, "nested");

        let sibling = directory.path().join("project-other");
        std::fs::create_dir_all(&sibling).expect("sibling");
        let before = candidates.len();
        add_path_candidate(
            &mut candidates,
            &root_project,
            &sibling.canonicalize().unwrap(),
            &root.to_string_lossy(),
            "source",
        );
        assert_eq!(candidates.len(), before);
    }

    #[test]
    fn managed_worktree_precedence_and_equal_depth_ambiguity_are_explicit() {
        let directory = tempdir().expect("root");
        let root = directory.path().join("workspace");
        let deep_source = root.join("managed/nested");
        let cwd = deep_source.join("src");
        std::fs::create_dir_all(&cwd).expect("cwd");
        let cwd = cwd.canonicalize().expect("canonical cwd");
        let source_project = project("source", "Source", &deep_source);
        let worktree_project = project("worktree", "Worktree", &root);
        let mut sources = Vec::new();
        let mut worktrees = Vec::new();
        add_path_candidate(
            &mut sources,
            &source_project,
            &cwd,
            &deep_source.to_string_lossy(),
            "source",
        );
        add_path_candidate(
            &mut worktrees,
            &worktree_project,
            &cwd,
            &root.to_string_lossy(),
            "managed_worktree",
        );
        let candidates = if worktrees.is_empty() {
            sources
        } else {
            worktrees
        };
        let selected = select_path_candidate(candidates)
            .expect("one Project")
            .expect("worktree precedence");
        assert_eq!(selected.project.id, "worktree");
        assert_eq!(selected.matched_by, Some("managed_worktree"));

        let second = project("worktree-2", "Worktree 2", &root);
        let mut tied = Vec::new();
        add_path_candidate(
            &mut tied,
            &worktree_project,
            &cwd,
            &root.to_string_lossy(),
            "managed_worktree",
        );
        add_path_candidate(
            &mut tied,
            &second,
            &cwd,
            &root.to_string_lossy(),
            "managed_worktree",
        );
        let error = select_path_candidate(tied).expect_err("tie must not guess");
        assert_eq!(error.code, CliErrorCode::ProjectAmbiguous);
        assert!(error.message.contains("worktree"));
        assert!(error.message.contains("worktree-2"));
    }
}
