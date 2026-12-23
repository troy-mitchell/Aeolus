use ratatui::style::Style;
use ratatui::text::{Line, Span};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

use super::{Fragment, StyledChar};

fn is_wide(character: char) -> bool {
    UnicodeWidthChar::width(character).unwrap_or(0) >= 2
}

/// Punctuation that may not begin a line.
pub(super) const NO_LINE_START: &str = "，。、；：！？）】」』〉》”’…—,.;:!?)]}";

pub(super) fn find_break(characters: &[StyledChar], count: usize) -> (usize, usize) {
    if count >= characters.len() {
        return (count, count);
    }
    let prev = characters[count - 1].character;
    let next = characters[count].character;
    // Chinese typesetting never starts a line with closing punctuation: carry the character before it down too.
    if count > 1 && NO_LINE_START.contains(next) && !prev.is_whitespace() {
        return find_break(characters, count - 1);
    }
    if prev.is_whitespace() || next.is_whitespace() || is_wide(prev) || is_wide(next) {
        let drain_end = if next.is_whitespace() {
            count + 1
        } else {
            count
        };
        return (count, drain_end);
    }
    for index in (1..count).rev() {
        let ch = characters[index].character;
        let before = characters[index - 1].character;
        if ch.is_whitespace() {
            return (index, index + 1);
        }
        if is_wide(before) || is_wide(ch) {
            return (index, index);
        }
    }
    (count, count)
}

pub(super) fn wrap_fragments(fragments: &[Fragment], width: usize) -> Vec<Vec<Fragment>> {
    wrap_fragments_limited(fragments, width, usize::MAX)
}

fn wrap_fragments_limited(
    fragments: &[Fragment],
    width: usize,
    max_rows: usize,
) -> Vec<Vec<Fragment>> {
    if max_rows == 0 {
        return Vec::new();
    }
    let characters = fragments
        .iter()
        .flat_map(|fragment| {
            fragment.text.chars().map(move |character| StyledChar {
                character,
                style: fragment.style,
            })
        })
        .collect::<Vec<_>>();
    if characters.is_empty() {
        return vec![Vec::new()];
    }

    let mut rows = Vec::new();
    let mut pos = 0;
    while pos < characters.len() && rows.len() < max_rows {
        let remaining = &characters[pos..];
        let mut used = 0;
        let mut count = 0;
        for character in remaining {
            let character_width = UnicodeWidthChar::width(character.character).unwrap_or(0);
            if count > 0 && used + character_width > width {
                break;
            }
            used += character_width;
            count += 1;
            if used >= width {
                break;
            }
        }
        count = count.max(1).min(remaining.len());
        let (row_end, drain_end) = find_break(remaining, count);
        let mut end = pos + row_end;
        while end > pos && characters[end - 1].character.is_whitespace() {
            end -= 1;
        }
        rows.push(fragments_from_chars(characters[pos..end].iter().copied()));
        pos += drain_end;
        while pos < characters.len() && characters[pos].character.is_whitespace() {
            pos += 1;
        }
    }
    rows
}

/// Wrap plain text by display width, breaking CJK between any two characters.
#[cfg(test)]
pub fn wrap_plain(text: &str, width: usize) -> Vec<String> {
    wrap_plain_limited(text, width, usize::MAX)
}

/// Wrap plain text by display width, stopping after at most `max_lines` lines.
pub fn wrap_plain_limited(text: &str, width: usize, max_lines: usize) -> Vec<String> {
    if max_lines == 0 {
        return Vec::new();
    }
    if width == 0 {
        return vec![String::new()];
    }
    let mut output = Vec::new();
    for source_line in text.replace('\t', "    ").split('\n') {
        if output.len() >= max_lines {
            break;
        }
        if source_line.is_empty() {
            output.push(String::new());
            continue;
        }
        let remaining = max_lines - output.len();
        let fragment = Fragment {
            text: source_line.to_owned(),
            style: Style::default(),
        };
        for row in wrap_fragments_limited(&[fragment], width, remaining) {
            let line = row
                .into_iter()
                .map(|fragment| fragment.text)
                .collect::<String>();
            output.push(line);
        }
    }
    output
}

/// Wrap one line and keep its styles, without its indent. Stop after at most
/// `max_lines` rows.
pub(crate) fn wrap_line(line: &Line<'_>, width: usize, max_lines: usize) -> Vec<Line<'static>> {
    if width == 0 {
        return vec![Line::default()];
    }
    let mut start = true;
    let fragments = line
        .spans
        .iter()
        .map(|span| {
            let mut text = span.content.replace(['\t', '\n'], " ");
            if start {
                text = text.trim_start().to_owned();
                start = text.is_empty();
            }
            Fragment {
                text,
                style: line.style.patch(span.style),
            }
        })
        .collect::<Vec<_>>();
    wrap_fragments_limited(&fragments, width, max_lines)
        .into_iter()
        .map(|row| {
            row.into_iter()
                .map(|fragment| Span::styled(fragment.text, fragment.style))
                .collect()
        })
        .collect()
}

fn fragments_from_chars(characters: impl IntoIterator<Item = StyledChar>) -> Vec<Fragment> {
    let mut fragments: Vec<Fragment> = Vec::new();
    for character in characters {
        if let Some(last) = fragments.last_mut()
            && last.style == character.style
        {
            last.text.push(character.character);
        } else {
            fragments.push(Fragment {
                text: character.character.to_string(),
                style: character.style,
            });
        }
    }
    fragments
}

pub(super) fn truncate(text: &str, width: usize) -> String {
    let mut output = String::new();
    let mut used = 0;
    for character in text.chars() {
        let character_width = UnicodeWidthChar::width(character).unwrap_or(0);
        if used + character_width > width {
            break;
        }
        output.push(character);
        used += character_width;
    }
    output
}

pub(super) fn fragments_width(fragments: &[Fragment]) -> usize {
    fragments
        .iter()
        .map(|fragment| UnicodeWidthStr::width(fragment.text.as_str()))
        .sum()
}

/// Display width of the longest unbreakable run (no whitespace and no wide character),
/// or the width of a wide character if the cell only contains wide characters.
pub(super) fn longest_unbreakable_run(fragments: &[Fragment]) -> usize {
    let mut best = 0;
    let mut current = 0;
    for fragment in fragments {
        for character in fragment.text.chars() {
            if character.is_whitespace() {
                best = best.max(current);
                current = 0;
            } else if is_wide(character) {
                let width = UnicodeWidthChar::width(character).unwrap_or(0);
                best = best.max(current).max(width);
                current = 0;
            } else {
                current += UnicodeWidthChar::width(character).unwrap_or(0);
            }
        }
    }
    best.max(current)
}

/// Shrink columns down to `floors` until they fit in `available`.
/// When `by_room` is true, shrinks the column with the most room above its floor first;
/// otherwise shrinks the widest column above its floor first.
pub(super) fn fit_columns(
    natural: &[usize],
    floors: &[usize],
    available: usize,
    by_room: bool,
) -> Option<Vec<usize>> {
    let cols = natural.len();
    if cols == 0 || floors.len() != cols {
        return None;
    }
    let overhead = cols * 3 - 1;
    let min_total = floors.iter().sum::<usize>() + overhead;
    if min_total > available {
        return None;
    }
    let mut widths = natural.to_vec();
    let mut total = widths.iter().sum::<usize>() + overhead;
    while total > available {
        let target = (0..cols)
            .filter(|&col| widths[col] > floors[col])
            .max_by_key(|&col| {
                if by_room {
                    widths[col] - floors[col]
                } else {
                    widths[col]
                }
            })
            // The combined floors fit, but the current widths do not.
            .expect("at least one column must still exceed its floor");
        widths[target] -= 1;
        total -= 1;
    }
    Some(widths)
}

pub(super) fn fit_line_to_width(line: Line<'static>, max_width: usize) -> Line<'static> {
    if line.width() <= max_width {
        return line;
    }
    let mut spans = Vec::new();
    let mut used = 0;
    for span in line.spans {
        let remaining = max_width.saturating_sub(used);
        if remaining == 0 {
            break;
        }
        let span_width = span.width();
        if span_width <= remaining {
            used += span_width;
            spans.push(span);
        } else {
            let cut = truncate(span.content.as_ref(), remaining);
            if !cut.is_empty() {
                spans.push(Span::styled(cut, span.style));
            }
            break;
        }
    }
    Line::from(spans)
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::*;

    fn old_wrap_fragments(fragments: &[Fragment], width: usize) -> Vec<Vec<Fragment>> {
        let mut characters = fragments
            .iter()
            .flat_map(|fragment| {
                fragment.text.chars().map(move |character| StyledChar {
                    character,
                    style: fragment.style,
                })
            })
            .collect::<Vec<_>>();
        if characters.is_empty() {
            return vec![Vec::new()];
        }

        let mut rows = Vec::new();
        while !characters.is_empty() {
            let mut used = 0;
            let mut count = 0;
            for character in &characters {
                let character_width = UnicodeWidthChar::width(character.character).unwrap_or(0);
                if count > 0 && used + character_width > width {
                    break;
                }
                used += character_width;
                count += 1;
                if used >= width {
                    break;
                }
            }
            count = count.max(1).min(characters.len());
            let (row_end, drain_end) = find_break(&characters, count);
            let mut row = characters.drain(..drain_end).collect::<Vec<_>>();
            row.truncate(row_end);
            while row
                .last()
                .is_some_and(|character| character.character.is_whitespace())
            {
                row.pop();
            }
            while characters
                .first()
                .is_some_and(|character| character.character.is_whitespace())
            {
                characters.remove(0);
            }
            rows.push(fragments_from_chars(row));
        }
        rows
    }

    #[test]
    fn wrap_fragments_matches_old_implementation() {
        assert!(wrap_fragments_limited(&[], 5, 0).is_empty());
        let long_word = "abcdefghij".repeat(20);
        let cases = [
            "a🦀abc",
            "the quick brown fox jumps over the lazy dog",
            long_word.as_str(),
            "The sensor writes samples in order and displays them in the console.",
            "nightly expired during  module_load . Run the check again.",
            "alpha     beta          gamma   delta",
            "   leading and trailing spaces   ",
            "",
        ];
        for input in cases {
            let fragments = [Fragment {
                text: input.to_owned(),
                style: Style::default(),
            }];
            for width in [1, 2, 5, 40, 160] {
                assert_eq!(
                    wrap_fragments(&fragments, width),
                    old_wrap_fragments(&fragments, width),
                    "mismatch for width {width} on {input:?}"
                );
            }
        }
    }

    #[test]
    fn wrap_plain_limited_matches_prefix_of_wrap_plain() {
        let long_word = "abcdefghij".repeat(20);
        let cases = [
            "the quick brown fox jumps over the lazy dog and then keeps running across many lines",
            long_word.as_str(),
            "The sensor writes samples in order and displays them in the console.",
            "line one\n\nline three with more words to wrap\nline four\nline five\nline six",
            "   leading and trailing spaces   ",
            "",
        ];
        for input in cases {
            for width in [1, 2, 5, 40, 160] {
                let expected = wrap_plain(input, width)
                    .into_iter()
                    .take(4)
                    .collect::<Vec<_>>();
                assert_eq!(
                    wrap_plain_limited(input, width, 4),
                    expected,
                    "mismatch for width {width} on {input:?}"
                );
            }
        }
    }

    #[test]
    fn wrap_plain_65k_ascii_line_completes_under_200ms() {
        let line = "a ".repeat(32_768);
        assert_eq!(line.len(), 65_536);
        let start = Instant::now();
        let wrapped = wrap_plain(&line, 160);
        let elapsed = start.elapsed();
        assert!(!wrapped.is_empty());
        assert!(
            elapsed < Duration::from_millis(200),
            "wrap_plain on 65,536-char ASCII line took {elapsed:?}"
        );
    }
}
