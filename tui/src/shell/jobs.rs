use super::{App, Focus, SendMode, items};
use crate::{daemon, i18n::tr, transcript::Message};
use serde_json::{Value, json};

fn guard(job: &Value) -> Value {
    json!({"expectedParent":job["parent"],"expectedStatus":job["status"],
    "expectedAttempt":job["attempt"],"expectedRevision":job["member"]["revision"].as_u64().unwrap_or(0)})
}

impl App {
    fn job_feature(&self, name: &str) -> bool {
        items(&self.data["features"]["jobs"])
            .iter()
            .any(|f| f == name)
    }
    fn job_owner(&self, job: &Value) -> Option<&Value> {
        let key = job["id"].as_str()?;
        if !job["member"].is_object()
            || job["subject"] != self.current()
            || job["cancel"] == true
            || !job["member"]["review"].is_null()
        {
            return None;
        }
        items(&self.data["runs"]).iter().find(|p| {
            p["subject"] == self.current()
                && p["id"] == job["parent"]
                && p["parent"].is_null()
                && p["cancel"] != true
                && items(&p["group"]["jobs"]).iter().any(|id| id == key)
        })
    }
    pub(crate) fn selected_job(&self) -> Option<&Value> {
        if self.focus != Focus::Read || self.current() == "main" {
            return None;
        }
        let runs = items(&self.data["runs"]);
        let job = match self.draft().reader.borrow().message()? {
            Message::Card(i) | Message::Run(i) => runs.get(i)?,
            Message::Entry(i) => {
                let e = items(&self.data["entries"]).get(i)?;
                runs.iter().find(|r| r["id"] == e["run"])?
            }
            _ => return None,
        };
        self.job_owner(job)?;
        Some(job)
    }
    fn job_address(&self, job: &Value) -> Option<(String, Value)> {
        let parent = self.job_owner(job)?;
        let id = job["id"].as_str()?;
        if job["status"] == "queued" && job["canAmend"] == true && self.job_feature("amend") {
            return Some((format!("runs/{id}/amend"), guard(job)));
        }
        if job["status"] == "running"
            && job["canDirectJob"] == true
            && (parent["status"] == "delegated"
                || (parent["status"] == "running"
                    && parent["group"]["reviewing"].is_string()
                    && parent["group"]["reviewing"] == parent["child"]
                    && parent["child"] != id))
            && parent["attempt"].is_string()
            && job["attempt"].is_string()
            && self.job_feature("redirect")
            && items(&self.data["features"]["send"])
                .iter()
                .any(|f| f == "interrupt")
        {
            return Some((
                format!("subjects/{}/send", self.current()),
                json!({
                  "mode":"redirect","expectedRun":parent["id"],"expectedAttempt":parent["attempt"],
                  "expectedJob":id,"expectedJobAttempt":job["attempt"]
                }),
            ));
        }
        None
    }

    // A distinct local address prevents an old client from treating an
    // amendment as an ordinary project message. Rebuild and compare every
    // guard from the latest frame before constructing an actual request.
    pub(crate) fn job_target(&self) -> Option<&str> {
        self.draft().recipient.as_ref()?.0.strip_prefix("job/")
    }
    pub(super) fn job_recipient(&self, mode: Option<SendMode>) -> Option<(String, Value)> {
        let key = self.job_target()?;
        let job = items(&self.data["runs"]).iter().find(|r| r["id"] == key)?;
        let address = self.job_address(job)?;
        if address.1 != self.draft().recipient.as_ref()?.1 || !self.send_keys() {
            return None;
        }
        match (mode, address.1["mode"].as_str()) {
            (None, None) | (Some(SendMode::Interrupt), Some("redirect")) => Some(address),
            _ => None,
        }
    }
    pub(super) fn job_key(&mut self, cancel: bool) {
        let Some(job) = self.selected_job().filter(|_| self.online) else {
            self.info = tr("Select an active job card.").into();
            return;
        };
        let Some(id) = job["id"].as_str() else {
            return;
        };
        if cancel {
            if self.job_feature("cancel")
                && matches!(
                    job["status"].as_str(),
                    Some("running" | "queued" | "waiting_quota")
                )
            {
                let mut request = guard(job);
                request["requestId"] = json!(uuid::Uuid::new_v4().to_string());
                self.info = daemon::call(&format!("runs/{id}/cancel"), Some(request))
                    .map(|_| tr("Accepted").to_owned())
                    .unwrap_or_else(|e| e);
            }
            return;
        }
        if self.draft().recipient.is_some()
            || self.editor().lines().iter().any(|line| !line.is_empty())
        {
            self.info = tr("Finish or clear the current draft first.").into();
            return;
        }
        if let Some((_, body)) = self.job_address(job) {
            let key = format!("job/{id}");
            self.draft_mut().recipient = Some((key, body));
            self.insert();
        } else {
            self.info = tr("Job adjustment unavailable.").into();
        }
    }
}
