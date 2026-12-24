//! NORMAL commands of a draft. Text and cursor change here. Recipients,
//! retries and storage stay in step through `App::edit` and `App::settle`.
use super::{App, Draft, Focus, tr};
use crate::reader::class;
use ratatui::crossterm::event::KeyCode::{self, *};
use ratatui::style::Style;
use ratatui_textarea::{CursorMove, TextArea};
use serde_json::Value;
use unicode_segmentation::UnicodeSegmentation;

/// A line and a character in it, the way the text component counts.
type Pos = (usize, usize);
type Address = Option<(String, Value)>;

/// The text component without its own cursor and without the underline it
/// draws below the whole cursor line. The view knows the mode and focus and
/// draws the cursor.
pub struct Editor(TextArea<'static>);

impl Editor {
    pub(super) fn new(lines: Vec<String>) -> Self {
        let mut area = TextArea::new(lines);
        area.set_cursor_line_style(Style::default());
        area.set_cursor_style(Style::default());
        Self(area)
    }
    fn at(&self) -> Pos {
        let cursor = self.0.cursor();
        (cursor.0, cursor.1)
    }
    fn place(&mut self, (row, col): Pos) {
        let cell = |n: usize| u16::try_from(n).unwrap_or(u16::MAX);
        self.0.move_cursor(CursorMove::Jump(cell(row), cell(col)));
        // The component cannot address a later column directly.
        if col > usize::from(u16::MAX) {
            self.0.move_cursor(CursorMove::End);
        }
    }
    /// Step back onto the last character from the place after it.
    fn rest(&mut self) {
        let text = Text::new(self.0.lines());
        let at = text.0[text.on(text.index(self.at()))].at;
        self.place(at);
    }
    /// Replace the text and keep the visible part of a long draft in place.
    fn set(&mut self, lines: Vec<String>, at: Pos) {
        let delta = |n: u16| i16::try_from(n).unwrap_or(i16::MAX);
        let (top, left) = self.0.scroll_offset();
        *self = Self::new(lines);
        self.0.scroll((delta(top), delta(left)));
        self.place(at);
    }
}
impl Default for Editor {
    fn default() -> Self {
        Self::new(vec![])
    }
}
impl std::ops::Deref for Editor {
    type Target = TextArea<'static>;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl std::ops::DerefMut for Editor {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

/// The text comes back with the recipient and the unconfirmed send it had.
/// Undo can then neither redirect an answer nor repeat a lost request
/// under a new identity.
struct Step {
    lines: Vec<String>,
    at: Pos,
    recipient: Address,
    retry: Address,
}

const STEPS: usize = 100;

#[derive(Default)]
pub(super) struct History {
    undo: Vec<Step>,
    redo: Vec<Step>,
    // Text typed in one INSERT session is one step.
    typing: bool,
}
impl History {
    pub(super) fn close(&mut self) {
        self.typing = false;
    }
}

impl Draft {
    fn step(&self) -> Step {
        Step {
            lines: self.text.lines().to_vec(),
            at: self.text.at(),
            recipient: self.recipient.clone(),
            retry: self.retry.clone(),
        }
    }
    pub(super) fn change(&mut self, typing: bool, action: impl FnOnce(&mut Editor)) {
        if typing && self.history.typing {
            return action(&mut self.text);
        }
        let before = self.step();
        action(&mut self.text);
        if before.lines != self.text.lines() {
            let history = &mut self.history;
            if history.undo.len() == STEPS {
                history.undo.remove(0);
            }
            history.undo.push(before);
            history.redo.clear();
            history.typing = typing;
        }
    }
    fn travel(&mut self, forward: bool) -> bool {
        let now = self.step();
        let history = &mut self.history;
        let (from, to) = if forward {
            (&mut history.redo, &mut history.undo)
        } else {
            (&mut history.undo, &mut history.redo)
        };
        let Some(step) = from.pop() else {
            return false;
        };
        to.push(now);
        self.text.set(step.lines, step.at);
        self.text.rest();
        self.recipient = step.recipient.or(self.recipient.take());
        self.retry = step.retry.or(self.retry.take());
        true
    }
    /// Address an empty draft explicitly. Earlier text belonged to another
    /// recipient, so undo ends here.
    pub(super) fn address(&mut self, recipient: (String, Value)) {
        self.recipient = Some(recipient);
        self.history = History::default();
    }
}

struct Glyph<'a> {
    at: Pos,
    text: &'a str,
    class: u8,
}
impl Glyph<'_> {
    /// The place after the last character of a line.
    fn end(&self) -> bool {
        self.text == "\n"
    }
}

/// Every cursor place of a draft in reading order, one per grapheme and one
/// after each line. A motion is an index into this list.
struct Text<'a>(Vec<Glyph<'a>>);

enum Target {
    Before(usize),
    Through(usize),
    Within(usize, usize),
    Row(usize),
}

impl<'a> Text<'a> {
    fn new(lines: &'a [String]) -> Self {
        let mut glyphs = Vec::new();
        for (row, line) in lines.iter().enumerate() {
            let mut col = 0;
            for text in line.graphemes(true) {
                glyphs.push(Glyph {
                    at: (row, col),
                    text,
                    class: class(text),
                });
                col += text.chars().count();
            }
            glyphs.push(Glyph {
                at: (row, col),
                text: "\n",
                class: 0,
            });
        }
        Self(glyphs)
    }
    fn index(&self, at: Pos) -> usize {
        self.0.partition_point(|g| g.at <= at).saturating_sub(1)
    }
    fn start(&self, i: usize) -> usize {
        self.0[..i]
            .iter()
            .rposition(Glyph::end)
            .map_or(0, |end| end + 1)
    }
    fn end(&self, i: usize) -> usize {
        i + self.0[i..].iter().position(Glyph::end).unwrap()
    }
    /// Commands act on a character. Esc can leave the cursor after the last.
    fn on(&self, i: usize) -> usize {
        if self.0[i].end() && i > self.start(i) {
            i - 1
        } else {
            i
        }
    }
    fn indent(&self, i: usize) -> usize {
        let (start, end) = (self.start(i), self.end(i));
        (start..end)
            .find(|&n| self.0[n].class != 0)
            .unwrap_or_else(|| self.on(end))
    }
    fn row(&self, row: usize) -> usize {
        self.index((row, 0))
    }
    /// Neighbors of the same class on the same line.
    fn run(&self, i: usize) -> (usize, usize) {
        let (start, end) = (self.start(i), self.end(i));
        let same = |n: &usize| self.0[*n].class == self.0[i].class;
        let first = (start..i).rev().take_while(same).last().unwrap_or(i);
        let last = (i..end).take_while(same).last().unwrap_or(i);
        (first, last)
    }
    /// An empty line counts as a word.
    fn blank(&self, i: usize) -> bool {
        self.0[i].class == 0 && !(self.0[i].end() && self.start(i) == i)
    }
    fn word(&self, i: usize) -> usize {
        let last = self.0.len() - 1;
        let mut next = if self.0[i].class == 0 {
            i
        } else {
            self.run(i).1
        };
        next = (next + 1).min(last);
        while next < last && self.blank(next) {
            next += 1;
        }
        next
    }
    fn back(&self, i: usize) -> usize {
        let mut prior = i.saturating_sub(1);
        while prior > 0 && self.blank(prior) {
            prior -= 1;
        }
        self.run(prior).0
    }
    fn finish(&self, i: usize) -> usize {
        let last = self.0.len() - 1;
        let mut next = (i + 1).min(last);
        while next < last && self.0[next].class == 0 {
            next += 1;
        }
        if self.0[next].class == 0 {
            return i;
        }
        self.run(next).1
    }
    fn object(&self, i: usize, around: bool) -> Option<Target> {
        if self.0[i].end() {
            return None;
        }
        let (mut first, mut last) = self.run(i);
        if around {
            let end = self.end(i);
            let spaces = |n: usize| n < end && self.0[n].class == 0;
            if spaces(last + 1) {
                last = self.run(last + 1).1;
            } else if first > self.start(i) && spaces(first - 1) {
                first = self.run(first - 1).0;
            }
        }
        Some(Target::Within(first, last))
    }
    fn target(&self, i: usize, prefix: &str, key: KeyCode, operator: bool) -> Option<Target> {
        use Target::*;
        let (start, end) = (self.start(i), self.end(i));
        let row = self.0[i].at.0;
        let on = self.on(i);
        Some(match (prefix, key) {
            ("", Char('h') | Left) => Before(i.saturating_sub(1).max(start)),
            ("", Char('l') | Right) => Before((on + 1).min(end)),
            ("", Char('0') | Home) => Before(start),
            ("", Char('^')) => Before(self.indent(i)),
            ("", Char('$') | End) => Before(end),
            ("", Char('w')) => match self.word(on) {
                // The last word of a line does not take the line break along.
                next if operator && self.0[next].at.0 > row => Before(end),
                next => Before(next),
            },
            ("", Char('b')) => Before(self.back(i)),
            ("", Char('e')) => Through(self.finish(on)),
            ("", Char('j') | Down) if operator => Row(row + 1),
            ("", Char('k') | Up) if operator => Row(row.checked_sub(1)?),
            ("", Char('G')) => Row(self.0.last()?.at.0),
            ("g", Char('g')) => Row(0),
            ("f", Char(c)) => {
                Through((on + 1..end).find(|&n| self.0[n].text.chars().eq(std::iter::once(c)))?)
            }
            ("F", Char(c)) => Before(
                (start..i)
                    .rev()
                    .find(|&n| self.0[n].text.chars().eq(std::iter::once(c)))?,
            ),
            ("i" | "a", Char('w')) => return self.object(on, prefix == "a"),
            _ => return None,
        })
    }
}

/// The part of a draft that an operator takes.
enum Span {
    Chars(Pos, Pos),
    Rows(usize, usize),
}

fn offset(line: &str, col: usize) -> usize {
    line.char_indices()
        .nth(col)
        .map_or(line.len(), |(byte, _)| byte)
}

fn read(lines: &[String], span: &Span) -> String {
    match *span {
        Span::Rows(first, last) => lines[first..=last].join("\n"),
        Span::Chars(from, to) => {
            let mut part = lines[from.0..=to.0].to_vec();
            let last = part.len() - 1;
            part[last].truncate(offset(&lines[to.0], to.1));
            part[0].drain(..offset(&lines[from.0], from.1));
            part.join("\n")
        }
    }
}

fn cut(lines: &mut Vec<String>, span: &Span, keep_row: bool) -> Pos {
    match *span {
        Span::Chars(from, to) => {
            let head = offset(&lines[from.0], from.1);
            let end = offset(&lines[to.0], to.1);
            let tail = lines[to.0].split_off(end);
            lines[from.0].truncate(head);
            lines[from.0].push_str(&tail);
            lines.drain(from.0 + 1..=to.0);
            from
        }
        Span::Rows(first, last) => {
            lines.drain(first..=last);
            if keep_row || lines.is_empty() {
                lines.insert(first, String::new());
            }
            let row = first.min(lines.len() - 1);
            let text = Text::new(lines);
            text.0[text.indent(text.row(row))].at
        }
    }
}

impl App {
    /// Returns whether the key was a draft command.
    pub(super) fn draft_key(&mut self, key: KeyCode) -> bool {
        let pending = std::mem::take(&mut self.pending);
        let operator = pending.chars().next().filter(|c| "cdy".contains(*c));
        let prefix = &pending[operator.map_or(0, char::len_utf8)..];
        if let Char(c) = key
            && prefix.is_empty()
            && ("gfF".contains(c)
                || (operator.is_none() && "cdy".contains(c))
                || (operator.is_some() && "ia".contains(c)))
        {
            self.info.clear();
            self.pending = pending + c.encode_utf8(&mut [0; 4]);
            return true;
        }
        if pending.is_empty() && self.draft_command(key) {
            return true;
        }
        let editor = &self.draft().text;
        let text = Text::new(editor.lines());
        let i = text.index(editor.at());
        let row = editor.at().0;
        if let Some(operator) = operator {
            let span = if prefix.is_empty() && key == Char(operator) {
                Some(Span::Rows(row, row))
            } else {
                text.target(i, prefix, key, true)
                    .and_then(|target| text.span(i, target, (operator, key)))
            };
            self.info.clear();
            if let Some(span) = span {
                self.operate(operator, span);
            }
            return true;
        }
        let at = match text.target(i, prefix, key, false) {
            Some(Target::Before(n) | Target::Through(n) | Target::Within(n, _)) => {
                text.0[text.on(n)].at
            }
            Some(Target::Row(row)) => text.0[text.indent(text.row(row))].at,
            // An unfinished command swallows the key that broke it off.
            None => return !pending.is_empty(),
        };
        self.edit(|t| t.place(at));
        true
    }

    fn draft_command(&mut self, key: KeyCode) -> bool {
        let editor = &self.draft().text;
        let text = Text::new(editor.lines());
        let i = text.index(editor.at());
        let (row, on) = (editor.at().0, text.on(i));
        let place = |n: usize| text.0[n].at;
        let rest = Span::Chars(place(on), place(text.end(i)));
        let one = Span::Chars(place(on), place((on + 1).min(text.end(i))));
        match key {
            Char('j' | 'k') | Down | Up => {
                let down = matches!(key, Char('j') | Down);
                self.edit(|t| {
                    t.move_cursor(if down {
                        CursorMove::Down
                    } else {
                        CursorMove::Up
                    });
                    t.rest();
                });
            }
            Char('i') => self.insert(),
            Char('a') => {
                let at = place((i + 1).min(text.end(i)));
                self.insert();
                self.edit(|t| t.place(at));
            }
            Char('I') => {
                let at = place(text.indent(i));
                self.insert();
                self.edit(|t| t.place(at));
            }
            Char('A') => {
                self.insert();
                self.edit(|t| t.move_cursor(CursorMove::End));
            }
            Char('o' | 'O') => {
                let at = if key == Char('o') { row + 1 } else { row };
                self.insert();
                self.edit(|t| {
                    let mut lines = t.lines().to_vec();
                    lines.insert(at, String::new());
                    t.set(lines, (at, 0));
                });
            }
            Char('x') | Delete => self.operate('d', one),
            Char('s') => self.operate('c', one),
            Char('D') => self.operate('d', rest),
            Char('C') => self.operate('c', rest),
            Char('S') => self.operate('c', Span::Rows(row, row)),
            Char('u') => self.undo(false),
            _ => return false,
        }
        true
    }

    fn operate(&mut self, operator: char, span: Span) {
        if operator == 'y' {
            let copied = read(self.draft().text.lines(), &span);
            if let Span::Chars(from, _) = span {
                self.edit(|t| t.place(from));
            }
            if copied.is_empty() {
                self.info = tr("Nothing to copy").into();
            } else {
                self.copy(copied);
            }
            return;
        }
        // Text typed after a change belongs to the same undo step.
        let change = operator == 'c';
        if change {
            self.insert();
        }
        self.edit(|t| {
            let mut lines = t.lines().to_vec();
            let at = cut(&mut lines, &span, change);
            if lines == t.lines() {
                return t.place(at);
            }
            t.set(lines, at);
            if !change {
                t.rest();
            }
        });
    }

    pub(super) fn undo(&mut self, forward: bool) {
        self.info.clear();
        self.pending.clear();
        let target = self.recipient();
        if self.draft_mut().travel(forward) {
            self.settle(target);
        } else {
            self.info = tr(if forward {
                "Nothing to redo"
            } else {
                "Nothing to undo"
            })
            .into();
        }
    }

    pub(super) fn copy(&mut self, text: String) {
        if text.len() > 1024 * 1024 {
            self.info = tr("Selection exceeds 1 MiB").into();
        } else {
            self.info = tr("Sent to clipboard").into();
            self.clipboard = Some(text);
        }
    }

    /// Keys typed so far for an unfinished command.
    pub(crate) fn pending_keys(&self) -> String {
        match self.focus {
            Focus::Read => self.draft().reader.borrow().pending().to_owned(),
            Focus::Input => self.pending.clone(),
            _ => String::new(),
        }
    }
}

impl Text<'_> {
    fn span(&self, i: usize, target: Target, (operator, key): (char, KeyCode)) -> Option<Span> {
        let on = self.on(i);
        let (from, mut to) = match target {
            Target::Row(row) => {
                let here = self.0[i].at.0;
                if row > self.0.last()?.at.0 {
                    return None;
                }
                return Some(Span::Rows(here.min(row), here.max(row)));
            }
            Target::Within(first, last) => (first, last + 1),
            Target::Through(n) => (on, (n + 1).min(self.end(n))),
            // Changing a word leaves the space after it.
            Target::Before(_) if (operator, key) == ('c', Char('w')) && !self.0[on].end() => {
                (on, self.run(on).1 + 1)
            }
            Target::Before(n) if n < i => (n, i),
            Target::Before(n) => (on, n),
        };
        // A motion back over a line break leaves the break. Whole lines
        // go when it started at their first word.
        if to > from && self.0[to].at.1 == 0 && self.0[to].at.0 > self.0[from].at.0 {
            to -= 1;
            if from <= self.indent(from) {
                return Some(Span::Rows(self.0[from].at.0, self.0[to].at.0));
            }
        }
        Some(Span::Chars(self.0[from].at, self.0[to].at))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::crossterm::event::{KeyEvent, KeyModifiers};
    use serde_json::json;

    const BLOCK: char = '▮';
    const BAR: char = '|';

    /// `▮` stands before the character under the NORMAL cursor and `|` is
    /// the INSERT cursor.
    fn draft(marked: &str) -> App {
        let mut app = App {
            online: true,
            ..Default::default()
        };
        app.open("main".into());
        let row = marked.lines().position(|l| l.contains(BLOCK)).unwrap();
        let line = marked.lines().nth(row).unwrap();
        let col = line.chars().position(|c| c == BLOCK).unwrap();
        let text = marked.replace(BLOCK, "");
        let lines = text.split('\n').map(String::from).collect();
        app.edit(|t| t.set(lines, (row, col)));
        app.draft_mut().history = History::default();
        app
    }
    fn marked(app: &App) -> String {
        let (row, col) = app.draft().text.at();
        let mut lines = app.draft().text.lines().to_vec();
        let at = offset(&lines[row], col);
        lines[row].insert(at, if app.insert_mode { BAR } else { BLOCK });
        lines.join("\n")
    }
    fn send(app: &mut App, keys: &str) {
        for c in keys.chars() {
            let key = match c {
                '\u{1b}' => KeyEvent::new(Esc, KeyModifiers::NONE),
                '\u{12}' => KeyEvent::new(Char('r'), KeyModifiers::CONTROL),
                c => KeyEvent::new(Char(c), KeyModifiers::NONE),
            };
            assert!(!app.key(key), "{keys:?} quits");
        }
    }
    fn check(cases: &[(&str, &str, &str)]) {
        for (before, keys, after) in cases {
            let mut app = draft(before);
            send(&mut app, keys);
            assert_eq!(marked(&app), *after, "{keys:?} in {before:?}");
            assert_eq!(app.focus, Focus::Input, "{keys:?}");
        }
    }

    #[test]
    fn motions_stop_on_characters_and_stay_in_their_line() {
        check(&[
            ("▮foo bar", "$", "foo ba▮r"),
            ("▮", "$", "▮"),
            ("foo ▮bar", "0", "▮foo bar"),
            ("  foo ▮bar", "^", "  ▮foo bar"),
            ("  ▮ ", "^", "  ▮ "),
            ("fo▮o\nbar", "l", "fo▮o\nbar"),
            ("foo\n▮bar", "h", "foo\n▮bar"),
            ("foo▮\nbar", "h", "fo▮o\nbar"),
            ("abcde▮f\nab", "j", "abcdef\na▮b"),
            ("ab\n▮\nab", "k", "▮ab\n\nab"),
            ("▮a\n  b\nc", "G", "a\n  b\n▮c"),
            ("  a\nb\n▮c", "gg", "  ▮a\nb\nc"),
            ("▮foo bar", "fb", "foo ▮bar"),
            ("foo ba▮r", "Ff", "▮foo bar"),
            ("▮foo bar\nz", "fz", "▮foo bar\nz"),
        ]);
    }

    #[test]
    fn words_follow_punctuation_lines_and_grapheme_clusters() {
        check(&[
            ("▮foo bar", "w", "foo ▮bar"),
            ("▮foo.bar", "w", "foo▮.bar"),
            ("foo ▮bar\n  baz", "w", "foo bar\n  ▮baz"),
            ("▮foo\n\nbar", "w", "foo\n▮\nbar"),
            ("▮foo\n\nbar", "ww", "foo\n\n▮bar"),
            ("foo ▮bar", "w", "foo ba▮r"),
            ("▮foo bar", "e", "fo▮o bar"),
            ("▮foo bar", "ee", "foo ba▮r"),
            ("fo▮o\n\n bar", "e", "foo\n\n ba▮r"),
            ("foo ba▮r \n", "e", "foo ba▮r \n"),
            ("foo bar▮", "b", "foo ▮bar"),
            ("foo ▮bar", "b", "▮foo bar"),
            ("foo\n\n▮bar", "b", "foo\n▮\nbar"),
            ("▮你好，世界", "w", "你好▮，世界"),
            ("▮你好，世界", "ww", "你好，▮世界"),
            ("▮a\u{301}b", "l", "a\u{301}▮b"),
            ("a\u{301}▮b", "h", "▮a\u{301}b"),
        ]);
    }

    #[test]
    fn insert_commands_start_typing_at_their_place() {
        check(&[
            ("f▮oo", "i", "f|oo"),
            ("f▮oo", "a", "fo|o"),
            ("fo▮o\nbar", "a", "foo|\nbar"),
            // Esc leaves the cursor after the text it just typed.
            ("foo▮\nbar", "a", "foo|\nbar"),
            ("▮foo\nbar", "A", "foo|\nbar"),
            ("  fo▮o", "I", "  |foo"),
            ("a▮a\nb", "o", "aa\n|\nb"),
            ("a▮a\nb", "O", "|\naa\nb"),
            ("▮foo", "A\u{1b}", "foo▮"),
            ("▮foo", "Abar", "foobar|"),
        ]);
    }

    #[test]
    fn deletion_takes_what_its_motion_covers() {
        check(&[
            ("a▮bc", "x", "a▮c"),
            ("ab▮c", "x", "a▮b"),
            ("abc▮", "x", "a▮b"),
            ("▮", "x", "▮"),
            ("▮\nb", "x", "▮\nb"),
            ("▮a\u{301}b", "x", "▮b"),
            ("foo ▮bar baz", "dw", "foo ▮baz"),
            ("foo ▮bar\n  baz", "dw", "foo▮ \n  baz"),
            ("▮\nfoo", "dw", "▮\nfoo"),
            ("▮foo bar", "de", "▮ bar"),
            ("▮a\n", "de", "▮\n"),
            ("foo ▮bar", "d$", "foo▮ "),
            ("foo ▮bar", "D", "foo▮ "),
            ("foo ▮bar", "d0", "▮bar"),
            ("foo bar▮", "db", "foo▮ "),
            ("a foo\n▮bar", "db", "a▮ \nbar"),
            ("foo\n▮bar", "db", "▮bar"),
            ("▮foo(bar)", "df(", "▮bar)"),
            ("foo(ba▮r)", "dF(", "foo▮r)"),
            ("foo b▮ar baz", "diw", "foo ▮ baz"),
            ("foo b▮ar baz", "daw", "foo ▮baz"),
            ("foo b▮ar", "daw", "fo▮o"),
            ("a▮b\u{4f60}好c d", "dl", "a▮\u{4f60}好c d"),
        ]);
    }

    #[test]
    fn line_deletion_keeps_the_neighbors() {
        check(&[
            ("a\n▮b\n  c", "dd", "a\n  ▮c"),
            ("a\n▮b", "dd", "▮a"),
            ("▮a", "dd", "▮"),
            ("▮", "dd", "▮"),
            ("a\n▮\nb", "dd", "a\n▮b"),
            ("a\n▮b\nc", "dj", "▮a"),
            ("a\n▮b\nc", "dk", "▮c"),
            ("a\n▮b", "dj", "a\n▮b"),
            ("▮a\nb", "dk", "▮a\nb"),
            ("a\n▮b\nc", "dG", "▮a"),
            ("a\n▮b\nc", "dgg", "▮c"),
        ]);
    }

    #[test]
    fn a_change_deletes_and_starts_typing() {
        check(&[
            ("▮foo bar", "cw", "| bar"),
            ("▮foo bar", "cwnew", "new| bar"),
            ("foo▮  bar", "cw", "foo|bar"),
            ("foo b▮ar baz", "ciw", "foo | baz"),
            ("foo ▮bar", "C", "foo |"),
            ("foo ▮bar", "c$", "foo |"),
            ("▮abc", "s", "|bc"),
            ("a\n  b▮b\nc", "cc", "a\n|\nc"),
            ("a▮a", "S", "|"),
            ("▮a\nb\nc", "cj", "|\nc"),
        ]);
    }

    #[test]
    fn yanking_copies_without_a_change() {
        for (before, keys, copied, after) in [
            ("foo b▮ar", "yiw", "bar", "foo ▮bar"),
            ("foo ▮bar", "y$", "bar", "foo ▮bar"),
            ("foo ba▮r", "y0", "foo ba", "▮foo bar"),
            ("a\n▮b b\nc", "yy", "b b", "a\n▮b b\nc"),
            ("a\n▮b\nc", "yj", "b\nc", "a\n▮b\nc"),
            ("a 你▮好\nb", "yb", "你", "a ▮你好\nb"),
        ] {
            let mut app = draft(before);
            send(&mut app, keys);
            assert_eq!(app.clipboard.as_deref(), Some(copied), "{keys}");
            assert_eq!(marked(&app), after, "{keys}");
            assert!(app.draft().history.undo.is_empty());
        }
        let mut app = draft("▮");
        send(&mut app, "yy");
        assert!(app.clipboard.is_none() && app.info.contains("Nothing"));
        let mut app = draft(&format!("▮{}", "a".repeat(1024 * 1024 + 1)));
        send(&mut app, "yy");
        assert!(app.clipboard.is_none() && app.info.contains("1 MiB"));
    }

    #[test]
    fn a_broken_off_command_changes_nothing() {
        for keys in [
            "d\u{1b}", "dz", "d ", "dq", "dp", "gz", "f\u{1b}", "yfz", "ciz", "dcw",
        ] {
            let mut app = draft("foo ▮bar\nbaz");
            send(&mut app, keys);
            let want = if keys == "dcw" {
                // The third key is a motion of its own again.
                "foo bar\n▮baz"
            } else {
                "foo ▮bar\nbaz"
            };
            assert_eq!(marked(&app), want, "{keys:?}");
            assert!(
                app.pending.is_empty() && app.shortcuts.is_none(),
                "{keys:?}"
            );
            assert_eq!(app.focus, Focus::Input, "{keys:?}");
        }
        // Enter completes no command, and must not send the draft instead.
        let mut app = draft("▮foo");
        send(&mut app, "d");
        assert_eq!(app.pending_keys(), "d");
        app.key(KeyEvent::new(Enter, KeyModifiers::NONE));
        assert!(
            app.info.is_empty() && app.pending.is_empty(),
            "{}",
            app.info
        );
        // Leaving the draft forgets the first half.
        send(&mut app, "d");
        app.key(KeyEvent::new(Char('k'), KeyModifiers::CONTROL));
        app.key(KeyEvent::new(Char('j'), KeyModifiers::CONTROL));
        send(&mut app, "d");
        assert_eq!(marked(&app), "▮foo");
    }

    #[test]
    fn undo_takes_back_one_command_or_one_typing_session() {
        check(&[
            ("foo ▮bar baz", "dwu", "foo ▮bar baz"),
            ("foo ▮bar baz", "dwxuu", "foo ▮bar baz"),
            ("foo ▮bar baz", "dwu\u{12}", "foo ▮baz"),
            ("▮foo", "Abar\u{1b}u", "fo▮o"),
            ("▮foo", "obar\u{1b}u", "▮foo"),
            ("▮foo bar", "cwnew\u{1b}u", "▮foo bar"),
            ("▮foo bar", "cwnew\u{1b}u\u{12}", "new▮ bar"),
            // A new change ends the way forward.
            ("▮abc", "xux\u{12}", "▮bc"),
            ("▮abc", "ddu", "▮abc"),
        ]);
        let mut app = draft("▮abc");
        send(&mut app, "u");
        assert_eq!(app.info, "Nothing to undo");
        send(&mut app, "\u{12}");
        assert_eq!(app.info, "Nothing to redo");
        assert_eq!(marked(&app), "▮abc");
        // Typing keeps Ctrl+R for itself, and history stays bounded.
        send(&mut app, "x");
        for _ in 0..STEPS + 5 {
            send(&mut app, "ia\u{1b}");
        }
        assert_eq!(app.draft().history.undo.len(), STEPS);
        send(&mut app, "u");
        send(&mut app, "i\u{12}");
        assert_eq!(app.draft().history.redo.len(), 1);
    }

    #[test]
    fn undo_restores_the_recipient_and_the_unconfirmed_send() {
        let mut app = draft("▮answer");
        let question = ("inbox/one/answer".to_owned(), json!({"questionId":"q"}));
        let sent = (question.0.clone(), json!({"requestId":"r","text":"answer"}));
        app.draft_mut().recipient = Some(question.clone());
        app.draft_mut().retry = Some(sent.clone());
        send(&mut app, "dd");
        assert!(app.draft().recipient.is_none() && app.draft().retry.is_none());
        send(&mut app, "inew\u{1b}");
        assert_eq!(app.draft().recipient.as_ref().unwrap().0, "mainstage/send");
        send(&mut app, "uu");
        assert_eq!(app.draft().text.lines(), ["answer"]);
        assert_eq!(app.draft().recipient, Some(question.clone()));
        assert_eq!(app.draft().retry, Some(sent));
        // The way forward leads back to the other text and its recipient.
        send(&mut app, "\u{12}\u{12}");
        assert_eq!(app.draft().text.lines(), ["new"]);
        assert_eq!(app.draft().recipient.as_ref().unwrap().0, "mainstage/send");
        // An explicit recipient starts over, so older text cannot reach it.
        send(&mut app, "dd");
        app.draft_mut().address(question.clone());
        send(&mut app, "u");
        assert_eq!(app.draft().text.lines(), [""]);
        assert_eq!(app.draft().recipient, Some(question));
    }

    #[test]
    fn a_change_keeps_the_visible_part_of_a_long_draft() {
        let text: Vec<_> = (0..40).map(|n| n.to_string().repeat(60)).collect();
        let mut app = draft(&format!("▮{}", text.join("\n")));
        let mut terminal =
            ratatui::Terminal::new(ratatui::backend::TestBackend::new(40, 30)).unwrap();
        let mut view = |app: &App| {
            terminal.draw(|f| crate::view::render(f, app)).unwrap();
            app.draft().text.scroll_offset()
        };
        send(&mut app, "G$");
        view(&app);
        send(&mut app, "kkhhh");
        let before = view(&app);
        assert!(before.0 > 0 && before.1 > 0);
        send(&mut app, "x");
        assert_eq!(view(&app), before);
        send(&mut app, "u");
        assert_eq!(view(&app), before);
    }
}
