//! Emphasis in one line of public progress. The daemon joined its lines and
//! removed its backticks, so the full parser would read the name `__init__`
//! as bold and "1." as a list. A marker beside Chinese punctuation counts
//! here, although CommonMark leaves it as text. Keep the cases in step with
//! `emphasis` in client/markdown.js through tests/fixtures/emphasis.json.
use ratatui::style::Modifier;

struct Marker<'a> {
    at: usize,
    raw: &'a str,
    marks: &'static [Modifier],
    opens: bool,
    closes: bool,
}

/// `[label](target)` shows only its label. `handlers[irq](data)` is code.
fn without_links(source: &str) -> String {
    let named =
        |text: &str| text.ends_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | ']'));
    let mut text = String::new();
    let mut rest = source;
    while let Some(start) = rest.find('[') {
        let inner = &rest[start + 1..];
        let before = &source[..source.len() - inner.len() - 1];
        let label = inner
            .find(['[', ']'])
            .filter(|&end| end > 0 && !named(before));
        let after = label
            .and_then(|end| inner[end..].strip_prefix("]("))
            .and_then(|target| {
                let end = target.find(|c: char| matches!(c, '(' | ')') || c.is_whitespace())?;
                target[end..].strip_prefix(')')
            });
        if let (Some(end), Some(after)) = (label, after) {
            let image = before.strip_suffix('!').is_some_and(|text| !named(text));
            text.push_str(&rest[..start - usize::from(image)]);
            text.push_str(&inner[..end]);
            rest = after;
        } else {
            text.push_str(&rest[..=start]);
            rest = inner;
        }
    }
    text.push_str(rest);
    text
}

fn markers(text: &str) -> Vec<Marker<'_>> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(first) = text[at..].chars().next() {
        let rest = &text[at..];
        let len = match first {
            '\\' if rest[1..].starts_with(['*', '~', '_', '[', ']', '\\']) => 2,
            '*' | '~' => rest.len() - rest.trim_start_matches(first).len(),
            _ => {
                at += first.len_utf8();
                continue;
            }
        };
        let raw = &rest[..len];
        let before = text[..at].chars().next_back().unwrap_or(' ');
        let after = rest[len..].chars().next().unwrap_or(' ');
        // As in 2*3 and a*b.
        let operator = before.is_ascii_alphanumeric() && after.is_ascii_alphanumeric();
        found.push(Marker {
            at,
            raw,
            marks: match raw {
                "*" if !operator => &[Modifier::ITALIC],
                "**" => &[Modifier::BOLD],
                "***" => &[Modifier::BOLD, Modifier::ITALIC],
                "~~" => &[Modifier::CROSSED_OUT],
                _ => &[],
            },
            opens: !after.is_whitespace(),
            closes: !before.is_whitespace(),
        });
        at += len;
    }
    found
}

pub(crate) fn emphasis(source: &str) -> Vec<(String, Modifier)> {
    let text = without_links(source);
    // The length limit can take the closing marker away.
    let cut = text.ends_with('…');
    let found = markers(&text);
    let mut parts = Vec::new();
    let mut on = Modifier::empty();
    let mut run = String::new();
    let mut from = 0;
    for (i, marker) in found.iter().enumerate() {
        run.push_str(&text[from..marker.at]);
        from = marker.at + marker.raw.len();
        if let Some(escaped) = marker.raw.strip_prefix('\\') {
            run.push_str(escaped);
            continue;
        }
        let mut used = 0;
        for &mark in marker.marks {
            let closed = || {
                found[i + 1..]
                    .iter()
                    .any(|m| m.closes && m.marks.contains(&mark))
            };
            let applies = if on.contains(mark) {
                marker.closes
            } else {
                marker.opens && (cut || closed())
            };
            if !applies {
                continue;
            }
            if !run.is_empty() {
                parts.push((std::mem::take(&mut run), on));
            }
            on.toggle(mark);
            used += if mark == Modifier::ITALIC { 1 } else { 2 };
        }
        run.push_str(&marker.raw[used..]);
    }
    run.push_str(&text[from..]);
    if !run.is_empty() {
        parts.push((run, on));
    }
    parts
}

/// The same text for a row that has no room for styles.
pub(crate) fn unmarked(source: &str) -> String {
    emphasis(source).into_iter().map(|(text, _)| text).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_emphasis_matches_the_other_clients() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/emphasis.json")).unwrap();
        let cases = cases.as_array().unwrap();
        assert!(cases.len() > 30);
        for case in cases {
            let source = case["source"].as_str().unwrap();
            let shown: Vec<_> = emphasis(source)
                .into_iter()
                .map(|(text, on)| {
                    let mut names = Vec::new();
                    for (mark, name) in [
                        (Modifier::BOLD, "strong"),
                        (Modifier::ITALIC, "em"),
                        (Modifier::CROSSED_OUT, "del"),
                    ] {
                        if on.contains(mark) {
                            names.push(name);
                        }
                    }
                    serde_json::json!([text, names.join(" ")])
                })
                .collect();
            assert_eq!(serde_json::json!(shown), case["parts"], "{source}");
        }
    }
}
