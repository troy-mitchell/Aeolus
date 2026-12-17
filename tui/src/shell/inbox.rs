use super::{App, items};
use ratatui::crossterm::event::KeyCode::{self, *};
use serde_json::{Value, json};

impl App {
    pub(crate) fn inbox(&self) -> &[Value] {
        items(&self.data["inbox"])
    }
    pub(crate) fn count(&self, id: &str) -> usize {
        self.inbox().iter().filter(|i| i["subject"] == id).count()
    }
    pub(crate) fn inbox_index(&self) -> Option<usize> {
        let id = self.inbox_target.as_deref()?;
        self.inbox().iter().position(|row| row["id"] == id)
    }
    pub(super) fn show_inbox(&mut self) {
        self.overlay = "Inbox".into();
        self.inbox_target = self
            .inbox()
            .first()
            .and_then(|v| v["id"].as_str())
            .map(String::from);
    }
    pub(super) fn inbox_key(&mut self, key: KeyCode) {
        let index = self.inbox_index();
        match key {
            Down | Char('j') | Up | Char('k') => {
                let n = if matches!(key, Up | Char('k')) {
                    index.unwrap_or_default().saturating_sub(1)
                } else {
                    index
                        .map(|i| (i + 1).min(self.inbox().len() - 1))
                        .unwrap_or_default()
                };
                self.inbox_target = self
                    .inbox()
                    .get(n)
                    .and_then(|v| v["id"].as_str())
                    .map(String::from);
            }
            Enter => {
                // A refresh can remove the selected item while Enter is in flight.
                // Never substitute whichever item moved into the same row.
                if let Some(i) = index {
                    let item = self.inbox()[i].clone();
                    self.overlay.clear();
                    self.open_notice(&item);
                } else {
                    self.show_inbox();
                }
            }
            Esc | Char('q') => self.overlay.clear(),
            _ => {}
        }
    }
    pub(super) fn open_notice(&mut self, item: &Value) {
        if let (Some(subject), Some(key)) = (item["subject"].as_str(), item["id"].as_str()) {
            self.open(subject.to_owned());
            *self.draft_mut().seek.get_mut() = Some(key.to_owned());
            if item["questionId"].is_string()
                && (subject == "main" || item["form"].is_object() || item["kind"] == "confirmation")
            {
                self.overlay = "Question".into();
                self.prompt = Some(Prompt {
                    item: item.clone(),
                    ..Default::default()
                });
            }
        }
    }
    pub fn take_read(&self) -> Option<(String, Value)> {
        let id = self.viewed.take()?;
        self.online.then(|| {
            (
                format!("inbox/{id}/read"),
                json!({"requestId":format!("read-{id}")}),
            )
        })
    }
}

#[derive(Default)]
pub(crate) struct Prompt {
    pub item: Value,
    pub selected: usize,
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
            && self.item["source"]
                .as_str()
                .is_some_and(|source| source.starts_with("inspection:"))
    }
    pub fn multiple(&self) -> bool {
        self.item["form"]["multiple"] == true
    }
    pub fn current(&self, app: &App) -> bool {
        app.inbox().contains(&self.item)
    }
    pub(crate) fn request(&mut self, key: KeyCode) -> Option<(String, Value)> {
        let mut body = json!({"questionId":self.item["questionId"]});
        match key {
            Char('N') if self.item["subject"] == "main" || self.inbox_answer() => {
                body["decision"] = json!("decline")
            }
            Char('Y') if self.item["kind"] == "confirmation" => {
                if !self.seen.get() {
                    self.error = "Review the full prompt first".into();
                    return None;
                }
                body["decision"] = json!("approve");
            }
            Enter if !self.choices().is_empty() => {
                if self.multiple() {
                    if self.checked.is_empty() {
                        self.error = "Select at least one option with Space".into();
                        return None;
                    }
                    body["choices"] = json!(self.checked);
                } else {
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
        let crate::transcript::Message::Entry(i) = self.draft().reader.borrow().message()? else {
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
            self.info = "Question changed. Open Inbox again.".into();
            return;
        }
        prompt.error.clear();
        let has_choices = !prompt.choices().is_empty();
        match key {
            Up | Char('k') if has_choices => prompt.selected = prompt.selected.saturating_sub(1),
            Down | Char('j') if has_choices => {
                prompt.selected = (prompt.selected + 1).min(prompt.choices().len() - 1)
            }
            PageUp | Up | Char('k') => prompt.scroll = prompt.scroll.saturating_sub(1),
            PageDown | Down | Char('j') => {
                prompt.scroll = (prompt.scroll + 1).min(prompt.end.get())
            }
            Char(' ') if prompt.multiple() => {
                let n = prompt.selected;
                if prompt.checked.contains(&n) {
                    prompt.checked.retain(|i| *i != n);
                } else {
                    prompt.checked.push(n);
                }
            }
            Char('i') if prompt.can_type() => {
                let item = &prompt.item;
                let recipient = if self.current() == "main" || prompt.inbox_answer() {
                    (
                        format!("inbox/{}/answer", item["id"].as_str().unwrap()),
                        json!({"questionId":item["questionId"]}),
                    )
                } else {
                    self.recipient()
                };
                if self
                    .draft()
                    .recipient
                    .as_ref()
                    .is_some_and(|old| *old != recipient)
                {
                    prompt.error = "Finish or clear the existing draft first".into();
                } else {
                    self.overlay.clear();
                    self.draft_mut().recipient = Some(recipient);
                    self.insert();
                    return;
                }
            }
            _ => {
                if let Some((path, body)) = prompt.request(key) {
                    let result = if self.online {
                        crate::daemon::call(&path, Some(body))
                    } else {
                        Err("Offline. Try again after reconnecting.".into())
                    };
                    match result {
                        Ok(_) => {
                            self.overlay.clear();
                            self.info = "Response accepted".into();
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
