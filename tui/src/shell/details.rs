use super::{App, Draft, items};
use crate::transcript::{Message, timeline};
use serde_json::Value;

// Sending and streaming snapshots use different connections. The reader
// may be focused again before the acknowledged message becomes visible.
pub(super) struct PendingMessage {
    collection: &'static str,
    id: String,
    expand: bool,
    pub(super) held: bool,
}

impl PendingMessage {
    pub(super) fn new(receipt: &Value, subject: &str, data: &Value) -> Option<Self> {
        let (collection, key) = if subject == "main" {
            ("exchanges", "exchangeId")
        } else if receipt["subjectId"] != subject {
            return None;
        } else if receipt["inputId"].is_string() {
            ("inputs", "inputId")
        } else {
            ("runs", "runId")
        };
        let pending = Self {
            collection,
            id: receipt[key].as_str()?.to_owned(),
            expand: false,
            held: collection == "inputs" && receipt["delivery"] == "held",
        };
        pending.row(data, subject).is_none().then_some(pending)
    }

    fn row<'a>(&self, data: &'a Value, subject: &str) -> Option<&'a Value> {
        items(&data[self.collection]).iter().find(|r| {
            r["id"] == self.id && (self.collection == "exchanges" || r["subject"] == subject)
        })
    }
}

fn actionable(input: &Value) -> bool {
    !matches!(input["status"].as_str(), Some("held" | "rejected"))
}

impl Draft {
    pub fn details_open(&self) -> bool {
        self.expanded.is_some()
    }

    pub(super) fn observe_message(&mut self, data: &Value) {
        let Some(pending) = &self.pending_message else {
            return;
        };
        let Some(row) = pending.row(data, &self.id) else {
            return;
        };
        if self.reader.get_mut().following() {
            self.reader = Default::default();
            if pending.expand && actionable(row) {
                let key = if pending.collection == "runs" {
                    "id"
                } else {
                    "run"
                };
                self.expanded = row[key].as_str().map(str::to_owned);
                self.reveal_details.set(self.details_open());
            }
        }
        self.pending_message = None;
    }

    pub(crate) fn expanded_index(&self, data: &Value) -> Option<usize> {
        let id = self.expanded.as_deref()?;
        items(&data["runs"])
            .iter()
            .position(|r| r["subject"] == self.id && r["id"] == id)
    }
}

impl App {
    pub(super) fn toggle_turn(&mut self) {
        let reader = self.draft().reader.borrow();
        if reader.selecting() {
            return;
        }
        let Some(message) = reader.message() else {
            return;
        };
        drop(reader);
        let Some(turn) = timeline::selected(&self.data, message) else {
            return;
        };
        let Some(key) = timeline::key(&self.data, turn) else {
            return;
        };
        let focus = match message {
            Message::Card(_) | Message::Preview(_) => turn["exchange"]
                .as_u64()
                .map(|i| Message::Prompt(i as usize))
                .or_else(|| turn["target"].as_u64().map(|i| Message::Entry(i as usize)))
                .unwrap_or(message),
            _ => message,
        };
        if !self.console_folds.remove(&key) {
            self.console_folds.insert(key);
        }
        let reader = self.draft_mut().reader.get_mut();
        if !reader.locate(focus)
            && let Message::Entry(i) = focus
        {
            reader.locate(Message::Excerpt(i));
        }
        reader.layout = None;
    }

    // Console entries can be exchange acknowledgements or project mirrors.
    // Resolve their recorded identity, never the title or most recent project.
    fn linked_message(&self) -> Option<(&str, Option<&str>)> {
        let exchanges = items(&self.data["exchanges"]);
        let runs = items(&self.data["runs"]);
        let entries = items(&self.data["entries"]);
        let input = |x: &Value| {
            let subject = x["subject"].as_str()?;
            let run = x["run"].as_str()?;
            entries.iter().find(|e| {
                e["subject"] == subject
                    && e["run"] == run
                    && e["role"] == "You"
                    && e["inputId"] == x["inputId"]
            })?["id"]
                .as_str()
        };
        let message = self.draft().reader.borrow().message();
        let target = || timeline::target(&self.data, timeline::selected(&self.data, message?)?);
        let x = match message {
            Some(Message::Card(i) | Message::Preview(i)) => {
                let subject = runs.get(i)?["subject"].as_str()?;
                let item = target().filter(|e| e["subject"] == subject);
                return Some((subject, item.and_then(|e| e["id"].as_str())));
            }
            Some(Message::Entry(i) | Message::Excerpt(i)) => {
                let e = entries.get(i)?;
                if e["subject"] != "main" {
                    return Some((e["subject"].as_str()?, e["id"].as_str()));
                }
                let key = e["run"].as_str()?;
                if let Some(run) = runs.iter().find(|r| r["id"] == key) {
                    let subject = run["subject"].as_str()?;
                    let original = entries.iter().find(|other| {
                        other["subject"] == subject && other["run"] == key && other["id"] == e["id"]
                    });
                    return Some((subject, original.and_then(|v| v["id"].as_str())));
                }
                exchanges.iter().find(|x| x["id"] == key)?
            }
            Some(Message::Prompt(i)) => exchanges.get(i)?,
            None => exchanges.iter().rev().find(|x| x["subject"].is_string())?,
            _ => return None,
        };
        let entry = target()
            .filter(|e| e["subject"] == x["subject"])
            .and_then(|e| e["id"].as_str());
        Some((x["subject"].as_str()?, entry.or_else(|| input(x))))
    }

    pub(super) fn open_linked_message(&mut self) {
        if self.draft().pending_message.is_some() && self.draft().reader.borrow().following() {
            return;
        }
        let Some((subject, entry)) = self.linked_message() else {
            return;
        };
        let entry = entry.map(str::to_owned);
        self.open(subject.to_owned());
        *self.draft_mut().seek.get_mut() = entry.map(|key| (key, false));
    }

    // Entries use global indices. A receipt without a transcript entry uses
    // the same subject-local ordering as the project reader.
    fn detail_target(&self) -> Option<&str> {
        let subject = self.current();
        let runs = items(&self.data["runs"]);
        let local = || runs.iter().filter(|r| r["subject"] == subject);
        let inputs = || {
            items(&self.data["inputs"])
                .iter()
                .filter(|i| i["subject"] == subject)
        };
        let message = self.draft().reader.borrow().message();
        let id = match message {
            Some(Message::Run(i) | Message::Card(i) | Message::Preview(i)) => {
                runs.get(i)?["id"].as_str()?
            }
            Some(Message::Entry(i)) => {
                let entry = items(&self.data["entries"]).get(i)?;
                if entry["subject"] != subject {
                    return None;
                }
                let input = entry["inputId"]
                    .as_str()
                    .and_then(|id| inputs().find(|row| row["id"] == id));
                if input.is_some_and(|row| !actionable(row)) {
                    return None;
                }
                if let Some(id) = entry["run"].as_str().or_else(|| input?["run"].as_str()) {
                    id
                } else {
                    // Old unlinked messages are unambiguous only with one turn.
                    let mut parents = local().filter(|r| r["parent"].is_null());
                    let only = parents.next()?;
                    if parents.next().is_some() {
                        return None;
                    }
                    only["id"].as_str()?
                }
            }
            Some(Message::Input(i)) => {
                inputs().nth(i).filter(|row| actionable(row))?["run"].as_str()?
            }
            Some(Message::Summary) | None => {
                local().rev().find(|r| r["parent"].is_null())?["id"].as_str()?
            }
            _ => return None,
        };
        local().find(|r| r["id"] == id)?["id"].as_str()
    }

    pub(super) fn toggle_details(&mut self) {
        let draft = self.draft_mut();
        if let Some(pending) = &mut draft.pending_message
            && draft.reader.get_mut().following()
        {
            pending.expand = !pending.expand;
            return;
        }
        let Some(target) = self.detail_target().map(str::to_owned) else {
            return;
        };
        let draft = self.draft_mut();
        let expand = draft.expanded.as_ref() != Some(&target);
        draft.expanded = expand.then_some(target);
        draft.reveal_details.set(expand);
    }
}

#[test]
fn held_receipt_blocks_an_empty_draft_stop_until_the_snapshot_catches_up() {
    use serde_json::json;
    let mut a = App {
        online: true,
        ..App::default()
    };
    a.open("s".into());
    let mut data = json!({
        "subjects":[{"id":"s"}],
        "features":{"send":["queue"]},
        "runs":[{"id":"r","subject":"s","status":"running","attempt":"a",
            "inputClosed":true,"canEndAndSend":true}]
    });
    a.update_snapshot(data.clone());
    assert!(a.ctrl_x_stops());
    let receipt = json!({"subjectId":"s","inputId":"next","delivery":"held"});
    a.draft_mut().pending_message = PendingMessage::new(&receipt, "s", &data);
    a.update_snapshot(data.clone());
    assert!(!a.ctrl_x_stops());
    assert!(!a.can_release());
    data["inputs"] = json!([{"id":"next","run":"r","subject":"s","status":"held"}]);
    data["entries"] = json!([{"inputId":"next","run":"r","subject":"s","text":"Correction"}]);
    a.update_snapshot(data);
    assert!(a.can_release());
}

#[test]
fn enter_before_a_receipt_arrives_never_expands_the_previous_run() {
    use serde_json::json;
    let mut a = App::default();
    a.open("s".into());
    let old = json!({
        "subjects":[{"id":"s"}],
        "runs":[{"id":"old","subject":"s","status":"completed"}],
    });
    a.update_snapshot(old.clone());
    let pending = PendingMessage::new(&json!({"runId":"new","subjectId":"s"}), "s", &old);
    a.draft_mut().pending_message = pending;
    a.toggle_details();
    a.update_snapshot(old.clone());
    assert!(!a.draft().details_open());
    let mut new = old.clone();
    new["runs"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"new","subject":"s","status":"running"}));
    a.update_snapshot(new.clone());
    assert_eq!(a.draft().expanded_index(&a.data), Some(1));
    a.toggle_details();
    assert!(!a.draft().details_open());

    let held = json!({"subjectId":"s","inputId":"held","runId":"new"});
    a.draft_mut().pending_message = PendingMessage::new(&held, "s", &new);
    a.toggle_details();
    new["inputs"] = json!([{"id":"held","subject":"s","run":"new","status":"held"}]);
    a.update_snapshot(new);
    assert!(!a.draft().details_open());
}
