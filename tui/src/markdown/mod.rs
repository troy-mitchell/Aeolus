mod emphasis;
mod summary;
#[cfg(test)]
mod tests;
mod wrap;

use self::emphasis::{JOINER, loosen};
pub(crate) use self::emphasis::{emphasis, plain, unmarked};
pub(crate) use self::summary::{flatten, headline, summary};
pub(crate) use self::wrap::wrap_line;
#[cfg(test)]
pub use self::wrap::wrap_plain;
pub use self::wrap::wrap_plain_limited;
use self::wrap::{
    fit_columns, fit_line_to_width, fragments_width, longest_unbreakable_run, truncate,
    wrap_fragments,
};

use pulldown_cmark::{Alignment, CodeBlockKind, Event, Options, Parser, Tag, TagEnd};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use unicode_width::UnicodeWidthStr;

use crate::theme::Theme;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Fragment {
    pub(super) text: String,
    pub(super) style: Style,
}

#[derive(Clone, Copy)]
pub(super) struct StyledChar {
    pub(super) character: char,
    pub(super) style: Style,
}

struct Table {
    alignments: Vec<Alignment>,
    header: Vec<Vec<Fragment>>,
    rows: Vec<Vec<Vec<Fragment>>>,
    in_header: bool,
    current_row: Vec<Vec<Fragment>>,
    current_cell: Vec<Fragment>,
}

impl Table {
    fn new(alignments: Vec<Alignment>) -> Self {
        Self {
            alignments,
            header: Vec::new(),
            rows: Vec::new(),
            in_header: false,
            current_row: Vec::new(),
            current_cell: Vec::new(),
        }
    }

    fn finish_cell(&mut self) {
        let cell = std::mem::take(&mut self.current_cell);
        self.current_row.push(cell);
    }

    fn finish_row(&mut self) {
        let row = std::mem::take(&mut self.current_row);
        if self.in_header {
            self.header = row;
            self.in_header = false;
        } else {
            self.rows.push(row);
        }
    }

    fn normalize(&mut self) -> usize {
        let cols = self
            .header
            .len()
            .max(self.alignments.len())
            .max(self.rows.iter().map(Vec::len).max().unwrap_or(0));
        self.alignments.resize(cols, Alignment::None);
        self.header.resize_with(cols, Vec::new);
        for row in &mut self.rows {
            row.resize_with(cols, Vec::new);
        }
        cols
    }
}

struct Renderer<'a> {
    theme: &'a Theme,
    width: usize,
    lines: Vec<Line<'static>>,
    current: Vec<Fragment>,
    styles: Vec<Style>,
    lists: Vec<Option<u64>>,
    prefix: String,
    quote_depth: usize,
    code: Option<(String, String)>,
    table: Option<Table>,
    blank_after_table: bool,
    logical: bool,
}

impl<'a> Renderer<'a> {
    fn new(width: usize, theme: &'a Theme) -> Self {
        Self {
            theme,
            width,
            lines: Vec::new(),
            current: Vec::new(),
            styles: vec![Style::new().fg(theme.fg)],
            lists: Vec::new(),
            prefix: String::new(),
            quote_depth: 0,
            code: None,
            table: None,
            blank_after_table: false,
            logical: false,
        }
    }

    fn active_fragments(&mut self) -> &mut Vec<Fragment> {
        if let Some(table) = &mut self.table {
            &mut table.current_cell
        } else {
            &mut self.current
        }
    }

    fn push_blank_line(&mut self) {
        if self.quote_depth == 0 {
            self.lines.push(Line::default());
        } else {
            let spans = (0..self.quote_depth)
                .map(|_| Span::styled("▎ ", Style::new().fg(self.theme.muted)))
                .collect::<Vec<_>>();
            self.lines
                .push(fit_line_to_width(Line::from(spans), self.width));
        }
    }

    fn push_blank_if_needed(&mut self) {
        if self.blank_after_table {
            self.blank_after_table = false;
            self.push_blank_line();
        }
    }

    fn style(&self) -> Style {
        self.styles.last().copied().unwrap_or_default()
    }

    fn push_style(&mut self, style: Style) {
        self.styles.push(style);
    }

    fn pop_style(&mut self) {
        if self.styles.len() > 1 {
            self.styles.pop();
        }
    }

    fn text(&mut self, text: &str) {
        let text = &text.replace(JOINER, "");
        if let Some((_, code)) = &mut self.code {
            code.push_str(text);
            return;
        }
        let text = text.replace(['\n', '\r'], " ");
        if text.is_empty() {
            return;
        }
        let style = self.style();
        let target = self.active_fragments();
        if let Some(last) = target.last_mut()
            && last.style == style
        {
            last.text.push_str(&text);
        } else {
            target.push(Fragment { text, style });
        }
    }

    fn flush(&mut self) {
        if self.current.is_empty() {
            return;
        }
        self.push_blank_if_needed();
        let quote = "▎ ".repeat(self.quote_depth);
        let decoration_width =
            UnicodeWidthStr::width(quote.as_str()) + UnicodeWidthStr::width(self.prefix.as_str());
        let body_width = self.width.saturating_sub(decoration_width).max(1);
        let continuation = " ".repeat(UnicodeWidthStr::width(self.prefix.as_str()));
        let rows = if self.logical {
            vec![std::mem::take(&mut self.current)]
        } else {
            wrap_fragments(&self.current, body_width)
        };
        for (index, fragments) in rows.into_iter().enumerate() {
            let mut spans = Vec::new();
            for _ in 0..self.quote_depth {
                spans.push(Span::styled("▎ ", Style::new().fg(self.theme.muted)));
            }
            let prefix = if index == 0 {
                self.prefix.clone()
            } else {
                continuation.clone()
            };
            if !prefix.is_empty() {
                spans.push(Span::styled(prefix, Style::new().fg(self.theme.muted)));
            }
            spans.extend(
                fragments
                    .into_iter()
                    .map(|fragment| Span::styled(fragment.text, fragment.style)),
            );
            self.lines.push(Line::from(spans));
        }
        self.current.clear();
    }

    fn finish_code(&mut self) {
        let Some((language, code)) = self.code.take() else {
            return;
        };
        self.push_blank_if_needed();
        if !language.is_empty() {
            let tag = truncate(&format!(" {language} "), self.width);
            let padding = self
                .width
                .saturating_sub(UnicodeWidthStr::width(tag.as_str()));
            self.lines.push(Line::from(vec![
                Span::styled(
                    tag,
                    Style::new()
                        .fg(self.theme.muted)
                        .bg(self.theme.surface)
                        .add_modifier(Modifier::DIM),
                ),
                Span::styled(" ".repeat(padding), Style::new().bg(self.theme.surface)),
            ]));
        }
        for source in code.trim_end_matches('\n').split('\n') {
            let fragment = Fragment {
                text: format!("  {}", source.replace('\t', "    ")),
                style: Style::new().fg(self.theme.fg).bg(self.theme.surface),
            };
            if self.logical {
                self.lines
                    .push(Line::from(Span::styled(fragment.text, fragment.style)));
                continue;
            }
            for row in wrap_fragments(&[fragment], self.width.max(1)) {
                let mut spans = row
                    .into_iter()
                    .map(|fragment| Span::styled(fragment.text, fragment.style))
                    .collect::<Vec<_>>();
                let used = spans.iter().map(|span| span.width()).sum::<usize>();
                spans.push(Span::styled(
                    " ".repeat(self.width.saturating_sub(used)),
                    Style::new().bg(self.theme.surface),
                ));
                self.lines.push(Line::from(spans));
            }
        }
    }

    fn prefix_spans(&self, first_line: &mut bool) -> Vec<Span<'static>> {
        let mut spans = Vec::new();
        for _ in 0..self.quote_depth {
            spans.push(Span::styled("▎ ", Style::new().fg(self.theme.muted)));
        }
        let prefix = if *first_line {
            *first_line = false;
            self.prefix.clone()
        } else {
            " ".repeat(UnicodeWidthStr::width(self.prefix.as_str()))
        };
        if !prefix.is_empty() {
            spans.push(Span::styled(prefix, Style::new().fg(self.theme.muted)));
        }
        spans
    }

    fn finish_table(&mut self) {
        let Some(mut table) = self.table.take() else {
            return;
        };
        let cols = table.normalize();
        if cols == 0 {
            return;
        }
        self.blank_after_table = false;
        if !self.lines.is_empty() && self.prefix.trim().is_empty() {
            self.push_blank_line();
        }

        let decoration_width = self.quote_depth * 2 + UnicodeWidthStr::width(self.prefix.as_str());
        let available = self.width.saturating_sub(decoration_width);

        let mut natural = vec![0usize; cols];
        let mut phase1_floors = vec![0usize; cols];
        let mut phase2_floors = vec![0usize; cols];
        for col in 0..cols {
            let mut max_width = fragments_width(&table.header[col]);
            let mut longest_run = longest_unbreakable_run(&table.header[col]);
            for row in &table.rows {
                max_width = max_width.max(fragments_width(&row[col]));
                longest_run = longest_run.max(longest_unbreakable_run(&row[col]));
            }
            natural[col] = max_width;
            phase1_floors[col] = max_width.min(longest_run);
            phase2_floors[col] = max_width.min(longest_run.clamp(6, 12));
        }

        let mut first_line = true;
        if let Some(widths) = fit_columns(&natural, &phase1_floors, available, true)
            .or_else(|| fit_columns(&natural, &phase2_floors, available, false))
        {
            self.render_table_grid(&table, &widths, &mut first_line);
        } else {
            self.render_table_list(&table, available, &mut first_line);
        }

        if !self.prefix.is_empty() {
            self.prefix = " ".repeat(UnicodeWidthStr::width(self.prefix.as_str()));
        }
        self.blank_after_table = true;
    }

    fn render_table_grid(&mut self, table: &Table, widths: &[usize], first_line: &mut bool) {
        let wrap_row = |cells: &[Vec<Fragment>]| {
            cells
                .iter()
                .zip(widths)
                .map(|(cell, &col_width)| {
                    if col_width == 0 {
                        vec![Vec::new()]
                    } else {
                        wrap_fragments(cell, col_width)
                    }
                })
                .collect::<Vec<_>>()
        };

        let wrapped_header = wrap_row(&table.header);
        let wrapped_rows = table
            .rows
            .iter()
            .map(|row| wrap_row(row))
            .collect::<Vec<_>>();

        let mut actual_widths = widths.to_vec();
        for wrapped_row in std::iter::once(&wrapped_header).chain(wrapped_rows.iter()) {
            for (col, cell_lines) in wrapped_row.iter().enumerate() {
                for line in cell_lines {
                    actual_widths[col] = actual_widths[col].max(fragments_width(line));
                }
            }
        }

        self.render_wrapped_table_row(
            &wrapped_header,
            &table.alignments,
            &actual_widths,
            first_line,
        );

        let mut rule = String::new();
        for (col, &col_width) in actual_widths.iter().enumerate() {
            if col > 0 {
                rule.push('┼');
            }
            rule.push_str(&"─".repeat(col_width + 2));
        }
        let mut spans = self.prefix_spans(first_line);
        spans.push(Span::styled(rule, Style::new().fg(self.theme.muted)));
        self.lines
            .push(fit_line_to_width(Line::from(spans), self.width));

        for wrapped_row in &wrapped_rows {
            self.render_wrapped_table_row(
                wrapped_row,
                &table.alignments,
                &actual_widths,
                first_line,
            );
        }
    }

    fn render_wrapped_table_row(
        &mut self,
        wrapped: &[Vec<Vec<Fragment>>],
        alignments: &[Alignment],
        widths: &[usize],
        first_line: &mut bool,
    ) {
        let height = wrapped.iter().map(Vec::len).max().unwrap_or(1);
        let separator_style = Style::new().fg(self.theme.muted);

        for line_idx in 0..height {
            let mut spans = self.prefix_spans(first_line);
            for (col, &col_width) in widths.iter().enumerate() {
                if col > 0 {
                    spans.push(Span::styled("│", separator_style));
                }
                let fragments = wrapped[col].get(line_idx).map(Vec::as_slice).unwrap_or(&[]);
                let content_width = fragments_width(fragments);
                let pad = col_width.saturating_sub(content_width);
                let (left_pad, right_pad) = match alignments[col] {
                    Alignment::None | Alignment::Left => (0, pad),
                    Alignment::Right => (pad, 0),
                    Alignment::Center => (pad / 2, pad - pad / 2),
                };
                spans.push(Span::raw(" ".repeat(1 + left_pad)));
                for fragment in fragments {
                    spans.push(Span::styled(fragment.text.clone(), fragment.style));
                }
                spans.push(Span::raw(" ".repeat(1 + right_pad)));
            }
            self.lines
                .push(fit_line_to_width(Line::from(spans), self.width));
        }
    }

    fn render_table_list(&mut self, table: &Table, available: usize, first_line: &mut bool) {
        if table.rows.is_empty() {
            if let Some(first) = table.header.first() {
                self.render_list_entry("• ", first, available, first_line);
            }
            for cell in table.header.iter().skip(1) {
                self.render_list_entry("  ", cell, available, first_line);
            }
            return;
        }

        for row in &table.rows {
            self.render_list_entry("• ", &row[0], available, first_line);
            for col in 1..row.len() {
                let mut combined = table.header[col].clone();
                combined.push(Fragment {
                    text: ": ".into(),
                    style: Style::new().fg(self.theme.muted),
                });
                combined.extend(row[col].iter().cloned());
                self.render_list_entry("  ", &combined, available, first_line);
            }
        }
    }

    fn render_list_entry(
        &mut self,
        marker: &str,
        fragments: &[Fragment],
        available: usize,
        first_line: &mut bool,
    ) {
        let marker_width = UnicodeWidthStr::width(marker);
        let wrap_width = available.saturating_sub(marker_width).max(1);
        let continuation = " ".repeat(marker_width);
        let marker_style = Style::new().fg(self.theme.muted);

        for (index, row_fragments) in wrap_fragments(fragments, wrap_width)
            .into_iter()
            .enumerate()
        {
            let mut spans = self.prefix_spans(first_line);
            let entry_prefix = if index == 0 {
                marker.to_owned()
            } else {
                continuation.clone()
            };
            if !entry_prefix.is_empty() {
                spans.push(Span::styled(entry_prefix, marker_style));
            }
            for fragment in row_fragments {
                spans.push(Span::styled(fragment.text, fragment.style));
            }
            self.lines
                .push(fit_line_to_width(Line::from(spans), self.width));
        }
    }

    fn parse(self, markdown: &str) -> Vec<Line<'static>> {
        let options = Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH;
        self.render_events(&mut Parser::new_ext(&loosen(markdown), options))
    }

    fn render_events<'md>(
        mut self,
        events: &mut dyn Iterator<Item = Event<'md>>,
    ) -> Vec<Line<'static>> {
        for event in events {
            match event {
                Event::Start(tag) => match tag {
                    Tag::Paragraph => {}
                    Tag::Heading { .. } => {
                        self.flush();
                        self.push_style(
                            self.style()
                                .fg(self.theme.accent)
                                .add_modifier(Modifier::BOLD),
                        );
                    }
                    Tag::BlockQuote(_) => {
                        self.flush();
                        self.quote_depth += 1;
                    }
                    Tag::CodeBlock(kind) => {
                        self.flush();
                        let language = match kind {
                            CodeBlockKind::Fenced(language) => language.replace(JOINER, ""),
                            CodeBlockKind::Indented => String::new(),
                        };
                        self.code = Some((language, String::new()));
                    }
                    Tag::List(start) => {
                        self.flush();
                        self.lists.push(start);
                    }
                    Tag::Item => {
                        self.flush();
                        let indent = "  ".repeat(self.lists.len().saturating_sub(1));
                        let marker = match self.lists.last_mut() {
                            Some(Some(number)) => {
                                let marker = format!("{number}. ");
                                *number = number.saturating_add(1);
                                marker
                            }
                            _ => "• ".into(),
                        };
                        self.prefix = format!("{indent}{marker}");
                    }
                    Tag::Emphasis => {
                        self.push_style(self.style().add_modifier(Modifier::ITALIC));
                    }
                    Tag::Strong => {
                        self.push_style(self.style().add_modifier(Modifier::BOLD));
                    }
                    Tag::Strikethrough => {
                        self.push_style(self.style().add_modifier(Modifier::CROSSED_OUT));
                    }
                    Tag::Superscript => {
                        self.push_style(self.style().add_modifier(Modifier::BOLD));
                    }
                    Tag::Subscript => {
                        self.push_style(self.style().add_modifier(Modifier::DIM));
                    }
                    Tag::Link { .. } | Tag::Image { .. } => {
                        self.push_style(self.style().add_modifier(Modifier::UNDERLINED));
                    }
                    Tag::Table(alignments) => {
                        self.flush();
                        self.table = Some(Table::new(alignments));
                    }
                    Tag::TableHead => {
                        if let Some(table) = &mut self.table {
                            table.in_header = true;
                        }
                        self.push_style(self.style().add_modifier(Modifier::BOLD));
                    }
                    Tag::TableRow => {
                        if let Some(table) = &mut self.table {
                            table.in_header = false;
                        }
                    }
                    Tag::TableCell => {
                        if let Some(table) = &mut self.table {
                            table.current_cell.clear();
                        }
                    }
                    _ => self.flush(),
                },
                Event::End(tag) => match tag {
                    TagEnd::Paragraph => {
                        self.flush();
                        if !self.prefix.is_empty() {
                            self.prefix = " ".repeat(UnicodeWidthStr::width(self.prefix.as_str()));
                        }
                    }
                    TagEnd::Heading(_) => {
                        self.flush();
                        self.pop_style();
                    }
                    TagEnd::BlockQuote(_) => {
                        self.flush();
                        self.quote_depth = self.quote_depth.saturating_sub(1);
                    }
                    TagEnd::CodeBlock => self.finish_code(),
                    TagEnd::List(_) => {
                        self.flush();
                        self.lists.pop();
                    }
                    TagEnd::Item => {
                        self.flush();
                        self.prefix.clear();
                    }
                    TagEnd::Emphasis
                    | TagEnd::Strong
                    | TagEnd::Strikethrough
                    | TagEnd::Superscript
                    | TagEnd::Subscript
                    | TagEnd::Link
                    | TagEnd::Image => self.pop_style(),
                    TagEnd::TableCell => {
                        if let Some(table) = &mut self.table {
                            table.finish_cell();
                        }
                    }
                    TagEnd::TableHead => {
                        self.pop_style();
                        if let Some(table) = &mut self.table {
                            table.finish_row();
                        }
                    }
                    TagEnd::TableRow => {
                        if let Some(table) = &mut self.table {
                            table.finish_row();
                        }
                    }
                    TagEnd::Table => self.finish_table(),
                    _ => {}
                },
                Event::Text(text) => self.text(&text),
                Event::Code(code) => {
                    let style = self.style().fg(self.theme.info).bg(self.theme.surface);
                    self.active_fragments().push(Fragment {
                        text: code.replace(JOINER, ""),
                        style,
                    });
                }
                Event::SoftBreak => self.text(" "),
                Event::HardBreak => {
                    if self.table.is_some() {
                        self.text(" ");
                    } else {
                        self.flush();
                    }
                }
                Event::Rule => {
                    self.flush();
                    self.push_blank_if_needed();
                    self.lines.push(Line::from(Span::styled(
                        "─".repeat(self.width),
                        Style::new().fg(self.theme.subtle),
                    )));
                }
                Event::TaskListMarker(checked) => {
                    self.text(if checked { "☑ " } else { "☐ " });
                }
                Event::InlineMath(math) | Event::DisplayMath(math) => self.text(&math),
                Event::Html(html) | Event::InlineHtml(html) => self.text(&html),
                Event::FootnoteReference(reference) => self.text(&format!("[{reference}]")),
            }
        }
        self.flush();
        if self.lines.is_empty() {
            self.lines.push(Line::default());
        }
        self.lines
    }
}

/// Render Markdown as styled, display-width-wrapped lines.
pub fn render(markdown: &str, width: usize, theme: &Theme) -> Vec<Line<'static>> {
    if width == 0 {
        return vec![Line::default()];
    }
    Renderer::new(width, theme).parse(markdown)
}

/// Let the main reader wrap paragraphs and code without inserting copyable newlines.
pub(crate) fn logical(markdown: &str, width: usize, theme: &Theme) -> Vec<Line<'static>> {
    let mut renderer = Renderer::new(width.max(1), theme);
    renderer.logical = true;
    renderer.parse(markdown)
}
