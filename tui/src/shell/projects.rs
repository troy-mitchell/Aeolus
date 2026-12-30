//! Subjects groups conversations by project. A project is a directory, and
//! General holds the conversations that need none. Every client orders them
//! alike: projects by the user's newest message, then General, then the
//! archive. A heading is a row of the list and folds what is below it.
use super::{ARCHIVED, App, Focus, items};
use crate::i18n::tr;
use serde_json::Value;
use std::cmp::Reverse;

/// Heads the row of a project. No conversation has such an ID.
const PROJECT: &str = "project:";
pub(crate) const GENERAL: &str = "project:general";

pub(crate) struct Heading {
    /// Its row in the list.
    pub id: String,
    /// The folder, with its parent if another project has the same name.
    pub name: String,
}

pub(crate) struct Project<'a> {
    /// None for conversations whose directory is unknown.
    pub heading: Option<Heading>,
    pub subjects: Vec<&'a Value>,
}

impl Heading {
    /// None for General.
    pub(super) fn directory(&self) -> Option<&str> {
        project_directory(&self.id)
    }
}

/// The directory of the project in this row, if the row heads one.
pub(super) fn project_directory(row: &str) -> Option<&str> {
    row.strip_prefix(PROJECT).filter(|_| row != GENERAL)
}

/// Whether the row folds a group.
pub(crate) fn is_heading(row: &str) -> bool {
    row == ARCHIVED || row.starts_with(PROJECT)
}

/// The project of a conversation as the row of its heading. Its directory
/// stands in for a missing key.
fn place(subject: &Value) -> Option<String> {
    if subject["general"] == true {
        return Some(GENERAL.to_owned());
    }
    let directory = subject["key"].as_str().or(subject["cwd"].as_str())?;
    (!directory.is_empty()).then(|| format!("{PROJECT}{directory}"))
}

/// The last `parts` folders of a path.
pub(super) fn tail(path: &str, parts: usize) -> &str {
    let path = path.trim_end_matches('/');
    let start = path.rmatch_indices('/').nth(parts - 1);
    let name = start.map_or(path, |(at, _)| &path[at + 1..]);
    if name.is_empty() { "/" } else { name }
}

/// Unix milliseconds of the user's latest message, zero if unknown.
pub(crate) fn last_message(subject: &Value) -> u64 {
    subject["last"]["at"].as_u64().unwrap_or(0)
}

impl App {
    pub(crate) fn selected_row(&self) -> Option<String> {
        self.tree().get(self.selected).cloned()
    }

    /// A conversation that waits for the user, one with other work, a quiet
    /// one. A muted decision still counts as work.
    fn urgency(&self, id: &str) -> u8 {
        if self.counts(Some(id)).0 > 0 {
            0
        } else if self.active(id).is_some() {
            1
        } else {
            2
        }
    }

    /// The console has a row only while one of its notices is open.
    pub(crate) fn console_waits(&self) -> bool {
        self.finds_console()
            && self
                .inbox()
                .iter()
                .any(|i| i["subject"] == "main" && i["muted"] != true)
    }

    /// The conversations in the order of the list. Sorting is stable, so the
    /// snapshot decides between equal ones.
    pub(crate) fn projects(&self) -> Vec<Project<'_>> {
        let mut found: Vec<(Option<String>, Vec<&Value>)> = vec![];
        for subject in items(&self.data["subjects"]) {
            if !subject["id"].is_string() {
                continue;
            }
            let place = place(subject);
            match found.iter_mut().find(|(other, _)| *other == place) {
                Some((_, subjects)) => subjects.push(subject),
                None => found.push((place, vec![subject])),
            }
        }
        for (_, subjects) in &mut found {
            subjects.sort_by_cached_key(|s| {
                (
                    self.urgency(s["id"].as_str().unwrap_or_default()),
                    Reverse(last_message(s)),
                )
            });
        }
        found.sort_by_cached_key(|(place, subjects)| {
            let group = match place.as_deref() {
                None => 0,
                Some(GENERAL) => 2,
                Some(_) => 1,
            };
            let newest = subjects.iter().map(|s| last_message(s)).max();
            (group, Reverse(newest))
        });
        let name = |id: &str, parts| match id {
            GENERAL => tr("General").to_owned(),
            _ => tail(&id[PROJECT.len()..], parts).to_owned(),
        };
        let names: Vec<_> = found
            .iter()
            .filter_map(|(place, _)| Some(name(place.as_deref()?, 1)))
            .collect();
        found
            .into_iter()
            .map(|(place, subjects)| Project {
                heading: place.map(|id| {
                    let short = name(&id, 1);
                    let shared = names.iter().filter(|other| **other == short).count() > 1;
                    Heading {
                        name: if shared { name(&id, 2) } else { short },
                        id,
                    }
                }),
                subjects,
            })
            .collect()
    }

    /// The projects of the list. A search leaves the conversations it finds.
    pub(crate) fn shown_projects(&self) -> Vec<Project<'_>> {
        let mut projects = self.projects();
        if self.searching(Focus::Tree) {
            for project in &mut projects {
                project.subjects.retain(|s| self.finds(s));
            }
            projects.retain(|project| !project.subjects.is_empty());
        }
        projects
    }

    /// A search shows what it finds in a folded project too.
    pub(crate) fn folded(&self, heading: &Heading) -> bool {
        self.folds.contains(&heading.id) && !self.searching(Focus::Tree)
    }

    /// Every row of the list from top to bottom. During a search the headings
    /// only say where a conversation belongs and cannot be selected.
    pub fn tree(&self) -> Vec<String> {
        let searching = self.searching(Focus::Tree);
        let mut rows = vec![];
        if self.console_waits() {
            rows.push("main".to_owned());
        }
        for project in self.shown_projects() {
            let folded = project.heading.as_ref().is_some_and(|h| self.folded(h));
            rows.extend(project.heading.map(|h| h.id).filter(|_| !searching));
            if !folded {
                let ids = project.subjects.iter().filter_map(|s| s["id"].as_str());
                rows.extend(ids.map(str::to_owned));
            }
        }
        rows.extend(self.archive_rows());
        rows
    }

    /// The heading above a row, or the row itself if it is one.
    fn heading_of(&self, row: &str) -> Option<String> {
        if is_heading(row) {
            Some(row.to_owned())
        } else if self.archived_subject(row).is_some() {
            Some(ARCHIVED.to_owned())
        } else {
            place(
                items(&self.data["subjects"])
                    .iter()
                    .find(|s| s["id"] == row)?,
            )
        }
    }

    /// Select this row or, if it is folded away, its heading.
    pub(super) fn select_row(&mut self, row: Option<String>) {
        let rows = self.tree();
        let place = |id: &String| rows.iter().position(|other| other == id);
        let found = row.and_then(|id| place(&id).or_else(|| place(&self.heading_of(&id)?)));
        self.selected = found.unwrap_or(0);
        if found.is_none() {
            self.skip_heading();
        }
    }

    /// Fold or unfold a group. The selection stays on a row that is there.
    pub(super) fn fold(&mut self, heading: &str) {
        if heading == ARCHIVED {
            self.archive.open = !self.archive.open;
        } else if !self.folds.remove(heading) {
            self.folds.insert(heading.to_owned());
        }
        if let Some(index) = self.tree().iter().position(|id| id == heading) {
            self.selected = index;
        }
        self.info.clear();
    }

    /// `z` in Subjects. During a search nothing is folded.
    pub(super) fn fold_key(&mut self) {
        if self.searching(Focus::Tree) {
            return;
        }
        if let Some(heading) = self.selected_row().and_then(|row| self.heading_of(&row)) {
            self.fold(&heading);
        }
    }

    /// The list opens on a conversation, so that Enter opens one. The heading
    /// of an unfolded project has its first conversation below it.
    pub(super) fn skip_heading(&mut self) {
        let rows = self.tree();
        let heading = |at: usize| rows.get(at).map(|row| is_heading(row));
        if heading(self.selected) == Some(true) && heading(self.selected + 1) == Some(false) {
            self.selected += 1;
        }
    }
}
