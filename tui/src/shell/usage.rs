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
                let path = if code == Char('R') {
                    "quota".to_owned()
                } else if let Some(path) = cards.get(current).and_then(|(id, _)| id.path()) {
                    path
                } else {
                    return;
                };
                if self.quota_pending.as_deref() == Some("quota")
                    || self.quota_pending.as_ref() == Some(&path)
                    || self.quota_queue.iter().any(|p| p == "quota" || p == &path)
                {
                    return;
                }
                if path == "quota" {
                    self.quota_queue.clear();
                }
                self.quota_queue.push_back(path);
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
}
