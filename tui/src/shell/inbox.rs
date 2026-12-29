use super::{App, items};
use crate::i18n::tr;
use crate::transcript::{Message, unread_reply};
use ratatui::crossterm::event::KeyCode::{self, *};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

#[derive(Default)]
pub(crate) struct Inbox {
    pub ignored: bool,
    pub filter: Option<String>,
    pub tree_changed: bool,
    target: Option<Value>,
    batch: std::collections::VecDeque<String>,
    pub running: Option<String>,
    pending: Option<Change>,
    retry: Option<Change>,
}

#[derive(Clone, PartialEq)]
struct Exposure {
    id: String,
    subject: String,
    width: u16,
    first: usize,
    end: usize,
    total: usize,
}
#[derive(Default)]
pub(crate) struct Reading {
    frame: std::cell::RefCell<Vec<Exposure>>,
    progress: HashMap<String, (Exposure, Instant)>,
    visit: Option<Visit>,
}

// An item opened from the inbox. It stays open across draws and snapshots
// until it is read, gone, or the user moves on, and is read once a visible
// pane confirms any recent frame that showed it.
#[derive(Default)]
struct Visit {
    subject: String,
    id: String,
    shown: std::cell::Cell<bool>,
    frames: std::collections::VecDeque<u64>,
    failures: u32,
    after: Option<Instant>,
}

// A write without an answer goes again after 1, 2 and 4 seconds.
const RETRIES: u32 = 3;

struct Change {
    item: Value,
    path: String,
    body: Value,
    next: Option<Value>,
    sent: bool,
    accepted: Option<u64>,
}

impl App {
    // Include muted decisions here for explicit answers and draft validation.
    pub(crate) fn inbox(&self) -> &[Value] {
        items(&self.data["inbox"])
    }
    pub(crate) fn needs(item: &Value) -> bool {
        matches!(item["kind"].as_str(), Some("question" | "confirmation"))
            || item["requiresResolution"] == true
    }
    pub(crate) fn counts(&self, subject: Option<&str>) -> (usize, usize) {
        let mut needs = 0;
        let mut unread = 0;
        for item in self
            .inbox()
            .iter()
            .filter(|i| i["muted"] != true && subject.is_none_or(|id| i["subject"] == id))
        {
            if Self::needs(item) {
                needs += 1
            } else {
                unread += 1
            }
        }
        (needs, unread)
    }
    pub(crate) fn inbox_rows(&self) -> Vec<&Value> {
        let mut rows: Vec<_> = self
            .inbox()
            .iter()
            .filter(|i| {
                (i["muted"] == true) == self.list.ignored
                    && self
                        .list
                        .filter
                        .as_ref()
                        .is_none_or(|id| i["subject"] == *id)
            })
            .collect();
        rows.sort_by_key(|i| !Self::needs(i));
        rows
    }
    pub(crate) fn running_rows(&self) -> Vec<&str> {
        if self.list.ignored {
            return vec![];
        }
        items(&self.data["subjects"])
            .iter()
            .rev()
            .filter_map(|s| s["id"].as_str())
            .filter(|id| self.list.filter.as_deref().is_none_or(|f| f == *id) && self.running(id))
            .collect()
    }
    pub(crate) fn inbox_group(&self) -> usize {
        if self.list.running.is_some() {
            2
        } else if !self.list.ignored && self.list.target.as_ref().is_some_and(|i| !Self::needs(i)) {
            1
        } else {
            0
        }
    }
    pub(super) fn jump_group(&mut self, forward: bool) {
        if self.list.ignored {
            return;
        }
        let current = self.inbox_group();
        let rows = self.inbox_rows();
        for step in 1..=3 {
            let group = (current + if forward { step } else { 3 - step }) % 3;
            if group == 2 {
                if let Some(id) = self.running_rows().first().map(|s| s.to_string()) {
                    self.list.running = Some(id);
                    self.list.target = None;
                    return;
                }
            } else if let Some(row) = rows.iter().find(|i| Self::needs(i) == (group == 0)) {
                self.list.target = Some((*row).clone());
                self.list.running = None;
                return;
            }
        }
    }
    pub(crate) fn inbox_index(&self, rows: &[&Value]) -> Option<usize> {
        let item = self.list.target.as_ref()?;
        rows.iter().position(|row| *row == item)
    }
    pub(crate) fn supports_disposition(&self) -> bool {
        items(&self.data["features"]["inbox"])
            .iter()
            .any(|v| v == "ignore")
            && items(&self.data["features"]["inbox"])
                .iter()
                .any(|v| v == "restore")
    }
    pub(super) fn show_inbox(&mut self) {
        self.open_list(None, false);
    }
    fn open_list(&mut self, subject: Option<String>, ignored: bool) {
        self.overlay = "Inbox".into();
        self.list.ignored = ignored;
        self.list.filter = subject;
        self.list.target = self.inbox_rows().first().copied().cloned();
        self.list.running = if self.list.target.is_none() {
            self.running_rows().first().map(|id| id.to_string())
        } else {
            None
        };
        self.info.clear();
    }
    pub(crate) fn tree_notices(&self, id: &str) -> Vec<&Value> {
        let mut rows: Vec<_> = self
            .inbox()
            .iter()
            .filter(|i| i["subject"] == id && i["muted"] != true)
            .collect();
        rows.sort_by_key(|i| !Self::needs(i));
        rows
    }
    pub(super) fn tree_action(&mut self, ignore: bool) {
        if self.list.tree_changed {
            self.info = tr("Subject changed. Select the item again.").into();
            self.list.tree_changed = false;
            return;
        }
        let Some(id) = self.selected_row() else {
            return;
        };
        if super::is_heading(&id) {
            if !ignore {
                self.fold(&id);
            }
            return;
        }
        if !ignore && self.open_archived(&id) {
            return;
        }
        let rows = self.tree_notices(&id);
        if ignore && rows.len() > 1 {
            self.open_list(Some(id), false);
        } else if let Some(item) = rows.first().copied().cloned() {
            if ignore {
                self.change_notice(item, None)
            } else {
                self.open_notice(&item)
            }
        } else if !ignore {
            self.open(id);
        }
    }
    // Capture the exact item IDs on the keypress. Later snapshots may
    // remove a target but can never extend this batch to new messages.
    fn queue_reads(&mut self, all: bool) {
        if !self.supports_disposition() || self.list.ignored || !self.online || self.blurred {
            return;
        }
        let selected = self
            .list
            .target
            .as_ref()
            .filter(|n| self.inbox().contains(n))
            .and_then(|n| n["subject"].as_str())
            .or_else(|| self.list.running.as_deref().filter(|id| self.running(id)));
        if !all && selected.is_none() {
            self.info = tr("Select a conversation first").into();
            return;
        }
        let ids: Vec<_> = self
            .inbox()
            .iter()
            .filter(|n| {
                n["kind"] == "unread"
                    && !Self::needs(n)
                    && n["muted"] != true
                    && (all || n["subject"].as_str() == selected)
            })
            .filter_map(|n| n["id"].as_str())
            .filter(|id| !self.read_sent.contains(*id))
            .map(str::to_owned)
            .collect();
        let count = ids.len();
        if !self.list.batch.is_empty() {
            return;
        }
        self.list.batch.extend(ids);
        self.info = format!(
            "{loc0} {count} {loc1}",
            loc0 = tr("Marking"),
            loc1 = tr("replies read")
        );
    }
    pub fn take_batch_read(&mut self) -> Option<(String, Value)> {
        if !self.online || self.blurred {
            self.list.batch.clear();
            return None;
        }
        Self::read_command(&mut self.list.batch, &mut self.read_sent)
    }
    pub(super) fn inbox_key(&mut self, key: KeyCode) {
        if matches!(key, Char('R' | 'A')) {
            self.queue_reads(key == Char('A'));
            return;
        }
        let rows = self.inbox_rows();
        let index = self.inbox_index(&rows);
        if let Some(id) = self.list.running.clone()
            && !matches!(key, Esc | Char('q' | 'g'))
        {
            let ids = self.running_rows();
            let Some(i) = ids.iter().position(|s| *s == id) else {
                self.open_list(self.list.filter.clone(), false);
                return;
            };
            match key {
                Down | Char('j') => {
                    self.list.running = Some(ids[(i + 1).min(ids.len() - 1)].to_string())
                }
                Up | Char('k') => self.list.running = Some(ids[i.saturating_sub(1)].to_string()),
                Enter => {
                    self.overlay.clear();
                    if let Some(item) = self
                        .active(&id)
                        .and_then(crate::transcript::quiet_review)
                        .cloned()
                    {
                        self.open_notice(&item);
                    } else {
                        self.open(id);
                    }
                }
                _ => {}
            }
            return;
        }
        match key {
            Down | Char('j') | Up | Char('k') => {
                let n = if matches!(key, Up | Char('k')) {
                    index.unwrap_or_default().saturating_sub(1)
                } else {
                    index
                        .map(|i| (i + 1).min(rows.len() - 1))
                        .unwrap_or_default()
                };
                if self.list.ignored
                    || index.is_none_or(|i| Self::needs(rows[i]) == Self::needs(rows[n]))
                {
                    self.list.target = rows.get(n).copied().cloned();
                }
            }
            Char('g') if self.supports_disposition() => {
                self.open_list(self.list.filter.clone(), !self.list.ignored)
            }
            Enter | Char('i') => {
                // A refresh can remove the selected item while a key is in
                // flight. A second explicit selection is required in that case.
                let Some(i) = index else {
                    self.open_list(self.list.filter.clone(), self.list.ignored);
                    return;
                };
                let item = rows[i].clone();
                if key == Enter {
                    self.overlay.clear();
                    self.open_notice(&item);
                } else {
                    let next = rows
                        .get(i + 1)
                        .or_else(|| i.checked_sub(1).and_then(|j| rows.get(j)))
                        .copied()
                        .cloned();
                    self.change_notice(item, next);
                }
            }
            Esc | Char('q') => self.overlay.clear(),
            _ => {}
        }
    }

    fn change_notice(&mut self, item: Value, next: Option<Value>) {
        if !self.supports_disposition() {
            self.info = tr("Update the daemon to ignore or restore reminders.").into();
            return;
        }
        if !self.online {
            self.info = tr("Offline. Try again after reconnecting.").into();
            return;
        }
        if self.list.pending.is_some() {
            return;
        }
        let Some(id) = item["id"].as_str() else {
            return;
        };
        let action = if item["muted"] == true {
            "restore"
        } else {
            "ignore"
        };
        let path = format!("inbox/{id}/{action}");
        let mut body = json!({"requestId":uuid::Uuid::new_v4().to_string()});
        if let Some(retry) = self
            .list
            .retry
            .take()
            .filter(|r| r.item == item && r.path == path)
        {
            body = retry.body;
        } else if item["questionId"].is_string() {
            body["questionId"] = item["questionId"].clone();
        }
        self.list.pending = Some(Change {
            item,
            path,
            body,
            next,
            sent: false,
            accepted: None,
        });
        self.info.clear();
    }
    pub fn take_disposition(&mut self) -> Option<(String, Value)> {
        let change = self.list.pending.as_mut()?;
        if change.sent {
            return None;
        }
        change.sent = true;
        Some((change.path.clone(), change.body.clone()))
    }
    pub fn receive_disposition(&mut self, result: Result<Value, String>) {
        let Some(change) = self.list.pending.as_mut() else {
            return;
        };
        match result {
            Ok(value) if value["itemId"] == change.item["id"] => {
                // Read-only acknowledgements cannot be reversed and need
                // only the disappearance of the original notice.
                change.accepted = Some(value["throughSeq"].as_u64().unwrap_or(u64::MAX));
                self.finish_disposition();
            }
            other => {
                self.info = other
                    .err()
                    .unwrap_or_else(|| tr("Unexpected inbox receipt").into());
                self.list.retry = self.list.pending.take();
            }
        }
    }
    // The event stream and the command receipt may arrive in either order.
    // Advance only to the captured neighbour, never to a replacement row.
    pub(super) fn finish_disposition(&mut self) {
        if self
            .list
            .retry
            .as_ref()
            .is_some_and(|c| !self.inbox().contains(&c.item))
        {
            self.list.retry = None;
        }
        if let Some(change) = &self.list.pending
            && let Some(seq) = change.accepted
        {
            if self.inbox().contains(&change.item) {
                if self.data["throughSeq"].as_u64().is_some_and(|s| s >= seq) {
                    self.list.pending = None;
                    self.info = tr("Reminder changed in another terminal").into();
                }
                return;
            }
            let change = self.list.pending.take().unwrap();
            if self.overlay == "Inbox" && self.list.target.as_ref() == Some(&change.item) {
                self.list.target = change.next.filter(|i| self.inbox_rows().contains(&i));
            }
            self.info = if change.item["muted"] == true {
                tr("Reminder restored")
            } else if Self::needs(&change.item) {
                tr("Reminder ignored")
            } else {
                tr("Marked read")
            }
            .into();
        }
    }
    pub(super) fn open_notice(&mut self, item: &Value) {
        if let (Some(subject), Some(key)) = (item["subject"].as_str(), item["id"].as_str()) {
            self.open(subject.to_owned());
            if subject == "main"
                && let Some(i) = items(&self.data["entries"])
                    .iter()
                    .position(|e| e["subject"] == subject && e["id"] == key)
                && let Some(turn) = crate::transcript::timeline::selected(
                    &self.data,
                    crate::transcript::Message::Entry(i),
                )
                && let Some(id) = crate::transcript::timeline::key(&self.data, turn)
                && self.console_folds.remove(&id)
            {
                self.draft_mut().reader.get_mut().layout = None;
            }
            *self.draft_mut().seek.get_mut() = Some(key.to_owned());
            self.reading.visit = Some(Visit {
                subject: subject.to_owned(),
                id: key.to_owned(),
                ..Default::default()
            });
            if item["questionId"].is_string()
                && (subject == "main"
                    || item["replyOptions"] == true
                    || item["source"]
                        .as_str()
                        .is_some_and(|s| s.starts_with("direction:"))
                    || item["form"].is_object()
                    || item["kind"] == "confirmation")
            {
                self.overlay = "Question".into();
                self.prompt = Some(Prompt {
                    item: item.clone(),
                    ..Default::default()
                });
            }
        }
    }
    pub(crate) fn begin_frame(&self) {
        self.reading.frame.borrow_mut().clear();
        if let Some(visit) = &self.reading.visit {
            visit.shown.set(false);
        }
    }
    // Only a plain reply or report, never a decision.
    fn visit_open(&self, visit: &Visit) -> bool {
        visit.subject == self.current()
            && (self.inbox().iter().any(|i| {
                i["id"] == *visit.id
                    && matches!(i["kind"].as_str(), Some("unread" | "review"))
                    && !Self::needs(i)
            }) || self
                .active(&visit.subject)
                .and_then(crate::transcript::quiet_review)
                .is_some_and(|notice| notice["id"] == *visit.id))
    }
    /// A draw numbered `frame` reached the terminal. Draws that only move
    /// the working sign keep the number of the draw before them.
    pub fn drawn(&mut self, frame: u64) {
        let Some(visit) = &self.reading.visit else {
            return;
        };
        if !self.visit_open(visit) {
            self.reading.visit = None;
        } else if let Some(visit) = &mut self.reading.visit
            && visit.shown.get()
            && visit.frames.back() != Some(&frame)
        {
            // A check is at most one interval old.
            if visit.frames.len() == 32 {
                visit.frames.pop_front();
            }
            visit.frames.push_back(frame);
        }
    }
    /// What a pane check of frame `seq` found while `frame` is the newest.
    /// Coverage needs the newest frame. A visit needs one that showed it, and
    /// a hidden pane only postpones it.
    pub fn pane_seen(&mut self, now: Instant, seq: u64, frame: u64, visible: bool) {
        if !visible {
            self.observe_frame(now, false);
            return;
        }
        if seq == frame {
            self.observe_frame(now, true);
        }
        if let Some(visit) = &self.reading.visit
            && self.online
            && !self.blurred
            && visit.frames.contains(&seq)
            && visit.after.is_none_or(|after| after <= now)
            && !self.read_sent.contains(&visit.id)
        {
            self.viewed.get_mut().push_back(visit.id.clone());
        }
    }
    fn read_target(&self, message: Message) -> Option<(&str, &str)> {
        if let Message::Preview(index) = message {
            let run = items(&self.data["runs"]).get(index)?;
            let id = unread_reply(run)?;
            let subject = self.current();
            return (!self.read_sent.contains(id)
                && (subject == "main" || run["subject"] == subject))
                .then_some((id, subject));
        }
        let Message::Entry(index) = message else {
            return None;
        };
        let entries = items(&self.data["entries"]);
        let e = entries.get(index)?;
        let (id, run, subject) = (
            e["id"].as_str()?,
            e["run"].as_str()?,
            e["subject"].as_str()?,
        );
        if self.read_sent.contains(id) || e["pendingAnswer"] == true || !e["text"].is_string() {
            return None;
        }
        // A background return has no notice. Remember that it was read in
        // case it turns out to be the final report.
        if items(&self.data["runs"])
            .iter()
            .any(|r| r["id"] == run && r["subject"] == subject && unread_reply(r) == Some(id))
        {
            return Some((id, subject));
        }
        let item = self.inbox().iter().find(|n| {
            n["id"] == id && n["kind"] == "unread" && !Self::needs(n) && n["muted"] != true
        })?;
        let valid = if item["subject"] == "main" {
            subject == "main"
                && item["source"] == run
                && items(&self.data["exchanges"]).iter().any(|x| {
                    x["id"] == run
                        && x["status"] == "done"
                        && matches!(x["kind"].as_str(), Some("direct" | "managed" | "clarify"))
                        && x["answer"] == e["text"]
                })
        } else {
            // Project replies and their console mirrors share a durable ID.
            // A run may emit several results, each with its own address.
            (item["source"] == run || item["source"] == id)
                && (item["subject"] == subject
                    || subject == "main"
                        && entries.iter().any(|original| {
                            original["id"] == id
                                && original["subject"] == item["subject"]
                                && original["run"] == run
                                && original["text"] == e["text"]
                        }))
        };
        valid.then_some((id, subject))
    }
    pub(crate) fn visible_reply(
        &self,
        (message, first, end, total): (Message, usize, usize, usize),
        width: u16,
    ) {
        if let (Message::Entry(index), Some(visit)) = (message, &self.reading.visit)
            && let Some(e) = items(&self.data["entries"]).get(index)
            && e["id"] == *visit.id
            && e["subject"] == *visit.subject
        {
            visit.shown.set(true);
        }
        if let Some((id, subject)) = self.read_target(message)
            && (first == 0 || self.reading.progress.contains_key(id))
        {
            self.reading.frame.borrow_mut().push(Exposure {
                id: id.to_owned(),
                subject: subject.to_owned(),
                width,
                first,
                end,
                total,
            });
        }
    }
    pub fn has_reads(&self) -> bool {
        !self.viewed.borrow().is_empty()
            || !self.reading.frame.borrow().is_empty()
            || self
                .reading
                .visit
                .as_ref()
                .is_some_and(|v| !v.frames.is_empty() && !self.read_sent.contains(&v.id))
    }
    // A clipped tail alone is insufficient. Follow contiguous foreground
    // coverage from the heading, then require a stable view of the end.
    pub fn observe_frame(&mut self, now: Instant, visible: bool) {
        let progress = &mut self.reading.progress;
        if !visible || !self.online || self.blurred {
            progress.clear();
            self.viewed.get_mut().clear();
            return;
        }
        let frame = self.reading.frame.get_mut();
        progress.retain(|key, _| frame.iter().any(|e| &e.id == key));
        for e in frame.iter() {
            if self.read_sent.contains(&e.id) {
                continue;
            }
            let prior = progress.remove(&e.id).filter(|(old, _)| {
                old.subject == e.subject
                    && old.width == e.width
                    && old.total == e.total
                    && old.end >= e.first
            });
            if prior.is_none() && e.first != 0 {
                continue;
            }
            let since = prior
                .filter(|(old, _)| old == e)
                .map_or(now, |(_, when)| when);
            if e.end == e.total
                && now.saturating_duration_since(since) >= Duration::from_millis(300)
            {
                self.viewed.get_mut().push_back(e.id.clone());
            } else {
                progress.insert(e.id.clone(), (e.clone(), since));
            }
        }
        frame.retain(|e| !self.read_sent.contains(&e.id));
    }
    // Drain only after Terminal::draw succeeds. A failed or superseded frame
    // cannot enqueue a write, and a retry uses the identical command.
    pub fn take_read(&mut self) -> Option<(String, Value)> {
        if !self.online || self.blurred {
            self.viewed.get_mut().clear();
            return None;
        }
        Self::read_command(self.viewed.get_mut(), &mut self.read_sent)
    }
    fn read_command(
        queue: &mut std::collections::VecDeque<String>,
        sent: &mut std::collections::HashSet<String>,
    ) -> Option<(String, Value)> {
        while let Some(id) = queue.pop_front() {
            if sent.insert(id.clone()) {
                return Some((
                    format!("inbox/{id}/read"),
                    json!({"requestId":format!("read-{id}")}),
                ));
            }
        }
        None
    }
    /// A refusal is the daemon's answer. Any other failure is sent again
    /// while the visit lasts, a few times at most.
    pub fn read_failed(&mut self, path: &str, refused: bool, now: Instant) {
        let Some(id) = path.split('/').nth(1) else {
            return;
        };
        self.read_sent.remove(id);
        if let Some(visit) = &mut self.reading.visit
            && visit.id == id
        {
            if refused || visit.failures >= RETRIES {
                self.reading.visit = None;
            } else {
                visit.failures += 1;
                visit.after = Some(now + Duration::from_secs(1 << (visit.failures - 1)));
            }
        }
    }
    pub fn disconnected(&mut self) {
        self.disarm_stop();
        self.online = false;
        self.snapshot_floor = 0;
        self.activity_seq.clear();
        self.reading = Reading {
            visit: self.reading.visit.take(),
            ..Default::default()
        };
        self.list.batch.clear();
        self.read_sent.clear();
        self.viewed.get_mut().clear();
    }
}

#[derive(Default)]
pub(crate) struct Prompt {
    pub item: Value,
    pub selected: usize,
    pub chosen: bool,
    pub discussion: Option<&'static str>,
    pub page: std::cell::Cell<usize>,
    pub checked: Vec<usize>,
    pub scroll: usize,
    pub end: std::cell::Cell<usize>,
    pub seen: std::cell::Cell<bool>,
    pub error: String,
    retry: Option<Value>,
}

impl Prompt {
    pub fn choices(&self) -> &[Value] {
        items(&self.item["form"]["choices"])
    }
    pub fn can_type(&self) -> bool {
        self.item["kind"] == "question"
            && (self.choices().is_empty() || self.item["form"]["custom"] == true)
    }
    // A subject item answered beside its run, such as a request from a job
    // inspection, rather than a waiting run's own question.
    pub fn inbox_answer(&self) -> bool {
        self.item["subject"] != "main"
            && self.item["source"].as_str().is_some_and(|source| {
                source.starts_with("inspection:")
                    || source.starts_with("direction:")
                    || source.starts_with("architect-wait:")
            })
    }
    pub fn multiple(&self) -> bool {
        self.item["form"]["multiple"] == true
    }
    pub fn current(&self, app: &App) -> bool {
        // Another terminal may mute the reminder during review. Its
        // presentation can change without invalidating the answer address.
        app.inbox().iter().any(|row| {
            if row["id"] != self.item["id"] {
                return false;
            }
            if row == &self.item {
                return true;
            }
            let mut original = self.item.clone();
            let mut current = row.clone();
            if let (Some(a), Some(b)) = (original.as_object_mut(), current.as_object_mut()) {
                a.remove("muted");
                b.remove("muted");
                a == b
            } else {
                false
            }
        })
    }
    pub(crate) fn request(&mut self, key: KeyCode) -> Option<(String, Value)> {
        let mut body = json!({"questionId":self.item["questionId"]});
        match key {
            Char('N') if self.item["subject"] == "main" || self.inbox_answer() => {
                body["decision"] = json!("decline")
            }
            Char('Y') if self.item["kind"] == "confirmation" => {
                if !self.seen.get() {
                    self.error = tr("Review the full prompt first").into();
                    return None;
                }
                body["decision"] = json!("approve");
                if let Some(mode) = self.discussion {
                    body["mode"] = json!(mode);
                }
            }
            Enter if !self.choices().is_empty() => {
                if !self.seen.get() {
                    self.error = tr("Review the full prompt first · PgDn").into();
                    return None;
                }
                if self.multiple() {
                    if self.checked.is_empty() {
                        self.error = tr("Select at least one option with Space").into();
                        return None;
                    }
                    body["choices"] = json!(self.checked);
                } else {
                    if !self.chosen {
                        self.error = tr("Choose with j/k or Space before sending").into();
                        return None;
                    }
                    body["choices"] = json!([self.selected]);
                }
            }
            _ => return None,
        }
        if let Some(old) = &self.retry {
            body["requestId"] = old["requestId"].clone();
        }
        if self.retry.as_ref() != Some(&body) {
            body["requestId"] = json!(uuid::Uuid::new_v4().to_string());
            self.retry = Some(body.clone());
        }
        Some((format!("inbox/{}/answer", self.item["id"].as_str()?), body))
    }
}

impl App {
    pub(super) fn question_here(&self) -> Option<Value> {
        use crate::transcript::Message;
        let (Message::Entry(i) | Message::Excerpt(i)) = self.draft().reader.borrow().message()?
        else {
            return None;
        };
        let key = self.data["entries"][i]["id"].as_str()?;
        self.inbox()
            .iter()
            .find(|row| row["id"] == key && row["questionId"].is_string())
            .cloned()
    }
    pub(super) fn prompt_key(&mut self, key: KeyCode) {
        let mut prompt = self.prompt.take().unwrap();
        if matches!(key, Esc | Char('q')) {
            self.overlay.clear();
            return;
        }
        if !prompt.current(self) {
            self.overlay.clear();
            self.info = tr("Question changed. Open Inbox again.").into();
            return;
        }
        prompt.error.clear();
        let discussion = match key {
            Char('?') => Some("clarify"),
            Char('+') => Some("supplement"),
            _ => None,
        }
        .filter(|_| prompt.item["replyOptions"] == true);
        let has_choices = !prompt.choices().is_empty();
        if has_choices && matches!(key, Up | Down | Char('j' | 'k' | ' ')) {
            prompt.chosen = true;
        }
        match key {
            PageUp => prompt.scroll = prompt.scroll.saturating_sub(prompt.page.get().max(1)),
            PageDown => {
                prompt.scroll = (prompt.scroll + prompt.page.get().max(1)).min(prompt.end.get())
            }
            Up | Char('k') if has_choices => prompt.selected = prompt.selected.saturating_sub(1),
            Down | Char('j') if has_choices => {
                prompt.selected = (prompt.selected + 1).min(prompt.choices().len() - 1)
            }
            Up | Char('k') => prompt.scroll = prompt.scroll.saturating_sub(1),
            Down | Char('j') => prompt.scroll = (prompt.scroll + 1).min(prompt.end.get()),
            Char(' ') if prompt.multiple() => {
                let n = prompt.selected;
                if prompt.checked.contains(&n) {
                    prompt.checked.retain(|i| *i != n);
                } else {
                    prompt.checked.push(n);
                }
            }
            _ if discussion.is_some() && prompt.item["kind"] == "confirmation" => {
                prompt.discussion = if prompt.discussion == discussion {
                    None
                } else {
                    discussion
                };
            }
            _ if (key == Char('i') || discussion.is_some()) && prompt.can_type() => {
                let item = &prompt.item;
                let mut recipient =
                    if discussion.is_some() || self.current() == "main" || prompt.inbox_answer() {
                        (
                            format!("inbox/{}/answer", item["id"].as_str().unwrap()),
                            json!({"questionId":item["questionId"]}),
                        )
                    } else {
                        self.recipient()
                    };
                if let Some(mode) = discussion {
                    recipient.1["mode"] = json!(mode);
                }
                if self
                    .draft()
                    .recipient
                    .as_ref()
                    .is_some_and(|old| *old != recipient)
                {
                    prompt.error = tr("Finish or clear the existing draft first").into();
                } else {
                    self.overlay.clear();
                    self.draft_mut().address(recipient);
                    self.insert();
                    return;
                }
            }
            _ => {
                if let Some((path, body)) = prompt.request(key) {
                    let result = if self.online {
                        crate::daemon::call(&path, Some(body))
                    } else {
                        Err(tr("Offline. Try again after reconnecting.").into())
                    };
                    match result {
                        Ok(_) => {
                            self.overlay.clear();
                            self.info = tr("Response accepted").into();
                            return;
                        }
                        Err(e) => prompt.error = e,
                    }
                }
            }
        }
        self.prompt = Some(prompt);
    }
}
