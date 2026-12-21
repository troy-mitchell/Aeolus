//! Stopping runs from the terminal. Every entry point (X, x in the subject
//! tree and the inbox, Ctrl+X with an empty draft) resolves its target here
//! and sends at most one `runs/{id}/cancel` per confirmed decision.
use super::{App, Focus, items};
use crate::{daemon, i18n::tr};
use serde_json::{Value, json};

/// An armed two-press stop. The second press confirms only while the same
/// subject still resolves to the same run and attempt.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PendingStop {
    pub subject: String,
    pub run: String,
    pub attempt: Value,
    pub status: Value,
}

fn settled(r: &Value) -> bool {
    matches!(
        r["status"].as_str(),
        Some("completed" | "failed" | "cancelled")
    )
}

impl App {
    /// The run a stop cancels for `subject`: its unsettled batch parent,
    /// otherwise the active run. The batch parent cancels every member.
    pub(crate) fn stop_target(&self, subject: &str) -> Option<&Value> {
        items(&self.data["runs"])
            .iter()
            .find(|r| r["group"].is_object() && r["subject"] == subject && !settled(r))
            .or_else(|| self.active(subject))
            .filter(|r| r["id"].is_string())
    }

    /// Whether a stop key would send a request for `subject` right now.
    pub(crate) fn can_stop(&self, subject: &str) -> bool {
        self.online
            && subject != "main"
            && self
                .stop_target(subject)
                .is_some_and(|r| r["status"] != "uncertain")
    }

    /// Ctrl+X stops only from a conversation with a completely empty draft
    /// and no selection. Any other press keeps the interrupt-and-send rules.
    pub(crate) fn ctrl_x_stops(&self) -> bool {
        self.current() != "main"
            && matches!(self.focus, Focus::Read | Focus::Input)
            && self.editor().lines().iter().all(String::is_empty)
            && !self.editor().is_selecting()
            && !self.draft().reader.borrow().selecting()
    }

    fn stop_check(&self, subject: &str) -> Result<PendingStop, String> {
        if !self.online {
            return Err(tr("Offline. Nothing was stopped.").into());
        }
        let Some(r) = self.stop_target(subject) else {
            return Err(tr("Nothing to stop").into());
        };
        if r["status"] == "uncertain" {
            return Err(tr("Needs review. Open the conversation and press Space r.").into());
        }
        Ok(PendingStop {
            subject: subject.to_owned(),
            run: r["id"].as_str().unwrap_or_default().to_owned(),
            attempt: r["attempt"].clone(),
            status: r["status"].clone(),
        })
    }

    fn send_stop(&mut self, target: PendingStop) {
        self.pending_stop = None;
        self.info = daemon::call(
            &format!("runs/{}/cancel", target.run),
            Some(json!({
                "requestId": uuid::Uuid::new_v4().to_string(),
                "expectedAttempt": target.attempt,
                "expectedStatus": target.status,
            })),
        )
        .map(|_| format!("{} · {}", tr("Stopping"), self.title(&target.subject)))
        .unwrap_or_else(|e| e);
    }

    /// Stop the open conversation's run with a single press (X and Ctrl+X).
    pub(super) fn stop_current(&mut self) {
        self.pending_stop = None;
        match self.stop_check(&self.draft().id) {
            Ok(target) => self.send_stop(target),
            Err(e) => self.info = e,
        }
    }

    /// The first press arms, a second matching press stops. `armed` is the
    /// state taken at the start of this key event, so any other key clears it.
    pub(super) fn confirm_stop(&mut self, subject: &str, armed: Option<PendingStop>) {
        match self.stop_check(subject) {
            Ok(target) if armed.as_ref() == Some(&target) => self.send_stop(target),
            Ok(target) => {
                self.info = format!(
                    "{} {}",
                    tr("Press x again to stop"),
                    self.title(&target.subject)
                );
                self.pending_stop = Some(target);
            }
            Err(e) => {
                self.pending_stop = None;
                self.info = e;
            }
        }
    }

    pub(super) fn tree_stop(&mut self, armed: Option<PendingStop>) {
        if self.list.tree_changed {
            self.info = tr("Subject changed. Select the item again.").into();
            self.list.tree_changed = false;
            return;
        }
        if let Some(id) = self.tree().get(self.selected).cloned() {
            self.confirm_stop(&id, armed);
        }
    }

    pub(super) fn inbox_stop(&mut self, armed: Option<PendingStop>) {
        let Some(id) = self.list.running.clone() else {
            return;
        };
        if !self.running_rows().contains(&id.as_str()) {
            self.info = tr("Subject changed. Select the item again.").into();
            return;
        }
        self.confirm_stop(&id, armed);
    }

    pub(super) fn disarm_stop(&mut self) {
        if self.pending_stop.take().is_some() {
            self.info.clear();
        }
    }

    pub fn set_blurred(&mut self, blurred: bool) {
        self.blurred = blurred;
        if blurred {
            self.disarm_stop();
        }
    }

    /// A refresh can change the phase even before a new attempt starts.
    pub(super) fn check_pending_stop(&mut self) {
        if let Some(p) = &self.pending_stop
            && (self.list.tree_changed || self.stop_check(&p.subject).as_ref() != Ok(p))
        {
            self.disarm_stop();
        }
    }
}
