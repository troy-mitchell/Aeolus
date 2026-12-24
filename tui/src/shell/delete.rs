//! Delete one conversation. `d` in the Subjects panel opens a confirmation
//! with the daemon's preview. Only a capital Y sends `subjects/{id}/delete`.
//! The row stays until a snapshot no longer has it.
use super::{App, items};
use crate::{daemon::Failure, i18n::tr};
use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers as M};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    time::{Duration, Instant},
};

/// The overlay name, also its translated title.
pub(crate) const OVERLAY: &str = "Delete conversation";

/// A held key arrives as many presses. A Y this soon after another one can
/// only repeat an answer that was given to something else.
pub(crate) const HELD: Duration = Duration::from_secs(1);

/// A request for the caller to run in the background: its number, the route
/// and the body of a write. Return the answer under the same number.
pub type Call = (u64, String, Option<Value>);

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Step {
    Loading(u64),
    /// There is no preview. The note says why.
    Failed,
    Ready,
    Sending,
}

pub(crate) struct Dialog {
    pub subject: String,
    pub step: Step,
    /// The daemon's answer to `subjects/{id}/deletion`.
    pub preview: Value,
    /// Also delete the sessions that were opened outside Aeolus.
    pub adopted: bool,
    pub note: Option<String>,
    pub scroll: usize,
    pub page: Cell<usize>,
    pub end: Cell<usize>,
    /// The last line of this preview was on the screen.
    pub seen: Cell<bool>,
    pub(crate) yes: Option<Instant>,
}

impl Dialog {
    pub(crate) fn blocked(&self) -> Option<&str> {
        self.preview["blocked"].as_str()
    }
    /// The number of sessions that `a` can include.
    pub(crate) fn offered(&self) -> u64 {
        self.preview["sessions"]["adopted"].as_u64().unwrap_or(0)
    }
    pub(crate) fn confirmable(&self) -> bool {
        self.step == Step::Ready && self.blocked().is_none()
    }
    /// Whether `r` asks the daemon again.
    pub(crate) fn reloadable(&self) -> bool {
        self.step == Step::Failed || (self.step == Step::Ready && self.blocked().is_some())
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Fate {
    Sent(u64),
    /// The response was lost. The same confirmation repeats this request.
    Unknown,
    /// Done, but the snapshot still has the row.
    Accepted,
}

struct Request {
    subject: String,
    title: String,
    body: Value,
    fate: Fate,
}

#[derive(Default)]
pub(crate) struct Deletion {
    pub dialog: Option<Dialog>,
    /// The last confirmed deletion. It outlives its dialog.
    request: Option<Request>,
    next: Option<Call>,
    count: u64,
}

impl Deletion {
    fn call(&mut self, subject: &str, action: &str, body: Option<Value>) -> u64 {
        self.count += 1;
        self.next = Some((self.count, format!("subjects/{subject}/{action}"), body));
        self.count
    }

    /// Ask for a new preview. Every choice starts again with it.
    fn load(&mut self, subject: String, note: Option<String>, yes: Option<Instant>) {
        let step = Step::Loading(self.call(&subject, "deletion", None));
        self.dialog = Some(Dialog {
            subject,
            step,
            preview: Value::Null,
            adopted: false,
            note,
            scroll: 0,
            page: Cell::new(0),
            end: Cell::new(0),
            seen: Cell::new(false),
            yes,
        });
    }

    /// Whether the user deleted this conversation here.
    pub(super) fn removes(&self, id: &str) -> bool {
        self.request.as_ref().is_some_and(|r| r.subject == id)
    }
}

/// The daemon's own message. The catalog has the ones a deletion can get.
pub(super) fn refusal(message: &str) -> String {
    tr(message.strip_prefix("Error: ").unwrap_or(message)).to_owned()
}

impl App {
    /// The daemon accepts `subjects/{id}/delete`.
    pub(crate) fn supports_delete(&self) -> bool {
        items(&self.data["features"]["subjects"])
            .iter()
            .any(|v| v == "delete")
    }

    /// Unlike other keys, `d` never settles for a row that took the place of
    /// the selected one. The user has to select it.
    pub(super) fn open_deletion(&mut self) {
        let Some(id) = self.tree().get(self.selected).cloned() else {
            return;
        };
        if self.list.tree_changed {
            self.info = tr("Subject changed. Select the item again.").into();
        } else if id != super::ARCHIVED {
            self.delete_conversation(id);
        }
    }

    pub(super) fn delete_conversation(&mut self, id: String) {
        let refused = if id == "main" {
            "The console cannot be deleted."
        } else if !self.supports_delete() {
            "Update the daemon to delete conversations."
        } else if !self.online {
            "Offline. Nothing was deleted."
        } else if self
            .deletion
            .request
            .as_ref()
            .is_some_and(|r| r.fate != Fate::Unknown)
        {
            "Deleting…"
        } else {
            self.info.clear();
            self.deletion.load(id, None, None);
            self.overlay = OVERLAY.into();
            return;
        };
        self.info = tr(refused).into();
    }

    fn close_deletion(&mut self) {
        self.deletion.dialog = None;
        self.overlay.clear();
    }

    /// Everything but these keys leaves the dialog as it is.
    pub(super) fn deletion_key(&mut self, k: KeyEvent) {
        if k.kind != KeyEventKind::Press || !(k.modifiers - M::SHIFT).is_empty() {
            return;
        }
        let Some(d) = self.deletion.dialog.as_mut() else {
            return self.overlay.clear();
        };
        if k.code == KeyCode::Char('Y') {
            return self.confirm_deletion();
        }
        d.yes = None;
        let page = d.page.get().max(1);
        match k.code {
            KeyCode::Esc | KeyCode::Char('q' | 'N') => self.close_deletion(),
            KeyCode::Char('a') if d.confirmable() && d.offered() > 0 => {
                d.adopted = !d.adopted;
                d.note = None;
            }
            KeyCode::Char('r') if d.reloadable() => {
                let subject = d.subject.clone();
                self.deletion.load(subject, None, None);
            }
            KeyCode::Up | KeyCode::Char('k') => d.scroll = d.scroll.saturating_sub(1),
            KeyCode::Down | KeyCode::Char('j') => d.scroll = (d.scroll + 1).min(d.end.get()),
            KeyCode::PageUp => d.scroll = d.scroll.saturating_sub(page),
            KeyCode::PageDown => d.scroll = (d.scroll + page).min(d.end.get()),
            _ => {}
        }
    }

    fn confirm_deletion(&mut self) {
        let Some(d) = self.deletion.dialog.as_mut() else {
            return;
        };
        let now = Instant::now();
        let held = d
            .yes
            .replace(now)
            .is_some_and(|before| now.duration_since(before) < HELD);
        if held || !d.confirmable() {
            return;
        }
        if !d.seen.get() {
            d.note = Some(tr("Review the full prompt first · PgDn").into());
            return;
        }
        if !self.online {
            d.note = Some(tr("Offline. Nothing was deleted.").into());
            return;
        }
        d.step = Step::Sending;
        d.note = None;
        let subject = d.subject.clone();
        let mut body = json!({"stamp": d.preview["stamp"], "adopted": d.adopted});
        let title = d.preview["title"].as_str().unwrap_or_default().to_owned();
        // Only the same confirmation may reuse the identity of a request
        // whose response was lost.
        body["requestId"] = self
            .deletion
            .request
            .as_ref()
            .filter(|r| {
                r.subject == subject
                    && r.body["stamp"] == body["stamp"]
                    && r.body["adopted"] == body["adopted"]
            })
            .map_or_else(
                || json!(uuid::Uuid::new_v4().to_string()),
                |r| r.body["requestId"].clone(),
            );
        let fate = Fate::Sent(self.deletion.call(&subject, "delete", Some(body.clone())));
        self.deletion.request = Some(Request {
            subject,
            title,
            body,
            fate,
        });
    }

    pub fn take_deletion(&mut self) -> Option<Call> {
        self.deletion.next.take()
    }

    pub fn receive_deletion(&mut self, number: u64, result: Result<Value, Failure>) {
        if let Some(request) = self
            .deletion
            .request
            .as_mut()
            .filter(|r| r.fate == Fate::Sent(number))
        {
            let subject = request.subject.clone();
            match result {
                Ok(_) => {
                    request.fate = Fate::Accepted;
                    self.check_deletion();
                }
                Err(Failure::Rejected(e)) => {
                    // Something changed or began since the preview. Show it.
                    self.deletion.request = None;
                    let note = refusal(&e);
                    match &self.deletion.dialog {
                        Some(d) if d.subject == subject => {
                            let yes = d.yes;
                            self.deletion.load(subject, Some(note), yes)
                        }
                        _ => self.info = note,
                    }
                }
                Err(Failure::Transport(e)) => {
                    request.fate = Fate::Unknown;
                    match self.deletion.dialog.as_mut() {
                        Some(d) if d.subject == subject => {
                            d.step = Step::Ready;
                            d.note = Some(format!(
                                "{} · {e}",
                                tr("Not confirmed. Press Y to send the same request again.")
                            ));
                        }
                        _ => {
                            self.info =
                                tr("Deletion not confirmed. Check the conversation again.").into()
                        }
                    }
                }
            }
            return;
        }
        let Some(d) = self
            .deletion
            .dialog
            .as_mut()
            .filter(|d| d.step == Step::Loading(number))
        else {
            return;
        };
        d.step = Step::Failed;
        match result {
            Ok(preview) if preview["stamp"].is_string() => {
                d.preview = preview;
                d.step = Step::Ready;
            }
            Ok(_) => d.note = Some(tr("Could not read what would be deleted.").into()),
            Err(Failure::Rejected(e)) => d.note = Some(refusal(&e)),
            Err(Failure::Transport(e)) => {
                d.note = Some(format!(
                    "{} · {e}",
                    tr("Could not read what would be deleted.")
                ))
            }
        }
    }

    /// Follow the snapshot. It alone removes the row, whoever deleted it.
    pub(super) fn check_deletion(&mut self) {
        let listed = |id: &str| {
            items(&self.data["subjects"]).iter().any(|s| s["id"] == id)
                || super::archive::archived_in(&self.data, id)
        };
        if let Some(d) = &self.deletion.dialog
            && (self.overlay != OVERLAY || !listed(&d.subject))
        {
            if self.overlay == OVERLAY {
                self.overlay.clear();
                self.info = tr("Conversation removed from the subject list").into();
            }
            self.deletion.dialog = None;
        }
        if let Some(r) = self.deletion.request.take_if(|r| !listed(&r.subject)) {
            self.info = format!("{} · {}", tr("Deleted"), r.title);
        }
    }
}
