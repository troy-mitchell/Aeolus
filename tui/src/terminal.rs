//! Full-screen presentation with region scrolling and cell-level repairs.
use aeolus_tui::view::ReaderViewport;
use ratatui::backend::{Backend, CrosstermBackend};
use ratatui::buffer::{Buffer, Cell, CellWidth};
use ratatui::{Frame, Terminal};
use std::borrow::Cow;
use std::io::{self, Write};
use unicode_width::UnicodeWidthStr;

pub(super) struct Screen {
    terminal: Terminal<CrosstermBackend<io::Stdout>>,
    previous: Buffer,
    viewport: Option<ReaderViewport>,
    regions: bool,
    output: Vec<u8>,
}

fn supports_regions(term: &str) -> bool {
    matches!(
        term.split('-').next(),
        Some("xterm" | "screen" | "tmux" | "alacritty" | "foot" | "kitty" | "wezterm")
    )
}

pub(super) fn init() -> io::Result<Screen> {
    use ratatui::crossterm::terminal::{EnterAlternateScreen, enable_raw_mode};
    let hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        ratatui::restore();
        hook(info);
    }));
    enable_raw_mode()?;
    let start = || {
        ratatui::crossterm::execute!(io::stdout(), EnterAlternateScreen)?;
        let mut terminal = Terminal::new(CrosstermBackend::new(io::stdout()))?;
        // The editor and reader both draw their own cursor in the cell grid.
        terminal.hide_cursor()?;
        Ok(Screen {
            terminal,
            previous: Buffer::default(),
            viewport: None,
            regions: std::env::var("TERM").is_ok_and(|term| supports_regions(&term)),
            output: Vec::with_capacity(8192),
        })
    };
    start().inspect_err(|_| ratatui::restore())
}

impl Screen {
    pub(super) fn draw(
        &mut self,
        render: impl FnOnce(&mut Frame) -> Option<ReaderViewport>,
    ) -> io::Result<()> {
        // Ratatui's standard draw compares against an immutable prior frame.
        // Use its manual frame API so the comparison surface can move with
        // the terminal. Swap the two cell grids instead of cloning the screen.
        self.terminal.autoresize()?;
        let next = render(&mut self.terminal.get_frame()).filter(|_| self.regions);
        let current = self.terminal.current_buffer_mut();
        self.output.clear();
        if self.previous.area != current.area {
            self.previous = Buffer::empty(current.area);
        } else if let (Some(old), Some(new)) = (&self.viewport, &next) {
            shift(&mut self.output, &mut self.previous, current, old, new)?;
        }
        paint(
            &mut CrosstermBackend::new(&mut self.output),
            updates(&self.previous, current),
        )?;
        std::mem::swap(current, &mut self.previous);
        current.reset();
        self.viewport = next;
        // Queue movement, margin reset and repairs in one write. Wrapping
        // them in synchronized output makes tmux repaint the entire region.
        self.terminal.backend_mut().write_all(&self.output)?;
        Backend::flush(self.terminal.backend_mut())
    }
}

// Terminal scroll regions span whole rows. Include background text and
// sidebars in the comparison and in the final diff so they stay in place.
fn shift(
    backend: &mut impl Write,
    previous: &mut Buffer,
    current: &Buffer,
    prior: &ReaderViewport,
    next: &ReaderViewport,
) -> io::Result<()> {
    let area = prior.area;
    let (from, to) = (prior.top, next.top);
    let amount = from.abs_diff(to);
    if area != next.area
        || prior.subject != next.subject
        || amount == 0
        || amount > usize::from(area.height) / 2
    {
        return Ok(());
    }
    let width = usize::from(current.area.width);
    let rows = area.top()..area.bottom();
    let cells = usize::from(rows.start) * width..usize::from(rows.end) * width;
    let old = &mut previous.content[cells.clone()];
    let new = &current.content[cells];
    let by = amount * width;
    let split = old.len() - by;
    let (moved, target) = if to > from {
        (&old[by..], &new[..split])
    } else {
        (&old[..split], &new[by..])
    };
    // A jump, an unrelated redraw or repeated rows can be cheaper as a
    // normal diff. Charge a full row for each newly exposed line.
    let repairs = by + moved.iter().zip(target).filter(|(x, y)| x != y).count();
    if old
        .iter()
        .zip(new)
        .filter(|(x, y)| x != y)
        .nth(repairs)
        .is_none()
    {
        return Ok(());
    }
    // DECSTBM uses inclusive, one-based margins. Reset them before any
    // cursor addressing. SU / SD fill exposed rows with default cells.
    let direction = if to > from { 'S' } else { 'T' };
    write!(
        backend,
        "\x1b[{};{}r\x1b[{amount}{direction}\x1b[r",
        rows.start + 1,
        rows.end
    )?;
    if to > from {
        old.rotate_left(by);
        old[split..].fill(Cell::default());
    } else {
        old.rotate_right(by);
        old[..by].fill(Cell::default());
    }
    // Overwriting half a wide glyph can make a multiplexer redraw the
    // entire line. Erase from each edge only through the affected
    // glyphs. Mirror the erase so the diff restores stationary content.
    let displaced = |(x, y): (&Cell, &Cell)| x != y && x.cell_width() == 2 && y.cell_width() != 2;
    let left = usize::from(area.left());
    let right = usize::from(area.right());
    for (y, (a, b)) in rows.zip(old.chunks_exact_mut(width).zip(new.chunks_exact(width))) {
        if let Some(x) = a[..left].iter().zip(&b[..left]).rposition(displaced) {
            let end = (x + 2).min(left);
            write!(backend, "\x1b[{};{end}H\x1b[1K", y + 1)?;
            a[..end].fill(Cell::EMPTY);
        }
        if let Some(offset) = a[right..].iter().zip(&b[right..]).position(displaced) {
            let start = right + offset;
            write!(backend, "\x1b[{};{}H\x1b[K", y + 1, start + 1)?;
            a[start..].fill(Cell::EMPTY);
        }
    }
    Ok(())
}

fn updates<'a>(
    previous: &'a Buffer,
    current: &'a Buffer,
) -> impl Iterator<Item = (u16, u16, &'a Cell)> {
    previous.diff_iter(current).flat_map(move |(x, y, cell)| {
        // A wide glyph can cover the start of the old one a column to
        // its right. The diff skips that start, so it misses the old
        // background on the newly exposed blank. Changed cells already
        // have their own update.
        let exposed = (current.area.right() - x > 2
            && cell.cell_width() == 2
            && previous[(x + 1, y)].cell_width() == 2
            && current[(x + 2, y)] == Cell::EMPTY
            && previous[(x + 2, y)] == Cell::EMPTY)
            .then(|| (x + 2, y, &current[(x + 2, y)]));
        std::iter::once((x, y, cell)).chain(exposed)
    })
}

fn paint<'a, W: Write>(
    backend: &mut CrosstermBackend<W>,
    content: impl Iterator<Item = (u16, u16, &'a Cell)>,
) -> io::Result<()> {
    let runs = packed(content);
    backend.draw(runs.iter().map(|(x, y, cell)| (*x, *y, cell.as_ref())))
}

// Crossterm's backend expects the next symbol one column to the right.
// A wide glyph advances by two, causing an absolute cursor move for every
// following glyph. Join only contiguous, identically styled wide cells.
// Leave gaps, row boundaries, overlays and cursor cells exactly addressed.
fn packed<'a>(cells: impl Iterator<Item = (u16, u16, &'a Cell)>) -> Vec<(u16, u16, Cow<'a, Cell>)> {
    let mut cells = cells.peekable();
    let mut output = Vec::new();
    let mut symbols = String::new();
    let wide = |cell: &Cell| !cell.symbol().is_ascii() && cell.symbol().width() == 2;
    while let Some((x, y, cell)) = cells.next() {
        let mut run = Cow::Borrowed(cell);
        if wide(cell) {
            let mut next = x.saturating_add(2);
            symbols.clear();
            while let Some((_, _, other)) = cells.next_if(|&(col, row, other)| {
                col == next && row == y && other.style() == cell.style() && wide(other)
            }) {
                if symbols.is_empty() {
                    symbols.push_str(cell.symbol());
                }
                symbols.push_str(other.symbol());
                next = next.saturating_add(2);
            }
            if !symbols.is_empty() {
                run.to_mut().set_symbol(&symbols);
            }
        }
        output.push((x, y, run));
    }
    output
}

#[test]
fn adjacent_wide_cells_do_not_need_individual_cursor_moves() {
    let mut cell = Cell::default();
    cell.set_symbol("字");
    let mut out = Vec::new();
    let mut backend = CrosstermBackend::new(&mut out);
    paint(&mut backend, (0..80).map(|n| (n * 2, 0, &cell))).unwrap();
    let output = String::from_utf8(out).unwrap();
    assert!(output.contains(&"字".repeat(80)));
    assert_eq!(output.matches('H').count(), 1);
}

#[test]
fn wide_output_preserves_cursor_style_gaps_and_lines() {
    use ratatui::style::Color;
    let mut normal = Cell::default();
    normal.set_symbol("测");
    let mut cursor = normal.clone();
    cursor.set_bg(Color::Red);
    let mut narrow = Cell::default();
    narrow.set_symbol("a");
    let runs = packed(
        [
            (0, 0, &normal),
            (2, 0, &normal),
            (4, 0, &cursor),
            (6, 0, &normal),
            (10, 0, &normal),
            (12, 1, &normal),
            (14, 1, &narrow),
            (15, 1, &normal),
        ]
        .into_iter(),
    );
    let got = runs
        .iter()
        .map(|(x, y, c)| (*x, *y, c.symbol()))
        .collect::<Vec<_>>();
    assert_eq!(
        got,
        [
            (0, 0, "测测"),
            (4, 0, "测"),
            (6, 0, "测"),
            (10, 0, "测"),
            (12, 1, "测"),
            (14, 1, "a"),
            (15, 1, "测")
        ]
    );
    assert_eq!(runs[1].2.bg, Color::Red);
    assert_eq!(normal.symbol(), "测");
}

#[cfg(test)]
mod scroll_tests {
    use super::*;
    use ratatui::{
        layout::Rect,
        style::{Color, Style},
    };

    fn viewport(top: usize) -> ReaderViewport {
        ReaderViewport {
            subject: "subject".into(),
            area: Rect::new(2, 1, 36, 8),
            top,
        }
    }

    fn screen(top: usize) -> Buffer {
        let mut b = Buffer::empty(Rect::new(0, 0, 40, 10));
        b.set_string(0, 0, "Header", Style::default());
        b.set_string(0, 9, "Input", Style::default());
        for y in 1..9 {
            let n = top + usize::from(y);
            let text = char::from(b'a' + n as u8).to_string().repeat(32);
            b.set_string(0, y, y.to_string(), Style::default());
            b.set_string(
                2,
                y,
                format!("界{text}字"),
                Style::default().fg(Color::Cyan),
            );
            b.set_string(38, y, format!("|{y}"), Style::default());
        }
        b[(4, 2)].set_bg(Color::Red);
        b
    }

    #[test]
    fn erase_displaced_wide_edges_without_erasing_the_reader() {
        let mut before = screen(4);
        let mut after = screen(5);
        for (x, y) in [(0, 3), (38, 6), (0, 5)] {
            before.set_string(x, y, "界", Style::default().bg(Color::Blue));
        }
        after.set_string(0, 4, "界", Style::default().bg(Color::Blue));
        let mut bytes = vec![];
        let reader = |top| ReaderViewport {
            area: Rect::new(6, 1, 28, 8),
            ..viewport(top)
        };
        shift(&mut bytes, &mut before, &after, &reader(4), &reader(5)).unwrap();
        assert_eq!(
            bytes,
            b"\x1b[2;9r\x1b[1S\x1b[r\x1b[3;2H\x1b[1K\x1b[6;39H\x1b[K"
        );
        for x in 0..2 {
            assert_eq!(before[(x, 2)], Cell::EMPTY);
            assert_eq!(before[(38 + x, 5)], Cell::EMPTY);
        }
        assert_eq!(before[(0, 4)].symbol(), "界");
        assert_eq!(before[(2, 2)], after[(2, 2)]);
        assert_eq!(before[(36, 5)], after[(36, 5)]);
        for (x, y, cell) in before.diff(&after) {
            before[(x, y)] = cell.clone();
        }
        assert_eq!(before, after);
    }

    #[test]
    fn overlapping_wide_glyphs_clear_the_exposed_background_once() {
        let mut previous = Buffer::empty(Rect::new(0, 0, 3, 2));
        previous.set_string(1, 0, "前", Style::default().bg(Color::Blue));
        previous.set_string(1, 1, "前", Style::default().bg(Color::Blue));
        let mut current = Buffer::empty(previous.area);
        current.set_string(0, 0, "后", Style::default());
        current.set_string(0, 1, "后x", Style::default());
        let changed = updates(&previous, &current)
            .map(|(x, y, c)| (x, y, c.symbol(), c.bg))
            .collect::<Vec<_>>();
        assert_eq!(
            changed,
            [
                (0, 0, "后", Color::Reset),
                (2, 0, " ", Color::Reset),
                (0, 1, "后", Color::Reset),
                (2, 1, "x", Color::Reset),
            ]
        );
        assert_eq!(updates(&current, &current).count(), 0);
    }

    #[test]
    fn scroll_repairs_cursor_and_stationary_columns_in_both_directions() {
        for (from, to, sequence) in [(2, 4, "2S"), (4, 3, "1T")] {
            let mut before = screen(from);
            let after = screen(to);
            let mut bytes = Vec::new();
            shift(
                &mut bytes,
                &mut before,
                &after,
                &viewport(from),
                &viewport(to),
            )
            .unwrap();
            assert_eq!(bytes, format!("\x1b[2;9r\x1b[{sequence}\x1b[r").as_bytes());
            let changes = before.diff(&after);
            let exposed = from.abs_diff(to);
            assert!(changes.len() <= 40 * exposed + 2 * 8 + 2);
            for &(x, y, cell) in &changes {
                assert!((1..9).contains(&y));
                before[(x, y)] = cell.clone();
            }
            assert_eq!(before, after);
        }
    }

    #[test]
    fn ordinary_diff_for_non_motion_resize_tab_jump_and_sparse_change() {
        let before = screen(4);
        let mut other = viewport(5);
        other.subject = "other".into();
        let mut resized = viewport(5);
        resized.area.width -= 1;
        for next in [
            viewport(4),
            viewport(15),
            other,
            resized,
            viewport(usize::MAX),
        ] {
            let mut bytes = vec![];
            let mut b = before.clone();
            shift(&mut bytes, &mut b, &screen(5), &viewport(4), &next).unwrap();
            assert!(bytes.is_empty());
            assert_eq!(b, before);
        }
        let mut sparse = before.clone();
        sparse[(6, 4)].set_symbol("Z");
        let mut bytes = vec![];
        let mut b = before.clone();
        shift(&mut bytes, &mut b, &sparse, &viewport(4), &viewport(5)).unwrap();
        assert!(bytes.is_empty());
        assert_eq!(b, before);
        assert!(supports_regions("tmux-256color") && supports_regions("xterm-kitty"));
        assert!(!supports_regions("dumb") && !supports_regions("") && !supports_regions("unknown"));
    }
}
