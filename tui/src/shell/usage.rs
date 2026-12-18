use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum UsageTarget {
    Architect(String, Option<String>),
    Account(String),
    Platforms,
}

impl UsageTarget {
    pub(crate) fn path(&self) -> Option<String> {
        let (key, id) = match self {
            Self::Architect(id, _) => ("architect", id),
            Self::Account(id) => ("account", id),
            Self::Platforms => return Some("quota?platforms=1".into()),
        };
        // Never interpolate arbitrary daemon text into the HTTP request.
        (!id.is_empty()
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')))
        .then(|| format!("quota?{key}={id}"))
    }
}

impl App {
    // Rendering, movement and refresh must agree on the same identity, even
    // when the daemon reorders groups or an account disappears.
    pub(crate) fn usage_cards(&self) -> Vec<(UsageTarget, &Value)> {
        let Some(data) = self.quota.as_ref().and_then(Value::as_object) else {
            return Vec::new();
        };
        let order = items(&self.data["architects"]);
        let mut cards = Vec::new();
        let mut entries: Vec<_> = data
            .iter()
            .filter(|(id, _)| !matches!(id.as_str(), "executorAccounts" | "executorPlatforms"))
            .collect();
        entries.sort_by_key(|(id, _)| {
            order
                .iter()
                .position(|v| v == id.as_str())
                .unwrap_or(usize::MAX)
        });
        for (id, value) in entries {
            let groups = items(&value["groups"]);
            if groups.is_empty() {
                cards.push((UsageTarget::Architect(id.clone(), None), value));
            } else {
                for g in groups {
                    let group = g["id"]
                        .as_str()
                        .or_else(|| g["name"].as_str())
                        .unwrap_or_default();
                    cards.push((
                        UsageTarget::Architect(id.clone(), Some(group.to_owned())),
                        g,
                    ));
                }
            }
        }
        if let Some(accounts) = data.get("executorAccounts") {
            for account in items(accounts) {
                cards.push((
                    UsageTarget::Account(account["id"].as_str().unwrap_or_default().to_owned()),
                    account,
                ));
            }
        }
        if let Some(platforms) = data
            .get("executorPlatforms")
            .filter(|v| !items(v).is_empty())
        {
            cards.push((UsageTarget::Platforms, platforms));
        }
        cards
    }
    pub(crate) fn usage_index(&self, cards: &[(UsageTarget, &Value)]) -> usize {
        cards
            .iter()
            .position(|(id, _)| Some(id) == self.quota_choice.as_ref())
            .unwrap_or(0)
    }

    pub(super) fn usage_key(&mut self, code: KeyCode) {
        let cards = self.usage_cards();
        let current = self.usage_index(&cards);
        let last = cards.len().saturating_sub(1);
        let step = self.quota_page.get().max(1);
        let offset = self.quota_inside.get();
        let limit = self.quota_limit.get();
        let next = match code {
            Char('r') | Char('R') => {
                if !self.online || self.quota_busy() {
                    return;
                }
                let mut paths = std::collections::VecDeque::new();
                if code == Char('R') {
                    let mut seen = std::collections::HashSet::new();
                    for path in cards.iter().filter_map(|(id, _)| id.path()) {
                        if seen.insert(path.clone()) {
                            paths.push_back(path);
                        }
                    }
                    if cards.is_empty() {
                        paths.push_back("quota".into());
                    }
                } else if let Some(path) = cards.get(current).and_then(|(id, _)| id.path()) {
                    paths.push_back(path);
                }
                self.quota_queue = paths;
                return;
            }
            PageDown if offset < limit => {
                self.quota_inside.set((offset + step).min(limit));
                return;
            }
            PageUp if offset > 0 => {
                self.quota_inside.set(offset.saturating_sub(step));
                return;
            }
            Char('j') | Down | PageDown => (current + 1).min(last),
            Char('k') | Up | PageUp => current.saturating_sub(1),
            Home | Char('g') => 0,
            End | Char('G') => last,
            _ => {
                self.overlay.clear();
                return;
            }
        };
        let choice = cards.get(next).map(|(id, _)| id.clone());
        if current != next || matches!(code, Home | End | Char('g' | 'G')) {
            self.quota_inside.set(
                if matches!(code, End | Char('G'))
                    || next < current && !matches!(code, Home | Char('g'))
                {
                    usize::MAX
                } else {
                    0
                },
            );
            self.quota_limit.set(0);
        }
        self.quota_choice = choice;
    }

    // Keep the automatic snapshot separate from bounded manual requests.
    pub fn poll_quota(&mut self, now: Instant) -> bool {
        if !self.quota_enabled() {
            self.quota = None;
            self.quota_checked = None;
            self.quota_error = None;
            self.quota_queue.clear();
            self.quota_failed.clear();
            self.quota_choice = None;
            if self.overlay == "Architect quota" {
                self.overlay.clear();
            }
            return false;
        }
        if !self.online || self.quota_pending.len() >= 4 {
            return false;
        }
        if let Some(path) = self.quota_queue.pop_front() {
            self.quota_pending.push(path);
            return true;
        }
        if self.quota_busy() {
            return false;
        }
        let seconds = if self.quota_error.is_some() || !self.quota_failed.is_empty() {
            5
        } else if self.quota.as_ref().is_some_and(|q| {
            items(&q["executorAccounts"])
                .iter()
                .any(|a| a["checking"] == true)
        }) {
            1
        } else if self.overlay == "Architect quota" {
            15
        } else {
            60
        };
        if self
            .quota_checked
            .is_some_and(|at| now.duration_since(at) < Duration::from_secs(seconds))
        {
            return false;
        }
        self.quota_pending.push("quota?poll=1".into());
        true
    }

    pub fn quota_path(&self) -> &str {
        self.quota_pending
            .last()
            .map(String::as_str)
            .unwrap_or("quota?poll=1")
    }

    pub(crate) fn quota_busy(&self) -> bool {
        !self.quota_pending.is_empty() || !self.quota_queue.is_empty()
    }

    #[cfg(test)]
    pub(crate) fn receive_quota(&mut self, result: Result<Value, String>, now: Instant) {
        let path = self.quota_path().to_owned();
        self.receive_quota_for(&path, result, now);
    }

    pub fn receive_quota_for(&mut self, path: &str, result: Result<Value, String>, now: Instant) {
        self.quota_pending.retain(|p| p != path);
        if !self.quota_enabled() {
            return;
        }
        let full = matches!(path, "quota" | "quota?poll=1");
        if !self.quota_busy() {
            self.quota_checked = Some(now);
        }
        match result {
            Ok(data) => {
                if full {
                    self.quota = Some(data);
                    self.quota_failed.clear();
                    self.quota_error = None;
                } else if let Some(current) = self.quota.as_mut() {
                    // Each response includes siblings captured at different times.
                    // Apply only the requested source, even when replies race.
                    merge_source(current, data, path);
                    self.quota_failed.remove(path);
                }
                let cards = self.usage_cards();
                let choice = cards
                    .get(self.usage_index(&cards))
                    .map(|(id, _)| id.clone());
                if self.quota_choice != choice {
                    self.quota_choice = choice;
                    self.quota_inside.set(0);
                    self.quota_scroll.set(0);
                }
            }
            Err(e) if full => {
                self.quota_failed = self
                    .usage_cards()
                    .iter()
                    .filter_map(|(target, _)| target.path())
                    .collect();
                self.quota_error = self.quota_failed.is_empty().then_some(e);
            }
            Err(_) => {
                self.quota_failed.insert(path.to_owned());
            }
        }
    }
}

fn merge_source(current: &mut Value, mut data: Value, path: &str) {
    if let Some(id) = path.strip_prefix("quota?account=") {
        if let Some(accounts) = current["executorAccounts"].as_array_mut()
            && let Some(i) = accounts.iter().position(|a| a["id"] == id)
            && let Some(updated) = data["executorAccounts"].as_array_mut()
        {
            if let Some(account) = updated.iter_mut().find(|a| a["id"] == id) {
                accounts[i] = account.take();
            } else {
                accounts.remove(i);
            }
        }
    } else if let Some(key) = path
        .strip_prefix("quota?architect=")
        .or_else(|| (path == "quota?platforms=1").then_some("executorPlatforms"))
        && let Some(value) = data.get_mut(key)
    {
        current[key] = value.take();
    }
}
