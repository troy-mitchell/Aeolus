//! A new conversation in a known directory. `n` in the Subjects panel pins
//! the console draft to `projects/create` with the selected subject's
//! directory. Only this recipient carries a `cwd`. It bypasses console
//! routing and never turns into a console send.
use super::{App, Draft, Focus, items};
use crate::i18n::tr;
use serde_json::{Value, json};

pub(crate) const ROUTE: &str = "projects/create";

/// The directory a console draft creates a conversation in, if pinned.
pub(crate) fn creation_dir(draft: &Draft) -> Option<&str> {
    draft
        .recipient
        .as_ref()
        .filter(|(path, _)| draft.id == "main" && path == ROUTE)
        .and_then(|(_, body)| body["cwd"].as_str())
}

impl App {
    /// The daemon lists profiles when it offers explicit creation.
    pub(crate) fn offers_create(&self) -> bool {
        self.data["profiles"].is_array()
    }

    /// The directory `n` would use for the selected subject, when offered.
    pub(crate) fn new_here_dir(&self) -> Option<String> {
        if !self.offers_create() || self.focus != Focus::Tree {
            return None;
        }
        let id = self.tree().get(self.selected)?.clone();
        items(&self.data["subjects"])
            .iter()
            .find(|s| s["id"] == id)?["cwd"]
            .as_str()
            .filter(|cwd| cwd.starts_with('/'))
            .map(str::to_owned)
    }

    /// The pinned creation recipient of the open console draft.
    pub(super) fn creation_recipient(&self) -> Option<(String, Value)> {
        creation_dir(self.draft())?;
        self.draft().recipient.clone()
    }

    pub(super) fn new_here(&mut self) {
        if self.list.tree_changed {
            self.info = tr("Subject changed. Select the item again.").into();
            self.list.tree_changed = false;
            return;
        }
        let Some(cwd) = self.new_here_dir() else {
            return;
        };
        let target = (ROUTE.to_owned(), json!({ "cwd": cwd }));
        // The console is always the first tab.
        let console = &self.tabs[0];
        if console.text.lines().iter().any(|l| !l.is_empty())
            || console.recipient.as_ref().is_some_and(|r| *r != target)
        {
            self.info = tr("Console draft is not empty. Send or clear it first.").into();
            return;
        }
        self.dismiss();
        self.tab = 0;
        self.feed_target = None;
        self.tabs[0].recipient = Some(target);
        self.insert();
    }
}
