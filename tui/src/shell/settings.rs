//! Conversation settings. `c` in the Subjects panel opens one subject's
//! settings. Each confirmed toggle sends at most one
//! `subjects/{id}/configure`. The displayed value changes only after the
//! daemon accepted it and the next snapshot reports it.
use super::{App, Focus, items};
use crate::{
    daemon::{self, Failure},
    i18n::tr,
};
use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers as M};
use serde_json::{Value, json};

/// The overlay name, also its translated title.
pub(crate) const OVERLAY: &str = "Conversation settings";

/// Delegation values on the wire.
const OFF: &str = "off";
const INHERIT: &str = "inherit";

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Settings {
    pub subject: String,
    /// The daemon's answer or a transport error, shown in the overlay.
    pub error: Option<String>,
    /// An accepted value the snapshot does not show yet.
    pub saving: Option<&'static str>,
    /// First snapshot that can confirm or supersede the accepted value.
    saving_through: Option<u64>,
    /// A request whose response was lost: (value, requestId). The next
    /// press asking for the same value reuses it.
    retry: Option<(&'static str, String)>,
    /// Delegation was turned off by this overlay.
    turned_off: bool,
}

impl Settings {
    fn observe(&mut self, off: bool, through: Option<u64>) {
        if let Some(value) = self.saving {
            let matches = (value == OFF) == off;
            // Older daemons omit the receipt cursor. In that case only the
            // requested value can confirm a change.
            if !self
                .saving_through
                .zip(through)
                .map_or(matches, |(accepted, seen)| seen >= accepted)
            {
                return;
            }
            self.saving = None;
            self.saving_through = None;
            self.turned_off = matches && off;
            if !matches {
                self.error = Some(tr("Delegation changed again. Showing the latest value.").into());
            }
        } else if self
            .retry
            .as_ref()
            .is_some_and(|(value, _)| (*value == OFF) == off)
        {
            // A lost response may still have committed. The next press now
            // toggles the observed value, so stop offering a retry.
            self.retry = None;
            self.error = None;
            self.turned_off = off;
        }
    }
}

/// What the overlay and the Subjects panel show for one subject.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Delegation {
    On,
    Off,
    /// No assignments are configured and the switch is not off.
    Unavailable,
}

impl App {
    /// The daemon accepts `subjects/{id}/configure`.
    pub(crate) fn supports_configure(&self) -> bool {
        items(&self.data["features"]["subjects"])
            .iter()
            .any(|v| v == "configure")
    }

    fn subject(&self, id: &str) -> Option<&Value> {
        items(&self.data["subjects"]).iter().find(|s| s["id"] == id)
    }

    pub(crate) fn delegation_off(&self, id: &str) -> bool {
        self.subject(id).is_some_and(|s| s["delegation"] == OFF)
    }

    pub(crate) fn delegation(&self, id: &str) -> Delegation {
        if self.delegation_off(id) {
            Delegation::Off
        } else if self.data["delegationAvailable"] == false {
            Delegation::Unavailable
        } else {
            Delegation::On
        }
    }

    /// Delegated work this subject still has in flight, from the snapshot
    /// only: a delegated top-level run or an unsettled child run.
    pub(crate) fn delegated_in_flight(&self, id: &str) -> bool {
        items(&self.data["runs"]).iter().any(|r| {
            r["subject"] == id
                && if r["parent"].is_string() {
                    matches!(
                        r["status"].as_str(),
                        Some("running" | "queued" | "waiting_quota" | "uncertain")
                    )
                } else {
                    r["status"] == "delegated"
                }
        })
    }

    /// The effect of the current or accepted value, as one line.
    pub(crate) fn delegation_effect(&self, id: &str, off: bool) -> &'static str {
        match (off, self.delegation(id)) {
            (false, Delegation::Unavailable) => {
                tr("No assignments are configured in delegation.yaml.")
            }
            (false, _) => tr("The architect may delegate according to delegation.yaml."),
            (true, _) if self.delegated_in_flight(id) => tr(
                "Delegation is off. Running jobs finish first, then the architect takes over. Jobs not yet started are withdrawn.",
            ),
            (true, _) => tr("The architect does all work itself from its next step."),
        }
    }

    /// The Subjects panel tag for a subject with delegation turned off,
    /// longest form first. Empty when delegation follows the policy.
    pub(crate) fn delegation_tag(&self, id: &str) -> Vec<&'static str> {
        if !self.delegation_off(id) {
            vec![]
        } else if self.delegated_in_flight(id) {
            vec![
                tr("Delegation off · jobs finishing"),
                tr("Delegation off · finishing"),
            ]
        } else {
            vec![tr("Delegation off")]
        }
    }

    /// The value the overlay describes: an accepted change, else the snapshot.
    pub(crate) fn settings_off(&self, s: &Settings) -> bool {
        s.saving
            .map_or_else(|| self.delegation_off(&s.subject), |v| v == OFF)
    }

    /// Wait for the accepted change before offering the opposite action.
    pub(crate) fn settings_enabled(&self, s: &Settings) -> bool {
        s.saving.is_none()
            && (self.settings_off(s) || self.delegation(&s.subject) != Delegation::Unavailable)
    }

    pub(super) fn open_settings(&mut self) {
        if !self.supports_configure() || self.focus != Focus::Tree {
            return;
        }
        if self.list.tree_changed {
            self.info = tr("Subject changed. Select the item again.").into();
            self.list.tree_changed = false;
            return;
        }
        let Some(id) = self.tree().get(self.selected).cloned() else {
            return;
        };
        if self.subject(&id).is_none() {
            return;
        }
        self.info.clear();
        self.settings = Some(Settings {
            subject: id,
            ..Default::default()
        });
        self.overlay = OVERLAY.into();
    }

    fn close_settings(&mut self) {
        if let Some(s) = self.settings.take()
            && s.turned_off
            && self.delegation_off(&s.subject)
            && self.delegated_in_flight(&s.subject)
        {
            self.info = self.delegation_effect(&s.subject, true).into();
        }
        self.overlay.clear();
    }

    /// Only Space, Enter, Esc and q act. Any other key leaves it open.
    pub(super) fn settings_key(&mut self, k: KeyEvent) {
        if k.kind != KeyEventKind::Press || !(k.modifiers - M::SHIFT).is_empty() {
            return;
        }
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => self.close_settings(),
            KeyCode::Char(' ') | KeyCode::Enter => self.toggle_delegation(),
            _ => {}
        }
    }

    fn toggle_delegation(&mut self) {
        let Some(mut s) = self.settings.take() else {
            return;
        };
        if self.settings_enabled(&s) {
            self.configure(&mut s);
        }
        self.settings = Some(s);
    }

    fn configure(&mut self, s: &mut Settings) {
        if !self.online {
            s.error = Some(tr("Offline. Nothing was changed.").into());
            return;
        }
        let value = if self.settings_off(s) { INHERIT } else { OFF };
        let id = match &s.retry {
            Some((pending, id)) if *pending == value => id.clone(),
            _ => uuid::Uuid::new_v4().to_string(),
        };
        s.retry = None;
        s.error = None;
        match daemon::request(
            &format!("subjects/{}/configure", s.subject),
            Some(json!({"requestId": id, "delegation": value})),
        ) {
            Ok(receipt) => {
                s.saving = Some(value);
                s.saving_through = receipt["throughSeq"].as_u64();
                s.observe(
                    self.delegation_off(&s.subject),
                    self.data["throughSeq"].as_u64(),
                );
            }
            Err(Failure::Rejected(e)) => s.error = Some(e),
            Err(Failure::Transport(e)) => {
                s.retry = Some((value, id));
                s.error = Some(format!(
                    "{} · {e}",
                    tr("Not confirmed. Press Space to retry the same change.")
                ));
            }
        }
    }

    /// Follow the snapshot: close when the subject is gone, and finish an
    /// accepted change once the snapshot reports it.
    pub(super) fn check_settings(&mut self) {
        let Some(s) = &self.settings else {
            return;
        };
        if self.overlay != OVERLAY || self.subject(&s.subject).is_none() {
            self.settings = None;
            if self.overlay == OVERLAY {
                self.overlay.clear();
            }
            return;
        }
        let off = self.delegation_off(&s.subject);
        if let Some(s) = self.settings.as_mut() {
            s.observe(off, self.data["throughSeq"].as_u64());
        }
    }
}
