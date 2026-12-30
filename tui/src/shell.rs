use crate::i18n::tr;
mod archive;
mod control;
mod create;
mod delete;
mod details;
mod drafts;
mod field;
mod inbox;
mod jobs;
mod menu;
mod places;
mod projects;
mod rename;
mod search;
mod settings;
mod usage;
mod vim;
use crate::daemon;
pub(crate) use archive::{GROUP as ARCHIVED, OVERLAY as ARCHIVE};
pub(crate) use create::{Place, creation_place};
pub(crate) use delete::{OVERLAY as DELETION, Step};
pub(crate) use menu::{Action, OVERLAY as MENU};
pub(crate) use places::OVERLAY as PLACES;
use projects::{GENERAL, project_directory};
pub(crate) use projects::{Heading, is_heading, last_message};
use ratatui::crossterm::event::{KeyCode, KeyCode::*, KeyEvent, KeyEventKind, KeyModifiers as M};
use ratatui_textarea::TextArea;
pub(crate) use rename::OVERLAY as RENAME;
use serde_json::{Value, json};
pub(crate) use settings::{Delegation, OVERLAY as SETTINGS};
use std::collections::HashMap;
use std::time::{Duration, Instant};
pub(crate) use usage::UsageTarget;
pub use vim::Editor;

#[derive(Debug, PartialEq, Default, Copy, Clone)]
pub enum Focus {
    Tree,
    Feed,
    Read,
    #[default]
    Input,
}
#[derive(Debug, PartialEq, Copy, Clone)]
pub enum PaneDirection {
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShortcutMenu {
    Root,
    Tabs,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SendMode {
    Interrupt,
    StopAndSend,
    EndAndSend,
    Queue,
}
impl SendMode {
    fn name(self) -> &'static str {
        match self {
            Self::Interrupt => "interrupt",
            Self::StopAndSend => "stopAndSend",
            Self::EndAndSend => "endAndSend",
            Self::Queue => "queue",
        }
    }
}
#[derive(Default)]
pub struct Draft {
    pub id: String,
    pub(crate) reader: std::cell::RefCell<crate::reader::Reader>,
    // Persist an ID across refreshes. Snapshot indices are local to one layout.
    pending_message: Option<details::PendingMessage>,
    pub(crate) expanded: Option<String>,
    pub(crate) reveal_details: std::cell::Cell<bool>,
    // An entry to scroll to once it is there. An inbox visit is kept in
    // inbox.rs, and a project link still needs full coverage to read.
    pub(crate) seek: std::cell::RefCell<Option<String>>,
    pub text: Editor,
    history: vim::History,
    // Pin the recipient while typing, even when another client answers a question.
    pub(crate) recipient: Option<(String, Value)>,
    pub(crate) save_error: Option<String>,
    saved: Option<Vec<u8>>,
    retry: Option<(String, Value)>,
}
/// Separators between lines count as text even if every line is empty.
fn empty_text(lines: &[String]) -> bool {
    lines.is_empty() || matches!(lines, [line] if line.is_empty())
}

impl Draft {
    fn is_empty(&self) -> bool {
        empty_text(self.text.lines())
    }

    pub(crate) fn is_blank(&self) -> bool {
        self.text.lines().iter().all(|line| line.trim().is_empty())
    }
}

#[derive(Default)]
pub struct App {
    pub(crate) console_folds: std::collections::HashSet<String>,
    pub(crate) frames: [std::cell::RefCell<Option<crate::view::TranscriptFrame>>; 2],
    pub(crate) markdown: std::cell::RefCell<crate::transcript::Bodies>,
    pub(crate) revision: u64,
    pub(crate) frame_ms: std::cell::Cell<Option<u64>>,
    // Keep the selected reader's message addresses valid until the copy ends.
    pub(crate) deferred_snapshot: Option<Value>,
    pub(crate) drafts: Option<std::path::PathBuf>,
    pub clipboard: Option<String>,
    pub data: Value,
    /// The newest snapshot or explicit creation receipt on this connection.
    pub(crate) snapshot_floor: u64,
    pub online: bool,
    pub tabs: Vec<Draft>,
    pub tab: usize,
    pub focus: Focus,
    pub pane_move: Option<PaneDirection>,
    pub selected: usize,
    pub(crate) list: inbox::Inbox,
    pub(crate) viewed: std::cell::RefCell<std::collections::VecDeque<String>>,
    pub(crate) reading: inbox::Reading,
    pub(crate) read_sent: std::collections::HashSet<String>,
    pub blurred: bool,
    pub tree_open: bool,
    pub shortcuts: Option<ShortcutMenu>,
    pub insert_mode: bool,
    pub preview: Option<Draft>,
    pub parked: HashMap<String, Draft>,
    pub origin: Focus,
    /// Sidebar that lent focus to the draft via Ctrl+J. Independent of
    /// the pane behind a floating preview.
    pub(crate) draft_return: Option<Focus>,
    pub feed: bool,
    pub feed_target: Option<String>,
    pub(crate) search: search::Search,
    /// Keys of an unfinished draft command such as `d` or `gg`.
    pub(crate) pending: String,
    pub overlay: String,
    pub(crate) prompt: Option<inbox::Prompt>,
    pub(crate) recovery: Option<(String, Value, Value)>,
    pub(crate) pending_stop: Option<control::PendingStop>,
    pub(crate) settings: Option<settings::Settings>,
    pub(crate) deletion: delete::Deletion,
    pub(crate) archive: archive::Archive,
    pub(crate) menu: Option<menu::Menu>,
    pub(crate) rename: Option<rename::Rename>,
    pub(crate) places: Option<places::Places>,
    pub(crate) listings: places::Listings,
    /// The headings of the folded projects. Lives as long as the process.
    pub(crate) folds: std::collections::HashSet<String>,
    pub info: String,
    pub(crate) quota: Option<Value>,
    pub(crate) quota_error: Option<String>,
    pub(crate) quota_checked: Option<Instant>,
    pub(crate) quota_pending: Vec<String>,
    pub(crate) quota_failed: std::collections::HashSet<String>,
    pub(crate) quota_queue: std::collections::VecDeque<String>,
    pub(crate) quota_choice: Option<UsageTarget>,
    pub(crate) quota_inside: std::cell::Cell<usize>,
    pub(crate) quota_page: std::cell::Cell<usize>,
    pub(crate) quota_limit: std::cell::Cell<usize>,
    pub(crate) quota_scroll: std::cell::Cell<usize>,
    pub(crate) live: crate::live::Live,
    pub(crate) activity: HashMap<String, Value>,
    pub(crate) activity_error: HashMap<String, String>,
    pub(crate) activity_pending: std::collections::HashSet<String>,
    pub(crate) activity_seq: HashMap<String, u64>,

    pub narrow: bool,
}
pub fn items(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
impl App {
    pub fn update_snapshot(&mut self, next: Value) {
        // A snapshot in flight before a successful create can lack the
        // conversation we just opened. Never use it to retire that draft.
        if let Some(seq) = next["throughSeq"].as_u64() {
            if seq < self.snapshot_floor {
                return;
            }
            self.snapshot_floor = seq;
        }
        // Drain the stream even while selecting. Only the most recent accepted
        // snapshot can supersede the visible one. Editors still need current
        // recipients and removal checks before accepting input.
        if self.focus == Focus::Read && self.draft().reader.borrow().selecting() {
            self.deferred_snapshot = Some(next);
            return;
        }
        self.apply_snapshot(next);
    }
    fn apply_snapshot(&mut self, next: Value) {
        crate::i18n::select(next["language"].as_str());
        // Other clients can detach or delete a subject. Drop its in-memory
        // editors without saving a stale draft or targeting the next tab.
        let present =
            |id: &str| id == "main" || items(&next["subjects"]).iter().any(|s| s["id"] == id);
        // The rows move even while the list is only beside the reader.
        let listed = self.focus == Focus::Tree || self.draft_return == Some(Focus::Tree);
        let rows = self.tree();
        let selected = rows.get(self.selected).cloned();
        let old_items: Vec<_> = selected
            .as_ref()
            .map(|id| self.tree_notices(id).into_iter().cloned().collect())
            .unwrap_or_default();
        let pinned = self.tabs[self.tab].id.clone();
        let lost = !present(self.current());
        let hidden = archive::archived_in(&next, self.current());
        self.tabs.retain(|d| present(&d.id));
        self.parked.retain(|id, _| present(id));
        self.tab = self.tabs.iter().position(|d| d.id == pinned).unwrap_or(0);
        if lost {
            self.preview = None;
            self.tab = 0;
            self.feed_target = None;
            self.overlay.clear();
            self.prompt = None;
            self.recovery = None;
            self.shortcuts = None;
            // Whoever deletes or archives it in the list stays in the list.
            if self.focus != Focus::Tree
                || !(self.deletion.removes(&pinned) || self.archive.hides(&pinned))
            {
                self.focus(Focus::Read);
            }
            self.info = tr(if hidden {
                "This conversation is archived. Its draft is kept."
            } else {
                "Conversation removed from the subject list"
            })
            .into();
        }
        // A settled job needs one final fetch, even if a running view was
        // cached. Keep the in-flight slot until its worker returns so a late
        // response cannot fill a new slot for the same child.
        let previous: HashMap<_, _> = items(&self.data["runs"])
            .iter()
            .filter_map(|r| Some((r["id"].as_str()?, r)))
            .collect();
        let unchanged: std::collections::HashSet<_> = items(&next["runs"])
            .iter()
            .filter_map(|r| {
                let id = r["id"].as_str()?;
                let old = previous.get(id)?;
                (old["attempt"] == r["attempt"]
                    && old["status"] == r["status"]
                    && old["parent"] == r["parent"]
                    && old["subject"] == r["subject"])
                    .then_some(id)
            })
            .collect();
        self.activity
            .retain(|id, _| unchanged.contains(id.as_str()));
        self.activity_error
            .retain(|id, _| unchanged.contains(id.as_str()));
        self.activity_seq
            .retain(|id, _| unchanged.contains(id.as_str()));
        self.viewed.get_mut().clear();
        self.read_sent.retain(|key| {
            items(&next["inbox"]).iter().any(|item| item["id"] == *key)
                || items(&next["runs"]).iter().any(|run| {
                    run["quietReview"]["id"] == *key
                        || crate::transcript::unread_reply(run) == Some(key.as_str())
                })
        });
        if self.revision == 0
            || [
                "subjects",
                "entries",
                "timeline",
                "runs",
                "inputs",
                "exchanges",
                "language",
                "mainstage",
            ]
            .iter()
            .any(|key| self.data[*key] != next[*key])
        {
            self.revision = self.revision.wrapping_add(1);
        }
        for draft in self
            .tabs
            .iter_mut()
            .chain(&mut self.preview)
            .chain(self.parked.values_mut())
        {
            draft.reader.get_mut().readdress(&self.data, &next);
            draft.observe_message(&next);
        }
        self.live.keep(&next);
        // An archived row leaves its place, even if the archive is unfolded.
        let selected_moved = selected.as_ref().is_some_and(|id| {
            !archive::archived_in(&self.data, id) && archive::archived_in(&next, id)
        });
        self.data = next;
        let tree = self.tree();
        let place = |id: &String| tree.iter().position(|other| other == id);
        if let Some(id) = selected {
            if let Some(index) = place(&id).filter(|_| !selected_moved) {
                self.selected = index;
                self.list.tree_changed |=
                    listed && !self.tree_notices(&id).into_iter().eq(old_items.iter());
            } else {
                // The row that moved up, else the one above. A heading can
                // leave with its last conversation.
                let (above, below) = rows.split_at(self.selected);
                let mut near = below.iter().skip(1).chain(above.iter().rev());
                self.selected = near.find_map(place).unwrap_or(0);
                self.list.tree_changed |= listed;
            }
        } else {
            self.skip_heading();
        }
        self.finish_disposition();
        self.check_pending_stop();
        self.check_settings();
        self.check_deletion();
        self.check_archive();
        self.check_rename();
        self.check_menu();
    }
    pub fn draft(&self) -> &Draft {
        self.preview
            .as_ref()
            .unwrap_or_else(|| &self.tabs[self.tab])
    }
    pub fn draft_mut(&mut self) -> &mut Draft {
        self.preview
            .as_mut()
            .unwrap_or_else(|| &mut self.tabs[self.tab])
    }
    pub fn current(&self) -> &str {
        &self.draft().id
    }
    pub fn editor(&self) -> &TextArea<'static> {
        &self.draft().text
    }
    pub fn selecting(&self) -> bool {
        match self.focus {
            Focus::Read => self.draft().reader.borrow().selecting(),
            Focus::Input => self.editor().is_selecting(),
            _ => false,
        }
    }
    pub fn inserting(&self) -> bool {
        self.focus == Focus::Input && self.insert_mode
    }
    pub fn title(&self, id: &str) -> &str {
        if id == "main" {
            return tr("Console");
        }
        items(&self.data["subjects"])
            .iter()
            .find(|s| s["id"] == id)
            .or_else(|| self.archived_subject(id))
            .and_then(|s| s["title"].as_str())
            .unwrap_or(tr("Subject"))
    }
    pub fn clock_visible(&self, id: &str) -> bool {
        if id != "main" {
            return self.active(id).is_some();
        }
        self.data["timeline"].is_array()
            && items(&self.data["runs"])
                .iter()
                .any(|r| matches!(r["status"].as_str(), Some("running" | "waiting_quota")))
    }
    pub fn active(&self, id: &str) -> Option<&Value> {
        items(&self.data["runs"])
            .iter()
            .filter(|r| {
                r["subject"] == id
                    && matches!(
                        r["status"].as_str(),
                        Some(
                            "running"
                                | "waiting"
                                | "waiting_quota"
                                | "uncertain"
                                | "queued"
                                | "delegated"
                        )
                    )
            })
            .min_by_key(|r| match r["status"].as_str() {
                Some("waiting" | "uncertain" | "waiting_quota") => 0,
                Some("delegated") => 1,
                Some("queued") => 3,
                _ => 2,
            })
    }
    pub(crate) fn uncertain(&self) -> Option<&Value> {
        self.active(self.current())
            .filter(|r| r["status"] == "uncertain" && r["id"].is_string())
    }
    fn resolve(&self, id: &str, issue: &Value, attempt: &Value) -> Result<Value, String> {
        if !self.online {
            return Err(tr("Offline. Check the run after reconnecting.").into());
        }
        if !self
            .uncertain()
            .is_some_and(|r| r["id"] == id && &r["issue"] == issue && &r["attempt"] == attempt)
        {
            return Err(tr("Run changed. Review its current status.").into());
        }
        daemon::call(
            &format!("runs/{id}/resolve"),
            Some(json!({
                "confirmStopped": true, "expectedIssue": issue, "expectedAttempt":attempt, "requestId":uuid::Uuid::new_v4().to_string()
            })),
        )
    }
    pub(crate) fn running(&self, id: &str) -> bool {
        if let Some(parent) = items(&self.data["runs"])
            .iter()
            .find(|p| p["subject"] == id && p["group"].is_object())
        {
            let active = items(&self.data["runs"]).iter().filter(|j| {
                j["parent"] == parent["id"]
                    && j["subject"] == id
                    && items(&parent["group"]["jobs"]).contains(&j["id"])
            });
            return parent["status"] == "running"
                || active.clone().any(|j| j["status"] == "running")
                || (parent["status"] == "delegated"
                    && !active.clone().any(|j| {
                        matches!(
                            j["status"].as_str(),
                            Some("waiting_quota" | "uncertain" | "waiting")
                        ) || (j["status"] == "queued" && j["member"]["blocked"].is_string())
                    }));
        }
        self.active(id).is_some_and(|r| {
            r["status"] == "running"
                || (r["status"] == "delegated"
                    && !items(&self.data["runs"]).iter().any(|j| {
                        j["subject"] == id
                            && j["parent"] == r["id"]
                            && j["status"] == "queued"
                            && j["slotWait"].is_string()
                    }))
        })
    }
    /// Decisions, other notices and conversations with running work.
    pub(crate) fn totals(&self) -> [usize; 3] {
        let (needs, unread) = self.counts(None);
        let running = items(&self.data["subjects"])
            .iter()
            .filter(|s| s["id"].as_str().is_some_and(|id| self.running(id)))
            .count();
        [needs, unread, running]
    }
    fn focus(&mut self, focus: Focus) {
        self.draft_mut().reader.get_mut().cancel();
        self.draft_mut().text.cancel_selection();
        self.draft_mut().history.close();
        // A selection may change under the draft. Preserve that guard on
        // the way down, across editing mode changes and on the way back.
        if self.draft_return != Some(Focus::Tree) || !matches!(focus, Focus::Input | Focus::Tree) {
            self.list.tree_changed = false;
        }
        if focus != Focus::Input {
            self.draft_return = None;
        }
        if self.search.typing && !self.searching(self.focus) {
            self.close_search(self.focus);
        }
        self.search.typing = false;
        self.focus = focus;
        self.insert_mode = false;
        self.pending.clear();
        self.pending_stop = None;
        self.info.clear();
    }
    fn focus_draft(&mut self) {
        if self.focus == Focus::Input {
            self.insert();
            return;
        }
        self.draft_return = matches!(self.focus, Focus::Tree | Focus::Feed).then_some(self.focus);
        self.focus(Focus::Input);
    }

    fn focus_above(&mut self) {
        let target = match self.draft_return {
            Some(Focus::Tree) if self.tree_open => Focus::Tree,
            Some(Focus::Feed) if self.feed => Focus::Feed,
            _ => Focus::Read,
        };
        // Returning to Activity must not reselect the first run.
        self.focus(target);
    }

    fn focus_feed(&mut self) {
        self.feed_target = self.activity_rows().first().map(|r| r.id.to_owned());
        self.focus(Focus::Feed)
    }
    /// Move the selection of the focused side panel by one row.
    fn step(&mut self, down: bool) {
        let next = |at: usize, rows: usize| {
            if down {
                (at + 1).min(rows.saturating_sub(1))
            } else {
                at.saturating_sub(1)
            }
        };
        if self.focus == Focus::Tree {
            self.list.tree_changed = false;
            self.selected = next(self.selected, self.tree().len());
        } else {
            let rows = self.activity_rows();
            let at = crate::feed::selection(&rows, self.feed_target.as_deref());
            let row = rows.get(next(at, rows.len()));
            self.feed_target = row.map(|row| row.id.to_owned());
        }
    }
    fn horizontal(&mut self, direction: PaneDirection) {
        use PaneDirection::*;
        // A preview owns the whole interaction surface. Never enter a pane behind it.
        match (self.focus, direction) {
            _ if self.preview.is_some() => self.pane_move = Some(direction),
            (Focus::Tree, Right) | (Focus::Feed, Left) => self.focus(Focus::Read),
            (Focus::Read | Focus::Input, Left) if self.tree_open && !self.narrow => {
                self.focus(Focus::Tree)
            }
            (Focus::Read | Focus::Input, Right) if self.feed => self.focus_feed(),
            _ => self.pane_move = Some(direction),
        }
    }
    fn insert(&mut self) {
        self.focus(Focus::Input);
        self.insert_mode = true;
    }
    fn dismiss(&mut self) {
        if let Some(draft) = self.preview.take() {
            self.parked.insert(draft.id.clone(), draft);
            self.focus(self.origin);
        }
    }
    pub fn open(&mut self, id: String) {
        let initial = self.tabs.is_empty();
        if initial {
            self.tabs.push(Draft {
                id: "main".into(),
                ..Default::default()
            });
        }
        self.dismiss();
        let fresh =
            initial || (!self.parked.contains_key(&id) && !self.tabs.iter().any(|t| t.id == id));
        if let Some(i) = self.tabs.iter().position(|t| t.id == id) {
            self.tab = i;
            self.focus(if initial { Focus::Input } else { Focus::Read });
        } else {
            self.origin = self.focus;
            self.preview = Some(self.parked.remove(&id).unwrap_or_else(|| Draft {
                id,
                ..Default::default()
            }));
            self.focus(Focus::Read);
        }
        if fresh && let Err(e) = self.restore() {
            self.info = format!("{loc0} · {e}", loc0 = tr("Cannot restore draft"));
        }
        if self.preview.is_none() {
            self.feed_target = None
        }
    }
    fn pin(&mut self) {
        if let Some(d) = self.preview.take() {
            self.tabs.push(d);
            self.feed_target = None;
            self.tab = self.tabs.len() - 1;
            self.focus(Focus::Read);
        }
    }
    pub fn can_close_tab(&self) -> bool {
        self.tab != 0 && self.preview.is_none()
    }
    fn close_tab(&mut self) {
        let draft = self.tabs.remove(self.tab);
        self.parked.insert(draft.id.clone(), draft);
        self.tab = self.tab.min(self.tabs.len() - 1);
        self.feed_target = None;
        self.focus(Focus::Read);
    }
    fn cycle(&mut self, forward: bool) {
        if self.preview.is_some() {
            self.dismiss();
            return;
        }
        let n = self.tabs.len();
        self.tab = (self.tab + if forward { 1 } else { n - 1 }) % n;
        self.feed_target = None;
        self.focus(Focus::Read)
    }
    pub(crate) fn addressing(&self) -> bool {
        self.current() == "main"
            && self
                .draft()
                .recipient
                .as_ref()
                .is_some_and(|(path, _)| path.starts_with("inbox/"))
    }
    fn recipient(&self) -> (String, Value) {
        if let Some(recipient) = self.creation_recipient() {
            return recipient;
        }
        let id = self.current();
        // A draft started from an inbox question answers it while it is open.
        if let Some((path, body)) = &self.draft().recipient
            && self.inbox().iter().any(|i| {
                i["subject"] == id
                    && i["kind"] == "question"
                    && i["questionId"] == body["questionId"]
                    && (!body["mode"].is_string() || i["replyOptions"] == true)
                    && *path == format!("inbox/{}/answer", i["id"].as_str().unwrap_or_default())
            })
        {
            return (path.clone(), body.clone());
        }
        if id == "main" {
            ("mainstage/send".into(), json!({}))
        } else if let Some(r) = self.active(id).filter(|r| r["status"] == "waiting") {
            (
                format!("runs/{}/answer", r["id"].as_str().unwrap_or("")),
                json!({"questionId":r["questionId"]}),
            )
        } else {
            (format!("subjects/{id}/send"), json!({}))
        }
    }
    // The activity view can focus a child waiting for quota. Only the parent owns the queue.
    fn send_target(&self) -> Option<&Value> {
        let id = self.current();
        items(&self.data["runs"])
            .iter()
            .find(|r| {
                r["subject"] == id
                    && r["parent"].is_null()
                    && (r["queueAfterReview"] == true || r["group"].is_object())
            })
            .or_else(|| self.active(id))
    }
    pub(crate) fn running_draft(&self) -> Option<&Value> {
        let id = self.current();
        if id == "main"
            || self
                .draft()
                .recipient
                .as_ref()
                .is_some_and(|(path, _)| *path != format!("subjects/{id}/send"))
        {
            return None;
        }
        self.send_target().filter(|r| {
            (r["status"] == "running"
                || r["queueAfterReview"] == true
                    && matches!(r["status"].as_str(), Some("delegated" | "queued")))
                && r["parent"].is_null()
                && r["cancel"] != true
                && r["id"].is_string()
                && r["attempt"].is_string()
        })
    }
    pub(crate) fn supports_send(&self, mode: SendMode) -> bool {
        if self.job_target().is_some() {
            return self.job_recipient(Some(mode)).is_some();
        }
        self.running_draft().is_some_and(|r| {
            if matches!(mode, SendMode::StopAndSend | SendMode::EndAndSend) {
                let offer = if mode == SendMode::StopAndSend {
                    "canStopAndSend"
                } else {
                    "canEndAndSend"
                };
                return r["status"] == "running"
                    && r["inputClosed"] == true
                    && r[offer] == true
                    && r["stoppingForInput"] != true
                    && r["endingForInput"] != true
                    && items(&self.data["features"]["send"])
                        .iter()
                        .any(|v| *v == "queue");
            }
            (mode != SendMode::Interrupt
                || ((r["status"] == "running"
                    && r["inputClosed"] != true
                    && r["canInterrupt"] == true)
                    || (r["status"] == "delegated"
                        && r["directionTarget"]["job"].is_string()
                        && r["directionTarget"]["attempt"].is_string())))
                && items(&self.data["features"]["send"])
                    .iter()
                    .any(|v| *v == mode.name())
        })
    }
    pub(crate) fn send_keys(&self) -> bool {
        self.inserting() && !self.editor().is_selecting() && !self.draft().is_blank()
    }
    pub fn request(&mut self) -> Result<(String, Value), String> {
        self.request_mode(None)
    }
    pub(crate) fn request_mode(
        &mut self,
        mode: Option<SendMode>,
    ) -> Result<(String, Value), String> {
        if self.job_target().is_some() {
            let address = self
                .job_recipient(mode)
                .ok_or_else(|| tr("Job changed or mode unavailable. Draft kept.").to_owned())?;
            return self.bind_request(address);
        }
        // An explicit new conversation has no send modes and no other route.
        if let Some(recipient) = self.creation_recipient() {
            if mode.is_some() {
                return Err(tr("Send mode unavailable. Draft kept.").into());
            }
            return self.bind_request(recipient);
        }
        if self.uncertain().is_some() {
            return Err(tr("Needs review. Draft kept. Press Esc then Space r.").into());
        }
        if let Some(r) = self
            .send_target()
            .filter(|r| r["status"] == "waiting_quota")
        {
            return Err(format!(
                "{}. Draft kept. Press Esc then X to cancel the run.",
                crate::transcript::state(r)
            ));
        }
        let mut recipient = self.recipient();
        if !matches!(
            mode,
            Some(SendMode::Queue | SendMode::StopAndSend | SendMode::EndAndSend)
        ) && recipient.0.starts_with("subjects/")
            && self.send_target().is_some_and(|r| r["inputClosed"] == true)
        {
            return Err(self.closed_notice().into());
        }
        if let Some(old) = &self.draft().recipient
            && old != &recipient
            && !(old.0 == recipient.0
                && recipient.0.starts_with("subjects/")
                && old.1["mode"].is_string())
        {
            return Err(tr("Pending question changed. Clear the draft and try again.").into());
        }
        // Pin Enter to the same parent attempt as an explicit queue request.
        // A concurrent handback must never silently turn it into a live steer.
        let mode = if mode.is_none()
            && recipient.0.starts_with("subjects/")
            && self
                .send_target()
                .is_some_and(|r| r["status"] == "delegated" || r["queueAfterReview"] == true)
        {
            Some(SendMode::Queue)
        } else {
            mode
        };
        if let Some(mode) = mode {
            let Some(run) = self
                .running_draft()
                .filter(|_| self.supports_send(mode) && self.send_keys())
            else {
                return Err(tr("Send mode unavailable. Draft kept.").into());
            };
            recipient.1 = json!({"mode":mode.name(),"expectedRun":run["id"],"expectedAttempt":run["attempt"]});
            if mode == SendMode::Interrupt && run["status"] == "delegated" {
                recipient.1["mode"] = json!("redirect");
                recipient.1["expectedJob"] = run["directionTarget"]["job"].clone();
                recipient.1["expectedJobAttempt"] = run["directionTarget"]["attempt"].clone();
            }
        }
        self.bind_request(recipient)
    }
    fn bind_request(&mut self, recipient: (String, Value)) -> Result<(String, Value), String> {
        let (path, mut body) = recipient.clone();
        let draft = self.draft_mut();
        body["text"] = json!(draft.text.lines().join("\n"));
        if let Some((route, old)) = &draft.retry
            && *route == path
        {
            body["requestId"] = old["requestId"].clone();
            if *old == body {
                return Ok((path, body));
            }
            if old["text"] == body["text"] {
                return Err(tr(
                    "Previous send unconfirmed. Check the turn before editing this draft.",
                )
                .into());
            }
        }
        // Pin mode and attempt in the recipient too. An older editor then
        // refuses to convert a restored correction into an ordinary send.
        if !draft
            .recipient
            .as_ref()
            .is_some_and(|(key, _)| key.starts_with("job/"))
        {
            draft.recipient = Some(recipient);
        }
        body["requestId"] = json!(uuid::Uuid::new_v4().to_string());
        draft.retry = Some((path.clone(), body.clone()));
        Ok((path, body))
    }
    fn send(&mut self, mode: Option<SendMode>) -> Result<(), String> {
        if self.draft().is_blank() {
            return Ok(());
        }
        if !self.online {
            return Err(tr("Offline. Draft kept.").into());
        }
        let created = self.creation_recipient().is_some();
        if self.data["mainstage"] == false {
            let (path, _) = self.recipient();
            let requires_console = items(&self.data["features"]["environment"])
                .iter()
                .any(|v| v == "requiresConsole");
            let fresh = self.draft().retry.is_none()
                && self.job_target().is_none()
                && (path == "projects/create"
                    || (path.starts_with("subjects/") && self.active(self.current()).is_none()));
            if path == "mainstage/send" || (requires_console && fresh) {
                return Err(tr("Console disabled · Run aeolus setup console").into());
            }
        }
        let (path, body) = self.request_mode(mode)?;
        self.save()?;
        let out = daemon::call(&path, Some(body))?;
        if out["delivery"] == "rejected" {
            self.focus(Focus::Input);
            self.draft_mut().retry = None;
            self.save()?;
            return Err("Not delivered".into());
        }
        let draft = self.draft_mut();
        draft.text = Editor::default();
        draft.history = Default::default();
        draft.expanded = None;
        draft.reveal_details.set(false);
        draft.retry = None;
        draft.recipient = None;
        let cleanup = self.save();
        self.focus(Focus::Input);
        cleanup.map_err(|e| format!("{loc0} · {e}", loc0 = tr("Accepted, check draft")))?;
        self.info = match out["delivery"].as_str() {
            _ if out["itemId"].is_string() && mode == Some(SendMode::Interrupt) => {
                tr("Architect deciding · executor still running")
            }
            Some("sending") => "",
            Some("held") => tr("Waiting for this turn to finish"),
            _ => tr("Accepted"),
        }
        .into();
        let pending = details::PendingMessage::new(&out, self.current(), &self.data);
        self.draft_mut().pending_message = pending;
        self.draft_mut().reader = Default::default();
        self.revision = self.revision.wrapping_add(1);
        if created {
            self.open_created(&out);
        }
        Ok(())
    }
    fn edit(&mut self, action: impl FnOnce(&mut Editor)) {
        self.info.clear();
        let target = self.recipient();
        let typing = self.insert_mode;
        self.draft_mut().change(typing, action);
        self.settle(target);
    }
    /// Keep the recipient, retry and stored copy in step with changed text.
    fn settle(&mut self, target: (String, Value)) {
        let draft = self.draft_mut();
        if draft.is_empty() {
            // Replacing all text must not silently turn a clarification into
            // consent, or a new conversation into a console request.
            if !draft.recipient.as_ref().is_some_and(|(path, body)| {
                (path.starts_with("inbox/") && body["mode"].is_string()) || path == create::ROUTE
            }) {
                draft.recipient = None;
            }
            draft.retry = None;
        } else {
            draft.recipient.get_or_insert(target);
        }
        self.autosave();
    }
    pub fn paste(&mut self, s: &str) {
        self.pending_stop = None;
        self.pending.clear();
        if self.overlay == RENAME
            && let Some(r) = self.rename.as_mut().filter(|r| !r.automatic)
        {
            r.name.paste(s);
        } else if self.overlay == PLACES {
            self.edit_place(|input| input.paste(s));
        } else if self.typing_search(self.focus) && self.overlay.is_empty() && self.prompt.is_none()
        {
            self.edit_search(|line| line.paste(s));
        } else if self.focus == Focus::Input && self.overlay.is_empty() && self.shortcuts.is_none()
        {
            self.edit(|t| {
                t.insert_str(s);
            });
        }
    }
    fn submit(&mut self, mode: Option<SendMode>) {
        if let Err(e) = self.send(mode) {
            self.info = e
        }
    }
    pub(crate) fn quota_enabled(&self) -> bool {
        self.data["quotaEnabled"] != false
    }

    // Fetch bounded tool timelines on demand for visible details or Space f.
    // Never sends writes, never polls offline, and never schedules inspections.
    pub fn poll_activity(&mut self) -> Vec<(String, u64)> {
        if !self.online {
            self.activity_seq.clear();
            return Vec::new();
        }
        let mut targets = Vec::new();
        if let Some(index) = self.draft().expanded_index(&self.data) {
            let run = &self.data["runs"][index];
            if (run["parent"].is_string()
                || run["activity"].is_object()
                || run["attempt"].is_string())
                && let Some(id) = run["id"].as_str()
            {
                targets.push(id.to_owned());
            }
        }
        if self.feed {
            let rows = self.activity_rows();
            let cursor = crate::feed::selection(&rows, self.feed_target.as_deref());
            if let Some(row) = rows.get(cursor) {
                for r in [
                    Some(row.run).filter(|r| r["activity"].is_object()),
                    row.child(&self.data),
                ]
                .into_iter()
                .flatten()
                {
                    if let Some(id) = r["id"].as_str()
                        && !targets.iter().any(|t| t == id)
                    {
                        targets.push(id.to_owned());
                    }
                }
            }
        }
        let seq = self.data["throughSeq"].as_u64().unwrap_or(0);
        let mut due = Vec::new();
        for id in targets {
            if self.activity_pending.contains(&id) {
                continue;
            }
            let terminal = items(&self.data["runs"])
                .iter()
                .find(|r| r["id"] == id)
                .is_some_and(|r| {
                    matches!(
                        r["status"].as_str(),
                        Some("completed" | "failed" | "cancelled")
                    )
                });
            if terminal && self.activity.contains_key(&id) && self.activity_seq.contains_key(&id) {
                continue;
            }
            if self.activity_seq.get(&id).copied() == Some(seq) {
                continue;
            }
            self.activity_seq.insert(id.clone(), seq);
            self.activity_pending.insert(id.clone());
            due.push((id, seq));
        }
        due
    }

    pub fn receive_activity(&mut self, run_id: String, seq: u64, result: Result<Value, String>) {
        if !self.activity_pending.remove(&run_id) || self.activity_seq.get(&run_id) != Some(&seq) {
            return;
        }
        let Some(run) = items(&self.data["runs"]).iter().find(|r| r["id"] == run_id) else {
            return;
        };
        self.revision = self.revision.wrapping_add(1);
        match result.and_then(|data| {
            if data["run"] == run_id && data["attempt"] == run["attempt"] && data["tail"].is_array()
            {
                Ok(data)
            } else {
                Err(tr("Activity no longer matches this attempt").into())
            }
        }) {
            Ok(data) => {
                self.activity.insert(run_id.clone(), data);
                self.activity_error.remove(&run_id);
            }
            Err(e) => {
                self.activity.remove(&run_id);
                self.activity_error.insert(run_id, e);
            }
        }
    }

    pub fn key(&mut self, k: KeyEvent) -> bool {
        let quit = self.handle_key(k);
        if !self.selecting()
            && let Some(next) = self.deferred_snapshot.take()
        {
            // The reader has already captured any clipboard text. Do not
            // recheck the sequence after a disconnect reset the stream floor.
            self.apply_snapshot(next);
        }
        quit
    }

    fn handle_key(&mut self, k: KeyEvent) -> bool {
        if self.tabs.is_empty() {
            self.open("main".into())
        }
        if k.modifiers.contains(M::CONTROL) && k.code == Char('c') {
            return true;
        }
        // Any other key disarms a pending two-press stop. Esc only disarms it.
        let armed = if k.kind == KeyEventKind::Press {
            self.pending_stop.take()
        } else {
            self.pending_stop.clone()
        };
        if armed.is_some() && k.code == Esc && k.modifiers.is_empty() {
            self.info.clear();
            return false;
        }
        // Consume send-only keys before overlays or the textarea can interpret them.
        if k.modifiers == M::CONTROL && matches!(k.code, Char('x' | 'e')) {
            let open = k.kind == KeyEventKind::Press
                && self.prompt.is_none()
                && self.recovery.is_none()
                && self.overlay.is_empty()
                && self.shortcuts.is_none();
            if open
                && k.code == Char('x')
                && let Some(target) = self.end_target()
            {
                self.confirm_end(target, armed);
            } else if open && k.code == Char('x') && self.ctrl_x_stops() {
                self.stop_current();
            } else if open && self.send_keys() {
                let mode = if k.code == Char('x') && self.supports_send(SendMode::StopAndSend) {
                    SendMode::StopAndSend
                } else if k.code == Char('x') {
                    SendMode::Interrupt
                } else {
                    SendMode::Queue
                };
                if self.supports_send(mode) {
                    self.submit(Some(mode));
                } else if mode == SendMode::Interrupt
                    && self
                        .running_draft()
                        .is_some_and(|r| r["inputClosed"] == true)
                {
                    self.info = self.closed_notice().into();
                }
            }
            return false;
        }
        if self.prompt.is_some() {
            if matches!(k.code, Char('Y' | 'N' | '?' | '+') | Enter | Char(' '))
                && (k.kind != KeyEventKind::Press || !(k.modifiers - M::SHIFT).is_empty())
            {
                return false;
            }
            self.prompt_key(k.code);
            return false;
        }
        if let Some((id, issue, attempt)) = self.recovery.take() {
            self.overlay.clear();
            if k.code == Char('Y') && !k.modifiers.intersects(M::CONTROL | M::ALT) {
                self.info = self
                    .resolve(&id, &issue, &attempt)
                    .map(|_| tr("Marked stopped. No request was resent.").to_owned())
                    .unwrap_or_else(|e| e);
            }
            return false;
        }
        if !self.overlay.is_empty() {
            if self.overlay == "Architect quota" {
                self.usage_key(k.code);
                return false;
            }
            if self.overlay == settings::OVERLAY {
                self.settings_key(k);
                return false;
            }
            if self.overlay == DELETION {
                self.deletion_key(k);
                return false;
            }
            if self.overlay == MENU {
                self.menu_key(k);
                return false;
            }
            if self.overlay == RENAME {
                self.rename_key(k);
                return false;
            }
            if self.overlay == PLACES {
                self.places_key(k);
                return false;
            }
            if self.overlay == ARCHIVE {
                self.archive_dialog_key(k);
                return false;
            }
            if self.overlay == "Inbox" {
                if k.code == Char('x')
                    && k.modifiers.is_empty()
                    && k.kind == KeyEventKind::Press
                    && self.list.running.is_some()
                {
                    self.inbox_stop(armed);
                } else if k.modifiers == M::CONTROL && matches!(k.code, Char('j' | 'k')) {
                    self.jump_group(k.code == Char('j'));
                } else if (k.modifiers - M::SHIFT).is_empty()
                    && (!matches!(k.code, Char('i' | 'A' | 'R') | Enter)
                        || k.kind == KeyEventKind::Press)
                {
                    self.inbox_key(k.code);
                }
                return false;
            }
            self.overlay.clear();
            return false;
        }
        if let Some(menu) = self.shortcuts {
            // A terminal can report Shift with a capital letter.
            if !k.modifiers.is_empty() && (k.modifiers, k.code) != (M::SHIFT, Char('N')) {
                return false;
            }
            match (menu, k.code) {
                (ShortcutMenu::Root, Char('j' | 'x'))
                    if k.kind == KeyEventKind::Press
                        && self.focus == Focus::Read
                        && self.current() != "main"
                        && self.data["features"]["jobs"].is_array() =>
                {
                    self.job_key(k.code == Char('x'))
                }
                (ShortcutMenu::Root, Char('b')) if self.can_close_tab() => {
                    self.shortcuts = Some(ShortcutMenu::Tabs);
                    return false;
                }
                (ShortcutMenu::Tabs, Char('d')) if self.can_close_tab() => self.close_tab(),
                (ShortcutMenu::Root, Char('e')) if self.preview.is_none() => {
                    self.tree_open = if self.narrow {
                        self.focus != Focus::Tree
                    } else {
                        !self.tree_open
                    };
                    if !self.tree_open {
                        self.close_search(Focus::Tree);
                    }
                    if self.tree_open {
                        self.skip_heading();
                        self.focus(Focus::Tree)
                    } else if self.focus == Focus::Tree {
                        self.focus(Focus::Read)
                    } else if self.draft_return == Some(Focus::Tree) {
                        self.draft_return = None;
                    }
                }
                (ShortcutMenu::Root, Char('f')) if self.preview.is_none() => {
                    self.feed = !self.feed;
                    self.close_search(Focus::Feed);
                    self.feed_target = None;
                    if self.feed {
                        self.focus_feed()
                    } else if self.focus == Focus::Feed {
                        self.focus(Focus::Read)
                    } else if self.draft_return == Some(Focus::Feed) {
                        self.draft_return = None;
                    }
                }
                (ShortcutMenu::Root, Char('r')) if self.uncertain().is_some() => {
                    let r = self.uncertain().unwrap();
                    self.recovery = Some((
                        r["id"].as_str().unwrap().to_owned(),
                        r["issue"].clone(),
                        r["attempt"].clone(),
                    ));
                    self.overlay = "Review interrupted run".into();
                }
                (ShortcutMenu::Root, Char('m')) if self.focus == Focus::Tree => self.open_menu(),
                (ShortcutMenu::Root, Char('r')) if self.can_rename() => self.open_rename(),
                (ShortcutMenu::Root, Char('N'))
                    if self.focus == Focus::Tree && self.offers_create() =>
                {
                    self.open_places()
                }
                (ShortcutMenu::Root, Char('u')) if self.quota_enabled() => {
                    self.quota_scroll.set(0);
                    self.quota_inside.set(0);
                    self.quota_choice = self.usage_cards().first().map(|(id, _)| id.clone());
                    self.overlay = "Architect quota".into();
                }
                (ShortcutMenu::Root, Char('h')) => self.overlay = "Help".into(),
                (ShortcutMenu::Root, Char('n')) => self.show_inbox(),
                (_, Esc) => {}
                _ => return false,
            }
            self.shortcuts = None;
            return false;
        }
        if k.modifiers.contains(M::CONTROL) {
            match k.code {
                Char('k') => self.focus_above(),
                Char('j') => self.focus_draft(),
                Char('h') => self.horizontal(PaneDirection::Left),
                Char('l') => self.horizontal(PaneDirection::Right),
                Char('r') if self.focus == Focus::Input && !self.insert_mode => self.undo(true),
                Char('v') if self.focus == Focus::Read && k.kind == KeyEventKind::Press => {
                    self.info.clear();
                    self.draft_mut().reader.get_mut().block()
                }
                _ => {}
            }
            return false;
        }
        if self.typing_search(self.focus) {
            self.search_key(k);
            return false;
        }
        if self.inserting() {
            match k.code {
                Esc => {
                    if self.draft().is_empty() {
                        self.draft_mut().recipient = None;
                    }
                    self.focus(Focus::Input);
                }
                Enter if k.modifiers.is_empty() => self.submit(None),
                Enter => self.edit(|t| t.insert_newline()),
                _ => self.edit(|t| {
                    t.input(k);
                }),
            }
            return false;
        }
        if self.focus == Focus::Read
            && !self.selecting()
            && k.code == Enter
            && let Some(item) = self.question_here()
        {
            self.open_notice(&item);
            return false;
        }
        if self.focus == Focus::Read {
            use crate::reader::Action;
            match self.draft_mut().reader.get_mut().key(k.code) {
                Action::Pass if self.selecting() => {
                    // Leave visual mode before changing surfaces. Never issue
                    // an action against a run or notice behind a frozen view.
                    match k.code {
                        Char(' ' | 'H' | 'L' | 'p' | 'q') | Tab | BackTab => {
                            self.draft_mut().reader.get_mut().cancel();
                        }
                        _ => return false,
                    }
                }
                Action::Pass => {}
                Action::Handled => {
                    self.info.clear();
                    return false;
                }
                Action::Missing => {
                    self.info = tr("Nothing to copy").into();
                    return false;
                }
                Action::Copy(text) => {
                    self.copy(text);
                    return false;
                }
            }
        }
        if self.focus == Focus::Input && self.draft_key(k.code) {
            return false;
        }
        match k.code {
            Char(' ') => self.shortcuts = Some(ShortcutMenu::Root),
            Char('/') if matches!(self.focus, Focus::Tree | Focus::Feed) => {
                if (k.modifiers - M::SHIFT).is_empty() && k.kind == KeyEventKind::Press {
                    self.open_search();
                }
            }
            Char('i') if self.focus == Focus::Tree => {
                if k.modifiers.is_empty() && k.kind == KeyEventKind::Press {
                    self.tree_action(true);
                }
            }
            Char('x') if self.focus == Focus::Tree => {
                if k.modifiers.is_empty() && k.kind == KeyEventKind::Press {
                    self.tree_stop(armed);
                }
            }
            Char('c') if self.focus == Focus::Tree => {
                if k.modifiers.is_empty() && k.kind == KeyEventKind::Press {
                    self.open_settings();
                }
            }
            Char('m') if self.focus == Focus::Tree => {
                if k.modifiers.is_empty() && k.kind == KeyEventKind::Press {
                    self.open_menu();
                }
            }
            Char('r') if self.focus == Focus::Tree => {
                if k.modifiers.is_empty() && k.kind == KeyEventKind::Press {
                    self.open_rename();
                }
            }
            Char('n') if self.focus == Focus::Tree => {
                if k.modifiers.is_empty() && k.kind == KeyEventKind::Press {
                    self.new_here();
                }
            }
            Char('N') if self.focus == Focus::Tree => {
                if (k.modifiers - M::SHIFT).is_empty() && k.kind == KeyEventKind::Press {
                    self.open_places();
                }
            }
            Char('d') if self.focus == Focus::Tree => {
                if k.modifiers.is_empty() && k.kind == KeyEventKind::Press {
                    self.open_deletion();
                }
            }
            Char('a') if self.focus == Focus::Tree => {
                if k.modifiers.is_empty() && k.kind == KeyEventKind::Press {
                    self.archive_key();
                }
            }
            Char('z') if self.focus == Focus::Tree => {
                if k.modifiers.is_empty() && k.kind == KeyEventKind::Press {
                    self.fold_key();
                }
            }
            // The draft has handled its own keys. From another pane the
            // same ones go straight to typing.
            Char('i' | 'a') => self.insert(),
            Char('I' | 'A') => {
                self.focus(Focus::Input);
                self.draft_key(k.code);
            }
            Char('p') if self.preview.is_some() => self.pin(),
            Esc | Char('q') if self.preview.is_some() => self.dismiss(),
            Esc if self.search.line(self.focus).is_some() => self.close_search(self.focus),
            Esc => self.focus(Focus::Read),
            Char('q') if self.focus == Focus::Tree => {
                self.close_search(Focus::Tree);
                self.tree_open = false;
                self.focus(Focus::Read)
            }
            Char('q') => return true,
            Char('H') | BackTab => self.cycle(false),
            Char('L') | Tab => self.cycle(true),
            Enter if self.focus == Focus::Input => self.submit(None),
            Char('j' | 'k') | Down | Up if matches!(self.focus, Focus::Tree | Focus::Feed) => {
                self.step(matches!(k.code, Down | Char('j')))
            }
            Enter if self.focus == Focus::Feed => {
                let rows = self.activity_rows();
                let index = crate::feed::selection(&rows, self.feed_target.as_deref());
                if let Some(row) = rows.get(index) {
                    self.open(row.subject.to_owned())
                }
            }
            Enter if self.focus == Focus::Tree => self.tree_action(false),
            Char('z')
                if self.focus == Focus::Read
                    && self.current() == "main"
                    && k.modifiers.is_empty()
                    && k.kind == KeyEventKind::Press =>
            {
                self.toggle_turn()
            }
            Enter if self.current() == "main" => self.open_linked_message(),
            Enter => self.toggle_details(),
            // Both act on the open conversation. A sidebar has a selection
            // of its own, and the draft never names R.
            Char('X')
                if matches!(self.focus, Focus::Read | Focus::Input) && self.current() != "main" =>
            {
                self.stop_current()
            }
            Char('R') if self.focus == Focus::Read && self.current() != "main" => {
                self.info = daemon::call(
                    &format!("subjects/{}/rotate", self.current()),
                    Some(json!({"requestId":uuid::Uuid::new_v4().to_string()})),
                )
                .map(|_| tr("Accepted").to_string())
                .unwrap_or_else(|e| e)
            }
            _ => {}
        }
        false
    }
}

#[test]
fn a_missing_subject_closes_only_its_own_buffers_and_never_retargets_input() {
    let mut app = App::default();
    app.open("main".into());
    app.open("first".into());
    app.pin();
    app.open("second".into());
    app.pin();
    app.open("parked".into());
    app.dismiss();
    app.insert_mode = true;
    app.update_snapshot(json!({"subjects":[{"id":"second"}]}));
    assert_eq!(app.current(), "second");
    assert_eq!(app.tab, 1);
    assert!(app.parked.is_empty());
    assert!(app.insert_mode);
    app.open("third".into());
    app.insert_mode = true;
    app.update_snapshot(json!({"subjects":[{"id":"second"}]}));
    assert_eq!(app.current(), "main");
    assert!(app.preview.is_none());
    assert!(!app.insert_mode);
    assert_eq!(app.tabs.len(), 2);
    app.open("second".into());
    app.update_snapshot(json!({"subjects":[]}));
    assert_eq!(app.current(), "main");
    assert_eq!(app.tabs.len(), 1);
}
