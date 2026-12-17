// One row per user request, independent of the transport event backlog.
use serde_json::Value;
pub struct Row<'a> {
    pub subject: &'a str,
    pub run: &'a Value,
    pub id: &'a str,
}
impl Row<'_> {
    // Rendering and the on-demand history request must refer to the same child.
    pub fn child<'a>(&self, data: &'a Value) -> Option<&'a Value> {
        crate::shell::items(&data["runs"])
            .iter()
            .rev()
            .find(|child| {
                child["parent"] == self.id
                    && child["subject"] == self.subject
                    && (self.run["status"] != "delegated" || child["id"] == self.run["child"])
            })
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
