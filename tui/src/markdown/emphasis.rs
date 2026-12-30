//! Emphasis in one line of public progress. The daemon joined its lines and
//! removed its backticks, so the full parser would read the name `__init__`
//! as bold and "1." as a list. A marker beside Chinese punctuation counts
//! here, although CommonMark leaves it as text. Keep the cases in step with
//! `emphasis` in client/markdown.js through tests/fixtures/emphasis.json.
use super::summary::{cells, join};
use ratatui::style::Modifier;

/// Stands beside a marker while the full parser reads it. It is a noncharacter
/// and thus neither punctuation nor space.
pub(super) const JOINER: char = '\u{FDD0}';

/// Chinese, Japanese and Korean, and the quotes and dashes they share with others.
fn wide(c: char) -> bool {
    matches!(c,
        '\u{1100}'..='\u{11ff}' | '\u{2014}' | '\u{2018}'..='\u{201d}' | '\u{2026}'
        | '\u{2e80}'..='\u{a4cf}' | '\u{a960}'..='\u{a97f}' | '\u{ac00}'..='\u{d7ff}'
        | '\u{f900}'..='\u{faff}' | '\u{fe30}'..='\u{fe4f}' | '\u{ff00}'..='\u{ffef}'
        | '\u{20000}'..='\u{3ffff}')
}

/// CommonMark leaves the closing marker of `**重点。**下面` and both of
/// ``用**`a`**做`` as text, because one side is punctuation and the other no
/// space. Chinese has no such spaces. Leave a single `*` alone, because it is
/// often part of a path such as `*.txt`. Keep the cases in step with `loosen`
/// in client/markdown.js through tests/fixtures/replies.json.
pub(super) fn loosen(source: &str) -> String {
    let mut text = String::with_capacity(source.len());
    let mut before = ' ';
    let mut rest = source;
    while let Some(first) = rest.chars().next() {
        let len = match first {
            '\\' => 1 + rest[1..].chars().next().map_or(0, char::len_utf8),
            '*' | '~' => rest.len() - rest.trim_start_matches(first).len(),
            _ => first.len_utf8(),
        };
        let (raw, tail) = rest.split_at(len);
        let after = tail.chars().next().unwrap_or(' ');
        let joined = matches!(raw, "**" | "***" | "~~")
            && ![before, after].iter().any(|c| c.is_whitespace())
            && (wide(before) || wide(after));
        text.extend(joined.then_some(JOINER));
        text.push_str(raw);
        text.extend(joined.then_some(JOINER));
        before = raw.chars().next_back().unwrap_or(' ');
        rest = tail;
    }
    text
}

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

/// Only the dashes tell a table from other pipes once the daemon has joined
/// its lines: as many cells as they have stand before them, and in each row
/// that follows.
fn joined_table(line: &str) -> String {
    let mut pipes = Vec::new();
    let mut escaped = false;
    for (at, c) in line.char_indices() {
        if c == '|' && !escaped {
            pipes.push(at);
        }
        escaped = c == '\\' && !escaped;
    }
    // What stands between a pipe and the next one.
    let cell = |i: usize| {
        let end = pipes.get(i + 1).copied().unwrap_or(line.len());
        line[pipes[i] + 1..end].trim()
    };
    let dashes = |i: usize| {
        let text = cell(i);
        let text = text.strip_prefix(':').unwrap_or(text);
        let text = text.strip_suffix(':').unwrap_or(text);
        i + 1 < pipes.len() && !text.is_empty() && text.bytes().all(|b| b == b'-')
    };
    let mut i = 2;
    while i < pipes.len() {
        let count = (i..pipes.len()).take_while(|&at| dashes(at)).count();
        if count == 0 || i <= count || !cell(i - 1).is_empty() {
            i += count + 1;
            continue;
        }
        let first = pipes[i - 1 - count];
        let mut last = i + count;
        while last + count + 1 < pipes.len() && cell(last).is_empty() {
            last += count + 1;
        }
        let mut rows = line[first..pipes[i]].to_owned();
        rows.push_str(&line[pipes[i + count]..=pipes[last]]);
        let mut rest = line[pipes[last] + 1..].trim();
        // The length limit can end the last row.
        if rest.starts_with('|') && rest.ends_with('…') {
            rows.push_str(rest);
            rest = "";
        }
        let mut shown = line[..first].trim().to_owned();
        join(&mut shown, &cells(&rows));
        join(&mut shown, &joined_table(rest));
        return shown;
    }
    line.to_owned()
}

/// One line of public progress: its emphasis, and the cells of a table.
pub(crate) fn emphasis(source: &str) -> Vec<(String, Modifier)> {
    inline(&joined_table(source))
}

fn inline(line: &str) -> Vec<(String, Modifier)> {
    let text = without_links(line);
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

/// One line of text without its emphasis.
pub(crate) fn plain(line: &str) -> String {
    inline(line).into_iter().map(|(text, _)| text).collect()
}

/// Public progress for a row that has no room for styles.
pub(crate) fn unmarked(source: &str) -> String {
    plain(&joined_table(source))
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
