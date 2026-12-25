//! A Markdown text in one line without the marks of its blocks, for a place
//! that shows only the beginning. Headings, quotes and list items lose their
//! mark. Fences, rules and the line of dashes in a table disappear. Keep the
//! rules in step with `flatten` in client/markdown.js through
//! tests/fixtures/summaries.json.
use super::emphasis::plain;

/// The cells of one row or of several, without the empty ones. An escaped
/// pipe belongs to its cell.
pub(super) fn cells(rows: &str) -> String {
    let mut found = vec![String::new()];
    let mut chars = rows.chars();
    while let Some(c) = chars.next() {
        let cell = found.last_mut().unwrap();
        match (c, chars.as_str().chars().next()) {
            ('|', _) => found.push(String::new()),
            ('\\', Some(next)) => {
                if next != '|' {
                    cell.push(c);
                }
                cell.push(next);
                chars.next();
            }
            _ => cell.push(c),
        }
    }
    let found: Vec<_> = found
        .iter()
        .map(|cell| cell.trim())
        .filter(|cell| !cell.is_empty())
        .collect();
    found.join(" · ")
}

/// Adds a part that a mark kept apart from the text before it. A dot stands
/// between them unless that text ends with punctuation.
pub(super) fn join(text: &mut String, part: &str) {
    if part.is_empty() {
        return;
    }
    let told = text.trim_end_matches(['*', '~']).ends_with([
        '.', ',', ':', ';', '!', '?', '…', '。', '，', '：', '；', '！', '？', '、',
    ]);
    if !text.is_empty() {
        text.push_str(if told { " " } else { " · " });
    }
    text.push_str(part);
}

/// The line of dashes below the head of a table, whole or cut off.
fn divides(line: &str) -> bool {
    line.contains('|')
        && line.contains(if line.starts_with('|') { "-" } else { "--" })
        && line
            .chars()
            .all(|c| matches!(c, '|' | ':' | '-') || c.is_whitespace())
}

/// Whether a pipe ends the line that is not escaped.
fn closed(line: &str) -> bool {
    line.strip_suffix('|')
        .is_some_and(|rest| (rest.len() - rest.trim_end_matches('\\').len()).is_multiple_of(2))
}

/// A row that shows it by itself. `||` alone is none.
fn framed(line: &str) -> bool {
    line.starts_with('|') && closed(line) && line.contains(|c| c != '|')
}

/// The first row of a text that was cut within it. `|x|` is a formula.
fn opens(line: &str) -> bool {
    line.strip_prefix('|').is_some_and(|rest| {
        rest.starts_with(char::is_whitespace) || !rest.is_empty() && !rest.contains('|')
    })
}

fn rule(line: &str) -> bool {
    line.len() > 2
        && line.starts_with(['-', '*', '_', '='])
        && line.trim_start_matches(&line[..1]).is_empty()
}

/// The marks of a fence, with or without the name of a language.
fn fences(line: &str) -> Option<&str> {
    let mark = line.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let rest = line.trim_start_matches(mark);
    let marks = &line[..line.len() - rest.len()];
    (marks.len() > 2 && !rest.contains('`')).then_some(marks)
}

#[derive(Default)]
struct Row<'a> {
    text: &'a str,
    /// It has the mark of a heading or a list item.
    marked: bool,
    heading: bool,
}

fn bare(line: &str) -> Row<'_> {
    let mut row = Row {
        text: line,
        ..Row::default()
    };
    loop {
        if let Some(rest) = row.text.strip_prefix('>') {
            row.text = rest.trim_start();
            continue;
        }
        let hashes = row.text.len() - row.text.trim_start_matches('#').len();
        let rest = match hashes {
            1..=6 => &row.text[hashes..],
            _ => match row.text.strip_prefix(['-', '*', '+']) {
                Some(rest) => rest,
                None => return row,
            },
        };
        if !rest.is_empty() && !rest.starts_with(char::is_whitespace) {
            return row;
        }
        row.text = rest.trim_start();
        row.marked = true;
        row.heading |= hashes > 0;
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Table {
    Outside,
    Rows,
    /// Below the line of dashes.
    Body,
}

/// The text with its emphasis, for what the user wrote. The text can be cut
/// anywhere. So a last line needs only the first pipe if it begins a block,
/// and a first line only the last one if a row follows.
pub(crate) fn flatten(source: &str) -> String {
    let lines: Vec<_> = source.split('\n').map(str::trim).collect();
    let rows: Vec<_> = lines.iter().map(|line| bare(line)).collect();
    let mut shown = String::new();
    let mut fence = None;
    let mut table = Table::Outside;
    // The next line starts a block of its own.
    let mut begins = true;
    // The text before is a heading, an item or a row.
    let mut marked = false;
    for (i, row) in rows.iter().enumerate() {
        let text = row.text;
        let marks = fences(text);
        if let Some(open) = fence {
            if marks.is_some_and(|marks| marks == text && marks.starts_with(open)) {
                fence = None;
            } else {
                shown.push(' ');
                shown.push_str(lines[i]);
            }
            continue;
        }
        if marks.is_some() {
            fence = marks;
            marked = false;
        }
        if marks.is_some() || text.is_empty() || rule(text) {
            table = Table::Outside;
            begins = true;
            continue;
        }
        if row.marked {
            table = Table::Outside;
            begins = true;
        }
        if divides(text) {
            table = Table::Body;
            continue;
        }
        let next = rows.get(i + 1).map_or("", |row| row.text);
        let led = shown.trim_end_matches(['*', '~']).ends_with([':', '：']);
        let cells = (table == Table::Body
            || framed(text)
            || table == Table::Rows && text.starts_with('|')
            || text.contains('|') && divides(next)
            || i == 0 && closed(text) && framed(next)
            || i + 1 == rows.len() && (begins || led) && opens(text))
        .then(|| cells(text));
        let part = cells.is_some() || row.marked;
        let words = cells.as_deref().unwrap_or(text);
        if part || marked && begins {
            join(&mut shown, words);
        } else {
            shown.push(' ');
            shown.push_str(words);
        }
        // A line without a mark continues the item above it.
        marked = part || marked && !begins;
        table = match table {
            _ if cells.is_none() => Table::Outside,
            Table::Outside => Table::Rows,
            table => table,
        };
        begins = row.heading;
    }
    shown.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A whole message in one line of text.
pub(crate) fn summary(source: &str) -> String {
    plain(&flatten(source))
}

/// The first line that says something, for a goal or a failure. A line can be
/// very long and no row shows more than its beginning.
pub(crate) fn headline(source: &str) -> String {
    let mut rows = source.trim().lines().take(20);
    rows.find_map(|row| {
        let words = flatten(&row[..row.floor_char_boundary(1024)]);
        (!words.is_empty()).then_some(words)
    })
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_line_of_a_message_matches_the_other_clients() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/summaries.json")).unwrap();
        let cases = cases.as_array().unwrap();
        assert!(cases.len() > 40);
        for case in cases {
            let source = case["source"].as_str().unwrap();
            let line = case["line"].as_str().unwrap();
            assert_eq!(summary(source), line, "{source}");
            assert_eq!(
                flatten(source),
                case["own"].as_str().unwrap_or(line),
                "{source}"
            );
        }
    }
}
