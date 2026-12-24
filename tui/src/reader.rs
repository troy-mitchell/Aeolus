//! Transcript navigation. Positions count graphemes, never terminal cells.
use crate::theme::{ACCENT, CURSOR, OK};
use crate::transcript::{Message, Starts};
use ratatui::crossterm::event::KeyCode::{self, *};
use ratatui::prelude::*;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

type Pos = (usize, usize);
struct Row {
    message: Message,
    offset: usize,
    text: String,
    bytes: Vec<usize>,
    widths: Vec<u8>,
    wraps: Vec<usize>,
}
impl Row {
    fn width(&self, col: usize) -> usize {
        // Reserve one byte per grapheme. Measure unusually wide clusters
        // on demand instead of truncating their display width.
        match self.widths[col] {
            u8::MAX => self.at(col).width(),
            w => usize::from(w),
        }
    }
    fn rewrap(&mut self, width: usize) {
        self.wraps.clear();
        self.wraps.push(0);
        let mut x = 0;
        for col in 0..self.len() {
            let w = self.width(col);
            if x > 0 && x + w > width {
                self.wraps.push(col);
                x = 0;
            }
            x += w;
        }
    }
    fn len(&self) -> usize {
        self.bytes.len() - 1
    }
    fn at(&self, col: usize) -> &str {
        self.text
            .get(self.bytes[col]..self.bytes[(col + 1).min(self.len())])
            .unwrap_or_default()
    }
    fn last(&self) -> usize {
        self.len().saturating_sub(1)
    }
    fn class(&self, col: usize) -> u8 {
        class(self.at(col))
    }
}

pub(crate) fn class(symbol: &str) -> u8 {
    match symbol.chars().next() {
        None => 0,
        Some(c) if c.is_whitespace() => 0,
        Some(c) if c.is_alphanumeric() || c == '_' => 1,
        _ => 2,
    }
}

#[derive(Default, Clone, Copy)]
enum Viewport {
    // No cursor to restore until the reader has been focused.
    #[default]
    Unseen,
    // A resize can change the row number of the tail.
    Tail,
    Scrolled(usize),
}

#[derive(Default)]
pub struct Reader {
    pub(crate) layout: Option<crate::view::LayoutKey>,
    rows: Vec<Row>,
    // Cumulative visual heights, with a sentinel after the last row.
    starts: Vec<usize>,
    messages: Vec<usize>,
    bodies: Vec<(Message, usize, usize)>,
    pub(crate) painted_top: usize,
    cursor: Pos,
    anchor: Option<Pos>,
    linewise: bool,
    pending: String,
    viewport: Viewport,
    width: usize,
}
pub enum Action {
    Pass,
    Handled,
    Copy(String),
    Missing,
}

impl Reader {
    pub fn cancel(&mut self) {
        self.pending.clear();
        self.anchor = None;
    }
    pub(crate) fn selecting(&self) -> bool {
        self.anchor.is_some()
    }
    pub(crate) fn following(&self) -> bool {
        self.anchor.is_none() && !matches!(self.viewport, Viewport::Scrolled(_))
    }
    pub(crate) fn message(&self) -> Option<Message> {
        self.rows.get(self.cursor.0).map(|row| row.message)
    }
    // Pending answers move into history and detached subjects disappear.
    // Remap the two selection endpoints by durable address before sync
    // uses their row offsets. The common append-only case needs no scan.
    pub(crate) fn readdress(&mut self, old: &serde_json::Value, next: &serde_json::Value) {
        let cursor = self.cursor.0;
        let anchor = self.anchor.map(|pos| pos.0).filter(|&i| i != cursor);
        for pos in [Some(cursor), anchor].into_iter().flatten() {
            let Some(row) = self.rows.get_mut(pos) else {
                continue;
            };
            let (collection, index, set): (_, _, fn(usize) -> Message) = match row.message {
                Message::Prompt(i) => ("exchanges", i, Message::Prompt),
                Message::Card(i) => ("runs", i, Message::Card),
                Message::Run(i) => ("runs", i, Message::Run),
                Message::Entry(i) => ("entries", i, Message::Entry),
                Message::Excerpt(i) => ("entries", i, Message::Excerpt),
                _ => continue,
            };
            let prior = &old[collection][index];
            let Some(id) = prior["id"].as_str() else {
                continue;
            };
            let matches = |e: &serde_json::Value| {
                e["id"] == id && (collection != "entries" || e["subject"] == prior["subject"])
            };
            if !matches(&next[collection][index]) {
                row.message = crate::shell::items(&next[collection])
                    .iter()
                    .position(matches)
                    .map_or(Message::System, set);
                self.layout = None;
            }
        }
    }
    pub fn mode(&self) -> &str {
        if self.anchor.is_none() {
            "NORMAL"
        } else if self.linewise {
            "VISUAL LINE"
        } else {
            "VISUAL"
        }
    }
    pub fn pending(&self) -> &str {
        &self.pending
    }
    pub(crate) fn rewrap(&mut self, lines: &[Line<'_>], starts: &Starts, width: usize) {
        if self.width != width {
            self.sync(lines, starts, width);
            // Restore width-dependent formatting after the selection ends.
            self.layout = None;
        }
    }
    pub fn sync(&mut self, lines: &[ratatui::text::Line<'_>], starts: &Starts, width: usize) {
        // Navigation redraws an unchanged transcript. Reuse its grapheme index.
        if self.width == width
            && self.rows.len() == lines.len()
            && starts
                .iter()
                .all(|&(i, id)| self.rows[i].message == id && self.rows[i].offset == 0)
            && lines.iter().zip(&self.rows).all(|(line, row)| {
                let text = line.to_string();
                text.strip_prefix(' ').unwrap_or(&text) == row.text
            })
        {
            return;
        }
        // A ticking inline card changes only its own rows. Save the old
        // cursor height before moving unchanged grapheme indices across.
        let visual_y = |list: &[Row], (r, c): Pos| -> usize {
            list[..r].iter().map(|row| row.wraps.len()).sum::<usize>()
                + list[r].wraps.partition_point(|&v| v <= c)
                - 1
        };
        let old_y = (!self.rows.is_empty() && self.cursor.0 < self.rows.len())
            .then(|| visual_y(&self.rows, self.cursor));
        // Check the old tail before moving its wrap offsets to the new rows.
        let follow_summary = matches!(self.viewport, Viewport::Tail)
            && self.anchor.is_none()
            && self.message() == Some(Message::Summary)
            && self.cursor == self.row_end(self.bottom());
        let same_width = self.width == width;
        self.width = width;
        let mut marks = starts.iter().peekable();
        let mut current = (0, Message::System);
        let rows: Vec<_> = lines
            .iter()
            .enumerate()
            .map(|(i, l)| {
                if marks.peek().is_some_and(|m| m.0 == i) {
                    current = *marks.next().unwrap();
                }
                let mut text = l.to_string();
                if text.starts_with(' ') {
                    text.remove(0);
                }
                let mut row = Row {
                    message: current.1,
                    offset: i - current.0,
                    text,
                    bytes: vec![],
                    widths: vec![],
                    wraps: vec![],
                };
                // Sidebars change the wrap points but leave most logical
                // lines intact. Width-dependent Markdown can still change.
                if let Some(old) = self.rows.get_mut(i).filter(|old| old.text == row.text) {
                    row.bytes = std::mem::take(&mut old.bytes);
                    row.widths = std::mem::take(&mut old.widths);
                    row.wraps = std::mem::take(&mut old.wraps);
                    if same_width {
                        return row;
                    }
                } else {
                    for (idx, g) in row.text.grapheme_indices(true) {
                        row.bytes.push(idx);
                        row.widths.push(u8::try_from(g.width()).unwrap_or(u8::MAX));
                    }
                    row.bytes.push(row.text.len());
                }
                row.rewrap(width);
                row
            })
            .collect();
        // The daemon appends entries, but a late answer is displayed next to
        // its original prompt. Restore both ends relative to that message.
        let restore_exact = |(r, c): Pos| {
            let old = self.rows.get(r)?;
            let row = rows.iter().position(|n| {
                n.message == old.message && n.offset == old.offset && n.text == old.text
            })?;
            Some((row, c.min(rows[row].last())))
        };
        // Dynamic cards refresh elapsed times and lines in place. Keep an
        // unselected cursor anchored on the same card rather than jumping.
        let restore_card = |(r, c): Pos| {
            let old = self.rows.get(r)?;
            let other = match old.message {
                Message::Card(i) => Message::Run(i),
                Message::Run(i) => Message::Card(i),
                Message::Excerpt(i) => Message::Entry(i),
                Message::Entry(i) => Message::Excerpt(i),
                Message::Prompt(i) => Message::Prompt(i),
                Message::Summary => Message::Summary,
                _ => return None,
            };
            let mut best = None;
            for (idx, n) in rows.iter().enumerate() {
                if n.message == old.message || n.message == other {
                    best = Some((idx, c.min(n.last())));
                    if n.offset == old.offset {
                        return best;
                    }
                }
            }
            best
        };
        let anchor = self.anchor.and_then(restore_exact);
        let cursor = match self.viewport {
            Viewport::Tail if follow_summary => None,
            Viewport::Unseen => None,
            _ => restore_exact(self.cursor).or_else(|| {
                if self.anchor.is_none() {
                    restore_card(self.cursor)
                } else {
                    None
                }
            }),
        };
        let adjusted_viewport = match (self.viewport, old_y, cursor) {
            (Viewport::Scrolled(top), Some(before), Some(pos)) => {
                let after = visual_y(&rows, pos);
                let delta = after as isize - before as isize;
                Some(Viewport::Scrolled(top.saturating_add_signed(delta)))
            }
            _ => None,
        };
        self.starts.clear();
        self.starts.push(0);
        let mut y = 0;
        for row in &rows {
            y += row.wraps.len();
            self.starts.push(y);
        }
        self.messages.clear();
        self.bodies.clear();
        let mut row = 0;
        for group in rows.chunk_by(|a, b| a.message == b.message) {
            self.messages.push(row);
            let message = group[0].message;
            if matches!(message, Message::Entry(_) | Message::Preview(_))
                && let Some(last) = group.iter().rposition(|r| !r.text.trim().is_empty())
                && last > 0
            {
                self.bodies
                    .push((message, self.starts[row], self.starts[row + last + 1]));
            }
            row += group.len();
        }
        self.rows = rows;
        if let Some(pos) = cursor {
            self.cursor = pos;
            self.anchor = anchor;
            if let Some(vp) = adjusted_viewport {
                self.viewport = vp;
            }
        } else {
            self.cancel();
            self.cursor = if follow_summary {
                self.row_end(self.bottom())
            } else {
                self.end()
            };
            self.viewport = Viewport::Unseen;
        }
    }
    pub(crate) fn locate(&mut self, message: Message) -> bool {
        let Some(index) = self.rows.iter().position(|row| row.message == message) else {
            return false;
        };
        self.cancel();
        self.cursor = (index, 0);
        let top = self.starts[index];
        self.viewport = Viewport::Scrolled(top);
        true
    }
    // Keep the selected text in place when the details fit alongside it.
    // For a long reply, reveal the start of its details in one keystroke.
    pub(crate) fn reveal_run(&mut self, run: usize, height: usize) {
        let target = Message::Run(run);
        let Some(first) = self.rows.iter().position(|row| row.message == target) else {
            return;
        };
        let end = first
            + self.rows[first..]
                .iter()
                .take_while(|row| row.message == target)
                .count();
        let top = self.starts[end].saturating_sub(height);
        if self.cursor.0 < first && self.starts[self.cursor.0] >= top {
            if let Viewport::Scrolled(row) = self.viewport {
                self.viewport = Viewport::Scrolled(row.max(top));
            }
        } else {
            self.locate(target);
        }
    }
    fn end(&self) -> Pos {
        // Prefer the last reply for copy and selection while the trailing
        // activity still fits on screen. Navigation can enter the card.
        let r = self
            .rows
            .iter()
            .rposition(|r| !r.text.is_empty() && r.message != Message::Summary)
            .unwrap_or_else(|| self.bottom());
        self.row_end(r)
    }
    fn row_end(&self, r: usize) -> Pos {
        (
            r,
            self.rows
                .get(r)
                .and_then(|row| row.wraps.last())
                .copied()
                .unwrap_or(0),
        )
    }
    fn bottom(&self) -> usize {
        // G, j and Down share the same last selectable line. A single
        // collapsed heading leaves the reply available to yy. Additional
        // card rows must remain reachable even in a narrow preview.
        self.rows
            .iter()
            .rposition(|r| !r.text.is_empty() && (r.message != Message::Summary || r.offset > 0))
            .or_else(|| self.rows.iter().rposition(|r| !r.text.is_empty()))
            .unwrap_or_default()
    }
    fn selection(&self) -> Option<(Pos, Pos)> {
        let a = self.anchor?;
        let mut start = a.min(self.cursor);
        let mut end = a.max(self.cursor);
        if self.linewise {
            start.1 = 0;
            end.1 = self.rows[end.0].last();
        }
        Some((start, end))
    }
    fn copy(&self, start: Pos, end: Pos) -> Action {
        let mut out = String::new();
        for (i, row) in self.rows.iter().enumerate().take(end.0 + 1).skip(start.0) {
            let from = if i == start.0 { start.1 } else { 0 };
            let to = if i == end.0 {
                (end.1 + 1).min(row.len())
            } else {
                row.len()
            };
            if i > start.0 {
                out.push('\n');
            }
            out.push_str(&row.text[row.bytes[from]..row.bytes[to]]);
        }
        if out.is_empty() {
            Action::Missing
        } else {
            Action::Copy(out)
        }
    }
    fn object(&self, kind: char, around: bool) -> Option<(Pos, Pos)> {
        let (r, c) = self.cursor;
        let row = &self.rows[r];
        if matches!(kind, 'w' | 'W') {
            let class = |i| {
                if kind == 'W' {
                    row.class(i).min(1)
                } else {
                    row.class(i)
                }
            };
            let mut a = c;
            let mut b = c;
            while a > 0 && class(a - 1) == class(c) {
                a -= 1;
            }
            while b < row.last() && class(b + 1) == class(c) {
                b += 1;
            }
            if around {
                while b < row.last() && row.class(b + 1) == 0 {
                    b += 1;
                }
            }
            return Some(((r, a), (r, b)));
        }
        let (left, right) = match kind {
            '(' | ')' | 'b' => ("(", ")"),
            '[' | ']' => ("[", "]"),
            '{' | '}' | 'B' => ("{", "}"),
            '<' | '>' => ("<", ">"),
            '"' => ("\"", "\""),
            '\'' => ("'", "'"),
            '`' => ("`", "`"),
            _ => return None,
        };
        let mut stack = vec![];
        let mut next: Option<(Pos, Pos)> = None;
        let first = (0..r)
            .rev()
            .take_while(|&i| self.rows[i].message == row.message)
            .last()
            .unwrap_or(r);
        for (i, line) in self
            .rows
            .iter()
            .enumerate()
            .skip(first)
            .take_while(|(_, l)| l.message == row.message)
        {
            let mut escape = false;
            for col in 0..line.len() {
                let ch = line.at(col);
                if escape {
                    escape = false;
                    continue;
                }
                if ch == "\\" {
                    escape = true;
                    continue;
                }
                if ch == left && (left != right || stack.is_empty()) {
                    stack.push((i, col));
                } else if ch == right
                    && let Some(a) = stack.pop()
                {
                    let b = (i, col);
                    let range = if around {
                        (a, b)
                    } else {
                        if a.0 == i && a.1 + 1 == col {
                            continue;
                        }
                        // End is inclusive. A closing delimiter in column zero
                        // contributes no text to the inner range.
                        let end = if col == 0 {
                            (i - 1, self.rows[i - 1].last())
                        } else {
                            (i, col - 1)
                        };
                        ((a.0, a.1 + 1), end)
                    };
                    if a <= self.cursor && self.cursor <= b {
                        return Some(range);
                    }
                    if a > self.cursor && a.0 == r && next.is_none_or(|(start, _)| range.0 < start)
                    {
                        next = Some(range);
                    }
                }
            }
            if left == right {
                stack.clear();
            }
        }
        next
    }
    // Use the same visible groups as selection and copy. A wrapped row
    // never creates another jump target, even in a very long reply.
    fn jump_message(&mut self, forward: bool) -> Action {
        if self.anchor.is_some() {
            return Action::Handled;
        }
        let next = self.messages.partition_point(|&row| row <= self.cursor.0);
        let target = if forward {
            Some(next)
        } else {
            next.checked_sub(2)
        };
        if let Some(&row) = target.and_then(|index| self.messages.get(index)) {
            self.cursor = (row, 0);
            self.viewport = Viewport::Scrolled(self.starts[row]);
        }
        Action::Handled
    }
    fn down(&mut self, forward: bool) -> Action {
        let (r, c) = self.cursor;
        let row = &self.rows[r];
        let segment = row.wraps.partition_point(|&v| v <= c) - 1;
        let offset = c - row.wraps[segment];
        let (target, part) = if forward {
            if segment + 1 < row.wraps.len() {
                (r, segment + 1)
            } else if r < self.bottom() {
                (r + 1, 0)
            } else {
                return Action::Handled;
            }
        } else if segment > 0 {
            (r, segment - 1)
        } else if r > 0 {
            (r - 1, self.rows[r - 1].wraps.len() - 1)
        } else {
            return Action::Handled;
        };
        let dest = &self.rows[target];
        let last = dest
            .wraps
            .get(part + 1)
            .copied()
            .unwrap_or(dest.len())
            .saturating_sub(1);
        self.cursor = (target, (dest.wraps[part] + offset).min(last));
        Action::Handled
    }
    pub fn key(&mut self, key: KeyCode) -> Action {
        if self.rows.is_empty() {
            return Action::Pass;
        }
        let (r, c) = self.cursor;
        let row = &self.rows[r];
        let pending = std::mem::take(&mut self.pending);
        if !pending.is_empty() {
            match (pending.as_str(), key) {
                (_, Esc) => self.cancel(),
                ("g", Char('g')) => self.cursor = (0, 0),
                ("y", Char('$')) => return self.copy((r, c), (r, row.last())),
                ("y", Char('0')) if c > 0 => return self.copy((r, 0), (r, c - 1)),
                ("y", Char('y')) => return self.copy((r, 0), (r, row.last())),
                ("y", Char(ch @ ('i' | 'a'))) => self.pending = format!("y{ch}"),
                ("yi" | "ya" | "i" | "a", Char(kind)) => {
                    let Some((a, b)) = self.object(kind, pending.ends_with('a')) else {
                        return Action::Missing;
                    };
                    if pending.starts_with('y') {
                        return self.copy(a, b);
                    }
                    self.anchor = Some(a);
                    self.cursor = b;
                    self.linewise = false;
                }
                ("f" | "F", Char(ch)) => {
                    let target = ch.to_string();
                    let found = if pending == "f" {
                        (c + 1..row.len()).find(|&i| row.at(i) == target)
                    } else {
                        (0..c).rev().find(|&i| row.at(i) == target)
                    };
                    if let Some(col) = found {
                        self.cursor.1 = col;
                    }
                }
                _ => return Action::Missing,
            }
            return Action::Handled;
        }
        match key {
            Char('J' | 'K') => return self.jump_message(key == Char('J')),
            Char('j') | Down => return self.down(true),
            Char('k') | Up => return self.down(false),
            Char('h') | Left => self.cursor.1 = c.saturating_sub(1),
            Char('l') | Right => self.cursor.1 = (c + 1).min(row.last()),
            Char('0') | Home => self.cursor.1 = 0,
            Char('$') | End => self.cursor.1 = row.last(),
            Char('G') => {
                self.cursor = self.row_end(self.bottom());
                self.viewport = Viewport::Tail;
            }
            Char('w' | 'b' | 'e') => {
                let mut i = c;
                if key == Char('b') {
                    i = i.saturating_sub(1);
                    while i > 0 && row.class(i) == 0 {
                        i -= 1;
                    }
                    while i > 0 && row.class(i - 1) == row.class(i) {
                        i -= 1;
                    }
                } else if key == Char('w') {
                    while i < row.last() && row.class(i) == row.class(c) {
                        i += 1;
                    }
                    while i < row.last() && row.class(i) == 0 {
                        i += 1;
                    }
                } else {
                    i = (i + 1).min(row.last());
                    while i < row.last() && row.class(i) == 0 {
                        i += 1;
                    }
                    while i < row.last() && row.class(i + 1) == row.class(i) {
                        i += 1;
                    }
                }
                self.cursor.1 = i;
            }
            Char('v' | 'V') => {
                let linewise = key == Char('V');
                if self.anchor.is_some() && self.linewise == linewise {
                    self.cancel();
                } else {
                    self.anchor.get_or_insert(self.cursor);
                    self.linewise = linewise;
                }
            }
            Char('y') if self.anchor.is_some() => {
                let (a, b) = self.selection().unwrap();
                self.cancel();
                self.cursor = (a.0, a.1.min(self.rows[a.0].last()));
                return self.copy(a, b);
            }
            Char(ch @ ('i' | 'a')) if self.anchor.is_some() => self.pending.push(ch),
            Char(ch @ ('y' | 'g' | 'f' | 'F')) => self.pending.push(ch),
            Esc if self.anchor.is_some() => self.cancel(),
            _ => return Action::Pass,
        }
        Action::Handled
    }
}

impl Reader {
    fn viewport_top(&mut self, height: usize, focused: bool) -> usize {
        let total = *self.starts.last().unwrap_or(&0);
        let tail = total.saturating_sub(height);
        let (r, c) = self.cursor;
        let cursor_y = self.starts[r] + self.rows[r].wraps.partition_point(|&v| v <= c) - 1;
        if !focused {
            // Keep a scrolled transcript anchored while writing. Follow new
            // replies only from the tail, including on return to the reader.
            if let Viewport::Scrolled(top) = self.viewport {
                return top.min(tail);
            }
            if cursor_y < tail && self.anchor.is_none() {
                self.cursor = self.end();
            }
            return tail;
        }
        // A tall or newly extended summary may hide the last reply. At
        // the tail keep the cursor visible without pulling history back.
        if cursor_y < tail
            && self.following()
            && self.cursor == self.end()
            && self.cursor.0 < self.bottom()
        {
            self.cursor = self.row_end(self.bottom());
            self.viewport = Viewport::Tail;
            return tail;
        }
        let top = match self.viewport {
            Viewport::Scrolled(row) => row.min(tail),
            _ => tail,
        }
        .clamp((cursor_y + 1).saturating_sub(height), cursor_y);
        self.viewport = if top == tail {
            Viewport::Tail
        } else {
            Viewport::Scrolled(top)
        };
        top
    }
    // Report the visible interval of each original message, excluding
    // trailing separators. Off-screen rows never count as read.
    pub(crate) fn displayed_entries(&self, area: Rect) -> Vec<(Message, usize, usize, usize)> {
        if area.width < 3 || area.height < 2 || self.anchor.is_some() {
            return vec![];
        }
        let top = self.painted_top;
        let bottom = top + usize::from(area.height);
        let first = self.bodies.partition_point(|&(_, _, end)| end <= top);
        self.bodies[first..]
            .iter()
            .take_while(|&&(_, start, _)| start < bottom)
            .map(|&(id, start, end)| {
                (
                    id,
                    top.saturating_sub(start),
                    bottom.min(end) - start,
                    end - start,
                )
            })
            .collect()
    }
    pub fn paint(
        &mut self,
        f: &mut Frame,
        area: Rect,
        lines: &[Line<'_>],
        focused: bool,
        marker: Color,
    ) {
        if area.is_empty() {
            return;
        }
        let height = usize::from(area.height);
        let top = self.viewport_top(height, focused);
        self.painted_top = top;
        let cursor = focused.then_some(self.cursor);
        let current = cursor.map(|(r, _)| self.rows[r].message);
        let selection = cursor.and_then(|_| self.selection());
        let first = self.starts.partition_point(|y| *y <= top).saturating_sub(1);
        let mut y = top;
        for (i, (line, row)) in lines.iter().zip(&self.rows).enumerate().skip(first) {
            if y >= top + height {
                break;
            }
            let active = Some(row.message) == current;
            let heading = active
                && row.offset == 0
                && matches!(
                    row.message,
                    Message::Prompt(_)
                        | Message::Entry(_)
                        | Message::Excerpt(_)
                        | Message::Input(_)
                        | Message::Preview(_)
                );
            let skip = top.saturating_sub(self.starts[i]);
            // Start at the indexed grapheme, including for a single very long
            // logical line. Spans contain one extra reader margin byte.
            let margin = usize::from(
                line.spans
                    .iter()
                    .find(|s| !s.content.is_empty())
                    .is_some_and(|s| s.content.starts_with(' ')),
            );
            let mut spans = line.spans.iter();
            let mut span_end = 0;
            let mut base = line.style;
            for (part, &start) in row.wraps.iter().enumerate().skip(skip) {
                let end = row.wraps.get(part + 1).copied().unwrap_or(row.len());
                if y >= top + height {
                    return;
                }
                // Use the same grapheme boundaries as movement and copying.
                // Rebuilding a widget per glyph would segment and measure the
                // entire viewport again on every cursor motion.
                let rect = Rect::new(area.x, area.y + (y - top) as u16, area.width, 1);
                let buf = f.buffer_mut();
                // The existing margin stays visible when the heading has
                // scrolled out. Leave body spans and unused cells untouched.
                buf[(rect.x, rect.y)]
                    .set_symbol(if active { "▎" } else { " " })
                    .set_fg(if active { marker } else { Color::Reset });
                let mut x = rect.x + 1;
                for col in start..end {
                    let offset = row.bytes[col] + margin;
                    while span_end <= offset {
                        let Some(span) = spans.next() else { break };
                        span_end += span.content.len();
                        base = line.style.patch(span.style);
                        if heading {
                            base = base.bold();
                            // Accent ordinary replies. Keep the original
                            // warning, error and delivery state colors.
                            if base.fg == Some(OK) {
                                base = base.fg(ACCENT);
                            }
                        }
                    }
                    let symbol = row.at(col);
                    let width = row.width(col) as u16;
                    if width == 0 || symbol.chars().any(char::is_control) {
                        continue;
                    }
                    if width > rect.right().saturating_sub(x) {
                        break;
                    }
                    let mut style = base;
                    if Some((i, col)) == cursor {
                        style = style.bg(CURSOR).fg(Color::Rgb(0x1a, 0x1b, 0x26));
                    } else if selection.is_some_and(|(a, b)| a <= (i, col) && (i, col) <= b) {
                        style = style.bg(ACCENT).fg(Color::Black);
                    }
                    buf[(x, rect.y)].set_symbol(symbol).set_style(style);
                    for hidden in x + 1..x + width {
                        buf[(hidden, rect.y)].reset();
                    }
                    x += width;
                }
                if x < rect.right() && row.len() == 0 && cursor == Some((i, 0)) {
                    buf[(x, rect.y)].set_symbol(" ").set_bg(CURSOR);
                }
                y += 1;
            }
        }
    }
}

#[test]
fn empty_row_has_no_word_class() {
    let mut reader = Reader::default();
    reader.sync(&[Line::default()], &vec![], 10);
    assert_eq!(reader.rows[0].class(0), 0);
}

#[test]
fn indexed_view_starts_inside_a_styled_wide_row() {
    let mut reader = Reader::default();
    let lines = vec![Line::from(vec![
        Span::raw(" "),
        Span::raw("表".repeat(2000)),
        Span::raw("tail").red(),
    ])];
    reader.sync(&lines, &vec![(0, Message::Entry(0))], 8);
    assert_eq!(reader.starts, vec![0, 501]);
    let mut t = ratatui::Terminal::new(ratatui::backend::TestBackend::new(9, 2)).unwrap();
    t.draw(|f| reader.paint(f, f.area(), &lines, false, crate::theme::OK))
        .unwrap();
    let b = t.backend().buffer();
    assert_eq!(b[(1, 0)].symbol(), "表");
    assert_eq!(b[(1, 1)].symbol(), "t");
    assert_eq!(b[(1, 1)].fg, Color::Red);
}

#[test]
fn a_progress_tick_and_resize_reuse_long_text_indices() {
    let mut reader = Reader::default();
    let mut lines = vec![Line::from("表".repeat(2000)), Line::from("Running 1s")];
    let marks = vec![(0, Message::Entry(1)), (1, Message::Card(2))];
    reader.sync(&lines, &marks, 8);
    let bytes = reader.rows[0].bytes.as_ptr();
    let widths = reader.rows[0].widths.as_ptr();
    let wraps = reader.rows[0].wraps.as_ptr();
    lines[1] = Line::from("Running 2s");
    reader.sync(&lines, &marks, 8);
    assert_eq!(reader.rows[0].bytes.as_ptr(), bytes);
    assert_eq!(reader.rows[0].wraps.as_ptr(), wraps);
    assert_eq!(reader.rows[1].text, "Running 2s");
    assert_eq!(reader.starts[1], 500);
    reader.sync(&lines, &marks, 16);
    assert_eq!(reader.rows[0].bytes.as_ptr(), bytes);
    assert_eq!(reader.rows[0].widths.as_ptr(), widths);
    assert_eq!(reader.starts[1], 250);
    lines[1] = Line::from("界界界");
    reader.sync(&lines, &marks, 5);
    assert_eq!(reader.rows[1].wraps, [0, 2]);
    assert_eq!(reader.rows[1].bytes, [0, 3, 6, 9]);
    assert_eq!(reader.starts[1], 1000);
}

#[test]
fn wrapped_wide_selection_uses_the_same_clusters_for_styles_and_copy() {
    let mut reader = Reader::default();
    let lines = vec![Line::from(vec![
        Span::raw(" "),
        "界".red(),
        "a".green(),
        "\u{301}b".blue(),
        "终".yellow(),
    ])];
    reader.sync(&lines, &vec![(0, Message::Entry(0))], 4);
    reader.cursor = (0, 0);
    reader.viewport_top(2, true);
    reader.key(Char('v'));
    reader.key(Char('j'));
    reader.sync(&lines, &vec![(0, Message::Entry(0))], 6);
    assert_eq!(reader.rows[0].wraps, [0]);
    reader.sync(&lines, &vec![(0, Message::Entry(0))], 4);
    assert_eq!(reader.rows[0].wraps, [0, 3]);
    let mut t = ratatui::Terminal::new(ratatui::backend::TestBackend::new(5, 2)).unwrap();
    t.draw(|f| reader.paint(f, f.area(), &lines, true, crate::theme::OK))
        .unwrap();
    let b = t.backend().buffer();
    assert_eq!(b[(1, 0)].symbol(), "界");
    assert_eq!(b[(1, 0)].bg, ACCENT);
    assert_eq!(b[(2, 0)].symbol(), " ");
    assert_eq!(b[(3, 0)].symbol(), "a\u{301}");
    assert_eq!(b[(4, 0)].symbol(), "b");
    assert_eq!(b[(1, 1)].symbol(), "终");
    assert_eq!(b[(1, 1)].bg, CURSOR);
    assert!(matches!(reader.key(Char('y')),Action::Copy(s) if s=="界a\u{301}b终"));
    t.draw(|f| reader.paint(f, f.area(), &lines, false, crate::theme::OK))
        .unwrap();
    let b = t.backend().buffer();
    assert_eq!(b[(3, 0)].fg, Color::Green);
    assert_eq!(b[(4, 0)].fg, Color::Blue);
    assert_eq!(b[(1, 1)].fg, Color::Yellow);
}

#[test]
fn jump_between_visible_messages_skips_wraps_and_preserves_selection() {
    let mut reader = Reader::default();
    let mut lines = vec![Line::from("first"), Line::from("表".repeat(3000))];
    lines.extend((0..500).map(|_| Line::from("long message")));
    lines.push(Line::from("card"));
    let marks = vec![
        (0, Message::Prompt(0)),
        (2, Message::Entry(2)),
        (502, Message::Card(1)),
    ];
    reader.sync(&lines, &marks, 12);
    reader.key(Char('K'));
    assert_eq!(reader.cursor, (2, 0));
    assert_eq!(reader.viewport_top(5, true), reader.starts[2]);
    reader.key(Char('j'));
    assert_eq!(reader.cursor, (3, 0));
    reader.key(Char('v'));
    reader.key(Char('J'));
    assert_eq!(reader.cursor, (3, 0));
    assert_eq!(reader.mode(), "VISUAL");
    reader.key(Esc);
    reader.key(Char('K'));
    reader.key(Char('K'));
    assert_eq!(reader.cursor, (0, 0));
    reader.key(Char('j'));
    reader.key(Char('J'));
    assert_eq!(reader.cursor, (2, 0));
    reader.sync(&lines, &marks, 24);
    reader.key(Char('J'));
    reader.key(Char('J'));
    assert_eq!(reader.cursor, (502, 0));
}

#[test]
fn a_collapsed_heading_keeps_the_last_reply_selected_for_copy() {
    let mut reader = Reader::default();
    let mut lines = vec![
        Line::from(" You"),
        Line::from(" Latest reply"),
        Line::default(),
        Line::from(" Completed · Enter to expand"),
    ];
    let marks = vec![(0, Message::Entry(0)), (3, Message::Summary)];
    for width in [8, 80] {
        reader.sync(&lines, &marks, width);
        for key in [Char('G'), Char('j'), Char('j'), Down, Char('y')] {
            reader.key(key);
        }
        assert!(matches!(reader.key(Char('y')), Action::Copy(s) if s == "Latest reply"));
        assert_eq!(reader.message(), Some(Message::Entry(0)));
        lines.push(Line::from(" Checking results"));
        reader.sync(&lines, &marks, width);
        reader.key(Char('G'));
        reader.viewport_top(4, true);
        assert_eq!(reader.message(), Some(Message::Summary));
        lines.pop();
        reader.sync(&lines, &marks, width);
        assert_eq!(reader.message(), Some(Message::Entry(0)));
    }
}

#[test]
fn reader_can_reach_every_line_below_a_switch_notice() {
    let mut reader = Reader::default();
    let mut lines = vec![
        Line::from("old reply ".repeat(120)),
        Line::from("Delegation turned off"),
        Line::default(),
        Line::from("Architect"),
        Line::from("Subagents"),
    ];
    let marks = vec![
        (0, Message::Entry(0)),
        (1, Message::Entry(1)),
        (3, Message::Summary),
    ];
    reader.sync(&lines, &marks, 12);
    reader.locate(Message::Entry(0));
    reader.viewport_top(4, true);
    lines.extend((1..=4).map(|n| Line::from(format!("Child {n} is checking results"))));
    reader.sync(&lines, &marks, 12);
    assert_eq!(reader.viewport_top(4, true), 0);
    for key in [Char('G'), Down, Char('j')] {
        reader.locate(Message::Entry(1));
        for _ in 0..48 {
            reader.key(key);
        }
        reader.viewport_top(4, true);
        assert_eq!(reader.message(), Some(Message::Summary));
        assert_eq!(
            reader.viewport_top(4, true) + 4,
            *reader.starts.last().unwrap()
        );
        assert!(reader.following());
    }
    lines.push(Line::from("Checking current results"));
    reader.sync(&lines, &marks, 12);
    assert_eq!(
        reader.viewport_top(4, true) + 4,
        *reader.starts.last().unwrap()
    );
    reader.locate(Message::Summary);
    let top = reader.viewport_top(3, true);
    lines[3] = Line::from("Architect 1s");
    reader.sync(&lines, &marks, 12);
    assert_eq!(reader.viewport_top(3, true), top);
    assert_eq!(reader.message(), Some(Message::Summary));
}
