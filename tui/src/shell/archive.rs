//! Archived conversations. They are the last group in Subjects and folded at
//! first. `a` archives a conversation or restores an archived one at once,
//! because either can be taken back. The row changes its group only when a
//! snapshot says so.
use super::{App, Focus, delete::HELD, items};
use crate::{daemon::Failure, i18n::tr};
use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers as M};
use serde_json::{Value, json};
use std::{collections::VecDeque, time::Instant};

/// The overlay name. The view gives it a title.
pub(crate) const OVERLAY: &str = "Archive";

/// The row that folds the group. No conversation has this ID.
pub(crate) const GROUP: &str = "archived";

/// One archived conversation, or the refusal to archive one.
pub(crate) struct Dialog {
    pub subject: String,
    /// The conversation is in the list, and the note says why it stays there.
    pub refused: bool,
    /// The daemon's answer or a transport error.
    pub note: Option<String>,
}

struct Change {
    subject: String,
    title: String,
    /// Otherwise it restores.
    hide: bool,
    /// Asked for in the dialog, which opens the conversation afterwards.
    open: bool,
    number: u64,
    /// The first snapshot that contains the accepted change.
    through: Option<u64>,
}

#[derive(Default)]
pub(crate) struct Archive {
    /// The group shows its rows. Lives as long as the process.
    pub open: bool,
    pub dialog: Option<Dialog>,
    changes: Vec<Change>,
    calls: VecDeque<super::delete::Call>,
    count: u64,
    /// The row of the last `a`. A held key must not turn it back and forth.
    pub last: Option<(String, Instant)>,
}

impl Archive {
    /// Whether the user is archiving this conversation here.
    pub(super) fn hides(&self, id: &str) -> bool {
        self.changes.iter().any(|c| c.hide && c.subject == id)
    }
    /// The dialog waits for the daemon.
    pub(crate) fn restoring(&self, id: &str) -> bool {
        self.changes.iter().any(|c| !c.hide && c.subject == id)
    }
}

fn listed<'a>(data: &'a Value, list: &str, id: &str) -> Option<&'a Value> {
    items(&data[list]).iter().find(|s| s["id"] == id)
}

pub(super) fn archived_in(data: &Value, id: &str) -> bool {
    listed(data, "archived", id).is_some()
}

impl App {
    /// The daemon archives and restores. An older one hides its archive.
    pub(crate) fn supports_archive(&self) -> bool {
        ["archive", "restore"].iter().all(|wanted| {
            items(&self.data["features"]["subjects"])
                .iter()
                .any(|v| v == wanted)
        })
    }

    /// Newest first. The daemon lists the oldest first.
    pub(crate) fn archived(&self) -> impl Iterator<Item = &Value> {
        let shown = self.supports_archive();
        items(&self.data["archived"])
            .iter()
            .rev()
            .filter(move |_| shown)
    }

    pub(crate) fn archived_subject(&self, id: &str) -> Option<&Value> {
        self.archived().find(|s| s["id"] == id)
    }

    /// The rows below the other groups: the heading, and what it unfolds.
    pub(super) fn archive_rows(&self) -> impl Iterator<Item = String> {
        let heading = self.archived().next().map(|_| GROUP.to_owned());
        let rows = self
            .archived()
            .filter(|_| self.archive.open)
            .filter_map(|s| s["id"].as_str().map(str::to_owned));
        heading.into_iter().chain(rows)
    }

    /// Fold or unfold the group. The selection stays on a row that is there.
    fn fold_archive(&mut self) {
        self.archive.open = !self.archive.open;
        if let Some(index) = self.tree().iter().position(|id| id == GROUP) {
            self.selected = index;
        }
        self.info.clear();
    }

    /// `z` in Subjects.
    pub(super) fn archive_fold(&mut self) {
        let row = self.tree().get(self.selected).cloned();
        if row.is_some_and(|id| id == GROUP || self.archived_subject(&id).is_some()) {
            self.fold_archive();
        }
    }

    /// Enter in Subjects. Whether the row belongs to this group.
    pub(super) fn open_archived(&mut self, id: &str) -> bool {
        if id == GROUP {
            self.fold_archive();
        } else if self.archived_subject(id).is_some() {
            self.info.clear();
            self.show_archive(id.to_owned(), None);
        } else {
            return false;
        }
        true
    }

    fn show_archive(&mut self, subject: String, note: Option<String>) {
        self.archive.dialog = Some(Dialog {
            refused: self.archived_subject(&subject).is_none(),
            subject,
            note,
        });
        self.overlay = OVERLAY.into();
    }

    /// `a` in Subjects. As with `d`, a row that took the place of the
    /// selected one has to be selected first.
    pub(super) fn archive_key(&mut self) {
        let Some(id) = self.tree().get(self.selected).cloned() else {
            return;
        };
        let now = Instant::now();
        let last = self.archive.last.replace((id.clone(), now));
        let held = last.is_some_and(|(row, at)| row == id && now.duration_since(at) < HELD);
        let refused = if self.list.tree_changed {
            "Subject changed. Select the item again."
        } else if id == "main" {
            "The console cannot be archived."
        } else if !self.supports_archive() {
            "Update the daemon to archive conversations."
        } else if !self.online {
            "Offline. Nothing was changed."
        } else {
            if id != GROUP && !held {
                self.info.clear();
                let hide = self.archived_subject(&id).is_none();
                self.change_archive(id, hide, false);
            }
            return;
        };
        self.info = tr(refused).into();
    }

    /// The daemon accepts a change that is already made, so each press is a
    /// request of its own and a lost one needs no repetition.
    fn change_archive(&mut self, subject: String, hide: bool, open: bool) {
        if self.archive.changes.iter().any(|c| c.subject == subject) {
            return;
        }
        self.archive.count += 1;
        let number = self.archive.count;
        let action = if hide { "archive" } else { "restore" };
        self.archive.calls.push_back((
            number,
            format!("subjects/{subject}/{action}"),
            Some(json!({"requestId": uuid::Uuid::new_v4().to_string()})),
        ));
        self.archive.changes.push(Change {
            title: self.title(&subject).to_owned(),
            subject,
            hide,
            open,
            number,
            through: None,
        });
    }

    pub(super) fn archive_dialog_key(&mut self, k: KeyEvent) {
        if k.kind != KeyEventKind::Press || !(k.modifiers - M::SHIFT).is_empty() {
            return;
        }
        let Some(id) = self.archive.dialog.as_ref().map(|d| d.subject.clone()) else {
            return self.overlay.clear();
        };
        let archived = self.archived_subject(&id).is_some();
        match k.code {
            KeyCode::Esc | KeyCode::Char('q' | 'N') => self.close_archive(),
            KeyCode::Char('a') if archived => {
                if let Some(d) = self.archive.dialog.as_mut() {
                    d.note = (!self.online).then(|| tr("Offline. Nothing was changed.").into());
                }
                if self.online {
                    self.change_archive(id, false, true);
                }
            }
            KeyCode::Char('d') if archived && self.supports_delete() => {
                self.close_archive();
                self.delete_conversation(id);
            }
            _ => {}
        }
    }

    fn close_archive(&mut self) {
        self.archive.dialog = None;
        self.overlay.clear();
    }

    pub fn take_archive(&mut self) -> Option<super::delete::Call> {
        self.archive.calls.pop_front()
    }

    pub fn receive_archive(&mut self, number: u64, result: Result<Value, Failure>) {
        let Some(index) = self.archive.changes.iter().position(|c| c.number == number) else {
            return;
        };
        let note = match result {
            Ok(receipt) => {
                self.archive.changes[index].through = receipt["throughSeq"].as_u64().or(Some(0));
                return self.check_archive();
            }
            Err(Failure::Rejected(e)) => super::delete::refusal(&e),
            Err(Failure::Transport(e)) => {
                format!("{} · {e}", tr("Not confirmed. Press a to try again."))
            }
        };
        let subject = self.archive.changes.remove(index).subject;
        // A refusal is a sentence. The status line cuts it off, so show it
        // where the user is looking.
        let open = self
            .archive
            .dialog
            .as_ref()
            .is_some_and(|d| d.subject == subject);
        if open
            || (self.focus == Focus::Tree
                && self.overlay.is_empty()
                && self.shortcuts.is_none()
                && self.prompt.is_none())
        {
            self.show_archive(subject, Some(note));
        } else {
            self.info = note;
        }
    }

    /// Follow the snapshot, whoever made the change.
    pub(super) fn check_archive(&mut self) {
        let seen = self.data["throughSeq"].as_u64().unwrap_or(0);
        let mut done = vec![];
        for c in std::mem::take(&mut self.archive.changes) {
            let list = if c.hide { "archived" } else { "subjects" };
            if listed(&self.data, list, &c.subject).is_some() {
                done.push(c);
            } else if c.through.is_none_or(|through| seen < through) {
                self.archive.changes.push(c);
            }
        }
        self.follow_archive(&done);
        for c in &done {
            self.info = if c.hide {
                format!(
                    "{} · {}",
                    tr("Archived. To undo, press a in the Archived group"),
                    c.title
                )
            } else {
                format!("{} · {}", tr("Restored"), c.title)
            };
        }
    }

    /// Close the dialog when its conversation left the list it was in.
    fn follow_archive(&mut self, done: &[Change]) {
        let Some(d) = &self.archive.dialog else {
            return;
        };
        if self.overlay != OVERLAY {
            self.archive.dialog = None;
            return;
        }
        let list = if d.refused { "subjects" } else { "archived" };
        if listed(&self.data, list, &d.subject).is_some() {
            return;
        }
        let id = d.subject.clone();
        self.close_archive();
        if done.iter().any(|c| c.open && c.subject == id) {
            self.open(id);
        } else if listed(&self.data, "subjects", &id).is_some() {
            self.info = format!("{} · {}", tr("Restored"), self.title(&id));
        } else if archived_in(&self.data, &id) {
            self.info = format!("{} · {}", tr("Archived"), self.title(&id));
        } else {
            self.info = tr("This conversation is deleted.").into();
        }
    }
}
