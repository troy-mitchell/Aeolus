//! The daemon's fixed texts about archived conversations in the user's
//! language. `client/archive.js` follows the same rules. Both are checked
//! against `tests/fixtures/archive.json`.
use crate::i18n::tr;
use std::borrow::Cow;

const CHANGED: &str = "The conversation changed. ";
const WHICH: &str =
    "Several archived conversations match. Which one do you mean? Nothing was sent.";
const MEANT: &str = "Do you mean this archived conversation? Nothing was sent.";
const DELETE: &str =
    "Delete this archived conversation and send your request to a new one? This cannot be undone.";

/// The question in the first line of a text, if it is about the archive.
fn question(text: &str) -> Option<&'static str> {
    let first = text.split('\n').next().unwrap_or_default();
    let first = first.strip_prefix(CHANGED).unwrap_or(first);
    [WHICH, MEANT, DELETE].into_iter().find(|q| *q == first)
}

/// Whether an approval of this text deletes a conversation.
pub(crate) fn deletes(text: &str) -> bool {
    question(text) == Some(DELETE)
}

/// "34 days" and "1 day" in a sentence with `{days}`.
pub(crate) fn days(n: u64, one: &'static str, many: &'static str) -> String {
    tr(if n == 1 { one } else { many }).replace("{days}", &n.to_string())
}

/// "3 conversations archived after 30 days without activity"
fn announced(text: &str) -> Option<String> {
    let words: Vec<_> = text.split(' ').collect();
    let [
        count,
        "conversation" | "conversations",
        "archived",
        "after",
        limit,
        "day" | "days",
        "without",
        "activity",
    ] = words[..]
    else {
        return None;
    };
    let limit = days(limit.parse().ok()?, "{days} day", "{days} days");
    let count: u64 = count.parse().ok()?;
    let line = if count == 1 {
        tr("1 conversation archived after {limit} without activity")
    } else {
        tr("{count} conversations archived after {limit} without activity")
    };
    Some(
        line.replace("{count}", &count.to_string())
            .replace("{limit}", &limit),
    )
}

/// A date, or that there is none.
fn seen(date: &str) -> &str {
    if date == "unknown" { tr(date) } else { date }
}

/// `- Label · value` or `Label · value`. Only the label is the daemon's.
fn labelled(line: &str) -> String {
    let (mark, rest) = line
        .strip_prefix("- ")
        .map_or(("", line), |rest| ("- ", rest));
    match rest.split_once(" · ") {
        Some((label, value)) => format!("{mark}{} · {}", tr(label), seen(value)),
        None => format!("{mark}{}", tr(rest)),
    }
}

/// A console message. Titles, paths and the user's own words stay as they are.
pub(crate) fn spoken(text: &str) -> Cow<'_, str> {
    if let Some(line) = announced(text) {
        return line.into();
    }
    let Some(question) = question(text) else {
        return text.into();
    };
    let lines: Vec<_> = text.split('\n').collect();
    // The title, and before a deletion the directory below it.
    let names = if question == DELETE { 3 } else { 2 };
    let request = lines
        .iter()
        .skip(names)
        .position(|line| *line == "Your request")
        .map_or(lines.len(), |i| i + names);
    let translated: Vec<_> = lines
        .iter()
        .enumerate()
        .map(|(i, line)| match i {
            0 if line.starts_with(CHANGED) => format!("{}{}", tr(CHANGED), tr(question)),
            0 => tr(question).to_owned(),
            _ if i < names || i > request => (*line).to_owned(),
            _ => labelled(line),
        })
        .collect();
    translated.join("\n").into()
}

/// The same for a transcript, where Markdown would join the title and the
/// facts below a question into one paragraph.
pub(crate) fn written(text: &str) -> Cow<'_, str> {
    match question(text) {
        Some(_) => spoken(text).replace('\n', "  \n").into(),
        None => spoken(text),
    }
}

/// The daemon writes these as the user's message when a question is answered
/// with a press. Whatever else the user says stays as it is.
pub(crate) fn answered(text: &str) -> &str {
    let fixed = [
        "Continue the old conversation",
        "Start a new one and delete the old one",
        "Start a new one and keep the old one archived",
        "Select a conversation",
        "Confirm deletion",
    ];
    if fixed.contains(&text) {
        tr(text)
    } else {
        text
    }
}

/// One answer to the question `text`.
pub(crate) fn choice<'a>(text: &str, choice: &'a str) -> Cow<'a, str> {
    match question(text) {
        Some(MEANT) => tr(choice).into(),
        Some(WHICH) => {
            const LAST: &str = " · last activity ";
            // The title comes first and can say anything.
            choice
                .rsplit_once(LAST)
                .and_then(|(name, rest)| {
                    let (date, id) = rest.split_once(" · ")?;
                    let last = tr("last activity");
                    Some(format!("{name} · {last} {} · {id}", seen(date)).into())
                })
                .unwrap_or(choice.into())
        }
        _ => choice.into(),
    }
}

#[test]
fn the_daemons_texts_read_the_same_in_every_client() {
    let text = |v: &serde_json::Value| {
        let lines = v.as_array().unwrap().iter();
        lines
            .map(|line| line.as_str().unwrap())
            .collect::<Vec<_>>()
            .join("\n")
    };
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("../../tests/fixtures/archive.json")).unwrap();
    assert!(cases.len() > 8);
    for case in cases {
        let source = text(&case["text"]);
        let options = |key: &str| case[key].as_array().cloned().unwrap_or_default();
        assert_eq!(deletes(&source), case["deletes"], "{source}");
        for (language, body, choices) in [("en", "text", "choices"), ("zh-CN", "zh", "zhChoices")] {
            crate::i18n::select(Some(language));
            assert_eq!(spoken(&source), text(&case[body]));
            for (from, to) in options("choices").iter().zip(options(choices)) {
                assert_eq!(
                    choice(&source, from.as_str().unwrap()),
                    to.as_str().unwrap()
                );
            }
        }
        crate::i18n::select(None);
    }
}
