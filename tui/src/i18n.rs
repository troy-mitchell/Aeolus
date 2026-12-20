// Only the UI thread consumes snapshots. Lookup before measuring display cells.
use std::{cell::Cell, collections::HashMap, sync::LazyLock};
thread_local! {static CHINESE:Cell<bool>=const {Cell::new(false)};}
static ZH: LazyLock<HashMap<&str, &str>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../ui/zh-CN.json")).expect("bundled translations")
});
pub fn select(language: Option<&str>) {
    CHINESE.set(language == Some("zh-CN"))
}
pub fn tr(key: &str) -> &str {
    if CHINESE.get() {
        ZH.get(key).copied().unwrap_or(key)
    } else {
        key
    }
}
#[test]
fn locale_falls_back_and_preserves_message_text() {
    select(Some("zh-CN"));
    assert_eq!(tr("Console"), "主台");
    assert_eq!(tr(&String::from("unmapped")), "unmapped");
    select(None);
    assert_eq!(tr("Inbox"), "Inbox");
}

#[test]
fn active_labels_use_the_locale_but_wait_reasons_remain_verbatim() {
    select(Some("zh-CN"));
    let run = serde_json::json!({"status":"running","attempt":"a","externalWait":{"attempt":"a","reason":"Running","deadline":5000}});
    assert_eq!(crate::transcript::state(&run), "已超时");
    let wait = crate::transcript::wait_status(&run, 1000).unwrap();
    assert!(
        wait.starts_with("Running") && wait.contains("剩余"),
        "{wait}"
    );
    select(None);
    assert_eq!(crate::transcript::state(&run), "Overdue");
}
