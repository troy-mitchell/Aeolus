//! `/` in Subjects and Activity: a line of text above the rows that leaves
//! only those with this text. Each panel has a line of its own. It lasts
//! until Esc or until the panel closes, and is stored nowhere.
use super::{App, Focus, field::Field, projects::tail};
use crate::feed::{self, Row};
use crate::i18n::tr;
use crate::transcript::{architect_label, executor_label, state};
use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyEventKind};
use serde_json::Value;

#[derive(Default)]
pub(crate) struct Search {
    subjects: Option<Field>,
    activity: Option<Field>,
    /// The line of the focused panel takes the keys.
    pub(super) typing: bool,
}

impl Search {
    pub(crate) fn line(&self, panel: Focus) -> Option<&Field> {
        match panel {
            Focus::Tree => self.subjects.as_ref(),
            Focus::Feed => self.activity.as_ref(),
            _ => None,
        }
    }

    /// What the rows of the panel have to contain. Case makes no difference.
    fn wanted(&self, panel: Focus) -> Option<String> {
        let text = self.line(panel)?.text().trim().to_lowercase();
        (!text.is_empty()).then_some(text)
    }
}

fn has(text: &str, wanted: &str) -> bool {
    text.to_lowercase().contains(wanted)
}

/// The title or the folder. The panel shows no longer path, so one counts only
/// for a text with a slash. Each conversation in General has a folder that
/// nobody chose.
fn subject_has(subject: &Value, wanted: &str) -> bool {
    if has(subject["title"].as_str().unwrap_or_default(), wanted) {
        return true;
    }
    if subject["general"] == true {
        return has(tr("General"), wanted);
    }
    ["key", "cwd"]
        .iter()
        .filter_map(|name| subject[*name].as_str())
        .any(|path| {
            let path = if wanted.contains('/') {
                path
            } else {
                tail(path, 1)
            };
            has(path, wanted)
        })
}

impl App {
    /// The panel shows only the rows with a text.
    pub(crate) fn searching(&self, panel: Focus) -> bool {
        self.search.wanted(panel).is_some()
    }

    /// The panel has the focus and its line takes the keys.
    pub(crate) fn typing_search(&self, panel: Focus) -> bool {
        self.search.typing && self.focus == panel && self.search.line(panel).is_some()
    }

    /// Whether the search of Subjects leaves this conversation.
    pub(super) fn finds(&self, subject: &Value) -> bool {
        let wanted = self.search.wanted(Focus::Tree);
        wanted.is_none_or(|wanted| subject_has(subject, &wanted))
    }

    pub(super) fn finds_console(&self) -> bool {
        let wanted = self.search.wanted(Focus::Tree);
        wanted.is_none_or(|wanted| has(tr("Console"), &wanted))
    }

    /// The rows of Activity. A search looks at what the first two lines of a
    /// row say, at the request and at the executors.
    pub(crate) fn activity_rows(&self) -> Vec<Row<'_>> {
        let tab = self.tabs[self.tab].id.as_str();
        let mut rows = feed::rows(&self.data, tab);
        if let Some(wanted) = self.search.wanted(Focus::Feed) {
            rows.retain(|row| {
                // Inside a conversation its title stands above every row.
                (tab == "main" && has(self.title(row.subject), &wanted))
                    || has(row.request(&self.data), &wanted)
                    || has(state(row.visible(&self.data)), &wanted)
                    || has(&architect_label(self, row.run), &wanted)
                    || row
                        .children(&self.data)
                        .any(|child| has(&executor_label(child), &wanted))
            });
        }
        rows
    }

    /// `/` in a side panel. A text that is there can be changed.
    pub(super) fn open_search(&mut self) {
        let line = match self.focus {
            Focus::Tree => &mut self.search.subjects,
            Focus::Feed => &mut self.search.activity,
            _ => return,
        };
        line.get_or_insert_with(|| Field::new(""));
        self.search.typing = true;
        self.info.clear();
    }

    pub(super) fn search_key(&mut self, k: KeyEvent) {
        match k.code {
            KeyCode::Esc => self.close_search(self.focus),
            KeyCode::Enter if k.kind == KeyEventKind::Press => {
                if self.searching(self.focus) {
                    self.search.typing = false;
                } else {
                    self.close_search(self.focus);
                }
            }
            KeyCode::Up | KeyCode::Down => self.step(k.code == KeyCode::Down),
            KeyCode::Enter | KeyCode::Tab | KeyCode::BackTab => {}
            _ => self.edit_search(|line| line.key(k)),
        }
    }

    pub(super) fn edit_search(&mut self, edit: impl FnOnce(&mut Field)) {
        self.change_search(self.focus, |line| {
            if let Some(line) = line {
                edit(line);
            }
        });
    }

    pub(super) fn close_search(&mut self, panel: Focus) {
        self.search.typing = false;
        self.change_search(panel, |line| *line = None);
    }

    /// Keep the selection on its row, else take the first match.
    fn change_search(&mut self, panel: Focus, change: impl FnOnce(&mut Option<Field>)) {
        match panel {
            Focus::Tree => {
                let row = self.selected_row();
                change(&mut self.search.subjects);
                self.select_row(row);
                self.list.tree_changed = false;
            }
            Focus::Feed => {
                change(&mut self.search.activity);
                let rows = self.activity_rows();
                let at = feed::selection(&rows, self.feed_target.as_deref());
                self.feed_target = rows.get(at).map(|row| row.id.to_owned());
            }
            _ => {}
        }
    }
}
