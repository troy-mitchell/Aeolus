// One row per user request, independent of the transport event backlog.
use serde_json::Value;
pub struct Row<'a> {
    pub subject: &'a str,
    pub run: &'a Value,
    pub id: &'a str,
}
impl<'a> Row<'a> {
    // Rendering and the on-demand history request must refer to the same child.
    pub fn child(&self, data: &'a Value) -> Option<&'a Value> {
        crate::shell::items(&data["runs"])
            .iter()
            .rev()
            .find(|child| {
                child["parent"] == self.id
                    && child["subject"] == self.subject
                    && (self.run["status"] != "delegated" || child["id"] == self.run["child"])
            })
    }
    /// Every executor job of the run.
    pub fn children(&self, data: &'a Value) -> impl Iterator<Item = &'a Value> {
        let (subject, id) = (self.subject, self.id);
        crate::shell::items(&data["runs"])
            .iter()
            .filter(move |child| child["parent"] == id && child["subject"] == subject)
    }
    /// The run whose state the row shows. Keep the parent row stable while
    /// its current child owns execution.
    pub fn visible(&self, data: &'a Value) -> &'a Value {
        self.child(data)
            .filter(|_| self.run["status"] == "delegated" && self.run["group"].is_null())
            .unwrap_or(self.run)
    }
    /// The message that the run works on.
    pub fn request(&self, data: &'a Value) -> &'a str {
        let command = crate::transcript::command_id(self.run);
        crate::shell::items(&data["inputs"])
            .iter()
            .find(|i| i["id"] == command && i["run"] == self.id && i["subject"] == self.subject)
            .and_then(|i| i["text"].as_str())
            .or_else(|| self.run["text"].as_str())
            .unwrap_or_default()
    }
}
pub fn rows<'a>(data: &'a Value, id: &str) -> Vec<Row<'a>> {
    let mut rows: Vec<_> = data["runs"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .rev()
        .filter_map(|run| {
            let subject = run["subject"].as_str()?;
            let key = run["id"].as_str()?;
            (run["parent"].is_null() && (id == "main" || id == subject)).then_some(Row {
                subject,
                run,
                id: key,
            })
        })
        .collect();
    rows.sort_by_key(|row| {
        std::cmp::Reverse(
            row.run["ended"]
                .as_u64()
                .or(row.run["started"].as_u64())
                .unwrap_or(u64::MAX),
        )
    });
    rows
}
pub fn selection(rows: &[Row<'_>], target: Option<&str>) -> usize {
    rows.iter().position(|r| Some(r.id) == target).unwrap_or(0)
}
